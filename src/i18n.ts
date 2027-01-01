// 介面文字：繁體中文（預設）與英文。index.html 裡帶 data-i18n 的元素寫的是中文版（沒有 JavaScript 時看到的），
// test/i18n.test.ts 檢查兩邊一致、英文版沒有漢字。不碰 DOM。

import type { Route } from "./backend.ts";
import type { Palette } from "./palette.ts";
import type { Side } from "./scenarios.ts";
import type { Shape } from "./shot.ts";

export type Lang = "zh-TW" | "en";

/**
 * 語言看網址的 lang 參數；沒寫就看開的是哪一頁（en.html 的 <html lang="en">）。
 * 舊的分享網址（沒有 lang，或 ?lang=en）照樣開。
 */
export function langOf(query: string, page = "zh-TW"): Lang {
  const asked = new URLSearchParams(query).get("lang") ?? page;
  return asked === "en" ? "en" : "zh-TW";
}

/**
 * 這個語言的網址（相對於目前頁面）。英文是另一個檔案 en.html，分享時爬蟲才讀得到英文的標題和圖：
 * 爬蟲不跑 JavaScript，也拿不到依參數改過的頁面。其他參數不動。
 */
export function pageFor(query: string, lang: Lang): string {
  const params = new URLSearchParams(query);
  params.delete("lang");
  const rest = params.toString();
  return `${lang === "en" ? "en.html" : "./"}${rest && `?${rest}`}`;
}

