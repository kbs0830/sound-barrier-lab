// TypeScript 的 DOM 型別沒有 AudioWorkletGlobalScope，這裡只補用到的部分。
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
