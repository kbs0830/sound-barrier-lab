// 決定用哪一條計算路線。純函式：環境能力由呼叫端傳進來。

import { MESSAGES } from "./i18n.ts";

export type Route = "webgpu" | "wasm" | "analytic";

export interface Capabilities {
  hasWebGpu: boolean;
  hasWasm: boolean;
  /** 真的拿到裝置、著色器也編譯成功 */
  hasWebGpuSolver: boolean;
}

export interface Choice {
  route: Route;
  note: string;
}

export function chooseBackend({ hasWebGpu, hasWasm, hasWebGpuSolver }: Capabilities): Choice {
  const route: Route = hasWebGpu && hasWebGpuSolver ? "webgpu" : hasWasm ? "wasm" : "analytic";
  // 頁面依目前語言自己組說明，這裡給的是中文版
  return { route, note: MESSAGES["zh-TW"].routeNote(route, hasWebGpu && route !== "webgpu") };
}
