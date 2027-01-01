// 離線把試聽的聲音算出來，用獨立寫的 A 加權濾波器量聲級，和求解器的 dB(A) 差比較。
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  aWeight,
  LIMIT,
  PASS_PERIOD,
  RAMP,
  TRAIN_PERIOD,
  trainEnergy,
  TrafficSynth,
  type Voice,
} from "../src/audio/synth.ts";
import { LOUDEST, reduction, SCENARIOS, voiceOf, type Results, type Setup } from "../src/scenarios.ts";
import { Engine } from "../src/shot.ts";
import { floorAt, type Transfers } from "../src/street.ts";

// 每一項要合成好幾十秒的聲音，慢的機器會超過預設的 5 秒
vi.setConfig({ testTimeout: 60_000 });

const RATE = 48_000;
const read = (path: string) => readFileSync(new URL(path, import.meta.url));
/** 1/70 m 的傳遞量，由 `cargo run --release -p sbl-bench --bin listen` 產生 */
const { fine } = JSON.parse(read("../docs/data/listen.json").toString()) as { fine: Record<string, Transfers> };
const [open, bermArc, trees, parapet, tTop] = [
  "ground-none",
  "ground-berm-arc-4.5",
  "ground-trees-5",
  "elevated-vertical-1",
  "elevated-t-top-3",
].map((name) => fine[name]!);
const RESULTS: Record<string, Results> = {
  boulevard: { a: open!, b: open! },
  viaduct: { a: parapet!, b: tTop! },
  freeway: { a: open!, b: bermArc! },
  trees: { a: open!, b: trees! },
};

let engine: Engine;
beforeAll(async () => {
  engine = (await Engine.load(async () => read("../public/sbl.wasm")))!;
});

/** 一階濾波器（雙線性轉換） */
function onePole(kind: "high" | "low", hz: number) {
  const k = Math.tan((Math.PI * hz) / RATE);
  const a = (k - 1) / (k + 1);
  const b = (kind === "low" ? k : 1) / (k + 1);
  const sign = kind === "low" ? 1 : -1;
  let [x1, y1] = [0, 0];
  return (x: number) => {
    y1 = b * (x + sign * x1) - a * y1;
    x1 = x;
    return y1;
  };
}

/** A 加權方均根（dB，1 kHz 為 0）。IEC 61672-1 的六個極點，和合成器裡的頻域公式各自獨立。 */
function levelA(signal: Float32Array, skip = 0): number {
  const chain = [
    ...[20.6, 20.6, 107.7, 737.9].map((hz) => onePole("high", hz)),
    ...[12194, 12194].map((hz) => onePole("low", hz)),
  ];
  let sum = 0;
  signal.forEach((x, n) => {
    const y = chain.reduce((v, stage) => stage(v), x);
    if (n >= skip) sum += y * y;
  });
  return 10 * Math.log10(sum / (signal.length - skip)) + 2.0;
}

function play(voice: Voice, seconds: number, seed: number) {
  const synth = new TrafficSynth(RATE, seed);
  synth.set(voice);
  // 先跑半秒，讓濾波器與漸變穩定
  synth.render(new Float32Array(RATE / 2));
  const out = new Float32Array(Math.round(seconds * RATE));
  synth.render(out);
  return { out, limited: synth.limited };
}

const peak = (signal: Float32Array) => signal.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** 相鄰兩個取樣最大差多少 */
const jump = (signal: Float32Array) => signal.reduce((m, v, n) => (n ? Math.max(m, Math.abs(v - signal[n - 1]!)) : m), 0);
const at = (setup: Setup, side: "a" | "b", floor: number): Setup => ({ ...setup, side, floor });

describe("量測工具本身", () => {
  it("A 加權濾波器在各頻帶中心和標準值相差 0.1 dB 內", () => {
    for (const [hz, want] of [
      [125, -16.1],
      [250, -8.6],
      [500, -3.2],
      [1000, 0],
      [2000, 1.2],
    ] as const) {
      const sine = Float32Array.from({ length: 2 * RATE }, (_, n) => Math.SQRT2 * Math.sin((2 * Math.PI * hz * n) / RATE));
      expect(Math.abs(levelA(sine, RATE) - want), `${hz} Hz`).toBeLessThan(0.1);
      expect(Math.abs(20 * Math.log10(aWeight(hz)) - want), `${hz} Hz 公式`).toBeLessThan(0.1);
    }
  });
});

