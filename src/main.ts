import { FREQS } from "./analytic.ts";
import { chooseBackend } from "./backend.ts";
import { compute, simulateWith, type Result, type Simulate } from "./engine.ts";
import { createSolver, type GpuSolver } from "./gpu/solver.ts";
import { Engine, SHAPES, type Shape, type Street } from "./shot.ts";
import {
  attenuation,
  BANDS,
  BASELINE,
  DX_GPU,
  HEIGHT_RANGE,
  runStreet,
  showStill,
  whenVisible,
  type Transfers,
} from "./street.ts";

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector);

const engineReady =
  typeof WebAssembly === "object"
    ? Engine.load(async () => {
        const response = await fetch(`${import.meta.env.BASE_URL}sbl.wasm`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
    : Promise.resolve(null);

const hasWebGpu = "gpu" in navigator;
let solver: GpuSolver | null = null;
const solverReady = createSolver().then(async (created) => {
  const canvas = find<HTMLCanvasElement>("#wave");
  if (created && canvas && (await created.attach(canvas))) solver = created;
  else created?.destroy();
});

/** Engine 一次只能載入一個場景，所以模擬排隊跑。 */
let queue: Promise<unknown> = Promise.resolve();
function enqueue(job: () => Promise<void>): void {
  queue = queue.then(job).catch((error: unknown) => {
    console.error(error);
    const status = find<HTMLElement>("#street-status");
    if (status) status.textContent = "計算失敗，請重新整理頁面。 / Simulation failed, please reload.";
  });
}

function dropSolver(): void {
  solver?.destroy();
  solver = null;
  const canvas = find<HTMLCanvasElement>("#wave");
  if (canvas) canvas.hidden = true;
}

function cell(tag: "th" | "td", text: string): HTMLTableCellElement {
  const element = document.createElement(tag);
  if (tag === "th") element.scope = "row";
  element.textContent = text;
  return element;
}

function fill(body: HTMLElement | null, rows: [string, ...string[]][]): void {
  body?.replaceChildren(
    ...rows.map(([head, ...values]) => {
      const tr = document.createElement("tr");
      tr.append(cell("th", head), ...values.map((value) => cell("td", value)));
      return tr;
    }),
  );
}

// ── 和公式對照的表 ──────────────────────────────

const screenForm = find<HTMLFormElement>("#controls");
let screenTicket = 0;

const screenDb = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} dB`);

function showScreen({ choice, rows }: Result, height: number): void {
  const status = find<HTMLElement>("#status");
  if (status) status.textContent = `目前路線：${choice.route}。${choice.note}`;
  fill(
    find("#rows"),
    rows.map((row) => [`${row.freq} Hz`, screenDb(row.simulated), screenDb(row.maekawa)]),
  );
  const caption = find("#caption");
  if (caption) caption.textContent = `牆高 ${height} m 的插入損失`;
}

/** 用 GPU 以驗證過的格距算一列；失敗回 null。 */
async function screenOnGpu(engine: Engine, gpu: GpuSolver, height: number): Promise<Simulate | null> {
  try {
    const levels: number[][] = [];
    for (const wall of [false, true]) {
      gpu.load(engine, engine.loadScreen(height, DX_GPU, wall));
      await gpu.run(Number.MAX_SAFE_INTEGER);
      await gpu.finish(engine);
      if (gpu.lost) return null;
      levels.push(FREQS.map((freq) => engine.level(0, freq)));
    }
    return (_, freq) => {
      const i = FREQS.indexOf(freq as (typeof FREQS)[number]);
      return levels[0]![i]! - levels[1]![i]!;
    };
  } catch {
    return null;
  }
}

function updateScreen(): void {
  if (!screenForm) return;
  const height = Number(new FormData(screenForm).get("height"));
  const ticket = ++screenTicket;
  const status = find<HTMLElement>("#status");
  if (status) status.textContent = "計算中……";
  enqueue(async () => {
    const engine = await engineReady;
    await solverReady;
    // 讓瀏覽器先畫出「計算中」，再做會占住主執行緒的計算
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (ticket !== screenTicket) return;
    let simulate = engine && solver ? await screenOnGpu(engine, solver, height) : null;
    const onGpu = simulate !== null;
    if (engine && solver && !onGpu) dropSolver();
    if (engine) simulate ??= simulateWith(engine);
    showScreen(compute(height, simulate, { hasWebGpu, hasWebGpuSolver: onGpu }), height);
  });
}

// ── 街道剖面 ────────────────────────────────────

const streetForm = find<HTMLFormElement>("#street");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let streetTicket = 0;
/** 沒有設施時的傳遞量；換路線（格距不同）要重算 */
let baseline: { onGpu: boolean; transfers: Transfers } | null = null;
let current: { key: string; transfers: Transfers } | null = null;

function readStreet(form: HTMLFormElement) {
  const data = new FormData(form);
  const shape = SHAPES.find((name) => name === data.get("shape")) ?? "none";
  const street: Street =
    shape === "none"
      ? { ...BASELINE, road: data.get("road") === "porous" ? "porous" : "dense" }
      : {
          shape,
          height: Number(data.get("wall")),
          absorptive: data.get("absorptive") !== null,
          site: "ground",
          road: data.get("road") === "porous" ? "porous" : "dense",
        };
  return { street, traffic: { kmh: Number(data.get("speed")), heavy: Number(data.get("heavy")) / 100 } };
}

function setText(selector: string, text: string): void {
  const element = find(selector);
  if (element) element.textContent = text;
}

/** 高度範圍跟著設施種類走，旁邊的數字跟著滑桿走。 */
function syncControls(form: HTMLFormElement): void {
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const shape = field("shape").value as Shape;
  const [low, high] = HEIGHT_RANGE[shape];
  const wall = field("wall");
  wall.min = String(low);
  wall.max = String(high);
  wall.disabled = shape === "none";
  field("absorptive").disabled = shape === "none" || shape === "berm" || shape === "hedge";
  setText("#wall-value", shape === "none" ? "—" : `${Number(wall.value).toFixed(1)} m`);
  setText("#heavy-value", `${field("heavy").value}%`);
}

/** 一位小數；加 0 是為了把 −0.0 顯示成 0.0 */
const streetDb = (value: number) => (Math.round(value * 10) / 10 + 0).toFixed(1);

function showStreet(engine: Engine, traffic: { kmh: number; heavy: number }): void {
  if (!baseline || !current) return;
  const floors = attenuation(engine, baseline.transfers, current.transfers, traffic);
  fill(find("#street-rows"), [
    ...BANDS.map((freq, b): [string, ...string[]] => [`${freq} Hz`, ...floors.map((f) => streetDb(f.bands[b]!))]),
    ["dB(A)", ...floors.map((f) => streetDb(f.total))],
  ]);
}

function updateStreet(): void {
  if (!streetForm) return;
  syncControls(streetForm);
  const ticket = ++streetTicket;
  enqueue(async () => {
    if (ticket !== streetTicket) return;
    const engine = await engineReady;
    await solverReady;
    const status = find<HTMLElement>("#street-status");
    const bar = find<HTMLProgressElement>("#street-progress");
    if (!status || !bar) return;
    if (!engine) {
      status.textContent = "這個瀏覽器無法執行模擬，請看下面的公式估算。 / Simulation is not available in this browser.";
      return;
    }
    const cancelled = () => ticket !== streetTicket;
    const run = (street: Street, animate: boolean) =>
      runStreet(engine, solver, street, {
        animate,
        cancelled,
        progress(done, steps) {
          bar.max = steps;
          bar.value = done;
        },
        async frame() {
          await whenVisible(document);
          await new Promise<void>((resolve) => {
            if (solver) requestAnimationFrame(() => resolve());
            else setTimeout(resolve);
          });
        },
      });
    const { street } = readStreet(streetForm);
    const attempt = async (): Promise<boolean> => {
      const onGpu = solver !== null;
      if (baseline?.onGpu !== onGpu) {
        status.textContent = "先算沒有設施的基準…… / Computing the baseline…";
        const transfers = await run(BASELINE, false);
        if (!transfers) return false;
        baseline = { onGpu, transfers };
        current = null;
      }
      const key = JSON.stringify(street);
      if (current?.key !== key) {
        status.textContent = "模擬中…… / Simulating…";
        const transfers = await run(street, onGpu && !calm.matches);
        if (!transfers) return false;
        current = { key, transfers };
        if (solver) showStill(engine, solver);
      }
      return true;
    };
    bar.hidden = false;
    let finished: boolean;
    try {
      finished = await attempt();
    } catch (error) {
      if (!solver) throw error;
      // GPU 失敗（裝置失效、記憶體不足）：換成 WASM 重跑一次
      dropSolver();
      finished = await attempt();
    }
    if (!finished) return;
    bar.hidden = true;
    showStreet(engine, readStreet(streetForm).traffic);
    const { route, note } = chooseBackend({ hasWebGpu, hasWasm: true, hasWebGpuSolver: solver !== null });
    status.textContent = `完成。目前路線：${route}。${note}`;
    document.documentElement.dataset["ready"] = "1";
  });
}

const canvas = find<HTMLCanvasElement>("#wave");
void solverReady.then(() => {
  if (canvas) canvas.hidden = solver === null;
});

screenForm?.addEventListener("change", updateScreen);
streetForm?.addEventListener("input", () => syncControls(streetForm));
streetForm?.addEventListener("change", updateStreet);
updateScreen();
updateStreet();
