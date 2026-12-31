// 在 WebGPU 上跑 FDTD。場景、係數、結果計算都在 Rust（Engine）；這裡只管緩衝區、派工與畫面。

import { PALETTES, type Colors } from "../palette.ts";
import type { Engine, ShotInfo } from "../shot.ts";
import fdtdCode from "./fdtd.wgsl?raw";
import ioCode from "./io.wgsl?raw";
import viewCode from "./view.wgsl?raw";

const WORKGROUP = 16;
/** 一次送出的步數。太長會讓桌面畫面卡住，也可能被驅動程式當成當機。 */
const BATCH = 128;

/** 畫面的放大倍率：聲壓 × GAIN 等於 1 時顏色到頂。看截圖挑的，讓繞射波看得見，不影響計算。 */
const GAIN = 30;

const BYTES = 4;
const STATE = ["p", "v", "memory", "psiV", "psiP", "cells"] as const;
type BufferName = (typeof STATE)[number] | "table" | "wave" | "probes" | "traces" | "done" | "staging";

const layoutEntry = (type: "uniform" | "storage" | "read-only-storage", binding: number) => ({
  binding,
  visibility: GPUShaderStage.COMPUTE,
  buffer: { type },
});

/** 拿不到顯示卡、拿不到裝置或著色器編譯失敗時回 null，呼叫端退回 WASM。 */
export async function createSolver(): Promise<GpuSolver | null> {
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return null;
    return await GpuSolver.create(await adapter.requestDevice(), adapter.info);
  } catch {
    return null;
  }
}

export class GpuSolver {
  readonly device: GPUDevice;
  readonly adapterInfo: GPUAdapter["info"];
  /** 裝置失效後就不能再用，要換成 WASM。 */
  lost = false;
  info: ShotInfo | null = null;
  done = 0;

  private readonly velocity: GPUComputePipeline;
  private readonly pressure: GPUComputePipeline;
  private readonly io: GPUComputePipeline;
  private readonly fieldLayout: GPUBindGroupLayout;
  private readonly params: GPUBuffer;
  /** 前 32 位元組是計算用的參數，後面是四個配色（只有畫面著色器讀） */
  private readonly paramData = new ArrayBuffer(96);
  private colors: Colors = PALETTES.default;
  private readonly buffers = new Map<BufferName, GPUBuffer>();
  private fieldGroup: GPUBindGroup | null = null;
  private ioGroup: GPUBindGroup | null = null;
  private view: { context: GPUCanvasContext; pipeline: GPURenderPipeline; group: GPUBindGroup | null } | null = null;
  /** 新建緩衝區的累計次數；測試用它確認重跑同尺寸場景不會重新配置。 */
  allocations = 0;

