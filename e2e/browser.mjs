// 兩支檢查共用：開真的 Chrome（靜音），收 console、CSP 違規、外部請求。
//   參數：<playwright 套件資料夾> …
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { serve } from "./serve.mjs";

const load = createRequire(import.meta.url);
export const required = (dir) => load(resolve(dir));

export async function start(playwrightDir) {
  const { chromium } = required(playwrightDir);
  const server = await serve();
  const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
  const probe = await browser.newPage();
  await probe.goto(server.url);
  const webgpu = await probe.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  await probe.close();

  /** noGpu：拿掉 navigator.gpu，走 WASM。allowed：這一頁預期會出現的訊息。 */
  async function open({ noGpu = false, allowed = [], ...options } = {}) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const problems = [];
    // Windows 的 Chrome 自己會印 powerPreference 這句；沒有顯示卡時會印找不到 adapter。都不是頁面的錯。
    const noise = ["powerPreference option is currently ignored", ...(webgpu ? [] : ["No available adapters"]), ...allowed];
    page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("request", (r) => !r.url().startsWith(server.url) && !/^(blob|data):/.test(r.url()) && problems.push(`外部請求 ${r.url()}`));
    await page.exposeFunction("cspViolation", (what) => problems.push(`CSP 違規 ${what}`));
    await page.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (e) => window.cspViolation(`${e.violatedDirective} ${e.blockedURI}`)),
    );
    if (noGpu) await page.addInitScript(() => delete Navigator.prototype.gpu);
    return {
      page,
      async done() {
        assert.deepEqual(problems.filter((p) => !noise.some((n) => p.includes(n))), []);
        await context.close();
      },
    };
  }

  return {
    url: server.url,
    webgpu,
    open,
    async close() {
      await browser.close();
      server.close();
    },
  };
}

/** 等街道剖面算完。不設時限：沒有顯示卡時十樓要好幾分鐘。 */
export const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 0 });

export const PAGES = [
  ["zh", ""],
  ["en", "en.html"],
];
