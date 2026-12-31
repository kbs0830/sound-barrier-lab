import { describe, expect, it } from "vitest";
import { PALETTES, type Rgb } from "../src/palette.ts";

// Machado, Oliveira, Fernandes (2009) 的色覺缺陷模擬矩陣，嚴重度 1.0，用在線性 RGB。
const VISION = {
  normal: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  protan: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deutan: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  tritan: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
} as const;

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clamp = (c: number) => Math.min(1, Math.max(0, c));

const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** 模擬之後的 CIELAB 座標 */
function lab(color: Rgb, matrix: readonly number[]): [number, number, number] {
  const rgb = color.map(linear);
  const [r, g, b] = [0, 1, 2].map((i) => clamp(rgb.reduce((sum, v, j) => sum + matrix[i * 3 + j]! * v, 0))) as [
    number,
    number,
    number,
  ];
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const difference = (a: Rgb, b: Rgb, matrix: readonly number[]) => {
  const [p, q] = [lab(a, matrix), lab(b, matrix)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

const lightness = (color: Rgb) => lab(color, VISION.normal)[0];

describe("波形配色", () => {
  const kinds = Object.entries(VISION);

  it.each(["cvd", "contrast"] as const)("%s：各種色覺下正壓、負壓、底色都分得開", (name) => {
    const { zero, positive, negative } = PALETTES[name];
    for (const [vision, matrix] of kinds) {
      expect(difference(positive, negative, matrix), vision).toBeGreaterThan(40);
      expect(difference(positive, zero, matrix), vision).toBeGreaterThan(25);
      expect(difference(negative, zero, matrix), vision).toBeGreaterThan(25);
    }
  });

  it.each(["cvd", "contrast"] as const)("%s：只看明暗也分得出正負", (name) => {
    const { positive, negative } = PALETTES[name];
    expect(Math.abs(lightness(positive) - lightness(negative))).toBeGreaterThan(30);
  });
});
