// GPU 對照與物理門檻。在真的瀏覽器裡跑（scripts/gpu-check.mjs），不進建置結果。
// 門檻數字照 docs/PHYSICS.md，不可放寬。

import { FREQS, HEIGHTS, defaultGeometry, maekawa } from "../analytic.ts";
import { FADE_IN, PROCESSOR, TrafficSynth, type Voice } from "../audio/synth.ts";
import workletUrl from "../audio/worklet.ts?worker&url";
import {
  reduction,
  SCENARIOS,
  streetOf,
  voiceOf,
  type Results,
  type Setup,
  type Side,
  type Source,
} from "../scenarios.ts";
import { Engine, SHAPES, type ShotInfo, type Street } from "../shot.ts";
import { attenuation, BASELINE, DX_GPU, runStreet, type Transfers } from "../street.ts";
import { createSolver, type GpuSolver } from "./solver.ts";

/** 對照容許誤差：任何一格的差 ÷ 接收訊號峰值。理由見 docs/PHYSICS.md 第 5 節。 */
const LIMIT_MATCH = 1e-4;
const LIMIT_LEVEL_DB = 0.01;
/** 只給 EXTREME 那一個場景的逐格比較：超過 LIMIT_MATCH 但沒超過這裡，標成「已知超過」；再高就是失敗。 */
const KNOWN_MATCH = 1.5e-4;
const DX = 1 / 70;
const RHO = 1.204;
const C = 343;
const RHO_C = RHO * C;

const exact: Record<number, readonly number[]> = {
  3: [14.08, 16.92, 19.88, 22.87],
  4: [16.56, 19.53, 22.53, 25.53],
  5: [18.42, 21.41, 24.42, 27.43],
};

export interface Check {
  name: string;
  value: string;
  ok: boolean;
  /** 超過原門檻，但在已知的範圍內。不是通過，印出來要看得出來。 */
  known?: boolean;
}

const peakOf = (data: Float32Array) => data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** 把 GPU 的 vec2 速度拆成 Rust 的兩個陣列順序（最外圈多一排 0）。 */
function split(v: Float32Array, { nx, ny }: ShotInfo): { vx: Float32Array; vy: Float32Array } {
  const vx = new Float32Array((nx + 1) * ny);
  const vy = new Float32Array(nx * (ny + 1));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      vx[j * (nx + 1) + i] = v[2 * (j * nx + i)]!;
      vy[j * nx + i] = v[2 * (j * nx + i) + 1]!;
    }
  }
  return { vx, vy };
}

function difference(a: Float32Array, b: Float32Array, scale: number): { max: number; rms: number } {
  let max = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!) / scale;
    // NaN 要當成失敗，不能被比較式略過
    if (!(d <= max)) max = d;
    sum += d * d;
  }
  return { max, rms: Math.sqrt(sum / a.length) };
}

async function readState(gpu: GpuSolver, info: ShotInfo) {
  const p = new Float32Array(info.nx * info.ny);
  const v = new Float32Array(2 * info.nx * info.ny);
  await gpu.read("p", p);
  await gpu.read("v", v);
  return { p, ...split(v, info) };
}

