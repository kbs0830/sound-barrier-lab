import { tenths, type Wall } from "./walls.ts";

// 包一層 sbl.wasm 的「目前這一次模擬」：載入場景、讀寫緩衝區、在 CPU 上跑。

const BUFFERS = { p: 0, vx: 1, vy: 2, traces: 3, cells: 4, table: 5, probes: 6, wave: 7 } as const;
const INFO = { nx: 0, ny: 1, steps: 2, receivers: 3, dt: 4, dx: 5, cv: 6, cp: 7 } as const;

/** 固定的設施種類。順序和 crates/core/src/street.rs 的 Shape::ALL 相同 */
export const SHAPES = ["none", "vertical", "t-top", "y-top", "arc", "berm", "hedge", "berm-arc", "trees"] as const;
/** walls 是自己畫的牆，不在編號裡 */
export type Shape = (typeof SHAPES)[number] | "walls";

export interface Street {
  shape: Shape;
  /** 設施頂端高度（m）；自己畫的牆不看 */
  height: number;
  /** shape 是 walls 時才有 */
  walls?: readonly Wall[];
  /** 牆面向道路那一側是否吸音 */
  absorptive: boolean;
  road: "dense" | "porous";
  /** 車道在地面，或在離地 7 m 的高架橋面 */
  site: "ground" | "elevated";
  /** 聲源是鐵道：高度在軌頂上方 0.5 m。不寫就是道路 */
  rail?: boolean;
  /** 只算十樓一個接收點，網格加高。不寫就是低樓層 */
  tenth?: boolean;
}

export type ShotInfo = Record<keyof typeof INFO, number>;

type Fn = (...args: number[]) => number;

const NAMES = [
  "sbl_insertion_loss",
  "sbl_load_screen",
  "sbl_load_gate",
  "sbl_load_street",
  "sbl_load_walls",
  "sbl_info",
  "sbl_ptr",
  "sbl_len",
  "sbl_advance",
  "sbl_level",
  "sbl_energy",
  "sbl_transfer",
  "sbl_emission",
  "sbl_rail_emission",
  "sbl_propulsion_share",
] as const;

export class Engine {
  private readonly memory: WebAssembly.Memory;
  private readonly fn: Record<(typeof NAMES)[number], Fn>;

  private constructor(memory: WebAssembly.Memory, fn: Record<(typeof NAMES)[number], Fn>) {
    this.memory = memory;
    this.fn = fn;
  }

  /** 載入失敗（網路、CSP、不支援的指令、缺少匯出）回 null。 */
  static async load(fetchBytes: () => Promise<BufferSource>): Promise<Engine | null> {
    try {
      const { instance } = await WebAssembly.instantiate(await fetchBytes());
      const { exports } = instance;
      const memory = exports["memory"];
      if (!(memory instanceof WebAssembly.Memory)) return null;
      const fn = {} as Record<(typeof NAMES)[number], Fn>;
      for (const name of NAMES) {
        const value = exports[name];
        if (typeof value !== "function") return null;
        fn[name] = value as Fn;
      }
      return new Engine(memory, fn);
    } catch {
      return null;
    }
  }

  insertionLoss(...args: [number, number, number, number, number, number]): number {
    return this.fn.sbl_insertion_loss(...args);
  }

  loadScreen(height: number, dx: number, wall: boolean): ShotInfo {
    return this.loaded(this.fn.sbl_load_screen(height, dx, wall ? 1 : 0));
  }

  /** 0：B；1：A 的試驗場；2：A 的參考場；3：D 剛性；4：D 吸收邊界 */
  loadGate(kind: number): ShotInfo {
    return this.loaded(this.fn.sbl_load_gate(kind));
  }

  loadStreet({ shape, height, walls, absorptive, road, site, rail, tenth }: Street, dx: number): ShotInfo {
    const view = (rail ? 1 : 0) | (tenth ? 2 : 0);
    const rest = [absorptive ? 1 : 0, road === "porous" ? 1 : 0, site === "elevated" ? 1 : 0, view, dx];
    if (shape !== "walls") return this.loaded(this.fn.sbl_load_street(SHAPES.indexOf(shape), height, ...rest));
    if (!walls || walls.length > 3) throw new RangeError("場景參數超出範圍");
    const list = [0, 1, 2].flatMap((i) => (walls[i] ? [tenths(walls[i].at), tenths(walls[i].height)] : [0, 0]));
    return this.loaded(this.fn.sbl_load_walls(...list, ...rest));
  }

  private loaded(ok: number): ShotInfo {
    if (ok !== 1) throw new RangeError("場景參數超出範圍");
    const info = {} as ShotInfo;
    for (const [key, index] of Object.entries(INFO)) info[key as keyof ShotInfo] = this.fn.sbl_info(index);
    return info;
  }

  /** 直接指向 wasm 記憶體。wasm 記憶體長大或載入新場景之後就失效，用完即丟，不要留著。 */
  view(name: "cells" | "probes"): Uint32Array<ArrayBuffer>;
  view(name: "p" | "vx" | "vy" | "traces" | "table" | "wave"): Float32Array<ArrayBuffer>;
  view(name: keyof typeof BUFFERS): Uint32Array<ArrayBuffer> | Float32Array<ArrayBuffer> {
    const at = this.fn.sbl_ptr(BUFFERS[name]) >>> 0;
    const length = this.fn.sbl_len(BUFFERS[name]) >>> 0;
    const buffer = this.memory.buffer as ArrayBuffer;
    return name === "cells" || name === "probes"
      ? new Uint32Array(buffer, at, length)
      : new Float32Array(buffer, at, length);
  }

  /** 在 CPU 上最多再跑 n 步，回傳累計步數。 */
  advance(n: number): number {
    return this.fn.sbl_advance(n);
  }

  level(receiver: number, freq: number): number {
    return this.fn.sbl_level(receiver, freq);
  }

  /** 八度音程聲壓級，相對於自由場 1 m；band 0 到 4 是 125 Hz 到 2 kHz */
  transfer(receiver: number, band: number): number {
    return this.fn.sbl_transfer(receiver, band);
  }

  /** 每公尺車道的 A 加權聲功率級 */
  emission(kmh: number, heavy: number, band: number): number {
    return this.fn.sbl_emission(kmh, heavy, band);
  }

  /** 鐵道車輛在一個頻帶的 A 加權聲級，基準任意，只能相減 */
  railEmission(kmh: number, band: number): number {
    return this.fn.sbl_rail_emission(kmh, band);
  }

  /** 推進噪音占這個頻帶能量的比例（0 到 1） */
  propulsionShare(kmh: number, heavy: number, band: number): number {
    return this.fn.sbl_propulsion_share(kmh, heavy, band);
  }

  energy(): number {
    return this.fn.sbl_energy();
  }
}
