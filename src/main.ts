import { FREQS } from "./analytic.ts";
import { chooseBackend } from "./backend.ts";
import { compute, simulateWith, type Result, type Simulate } from "./engine.ts";
import { createSolver, type GpuSolver } from "./gpu/solver.ts";
import { CARD, downloadCard, drawCard, oneDecimal } from "./card.ts";
import { Listener } from "./listen.ts";
import {
  decodeSetup,
  encodeSetup,
  reduction,
  plansOf,
  scenarioOf,
  SCENARIOS,
  streetOf,
  voiceOf,
  type Plan,
  type Results,
  type Scenario,
  type Setup,
  type Side,
} from "./scenarios.ts";
import { SectionEditor } from "./section.ts";
import { Engine, SHAPES, type Shape, type Street } from "./shot.ts";
import {
  BANDS,
  DX_GPU,
  fits,
  FLOOR_HEIGHTS,
  HEIGHT_RANGE,
  runStreet,
  SECTION,
  showStill,
  whenVisible,
  type Attenuation,
  type Transfers,
} from "./street.ts";
import { wallsFit, withWalls } from "./walls.ts";

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector);

const engineReady =
  typeof WebAssembly === "object"
    ? Engine.load(async () => {
        const response = await fetch(`${import.meta.env.BASE_URL}sbl.wasm`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
    : Promise.resolve(null);

const hasWebGpu = "gpu" in navigator;
let solver: GpuSolver | null = null;
const solverReady = createSolver().then(async (created) => {
  const canvas = find<HTMLCanvasElement>("#wave");
  if (created && canvas && (await created.attach(canvas))) solver = created;
  else created?.destroy();
});

/** Engine 一次只能載入一個場景，所以模擬排隊跑。 */
let queue: Promise<unknown> = Promise.resolve();
function enqueue(job: () => Promise<void>): void {
  queue = queue.then(job).catch((error: unknown) => {
    console.error(error);
    const status = find<HTMLElement>("#street-status");
    if (status) status.textContent = "計算失敗，請重新整理頁面。 / Simulation failed, please reload.";
  });
}

function dropSolver(): void {
  solver?.destroy();
  solver = null;
  const canvas = find<HTMLCanvasElement>("#wave");
  if (canvas) canvas.hidden = true;
}

function cell(tag: "th" | "td", text: string): HTMLTableCellElement {
  const element = document.createElement(tag);
  if (tag === "th") element.scope = "row";
  element.textContent = text;
  return element;
}

function fill(body: HTMLElement | null, rows: [string, ...string[]][]): void {
  body?.replaceChildren(
    ...rows.map(([head, ...values]) => {
      const tr = document.createElement("tr");
      tr.append(cell("th", head), ...values.map((value) => cell("td", value)));
      return tr;
    }),
  );
}

// ── 和公式對照的表 ──────────────────────────────

const screenForm = find<HTMLFormElement>("#controls");
let screenTicket = 0;

const screenDb = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} dB`);

function showScreen({ choice, rows }: Result, height: number): void {
  const status = find<HTMLElement>("#status");
  if (status) status.textContent = `目前路線：${choice.route}。${choice.note}`;
  fill(
    find("#rows"),
    rows.map((row) => [`${row.freq} Hz`, screenDb(row.simulated), screenDb(row.maekawa)]),
  );
  const caption = find("#caption");
  if (caption) caption.textContent = `牆高 ${height} m 的插入損失`;
}

/** 用 GPU 以驗證過的格距算一列；失敗回 null。 */
async function screenOnGpu(engine: Engine, gpu: GpuSolver, height: number): Promise<Simulate | null> {
  try {
    const levels: number[][] = [];
    for (const wall of [false, true]) {
      gpu.load(engine, engine.loadScreen(height, DX_GPU, wall));
      await gpu.run(Number.MAX_SAFE_INTEGER);
      await gpu.finish(engine);
      if (gpu.lost) return null;
      levels.push(FREQS.map((freq) => engine.level(0, freq)));
    }
    return (_, freq) => {
      const i = FREQS.indexOf(freq as (typeof FREQS)[number]);
      return levels[0]![i]! - levels[1]![i]!;
    };
  } catch {
    return null;
  }
}

function updateScreen(): void {
  if (!screenForm) return;
  const height = Number(new FormData(screenForm).get("height"));
  const ticket = ++screenTicket;
  const status = find<HTMLElement>("#status");
  if (status) status.textContent = "計算中……";
  enqueue(async () => {
    const engine = await engineReady;
    await solverReady;
    // 讓瀏覽器先畫出「計算中」，再做會占住主執行緒的計算
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (ticket !== screenTicket) return;
    let simulate = engine && solver ? await screenOnGpu(engine, solver, height) : null;
    const onGpu = simulate !== null;
    if (engine && solver && !onGpu) dropSolver();
    if (engine) simulate ??= simulateWith(engine);
    showScreen(compute(height, simulate, { hasWebGpu, hasWebGpuSolver: onGpu }), height);
  });
}

// ── 街道剖面：改造前後兩個方案 ──────────────────

const streetForm = find<HTMLFormElement>("#street")!;
const listenButton = find<HTMLButtonElement>("#listen")!;
const volume = find<HTMLInputElement>("#volume")!;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const shared = decodeSetup(location.search);
let setup: Setup = shared ?? SCENARIOS[0]!.setup;
let streetTicket = 0;
/** 算過的場景；換路線（格距不同）就不能混用 */
const cache = new Map<string, Transfers>();
/** 目前設定的結果；還沒算好是 null */
let results: Results | null = null;
let engine: Engine | null = null;
/** 畫布上停著哪一個場景 */
let pictured = "";

const keyOf = (street: Street) => `${solver ? "gpu" : "cpu"} ${JSON.stringify(street)}`;

function setText(selector: string, text: string): void {
  const element = find(selector);
  if (element && element.textContent !== text) element.textContent = text;
}

const SHAPE_NAMES: Record<Shape, string> = {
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
};

const describe = ({ shape, height, walls, absorptive, road, kmh, heavy }: Plan) =>
  [
    walls
      ? `${SHAPE_NAMES[shape]}（${walls.map((wall) => `離聲源 ${wall.at} m 高 ${wall.height} m`).join("；")}）`
      : shape === "none"
        ? SHAPE_NAMES[shape]
        : `${SHAPE_NAMES[shape]} ${height} m`,
    ...(absorptive ? ["牆面吸音"] : []),
    ...(road === "porous" ? ["多孔隙鋪面"] : []),
    `${kmh} km/h`,
    `大車 ${Math.round(heavy * 100)}%`,
  ].join("、");

const hasDrawnWalls = ({ a, b }: Setup) => Boolean(a.walls ?? b.walls);

const FLOOR_NAMES = ["一樓", "二樓", "三樓", "四樓", "五樓"];
const SIDE_NAMES: Record<Side, string> = { a: "A 改造前", b: "B 改造後" };

/** 沒有設施時高度與吸音沒有意義，統一成同一個值，網址與快取才不會多出重複的狀態。 */
const tidy = (plan: Plan): Plan => (plan.shape === "none" ? { ...plan, height: 0, absorptive: false } : plan);

function readForm(): Setup {
  const data = new FormData(streetForm);
  const site = data.get("site") === "elevated" ? "elevated" : "ground";
  const chosen = SHAPES.find((name) => name === field("shape").value) ?? "none";
  // 換成高架時，橋面上放不了的設施與牆拿掉
  const allowed = (plan: Plan): Plan => {
    if (plan.walls) return withWalls(plan, plan.walls.filter((wall) => wallsFit([wall], site)));
    return tidy(fits(plan.shape, site) ? plan : { ...plan, shape: "none" });
  };
  const [low, high] = HEIGHT_RANGE[chosen];
  const { walls } = setup[setup.side];
  const plan: Plan = {
    ...(field("shape").value === "walls" && walls
      ? { shape: "walls", height: 0, walls }
      : { shape: chosen, height: Math.min(high, Math.max(low, Number(field("wall").value))) }),
    absorptive: field("absorptive").checked,
    road: data.get("road") === "porous" ? "porous" : "dense",
    kmh: Number(data.get("speed")),
    heavy: Number(data.get("heavy")) / 100,
  };
  return {
    site,
    a: allowed(setup.side === "a" ? plan : setup.a),
    b: allowed(setup.side === "b" ? plan : setup.b),
    floor: Math.min(setup.floor, FLOOR_HEIGHTS[site].length - 1),
    side: setup.side,
  };
}

const field = (name: string) => streetForm.elements.namedItem(name) as HTMLInputElement;

/** 高度範圍跟著設施種類走，旁邊的數字跟著滑桿走。 */
function syncControls(): void {
  const shape = field("shape").value as Shape;
  const [low, high] = HEIGHT_RANGE[shape];
  const wall = field("wall");
  if (shape !== "none" && shape !== "walls") {
    wall.min = String(low);
    wall.max = String(high);
  }
  const free = shape === "none" || shape === "walls";
  wall.disabled = free;
  field("absorptive").disabled = ["none", "berm", "hedge", "trees"].includes(shape);
  setText("#wall-value", free ? "—" : `${Number(wall.value).toFixed(1)} m`);
  setText("#heavy-value", `${field("heavy").value}%`);
}

function writeForm(): void {
  const plan = setup[setup.side];
  field("site").value = setup.site;
  field("shape").value = plan.shape;
  for (const option of streetForm.querySelectorAll<HTMLOptionElement>("#shape option")) {
    // 自己畫的牆只能從畫面上改，不能從選單選
    option.disabled = option.value === "walls" || !fits(option.value as Shape, setup.site);
    if (option.value === "walls") option.hidden = plan.shape !== "walls";
  }
  syncControls();
  if (HEIGHT_RANGE[plan.shape][1] > 0) field("wall").value = String(plan.height);
  field("speed").value = String(plan.kmh);
  field("heavy").value = String(Math.round(plan.heavy * 100));
  field("road").value = plan.road;
  field("absorptive").checked = plan.absorptive;
  syncControls();
}

// ── 結果 ────────────────────────────────────────

const less = (value: number) => {
  const text = oneDecimal(Math.abs(value));
  return Number(oneDecimal(value)) < 0 ? `大 ${text} dB(A)` : `少 ${text} dB(A)`;
};

/** 一列一層樓，最高的在上面。列在換道路位置時才重建，不然鍵盤焦點會跑掉。 */
function showFloors(rows: Attenuation[] | null): void {
  const box = find<HTMLElement>("#floor-rows")!;
  const heights = FLOOR_HEIGHTS[setup.site];
  if (box.childElementCount !== heights.length) {
    box.replaceChildren(
      ...heights
        .map((height, floor) => {
          const label = document.createElement("label");
          label.className = "floor";
          const input = Object.assign(document.createElement("input"), { type: "radio", name: "floor", value: floor });
          const name = Object.assign(document.createElement("span"), {
            textContent: `${FLOOR_NAMES[floor]} ${height} m`,
          });
          const track = Object.assign(document.createElement("span"), { className: "track" });
          track.append(Object.assign(document.createElement("span"), { className: "bar" }));
          label.append(input, name, track, document.createElement("output"));
          return label;
        })
        .toReversed(),
    );
  }
  // 刻度至少 10 dB，差很小的時候不會被放大成很長的一條
  const scale = Math.max(10, ...(rows ?? []).map(({ total }) => Math.abs(total)));
  for (const label of box.children) {
    const input = label.querySelector("input")!;
    const total = rows?.[Number(input.value)]?.total;
    input.checked = Number(input.value) === setup.floor;
    const bar = label.querySelector<HTMLElement>(".bar")!;
    bar.style.width = `${total === undefined ? 0 : (Math.abs(total) / scale) * 100}%`;
    bar.classList.toggle("louder", (total ?? 0) < 0);
    label.querySelector("output")!.textContent = total === undefined ? "計算中" : less(total);
  }
}

function showBands(rows: Attenuation[] | null): void {
  const heights = FLOOR_HEIGHTS[setup.site];
  const head = ["頻帶", ...heights.map((_, floor) => FLOOR_NAMES[floor]!)].map((text) =>
    Object.assign(document.createElement("th"), { scope: "col", textContent: text }),
  );
  find("#street-head")?.replaceChildren(...head);
  const row = (name: string, value: (floor: Attenuation) => number): [string, ...string[]] => [
    name,
    ...heights.map((_, floor) => (rows ? oneDecimal(value(rows[floor]!)) : "—")),
  ];
  fill(find("#street-rows"), [
    ...BANDS.map((freq, b) => row(`${freq} Hz`, (f) => f.bands[b]!)),
    row("dB(A)", (f) => f.total),
  ]);
}

/** 把目前的設定與結果寫到畫面和聲音。便宜，任何改變都整份重寫。 */
function render(): void {
  const scenario = scenarioOf(setup);
  for (const button of document.querySelectorAll<HTMLButtonElement>("#scenarios button")) {
    button.setAttribute("aria-pressed", String(button.value === scenario?.id));
  }
  setText("#scenario-note", scenario?.noteZh ?? "自訂方案。");
  setText("#scenario-note-en", scenario?.noteEn ?? "Custom plans.");
  for (const input of document.querySelectorAll<HTMLInputElement>("#sides input")) {
    input.checked = input.value === setup.side;
  }
  setText("#plan-a", describe(setup.a));
  setText("#plan-b", describe(setup.b));
  find<HTMLElement>("#wall-error")!.hidden = !hasDrawnWalls(setup);
  setText("#editing", SIDE_NAMES[setup.side]);
  fitCanvas();
  editor.show(setup);
  find("#undo")!.setAttribute("aria-disabled", String(past.length === 0));
  find("#reset")!.setAttribute("aria-disabled", String(scenario === home));
  const rows = engine && results ? reduction(engine, setup, results) : null;
  showFloors(rows);
  showBands(rows);
  find<HTMLButtonElement>("#save-card")!.disabled = !rows;
  const url = new URL(location.href);
  url.search = encodeSetup(setup);
  url.hash = "";
  find<HTMLInputElement>("#link")!.value = url.href;
  renderSound(rows);
}

/** 改過的設定，最近的在最後面。只記方案的改變，換樓層、切 A/B 不算。 */
const past: Setup[] = [];
const PAST_LIMIT = 50;
/** 「回到情境預設」要回到哪裡：最近一次用的情境；自訂網址就看道路位置 */
let home: Scenario = scenarioOf(setup) ?? SCENARIOS.find((s) => s.setup.site === setup.site)!;

const editor = new SectionEditor(
  {
    section: find<HTMLElement>("#section")!,
    svg: find<SVGSVGElement>("#outline")!,
    readout: find<HTMLElement>("#wall-readout")!,
    add: find<HTMLButtonElement>("#add-wall")!,
    rows: find<HTMLElement>("#wall-rows")!,
  },
  (plan) => apply({ ...setup, [setup.side]: plan }),
);

function apply(next: Setup, remember = true): void {
  if (remember && plansOf(next) !== plansOf(setup)) {
    past.push(setup);
    if (past.length > PAST_LIMIT) past.shift();
  }
  setup = next;
  home = scenarioOf(setup) ?? home;
  history.replaceState(null, "", `?${encodeSetup(setup)}`);
  setText("#share-status", "");
  writeForm();
  updateStreet();
}

// ── 計算 ────────────────────────────────────────

function lookUp(): Results | null {
  const [a, b] = [cache.get(keyOf(streetOf(setup, "a"))), cache.get(keyOf(streetOf(setup, "b")))];
  return a && b ? { a, b } : null;
}

function updateStreet(): void {
  const ticket = ++streetTicket;
  const cancelled = () => ticket !== streetTicket;
  results = lookUp();
  render();
  if (!results) delete document.documentElement.dataset["ready"];
  enqueue(async () => {
    if (cancelled()) return;
    engine = await engineReady;
    await solverReady;
    const running = engine;
    const status = find<HTMLElement>("#street-status")!;
    const bar = find<HTMLProgressElement>("#street-progress")!;
    if (!running) {
      status.textContent = "這個瀏覽器無法執行模擬，請看下面的公式估算。 / Simulation is not available in this browser.";
      return;
    }
    const run = (street: Street, animate: boolean) =>
      runStreet(running, solver, street, {
        animate,
        cancelled,
        progress(done, steps) {
          bar.max = steps;
          bar.value = done;
        },
        async frame() {
          await whenVisible(document);
          await new Promise<void>((resolve) => {
            if (solver) requestAnimationFrame(() => resolve());
            else setTimeout(resolve);
          });
        },
      });
    const attempt = async (): Promise<boolean> => {
      // 正在看的那一邊最後算，畫面才會停在它的波形
      for (const side of [setup.side === "a" ? "b" : "a", setup.side] as const) {
        const street = streetOf(setup, side);
        if (cache.has(keyOf(street))) continue;
        status.textContent = `模擬 ${SIDE_NAMES[side]}…… / Simulating ${side.toUpperCase()}…`;
        bar.hidden = false;
        const watched = solver !== null && side === setup.side;
        if (watched) find<HTMLElement>("#wave")!.classList.remove("stale");
        pictured = "";
        const transfers = await run(street, watched && !calm.matches);
        if (!transfers) return false;
        cache.set(keyOf(street), transfers);
      }
      const seen = streetOf(setup, setup.side);
      if (solver && pictured !== keyOf(seen)) {
        find<HTMLElement>("#wave")!.classList.remove("stale");
        solver.load(running, running.loadStreet(seen, DX_GPU));
        showStill(running, solver);
        pictured = keyOf(seen);
      }
      return true;
    };
    let finished: boolean;
    try {
      finished = await attempt();
    } catch (error) {
      if (!solver) throw error;
      // GPU 失敗（裝置失效、記憶體不足）：換成 WASM 重跑一次
      dropSolver();
      finished = await attempt();
    }
    if (!finished || cancelled()) return;
    bar.hidden = true;
    results = lookUp();
    render();
    const { route, note } = chooseBackend({ hasWebGpu, hasWasm: true, hasWebGpuSolver: solver !== null });
    status.textContent = `完成。目前路線：${route}。${note}`;
    document.documentElement.dataset["ready"] = "1";
  });
}

/** 畫布的長寬比跟著剖面走（高架比較高），外框才對得準。 */
function fitCanvas(): void {
  const canvas = find<HTMLCanvasElement>("#wave")!;
  const height = Math.round((canvas.width * SECTION.height[setup.site]) / SECTION.width);
  if (canvas.height === height) return;
  canvas.height = height;
  // 換大小會清成黑色，先藏起來，等下一次畫波再顯示
  canvas.classList.add("stale");
}

// ── 試聽 ────────────────────────────────────────

const listener = new Listener(() => {
  find<HTMLElement>("#limited")!.hidden = false;
});

const voice = () => (engine && results ? voiceOf(engine, setup, results, Number(volume.value)) : null);

function renderSound(rows: Attenuation[] | null): void {
  const { on } = listener;
  listener.set(voice());
  find<HTMLElement>("#limited")!.hidden = true;
  listenButton.setAttribute("aria-pressed", String(on));
  listenButton.textContent = on ? "停止試聽 Stop" : "開啟試聽 Listen";
  setText("#volume-value", `${volume.value.replace("-", "−")} dB`);
  const total = rows?.[setup.floor]?.total;
  const where = `${FLOOR_NAMES[setup.floor]}、${SIDE_NAMES[setup.side]}`;
  if (!Listener.supported) setText("#listen-status", "這個瀏覽器不支援 AudioWorklet，無法試聽。 / Listening is not supported.");
  else if (!on) setText("#listen-status", "目前靜音。 / Muted.");
  else if (total === undefined) setText("#listen-status", "算好之後就會出聲。 / Sound starts when the simulation is done.");
  else setText("#listen-status", `正在播放：${where}。B 比 A ${less(total)}。`);
}

function stopListening(): void {
  if (!listener.on) return;
  listener.stop();
  render();
}

listenButton.disabled = !Listener.supported;
listenButton.addEventListener("click", () => {
  if (listener.on) {
    stopListening();
    return;
  }
  const started = listener.start(voice);
  render();
  started.catch((error: unknown) => {
    console.error(error);
    render();
    setText("#listen-status", "無法開啟聲音。 / Could not start audio.");
  });
});
volume.addEventListener("input", render);
// 換到別的分頁或離開就停，回來要自己再按一次
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopListening();
});
addEventListener("pagehide", stopListening);

// ── 操作 ────────────────────────────────────────

find("#scenarios")?.append(
  ...SCENARIOS.map(({ id, zh, en }) => {
    const button = Object.assign(document.createElement("button"), { type: "button", value: id, textContent: zh });
    button.append(Object.assign(document.createElement("span"), { lang: "en", textContent: en }));
    button.addEventListener("click", () => {
      home = SCENARIOS.find((s) => s.id === id)!;
      apply(home.setup);
    });
    return button;
  }),
);
find("#sides")?.addEventListener("change", (event) => {
  apply({ ...setup, side: (event.target as HTMLInputElement).value === "b" ? "b" : "a" });
});
find("#floors")?.addEventListener("change", (event) => {
  apply({ ...setup, floor: Number((event.target as HTMLInputElement).value) });
});
streetForm.addEventListener("input", syncControls);
streetForm.addEventListener("change", () => apply(readForm()));

find("#undo")?.addEventListener("click", () => {
  const last = past.pop();
  if (last) apply({ ...last, floor: Math.min(setup.floor, FLOOR_HEIGHTS[last.site].length - 1) }, false);
});
find("#reset")?.addEventListener("click", () => {
  if (scenarioOf(setup) !== home) apply({ ...home.setup, side: setup.side });
});

find("#copy")?.addEventListener("click", async () => {
  const link = find<HTMLInputElement>("#link")!;
  try {
    await navigator.clipboard.writeText(link.value);
    setText("#share-status", "已複製連結。 / Link copied.");
  } catch {
    link.select();
    setText("#share-status", "瀏覽器不允許自動複製，請自己複製上面的連結。 / Please copy the link above.");
  }
});
find("#save-card")?.addEventListener("click", async () => {
  if (!engine || !results) return;
  const scenario = scenarioOf(setup);
  const card = Object.assign(document.createElement("canvas"), CARD);
  const bars = reduction(engine, setup, results)
    .map(({ total }, floor) => ({ label: `${FLOOR_NAMES[floor]} ${FLOOR_HEIGHTS[setup.site][floor]} m`, value: total }))
    .toReversed();
  const title = scenario ? `${scenario.zh} · ${scenario.en}` : "自訂方案 · Custom plans";
  drawCard(card, { title, before: describe(setup.a), after: describe(setup.b), drawn: hasDrawnWalls(setup) }, bars);
  await downloadCard(card, `sound-barrier-${scenario?.id ?? "custom"}.png`);
});

const canvas = find<HTMLCanvasElement>("#wave");
void solverReady.then(() => {
  if (canvas) canvas.hidden = solver === null;
});

screenForm?.addEventListener("change", updateScreen);
if (location.search && !shared) setText("#share-status", "連結裡的設定不完整，改用預設情境。 / Invalid link, showing the default.");
writeForm();
updateStreet();
updateScreen();