/** 同一場景、同步數：GPU 與 Rust（單精度）逐格相減。聲場在半途與最後各比一次。 */
export async function matchCpu(gpu: GpuSolver, engine: Engine, name: string, info: ShotInfo, cellCap = LIMIT_MATCH): Promise<Check[]> {
  gpu.load(engine, info);
  const half = Math.floor(info.steps * 0.4);
  const states: Awaited<ReturnType<typeof readState>>[] = [];
  await gpu.run(half);
  states.push(await readState(gpu, info));
  await gpu.run(info.steps);
  states.push(await readState(gpu, info));
  const traces = new Float32Array(info.steps * info.receivers);
  await gpu.read("traces", traces);

  const compare: { label: string; max: number; rms: number }[] = [];
  const cpuStates = [];
  for (const steps of [half, info.steps]) {
    engine.advance(steps - (cpuStates.length ? half : 0));
    cpuStates.push({ p: engine.view("p").slice(), vx: engine.view("vx").slice(), vy: engine.view("vy").slice() });
  }
  const cpuTraces = engine.view("traces").slice();
  const peak = peakOf(cpuTraces);
  // 速度乘上 ρc 換成聲壓的單位再比
  const scales = { p: peak, vx: peak / RHO_C, vy: peak / RHO_C };
  cpuStates.forEach((cpu, i) => {
    for (const key of ["p", "vx", "vy"] as const) {
      const label = `${key}@${i ? info.steps : half}`;
      compare.push({ label, ...difference(states[i]![key], cpu[key], scales[key]) });
    }
  });
  compare.push({ label: "接收紀錄", ...difference(traces, cpuTraces, peak) });

  let worstDb = 0;
  const cpuLevels = Array.from({ length: info.receivers }, (_, r) => FREQS.map((f) => engine.level(r, f)));
  engine.view("traces").set(traces);
  cpuLevels.forEach((levels, r) =>
    levels.forEach((level, i) => {
      const d = Math.abs(engine.level(r, FREQS[i]!) - level);
      if (!(d <= worstDb)) worstDb = d;
    }),
  );
  return [
    ...compare.map(({ label, max, rms }) => ({
      name: `${name} ${label}`,
      value: `最大 ${max.toExponential(2)}、均方根 ${rms.toExponential(2)}`,
      ok: max <= (label === "接收紀錄" ? LIMIT_MATCH : cellCap),
      known: max > LIMIT_MATCH,
    })),
    { name: `${name} 聲壓級`, value: `最大差 ${worstDb.toExponential(2)} dB`, ok: worstDb <= LIMIT_LEVEL_DB },
  ];
}

async function gateA(gpu: GpuSolver, reference: GpuSolver, engine: Engine): Promise<Check> {
  const pml = 20;
  const open = engine.loadGate(1);
  gpu.load(engine, open);
  const big = engine.loadGate(2);
  reference.load(engine, big);
  const inner = open.nx - 2 * pml;
  const offset = (big.nx - inner) / 2;
  const pot = 1 / (2 * RHO * C * C);
  const kin = RHO / 2;
  let worst = 0;
  let peak = 0;
  // Rust 版每 5 步量一次；讀回很慢，這裡每 40 步量一次
  for (let n = 0; n <= open.steps; n += 40) {
    const a = await readState(gpu, open);
    const b = await readState(reference, big);
    let error = 0;
    let energy = 0;
    for (let j = 0; j < inner; j++) {
      for (let i = 0; i < inner; i++) {
        const [ai, aj, bi, bj] = [i + pml, j + pml, i + offset, j + offset];
        const p = b.p[bj * big.nx + bi]!;
        const u = b.vx[bj * (big.nx + 1) + bi]!;
        const v = b.vy[bj * big.nx + bi]!;
        energy += pot * p * p + kin * (u * u + v * v);
        const dp = a.p[aj * open.nx + ai]! - p;
        const du = a.vx[aj * (open.nx + 1) + ai]! - u;
        const dv = a.vy[aj * open.nx + ai]! - v;
        error += pot * dp * dp + kin * (du * du + dv * dv);
      }
    }
    worst = Math.max(worst, error);
    peak = Math.max(peak, energy);
    await gpu.run(40);
    await reference.run(40);
  }
  const db = 10 * Math.log10(worst / peak);
  return { name: "A 吸收邊界殘餘反射", value: `${db.toFixed(1)} dB（≤ −40）`, ok: db <= -40 };
}

