// 無障礙檢查：axe（WCAG 2.2 A、AA 與 best-practice）跑中英文、390／1440、深淺色、高對比與操作後的各種狀態。
// 先 pnpm build。
//   node e2e/a11y.mjs <playwright 套件資料夾> <@axe-core/playwright 套件資料夾> [截圖資料夾]
import assert from "node:assert/strict";
import { join } from "node:path";
import { PAGES, ready, required, start } from "./browser.mjs";

const [playwrightDir, axeDir, shots] = process.argv.slice(2);
const { AxeBuilder } = required(axeDir);
const site = await start(playwrightDir);
let scans = 0;
const violations = [];
/** axe 沒辦法自動判定的：原因 → 元素。 */
const unsure = new Map();

async function scan(page, where) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  scans += 1;
  for (const v of result.violations) for (const n of v.nodes) violations.push(`${where}｜${v.id}：${n.target.join(" ")}　${n.any.concat(n.all, n.none)[0]?.message ?? ""}`);
  for (const v of result.incomplete) for (const n of v.nodes) unsure.set(v.id, (unsure.get(v.id) ?? new Set()).add(n.target.join(" ")));
}

const openDetails = (page) => page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });

for (const [language, path] of PAGES) {
  for (const colorScheme of ["light", "dark"]) {
    for (const width of [390, 1440]) {
      const where = `${language} ${colorScheme} ${width}px`;
      const { page, done } = await site.open({ viewport: { width, height: 900 }, colorScheme });
      const check = (state) => scan(page, `${where} ${state}`);
      await page.goto(site.url + path);
      await check("剛打開");
      await ready(page);
      await check("有結果");
      await shot(page, `${language}-${colorScheme}-${width}`);
      // 高架（樓層多、版面不同）只掃一組：WASM 每改一次要四十幾秒
      await page.locator("#scenarios button").nth(where === "zh light 390px" ? 1 : 3).click();
      await ready(page);
      await check("換情境");
      await openDetails(page);
      await page.locator("#wall").fill("4.5");
      await ready(page);
      await check("調牆高、明細全開");
      await page.locator("#add-wall").click();
      await ready(page);
      await check("畫牆");
      await page.locator("#listen").click();
      await page.waitForFunction(() => document.querySelector("#listen").getAttribute("aria-pressed") === "true");
      await check("試聽開著");
      await shot(page, `${language}-${colorScheme}-${width}-畫牆試聽`);
      await done();
      console.log(`掃過  ${where}`);
    }
  }
}

// 鐵道、十樓、分享網址錯誤。十樓沒有顯示卡時很慢，只在一組跑到算完。
for (const [language, path] of PAGES) {
  const { page, done } = await site.open({ viewport: { width: 390, height: 900 } });
  await page.goto(`${site.url}${path}?floor=99`);
  await ready(page);
  await page.locator('#source input[value="rail"]').check();
  await page.locator('#street select[name="speed"]').evaluate((e) => ((e.value = "30"), e.dispatchEvent(new Event("change", { bubbles: true }))));
  await ready(page);
  await scan(page, `${language} 鐵道低速、分享網址錯誤`);
  await page.locator("#floor-rows input").first().check();
  await scan(page, `${language} 十樓計算中`);
  if (language === "zh") {
    await ready(page);
    await scan(page, "zh 十樓算完");
  }
  await done();
}

// WASM 載不到：只剩公式表。
for (const [language, path] of PAGES) {
  const { page, done } = await site.open({ viewport: { width: 390, height: 900 }, noGpu: true, allowed: ["Failed to load resource"] });
  await page.route("**/sbl.wasm", (r) => r.fulfill({ status: 404 }));
  await page.goto(site.url + path);
  await page.waitForFunction(() => /無法執行模擬|cannot run/.test(document.querySelector("#street-status").textContent));
  await scan(page, `${language} WASM 載入失敗`);
  await done();
}

// 高對比模式：長條跟著系統文字色，選取的項目看得出來。
for (const colorScheme of ["light", "dark"]) {
  for (const width of [390, 1440]) {
    const { page, done } = await site.open({ viewport: { width, height: 900 }, forcedColors: "active", colorScheme });
    await page.goto(site.url);
    await ready(page);
    const seen = await page.evaluate(() => {
      const css = getComputedStyle;
      const at = document.querySelector.bind(document);
      return {
        bar: css(at(".bar")).backgroundColor === css(at("body")).color,
        scenario: css(at('#scenarios button[aria-pressed="true"]')).outlineStyle,
        side: css(at(".choice:has(:checked)")).outlineStyle,
      };
    });
    assert.deepEqual(seen, { bar: true, scenario: "solid", side: "solid" }, `高對比 ${colorScheme} ${width}`);
    await openDetails(page);
    await scan(page, `高對比 ${colorScheme} ${width}px`);
    await shot(page, `高對比-${colorScheme}-${width}`);
    await done();
  }
}

await site.close();
console.log(`axe ${scans} 次，WebGPU：${site.webgpu ? "有" : "沒有（這台只掃到 WASM 路線）"}。無法自動判定的：`);
for (const [why, targets] of unsure) console.log(`      ${why}：${targets.size} 處，例如 ${[...targets][0]}`);
// 同一個違規在很多組合重複出現，依規則與元素合併
const grouped = Map.groupBy(violations, (v) => v.split("｜")[1]);
for (const [what, list] of grouped) console.log(`違規  ${what}（${list.length} 次，例如 ${list[0].split("｜")[0]}）`);
assert.equal(grouped.size, 0, `${grouped.size} 種違規`);
assert.equal(unsure.get("color-contrast")?.size ?? 0, 0, "有文字判不了對比");
console.log("通過  沒有違規");
