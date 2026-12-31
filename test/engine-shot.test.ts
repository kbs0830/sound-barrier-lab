import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Engine } from "../src/shot.ts";

const bytes = readFileSync(new URL("../public/sbl.wasm", import.meta.url));
const load = async () => (await Engine.load(async () => bytes))!;

describe("WASM 的單次模擬介面", () => {
  it("分段跑和一次跑完，接收紀錄逐位元相同", async () => {
    const engine = await load();
    const { steps } = engine.loadScreen(3, 0.1, true);
    engine.advance(steps);
    const whole = engine.view("traces").slice();
    engine.loadScreen(3, 0.1, true);
    let done = 0;
    while (done < steps) done = engine.advance(37);
    expect(engine.view("traces")).toEqual(whole);
    expect(whole.some((v) => v !== 0)).toBe(true);
  });

  it("緩衝區長度和網格相符", async () => {
    const engine = await load();
    const { nx, ny, steps, receivers } = engine.loadScreen(3, 0.1, true);
    expect(engine.view("p")).toHaveLength(nx * ny);
    expect(engine.view("cells")).toHaveLength(nx * ny);
    expect(engine.view("table")).toHaveLength(16 * 8 + 4 * (nx + ny));
    expect(engine.view("probes")).toHaveLength(8 * (receivers + 1));
    expect(engine.view("wave")).toHaveLength(steps);
  });

  it("超出範圍就丟錯，不留下半套場景", async () => {
    const engine = await load();
    expect(() => engine.loadScreen(Number.NaN, 0.1, true)).toThrow(RangeError);
    expect(() => engine.loadScreen(3, 0, true)).toThrow(RangeError);
    expect(engine.advance(10)).toBe(0);
    expect(engine.level(0, 500)).toBeNaN();
  });
});
