import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultGeometry, FREQS, maekawa } from "../src/analytic.ts";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

describe("靜態內容", () => {
  it("JS 壞掉時表格仍有正確的公式值", () => {
    for (const freq of FREQS) {
      const value = maekawa(defaultGeometry(3), freq).toFixed(1);
      expect(html).toContain(`<th scope="row">${freq} Hz</th><td>—</td><td>${value} dB</td>`);
    }
  });

  it("CSP 不含 unsafe-inline，也沒有行內樣式或腳本", () => {
    expect(html).toContain("'wasm-unsafe-eval'");
    expect(html).not.toContain("unsafe-inline");
    expect(html).not.toMatch(/<style|\sstyle=|\son\w+=/);
  });

  it("Trusted Types 直接強制，不允許建立任何政策", () => {
    expect(html).toContain("require-trusted-types-for 'script'; trusted-types 'none'");
  });
});
