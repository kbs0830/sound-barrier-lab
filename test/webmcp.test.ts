import { describe, expect, it } from "vitest";
import { defaultGeometry, maekawa } from "../src/analytic.ts";
import { estimate, registerWebMcp, TOOL_NAME } from "../src/webmcp.ts";

const input = { wallHeight: 3, sourceDistance: 5, receiverDistance: 5 };

const registry = () => {
  const tools: Record<string, unknown>[] = [];
  return { tools, registerTool: (tool: object) => void tools.push(tool as Record<string, unknown>) };
};

describe("WebMCP 工具", () => {
  it("回傳值就是 analytic.ts 的 Maekawa", () => {
    expect(estimate(input).attenuation).toEqual(
      [250, 500, 1000, 2000].map((frequencyHz) => ({
        frequencyHz,
        decibels: Number(maekawa(defaultGeometry(3), frequencyHz).toFixed(1)),
      })),
    );
  });

  it.each([
    ["沒有輸入", undefined],
    ["缺欄位", { wallHeight: 3 }],
    ["字串", { ...input, wallHeight: "3" }],
    ["NaN", { ...input, sourceDistance: Number.NaN }],
    ["超出範圍", { ...input, wallHeight: 50 }],
    ["看得到聲源", { ...input, wallHeight: 0.5, receiverHeight: 10 }],
  ])("%s 就丟錯", (_, bad) => {
    expect(() => estimate(bad)).toThrow(RangeError);
  });

  it("規格草案的寫法：toolManager，標成沒有副作用", () => {
    const toolManager = registry();
    expect(registerWebMcp({ toolManager })).toBe(true);
    expect(toolManager.tools[0]).toMatchObject({
      name: TOOL_NAME,
      naturalLanguageProperties: { annotations: { effectHint: "none" } },
    });
  });

  it("Chrome 的寫法：modelContext，readOnlyHint", async () => {
    const modelContext = registry();
    expect(registerWebMcp({ modelContext })).toBe(true);
    const tool = modelContext.tools[0]!;
    expect(tool).toMatchObject({ name: TOOL_NAME, annotations: { readOnlyHint: true } });
    const execute = tool["execute"] as (value: unknown) => Promise<unknown>;
    await expect(execute(input)).resolves.toMatchObject({ model: "Maekawa" });
  });

  it("沒有 API 或登記失敗都不出聲", () => {
    expect(registerWebMcp({})).toBe(false);
    const broken = {
      registerTool() {
        throw new Error("no");
      },
    };
    expect(registerWebMcp({ modelContext: broken })).toBe(false);
    expect(registerWebMcp({ toolManager: { registerTool: () => Promise.reject(new Error("no")) } })).toBe(true);
  });
});
