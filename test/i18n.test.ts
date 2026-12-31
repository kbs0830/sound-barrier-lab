import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { langOf, MESSAGES, withLang, type TextKey } from "../src/i18n.ts";
import { decodeSetup, encodeSetup, SCENARIOS } from "../src/scenarios.ts";
import { LIMITS } from "../src/walls.ts";
import { socialTags } from "../vite.config.ts";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const HAN = /\p{Script=Han}|[\u3000-\u303f\uff00-\uffef]/u;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** 把字典裡的每一段文字攤平；函式用數字呼叫一次 */
const strings = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return strings((value as (...args: unknown[]) => unknown)(1, [], 1));
  return Object.values(value as object).flatMap(strings);
};

describe("中英文字", () => {
  it("index.html 的固定文字和中文字典一致", () => {
    const found = [...html.matchAll(/<(\w+)\b[^>]*\bdata-i18n="(\w+)"[^>]*>([^<]*)<\/\1>/g)];
    expect(found).toHaveLength(html.match(/\bdata-i18n="/g)!.length);
    for (const [, , key, text] of found) expect(squash(text!), key).toBe(MESSAGES["zh-TW"][key as TextKey]);
    for (const [, key, label] of html.matchAll(/data-i18n-label="(\w+)"\s+aria-label="([^"]*)"/g)) {
      expect(label, key).toBe(MESSAGES["zh-TW"][key as TextKey]);
    }
  });

  it("index.html 裡的中文都有對應的翻譯鍵", () => {
    const rest = html
      .slice(html.indexOf("<body>"))
      .replace(/<noscript>[\s\S]*<\/noscript>/, "")
      .replace(/<(\w+)\b[^>]*\bdata-i18n="\w+"[^>]*>[^<]*<\/\1>/g, "")
      .replace(/data-i18n-label="\w+"\s+aria-label="[^"]*"/g, "");
    expect(rest).not.toMatch(HAN);
  });

  it("英文版沒有漢字與全形標點（語言切換鈕除外）", () => {
    const { langSwitch, ...rest } = MESSAGES.en;
    expect(langSwitch).toBe("中文");
    for (const text of strings(rest)) expect(text).not.toMatch(HAN);
    for (const { en, noteEn } of SCENARIOS) expect(en + noteEn).not.toMatch(HAN);
    for (const [, en] of Object.values(LIMITS)) expect(en).not.toMatch(HAN);
  });

  it("預設中文；lang 參數不影響情境與舊分享網址", () => {
    expect(langOf("")).toBe("zh-TW");
    expect(langOf("?lang=fr")).toBe("zh-TW");
    for (const { setup } of SCENARIOS) {
      const shared = encodeSetup(setup);
      const english = withLang(shared, "en");
      expect(langOf(`?${english}`)).toBe("en");
      expect(decodeSetup(`?${english}`)).toEqual(setup);
      expect(withLang(english, "zh-TW")).toBe(shared);
    }
    // 改版前複製出來的網址
    const old = "?site=ground&a=none_0_0_dense_50_10&b=none_0_0_dense_30_10&floor=2&side=b";
    expect(decodeSetup(old)).toEqual(SCENARIOS[0]!.setup);
    expect(langOf(old)).toBe("zh-TW");
  });
});

const of = (tags: ReturnType<typeof socialTags>) => JSON.stringify(tags);

describe("分享卡與 hreflang", () => {
  it("沒給 SITE_URL 就沒有任何絕對網址", () => {
    expect(of(socialTags(undefined))).toContain("og:title");
    expect(of(socialTags(undefined))).not.toMatch(/https?:|hreflang|og:image|og:url/);
  });

  it("給了就帶入網址、分享圖與兩種語言", () => {
    const tags = of(socialTags("https://example.test/lab"));
    expect(tags).toContain("https://example.test/lab/og.png");
    expect(tags).toContain('"hreflang":"en","href":"https://example.test/lab/?lang=en"');
    expect(tags).toContain('"hreflang":"zh-TW","href":"https://example.test/lab/"');
  });

  it("不是 https 的網址直接讓建置失敗", () => {
    expect(() => socialTags("http://example.test/")).toThrow();
  });
});
