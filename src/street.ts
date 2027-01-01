// 街道剖面的執行流程：載入場景 → 分段跑（GPU 或 CPU）→ 取出傳遞量 → 配上車流頻譜。
// 不碰 DOM；等待畫面更新、是否看得見由呼叫端傳進來，測試才能替換。

import type { GpuSolver } from "./gpu/solver.ts";
import type { Engine, Shape, Street } from "./shot.ts";

export const BANDS = [125, 250, 500, 1000, 2000] as const;
/** 各樓層接收點離地高度（m）。和 crates/core/src/street.rs 相同。 */
export const FLOOR_HEIGHTS = { ground: [1.5, 4.5, 7.5], elevated: [1.5, 4.5, 7.5, 10.5, 13.5] } as const;
/** 樓層用「幾樓 − 1」表示。十樓要加高網格另外算，不在 FLOOR_HEIGHTS 裡 */
export const TENTH = 9;
export const TENTH_HEIGHT = 28.5;

/** 這層樓在傳遞量裡是第幾列；十樓接在低樓層後面 */
export const rowOf = (site: Street["site"], floor: number) => (floor === TENTH ? FLOOR_HEIGHTS[site].length : floor);
/** rowOf 反過來 */
export const floorAt = (site: Street["site"], row: number) => (row === FLOOR_HEIGHTS[site].length ? TENTH : row);
export const heightOf = (site: Street["site"], floor: number) =>
  floor === TENTH ? TENTH_HEIGHT : FLOOR_HEIGHTS[site][floor]!;

/** 鐵道聲源離軌頂的高度（m）；軌頂假設和路面齊平。和 crates/core/src/street.rs 相同 */
export const RAIL_SOURCE_HEIGHT = 0.5;
/** 鐵道係數適用的車速；比下限慢是外插 */
export const RAIL_SPEEDS = [40, 100] as const;

/** 驗證過的格距（2 kHz 一個波長 12 格） */
export const DX_GPU = 1 / 70;
/** WASM 的低解析度格距（2 kHz 一個波長約 7 格） */
export const DX_CPU = 1 / 40;

export const BASELINE: Street = { shape: "none", height: 0, absorptive: false, road: "dense", site: "ground" };

/** 每種設施可用的高度（m）。和 crates/core/src/street.rs 的 Shape::heights 相同。 */
export const HEIGHT_RANGE: Record<Shape, readonly [number, number]> = {
  none: [0, 0],
  vertical: [0.5, 6],
  "t-top": [1.5, 6],
  "y-top": [1.5, 6],
  arc: [2, 6],
  berm: [0.5, 1.5],
  hedge: [0.5, 2],
  "berm-arc": [3.5, 6],
  trees: [3, 6],
  walls: [0, 0],
};

/** 土堤與植物不會長在橋面上。 */
export const fits = (shape: Shape, site: Street["site"]) =>
  site === "ground" || !["berm", "hedge", "berm-arc", "trees"].includes(shape);

/** 剖面圖涵蓋的範圍（m）：整個 1/70 m 網格，含吸收邊界。x = 0 是固定設施靠建築那一面。 */
export const SECTION = {
  left: -7 - 20 / 70,
  bottom: -2 / 70,
  width: 1214 / 70,
  height: { ground: 687 / 70, elevated: 1107 / 70 },
} as const;
/** 聲源的 x、接收點的 x、外牆的 x（m） */
export const [SOURCE_X, RECEIVER_X, FACADE_X] = [-5, 9, 10] as const;
/** 路面離地（m） */
export const ROAD_Y = { ground: 0, elevated: 7 } as const;

export interface Traffic {
  kmh: number;
  /** 大車比例，0 到 1。鐵道用不到 */
  heavy: number;
  /** 聲源是鐵道 */
  rail?: boolean;
}

/** 比較的基準車流 */
export const BASE_TRAFFIC: Traffic = { kmh: 50, heavy: 0.1 };

/** 依「接收點、頻帶」排列的傳遞量（dB，相對於自由場 1 m） */
export type Transfers = number[][];

export interface Attenuation {
  /** 各頻帶比基準少幾 dB */
  bands: number[];
  /** 五個頻帶合計的 A 加權值比基準少幾 dB */
  total: number;
}