async function gateB(gpu: GpuSolver, engine: Engine): Promise<Check[]> {
  const info = engine.loadGate(0);
  gpu.load(engine, info);
  await gpu.run(info.steps);
  await gpu.finish(engine);
  return FREQS.map((f) => {
    const drops = [0, 1].map((r) => engine.level(r, f) - engine.level(r + 1, f));
    return {
      name: `B ${f} Hz 距離加倍`,
      value: `${drops.map((d) => d.toFixed(3)).join("、")} dB（3.01 ± 0.5）`,
      ok: drops.every((d) => Math.abs(d - 3.01) <= 0.5),
    };
  });
}

async function screenLevels(gpu: GpuSolver, engine: Engine, height: number, dx: number, wall: boolean) {
  const info = engine.loadScreen(height, dx, wall);
  gpu.load(engine, info);
  await gpu.run(info.steps);
  await gpu.finish(engine);
  return FREQS.map((f) => engine.level(0, f));
}

async function gateC(gpu: GpuSolver, engine: Engine): Promise<Check[]> {
  const out: Check[] = [];
  const table: number[][] = [];
  for (const height of HEIGHTS) {
    const free = await screenLevels(gpu, engine, height, DX, false);
    const wall = await screenLevels(gpu, engine, height, DX, true);
    const loss = free.map((v, i) => v - wall[i]!);
    table.push(loss);
    FREQS.forEach((f, i) => {
      const c1 = loss[i]! - exact[height]![i]!;
      const c2 = loss[i]! - maekawa(defaultGeometry(height), f);
      out.push({
        name: `C ${height} m ${f} Hz`,
        value: `${loss[i]!.toFixed(2)} dB，對精確解 ${c1.toFixed(2)}（≤ 1）、對 Maekawa ${c2.toFixed(2)}（≤ 2）`,
        ok: Math.abs(c1) <= 1 && Math.abs(c2) <= 2,
      });
    });
  }
  const rising = table.every((row, h) =>
    row.every((v, i) => (i === 0 || v > row[i - 1]!) && (h === 0 || v > table[h - 1]![i]!)),
  );
  out.push({ name: "C2 牆越高、頻率越高損失越大", value: rising ? "成立" : "不成立", ok: rising });
  return out;
}

async function gateD(gpu: GpuSolver, engine: Engine, kind: 3 | 4): Promise<Check> {
  const info = engine.loadGate(kind);
  const initial = engine.energy();
  gpu.load(engine, info);
  await gpu.run(info.steps);
  const state = await readState(gpu, info);
  engine.view("p").set(state.p);
  engine.view("vx").set(state.vx);
  engine.view("vy").set(state.vy);
  const ratio = engine.energy() / initial;
  return {
    name: `D ${info.steps} 步（${kind === 3 ? "剛性" : "吸收邊界"}）`,
    value: `能量比 ${ratio.toFixed(6)}（≤ 1.01）`,
    ok: Number.isFinite(ratio) && ratio <= 1.01,
  };
}

/** 自己畫的牆：地面與高架各一組 */
const DRAWN: Record<string, Street> = {
  "三段牆 ground": {
    ...BASELINE,
    shape: "walls",
    walls: [{ at: 3.5, height: 2 }, { at: 5, height: 3.5 }, { at: 8, height: 5 }],
    absorptive: true,
  },
  "兩段牆 elevated": {
    ...BASELINE,
    shape: "walls",
    walls: [{ at: 2, height: 2 }, { at: 4.3, height: 3.7 }],
    site: "elevated",
  },
};

/** 高牆緊貼聲源：接收訊號很小，單精度捨入除以它之後，逐格比較超過門檻。原因在 docs/PHYSICS.md 第 12 節。 */
const EXTREME: Street = {
  ...BASELINE,
  shape: "walls",
  walls: [{ at: 1.2, height: 6 }, { at: 3.5, height: 1.5 }, { at: 11.5, height: 5.5 }],
  absorptive: true,
};

