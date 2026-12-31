// `pnpm check:gpu`：用本機的 Chrome（無頭）跑 WebGPU 對照與門檻，把結果印出來；有一項沒過就回傳錯誤碼。
// 不加相依套件：開發伺服器用 vite，和瀏覽器說話用 Node 內建的 WebSocket（Chrome DevTools Protocol）。
// Chrome 不在常見位置時用環境變數 CHROME_PATH 指定。--shot=<檔案> 另外存一張首頁截圖（--width 指定寬度，--no-gpu 假裝沒有 WebGPU）。
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "vite";

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const candidates = [
  process.env.CHROME_PATH,
  ...[process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map((dir) => join(dir, "Google", "Chrome", "Application", "chrome.exe")),
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const chrome = candidates.find((path) => path && existsSync(path));
if (!chrome) throw new Error("找不到 Chrome，請設定 CHROME_PATH");

const server = await createServer({ server: { port: 5190, host: "127.0.0.1" }, logLevel: "warn" });
await server.listen();
const base = server.resolvedUrls.local[0];
const profile = mkdtempSync(join(tmpdir(), "sbl-chrome-"));
const child = spawn(
  chrome,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1100,1400",
    // Linux 的 Chrome 預設不開 WebGPU
    ...(process.platform === "linux" ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan"] : []),
    "about:blank",
  ],
  { stdio: "ignore" },
);

/** 連上一個 DevTools 端點，回傳送指令的函式。 */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("連不上 Chrome")), { once: true });
  });
  const waiting = new Map();
  let next = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const entry of waiting.values()) entry.reject(new Error("Chrome 關閉了連線"));
  });
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++next, { resolve, reject });
      socket.send(JSON.stringify({ id: next, method, params }));
    });
}

let failed = false;
let browser;
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; !existsSync(portFile); i++) {
    if (i > 100) throw new Error("Chrome 沒有啟動");
    await sleep(100);
  }
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
  browser = await connect(`ws://127.0.0.1:${port}${path}`);
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = await connect(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  };
  const open = async (url, ready) => {
    await page("Page.navigate", { url });
    for (let i = 0; !(await evaluate(ready).catch(() => false)); i++) {
      if (i > 1200) throw new Error(`${url} 沒有準備好`);
      await sleep(100);
    }
  };

  await open(`${base}check.html`, "Boolean(window.sblCheck)");
  const suites = option("suite") ?? (await evaluate("Object.keys(window.sblCheck).join()"));
  for (const suite of suites.split(",").filter(Boolean)) {
    const started = performance.now();
    const { checks, ...rest } = await evaluate(`window.sblCheck[${JSON.stringify(suite)}]()`);
    console.log(`\n[${suite}] ${((performance.now() - started) / 1000).toFixed(1)} s ${JSON.stringify(rest)}`);
    for (const { name, value, ok, known } of checks) {
      console.log(`${!ok ? "沒過" : known ? "已知超過" : "過　"} ${name}：${value}`);
      failed ||= !ok;
    }
  }

  const shot = option("shot");
  if (shot) {
    if (process.argv.includes("--no-gpu")) {
      await page("Page.enable");
      await page("Page.addScriptToEvaluateOnNewDocument", { source: "delete Navigator.prototype.gpu" });
    }
    const width = Number(option("width") ?? 1100);
    await page("Emulation.setDeviceMetricsOverride", { width, height: 1400, deviceScaleFactor: 1, mobile: false });
    await open(base, "document.documentElement.dataset.ready === '1'");
    const { data } = await page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    writeFileSync(shot, Buffer.from(data, "base64"));
    console.log(await evaluate("document.querySelector('main').innerText"));
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.("Browser.close").catch(() => {});
  if (child.exitCode === null) {
    await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(5000)]);
    child.kill();
  }
  await server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
