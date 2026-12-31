// 剖面圖上的牆：外框、可以拖的圓點、數字欄位。拖的時候只改外框，放開才把新的方案交出去。

import type { Plan, Setup, Side } from "./scenarios.ts";
import { FACADE_X, FLOOR_HEIGHTS, RECEIVER_X, ROAD_Y, SECTION, SOURCE_X } from "./street.ts";
import {
  FIXED_AT,
  fixedHeight,
  isFixed,
  LIMITS,
  MAX_WALLS,
  outlines,
  placeWall,
  spareWall,
  wallsOf,
  WALL_THICKNESS,
  withWalls,
  type Limit,
  type Wall,
} from "./walls.ts";

const SVG = "http://www.w3.org/2000/svg";
/** 按鍵盤之後停多久才重算（毫秒） */
const KEY_PAUSE_MS = 600;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};
const metres = (value: number) => `${value.toFixed(1)} m`;

function make(tag: string, name: string, attributes: Record<string, string | number>): Element {
  const element = document.createElementNS(SVG, tag);
  element.setAttribute("class", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

interface Parts {
  /** 畫布與外框的容器 */
  section: HTMLElement;
  svg: SVGSVGElement;
  /** 說明目前在改什麼、為什麼被擋下 */
  readout: HTMLElement;
  add: HTMLButtonElement;
  rows: HTMLElement;
}

/** 還沒交出去的改動。walls 不排序，拖過另一段牆時手上的那一段才不會換掉。 */
interface Draft {
  plan: Plan;
  index: number;
}

export class SectionEditor {
  private readonly parts: Parts;
  private readonly commit: (plan: Plan) => void;
  private plan: Plan | null = null;
  private site: Setup["site"] = "ground";
  private side: Side = "a";
  private floor = 0;
  private draft: Draft | null = null;
  private dragging = false;
  private timer = 0;
  private handles: HTMLButtonElement[] = [];

  constructor(parts: Parts, commit: (plan: Plan) => void) {
    this.parts = parts;
    this.commit = commit;
    parts.add.addEventListener("click", () => this.add());
    parts.section.addEventListener("click", (event) => this.tap(event));
    parts.rows.addEventListener("change", (event) => this.type(event.target as HTMLInputElement));
    parts.rows.addEventListener("click", (event) => {
      const index = (event.target as HTMLElement).closest("button")?.value;
      if (index !== undefined) this.remove(Number(index));
    });
  }

  /** 換成目前的設定。同一個方案重複呼叫時，不會打斷正在拖的牆。 */
  show(setup: Setup): void {
    const plan = setup[setup.side];
    if (plan !== this.plan || setup.site !== this.site || setup.side !== this.side) {
      clearTimeout(this.timer);
      this.draft = null;
      this.dragging = false;
      if (setup.side !== this.side || setup.site !== this.site) this.say("");
    }
    [this.plan, this.site, this.side, this.floor] = [plan, setup.site, setup.side, setup.floor];
    this.draw();
  }

  /** 可以拖的東西：每段牆一個；其他設施只有一個，只能改高度 */
  private items(plan: Plan): readonly Wall[] {
    return isFixed(plan.shape) ? [{ at: FIXED_AT, height: plan.height }] : wallsOf(plan);
  }

  // ── 畫 ──

  private draw(): void {
    if (!this.plan) return;
    const plan = this.draft?.plan ?? this.plan;
    const items = this.items(plan);
    this.drawSvg(plan);
    if (this.handles.length !== items.length) {
      for (const handle of this.handles) handle.remove();
      this.handles = items.map((_, i) => this.makeHandle(i));
      this.parts.section.append(...this.handles);
    }
    const height = SECTION.height[this.site];
    items.forEach(({ at, height: top }, i) => {
      const handle = this.handles[i]!;
      const x = SOURCE_X + at - (isFixed(plan.shape) ? 0 : WALL_THICKNESS / 2);
      handle.style.left = `${((x - SECTION.left) / SECTION.width) * 100}%`;
      handle.style.top = `${(1 - (ROAD_Y[this.site] + top - SECTION.bottom) / height) * 100}%`;
      handle.classList.toggle("active", this.draft?.index === i);
      const where = isFixed(plan.shape) ? "" : `離聲源 ${metres(at)}、`;
      handle.setAttribute(
        "aria-label",
        `${isFixed(plan.shape) ? "設施頂端" : `牆 ${i + 1} 頂端`}，${where}高 ${metres(top)}。方向鍵調整 / Wall top, use arrow keys`,
      );
    });
    this.drawRows(plan);
    const { add } = this.parts;
    add.textContent = isFixed(plan.shape) ? "改用直立牆來畫 Use a plain wall" : "新增一段牆 Add wall";
    add.setAttribute("aria-disabled", String(items.length >= MAX_WALLS));
  }

  private drawSvg(plan: Plan): void {
    const { svg } = this.parts;
    const [road, height] = [ROAD_Y[this.site], SECTION.height[this.site]];
    const top = SECTION.bottom + height;
    svg.setAttribute("viewBox", `${SECTION.left} ${-top} ${SECTION.width} ${height}`);
    const right = SECTION.left + SECTION.width;
    const solid = [`M${SECTION.left} ${SECTION.bottom}H${right}V${top}H${FACADE_X}V0H${SECTION.left}Z`];
    if (this.site === "elevated") solid.push(`M${SECTION.left} ${road - 1}H0V${road}H${SECTION.left}Z`);
    const group = make("g", "", { transform: "scale(1 -1)" });
    group.append(
      make("path", "solid", { d: solid.join("") }),
      ...outlines(plan).map((d, i) =>
        make("path", this.draft && (isFixed(plan.shape) || this.draft.index === i) ? "wall moving" : "wall", {
          d,
          transform: `translate(0 ${road})`,
        }),
      ),
      make("circle", "source", { cx: SOURCE_X, cy: road + 0.2, r: 0.2 }),
      ...FLOOR_HEIGHTS[this.site].map((y, floor) =>
        make("circle", floor === this.floor ? "ear chosen" : "ear", { cx: RECEIVER_X, cy: y, r: 0.18 }),
      ),
    );
    svg.replaceChildren(group);
  }

  private drawRows(plan: Plan): void {
    const { rows } = this.parts;
    const walls = wallsOf(plan);
    if (walls.length === 0) {
      const text = isFixed(plan.shape)
        ? "這種設施的位置固定，高度請拖圓點或用「自己改方案」的滑桿。要左右移動，請改用直立牆。 / Fixed position; only the height can change."
        : "目前沒有牆。 / No walls yet.";
      if (rows.textContent !== text) rows.textContent = text;
      return;
    }
    if (rows.childElementCount !== walls.length) {
      rows.replaceChildren(...walls.map((_, i) => this.makeRow(i)));
    }
    walls.forEach((wall, i) => {
      for (const input of rows.children[i]!.querySelectorAll("input")) {
        const value = wall[input.name as keyof Wall].toFixed(1);
        if (input.value !== value) input.value = value;
      }
    });
  }

  private makeRow(index: number): HTMLElement {
    const row = document.createElement("fieldset");
    const field = (name: keyof Wall, text: string, english: string) => {
      const label = document.createElement("label");
      const input = Object.assign(document.createElement("input"), { type: "number", name, step: "0.1" });
      input.inputMode = "decimal";
      input.dataset["index"] = String(index);
      label.append(text, Object.assign(document.createElement("span"), { lang: "en", textContent: english }), input);
      return label;
    };
    row.append(
      Object.assign(document.createElement("legend"), { textContent: `牆 ${index + 1} Wall ${index + 1}` }),
      field("at", "離聲源 m ", "Distance"),
      field("height", "高度 m ", "Height"),
      Object.assign(document.createElement("button"), {
        type: "button",
        value: String(index),
        textContent: "刪除 Delete",
        ariaLabel: `刪除牆 ${index + 1} Delete wall ${index + 1}`,
      }),
    );
    return row;
  }

  // ── 改 ──

  /** 試著把第 index 段放到這裡，只改外框。放不下回 false。 */
  private move(index: number, wanted: Wall): boolean {
    if (!this.plan) return false;
    const plan = this.draft?.plan ?? this.plan;
    if (isFixed(plan.shape)) {
      const { height, reason } = fixedHeight(plan.shape, wanted.height);
      this.draft = { plan: { ...plan, height }, index: 0 };
      this.report(`設施高 ${metres(height)}`, reason);
    } else {
      const walls = wallsOf(plan);
      const placed = placeWall(wanted, walls.toSpliced(index, 1), this.site);
      if (!placed) return false;
      const { wall, reason } = placed;
      this.draft = { plan: { ...plan, shape: "walls", walls: walls.with(index, wall) }, index };
      this.report(`牆離聲源 ${metres(wall.at)}、高 ${metres(wall.height)}`, reason);
    }
    this.draw();
    return true;
  }

  /** 放開：把草稿交出去。回傳這段牆排好之後是第幾段。 */
  private release(): number {
    clearTimeout(this.timer);
    this.dragging = false;
    const { draft, plan: old } = this;
    if (!draft || !old) return 0;
    this.draft = null;
    const moved = this.items(draft.plan)[draft.index]!;
    const next = isFixed(draft.plan.shape) ? draft.plan : withWalls(draft.plan, wallsOf(draft.plan));
    const index = this.items(next).findIndex(({ at }) => at === moved.at);
    const same = JSON.stringify(this.items(next)) === JSON.stringify(this.items(old));
    const focused = this.handles.includes(document.activeElement as HTMLButtonElement);
    if (same) this.draw();
    else this.commit(next);
    if (focused) this.handles[index]?.focus();
    return index;
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.dragging = false;
    this.draft = null;
    this.draw();
    this.say("已取消，牆沒有動。 / Cancelled.");
  }

  private replace(walls: readonly Wall[], message: string): void {
    clearTimeout(this.timer);
    this.draft = null;
    this.say(message);
    this.commit(withWalls(this.plan!, walls));
  }

  private add(): void {
    if (!this.plan) return;
    if (isFixed(this.plan.shape)) {
      this.replace([{ at: FIXED_AT, height: this.plan.height }], "已改成直立牆，可以左右移動。 / Replaced with a plain wall.");
      return;
    }
    const walls = wallsOf(this.plan);
    const wall = spareWall(walls, this.site);
    if (!wall) this.say(walls.length >= MAX_WALLS ? "最多 3 段牆。 / Three walls at most." : "沒有空位了。 / No room left.");
    else this.insert(walls, wall);
  }

  private insert(walls: readonly Wall[], wall: Wall): void {
    this.replace(
      [...walls, wall],
      `加了一段牆：離聲源 ${metres(wall.at)}、高 ${metres(wall.height)}。 / Wall added.`,
    );
  }

  private remove(index: number): void {
    if (!this.plan) return;
    this.replace(wallsOf(this.plan).toSpliced(index, 1), `刪掉牆 ${index + 1}，按復原可以救回來。 / Wall deleted.`);
    // 按下的按鈕已經不在了，焦點移到還在的地方
    this.parts.add.focus();
  }

  /** 點空白處加一段牆，牆頂就在點的地方。放不下就只說明，不猜別的位置。 */
  private tap(event: MouseEvent): void {
    if (!this.plan || isFixed(this.plan.shape) || this.handles.includes(event.target as HTMLButtonElement)) return;
    const walls = wallsOf(this.plan);
    if (walls.length >= MAX_WALLS) {
      this.say("最多 3 段牆，先刪掉一段再加。 / Three walls at most.");
      return;
    }
    const box = this.parts.section.getBoundingClientRect();
    const scale = SECTION.width / box.width;
    const x = SECTION.left + (event.clientX - box.left) * scale;
    const y = SECTION.bottom + (box.bottom - event.clientY) * scale - ROAD_Y[this.site];
    const placed = placeWall({ at: x - SOURCE_X + WALL_THICKNESS / 2, height: y }, walls, this.site);
    if (placed && !placed.reason) this.insert(walls, placed.wall);
    else this.report("這裡不能放牆", placed?.reason ?? "spacing");
  }

  private type(input: HTMLInputElement): void {
    const index = Number(input.dataset["index"]);
    const wall = this.plan && wallsOf(this.plan)[index];
    if (!wall) return;
    const value = input.valueAsNumber;
    if (Number.isNaN(value) || !this.move(index, { ...wall, [input.name]: value })) {
      this.draw();
      return;
    }
    const moved = this.release();
    // 移過另一段牆之後編號會變，焦點跟著同一段牆走
    this.parts.rows.children[moved]?.querySelector<HTMLInputElement>(`input[name="${input.name}"]`)?.focus();
  }

  private makeHandle(index: number): HTMLButtonElement {
    const handle = Object.assign(document.createElement("button"), { type: "button", className: "handle" });
    let from = { x: 0, y: 0, at: 0, height: 0 };
    let pointer = -1;
    const current = () => this.items(this.draft?.plan ?? this.plan!)[index]!;
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || this.dragging) return;
      // 剛按過方向鍵、還沒交出去的改動，接著拖
      clearTimeout(this.timer);
      from = { x: event.clientX, y: event.clientY, ...current() };
      pointer = event.pointerId;
      this.dragging = true;
      handle.setPointerCapture(pointer);
    });
    handle.addEventListener("pointermove", (event) => {
      if (!this.dragging || event.pointerId !== pointer) return;
      const scale = SECTION.width / this.parts.section.getBoundingClientRect().width;
      const [dx, dy] = [event.clientX - from.x, from.y - event.clientY];
      if (!this.draft && Math.hypot(dx, dy) < 3) return;
      this.move(index, { at: from.at + dx * scale, height: from.height + dy * scale });
    });
    handle.addEventListener("pointerup", (event) => {
      if (this.dragging && event.pointerId === pointer) this.release();
    });
    handle.addEventListener("pointercancel", (event) => {
      if (this.dragging && event.pointerId === pointer) this.cancel();
    });
    handle.addEventListener("keydown", (event) => {
      const arrow = ARROWS[event.key];
      if (event.key === "Escape" && this.draft) this.cancel();
      if (event.key === "Enter" && this.draft) {
        event.preventDefault();
        this.release();
      }
      if (!arrow || this.dragging || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const step = isFixed(this.plan!.shape) ? 0.5 : event.shiftKey ? 1 : 0.1;
      const { at, height } = current();
      this.move(index, { at: at + arrow[0] * step, height: height + arrow[1] * step });
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.release(), KEY_PAUSE_MS);
    });
    handle.addEventListener("blur", () => {
      if (this.draft && !this.dragging) this.release();
    });
    return handle;
  }

  // ── 說明 ──

  private report(text: string, reason: Limit | null): void {
    this.say(reason ? `${text}。${LIMITS[reason][0]}。 / ${LIMITS[reason][1]}.` : `${text}。`);
    this.parts.readout.classList.toggle("blocked", reason !== null);
  }

  private say(text: string): void {
    this.parts.readout.classList.remove("blocked");
    this.parts.readout.textContent = text;
  }
}
