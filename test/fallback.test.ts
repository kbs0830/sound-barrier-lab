// 門檻 E：三種環境都要有結果。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultGeometry, FREQS, HEIGHTS } from "../src/analytic.ts";
import { chooseBackend } from "../src/backend.ts";
import { compute, simulateWith } from "../src/engine.ts";
import { Engine } from "../src/shot.ts";

const bytes = readFileSync(new URL("../public/sbl.wasm", import.meta.url));
const real = async () => simulateWith((await Engine.load(async () => bytes))!);

describe("E：後備路線", () => {
  it("有 WebGPU 但拿不到裝置：誠實說明，用 WASM", async () => {
    const result = compute(3, await real(), { hasWebGpu: true, hasWebGpuSolver: false });
    expect(result.choice.route).toBe("wasm");
    expect(result.choice.note).toContain("拿不到可用的顯示卡");
    expect(result.rows.every((r) => Number.isFinite(r.simulated) && Number.isFinite(r.maekawa))).toBe(true);
  });

  it("沒有 WebGPU：用 WASM", async () => {
    const result = compute(3, await real(), { hasWebGpu: false, hasWebGpuSolver: false });
    expect(result.choice.route).toBe("wasm");
    expect(result.choice.note).not.toContain("WebGPU");
  });

  it("連 WASM 也沒有：用解析公式", () => {
    const result = compute(3, null, { hasWebGpu: false, hasWebGpuSolver: false });
    expect(result.choice.route).toBe("analytic");
    expect(result.rows).toHaveLength(FREQS.length);
    expect(result.rows.every((r) => r.simulated === null && Number.isFinite(r.maekawa))).toBe(true);
  });

  it.each([
    ["下載失敗", () => Promise.reject(new Error("offline"))],
    ["內容不是 WASM", async () => new Uint8Array([1, 2, 3])],
    ["沒有需要的匯出", async () => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])],
  ])("WASM %s 時退到解析公式", async (_, fetchBytes) => {
    expect(await Engine.load(fetchBytes)).toBeNull();
    expect(compute(4, null, { hasWebGpu: false, hasWebGpuSolver: false }).choice.route).toBe("analytic");
  });

  it("模擬中途丟例外或回 NaN 也退到解析公式", () => {
    const broken = [
      () => Number.NaN,
      () => {
        throw new WebAssembly.RuntimeError("unreachable");
      },
    ];
    for (const simulate of broken) {
      expect(compute(5, simulate, { hasWebGpu: false, hasWebGpuSolver: false }).choice.route).toBe("analytic");
    }
  });

  it("GPU 拿到裝置但算到一半失敗：退到解析公式，不會顯示空的 webgpu 結果", () => {
    const result = compute(3, () => Number.NaN, { hasWebGpu: true, hasWebGpuSolver: true });
    expect(result.choice.route).toBe("analytic");
  });

  it("決定路線的純函式：拿到裝置才走 webgpu", () => {
    const caps = { hasWebGpu: true, hasWasm: true, hasWebGpuSolver: true };
    expect(chooseBackend(caps).route).toBe("webgpu");
  });
});

describe("提交的 WASM", () => {
  // 低解析度模擬和精確解的差距上限；實測數字寫在 docs/PHYSICS.md
  const exact: Record<number, readonly number[]> = {
    3: [14.08, 16.92, 19.88, 22.87],
    4: [16.57, 19.53, 22.53, 25.53],
    5: [18.42, 21.41, 24.42, 27.43],
  };

  it.each(HEIGHTS)("牆高 %d m 和精確解相差在 2 dB 內", async (height) => {
    const simulate = await real();
    FREQS.forEach((freq, i) => {
      const got = simulate!(defaultGeometry(height), freq);
      expect(Math.abs(got - exact[height]![i]!), `${freq} Hz：${got}`).toBeLessThanOrEqual(2);
    });
  });

  it("超出範圍與 NaN 回 NaN", async () => {
    const simulate = (await real())!;
    const g = defaultGeometry(3);
    expect(simulate(g, 100)).toBeNaN();
    expect(simulate(g, 3000)).toBeNaN();
    expect(simulate(g, Number.NaN)).toBeNaN();
    expect(simulate({ ...g, height: 50 }, 500)).toBeNaN();
    expect(simulate({ ...g, height: Number.NaN }, 500)).toBeNaN();
    expect(simulate({ ...g, source: [1, 0.5] }, 500)).toBeNaN();
    expect(simulate({ ...g, receiver: [5, Number.POSITIVE_INFINITY] }, 500)).toBeNaN();
  });
});
