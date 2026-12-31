import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import { MESSAGES } from "./src/i18n.ts";

const meta = (key: "name" | "property", name: string, content: string): HtmlTagDescriptor => ({
  tag: "meta",
  attrs: { [key]: name, content },
  injectTo: "head",
});

const alternate = (hreflang: string, href: string): HtmlTagDescriptor => ({
  tag: "link",
  attrs: { rel: "alternate", hreflang, href },
  injectTo: "head",
});

/**
 * 分享卡與 hreflang。網站公開網址在建置時用環境變數 SITE_URL 給；沒給就不輸出任何絕對網址，
 * 分享卡只剩標題與說明。社群爬蟲不跑 JavaScript，看到的一律是中文版的卡片。
 */
export function socialTags(siteUrl: string | undefined): HtmlTagDescriptor[] {
  const { title, description } = MESSAGES["zh-TW"];
  const tags = [
    meta("property", "og:type", "website"),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("property", "og:locale", "zh_TW"),
    meta("property", "og:locale:alternate", "en_US"),
  ];
  if (!siteUrl) return tags;
  const base = new URL(siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`);
  if (base.protocol !== "https:" || base.search || base.hash) {
    throw new Error("SITE_URL 要是 https 開頭、不帶參數的網址");
  }
  const image = new URL("og.png", base).href;
  return [
    ...tags,
    meta("property", "og:url", base.href),
    meta("property", "og:image", image),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", `${MESSAGES["zh-TW"].heading} · ${MESSAGES.en.heading}`),
    meta("name", "twitter:card", "summary_large_image"),
    alternate("zh-TW", base.href),
    alternate("en", `${base.href}?lang=en`),
    alternate("x-default", base.href),
  ];
}

const social = (): Plugin => ({
  name: "social-tags",
  transformIndexHtml: () => socialTags(process.env["SITE_URL"]),
});

export default defineConfig({
  // 相對路徑：放在任何子路徑下都能跑
  base: "./",
  build: { modulePreload: { polyfill: false } },
  plugins: [social()],
});