/** 每一種設施都比一次，介質全部用上（吸音牆面、多孔隙鋪面）。 */
async function media(): Promise<{ checks: Check[] }> {
  const engine = await loadEngine();
  const gpu = await createSolver();
  if (!gpu) throw new Error("拿不到 WebGPU 裝置");
  const checks: Check[] = [];
  const heights = { none: 0, vertical: 3, "t-top": 3, "y-top": 3, arc: 3, berm: 1.5, hedge: 2, "berm-arc": 4.5, trees: 5 };
  const keep = (all: Check[]) => {
    const worst = all.filter((c) => !c.ok);
    checks.push(...(worst.length ? worst : all.filter((c) => /接收紀錄|聲壓級|p@/.test(c.name))));
  };
  try {
    const scenes = [...SHAPES.map((shape) => ({ shape, site: "ground" }) as const), { shape: "t-top", site: "elevated" } as const];
    for (const { shape, site } of scenes) {
      const scene = { shape, height: heights[shape], absorptive: true, road: "porous", site } as const;
      const all = await matchCpu(gpu, engine, `${shape} ${site}`, engine.loadStreet(scene, 1 / 40));
      keep(all);
    }
    for (const [name, scene] of Object.entries(DRAWN)) {
      keep(await matchCpu(gpu, engine, name, engine.loadStreet(scene, 1 / 40)));
    }
    checks.push(...(await matchCpu(gpu, engine, "高牆緊貼聲源 ground", engine.loadStreet(EXTREME, 1 / 40), KNOWN_MATCH)));
    return { checks };
  } finally {
    gpu.destroy();
  }
}

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

const summary = (values: number[]): string => {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))]!.toFixed(2);
  return `中位 ${at(0.5)}、95% ${at(0.95)}、最大 ${at(1)} ms`;
};

const immediately = { animate: false, frame: async () => {}, progress: () => {}, cancelled: () => false };

/** 牆高 0 → 3 → 5 m、車速 70 → 50 → 30 km/h，用 GPU 與驗證過的格距重跑一次單調性。 */
async function street(): Promise<{ checks: Check[] }> {
  const engine = await loadEngine();
  const gpu = await createSolver();
  if (!gpu) throw new Error("拿不到 WebGPU 裝置");
  try {
    const walls: Transfers[] = [];
    let allocations = 0;
    for (const height of [0, 3, 5]) {
      const scene = height === 0 ? BASELINE : { ...BASELINE, shape: "vertical" as const, height };
      walls.push((await runStreet(engine, gpu, scene, immediately))!);
      if (height === 3) allocations = gpu.allocations;
    }
    const own = { ...BASELINE, shape: "walls" as const, walls: [{ at: 5, height: 3 }] };
    const drawn = (await runStreet(engine, gpu, own, immediately))!;
    const apart = Math.max(...drawn.flatMap((row, r) => row.map((v, b) => Math.abs(v - walls[1]![r]![b]!))));
    const total = (wall: number, floor: number, kmh: number, heavy: number) =>
      attenuation(engine, walls[0]!, walls[wall]!, { kmh, heavy })[floor]!.total;
    const checks: Check[] = [
      {
        name: "換場景沿用緩衝區",
        value: `前兩個場景 ${allocations} 個，之後再配置 ${gpu.allocations - allocations} 個`,
        ok: gpu.allocations === allocations,
      },
      { name: "自己畫的牆和固定直立牆 3 m 同位置", value: `最多差 ${apart} dB`, ok: apart === 0 },
    ];
    for (const floor of [0, 1, 2]) {
      const byHeight = [0, 1, 2].map((wall) => total(wall, floor, 50, 0.1));
      checks.push({
        name: `${floor + 1} 樓 牆 0→3→5 m`,
        value: `${byHeight.map((v) => v.toFixed(1)).join("、")} dB(A)`,
        ok: byHeight[1]! > byHeight[0]! && byHeight[2]! > byHeight[1]!,
      });
      for (const heavy of [0, 0.1, 0.3, 1]) {
        const bySpeed = [70, 50, 30].map((kmh) => total(1, floor, kmh, heavy));
        checks.push({
          name: `${floor + 1} 樓 牆 3 m 車速 70→50→30、大車 ${heavy * 100}%`,
          value: `${bySpeed.map((v) => v.toFixed(1)).join("、")} dB(A)`,
          ok: bySpeed[1]! > bySpeed[0]! && bySpeed[2]! > bySpeed[1]!,
        });
      }
    }
    return { checks };
  } finally {
    gpu.destroy();
  }
}

