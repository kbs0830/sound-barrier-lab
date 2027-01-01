// 改造前後兩個方案、四個情境、分享網址。不碰 DOM。
import { SHAPES, type Engine, type Street } from "./shot.ts";
import {
  attenuation,
  BANDS,
  emissionOf,
  fits,
  FLOOR_HEIGHTS,
  HEIGHT_RANGE,
  rowOf,
  sumDb,
  TENTH,
  type Attenuation,
  type Traffic,
  type Transfers,
} from "./street.ts";
import type { Voice } from "./audio/synth.ts";
import { tenths, wallsFit, withWalls } from "./walls.ts";

export type Side = "a" | "b";
/** 一個方案。道路位置兩個方案共用，放在 Setup。 */
export type Plan = Omit<Street, "site"> & Traffic;

export const SOURCES = ["road", "rail"] as const;
export type Source = (typeof SOURCES)[number];

export interface Setup {
  site: Street["site"];
  /** 聲源。兩個方案共用，換聲源時其他設定都留著 */
  source: Source;
  a: Plan;
  b: Plan;
  /** 幾樓 − 1；TENTH 是十樓 */
  floor: number;
  side: Side;
}

export const KMH = [30, 50, 70, 90] as const;

const road = (kmh: number, heavy: number): Plan => ({
  shape: "none",
  height: 0,
  absorptive: false,
  road: "dense",
  kmh,
  heavy,
});

export interface Scenario {
  id: string;
  zh: string;
  en: string;
  noteZh: string;
  noteEn: string;
  setup: Setup;
}

/** 車道、設施、外牆的距離每個情境都相同；尺寸與車流是假設，列在 docs/PHYSICS.md 第 10 節。 */
export const SCENARIOS: readonly Scenario[] = [
  {
    id: "boulevard",
    zh: "主幹道 50→30",
    en: "Main road 50→30",
    noteZh: "市區主幹道，沒有隔音設施，只把時速從 50 降到 30 km。車流量不變。",
    noteEn: "City road, no barrier. Only the speed drops from 50 to 30 km/h at the same flow.",
    setup: { site: "ground", source: "road", a: road(50, 0.1), b: road(30, 0.1), floor: 1, side: "b" },
  },
  {
    id: "viaduct",
    zh: "高架旁加 T 型牆",
    en: "Viaduct, T-top wall",
    noteZh: "橋面離地 7 m，原本只有 1 m 高的實心護欄，改成 3 m 高的 T 型隔音牆。五樓窗戶離地 13.5 m。",
    noteEn: "Deck 7 m above ground. A 1 m solid parapet is replaced by a 3 m T-top wall. 5F window at 13.5 m.",
    setup: {
      site: "elevated",
      source: "road",
      a: { ...road(70, 0.1), shape: "vertical", height: 1 },
      b: { ...road(70, 0.1), shape: "t-top", height: 3 },
      floor: 4,
      side: "b",
    },
  },
  {
    id: "freeway",
    zh: "土堤＋弧形牆",
    en: "Berm + curved barrier",
    noteZh:
      "國道旁 1.5 m 高的草地土堤，頂上再立弧形牆，總高 4.5 m。弧頂只伸向車道 1.5 m，沒有蓋住車道，不是全罩。",
    noteEn: "A 1.5 m grass berm with a curved barrier on top, 4.5 m in total. The curve does not cover the lanes.",
    setup: {
      site: "ground",
      source: "road",
      a: road(90, 0.2),
      b: { ...road(90, 0.2), shape: "berm-arc", height: 4.5 },
      floor: 1,
      side: "b",
    },
  },
  {
    id: "trees",
    zh: "種一排樹",
    en: "One row of trees",
    noteZh: "一排樹，樹冠寬 3 m、離地 2 到 5 m，枝葉照 ISO 9613-2 的衰減算。結果幾乎是 0，不是程式壞掉。",
    noteEn: "One row of trees, crown 3 m wide, 2 to 5 m above ground, ISO 9613-2 foliage. Almost no effect.",
    setup: {
      site: "ground",
      source: "road",
      a: road(50, 0.1),
      b: { ...road(50, 0.1), shape: "trees", height: 5 },
      floor: 1,
      side: "b",
    },
  },
];

export const streetOf = (setup: Setup, side: Side): Street => {
  const { shape, height, walls, absorptive, road: surface } = setup[side];
  const street: Street = { shape, height, ...(walls && { walls }), absorptive, road: surface, site: setup.site };
  // 鐵道用不到路面選項（軌道一律當硬表面），方案裡的值留著給道路用
  return setup.source === "rail" ? { ...street, road: "dense", rail: true } : street;
};

/** 只看兩個方案與道路位置（不看樓層、聲源與正在看哪一邊），用來比對是不是同一組方案 */
export const plansOf = (setup: Setup) => encodeSetup({ ...setup, source: "road", floor: 0, side: "a" });

/** 哪個情境和目前的設定一樣 */
export const scenarioOf = (setup: Setup): Scenario | undefined =>
  SCENARIOS.find((scenario) => plansOf(scenario.setup) === plansOf(setup));

