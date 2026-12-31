import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeSetup, encodeSetup, scenarioOf, SCENARIOS, type Plan, type Setup } from "../src/scenarios.ts";
import { Engine, SHAPES, type Street } from "../src/shot.ts";
import { BASELINE, DX_GPU, HEIGHT_RANGE, SECTION } from "../src/street.ts";
import {
  fixedHeight,
  MAX_WALLS,
  outlines,
  placeWall,
  spareWall,
  WALL_AT,
  wallsFit,
  wallsOf,
  withWalls,
  type Wall,
} from "../src/walls.ts";

const bytes = readFileSync(new URL("../public/sbl.wasm", import.meta.url));
let engine: Engine;
beforeAll(async () => {
  engine = (await Engine.load(async () => bytes))!;
});

const street = (walls: readonly Wall[], site: Street["site"] = "ground"): Street => ({
  ...BASELINE,
  shape: "walls",
  walls,
  site,
});
const plan: Plan = { shape: "none", height: 0, absorptive: false, road: "dense", kmh: 50, heavy: 0.1 };

describe("牆放哪裡", () => {
  it("對齊 0.1 m，回傳實際採用的值", () => {
    expect(placeWall({ at: 6.234, height: 2.96 }, [], "ground")).toEqual({
      wall: { at: 6.2, height: 3 },
      reason: null,
    });
  });

  it.each([
    ["聲源", { at: -3, height: 3 }, "ground", { at: 1.2, height: 3 }, "source"],
    ["接收點與建築", { at: 14.6, height: 3 }, "ground", { at: 12, height: 3 }, "receiver"],
    ["橋面外", { at: 8, height: 3 }, "elevated", { at: 5, height: 3 }, "deck"],
    ["太矮", { at: 6, height: 0.1 }, "ground", { at: 6, height: 0.5 }, "low"],
    ["太高", { at: 6, height: 9 }, "ground", { at: 6, height: 6 }, "high"],
  ] as const)("%s：停在最近的可用值並說明原因", (_, wanted, site, wall, reason) => {
    expect(placeWall(wanted, [], site)).toEqual({ wall, reason });
  });

  it("太靠近另一段牆就停在旁邊，拖過去之後換到另一側", () => {
    const others = [{ at: 5, height: 3 }];
    expect(placeWall({ at: 4.8, height: 3 }, others, "ground")).toEqual({
      wall: { at: 4.3, height: 3 },
      reason: "spacing",
    });
    expect(placeWall({ at: 5.2, height: 3 }, others, "ground")?.wall.at).toBe(5.7);
  });

  it("兩種道路都能連續新增到上限，每一步都放得下", () => {
    for (const site of ["ground", "elevated"] as const) {
      const walls: Wall[] = [];
      for (let wall = spareWall(walls, site); wall; wall = spareWall(walls, site)) walls.push(wall);
      expect(walls).toHaveLength(MAX_WALLS);
      expect(wallsFit(walls, site)).toBe(true);
    }
  });

  it("固定設施只改高度，留在原本的刻度與範圍", () => {
    expect(fixedHeight("t-top", 3.3)).toEqual({ height: 3.5, reason: null });
    expect(fixedHeight("arc", 9)).toEqual({ height: 6, reason: "fixed" });
  });
});

