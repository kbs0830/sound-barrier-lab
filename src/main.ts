import { FREQS } from "./analytic.ts";
import { chooseBackend, type Route } from "./backend.ts";
import { compute, simulateWith, type Result, type Simulate } from "./engine.ts";
import { createSolver, type GpuSolver } from "./gpu/solver.ts";
import { CARD, downloadCard, drawCard, oneDecimal } from "./card.ts";
import { getLang, langOf, pageFor, setLang, t, type TextKey } from "./i18n.ts";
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
import { isPalette, PALETTES, type Palette } from "./palette.ts";
import { SectionEditor } from "./section.ts";
import { Engine, SHAPES, type Shape, type Street } from "./shot.ts";
import {
  BANDS,
  DX_GPU,
  fits,
  floorAt,
  FLOOR_HEIGHTS,
  HEIGHT_RANGE,
  heightOf,
  RAIL_SPEEDS,
  rowOf,
  runStreet,
  SECTION,
  showStill,
  TENTH,
  whenVisible,
  type Attenuation,
  type Transfers,
} from "./street.ts";
import { tenthClearance, wallsFit, withWalls } from "./walls.ts";
import { registerWebMcp } from "./webmcp.ts";

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector);

setLang(langOf(location.search, document.documentElement.lang));

function setText(selector: string, text: string): void {
  const element = find(selector);
  if (element && element.textContent !== text) element.textContent = text;
}

/** 換語言時要重寫的狀態文字 */
const live = new Map<string, () => string>();
function say(selector: string, text: () => string): void {
  live.set(selector, text);
  setText(selector, text());
}

const routeNote = (route: Route) => t().routeNote(route, hasWebGpu && route !== "webgpu");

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
    say("#street-status", () => t().simulationFailed);
  });
}

