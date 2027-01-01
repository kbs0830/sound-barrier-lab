// 自己畫的直立牆：能放哪裡、怎麼對齊、和固定設施怎麼互換。不碰 DOM。
// 範圍和 crates/core/src/street.rs 的 walls_fit 相同；理由見 docs/PHYSICS.md 第 12 節。

import type { Shape, Street } from "./shot.ts";
import {
  HEIGHT_RANGE,
  RAIL_SOURCE_HEIGHT,
  RECEIVER_X,
  ROAD_Y,
  SOURCE_X,
  TENTH_HEIGHT,
} from "./street.ts";

/** 一段牆，厚 0.2 m。兩個數字都是 0.1 m 的整數倍，在 1/70 m 與 1/40 m 兩種格距都剛好落在格線上。 */
export interface Wall {
  /** 靠建築那一面離聲源的水平距離（m） */
  at: number;
  /** 從路面算起（m） */
  height: number;
}

type Site = Street["site"];
type Plan = Pick<Street, "shape" | "height" | "absorptive" | "walls">;

export const MAX_WALLS = 3;
export const WALL_THICKNESS = 0.2;
export const WALL_AT: Record<Site, readonly [number, number]> = { ground: [1.2, 12], elevated: [1.2, 5] };
export const WALL_HEIGHT = [0.5, 6] as const;
/** 兩段牆的位置至少差多少（m） */
export const WALL_SPACING = 0.7;
/** 固定設施的位置（m） */
export const FIXED_AT = 5;
/** 固定設施的高度刻度（m），和滑桿相同 */
const FIXED_STEP = 0.5;

export const tenths = (metres: number) => Math.round(metres * 10);
const snap = (metres: number) => tenths(metres) / 10;

/** 為什麼不能照使用者要的放 */
export type Limit = "source" | "receiver" | "deck" | "low" | "high" | "spacing" | "fixed";

export const LIMITS: Record<Limit, readonly [string, string]> = {
  source: ["再靠近，牆就壓到聲源，算不準", "Too close to the source to be accurate"],
  receiver: ["再過去太靠近窗戶前的接收點，算不準", "Too close to the receivers to be accurate"],
  deck: ["牆只能立在橋面上，不能超出橋邊", "Walls must stand on the viaduct deck"],
  low: ["牆高最少 0.5 m，再矮算不準", "Minimum height is 0.5 m"],
  high: ["牆高最多 6 m，再高沒有驗證過", "Maximum height is 6 m; taller walls are not validated"],
  spacing: ["兩段牆中間至少要空 0.5 m，太近算不準", "Leave at least 0.5 m between walls"],
  fixed: ["已經到這種設施的高度上限或下限", "This barrier type has reached its height limit"],
};

const clear = (at: number, others: readonly Wall[]) =>
  others.every((other) => Math.abs(tenths(at) - tenths(other.at)) >= tenths(WALL_SPACING));

/** 離想要的位置最近、放得下的牆。reason 是被擋下的原因；整段路都放不下時回 null。 */
export function placeWall(
  wanted: Wall,
  others: readonly Wall[],
  site: Site,
): { wall: Wall; reason: Limit | null } | null {
  const [near, far] = WALL_AT[site];
  const [low, high] = WALL_HEIGHT;
  let reason: Limit | null = null;
  let [at, height] = [snap(wanted.at), snap(wanted.height)];
  if (height < low) [height, reason] = [low, "low"];
  if (height > high) [height, reason] = [high, "high"];
  if (at < near) [at, reason] = [near, "source"];
  if (at > far) [at, reason] = [far, site === "elevated" ? "deck" : "receiver"];
  if (!clear(at, others)) {
    const free = Array.from({ length: tenths(far) - tenths(near) + 1 }, (_, i) => (tenths(near) + i) / 10)
      .filter((spot) => clear(spot, others))
      .toSorted((a, b) => Math.abs(a - wanted.at) - Math.abs(b - wanted.at));
    if (free[0] === undefined) return null;
    [at, reason] = [free[0], "spacing"];
  }
  return { wall: { at, height }, reason };
}

/** 按「新增」時放在哪裡：先試原本設施的位置，再試後面與前面，最後從頭找。 */
export function spareWall(others: readonly Wall[], site: Site): Wall | null {
  if (others.length >= MAX_WALLS) return null;
  for (const at of [FIXED_AT, 8, 3]) {
    const found = placeWall({ at, height: 3 }, others, site);
    if (found && !found.reason) return found.wall;
  }
  return placeWall({ at: FIXED_AT, height: 3 }, others, site)?.wall ?? null;
}

/** 每段都在格線與範圍內、彼此不會太近 */
export const wallsFit = (walls: readonly Wall[], site: Site) =>
  walls.length > 0 &&
  walls.length <= MAX_WALLS &&
  walls.every((wall, i) => {
    const placed = placeWall(wall, walls.toSpliced(i, 1), site);
    return placed?.reason === null && placed.wall.at === wall.at && placed.wall.height === wall.height;
  });