describe("和模擬核心一致", () => {
  it("兩邊接受與拒絕的組合相同", () => {
    const near = [1.1, 1.2, 4.9, 5, 5.1, 11.9, 12, 12.1];
    const lists: Wall[][] = [
      ...near.map((at) => [{ at, height: 3 }]),
      ...[0.4, 0.5, 6, 6.1].map((height) => [{ at: 4, height }]),
      ...[3.3, 3.4, 4.6, 4.7].map((at) => [{ at: 4, height: 3 }, { at, height: 2 }]),
      [],
    ];
    for (const site of ["ground", "elevated"] as const) {
      for (const walls of lists) {
        let accepted = true;
        try {
          engine.loadStreet(street(walls, site), 0.1);
        } catch {
          accepted = false;
        }
        expect(wallsFit(walls, site), JSON.stringify({ site, walls })).toBe(accepted);
      }
    }
  });

  it("同位置、同高度的牆和固定的直立牆是同一張網格", () => {
    for (const site of ["ground", "elevated"] as const) {
      engine.loadStreet({ ...BASELINE, shape: "vertical", height: 3.5, site }, 1 / 40);
      const fixed = engine.view("cells").slice();
      engine.loadStreet(street([{ at: 5, height: 3.5 }], site), 1 / 40);
      expect(engine.view("cells")).toEqual(fixed);
      engine.loadStreet(street([{ at: 4.9, height: 3.5 }], site), 1 / 40);
      expect(engine.view("cells")).not.toEqual(fixed);
    }
  });

  it("外框圖的範圍就是整個網格", () => {
    for (const site of ["ground", "elevated"] as const) {
      const { nx, ny } = engine.loadStreet({ ...BASELINE, site }, DX_GPU);
      expect(SECTION.width).toBeCloseTo(nx * DX_GPU, 9);
      expect(SECTION.height[site]).toBeCloseTo(ny * DX_GPU, 9);
    }
  });

  it("每種設施都畫得出外框，沒有設施就沒有", () => {
    for (const shape of SHAPES) {
      const paths = outlines({ ...plan, shape, height: HEIGHT_RANGE[shape][1] });
      expect(paths.length > 0).toBe(shape !== "none");
      expect(paths.join()).not.toMatch(/NaN|undefined/);
    }
  });
});

describe("方案與網址", () => {
  const two = withWalls(plan, [{ at: 8.1, height: 4.5 }, { at: 1.2, height: 0.5 }]);
  const setup: Setup = { ...SCENARIOS[0]!.setup, b: two };

  it("由近到遠排好；同一組牆只有一種寫法", () => {
    expect(wallsOf(two).map((wall) => wall.at)).toEqual([1.2, 8.1]);
    expect(withWalls(two, [{ at: 5, height: 3 }])).toEqual({ ...plan, shape: "vertical", height: 3 });
    expect(withWalls(two, [])).toEqual(plan);
    expect(withWalls(plan, [{ at: 5, height: 3.1 }]).shape).toBe("walls");
  });

  it("把護欄拖走再拖回來，還是同一個情境", () => {
    const { setup: viaduct } = SCENARIOS[1]!;
    const away = withWalls(viaduct.a, [{ at: 3, height: 2.2 }]);
    expect(scenarioOf({ ...viaduct, a: away })).toBeUndefined();
    expect(scenarioOf({ ...viaduct, a: withWalls(away, [{ at: 5, height: 1 }]) })?.id).toBe("viaduct");
  });

  it("網址完整還原，每個位置與高度都沒有誤差", () => {
    expect(decodeSetup(encodeSetup(setup))).toEqual(setup);
    const [near, far] = WALL_AT.ground;
    for (let at = near * 10; at <= far * 10; at++) {
      const one = { ...setup, b: withWalls(plan, [{ at: at / 10, height: 5 + (at % 10) / 10 }]) };
      expect(decodeSetup(encodeSetup(one))).toEqual(one);
    }
  });

  it("舊的分享網址仍然打得開", () => {
    const old = "site=elevated&a=vertical_1_0_dense_70_10&b=t-top_3_0_dense_70_10&floor=5&side=a";
    expect(decodeSetup(old)).toEqual({ ...SCENARIOS[1]!.setup, side: "a" });
    expect(encodeSetup({ ...SCENARIOS[1]!.setup, side: "a" })).toBe(old);
  });

  it.each([
    ["沒有牆", "walls_"],
    ["四段", "walls_20.30*40.30*60.30*80.30"],
    ["太近", "walls_50.30*55.30"],
    ["壓到聲源", "walls_5.30"],
    ["多一位", "walls_50.30.1"],
    ["不是數字", "walls_x.30"],
  ])("%s：整份不用", (_, text) => {
    const good = encodeSetup(setup);
    expect(good).toContain("walls_12.5*81.45_");
    expect(decodeSetup(good.replace("walls_12.5*81.45", text))).toBeNull();
  });
});
