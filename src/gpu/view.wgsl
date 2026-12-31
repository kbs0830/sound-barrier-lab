// 把聲壓畫到畫布：正壓暖色、負壓冷色，實心格灰色，可穿透的介質帶一點綠。

struct Params {
  nx: u32,
  ny: u32,
  receivers: u32,
  steps: u32,
  cv: f32,
  cp: f32,
  gain: f32,
  pad: f32,
  // 配色，值在 src/palette.ts
  zero: vec4f,
  positive: vec4f,
  negative: vec4f,
  solid: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> p: array<f32>;
@group(0) @binding(2) var<storage, read> cells: array<u32>;

struct Out {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn corner(@builtin(vertex_index) i: u32) -> Out {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(uv * 2.0 - 1.0, 0.0, 1.0), uv);
}

@fragment
fn shade(in: Out) -> @location(0) vec4f {
  let x = min(u32(in.uv.x * f32(params.nx)), params.nx - 1u);
  let y = min(u32(in.uv.y * f32(params.ny)), params.ny - 1u);
  let k = y * params.nx + x;
  if ((cells[k] & (1u << 16u)) != 0u) {
    return vec4f(params.solid.rgb, 1.0);
  }
  let s = clamp(p[k] * params.gain, -1.0, 1.0);
  // 開根號讓弱的波也看得到；顏色只表示正負與強弱，不是分貝
  let m = sqrt(abs(s));
  let hue = select(params.negative.rgb, params.positive.rgb, s > 0.0);
  return vec4f(mix(params.zero.rgb, hue, m), 1.0);
}
