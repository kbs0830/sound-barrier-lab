// 給瀏覽器代理用的唯讀工具（WebMCP）：牆高與距離 → Maekawa 公式的衰減估算。瀏覽器沒有這個 API 就什麼都不做。
//
// 規格還在變（2027-01-01 查的狀況），兩種寫法都認：
//   規格草案（2026-12-29）  window.toolManager.registerTool，說明與結構放在 naturalLanguageProperties
//   Chrome origin trial     document.modelContext.registerTool，annotations.readOnlyHint

import { FREQS, maekawa, SPEED_OF_SOUND } from "./analytic.ts";
import { WALL_HEIGHT } from "./walls.ts";

export const TOOL_NAME = "estimate_barrier_attenuation";

/** 輸入的範圍（m）；後兩項可以不給 */
const INPUTS = {
  wallHeight: { min: WALL_HEIGHT[0], max: WALL_HEIGHT[1], about: "Wall height above the ground" },
  sourceDistance: { min: 1, max: 100, about: "Horizontal distance from the noise source to the wall" },
  receiverDistance: { min: 1, max: 100, about: "Horizontal distance from the wall to the listener" },
  sourceHeight: { min: 0, max: 5, about: "Source height above the ground", fallback: 0.5 },
  receiverHeight: { min: 0, max: 20, about: "Listener height above the ground", fallback: 1.5 },
} as const;
type Name = keyof typeof INPUTS;

const DESCRIPTION =
  "Read-only estimate of how much a thin noise barrier attenuates a line source, using Maekawa's formula " +
  "10·log10(3 + 20N) at 250, 500, 1000 and 2000 Hz. No ground reflection, air absorption, wind or " +
  "transmission through the wall. A formula estimate, not a measurement and not the page's wave simulation.";

const inputSchema = {
  type: "object",
  properties: Object.fromEntries(
    Object.entries(INPUTS).map(([name, { min, max, about, ...rest }]) => [
      name,
      {
        type: "number",
        minimum: min,
        maximum: max,
        description: `${about}, metres`,
        ...("fallback" in rest && { default: rest.fallback }),
      },
    ]),
  ),
  required: ["wallHeight", "sourceDistance", "receiverDistance"],
  additionalProperties: false,
};

const outputSchema = {
  type: "object",
  properties: {
    model: { type: "string" },
    speedOfSound: { type: "number" },
    inputs: { type: "object" },
    attenuation: {
      type: "array",
      items: {
        type: "object",
        properties: { frequencyHz: { type: "number" }, decibels: { type: "number" } },
        required: ["frequencyHz", "decibels"],
      },
    },
    note: { type: "string" },
  },
  required: ["model", "attenuation", "note"],
};

/** 輸入超出範圍，或接收點看得到聲源（公式不適用）時丟 RangeError。 */
export function estimate(input: unknown) {
  const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const value = (name: Name): number => {
    const spec = INPUTS[name];
    const raw = given[name] ?? ("fallback" in spec ? spec.fallback : undefined);
    if (typeof raw !== "number" || !(raw >= spec.min && raw <= spec.max)) {
      throw new RangeError(`${name} must be a number from ${spec.min} to ${spec.max}`);
    }
    return raw;
  };
  const inputs = Object.fromEntries((Object.keys(INPUTS) as Name[]).map((name) => [name, value(name)])) as Record<
    Name,
    number
  >;
  const geometry = {
    height: inputs.wallHeight,
    source: [-inputs.sourceDistance, inputs.sourceHeight],
    receiver: [inputs.receiverDistance, inputs.receiverHeight],
  } as const;
  let attenuation;
  try {
    attenuation = FREQS.map((frequencyHz) => ({
      frequencyHz,
      decibels: Math.round(maekawa(geometry, frequencyHz) * 10) / 10,
    }));
  } catch {
    throw new RangeError("The listener can see the source over this wall, so Maekawa's formula does not apply");
  }
  return {
    model: "Maekawa",
    speedOfSound: SPEED_OF_SOUND,
    inputs,
    attenuation,
    note: "Empirical formula estimate of relative attenuation. Not a measurement.",
  };
}

interface Registry {
  registerTool(tool: object): unknown;
}

const execute = async (input: unknown) => estimate(input);

/** 回傳有沒有找到可以登記的地方。任何失敗都不出聲：這是附加功能。 */
export function registerWebMcp(
  host: { toolManager?: Registry | undefined; modelContext?: Registry | undefined } = {
    toolManager: (window as { toolManager?: Registry }).toolManager,
    modelContext: (document as { modelContext?: Registry }).modelContext,
  },
): boolean {
  const title = "Estimate noise barrier attenuation";
  const [registry, tool] = host.toolManager
    ? [
        host.toolManager,
        {
          name: TOOL_NAME,
          execute,
          naturalLanguageProperties: {
            title,
            description: DESCRIPTION,
            inputSchema,
            outputSchema,
            annotations: { effectHint: "none", outputTrustHint: "trusted" },
          },
        },
      ]
    : [
        host.modelContext,
        { name: TOOL_NAME, title, description: DESCRIPTION, inputSchema, annotations: { readOnlyHint: true }, execute },
      ];
  if (!registry) return false;
  try {
    Promise.resolve(registry.registerTool(tool)).catch(() => {});
    return true;
  } catch {
    return false;
  }
}
