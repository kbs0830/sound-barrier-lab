import { describe, expect, it } from "vitest";
import { decodeSetup, encodeSetup, scenarioOf, SCENARIOS, type Setup } from "../src/scenarios.ts";
import { fits, FLOOR_HEIGHTS, HEIGHT_RANGE } from "../src/street.ts";

describe("情境", () => {
  it("設施與高度都在模型能算的範圍", () => {
    for (const { setup } of SCENARIOS) {
      for (const { shape, height } of [setup.a, setup.b]) {
        const [low, high] = HEIGHT_RANGE[shape];
        expect(height).toBeGreaterThanOrEqual(low);
        expect(height).toBeLessThanOrEqual(high);
        expect(fits(shape, setup.site)).toBe(true);
      }
      expect(setup.floor).toBeLessThan(FLOOR_HEIGHTS[setup.site].length);
    }
  });

  it("換樓層或切 A/B 還是同一個情境，改車速就不是", () => {
    const { setup } = SCENARIOS[1]!;
    expect(scenarioOf({ ...setup, floor: 0, side: "b" })?.id).toBe("viaduct");
    expect(scenarioOf({ ...setup, a: { ...setup.a, kmh: 50 } })).toBeUndefined();
  });
});

describe("分享網址", () => {
  const custom: Setup = {
    site: "ground",
    source: "road",
    a: { shape: "arc", height: 2.5, absorptive: true, road: "porous", kmh: 90, heavy: 0.35 },
    b: { shape: "berm-arc", height: 6, absorptive: false, road: "dense", kmh: 30, heavy: 0 },
    floor: 2,
    side: "b",
  };

  it.each([...SCENARIOS.map((s) => s.setup), custom])("完整還原 %#", (setup) => {
    expect(decodeSetup(`?${encodeSetup(setup)}`)).toEqual(setup);
  });

  it.each([
    ["沒有參數", ""],
    ["不認得的設施", encodeSetup(custom).replace("berm-arc", "dome")],
    ["高度超出範圍", encodeSetup(custom).replace("berm-arc_6", "berm-arc_9")],
    ["高度是空的", encodeSetup(custom).replace("berm-arc_6", "berm-arc_")],
    ["滑桿沒有的刻度", encodeSetup(custom).replace("_35", "_33")],
    ["車速不在選單裡", encodeSetup(custom).replace("_90_", "_500_")],
    ["沒有這一層樓", encodeSetup(custom).replace("floor=3", "floor=4")],
    ["土堤放在高架上", encodeSetup(custom).replace("site=ground", "site=elevated")],
    ["多一個欄位", encodeSetup(custom).replace("_35", "_35_1")],
  ])("%s：整份不用", (_, query) => {
    expect(decodeSetup(query)).toBeNull();
  });
});