const zh = {
  // ── 頁面固定文字（index.html 的 data-i18n） ──
  title: "隔音牆能擋掉多少聲音｜Sound Barrier Lab",
  description:
    "在瀏覽器裡用二維聲波模擬比較隔音牆、降速與樹對交通噪音的相對衰減，不是噪音計量測。 Browser simulation of relative traffic-noise attenuation by barriers.",
  heading: "隔音牆能擋掉多少聲音",
  notice: "這是相對衰減的模擬，不是噪音計量測。",
  streetTitle: "選一個情境，看改造前後差多少",
  sourceLegend: "聲源（A、B 共用）",
  sourceRoad: "道路車流",
  sourceRail: "鐵道（捷運、輕軌）",
  railNote:
    "鐵道聲用荷蘭法定計算法裡碟煞捷運、輕軌車的頻譜，不是台灣實測；聲源在軌頂上 0.5 m，軌頂假設和路面齊平。大車比例和路面選項用不到。道路和鐵道各自調音量，不能拿來比誰大聲。",
  railSlow: "時速 30 km 低於這組鐵道係數的適用範圍（40 到 100），這裡是外插，只能當示意。",
  scenariosLabel: "情境",
  sectionLabel: "剖面圖，可以改牆",
  waveLabel: "聲波傳播圖",
  hint: "拖圓點改牆：上下是高度、左右是位置，放開才重算；點空白處加一段牆。左邊圓點是聲源（車道或軌道），右邊是建築。鍵盤：移到圓點後用方向鍵，按住 Shift 一次移 1 m。",
  calmNote: "已減少動態效果：不播放聲波動畫，算完後顯示聲波快到建築那一刻的靜態聲壓圖。",
  paletteLabel: "波形顏色",
  paletteDefault: "藍橙",
  paletteCvd: "色盲友善（紫黃）",
  paletteContrast: "高對比（黑底）",
  needJs: "需要 JavaScript 才能模擬。",
  progressLabel: "模擬進度",
  sidesLegend: "切換 A／B",
  sideA: "A 改造前",
  sideB: "B 改造後",
  wallsLabel: "改牆",
  addWall: "新增一段牆",
  undo: "復原",
  reset: "回到情境預設",
  numbersSummary: "用數字改牆或刪除",
  numbersHelp: "每 0.1 m 一格，畫面上的數字就是模擬採用的值。離聲源的距離量到牆靠建築那一面，牆厚固定 0.2 m。",
  floorsLegend: "各樓層：B 比 A 少幾 dB(A)，點一層來聽",
  wallError: "自己畫的牆，數字大約有 ±1 dB 誤差；差距比這小的兩種畫法分不出高低。",
  listenHeading: "戴耳機聽",
  listenNotice: "這是相對衰減的模擬試聽，不是校正過的分貝計。請先把裝置音量調小，再按開啟。",
  listenStart: "開啟試聽",
  volume: "音量",
  limited: "限制器正在壓低尖峰，現在聽到的 A／B 差距比算出來的小。請把音量滑桿調低。",
  bandsSummary: "各頻帶少幾 dB",
  bandsCaption: "B 比 A 少幾 dB，負數是變大聲",
  editSummary: "自己改方案",
  siteLabel: "道路位置（A、B 共用）",
  siteGround: "地面道路",
  siteElevated: "高架橋面，離地 7 m",
  barrierLabel: "設施",
  optionNone: "沒有",
  optionVertical: "直立牆",
  optionTTop: "T 型頂",
  optionYTop: "Y 型頂",
  optionArc: "弧形牆",
  optionBerm: "低矮土堤",
  optionBermArc: "土堤＋弧形牆",
  optionHedge: "綠籬",
  optionTrees: "一排樹",
  optionWalls: "自己畫的牆",
  heightLabel: "高度",
  speedLabel: "車速",
  heavyLabel: "大車比例",
  roadLegend: "路面",
  roadDense: "一般柏油",
  roadPorous: "多孔隙",
  absorptive: "牆面吸音",
  shareHeading: "分享",
  copy: "複製連結",
  saveCard: "下載結果圖",
  linkLabel: "分享連結",
  assumptionsHeading: "這些數字怎麼來的",
  assume1: "二維模型：等於道路與牆沿路無限長。車道離設施 5 m（自己畫的牆除外）、離外牆 15 m，都是示範用的假設，不代表任何實際路段。",
  assume2: "高架情境：橋面離地 7 m、護欄高 1 m 是假設；橋下道路的聲音沒有算。",
  assume3: "自己畫的牆最多 3 段，都是直立、厚 0.2 m；離聲源至少 1 m、離接收點 2 m、兩段之間至少空 0.5 m，再近算不準。",
  assume4: "超過 20 dB 的降幅偏樂觀：沒有算穿過牆的聲音、風與散射，道路也不會無限長。",
  assume5: "同樣車流量下降速，路上同時的車會變多；大車多時低頻可能反而變大。沒有算機車。",
  assume6: "樹與綠籬照 ISO 9613-2 的枝葉衰減算，幾乎不擋聲音；樹幹與鬆軟土壤沒有算。",
  assume7: "多孔隙鋪面只算吸音，沒有算輪胎噪音本身變小；吸音牆面的吸音係數 0.8 是假設值。",
  assume8: "試聽的聲音是合成的，只有 125 Hz 到 2 kHz 五個頻帶。每 3.6 秒過一輛「平均車」、引擎轉速固定，都是假設。",
  assume9: "試聽時 A、B 與所有樓層用同一個音量基準，切換聽到的差距就是算出來的差距。還沒有請真人做過聽感測試。",
  assumeTenth:
    "十樓要用加高的網格另外算，點了才算。剛性屏在這個高度和精確解最多差 0.4 dB；有地面、橋面、外牆的完整場景沒有標準答案，也沒算大氣吸收和車輛往上的指向性，只能當示意。",
  assumeRail: "鐵道試聽是合成的寬頻噪音：每 9 秒過一列 40 m 的列車是壓縮過的假設，沒有輪軌接縫、過彎尖叫、馬達與鳴笛聲。",
  sources: "出處與驗證數字見原始碼倉庫的 docs/PHYSICS.md。",
  checkTitle: "和公式對照",
  checkGeometry: "聲源在牆前 5 m、高 0.5 m；接收點在牆後 5 m、高 1.5 m。二維模型（線聲源），沒有地面、沒有大氣吸收。",
  heightLegend: "牆高",
  checkStatus: "目前顯示的是預先算好的 Maekawa 公式估算值（牆高 3 m）。",
  checkCaption: "牆高 3 m 的插入損失",
  thFrequency: "頻率",
  thSimulated: "模擬",
  thFormula: "公式",
  checkNote: "WebGPU 用驗證過的格距；WASM 是低解析度版本。和理論精確解的差距見原始碼倉庫的 docs/PHYSICS.md。",

  // ── 程式產生的文字 ──
  langSwitch: "English",
  paletteLegend: {
    default: "顏色：橙是聲壓高於靜壓、藍是低於靜壓，越深差越多。",
    cvd: "顏色：黃是聲壓高於靜壓、深紫是低於靜壓，越深差越多。",
    contrast: "顏色：黃是聲壓高於靜壓、藍是低於靜壓，越亮差越多；黑色是沒有聲音。",
  } satisfies Record<Palette, string>,
  shapes: {
    none: "沒有設施",
    vertical: "直立牆",
    "t-top": "T 型牆",
    "y-top": "Y 型牆",
    arc: "弧形牆",
    berm: "土堤",
    hedge: "綠籬",
    "berm-arc": "土堤＋弧形牆",
    trees: "一排樹",
    walls: "自己畫的牆",
  } satisfies Record<Shape, string>,
  floors: ["一樓", "二樓", "三樓", "四樓", "五樓"],
  tenthFloor: "十樓",
  tenthAsk: "點了才算",
  tenthSight: (side: string, metres: string) => `${side}：十樓直接看得到聲源（視線比設施高 ${metres} m），擋不到直達聲。`,
  tenthBlocked: (side: string, metres: string) => `${side}：設施擋住十樓看聲源的視線（高出視線 ${metres} m），十樓也有遮蔽。`,
  tenthInterference: "所以表上的差值是反射和干涉造成的，不要當成牆的效果。",
  tenthOpen: "兩個方案都沒有設施，十樓直接看得到聲源。",
  simulatingTenth: (side: string) => `模擬十樓 ${side}（網格比較大，要多等一下）……`,
  simulatingTenthSlow: (side: string) =>
    `模擬十樓 ${side}（沒有 WebGPU，要等幾分鐘；低樓層的結果可以先看）……`,
  railSound: "鐵道聲",
  sides: { a: "A 改造前", b: "B 改造後" } satisfies Record<Side, string>,
  describeWalls: (name: string, walls: string[]) => `${name}（${walls.join("；")}）`,
  describeWall: (at: number, height: number) => `離聲源 ${at} m 高 ${height} m`,
  porousRoad: "多孔隙鋪面",
  heavyShare: (percent: number) => `大車 ${percent}%`,
  listSeparator: "、",
  less: (db: string) => `少 ${db} dB(A)`,
  more: (db: string) => `大 ${db} dB(A)`,
  computing: "計算中",
  customNote: "自訂方案。",
  band: "頻帶",
  listenStop: "停止試聽",
  listenUnsupported: "這個瀏覽器不支援 AudioWorklet，無法試聽。",
  muted: "目前靜音。",
  soundPending: "算好之後就會出聲。",
  playing: (where: string, difference: string) => `正在播放：${where}。B 比 A ${difference}。`,
  playingWhere: (floor: string, side: string) => `${floor}、${side}`,
  listenFailed: "無法開啟聲音。",
  invalidLink: "連結裡的設定不完整，改用預設情境。",
  copied: "已複製連結。",
  copyByHand: "瀏覽器不允許自動複製，請自己複製上面的連結。",
  imageFailed: "無法產生圖片。",
  loading: "載入模擬中……",
  simulating: (side: string) => `模擬 ${side}……`,
  simulationFailed: "計算失敗，請重新整理頁面。",
  noSimulation: "這個瀏覽器無法執行模擬，請看下面的公式估算。",
  done: (route: string, note: string) => `完成。目前路線：${route}。${note}`,
  checkRunning: "計算中……",
  checkRoute: (route: string, note: string) => `目前路線：${route}。${note}`,
  checkResultCaption: (height: number) => `牆高 ${height} m 的插入損失`,
  routeNote: (route: Route, gpuFailed: boolean) => {
    if (route === "webgpu") return "用 WebGPU 模擬。";
    const waiting = gpuFailed ? "瀏覽器有 WebGPU，但拿不到可用的顯示卡。" : "";
    return route === "wasm"
      ? `${waiting}用 WASM 做低解析度模擬。`
      : `${waiting}這個瀏覽器無法使用 WASM，只顯示 Maekawa 公式估算。`;
  },

  // ── 剖面圖上的改牆 ──
  plainWallButton: "改用直立牆來畫",
  fixedOnly: "這種設施的位置固定，高度請拖圓點或用「自己改方案」的滑桿。要左右移動，請改用直立牆。",
  noWalls: "目前沒有牆。",
  wallName: (n: number) => `牆 ${n}`,
  distanceField: "離聲源 m",
  heightField: "高度 m",
  remove: "刪除",
  removeWall: (n: number) => `刪除牆 ${n}`,
  facilityHandle: (height: string) => `設施頂端，高 ${height}。方向鍵調整`,
  wallHandle: (n: number, at: string, height: string) => `牆 ${n} 頂端，離聲源 ${at}、高 ${height}。方向鍵調整`,
  facilityHeight: (height: string) => `設施高 ${height}`,
  wallPosition: (at: string, height: string) => `牆離聲源 ${at}、高 ${height}`,
  notHere: "這裡不能放牆",
  cancelled: "已取消，牆沒有動。",
  replacedPlain: "已改成直立牆，可以左右移動。",
  maxWalls: "最多 3 段牆。",
  maxWallsDelete: "最多 3 段牆，先刪掉一段再加。",
  noRoom: "沒有空位了。",
  added: (at: string, height: string) => `加了一段牆：離聲源 ${at}、高 ${height}。`,
  deleted: (n: number) => `刪掉牆 ${n}，按復原可以救回來。`,
  report: (what: string, why: string | null) => (why ? `${what}。${why}。` : `${what}。`),

  // ── 結果圖卡 ──
  cardCustom: "自訂方案",
  cardBefore: (plan: string) => `A 改造前：${plan}`,
  cardAfter: (plan: string) => `B 改造後：${plan}`,
  cardHeading: "B 比 A 少幾 dB(A)",
  cardLouder: (db: string) => `變大 +${db} dB`,
  cardDrawn: "自己畫的牆約有 ±1 dB 誤差，差距更小就分不出高低。",
  cardModel: "二維模型算出來的相對衰減，尺寸與車流是假設，不是噪音計量測。",
  cardSource: "Sound Barrier Lab",
};

