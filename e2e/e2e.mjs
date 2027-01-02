// 真 Chrome 跑正式建置的主要流程：有結果、只用鍵盤能操作而且結果會變、320px 不左右捲、沒有 console 錯誤與 CSP 違規。
// 這台有 WebGPU 就兩條路線都跑，沒有就只跑 WASM。先 pnpm build。
//   node e2e/e2e.mjs <playwright 套件資料夾> [截圖資料夾]
import assert from "node:assert/strict";
import { join } from "node:path";
import { PAGES, ready, start } from "./browser.mjs";

const [playwrightDir, shots] = process.argv.slice(2);
const site = await start(playwrightDir);
const text = (page, selector) => page.locator(selector).innerText();
const floors = (page) => page.locator("#floor-rows .value").allInnerTexts();
const focused = (page, selector) => page.evaluate((s) => document.activeElement.matches(s), selector);

/** 只按 Tab（或 Shift+Tab）走到目標，走不到就是鍵盤操作不到。沿路每一站都要看得到焦點。 */
async function tabTo(page, selector, key = "Tab") {
  for (let i = 0; i < 80; i += 1) {
    if (await focused(page, selector)) return;
    await page.keyboard.press(key);
    const ring = await page.evaluate(() => {
      const e = document.activeElement;
      if (e === document.body) return true;
      return [e, e.closest(".choice, .floor")].some((x) => x && getComputedStyle(x).outlineStyle !== "none");
    });
    assert.ok(ring, `看不到焦點：${await page.evaluate(() => document.activeElement.outerHTML.slice(0, 120))}`);
  }
  assert.fail(`Tab 走不到 ${selector}`);
}

/** 做一個動作，結果要跟著變。 */
async function changes(page, read, act, what) {
  const before = String(await read(page));
  await act();
  await ready(page);
  await page.waitForFunction(() => document.querySelector("#street-progress").hidden);
  assert.notEqual(String(await read(page)), before, what);
}
const press = (page, key) => () => page.keyboard.press(key);

