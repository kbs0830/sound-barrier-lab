import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultGeometry, maekawa } from "../src/analytic.ts";

const reference = readFileSync(new URL("../testdata/maekawa.csv", import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(",").map(Number) as [number, number, number]);

describe("Maekawa 公式（和 Rust 版同一組參考值）", () => {
  it.each(reference)("牆高 %d m、%d Hz", (height, freq, want) => {
    expect(maekawa(defaultGeometry(height), freq)).toBeCloseTo(want, 3);
  });

  it("不在聲影區或輸入不合法就丟錯", () => {
    expect(() => maekawa(defaultGeometry(0), 500)).toThrow(RangeError);
    expect(() => maekawa(defaultGeometry(3), Number.NaN)).toThrow(RangeError);
  });
});
