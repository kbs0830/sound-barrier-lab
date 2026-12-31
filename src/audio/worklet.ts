// 音訊執行緒的外殼：收設定、呼叫 TrafficSynth、靜音後結束。
import { FADE_IN, PROCESSOR, TrafficSynth, type Voice } from "./synth.ts";

/** voice 是 null：靜音但不結束；stop：漸變到靜音之後結束，並回報 "ended" */
export type ToWorklet = { voice: Voice | null; first?: boolean } | { stop: true };
export type FromWorklet = "ended" | "limited";

class Traffic extends AudioWorkletProcessor {
  private readonly synth = new TrafficSynth(sampleRate);
  private stopping = false;

  constructor() {
    super();
    this.port.addEventListener("message", ({ data }: MessageEvent<ToWorklet>) => {
      if (this.stopping) return;
      if ("stop" in data) {
        this.stopping = true;
        this.synth.set(null);
      } else {
        this.synth.set(data.voice, data.first ? FADE_IN : undefined);
      }
    });
    this.port.start();
  }

  private send(message: FromWorklet): void {
    this.port.postMessage(message, []);
  }

  process(_: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, ...others] = outputs[0]!;
    if (!left) return true;
    this.synth.render(left);
    for (const channel of others) channel.set(left);
    if (this.synth.limited) {
      this.synth.limited = false;
      this.send("limited");
    }
    if (!this.stopping || !this.synth.silent) return true;
    this.send("ended");
    return false;
  }
}

registerProcessor(PROCESSOR, Traffic);