describe("試聽的差距等於算出來的差距", () => {
  it.each(SCENARIOS)("$zh：每一層樓的 A 加權方均根差和求解器相差 1 dB 內", ({ id, setup }) => {
    const results = RESULTS[id]!;
    const wanted = reduction(engine, setup, results);
    wanted.forEach(({ total }, floor) => {
      // 兩邊用不同的雜訊，等於使用者在不同時間切換
      const [a, b] = (["a", "b"] as const).map((side, i) =>
        play(voiceOf(engine, at(setup, side, floor), results, 0), 5 * PASS_PERIOD, 2 * floor + i + 1),
      );
      const heard = levelA(a!.out) - levelA(b!.out);
      console.log(`${id} ${floor + 1} 樓：求解器 ${total.toFixed(2)}、試聽 ${heard.toFixed(2)} dB(A)`);
      expect(Math.abs(heard - total)).toBeLessThanOrEqual(1);
      expect(a!.limited || b!.limited, "音量最大時限制器也不動作").toBe(false);
    });
  });

  it("每個頻帶單獨發聲時，聲級等於設定值", () => {
    for (const band of [0, 1, 2, 3, 4]) {
      for (const share of [0, 1]) {
        const levels = [0, 1, 2, 3, 4].map((b) => (b === band ? -30 : -200));
        const { out } = play({ levels, propulsion: Array(5).fill(share), kmh: 50 }, 5 * PASS_PERIOD, 3);
        expect(Math.abs(levelA(out) + 30), `頻帶 ${band}、推進 ${share}`).toBeLessThan(0.5);
      }
    }
  });

  it("最大聲的方案剛好是設定的基準", () => {
    const { setup } = SCENARIOS[0]!;
    const results = RESULTS["boulevard"]!;
    const levels = results.a.map((_, floor) => levelA(play(voiceOf(engine, at(setup, "a", floor), results, 0), 18, 1).out));
    expect(Math.abs(Math.max(...levels) - LOUDEST)).toBeLessThan(0.5);
  });
});

describe("聽力安全", () => {
  const loud: Voice = { levels: [-24, -24, -24, -24, -24], propulsion: [0.5, 0.5, 0.5, 0, 0], kmh: 50 };

  it("沒有設定聲音之前是靜音", () => {
    const out = new Float32Array(RATE);
    new TrafficSynth(RATE).render(out);
    expect(peak(out)).toBe(0);
  });

  it("限制器：訊號遠超過上限時，輸出不超過 −3 dBFS，而且會回報", () => {
    const { out, limited } = play({ ...loud, levels: Array(5).fill(10) }, 4, 1);
    expect(peak(out)).toBeLessThanOrEqual(LIMIT + 1e-6);
    expect(limited).toBe(true);
  });

  it("停止後 30 ms 內完全靜音", () => {
    const synth = new TrafficSynth(RATE);
    synth.set(loud, 0.001);
    synth.render(new Float32Array(RATE));
    synth.set(null);
    synth.render(new Float32Array(Math.round(RAMP * RATE)));
    expect(synth.silent).toBe(true);
    const out = new Float32Array(1000);
    synth.render(out);
    expect(peak(out)).toBe(0);
  });

  // 同一顆種子跑兩份，一份中途切換、一份不切換；相減就只剩切換造成的變化。
  it.each(SCENARIOS)("$zh：切換 A/B 沒有爆音", ({ id, setup }) => {
    const results = RESULTS[id]!;
    const [a, b] = (["a", "b"] as const).map((side) => voiceOf(engine, at(setup, side, setup.floor), results, 0));
    let [steady, during, change, hard] = [0, 0, 0, 0];
    // 換 16 個切換時間點，不同相位都試到
    for (let k = 0; k < 16; k++) {
      const run = (seconds: number | null) => {
        const synth = new TrafficSynth(RATE, 5);
        synth.set(a!);
        synth.render(new Float32Array(4000 + k * 4337));
        if (seconds !== null) synth.set(b!, seconds);
        const out = new Float32Array(Math.round(RAMP * RATE));
        synth.render(out);
        return out;
      };
      const [kept, smooth, abrupt] = [run(null), run(RAMP), run(0)];
      const first = (signal: Float32Array) => Math.abs(signal[0]! - kept[0]!);
      steady = Math.max(steady, jump(kept));
      during = Math.max(during, jump(smooth));
      change = Math.max(change, first(smooth));
      hard = Math.max(hard, first(abrupt));
    }
    console.log(
      `${id}：相鄰取樣最大跳動 不切換 ${steady.toFixed(4)}、切換中 ${during.toFixed(4)}；切換瞬間多出的跳動 漸變 ${change.toExponential(1)}、硬切 ${hard.toExponential(1)}`,
    );
    expect(during).toBeLessThanOrEqual(steady * 1.05);
    expect(change).toBeLessThan(2e-4);
    expect(change).toBeLessThan(hard / 100 + 1e-7);
  });
});