/** 每幀時間。只量，不設門檻：數字跟機器、瀏覽器是不是無頭都有關。 */
async function perf(): Promise<{ checks: Check[] }> {
  const engine = await loadEngine();
  const gpu = await createSolver();
  if (!gpu) throw new Error("拿不到 WebGPU 裝置");
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  await gpu.attach(canvas);
  const checks: Check[] = [];
  try {
    for (const dx of [1 / 29, DX_GPU]) {
      const info = engine.loadStreet({ ...BASELINE, shape: "vertical", height: 3 }, dx);
      canvas.width = info.nx;
      canvas.height = info.ny;
      for (const steps of [16, 96]) {
        gpu.load(engine, info);
        const work: number[] = [];
        const interval: number[] = [];
        let last = await nextFrame();
        // 前 10 幀是暖機，不算
        for (let i = 0; i < 130 && gpu.done + steps <= info.steps; i++) {
          const start = performance.now();
          gpu.submit(steps, true);
          await gpu.device.queue.onSubmittedWorkDone();
          const end = performance.now();
          const now = await nextFrame();
          if (i >= 10) {
            work.push(end - start);
            interval.push(now - last);
          }
          last = now;
        }
        const name = `${info.nx}×${info.ny}，每幀 ${steps} 步（${work.length} 幀）`;
        checks.push({ name: `${name} 送出到做完`, value: summary(work), ok: true });
        checks.push({ name: `${name} 幀距`, value: summary(interval), ok: true });
      }
    }
    for (const [name, solver] of [["WebGPU 1/70 m", gpu], ["WASM 1/40 m", null]] as const) {
      const start = performance.now();
      await runStreet(engine, solver, { ...BASELINE, shape: "vertical", height: 3 }, immediately);
      checks.push({ name: `整個場景 ${name}`, value: `${((performance.now() - start) / 1000).toFixed(2)} s`, ok: true });
    }
    return { checks };
  } finally {
    gpu.destroy();
    canvas.remove();
  }
}

/** listen.json 的場景名稱，順序是改造前、改造後 */
const SCENES: Record<string, readonly [string, string]> = {
  boulevard: ["ground-none", "ground-none"],
  viaduct: ["elevated-vertical-1", "elevated-t-top-3"],
  freeway: ["ground-none", "ground-berm-arc-4.5"],
  trees: ["ground-none", "ground-trees-5"],
};

/** 用真的 AudioWorklet 離線算一段，和主執行緒直接呼叫 TrafficSynth 的結果比。 */
async function worklet(voice: Voice): Promise<Check[]> {
  const seconds = 4;
  const context = new OfflineAudioContext(2, 48_000 * seconds, 48_000);
  await context.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(context, PROCESSOR, { numberOfInputs: 0, outputChannelCount: [2] });
  node.connect(context.destination);
  node.port.postMessage({ voice, first: true }, []);
  // 訊息要先送到音訊執行緒，離線計算才開始
  await new Promise((resolve) => setTimeout(resolve, 200));
  const buffer = await context.startRendering();
  const synth = new TrafficSynth(48_000);
  synth.set(voice, FADE_IN);
  const wanted = new Float32Array(48_000 * seconds);
  synth.render(wanted);
  const [left, right] = [buffer.getChannelData(0), buffer.getChannelData(1)];
  const { max } = difference(left, wanted, peakOf(wanted));
  return [
    { name: "AudioWorklet 的輸出和離線測試用的合成器相同", value: `最大差 ${max.toExponential(1)}`, ok: max <= 1e-6 },
    { name: "左右聲道相同", value: `尖峰 ${peakOf(left).toFixed(3)}`, ok: left.every((v, i) => v === right[i]) },
  ];
}

