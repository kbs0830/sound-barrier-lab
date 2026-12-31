// 試聽的開關。使用者按了才建立 AudioContext；停止時先漸變到靜音再整個關掉。
import workletUrl from "./audio/worklet.ts?worker&url";
import { PROCESSOR, type Voice } from "./audio/synth.ts";
import type { FromWorklet, ToWorklet } from "./audio/worklet.ts";

export class Listener {
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private readonly onLimited: () => void;

  constructor(onLimited: () => void) {
    this.onLimited = onLimited;
  }

  static get supported(): boolean {
    return "AudioWorkletNode" in window;
  }

  get on(): boolean {
    return this.context !== null;
  }

  /** 要在點擊或按鍵的處理函式裡呼叫，瀏覽器才允許出聲。voice 是 null 時先保持靜音。 */
  async start(current: () => Voice | null): Promise<void> {
    if (this.context) return;
    const context = new AudioContext({ latencyHint: "interactive" });
    this.context = context;
    try {
      await Promise.all([context.resume(), context.audioWorklet.addModule(workletUrl)]);
      // 等待期間使用者按了停止
      if (this.context !== context) return;
      const node = new AudioWorkletNode(context, PROCESSOR, { numberOfInputs: 0, outputChannelCount: [2] });
      node.port.addEventListener("message", ({ data }: MessageEvent<FromWorklet>) => {
        if (data === "ended") void context.close();
        else if (this.context === context) this.onLimited();
      });
      node.port.start();
      node.connect(context.destination);
      this.node = node;
      this.send({ voice: current(), first: true });
    } catch (error) {
      // 使用者先按了停止，載入被中斷是正常的
      if (this.context !== context) return;
      this.context = null;
      await context.close();
      throw error;
    }
  }

  private send(message: ToWorklet): void {
    this.node?.port.postMessage(message, []);
  }

  /** 換方案、樓層、音量；null 是暫時靜音 */
  set(voice: Voice | null): void {
    this.send({ voice });
  }

  stop(): void {
    // 還沒接上節點就停：沒有聲音可以漸變，直接關
    if (this.node) this.send({ stop: true });
    else void this.context?.close();
    this.context = null;
    this.node = null;
  }
}
