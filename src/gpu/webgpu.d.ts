// TypeScript 5.9 的 DOM 型別還沒有 WebGPU。這裡只宣告本專案用到的部分，不為此多加一個相依套件。

interface GPUBuffer {
  readonly size: number;
  mapAsync(mode: number, offset?: number, size?: number): Promise<undefined>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
interface GPUShaderModule {
  getCompilationInfo(): Promise<{ messages: readonly { type: string; message: string; lineNum: number }[] }>;
}
interface GPUBindGroupLayout {
  readonly label: string;
}
interface GPUBindGroup {
  readonly label: string;
}
interface GPUPipelineLayout {
  readonly label: string;
}
interface GPUComputePipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}
interface GPURenderPipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}
interface GPUComputePass {
  setPipeline(pipeline: GPUComputePipeline): void;
  setBindGroup(index: number, group: GPUBindGroup): void;
  dispatchWorkgroups(x: number, y?: number): void;
  end(): void;
}
interface GPURenderPass {
  setPipeline(pipeline: GPURenderPipeline): void;
  setBindGroup(index: number, group: GPUBindGroup): void;
  draw(vertices: number): void;
  end(): void;
}
interface GPUCommandBuffer {
  readonly label: string;
}
interface GPUTextureView {
  readonly label: string;
}
interface GPUCommandEncoder {
  beginComputePass(): GPUComputePass;
  beginRenderPass(descriptor: {
    colorAttachments: { view: GPUTextureView; loadOp: "clear"; storeOp: "store" }[];
  }): GPURenderPass;
  copyBufferToBuffer(from: GPUBuffer, fromOffset: number, to: GPUBuffer, toOffset: number, size: number): void;
  clearBuffer(buffer: GPUBuffer): void;
  finish(): GPUCommandBuffer;
}
interface GPUDevice {
  readonly limits: { readonly maxStorageBufferBindingSize: number };
  readonly lost: Promise<{ reason: string; message: string }>;
  readonly queue: {
    submit(buffers: GPUCommandBuffer[]): void;
    writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView): void;
    onSubmittedWorkDone(): Promise<undefined>;
  };
  createBuffer(descriptor: { size: number; usage: number }): GPUBuffer;
  createShaderModule(descriptor: { code: string }): GPUShaderModule;
  createBindGroupLayout(descriptor: {
    entries: { binding: number; visibility: number; buffer: { type: "uniform" | "storage" | "read-only-storage" } }[];
  }): GPUBindGroupLayout;
  createPipelineLayout(descriptor: { bindGroupLayouts: GPUBindGroupLayout[] }): GPUPipelineLayout;
  createBindGroup(descriptor: {
    layout: GPUBindGroupLayout;
    entries: { binding: number; resource: { buffer: GPUBuffer } }[];
  }): GPUBindGroup;
  createComputePipelineAsync(descriptor: {
    layout: GPUPipelineLayout | "auto";
    compute: { module: GPUShaderModule; entryPoint: string };
  }): Promise<GPUComputePipeline>;
  createRenderPipelineAsync(descriptor: {
    layout: "auto";
    vertex: { module: GPUShaderModule; entryPoint: string };
    fragment: { module: GPUShaderModule; entryPoint: string; targets: { format: string }[] };
  }): Promise<GPURenderPipeline>;
  createCommandEncoder(): GPUCommandEncoder;
  destroy(): void;
}
interface GPUAdapter {
  readonly info: { vendor: string; architecture: string; description: string };
  requestDevice(): Promise<GPUDevice>;
}
interface GPU {
  requestAdapter(options?: { powerPreference?: "high-performance" }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): string;
}
interface GPUCanvasContext {
  configure(configuration: { device: GPUDevice; format: string }): void;
  unconfigure(): void;
  getCurrentTexture(): { createView(): GPUTextureView };
}
interface Navigator {
  readonly gpu?: GPU;
}
interface HTMLCanvasElement {
  getContext(contextId: "webgpu"): GPUCanvasContext | null;
}
declare const GPUBufferUsage: Record<"MAP_READ" | "COPY_SRC" | "COPY_DST" | "UNIFORM" | "STORAGE", number>;
declare const GPUMapMode: { READ: number };
declare const GPUShaderStage: { COMPUTE: number };
