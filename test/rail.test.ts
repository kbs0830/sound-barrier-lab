// 鐵道聲源與十樓：聲源公式對手算值、視線高度對手算值、分享網址、聲音設定。
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  decodeSetup,
  encodeSetup,
  reduction,
  scenarioOf,
  SCENARIOS,
  streetOf,
  voiceOf,
  type Setup,
} from "../src/scenarios.ts";
import { Engine } from "../src/shot.ts";
import { attenuation, FLOOR_HEIGHTS, floorAt, HEIGHT_RANGE, heightOf, rowOf, TENTH } from "../src/street.ts";
import { tenthClearance, WALL_AT, WALL_HEIGHT } from "../src/walls.ts";

let engine: Engine;
beforeAll(async () => {
  engine = (await Engine.load(async () => readFileSync(new URL("../public/sbl.wasm", import.meta.url))))!;
});

describe("鐵道聲源", () => {
  // 手算：a + b·log10(70)，log10(70) = 1.845098；a、b 是公報表 3.1 第 7 類車
  it("70 km/h 的五個頻帶等於手算值", () => {
    const wanted = [74.9157, 86.2118, 90.2118, 94.198, 91.3529];
    wanted.forEach((value, band) => expect(engine.railEmission(70, band)).toBeCloseTo(value, 3));
  });

  it("車速加倍，每個頻帶多 b·log10(2)", () => {
    [7, 18, 18, 31, 30].forEach((b, band) => {
      expect(engine.railEmission(100, band) - engine.railEmission(50, band)).toBeCloseTo(b * Math.log10(2), 6);
    });
  });

  it("30 到 100 km/h 以外回 NaN", () => {
    for (const [kmh, band] of [[29, 0], [101, 0], [70, 5]] as const) expect(engine.railEmission(kmh, band)).toBeNaN();
  });

  it("大車比例對鐵道沒有作用，道路仍然有", () => {
    const flat = [[0, 0, 0, 0, 0]];
    const total = (rail: boolean) =>
      attenuation(engine, flat, flat, { kmh: 70, heavy: 0.5, rail }, { kmh: 70, heavy: 0, rail })[0]!.total;
    expect(total(true)).toBeCloseTo(0, 9);
    expect(total(false)).toBeLessThan(-1);
  });
});

describe("換聲源保留其他設定", () => {
  const freeway = SCENARIOS[2]!.setup;
  const rail: Setup = { ...freeway, source: "rail", floor: TENTH };

  it("網址可以還原，道路不寫 src，舊連結照舊", () => {
    expect(encodeSetup(freeway)).not.toContain("src=");
    expect(encodeSetup(rail)).toContain("src=rail");
    expect(encodeSetup(rail)).toContain("floor=10");
    expect(decodeSetup(`?${encodeSetup(rail)}`)).toEqual(rail);
    expect(decodeSetup(`?${encodeSetup(rail).replace("src=rail", "src=boat")}`)).toBeNull();
    expect(decodeSetup(`?${encodeSetup(rail).replace("floor=10", "floor=9")}`)).toBeNull();
  });

  it("還是同一個情境", () => {
    expect(scenarioOf(rail)?.id).toBe("freeway");
  });

  it("鐵道不用路面選項，但方案裡的值留著", () => {
    const porous: Setup = { ...rail, a: { ...rail.a, road: "porous" } };
    expect(streetOf(porous, "a")).toMatchObject({ road: "dense", rail: true });
    expect(streetOf({ ...porous, source: "road" }, "a")).toMatchObject({ road: "porous" });
    expect(streetOf({ ...porous, source: "road" }, "a")).not.toHaveProperty("rail");
    expect(porous.a.road).toBe("porous");
  });
});

