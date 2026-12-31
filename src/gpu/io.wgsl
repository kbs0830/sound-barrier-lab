// 一步的最後：加聲源、錄下各接收點。和 fdtd.wgsl 分開綁定，兩邊都不超過每階段 8 個 storage buffer 的保證下限。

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

struct Probe {
  cell: vec4u,
  weight: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> p: array<f32>;
@group(0) @binding(2) var<storage, read> wave: array<f32>;
@group(0) @binding(3) var<storage, read> probes: array<Probe>;
@group(0) @binding(4) var<storage, read_write> traces: array<f32>;
@group(0) @binding(5) var<storage, read_write> done: u32;

@compute @workgroup_size(1)
fn inject_and_record() {
  let step = done;
  if (step < params.steps) {
    let source = probes[0];
    for (var i = 0u; i < 4u; i++) {
      p[source.cell[i]] += wave[step] * source.weight[i];
    }
    for (var r = 0u; r < params.receivers; r++) {
      let probe = probes[r + 1u];
      var sum = 0.0;
      for (var i = 0u; i < 4u; i++) {
        sum += p[probe.cell[i]] * probe.weight[i];
      }
      traces[step * params.receivers + r] = sum;
    }
  }
  done = step + 1u;
}