/** 可以左右移動的牆。固定位置的直立牆就是離聲源 5 m 的一段；其他設施回空的。 */
export const wallsOf = ({ shape, height, walls }: Plan): readonly Wall[] =>
  shape === "walls" ? (walls ?? []) : shape === "vertical" ? [{ at: FIXED_AT, height }] : [];

/** 只能改高度的設施 */
export const isFixed = (shape: Shape) => !["none", "vertical", "walls"].includes(shape);

/**
 * 換成這些牆，由近到遠排好。同一組牆只有一種寫法：沒有牆就是「沒有設施」，
 * 和直立牆同位置、同刻度的一段就是「直立牆」，網址、快取與情境才對得起來。
 */
export function withWalls<P extends Plan>(plan: P, list: readonly Wall[]): P {
  const { walls: _, ...rest } = plan;
  const sorted = list.toSorted((a, b) => a.at - b.at);
  const [first] = sorted;
  if (!first) return { ...rest, shape: "none", height: 0, absorptive: false } as unknown as P;
  if (sorted.length === 1 && first.at === FIXED_AT && tenths(first.height) % tenths(FIXED_STEP) === 0) {
    return { ...rest, shape: "vertical", height: first.height } as unknown as P;
  }
  return { ...rest, shape: "walls", height: 0, walls: sorted } as unknown as P;
}

/** 固定設施的高度：對齊刻度、留在範圍內 */
export function fixedHeight(shape: Shape, wanted: number): { height: number; reason: Limit | null } {
  const [low, high] = HEIGHT_RANGE[shape];
  const height = Math.round(wanted / FIXED_STEP) * FIXED_STEP;
  if (height < low) return { height: low, reason: "fixed" };
  return height > high ? { height: high, reason: "fixed" } : { height, reason: null };
}

// ── 畫外框用的幾何（m，y 往上，x = 0 是固定設施靠建築那一面） ──

const box = (x0: number, x1: number, y0: number, y1: number) => `M${x0} ${y0}H${x1}V${y1}H${x0}Z`;

/** 設施的外框，SVG 路徑。尺寸和 crates/core/src/street.rs 相同；只是示意線，不參與計算。 */
export function outlines(plan: Plan): string[] {
  const h = plan.height;
  const arc = `M0 ${h - 1.5}A1.5 1.5 0 0 1 -1.5 ${h}V${h - 0.2}A1.3 1.3 0 0 0 -0.2 ${h - 1.5}`;
  switch (plan.shape) {
    case "none":
      return [];
    case "vertical":
    case "walls":
      return wallsOf(plan).map(({ at, height }) => {
        const x = at - FIXED_AT;
        return box(x - WALL_THICKNESS, x, 0, height);
      });
    case "t-top":
      return [`M-0.2 0H0V${h - 0.2}H0.4V${h}H-0.6V${h - 0.2}H-0.2Z`];
    case "y-top":
      return [`M-0.2 0H0V${h - 0.5}L0.5 ${h}H0.2L-0.1 ${h - 0.35}L-0.4 ${h}H-0.7L-0.2 ${h - 0.5}Z`];
    case "arc":
      return [`${arc}V0H0Z`];
    case "berm":
      return [`M${-0.5 - 1.5 * h} 0H${0.5 + 1.5 * h}L0.5 ${h}H-0.5Z`];
    case "berm-arc":
      return ["M-2.75 0H2.75L0.5 1.5H-0.5Z", `${arc}V1.5H0Z`];
    case "hedge":
      return [box(-0.5, 0.5, 0, h)];
    case "trees":
      return [box(-1.5, 1.5, 2, h)];
  }
}

/** 道路聲源離路面（m） */
export const ROAD_SOURCE_HEIGHT = 0.05;

/** 每種固定設施最靠車道那一側的 x（m） */
const NEAR_EDGE: Partial<Record<Shape, number>> = {
  vertical: -WALL_THICKNESS,
  "t-top": -0.6,
  "y-top": -0.75,
  arc: -1.5,
  "berm-arc": -1.5,
  berm: -0.5,
  hedge: -0.5,
  trees: -1.5,
};

/**
 * 十樓看聲源的視線，在設施上方還有幾公尺（負數是被擋住）。沒有設施回 null。
 * 視線往建築一路升高，所以只要看最靠車道那一側，得到的是最小值。
 */
export function tenthClearance(plan: Plan, site: Site, rail: boolean): number | null {
  const source = ROAD_Y[site] + (rail ? RAIL_SOURCE_HEIGHT : ROAD_SOURCE_HEIGHT);
  const above = (x: number, height: number) =>
    source + ((TENTH_HEIGHT - source) * (x - SOURCE_X)) / (RECEIVER_X - SOURCE_X) - (ROAD_Y[site] + height);
  const near = NEAR_EDGE[plan.shape];
  if (near !== undefined) return above(near, plan.height);
  const walls = wallsOf(plan);
  return walls.length === 0
    ? null
    : Math.min(...walls.map((wall) => above(SOURCE_X + wall.at - WALL_THICKNESS, wall.height)));
}