export const sumDb = (levels: number[]) => 10 * Math.log10(levels.reduce((sum, l) => sum + 10 ** (l / 10), 0));

/** 一個頻帶的 A 加權聲源聲級。道路與鐵道的基準不同，兩種之間不能相減 */
export const emissionOf = (
  engine: Pick<Engine, "emission" | "railEmission">,
  { kmh, heavy, rail }: Traffic,
  band: number,
) => (rail ? engine.railEmission(kmh, band) : engine.emission(kmh, heavy, band));

/** 改造後比改造前（預設是基準車流），每個接收點少多少。車速改變時只要重算這裡，不用重跑波動。 */
export function attenuation(
  engine: Pick<Engine, "emission" | "railEmission">,
  baseline: Transfers,
  current: Transfers,
  traffic: Traffic,
  from: Traffic = BASE_TRAFFIC,
): Attenuation[] {
  const spectrum = (of: Traffic) => BANDS.map((_, b) => emissionOf(engine, of, b));
  const [before, after] = [spectrum(from), spectrum(traffic)];
  return baseline.map((base, r) => {
    const was = base.map((t, b) => t + before[b]!);
    const to = current[r]!.map((t, b) => t + after[b]!);
    return { bands: was.map((l, b) => l - to[b]!), total: sumDb(was) - sumDb(to) };
  });
}

export interface Pace {
  /** 等到下一個畫面；分頁隱藏時不會完成，模擬就停在那裡，GPU 沒有工作 */
  frame(): Promise<void>;
  progress(done: number, steps: number): void;
  /** 要不要把波畫出來 */
  animate: boolean;
  cancelled(): boolean;
}

/** 前半段波還在畫面裡，放慢給人看；之後只剩回音，加快跑完。 */
const SHOW_STEPS = 1600;
const SLOW = 16;
const FAST = 96;
/** CPU 版每次最多占住主執行緒多久（毫秒） */
const CPU_SLICE_MS = 24;

/** 跑一次街道剖面。中途取消回 null。GPU 失效時丟錯，由呼叫端改用 CPU。 */
export async function runStreet(
  engine: Engine,
  gpu: GpuSolver | null,
  street: Street,
  pace: Pace,
): Promise<Transfers | null> {
  const info = engine.loadStreet(street, gpu ? DX_GPU : DX_CPU);
  gpu?.load(engine, info);
  let done = 0;
  while (done < info.steps) {
    await pace.frame();
    if (pace.cancelled()) return null;
    if (gpu) {
      if (gpu.lost) throw new Error("WebGPU 裝置失效");
      gpu.submit(pace.animate && done < SHOW_STEPS ? SLOW : FAST, pace.animate);
      done = gpu.done;
      // 等這一批做完再排下一批，慢的顯示卡才不會越積越多
      await gpu.device.queue.onSubmittedWorkDone();
    } else {
      const until = performance.now() + CPU_SLICE_MS;
      do done = engine.advance(4);
      while (done < info.steps && performance.now() < until);
    }
    pace.progress(done, info.steps);
  }
  await gpu?.finish(engine);
  if (gpu?.lost) throw new Error("WebGPU 裝置失效");
  return Array.from({ length: info.receivers }, (_, r) => BANDS.map((_band, b) => engine.transfer(r, b)));
}

/** 繞射波快到外牆的時刻（模擬時間約 37 ms） */
const STILL_STEP = 1500;

/** 跑完之後聲音已經離開，畫面是空的；重跑一小段，停在看得出繞射的那一格。Engine 要還載著同一個場景。 */
export function showStill(engine: Engine, gpu: GpuSolver): void {
  if (!gpu.info) return;
  gpu.load(engine, gpu.info);
  while (gpu.done < STILL_STEP) gpu.submit(Math.min(FAST, STILL_STEP - gpu.done), gpu.done + FAST >= STILL_STEP);
}

/** 等到分頁看得見為止。 */
export function whenVisible(doc: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">): Promise<void> {
  if (!doc.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (doc.hidden) return;
      doc.removeEventListener("visibilitychange", check);
      resolve();
    };
    doc.addEventListener("visibilitychange", check);
  });
}