  private constructor(
    device: GPUDevice,
    adapterInfo: GPUAdapter["info"],
    fieldLayout: GPUBindGroupLayout,
    [velocity, pressure, io]: [GPUComputePipeline, GPUComputePipeline, GPUComputePipeline],
  ) {
    this.device = device;
    this.adapterInfo = adapterInfo;
    this.fieldLayout = fieldLayout;
    this.velocity = velocity;
    this.pressure = pressure;
    this.io = io;
    this.params = device.createBuffer({ size: this.paramData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    void device.lost.then(() => {
      this.lost = true;
    });
  }

  static async create(device: GPUDevice, adapterInfo: GPUAdapter["info"]): Promise<GpuSolver> {
    // velocity 與 pressure 用到的緩衝區不同，明確寫出版面才能共用同一組綁定
    const fieldLayout = device.createBindGroupLayout({
      entries: [
        layoutEntry("uniform", 0),
        ...[1, 2, 3, 4, 5].map((i) => layoutEntry("storage", i)),
        ...[6, 7].map((i) => layoutEntry("read-only-storage", i)),
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [fieldLayout] });
    const module = device.createShaderModule({ code: fdtdCode });
    const pipelines = await Promise.all([
      device.createComputePipelineAsync({ layout, compute: { module, entryPoint: "velocity" } }),
      device.createComputePipelineAsync({ layout, compute: { module, entryPoint: "pressure" } }),
      device.createComputePipelineAsync({
        layout: "auto",
        compute: { module: device.createShaderModule({ code: ioCode }), entryPoint: "inject_and_record" },
      }),
    ]);
    return new GpuSolver(device, adapterInfo, fieldLayout, pipelines);
  }

  /** 夠大就沿用，不夠才重新配置。回傳有沒有換新。 */
  private reserve(name: BufferName, elements: number): boolean {
    const size = Math.max(elements * BYTES, 32);
    const old = this.buffers.get(name);
    if (old && old.size >= size) return false;
    old?.destroy();
    const usage =
      name === "staging"
        ? GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
        : GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.buffers.set(name, this.device.createBuffer({ size, usage }));
    this.allocations++;
    return true;
  }

  private buffer(name: BufferName): GPUBuffer {
    const found = this.buffers.get(name);
    if (!found) throw new Error(`緩衝區 ${name} 還沒建立`);
    return found;
  }

  /** 上傳 Engine 目前載入的場景，狀態歸零（聲壓用 Engine 裡的初始場）。 */
  load(engine: Engine, info: ShotInfo): void {
    const cells = info.nx * info.ny;
    if (cells * 2 * BYTES > this.device.limits.maxStorageBufferBindingSize) throw new RangeError("網格太大");
    let changed = false;
    for (const name of STATE) {
      changed = this.reserve(name, name === "p" || name === "cells" ? cells : cells * 2) || changed;
    }
    const uploads = { table: engine.view("table"), probes: engine.view("probes"), wave: engine.view("wave") };
    for (const [name, data] of Object.entries(uploads)) {
      changed = this.reserve(name as BufferName, data.length) || changed;
      this.device.queue.writeBuffer(this.buffer(name as BufferName), 0, data);
    }
    changed = this.reserve("traces", info.steps * info.receivers) || changed;
    changed = this.reserve("done", 1) || changed;
    this.reserve("staging", info.steps * info.receivers);

    const encoder = this.device.createCommandEncoder();
    for (const name of ["v", "memory", "psiV", "psiP", "traces", "done"] as const) {
      encoder.clearBuffer(this.buffer(name));
    }
    this.device.queue.submit([encoder.finish()]);
    this.device.queue.writeBuffer(this.buffer("p"), 0, engine.view("p"));
    this.device.queue.writeBuffer(this.buffer("cells"), 0, engine.view("cells"));
    this.info = info;
    this.done = 0;
    this.writeParams();

    if (changed || !this.fieldGroup) {
      const group = (layout: GPUBindGroupLayout, list: GPUBuffer[]) =>
        this.device.createBindGroup({
          layout,
          entries: list.map((buffer, binding) => ({ binding, resource: { buffer } })),
        });
      const pick = (...names: BufferName[]) => [this.params, ...names.map((name) => this.buffer(name))];
      this.fieldGroup = group(this.fieldLayout, pick(...STATE, "table"));
      this.ioGroup = group(this.io.getBindGroupLayout(0), pick("p", "wave", "probes", "traces", "done"));
      if (this.view) this.view.group = group(this.view.pipeline.getBindGroupLayout(0), pick("p", "cells"));
    }
  }

  private writeParams(): void {
    const { info } = this;
    if (!info) return;
    new Uint32Array(this.paramData, 0, 4).set([info.nx, info.ny, info.receivers, info.steps]);
    new Float32Array(this.paramData, 16, 4).set([info.cv, info.cp, GAIN, 0]);
    const { zero, positive, negative, solid } = this.colors;
    new Float32Array(this.paramData, 32, 16).set([zero, positive, negative, solid].flatMap((c) => [...c, 1]));
    this.device.queue.writeBuffer(this.params, 0, new Uint8Array(this.paramData));
  }

  /** 換配色；要看到結果再呼叫 submit(0, true) 重畫。 */
  setColors(colors: Colors): void {
    this.colors = colors;
    this.writeParams();
  }

  /** 送出 n 步，不等它跑完。draw：最後順便畫一次。 */
  submit(n: number, draw = false): void {
    const { info, fieldGroup, ioGroup } = this;
    if (!info || !fieldGroup || !ioGroup) throw new Error("還沒載入場景");
    const encoder = this.device.createCommandEncoder();
    const count = Math.min(n, info.steps - this.done);
    if (count > 0) {
      const pass = encoder.beginComputePass();
      const x = Math.ceil(info.nx / WORKGROUP);
      const y = Math.ceil(info.ny / WORKGROUP);
      for (let i = 0; i < count; i++) {
        pass.setBindGroup(0, fieldGroup);
        pass.setPipeline(this.velocity);
        pass.dispatchWorkgroups(x, y);
        pass.setPipeline(this.pressure);
        pass.dispatchWorkgroups(x, y);
        pass.setBindGroup(0, ioGroup);
        pass.setPipeline(this.io);
        pass.dispatchWorkgroups(1);
      }
      pass.end();
      this.done += count;
    }
    if (draw && this.view?.group) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: this.view.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" },
        ],
      });
      pass.setPipeline(this.view.pipeline);
      pass.setBindGroup(0, this.view.group);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }

  /** 跑 n 步並等 GPU 做完。 */
  async run(n: number): Promise<void> {
    for (let left = Math.min(n, (this.info?.steps ?? 0) - this.done); left > 0; left -= BATCH) {
      this.submit(Math.min(left, BATCH));
      // 每一批等一次，指令佇列才不會無限變長
      await this.device.queue.onSubmittedWorkDone();
    }
  }

  /** 讀回一個緩衝區，寫進 into。 */
  async read(name: "p" | "v" | "traces", into: Float32Array): Promise<void> {
    this.reserve("staging", into.length);
    const staging = this.buffer("staging");
    const bytes = into.length * BYTES;
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.buffer(name), 0, staging, 0, bytes);
    this.device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ, 0, bytes);
    into.set(new Float32Array(staging.getMappedRange(0, bytes)));
    staging.unmap();
  }

  /** 接收紀錄寫回 Engine，之後就能用 engine.level 等函式算結果。 */
  async finish(engine: Engine): Promise<void> {
    const { info } = this;
    if (!info) return;
    const data = new Float32Array(info.steps * info.receivers);
    await this.read("traces", data);
    engine.view("traces").set(data);
  }

  async attach(canvas: HTMLCanvasElement): Promise<boolean> {
    const context = canvas.getContext("webgpu");
    if (!context || !navigator.gpu) return false;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = this.device.createShaderModule({ code: viewCode });
    const pipeline = await this.device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "corner" },
      fragment: { module, entryPoint: "shade", targets: [{ format }] },
    });
    context.configure({ device: this.device, format });
    this.view = { context, pipeline, group: null };
    this.fieldGroup = null; // 下次 load 重建綁定
    return true;
  }

  /** 歸還所有顯示卡記憶體。 */
  destroy(): void {
    this.view?.context.unconfigure();
    for (const buffer of this.buffers.values()) buffer.destroy();
    this.buffers.clear();
    this.params.destroy();
    this.device.destroy();
    this.lost = true;
  }
}
