import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { GpuSolver } from "../src/gpu/solver.ts";
import { Engine, SHAPES, type Street } from "../src/shot.ts";
import { attenuation, BANDS, BASE_TRAFFIC, BASELINE, HEIGHT_RANGE, runStreet, whenVisible } from "../src/street.ts";

const bytes = readFileSync(new URL("../public/sbl.wasm", import.meta.url));
let engine: Engine;
beforeAll(async () => {
  engine = (await Engine.load(async () => bytes))!;
});

/** 只看 dB(A) 的手算對照，權重與係數和 docs/PHYSICS.md 第 7 節的表相同。 */
const sumDb = (levels: number[]) => 10 * Math.log10(levels.reduce((sum, l) => sum + 10 ** (l / 10), 0));

describe("車流頻譜", () => {
  it("大車 10%、50 km/h 合計 83.4 dB(A)，和文件的表一致", () => {
    expect(sumDb(BANDS.map((_, b) => engine.emission(50, 0.1, b)))).toBeCloseTo(83.38, 1);
  });

  it("超出範圍回 NaN", () => {
    expect(engine.emission(10, 0.1, 0)).toBeNaN();
    expect(engine.emission(50, 2, 0)).toBeNaN();
    expect(engine.emission(50, 0.1, 5)).toBeNaN();
  });
});

describe("相對衰減", () => {
  const flat = [[0, 0, 0, 0, 0]];

  it("和基準一模一樣時全部是 0", () => {
    const [row] = attenuation(engine, flat, flat, BASE_TRAFFIC);
    expect(row!.total).toBeCloseTo(0, 9);
    expect(row!.bands.every((v) => Math.abs(v) < 1e-9)).toBe(true);
  });

  it("每個頻帶都少 10 dB，合計也少 10 dB", () => {
    const [row] = attenuation(engine, flat, [[-10, -10, -10, -10, -10]], BASE_TRAFFIC);
    expect(row!.total).toBeCloseTo(10, 9);
  });

  it("降速讓合計變小聲，但大車 10% 時 125 Hz 在 50 → 30 km/h 反而變大", () => {
    const [slow, middle, fast] = [30, 50, 70].map(
      (kmh) => attenuation(engine, flat, flat, { kmh, heavy: 0.1 })[0]!,
    );
    expect(slow!.total).toBeGreaterThan(middle!.total);
    expect(middle!.total).toBeGreaterThan(fast!.total);
    expect(slow!.bands[0]).toBeLessThan(0);
  });
});

describe("場景", () => {
  it("每種設施在允許的高度兩端都載得進去，超出就拒絕", () => {
    for (const shape of SHAPES) {
      const [low, high] = HEIGHT_RANGE[shape];
      const street = (height: number): Street => ({ shape, height, absorptive: true, road: "porous", site: "ground" });
      for (const height of [low, high]) expect(engine.loadStreet(street(height), 0.1).receivers).toBe(3);
      if (shape !== "none") {
        expect(() => engine.loadStreet(street(high + 0.5), 0.1)).toThrow(RangeError);
        expect(() => engine.loadStreet(street(low - 0.25), 0.1)).toThrow(RangeError);
      }
    }
  });

  it("沒有 GPU 時分段跑，中途取消回 null", async () => {
    let frames = 0;
    const result = await runStreet(engine, null, BASELINE, {
      animate: false,
      progress: () => {},
      frame: async () => void frames++,
      cancelled: () => frames > 3,
    });
    expect(result).toBeNull();
    expect(frames).toBe(4);
  });

  it("GPU 跑到一半失效就丟錯，讓呼叫端改用 WASM", async () => {
    const gpu = { lost: true, load: vi.fn(), submit: vi.fn() } as unknown as GpuSolver;
    const pace = { animate: false, progress: () => {}, frame: async () => {}, cancelled: () => false };
    await expect(runStreet(engine, gpu, BASELINE, pace)).rejects.toThrow("失效");
    expect(gpu.submit).not.toHaveBeenCalled();
  });
});

describe("分頁隱藏時暫停", () => {
  it("隱藏時一直等，看得見才繼續，而且會移除監聽", async () => {
    const doc = Object.assign(new EventTarget(), { hidden: true });
    const remove = vi.spyOn(doc, "removeEventListener");
    let resumed = false;
    const waiting = whenVisible(doc as unknown as Document).then(() => (resumed = true));
    doc.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(resumed).toBe(false);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await waiting;
    expect(resumed).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
  });
});