// ── 分享網址 ────────────────────────────────────

/** 自己畫的牆放在高度那一欄：離聲源.高度，單位 0.1 m，用 * 隔開，例如 walls_35.20*80.45 */
const encodeHeight = ({ height, walls }: Plan) =>
  walls ? walls.map((wall) => `${tenths(wall.at)}.${tenths(wall.height)}`).join("*") : height;

const encodePlan = (p: Plan) =>
  [p.shape, encodeHeight(p), p.absorptive ? 1 : 0, p.road, p.kmh, Math.round(p.heavy * 100)].join("_");

/** 道路是預設，不寫進網址，舊連結照樣開 */
export function encodeSetup({ site, source, a, b, floor, side }: Setup): string {
  const params = new URLSearchParams({ site, a: encodePlan(a), b: encodePlan(b), floor: String(floor + 1), side });
  if (source !== "road") params.set("src", source);
  return params.toString();
}

function decodePlan(text: string | null, site: Setup["site"]): Plan | null {
  const [name, tall, absorptive, surface, speed, percent, ...rest] = (text ?? "").split("_");
  const drawn = name === "walls";
  const shape = drawn ? "walls" : SHAPES.find((s) => s === name);
  const kmh = KMH.find((v) => String(v) === speed);
  if (!shape || !kmh || rest.length > 0 || !fits(shape, site)) return null;
  if ((surface !== "dense" && surface !== "porous") || (absorptive !== "0" && absorptive !== "1")) return null;
  const heavy = Number(percent || Number.NaN);
  if (!(heavy >= 0 && heavy <= 50 && Number.isInteger(heavy / 5))) return null;
  const plan: Plan = { shape, height: 0, absorptive: absorptive === "1", road: surface, kmh, heavy: heavy / 100 };
  if (drawn) {
    if (!/^\d+\.\d+(\*\d+\.\d+)*$/.test(tall ?? "")) return null;
    const walls = tall!.split("*").map((wall) => {
      const [at, height] = wall.split(".").map((v) => Number(v) / 10);
      return { at: at!, height: height! };
    });
    return wallsFit(walls, site) ? withWalls(plan, walls) : null;
  }
  const height = Number(tall || Number.NaN);
  const [low, high] = HEIGHT_RANGE[shape];
  // 和畫面上的滑桿同樣的刻度，網址不能放任意數字
  if (!(height >= low && height <= high && Number.isInteger(height * 2))) return null;
  return { ...plan, height };
}

/** 有任何一項不認得就整份不用，不猜。 */
export function decodeSetup(query: string): Setup | null {
  const params = new URLSearchParams(query);
  const [site, side] = [params.get("site"), params.get("side")];
  if ((site !== "ground" && site !== "elevated") || (side !== "a" && side !== "b")) return null;
  const [a, b] = [decodePlan(params.get("a"), site), decodePlan(params.get("b"), site)];
  const floor = Number(params.get("floor")) - 1;
  const source = SOURCES.find((name) => name === (params.get("src") ?? "road"));
  const known = Number.isInteger(floor) && floor >= 0 && (floor < FLOOR_HEIGHTS[site].length || floor === TENTH);
  if (!a || !b || !source || !known) return null;
  return { site, source, a, b, floor, side };
}

// ── 從傳遞量到結果與聲音 ────────────────────────

export type Results = Record<Side, Transfers>;

/** 每層樓改造後比改造前少幾 dB */
export function reduction(
  engine: Pick<Engine, "emission" | "railEmission">,
  setup: Setup,
  { a, b }: Results,
): Attenuation[] {
  const rail = setup.source === "rail";
  return attenuation(engine, a, b, { ...setup.b, rail }, { ...setup.a, rail });
}

/** 音量開到最大時，最大聲的那一層、那個方案的 A 加權方均根聲級（dBFS）。留給尖峰約 20 dB。 */
export const LOUDEST = -24;

/**
 * 選中樓層、選中方案的聲音。所有樓層與兩個方案共用同一個基準，切換時聽到的差距就是算出來的差距。
 * volume 是音量滑桿（dB，0 是最大）。選中的樓層要已經在 results 裡。
 * 道路和鐵道各自定基準，兩種之間的大小聲沒有意義。
 */
export function voiceOf(
  engine: Pick<Engine, "emission" | "railEmission" | "propulsionShare">,
  setup: Setup,
  results: Results,
  volume: number,
): Voice {
  const rail = setup.source === "rail";
  const levels = (side: Side, row: number) =>
    BANDS.map((_, b) => emissionOf(engine, { ...setup[side], rail }, b) + results[side][row]![b]!);
  const loudest = Math.max(
    ...(["a", "b"] as const).flatMap((side) => results[side].map((_, row) => sumDb(levels(side, row)))),
  );
  const { kmh, heavy } = setup[setup.side];
  return {
    levels: levels(setup.side, rowOf(setup.site, setup.floor)).map((level) => level - loudest + LOUDEST + volume),
    propulsion: BANDS.map((_, b) => (rail ? 0 : engine.propulsionShare(kmh, heavy, b))),
    kmh,
    ...(rail && { rail }),
  };
}
