// 載入 WASM、算一列結果；任何一步失敗都退到解析公式。

import { defaultGeometry, FREQS, maekawa, type Geometry } from "./analytic.ts";
import { chooseBackend, type Choice } from "./backend.ts";

export type Simulate = (geometry: Geometry, freq: number) => number;

/** 載入失敗（網路、CSP、不支援的指令）回 null。 */
export async function loadWasm(fetchBytes: () => Promise<BufferSource>): Promise<Simulate | null> {
  try {
    const { instance } = await WebAssembly.instantiate(await fetchBytes());
    const fn = instance.exports["sbl_insertion_loss"];
    if (typeof fn !== "function") return null;
    return ({ height, source, receiver }, freq) =>
      (fn as (...args: number[]) => number)(height, ...source, ...receiver, freq);
  } catch {
    return null;
  }
}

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
  env: { hasWebGpu: boolean },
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
    choice: chooseBackend({ hasWebGpu: env.hasWebGpu, hasWasm: values !== null, hasWebGpuSolver: false }),
    rows: FREQS.map((freq, i) => ({
      freq,
      simulated: values?.[i] ?? null,
      maekawa: maekawa(geometry, freq),
    })),
  };
}
