// 決定用哪一條計算路線。純函式：環境能力由呼叫端傳進來。

export type Route = "webgpu" | "wasm" | "analytic";

export interface Capabilities {
  hasWebGpu: boolean;
  hasWasm: boolean;
  /** WebGPU 求解器做好了沒。issue 1 還沒有。 */
  hasWebGpuSolver: boolean;
}

export interface Choice {
  route: Route;
  note: string;
}

export function chooseBackend({ hasWebGpu, hasWasm, hasWebGpuSolver }: Capabilities): Choice {
  if (hasWebGpu && hasWebGpuSolver) {
    return { route: "webgpu", note: "用 WebGPU 模擬。" };
  }
  const waiting = hasWebGpu ? "偵測到 WebGPU，但求解器在下一階段。" : "";
  if (hasWasm) {
    return { route: "wasm", note: `${waiting}${hasWebGpu ? "先用" : "用"} WASM 做低解析度模擬。` };
  }
  return { route: "analytic", note: `${waiting}這個瀏覽器無法使用 WASM，只顯示 Maekawa 公式估算。` };
}
