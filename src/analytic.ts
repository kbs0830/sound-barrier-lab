// Maekawa 公式的 TypeScript 版。和 crates/core/src/theory.rs 用同一份參考值（testdata/maekawa.csv）對拍。

export const SPEED_OF_SOUND = 343;
export const FREQS = [250, 500, 1000, 2000] as const;
export const HEIGHTS = [3, 4, 5] as const;

export interface Geometry {
  /** 牆頂高度（m），牆在 x = 0 */
  height: number;
  source: readonly [number, number];
  receiver: readonly [number, number];
}

export const defaultGeometry = (height: number): Geometry => ({
  height,
  source: [-5, 0.5],
  receiver: [5, 1.5],
});

/** 10·log10(3 + 20N)，N = 2δ/λ。接收點不在聲影區或輸入不合法時丟 RangeError。 */
export function maekawa({ height, source: [sx, sy], receiver: [rx, ry] }: Geometry, freq: number): number {
  const shadowed = sx < 0 && rx > 0 && sy + ((ry - sy) * -sx) / (rx - sx) < height;
  if (!shadowed || !(freq > 0 && Number.isFinite(freq) && Number.isFinite(height))) {
    throw new RangeError("超出 Maekawa 公式的適用範圍");
  }
  const delta = Math.hypot(sx, sy - height) + Math.hypot(rx, ry - height) - Math.hypot(rx - sx, ry - sy);
  return 10 * Math.log10(3 + (20 * 2 * delta * freq) / SPEED_OF_SOUND);
}