async function flow(language, path, width, noGpu) {
  const name = `${language} ${width}px ${noGpu || !site.webgpu ? "WASM" : "WebGPU"}`;
  const { page, done } = await site.open({ viewport: { width, height: 844 }, noGpu });
  await page.goto(site.url + path);
  await ready(page);
  await page.waitForFunction(() => /\d/.test(document.querySelector("#rows td").textContent));
  assert.equal(await page.evaluate(() => "gpu" in navigator && document.querySelector("#wave").hidden === false), !noGpu && site.webgpu, `${name} 路線`);
  for (const value of await floors(page)) assert.match(value, /dB|未|點|pick|select/i, name);
  assert.match((await floors(page)).at(-1), /dB/, `${name} 一樓要有數字`);
  if (shots) await page.screenshot({ path: join(shots, `e2e-${language}-${width}-${noGpu ? "wasm" : "auto"}.png`) });

  const planB = (p) => text(p, "#plan-b");
  // 用地面道路的情境：高架的網格大很多，WASM 每改一次要四十幾秒
  await tabTo(page, "#scenarios button:nth-child(4)");
  await changes(page, planB, press(page, "Enter"), "換情境");
  await tabTo(page, '#sides input[value="b"]');
  await changes(page, (p) => text(p, "#editing"), press(page, "ArrowLeft"), "切到 A");
  await page.keyboard.press("ArrowRight");
  await ready(page);

  // 圓點在剖面圖上，排在 A／B 前面
  await tabTo(page, ".handle", "Shift+Tab");
  await changes(
    page,
    planB,
    async () => {
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
    },
    "圓點改高度",
  );

  await tabTo(page, "#add-wall");
  await changes(page, planB, press(page, "Enter"), "新增一段牆");
  await tabTo(page, "#undo");
  await changes(page, planB, press(page, "Enter"), "復原");
  await tabTo(page, "#reset");
  await changes(page, planB, press(page, "Enter"), "回到預設");
  // 回到預設後是一排樹，沒有數字欄位；再改成直立牆一次
  await tabTo(page, "#add-wall", "Shift+Tab");
  await changes(page, planB, press(page, "Enter"), "改成直立牆");
  await tabTo(page, "#wall-numbers summary");
  await page.keyboard.press("Enter");
  await tabTo(page, '#wall-rows input[name="height"]');
  await changes(
    page,
    planB,
    async () => {
      await page.keyboard.press("Control+a");
      await page.keyboard.type("2.5");
      await page.keyboard.press("Tab");
    },
    "數字欄位改牆",
  );

  await tabTo(page, "#floor-rows input:checked");
  // 往低樓層走；往上會走到十樓，沒有顯示卡時要算好幾分鐘（十樓在 a11y.mjs 測）
  const lowest = await page.locator("#floor-rows input:checked").evaluate((e) => e.value === "0");
  await changes(page, (p) => p.locator("#link").inputValue(), press(page, lowest ? "ArrowUp" : "ArrowDown"), "換樓層");

  await tabTo(page, "#listen");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /dB/.test(document.querySelector("#listen-status").textContent));
  assert.equal(await page.locator("#listen").getAttribute("aria-pressed"), "true", "試聽開啟");
  await tabTo(page, "#volume");
  await changes(page, (p) => text(p, "#volume-value"), press(page, "ArrowLeft"), "音量");
  await tabTo(page, "#listen", "Shift+Tab");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#listen").getAttribute("aria-pressed"), "false", "試聽關閉");

  await tabTo(page, "#edit summary");
  await page.keyboard.press("Enter");
  await tabTo(page, "#wall");
  if (await page.locator("#wall").isEnabled()) await changes(page, planB, press(page, "ArrowRight"), "高度滑桿");
  await tabTo(page, "#speed");
  await changes(page, planB, press(page, "ArrowDown"), "車速");

  await tabTo(page, "#copy");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#share-status").textContent !== "");
  await tabTo(page, "#save-card");
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  assert.ok(file.suggestedFilename().endsWith(".png"), "下載結果圖");

  await tabTo(page, '#controls input:checked');
  await changes(
    page,
    (p) => text(p, "#caption"),
    async () => {
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => /4 m/.test(document.querySelector("#caption").textContent));
    },
    "公式對照的牆高",
  );

  await tabTo(page, "#lang", "Shift+Tab");
  const heading = await text(page, "h1");
  await page.keyboard.press("Enter");
  assert.notEqual(await text(page, "h1"), heading, "換語言");
  await done();
  console.log(`通過  ${name} 鍵盤流程`);
}

/** 320px：打開所有明細、畫滿牆、開試聽，整頁不能左右捲。 */
async function narrow(language, path) {
  const { page, done } = await site.open({ viewport: { width: 320, height: 700 }, noGpu: true, hasTouch: true });
  await page.goto(site.url + path);
  const fits = async (state) => {
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((e) => !e.closest(".scroll, svg") && e.getClientRects().length && e.getBoundingClientRect().right > 320.5)
        .map((e) => e.id || e.tagName),
    );
    assert.deepEqual([await page.evaluate(() => document.documentElement.scrollWidth), wide], [320, []], `${language} ${state}`);
  };
  await fits("剛打開");
  await ready(page);
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  await fits("有結果、明細全開");
  for (let i = 0; i < 2; i += 1) {
    await page.locator("#add-wall").click();
    await ready(page);
  }
  await page.locator("#listen").click();
  await page.locator('#source input[value="rail"]').check();
  await ready(page);
  await fits("畫牆、鐵道、試聽");
  if (shots) await page.screenshot({ path: join(shots, `e2e-${language}-320.png`), fullPage: true });
  await done();
  console.log(`通過  ${language} 320px 沒有左右捲動`);
}

if (!site.webgpu) console.log("略過  WebGPU 路線：這台沒有 WebGPU");
for (const noGpu of site.webgpu ? [false, true] : [true]) {
  for (const [language, path] of PAGES) {
    for (const width of [390, 1440]) await flow(language, path, width, noGpu);
  }
}
for (const [language, path] of PAGES) await narrow(language, path);
await site.close();
console.log("全部通過");