function dropSolver(): void {
  solver?.destroy();
  solver = null;
  const canvas = find<HTMLCanvasElement>("#wave");
  if (canvas) canvas.hidden = true;
  find<HTMLElement>("#wave-options")!.hidden = true;
  find("#section")!.removeAttribute("data-palette");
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
  say("#status", () => t().checkRoute(choice.route, routeNote(choice.route)));
  fill(
    find("#rows"),
    rows.map((row) => [`${row.freq} Hz`, screenDb(row.simulated), screenDb(row.maekawa)]),
  );
  say("#caption", () => t().checkResultCaption(height));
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
  say("#status", () => t().checkRunning);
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

const describe = ({ shape, height, walls, absorptive, road, kmh, heavy }: Plan, rail: boolean) =>
  [
    walls
      ? t().describeWalls(
          t().shapes[shape],
          walls.map((wall) => t().describeWall(wall.at, wall.height)),
        )
      : shape === "none"
        ? t().shapes[shape]
        : `${t().shapes[shape]} ${height} m`,
    ...(absorptive ? [t().absorptive] : []),
    // 鐵道用不到路面和大車比例
    ...(rail ? [t().railSound] : road === "porous" ? [t().porousRoad] : []),
    `${kmh} km/h`,
    ...(rail ? [] : [t().heavyShare(Math.round(heavy * 100))]),
  ].join(t().listSeparator);

const hasDrawnWalls = ({ a, b }: Setup) => Boolean(a.walls ?? b.walls);

/** 沒有設施時高度與吸音沒有意義，統一成同一個值，網址與快取才不會多出重複的狀態。 */
const tidy = (plan: Plan): Plan => (plan.shape === "none" ? { ...plan, height: 0, absorptive: false } : plan);

function readForm(): Setup {
  const data = new FormData(streetForm);
  const site = data.get("site") === "elevated" ? "elevated" : "ground";
  const chosen = SHAPES.find((name) => name === field("shape").value) ?? "none";
  const keepFloor = setup.floor === TENTH ? TENTH : Math.min(setup.floor, FLOOR_HEIGHTS[site].length - 1);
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
    road: field("road").value === "porous" ? "porous" : "dense",
    kmh: Number(data.get("speed")),
    heavy: Number(field("heavy").value) / 100,
  };
  return {
    site,
    source: setup.source,
    a: allowed(setup.side === "a" ? plan : setup.a),
    b: allowed(setup.side === "b" ? plan : setup.b),
    floor: keepFloor,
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
  const rail = setup.source === "rail";
  field("heavy").disabled = rail;
  for (const input of streetForm.querySelectorAll<HTMLInputElement>('input[name="road"]')) input.disabled = rail;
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
  return Number(oneDecimal(value)) < 0 ? t().more(text) : t().less(text);
};

const floorName = (floor: number) => (floor === TENTH ? t().tenthFloor : t().floors[floor]!);

/** 一列一層樓，最高的在上面（十樓最上）。列在換道路位置時才重建，不然鍵盤焦點會跑掉。 */
function showFloors(rows: Attenuation[] | null): void {
  const box = find<HTMLElement>("#floor-rows")!;
  const floors = [...FLOOR_HEIGHTS[setup.site].keys(), TENTH];
  if (box.childElementCount !== floors.length) {
    box.replaceChildren(
      ...floors.toReversed().map((floor) => {
        const label = document.createElement("label");
        label.className = "floor";
        const input = Object.assign(document.createElement("input"), { type: "radio", name: "floor", value: floor });
        const name = Object.assign(document.createElement("span"), { className: "name" });
        const track = Object.assign(document.createElement("span"), { className: "track" });
        track.append(Object.assign(document.createElement("span"), { className: "bar" }));
        // 不用 <output>：它是即時區域，每次重算五層都會被念一遍
        label.append(input, name, track, Object.assign(document.createElement("span"), { className: "value" }));
        return label;
      }),
    );
  }
  // 刻度至少 10 dB，差很小的時候不會被放大成很長的一條
  const scale = Math.max(10, ...(rows ?? []).map(({ total }) => Math.abs(total)));
  for (const label of box.children) {
    const input = label.querySelector("input")!;
    const floor = Number(input.value);
    const total = rows?.[rowOf(setup.site, floor)]?.total;
    input.checked = floor === setup.floor;
    label.querySelector(".name")!.textContent = `${floorName(floor)} ${heightOf(setup.site, floor)} m`;
    const bar = label.querySelector<HTMLElement>(".bar")!;
    bar.style.width = `${total === undefined ? 0 : (Math.abs(total) / scale) * 100}%`;
    bar.classList.toggle("louder", (total ?? 0) < 0);
    const waiting = floor === TENTH && setup.floor !== TENTH ? t().tenthAsk : t().computing;
    label.querySelector(".value")!.textContent = total === undefined ? waiting : less(total);
  }
}

/** 十樓的視線說明：兩邊都看得到聲源時，差值不能當成牆的效果 */
function showTenthNote(): void {
  const note = find<HTMLElement>("#tenth-note")!;
  note.hidden = setup.floor !== TENTH;
  const rail = setup.source === "rail";
  const sights = (["a", "b"] as const).flatMap((side) => {
    const clearance = tenthClearance(setup[side], setup.site, rail);
    return clearance === null ? [] : [{ side: t().sides[side], clearance }];
  });
  const lines = sights.map(({ side, clearance }) =>
    (clearance > 0 ? t().tenthSight : t().tenthBlocked)(side, oneDecimal(Math.abs(clearance))),
  );
  if (sights.length > 0 && sights.every(({ clearance }) => clearance > 0)) lines.push(t().tenthInterference);
  setText("#tenth-note", lines.join(getLang() === "en" ? " " : "") || t().tenthOpen);
}

function showBands(rows: Attenuation[] | null): void {
  const count = rows?.length ?? FLOOR_HEIGHTS[setup.site].length;
  const names = Array.from({ length: count }, (_, row) => floorName(floorAt(setup.site, row)));
  const head = [t().band, ...names].map((text) =>
    Object.assign(document.createElement("th"), { scope: "col", textContent: text }),
  );
  find("#street-head")?.replaceChildren(...head);
  const row = (name: string, value: (floor: Attenuation) => number): [string, ...string[]] => [
    name,
    ...names.map((_, i) => (rows ? oneDecimal(value(rows[i]!)) : "—")),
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
  setText("#scenario-note", (getLang() === "en" ? scenario?.noteEn : scenario?.noteZh) ?? t().customNote);
  for (const input of document.querySelectorAll<HTMLInputElement>("#sides input")) {
    input.checked = input.value === setup.side;
  }
  const rail = setup.source === "rail";
  for (const input of document.querySelectorAll<HTMLInputElement>("#source input")) {
    input.checked = input.value === setup.source;
  }
  find<HTMLElement>("#rail-note")!.hidden = !rail;
  find<HTMLElement>("#rail-slow")!.hidden = !(rail && [setup.a, setup.b].some(({ kmh }) => kmh < RAIL_SPEEDS[0]));
  setText("#plan-a", describe(setup.a, rail));
  setText("#plan-b", describe(setup.b, rail));
  find<HTMLElement>("#wall-error")!.hidden = !hasDrawnWalls(setup);
  setText("#editing", t().sides[setup.side]);
  fitCanvas();
  editor.show(setup);
  find("#undo")!.setAttribute("aria-disabled", String(past.length === 0));
  find("#reset")!.setAttribute("aria-disabled", String(scenario === home));
  const rows = engine && results ? reduction(engine, setup, results) : null;
  showFloors(rows);
  showTenthNote();
  showBands(rows);
  find<HTMLButtonElement>("#save-card")!.disabled = !rows;
  find<HTMLInputElement>("#link")!.value = new URL(pageFor(encodeSetup(setup), getLang()), location.href).href;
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
  history.replaceState(null, "", pageFor(encodeSetup(setup), getLang()));
  say("#share-status", () => "");
  writeForm();
  updateStreet();
}

// ── 計算 ────────────────────────────────────────

const streetFor = (side: Side, tenth: boolean): Street => ({ ...streetOf(setup, side), ...(tenth && { tenth }) });

function cached(tenth: boolean): Results | null {
  const [a, b] = [cache.get(keyOf(streetFor("a", tenth))), cache.get(keyOf(streetFor("b", tenth)))];
  return a && b ? { a, b } : null;
}

/** 低樓層算好才有結果；十樓算過（快取裡有）就接在後面 */
function lookUp(): Results | null {
  const low = cached(false);
  const high = low && cached(true);
  return low && high ? { a: [...low.a, ...high.a], b: [...low.b, ...high.b] } : low;
}

/** 選中的樓層有沒有算出來 */
const hasChosenFloor = (found: Results | null) => Boolean(found?.a[rowOf(setup.site, setup.floor)]);

function updateStreet(): void {
  const ticket = ++streetTicket;
  const cancelled = () => ticket !== streetTicket;
  results = lookUp();
  render();
  if (!hasChosenFloor(results)) delete document.documentElement.dataset["ready"];
  enqueue(async () => {
    if (cancelled()) return;
    engine = await engineReady;
    await solverReady;
    const running = engine;
    const bar = find<HTMLProgressElement>("#street-progress")!;
    if (!running) {
      say("#street-status", () => t().noSimulation);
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
      // 十樓選到了才算，而且排在低樓層後面
      for (const tenth of setup.floor === TENTH ? [false, true] : [false]) {
        // 正在看的那一邊最後算，畫面才會停在它的波形
        for (const side of [setup.side === "a" ? "b" : "a", setup.side] as const) {
          const street = streetFor(side, tenth);
          if (cache.has(keyOf(street))) continue;
          const slow = solver === null;
          say("#street-status", () => {
            const message = !tenth ? t().simulating : slow ? t().simulatingTenthSlow : t().simulatingTenth;
            return message(t().sides[side]);
          });
          bar.hidden = false;
          // 十樓的網格比畫布高，不畫
          const watched = !tenth && solver !== null && side === setup.side;
          // 減少動態時畫布不跟著跑，算完才放靜態圖
          if (watched && !calm.matches) find<HTMLElement>("#wave")!.classList.remove("stale");
          pictured = "";
          const transfers = await run(street, watched && !calm.matches);
          if (!transfers) return false;
          cache.set(keyOf(street), transfers);
        }
        // 低樓層先顯示，不用等十樓
        results = lookUp();
        render();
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
    const { route } = chooseBackend({ hasWebGpu, hasWasm: true, hasWebGpuSolver: solver !== null });
    say("#street-status", () => t().done(route, routeNote(route)));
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

const voice = () =>
  engine && results && hasChosenFloor(results) ? voiceOf(engine, setup, results, Number(volume.value)) : null;

function renderSound(rows: Attenuation[] | null): void {
  const { on } = listener;
  listener.set(voice());
  find<HTMLElement>("#limited")!.hidden = true;
  listenButton.setAttribute("aria-pressed", String(on));
  listenButton.textContent = on ? t().listenStop : t().listenStart;
  setText("#volume-value", `${volume.value.replace("-", "−")} dB`);
  const total = rows?.[rowOf(setup.site, setup.floor)]?.total;
  const where = t().playingWhere(floorName(setup.floor), t().sides[setup.side]);
  if (!Listener.supported) setText("#listen-status", t().listenUnsupported);
  else if (!on) setText("#listen-status", t().muted);
  else if (total === undefined) setText("#listen-status", t().soundPending);
  else setText("#listen-status", t().playing(where, less(total)));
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
    setText("#listen-status", t().listenFailed);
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
  ...SCENARIOS.map(({ id }) => {
    const button = Object.assign(document.createElement("button"), { type: "button", value: id });
    button.addEventListener("click", () => {
      home = SCENARIOS.find((s) => s.id === id)!;
      apply({ ...home.setup, source: setup.source });
    });
    return button;
  }),
);
find("#source")?.addEventListener("change", (event) => {
  apply({ ...setup, source: (event.target as HTMLInputElement).value === "rail" ? "rail" : "road" });
});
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
  if (!last) return;
  const floor = setup.floor === TENTH ? TENTH : Math.min(setup.floor, FLOOR_HEIGHTS[last.site].length - 1);
  apply({ ...last, source: setup.source, floor }, false);
});
find("#reset")?.addEventListener("click", () => {
  if (scenarioOf(setup) !== home) apply({ ...home.setup, source: setup.source, side: setup.side });
});

find("#copy")?.addEventListener("click", async () => {
  const link = find<HTMLInputElement>("#link")!;
  try {
    await navigator.clipboard.writeText(link.value);
    say("#share-status", () => t().copied);
  } catch {
    link.select();
    say("#share-status", () => t().copyByHand);
  }
});
find("#save-card")?.addEventListener("click", async () => {
  if (!engine || !results) return;
  const scenario = scenarioOf(setup);
  const card = Object.assign(document.createElement("canvas"), CARD);
  const bars = reduction(engine, setup, results)
    .map(({ total }, row) => {
      const floor = floorAt(setup.site, row);
      return { label: `${floorName(floor)} ${heightOf(setup.site, floor)} m`, value: total };
    })
    .toReversed();
  const title = (getLang() === "en" ? scenario?.en : scenario?.zh) ?? t().cardCustom;
  try {
    const rail = setup.source === "rail";
    const [before, after] = [describe(setup.a, rail), describe(setup.b, rail)];
    drawCard(card, { title, before, after, drawn: hasDrawnWalls(setup) }, bars);
    await downloadCard(card, `sound-barrier-${scenario?.id ?? "custom"}.png`);
  } catch (error) {
    console.error(error);
    say("#share-status", () => t().imageFailed);
  }
});

// ── 語言 ────────────────────────────────────────

const langButton = find<HTMLButtonElement>("#lang")!;

/** index.html 裡固定的文字，和程式建立的情境按鈕 */
function applyStatic(): void {
  const messages = t();
  document.documentElement.lang = getLang();
  document.title = messages.title;
  find<HTMLMetaElement>('meta[name="description"]')!.content = messages.description;
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    element.textContent = messages[element.dataset["i18n"] as TextKey];
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n-label]")) {
    element.setAttribute("aria-label", messages[element.dataset["i18nLabel"] as TextKey]);
  }
  langButton.textContent = messages.langSwitch;
  langButton.lang = getLang() === "en" ? "zh-TW" : "en";
  for (const button of document.querySelectorAll<HTMLButtonElement>("#scenarios button")) {
    const scenario = SCENARIOS.find((s) => s.id === button.value)!;
    button.textContent = getLang() === "en" ? scenario.en : scenario.zh;
  }
}

/** 原地換語言：情境、復原紀錄、試聽都不動，網址只改 lang */
langButton.addEventListener("click", () => {
  setLang(getLang() === "en" ? "zh-TW" : "en");
  history.replaceState(null, "", pageFor(location.search, getLang()));
  applyStatic();
  for (const [selector, text] of live) setText(selector, text());
  editor.relabel();
  render();
});

// ── 波形配色與減少動態 ──────────────────────────

const palettePicker = find<HTMLSelectElement>("#palette")!;
const palette = (): Palette => (isPalette(palettePicker.value) ? palettePicker.value : "default");
// 系統要求高對比時，預設就用黑底那一組
if (matchMedia("(forced-colors: active), (prefers-contrast: more)").matches) palettePicker.value = "contrast";

function applyPalette(): void {
  say("#palette-legend", () => t().paletteLegend[palette()]);
  if (!solver) return;
  find("#section")!.setAttribute("data-palette", palette());
  solver.setColors(PALETTES[palette()]);
}

/** 停著的圖重畫一次；還在算的話下一個畫面就會用新設定 */
function repaint(): void {
  if (!results) return;
  pictured = "";
  updateStreet();
}

palettePicker.addEventListener("change", () => {
  applyPalette();
  repaint();
});
calm.addEventListener("change", () => {
  find<HTMLElement>("#calm-note")!.hidden = !calm.matches;
  repaint();
});

const canvas = find<HTMLCanvasElement>("#wave");
void solverReady.then(() => {
  if (canvas) canvas.hidden = solver === null;
  find<HTMLElement>("#wave-options")!.hidden = solver === null;
  applyPalette();
});

screenForm?.addEventListener("change", updateScreen);
applyStatic();
langButton.hidden = false;
find<HTMLElement>("#calm-note")!.hidden = !calm.matches;
say("#street-status", () => t().loading);
const given = new URLSearchParams(location.search);
if (!shared && ["site", "a", "b", "floor", "side"].some((key) => given.has(key))) {
  say("#share-status", () => t().invalidLink);
}
writeForm();
updateStreet();
updateScreen();
registerWebMcp();