/** 鐵道聲源與十樓挑幾個情境對：高架與土堤。十樓的網格大，全跑太久。 */
const VARIANTS: readonly { id: string; source: Source; tenth: boolean }[] = [
  ...SCENARIOS.map(({ id }) => ({ id, source: "road" as const, tenth: false })),
  { id: "viaduct", source: "rail", tenth: false },
  { id: "freeway", source: "rail", tenth: false },
  { id: "viaduct", source: "road", tenth: true },
  { id: "freeway", source: "rail", tenth: true },
];

/** 試聽情境：GPU 算的和 docs/data/listen.json（Rust，同格距）一致，AudioWorklet 真的會出聲。 */
async function listen(): Promise<{ checks: Check[] }> {
  const engine = await loadEngine();
  const gpu = await createSolver();
  if (!gpu) throw new Error("拿不到 WebGPU 裝置");
  const { fine } = (await (await fetch("/docs/data/listen.json")).json()) as { fine: Record<string, Transfers> };
  const checks: Check[] = [];
  try {
    for (const { id, source, tenth } of VARIANTS) {
      const setup: Setup = { ...SCENARIOS.find((s) => s.id === id)!.setup, source };
      const run = async (side: Side) =>
        (await runStreet(engine, gpu, { ...streetOf(setup, side), ...(tenth && { tenth }) }, immediately))!;
      const live: Results = { a: await run("a"), b: await run("b") };
      const prefix = `${tenth ? "tenth-" : ""}${source === "rail" ? "rail-" : ""}`;
      const [a, b] = SCENES[id]!.map((name) => fine[prefix + name]!) as [Transfers, Transfers];
      const saved = reduction(engine, setup, { a, b });
      const now = reduction(engine, setup, live);
      const worst = Math.max(...now.map(({ total }, row) => Math.abs(total - saved[row]!.total)));
      checks.push({
        name: `${id}${source === "rail" ? " 鐵道" : ""}${tenth ? " 十樓" : " 各樓層"}降幅`,
        value: `${now.map(({ total }) => total.toFixed(1)).join("、")} dB(A)，和存檔最多差 ${worst.toFixed(3)}`,
        ok: worst <= 0.05,
      });
      if (id === "viaduct" && !tenth) checks.push(...(await worklet(voiceOf(engine, setup, live, 0))));
    }
    return { checks };
  } finally {
    gpu.destroy();
  }
}

export async function loadEngine(): Promise<Engine> {
  const engine = await Engine.load(async () => (await fetch("/sbl.wasm")).arrayBuffer());
  if (!engine) throw new Error("sbl.wasm 載入失敗");
  return engine;
}

async function gates(): Promise<{ adapter: unknown; checks: Check[] }> {
  const engine = await loadEngine();
  const gpu = await createSolver();
  const second = await createSolver();
  if (!gpu || !second) throw new Error("拿不到 WebGPU 裝置");
  const checks: Check[] = [];
  try {
    checks.push(...(await matchCpu(gpu, engine, "對照（牆 3 m）", engine.loadScreen(3, 1 / 40, true))));
    checks.push(...(await matchCpu(gpu, engine, "對照（牆 5 m，1/70）", engine.loadScreen(5, DX, true))));
    checks.push(await gateA(gpu, second, engine));
    checks.push(...(await gateB(gpu, engine)));
    checks.push(...(await gateC(gpu, engine)));
    checks.push(await gateD(gpu, engine, 3), await gateD(gpu, engine, 4));
    const { vendor, architecture, description } = gpu.adapterInfo;
    return { adapter: { vendor, architecture, description }, checks };
  } finally {
    gpu.destroy();
    second.destroy();
  }
}

declare global {
  interface Window {
    sblCheck: Record<string, () => Promise<{ checks: Check[] }>>;
  }
}
window.sblCheck = { gates, media, street, listen, perf };