export type Messages = typeof zh;
/** index.html 的 data-i18n 只能指到純文字 */
export type TextKey = { [K in keyof Messages]: Messages[K] extends string ? K : never }[keyof Messages];

const en: Messages = {
  title: "How much noise does a barrier block? | Sound Barrier Lab",
  description:
    "A 2D sound-wave simulation in your browser comparing how noise barriers, lower speeds and trees change traffic noise. Relative attenuation, not a measurement.",
  heading: "How much noise does a barrier block?",
  notice: "This is a simulation of relative attenuation, not a calibrated noise measurement.",
  streetTitle: "Pick a scenario and compare before and after",
  sourceLegend: "Sound source (shared by A and B)",
  sourceRoad: "Road traffic",
  sourceRail: "Rail (metro, light rail)",
  railNote:
    "Rail uses the spectrum for disc-braked metro and light-rail stock from the Dutch statutory method, not measurements from Taiwan. The source is 0.5 m above the rail head, which is assumed level with the road. Heavy-vehicle share and road surface do not apply. Road and rail are each set to their own volume, so do not compare their loudness.",
  railSlow:
    "30 km/h is below the range of these rail coefficients (40 to 100), so this is an extrapolation and only indicative.",
  scenariosLabel: "Scenarios",
  sectionLabel: "Cross-section with editable walls",
  waveLabel: "Sound wave field",
  hint: "Drag a handle to move a wall or change its height; it recalculates when you let go. Tap an empty spot to add a wall. The dot on the left is the source (road or track), the building is on the right. Keyboard: focus a handle and use the arrow keys; Shift moves 1 m.",
  calmNote:
    "Reduced motion: the wave animation is off. When the run finishes you see a still pressure picture of the moment the wave nears the building.",
  paletteLabel: "Wave colours",
  paletteDefault: "Blue and orange",
  paletteCvd: "Colour-blind safe (purple and amber)",
  paletteContrast: "High contrast (black)",
  needJs: "JavaScript is required to run the simulation.",
  progressLabel: "Simulation progress",
  sidesLegend: "Switch A/B",
  sideA: "A before",
  sideB: "B after",
  wallsLabel: "Edit walls",
  addWall: "Add wall",
  undo: "Undo",
  reset: "Reset to scenario",
  numbersSummary: "Edit or delete walls by number",
  numbersHelp:
    "Values snap to 0.1 m and are used exactly as shown. Distance is measured from the source to the building-side face; walls are 0.2 m thick.",
  floorsLegend: "By floor: how much quieter B is than A, in dB(A). Pick a floor to hear it",
  wallError: "Drawn walls carry about ±1 dB of error. Smaller differences between two layouts are not meaningful.",
  listenHeading: "Listen with headphones",
  listenNotice:
    "A simulated preview of relative attenuation, not a calibrated meter. Turn your device volume down before you start.",
  listenStart: "Start listening",
  volume: "Volume",
  limited: "The limiter is active, so the A/B difference you hear is smaller than calculated. Lower the volume slider.",
  bandsSummary: "Reduction by frequency band",
  bandsCaption: "dB quieter in B than in A; negative means louder",
  editSummary: "Edit this plan",
  siteLabel: "Road position (shared by A and B)",
  siteGround: "Ground level",
  siteElevated: "Viaduct deck, 7 m up",
  barrierLabel: "Barrier",
  optionNone: "None",
  optionVertical: "Vertical wall",
  optionTTop: "T-top",
  optionYTop: "Y-top",
  optionArc: "Curved",
  optionBerm: "Low earth berm",
  optionBermArc: "Berm + curved",
  optionHedge: "Hedge",
  optionTrees: "Row of trees",
  optionWalls: "Drawn walls",
  heightLabel: "Height",
  speedLabel: "Speed",
  heavyLabel: "Heavy vehicles",
  roadLegend: "Road surface",
  roadDense: "Dense asphalt",
  roadPorous: "Porous asphalt",
  absorptive: "Absorptive wall face",
  shareHeading: "Share",
  copy: "Copy link",
  saveCard: "Save result image",
  linkLabel: "Share link",
  assumptionsHeading: "Where these numbers come from",
  assume1:
    "2D model: the road and walls are treated as infinitely long. The lane is 5 m from the barrier (except drawn walls) and 15 m from the facade. These are demonstration assumptions, not any real road.",
  assume2:
    "Viaduct: the 7 m deck height and 1 m parapet are assumptions. Sound from the road underneath is not included.",
  assume3:
    "Up to 3 drawn walls, all vertical and 0.2 m thick, at least 1 m from the source, 2 m from the receivers and 0.5 m apart. Closer than that is not accurate.",
  assume4:
    "Reductions above 20 dB are optimistic: sound through the wall, wind and scattering are not modelled, and real roads are not infinite.",
  assume5:
    "At the same traffic flow, slower traffic means more vehicles on the road, so low bands can get louder when many are heavy. Motorcycles are not included.",
  assume6:
    "Trees and hedges use ISO 9613-2 foliage attenuation and block almost nothing. Trunks and soft ground are not modelled.",
  assume7:
    "Porous asphalt only absorbs sound here; quieter tyre noise generation is not included. The 0.8 absorption of wall faces is an assumption.",
  assume8:
    "The sound is synthesized, 125 Hz to 2 kHz in five bands. One average vehicle every 3.6 s and a fixed engine speed are assumptions.",
  assume9:
    "A, B and every floor share one loudness reference, so the difference you hear is the calculated one. It has not been tested with listeners.",
  assumeTenth:
    "The 10th floor needs a taller grid and is calculated only when you pick it. For a rigid screen the solver is within 0.4 dB of the exact solution at that height. There is no reference answer for the full scene with ground, deck and facade, and air absorption and upward vehicle directivity are not modelled, so treat it as indicative.",
  assumeRail:
    "The rail preview is synthesized broadband noise. A 40 m train every 9 s is a compressed assumption; there are no rail joints, curve squeal, motors or horns.",
  sources: "Sources and validation figures are in docs/PHYSICS.md in the source repository (written in Chinese).",
  checkTitle: "Check against theory",
  checkGeometry:
    "Source 5 m before the wall, 0.5 m high; receiver 5 m behind it, 1.5 m high. 2D model (line source), no ground, no air absorption.",
  heightLegend: "Wall height",
  checkStatus: "Showing precomputed Maekawa formula estimates (3 m wall).",
  checkCaption: "Insertion loss of a 3 m wall",
  thFrequency: "Frequency",
  thSimulated: "Simulation",
  thFormula: "Maekawa",
  checkNote:
    "WebGPU uses the validated grid spacing; WASM is a low-resolution version. Differences from the exact solution are in docs/PHYSICS.md in the source repository.",

  langSwitch: "中文",
  paletteLegend: {
    default: "Orange is pressure above ambient, blue is below; darker means a bigger difference.",
    cvd: "Amber is pressure above ambient, dark purple is below; stronger colour means a bigger difference.",
    contrast: "Yellow is pressure above ambient, blue is below; brighter means a bigger difference. Black is silence.",
  },
  shapes: {
    none: "no barrier",
    vertical: "vertical wall",
    "t-top": "T-top wall",
    "y-top": "Y-top wall",
    arc: "curved wall",
    berm: "earth berm",
    hedge: "hedge",
    "berm-arc": "berm + curved wall",
    trees: "row of trees",
    walls: "drawn walls",
  },
  floors: ["1F", "2F", "3F", "4F", "5F"],
  tenthFloor: "10F",
  tenthAsk: "pick to run",
  tenthSight: (side, metres) =>
    `${side}: the 10th floor sees the source directly (line of sight ${metres} m above the barrier), so the direct sound is not blocked.`,
  tenthBlocked: (side, metres) =>
    `${side}: the barrier blocks the 10th floor's view of the source (it rises ${metres} m above the line of sight), so that floor is screened too.`,
  tenthInterference: "The differences shown therefore come from reflections and interference, not from screening.",
  tenthOpen: "Neither plan has a barrier; the 10th floor sees the source directly.",
  simulatingTenth: (side) => `Simulating 10F, ${side} (larger grid, takes longer)…`,
  simulatingTenthSlow: (side) =>
    `Simulating 10F, ${side} (without WebGPU this takes a few minutes; lower floors are already shown)…`,
  railSound: "rail source",
  sides: { a: "A before", b: "B after" },
  describeWalls: (name, walls) => `${name} (${walls.join("; ")})`,
  describeWall: (at, height) => `${at} m from source, ${height} m high`,
  porousRoad: "porous asphalt",
  heavyShare: (percent) => `${percent}% heavy`,
  listSeparator: ", ",
  less: (db) => `${db} dB(A) less`,
  more: (db) => `${db} dB(A) more`,
  computing: "working…",
  customNote: "Custom plans.",
  band: "Band",
  listenStop: "Stop listening",
  listenUnsupported: "This browser does not support AudioWorklet, so listening is unavailable.",
  muted: "Muted.",
  soundPending: "Sound starts when the simulation is done.",
  playing: (where, difference) => `Playing: ${where}. B compared with A: ${difference}.`,
  playingWhere: (floor, side) => `${floor}, ${side}`,
  listenFailed: "Could not start audio.",
  invalidLink: "The settings in this link are incomplete, so the default scenario is shown.",
  copied: "Link copied.",
  copyByHand: "The browser blocked copying. Please copy the link above yourself.",
  imageFailed: "Could not create the image.",
  loading: "Loading the simulation…",
  simulating: (side) => `Simulating ${side}…`,
  simulationFailed: "The calculation failed. Please reload the page.",
  noSimulation: "This browser cannot run the simulation. See the formula estimates below.",
  done: (route, note) => `Done. Route: ${route}. ${note}`,
  checkRunning: "Calculating…",
  checkRoute: (route, note) => `Route: ${route}. ${note}`,
  checkResultCaption: (height) => `Insertion loss of a ${height} m wall`,
  routeNote: (route, gpuFailed) => {
    if (route === "webgpu") return "Simulated with WebGPU.";
    const waiting = gpuFailed ? "This browser has WebGPU but no usable graphics adapter. " : "";
    return route === "wasm"
      ? `${waiting}Low-resolution simulation with WASM.`
      : `${waiting}This browser cannot use WASM, so only Maekawa formula estimates are shown.`;
  },

  plainWallButton: "Use a plain wall",
  fixedOnly:
    "This barrier type has a fixed position; drag its handle or use the slider under “Edit this plan” to change the height. To move it sideways, switch to a plain wall.",
  noWalls: "No walls yet.",
  wallName: (n) => `Wall ${n}`,
  distanceField: "Distance m",
  heightField: "Height m",
  remove: "Delete",
  removeWall: (n) => `Delete wall ${n}`,
  facilityHandle: (height) => `Barrier top, ${height} high. Use arrow keys`,
  wallHandle: (n, at, height) => `Wall ${n} top, ${at} from source, ${height} high. Use arrow keys`,
  facilityHeight: (height) => `Barrier height ${height}`,
  wallPosition: (at, height) => `Wall ${at} from source, ${height} high`,
  notHere: "A wall cannot go here",
  cancelled: "Cancelled; the wall did not move.",
  replacedPlain: "Replaced with a plain wall; you can now move it sideways.",
  maxWalls: "Three walls at most.",
  maxWallsDelete: "Three walls at most. Delete one first.",
  noRoom: "There is no room left.",
  added: (at, height) => `Wall added ${at} from source, ${height} high.`,
  deleted: (n) => `Wall ${n} deleted. Undo brings it back.`,
  report: (what, why) => (why ? `${what}. ${why}.` : `${what}.`),

  cardCustom: "Custom plans",
  cardBefore: (plan) => `A before: ${plan}`,
  cardAfter: (plan) => `B after: ${plan}`,
  cardHeading: "Reduction from A to B, dB(A)",
  cardLouder: (db) => `louder +${db} dB`,
  cardDrawn: "Drawn walls carry about ±1 dB of error; smaller differences are not meaningful.",
  cardModel: "2D model, relative attenuation, assumed dimensions. Not a measurement.",
  cardSource: "Sound Barrier Lab",
};

export const MESSAGES: Record<Lang, Messages> = { "zh-TW": zh, en };

let current: Lang = "zh-TW";
export const setLang = (lang: Lang) => {
  current = lang;
};
export const getLang = () => current;
/** 目前語言的文字 */
export const t = () => MESSAGES[current];