describe("鐵道與十樓的試聽", () => {
  const SCENES: Record<string, readonly [string, string]> = {
    boulevard: ["ground-none", "ground-none"],
    viaduct: ["elevated-vertical-1", "elevated-t-top-3"],
    freeway: ["ground-none", "ground-berm-arc-4.5"],
    trees: ["ground-none", "ground-trees-5"],
  };
  /** 低樓層後面接十樓，和頁面的排法相同 */
  const results = (id: string, prefix: string): Results => {
    const [a, b] = SCENES[id]!.map((name) => [...fine[`${prefix}${name}`]!, ...fine[`tenth-${prefix}${name}`]!]);
    return { a: a!, b: b! };
  };

  it("列車的能量包絡在一個班距裡平均是 1，而且恆為正", () => {
    for (const width of [0.09, 0.4, 1.2]) {
      let [sum, low] = [0, Infinity];
      const points = 20_000;
      for (let i = 0; i < points; i++) {
        const value = trainEnergy((2 * Math.PI * i) / points, width);
        sum += value;
        low = Math.min(low, value);
      }
      expect(sum / points, `${width}`).toBeCloseTo(1, 6);
      expect(low).toBeGreaterThan(0);
    }
  });

  it.each(SCENARIOS)("$zh 換成鐵道（含十樓）：試聽差距和求解器相差 1 dB 內", ({ id, setup }) => {
    const found = results(id, "rail-");
    const rail: Setup = { ...setup, source: "rail" };
    reduction(engine, rail, found).forEach(({ total }, row) => {
      const [a, b] = (["a", "b"] as const).map((side, i) =>
        play(voiceOf(engine, at(rail, side, floorAt(rail.site, row)), found, 0), 2 * TRAIN_PERIOD, 2 * row + i + 1),
      );
      const heard = levelA(a!.out) - levelA(b!.out);
      console.log(`${id} 鐵道 ${floorAt(rail.site, row) + 1} 樓：求解器 ${total.toFixed(2)}、試聽 ${heard.toFixed(2)} dB(A)`);
      expect(Math.abs(heard - total), `第 ${row} 列`).toBeLessThanOrEqual(1);
      expect(a!.limited || b!.limited, "音量最大時限制器也不動作").toBe(false);
    });
  });

  it("道路和鐵道互換沒有爆音", () => {
    const { setup } = SCENARIOS[2]!;
    const voices = (["road", "rail"] as const).map((source) =>
      voiceOf(engine, { ...setup, source }, results("freeway", source === "rail" ? "rail-" : ""), 0),
    );
    for (const [from, to] of [voices, voices.toReversed()]) {
      let [steady, during, change] = [0, 0, 0];
      for (let k = 0; k < 16; k++) {
        const run = (first: Voice, seconds: number | null) => {
          const synth = new TrafficSynth(RATE, 5);
          synth.set(first);
          synth.render(new Float32Array(4000 + k * 27_011));
          if (seconds !== null) synth.set(to!, seconds);
          const out = new Float32Array(Math.round(RAMP * RATE));
          synth.render(out);
          return out;
        };
        const [kept, arrived, smooth] = [run(from!, null), run(to!, null), run(from!, RAMP)];
        // 兩種聲源的高頻多寡不同，基準取前後兩種穩定聲音裡跳動較大的那個
        steady = Math.max(steady, jump(kept), jump(arrived));
        during = Math.max(during, jump(smooth));
        change = Math.max(change, Math.abs(smooth[0]! - kept[0]!));
      }
      console.log(`換聲源：穩定時最大跳動 ${steady.toFixed(4)}、切換中 ${during.toFixed(4)}、切換瞬間多出 ${change.toExponential(1)}`);
      expect(during).toBeLessThanOrEqual(steady * 1.05);
      expect(change).toBeLessThan(2e-4);
    }
  });
});
