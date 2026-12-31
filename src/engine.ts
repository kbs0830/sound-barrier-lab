// 算一列插入損失；任何一步失敗都退到解析公式。

import { defaultGeometry, FREQS, maekawa, type Geometry } from "./analytic.ts";
import { chooseBackend, type Choice } from "./backend.ts";
import type { Engine } from "./shot.ts";

export type Simulate = (geometry: Geometry, freq: number) => number;

export const simulateWith =
  (engine: Engine): Simulate =>
  ({ height, source, receiver }, freq) =>
    engine.insertionLoss(height, ...source, ...receiver, freq);

export interface Row {
  freq: number;
  /** 模擬的插入損失（dB）；沒有模擬時是 null */
  simulated: number | null;
  maekawa: number;
}

export interface Result {
  choice: Choice;
  rows: Row[];
}

export function compute(
  height: number,
  simulate: Simulate | null,
  env: { hasWebGpu: boolean; hasWebGpuSolver: boolean },
): Result {
  const geometry = defaultGeometry(height);
  let values: number[] | null = null;
  if (simulate) {
    try {
      values = FREQS.map((freq) => simulate(geometry, freq));
      if (!values.every(Number.isFinite)) values = null;
    } catch {
      values = null;
    }
  }
  return {
    choice: chooseBackend({
      hasWebGpu: env.hasWebGpu,
      // 沒有模擬值就只剩公式，不管環境有什麼
      hasWebGpuSolver: env.hasWebGpuSolver && values !== null,
      hasWasm: values !== null,
    }),
    rows: FREQS.map((freq, i) => ({
      freq,
      simulated: values?.[i] ?? null,
      maekawa: maekawa(geometry, freq),
    })),
  };
}
