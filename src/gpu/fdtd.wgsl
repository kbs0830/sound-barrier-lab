// 2D 聲學 FDTD 的 GPU 版。算式、更新順序、係數都和 crates/core/src/fdtd.rs 相同；
// 係數與格子代碼由 Rust 端算好傳進來（Sim::packed_table、Sim::packed_cells），這裡不重算。
//
// 索引：第 k = j·nx + i 格存中心的 p、左邊格邊的 vx、下邊格邊的 vy。最外圈的格邊永遠是 0。

struct Params {
  nx: u32,
  ny: u32,
  receivers: u32,
  steps: u32,
  cv: f32,
  cp: f32,
  gain: f32,
  pad: f32,
}

struct Law {
  a: f32,
  b: f32,
  c: f32,
  d: f32,
  e: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}

struct Table {
  laws: array<Law, 16>,
  // vx、p 的 x 方向、vy、p 的 y 方向，依序接在一起，每個是 (b, a)
  cpml: array<vec2f>,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> p: array<f32>;
@group(0) @binding(2) var<storage, read_write> v: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> memory: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> psi_v: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> psi_p: array<vec2f>;
@group(0) @binding(6) var<storage, read> cells: array<u32>;
@group(0) @binding(7) var<storage, read> table: Table;

const SOLID = 1u << 16u;

@compute @workgroup_size(16, 16)
fn velocity(@builtin(global_invocation_id) id: vec3u) {
  let nx = params.nx;
  if (id.x >= nx || id.y >= params.ny) {
    return;
  }
  let k = id.y * nx + id.x;
  let here = p[k];
  let code = cells[k];
  var out = v[k];
  if (id.x > 0u) {
    let dp = here - p[k - 1u];
    let law = code & 255u;
    if (law == 0u) {
      out.x -= params.cv * dp;
      let k1 = table.cpml[id.x];
      if (k1.y != 0.0) {
        let psi = k1.x * psi_v[k].x + k1.y * dp;
        psi_v[k].x = psi;
        out.x -= params.cv * psi;
      }
    } else {
      let l = table.laws[law];
      let m = memory[k].x;
      out.x = l.a * out.x - l.b * dp - l.c * m;
      memory[k].x = l.d * m + l.e * out.x;
    }
  }
  if (id.y > 0u) {
    let dp = here - p[k - nx];
    let law = (code >> 8u) & 255u;
    if (law == 0u) {
      out.y -= params.cv * dp;
      let k1 = table.cpml[2u * nx + id.y];
      if (k1.y != 0.0) {
        let psi = k1.x * psi_v[k].y + k1.y * dp;
        psi_v[k].y = psi;
        out.y -= params.cv * psi;
      }
    } else {
      let l = table.laws[law];
      let m = memory[k].y;
      out.y = l.a * out.y - l.b * dp - l.c * m;
      memory[k].y = l.d * m + l.e * out.y;
    }
  }
  v[k] = out;
}

@compute @workgroup_size(16, 16)
fn pressure(@builtin(global_invocation_id) id: vec3u) {
  let nx = params.nx;
  if (id.x >= nx || id.y >= params.ny) {
    return;
  }
  let k = id.y * nx + id.x;
  if ((cells[k] & SOLID) != 0u) {
    p[k] = 0.0;
    return;
  }
  let here = v[k];
  var right = 0.0;
  var up = 0.0;
  if (id.x + 1u < nx) {
    right = v[k + 1u].x;
  }
  if (id.y + 1u < params.ny) {
    up = v[k + nx].y;
  }
  let dx = right - here.x;
  let dy = up - here.y;
  var out = p[k] - params.cp * (dx + dy);
  let kx = table.cpml[nx + id.x];
  if (kx.y != 0.0) {
    let psi = kx.x * psi_p[k].x + kx.y * dx;
    psi_p[k].x = psi;
    out -= params.cp * psi;
  }
  let ky = table.cpml[2u * nx + params.ny + id.y];
  if (ky.y != 0.0) {
    let psi = ky.x * psi_p[k].y + ky.y * dy;
    psi_p[k].y = psi;
    out -= params.cp * psi;
  }
  p[k] = out;
}