describe("十樓", () => {
  it("樓層和傳遞量的列對得起來", () => {
    for (const site of ["ground", "elevated"] as const) {
      const low = FLOOR_HEIGHTS[site].length;
      expect(rowOf(site, TENTH)).toBe(low);
      expect(floorAt(site, low)).toBe(TENTH);
      expect(heightOf(site, TENTH)).toBe(28.5);
    }
  });

  it("場景只有一個接收點，網格比較高；鐵道換的是聲源位置", () => {
    const street = streetOf(SCENARIOS[1]!.setup, "b");
    const low = engine.loadStreet(street, 0.1);
    const road = [...engine.view("probes").subarray(0, 8)];
    const tall = engine.loadStreet({ ...street, tenth: true }, 0.1);
    expect(low.receivers).toBe(5);
    expect(tall.receivers).toBe(1);
    expect(tall.nx).toBe(low.nx);
    expect(tall.ny).toBeGreaterThan(low.ny + 100);
    engine.loadStreet({ ...street, rail: true }, 0.1);
    expect([...engine.view("probes").subarray(0, 8)]).not.toEqual(road);
  });

  // 手算：聲源 (−5, 0.05)、接收點 (9, 28.5)。直立牆靠車道那一面在 x = −0.2：
  // 視線高 0.05 + 28.45 × 4.8 / 14 = 9.8043，減牆高 6。高架鐵道：7.5 + 21 × 4.8 / 14 = 14.7，減橋面上的牆頂 13
  it("視線比牆頂高多少，等於手算值", () => {
    const plan = { shape: "vertical", height: 6, absorptive: false } as const;
    expect(tenthClearance(plan, "ground", false)).toBeCloseTo(3.8043, 4);
    const drawn = { shape: "walls", height: 0, absorptive: false, walls: [{ at: 5, height: 6 }] } as const;
    expect(tenthClearance(drawn, "elevated", true)).toBeCloseTo(1.7, 9);
    expect(tenthClearance({ shape: "none", height: 0, absorptive: false }, "ground", false)).toBeNull();
  });

  // 固定位置（離聲源 5 m）的設施大多擋不到十樓；例外是橋面上 6 m 的弧形牆，弧頂伸向車道 1.5 m
  it("固定設施只有高架上最高的弧形牆擋得住十樓的視線", () => {
    const blocked: string[] = [];
    for (const site of ["ground", "elevated"] as const) {
      for (const shape of ["vertical", "t-top", "y-top", "arc", "berm", "hedge", "berm-arc", "trees"] as const) {
        if (site === "elevated" && ["berm", "hedge", "berm-arc", "trees"].includes(shape)) continue;
        const clearance = tenthClearance({ shape, height: HEIGHT_RANGE[shape][1], absorptive: false }, site, false)!;
        if (clearance < 0) blocked.push(`${site} ${shape}`);
      }
    }
    expect(blocked).toEqual(["elevated arc"]);
    // 手算：7.05 + 21.45 × 3.5 / 14 = 12.4125，弧頂在 13
    expect(tenthClearance({ shape: "arc", height: 6, absorptive: false }, "elevated", false)).toBeCloseTo(-0.5875, 4);
  });

  it("貼著聲源的高牆擋得住十樓的視線", () => {
    // 手算：牆離聲源 1.2 m（靠車道那一面 x = −4），視線高 0.05 + 28.45 / 14 = 2.0821，牆高 6
    const near = { at: WALL_AT.ground[0], height: WALL_HEIGHT[1] };
    const walls = { shape: "walls", height: 0, absorptive: false, walls: [near] } as const;
    expect(tenthClearance(walls, "ground", false)).toBeCloseTo(-3.9179, 4);
  });
});

const flat = (value: number) => [0, 1, 2, 3].map(() => Array<number>(5).fill(value));

describe("鐵道的聲音設定", () => {
  const results = { a: flat(0), b: flat(-10) };
  const setup: Setup = { ...SCENARIOS[2]!.setup, source: "rail" };

  it("沒有引擎諧波；A、B 的音量差等於算出來的降幅", () => {
    const [a, b] = (["a", "b"] as const).map((side) => voiceOf(engine, { ...setup, side }, results, 0));
    expect(a!.rail).toBe(true);
    expect(a!.propulsion).toEqual([0, 0, 0, 0, 0]);
    a!.levels.forEach((level, band) => expect(level - b!.levels[band]!).toBeCloseTo(10, 9));
    expect(reduction(engine, setup, results)[0]!.total).toBeCloseTo(10, 9);
  });

  it("十樓用接在低樓層後面的那一列", () => {
    const uneven = { a: [...flat(0).slice(0, 3), Array<number>(5).fill(-6)], b: flat(-10) };
    const heard = (floor: number) => voiceOf(engine, { ...setup, side: "a", floor }, uneven, 0).levels[3]!;
    expect(heard(0) - heard(TENTH)).toBeCloseTo(6, 9);
  });
});
