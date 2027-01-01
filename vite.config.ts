import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import { MESSAGES, type Lang, type TextKey } from "./src/i18n.ts";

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
 * 分享卡只剩標題與說明。社群爬蟲不跑 JavaScript，所以兩種語言是兩個頁面：index.html 與 en.html。
 */
export function socialTags(siteUrl: string | undefined, lang: Lang = "zh-TW"): HtmlTagDescriptor[] {
  const { title, description } = MESSAGES[lang];
  const [locale, other] = lang === "en" ? ["en_US", "zh_TW"] : ["zh_TW", "en_US"];
  const tags = [
    meta("property", "og:type", "website"),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("property", "og:locale", locale!),
    meta("property", "og:locale:alternate", other!),
  ];
  if (!siteUrl) return tags;
  const base = new URL(siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`);
  if (base.protocol !== "https:" || base.search || base.hash) {
    throw new Error("SITE_URL 要是 https 開頭、不帶參數的網址");
  }
  const english = new URL("en.html", base).href;
  const image = new URL(lang === "en" ? "og-en.png" : "og.png", base).href;
  const alt = lang === "en" ? MESSAGES.en.heading : `${MESSAGES["zh-TW"].heading} · ${MESSAGES.en.heading}`;
  return [
    ...tags,
    meta("property", "og:url", lang === "en" ? english : base.href),
    meta("property", "og:image", image),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", alt),
    meta("name", "twitter:card", "summary_large_image"),
    alternate("zh-TW", base.href),
    alternate("en", english),
    alternate("x-default", base.href),
  ];
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const render = ({ tag, attrs }: HtmlTagDescriptor) =>
  `<${tag} ${Object.entries(attrs ?? {})
    .map(([name, value]) => `${name}="${escape(String(value))}"`)
    .join(" ")}>`;

/** 把中文的 index.html（原始檔或建置結果）換成英文版：固定文字、標題、說明與分享卡。腳本和樣式不動。 */
export function englishPage(html: string, siteUrl: string | undefined): string {
  const en = MESSAGES.en;
  return html
    .replace(/[ \t]*<!--[\s\S]*?-->\n?/g, "")
    .replace('<html lang="zh-TW">', '<html lang="en">')
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escape(en.title)}</title>`)
    .replace(/<meta\s+name="description"\s+content="[^"]*"/, () => `<meta name="description" content="${escape(en.description)}"`)
    .replace(/\s*<(?:meta (?:property="og:|name="twitter:)|link rel="alternate" hreflang)[^>]*>/g, "")
    .replace("</head>", () => `${socialTags(siteUrl, "en").map(render).join("\n    ")}\n  </head>`)
    .replace(
      /(<(\w+)\b[^>]*\bdata-i18n="(\w+)"[^>]*>)[^<]*(<\/\2>)/g,
      (_, open: string, _tag: string, key: TextKey, close: string) => `${open}${escape(en[key])}${close}`,
    )
    .replace(
      /data-i18n-label="(\w+)"(\s+)aria-label="[^"]*"/g,
      (_, key: TextKey, space: string) => `data-i18n-label="${key}"${space}aria-label="${escape(en[key])}"`,
    )
    .replace(/<button id="lang"([^>]*) lang="en"([^>]*)>[^<]*</, '<button id="lang"$1 lang="zh-TW"$2>中文<')
    .replace(/(<noscript>)\s*<p>[\s\S]*?<\/p>(\s*)<p lang="en">/, "$1$2<p>");
}

const social = (): Plugin => ({
  name: "social-tags",
  transformIndexHtml: () => socialTags(process.env["SITE_URL"]),
});

/** 建置時多輸出 en.html；開發伺服器也要能開它，不然切成英文後重新整理會 404。 */
const english = (): Plugin => ({
  name: "english-page",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url?.split("?")[0] !== "/en.html") return next();
      const source = readFileSync(join(server.config.root, "index.html"), "utf8");
      server.transformIndexHtml("/index.html", source).then((html) => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(englishPage(html, process.env["SITE_URL"]));
      }, next);
    });
  },
  writeBundle({ dir }) {
    const html = readFileSync(join(dir!, "index.html"), "utf8");
    writeFileSync(join(dir!, "en.html"), englishPage(html, process.env["SITE_URL"]));
  },
});

export default defineConfig({
  // 相對路徑：放在任何子路徑下都能跑
  base: "./",
  build: { modulePreload: { polyfill: false } },
  plugins: [social(), english()],
});
