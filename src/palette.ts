// 波形的配色。只影響畫面，不影響計算。顏色是 sRGB 的 0 到 1，直接交給 src/gpu/view.wgsl。
// 紫黃與黑底兩組在模擬色覺缺陷後仍分得出正負，test/palette.test.ts 檢查。

export type Rgb = readonly [number, number, number];

export interface Colors {
  /** 沒有聲壓時的底色 */
  zero: Rgb;
  /** 聲壓高於靜壓 */
  positive: Rgb;
  /** 聲壓低於靜壓 */
  negative: Rgb;
  /** 牆、地面等實心格 */
  solid: Rgb;
}

export const PALETTES = {
  default: { zero: [0.98, 0.98, 0.98], positive: [0.8, 0.3, 0.1], negative: [0.1, 0.35, 0.75], solid: [0.35, 0.35, 0.35] },
  cvd: { zero: [0.98, 0.98, 0.98], positive: [0.9, 0.57, 0.05], negative: [0.24, 0.04, 0.42], solid: [0.35, 0.35, 0.35] },
  contrast: { zero: [0, 0, 0], positive: [1, 0.9, 0], negative: [0, 0.45, 1], solid: [0.8, 0.8, 0.8] },
} as const satisfies Record<string, Colors>;

export type Palette = keyof typeof PALETTES;
export const isPalette = (name: string): name is Palette => Object.hasOwn(PALETTES, name);
