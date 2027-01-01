// 合成交通聲。純計算，不碰 Web Audio：AudioWorklet 與離線測試用同一份。
//
// 五個頻帶各有一路獨立的雜訊，先濾成八度音程，再乘上「聲源頻譜＋求解器傳遞量」換算的增益。
// 推進噪音的能量在 125–500 Hz 改用引擎諧波發出。所有增益都用平均能量定義，所以長時間的 A 加權聲級等於設定值。

/** AudioWorklet 登記的名稱 */
export const PROCESSOR = "sbl-traffic";

export const BAND_HZ = [125, 250, 500, 1000, 2000] as const;
const BANDS = BAND_HZ.length;

/** 切換方案、樓層、音量時的漸變時間（秒） */
export const RAMP = 0.03;
/** 開始播放時慢慢變大聲（秒） */
export const FADE_IN = 0.5;
/** 限制器的上限（−3 dBFS）；輸出的絕對值不會超過 */
export const LIMIT = 10 ** (-3 / 20);
const RELEASE = 0.1;

/** 每隔多久過一輛車（秒）：每小時 1000 輛，和 docs/PHYSICS.md 第 7 節相同的假設 */
export const PASS_PERIOD = 3.6;
/** 車道到接收點的水平距離（m） */
const PASS_DISTANCE = 14;

/** 鐵道：每隔多久過一列（秒）、列車多長（m）。兩個都是假設，班距是壓縮過的 */
export const TRAIN_PERIOD = 9;
const TRAIN_LENGTH = 40;

/** 假設：四行程四缸、2000 rpm 的點火頻率。車速改變時不變，免得音高變成求解器沒有算的線索。 */
const FIRING_HZ = 66.7;
/** 轉速慢慢飄動的幅度與頻率，沒有這一項聽起來像電子琴（假設） */
const WANDER = 0.02;
const WANDER_HZ = 0.31;

export interface Voice {
  /** 五個頻帶的 A 加權方均根聲級（dBFS） */
  levels: readonly number[];
  /** 每個頻帶裡推進噪音的能量比例（0 到 1） */
  propulsion: readonly number[];
  kmh: number;
  /** 聲源是鐵道：一列一列通過，沒有引擎諧波 */
  rail?: boolean;
}

const unscaledWeight = (f2: number) =>
  (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));

/** A 加權的振幅增益（IEC 61672-1 的類比式，1 kHz 為 1） */
export const aWeight = (freq: number) => unscaledWeight(freq * freq) / unscaledWeight(1e6);

/** 二階 Butterworth 高通或低通，直接二型轉置。 */
class Biquad {
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private readonly a2: number;
  private s1 = 0;
  private s2 = 0;

  constructor(kind: "high" | "low", freq: number, rate: number) {
    const k = Math.tan((Math.PI * freq) / rate);
    const norm = 1 / (1 + Math.SQRT2 * k + k * k);
    this.b0 = kind === "low" ? k * k * norm : norm;
    this.b1 = kind === "low" ? 2 * this.b0 : -2 * this.b0;
    this.a1 = 2 * (k * k - 1) * norm;
    this.a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  }

  run(x: number): number {
    const y = this.b0 * x + this.s1;
    this.s1 = this.b1 * x - this.a1 * y + this.s2;
    this.s2 = this.b0 * x - this.a2 * y;
    return y;
  }

  /** 在角頻率 w（每取樣弧度）的能量增益 */
  power(w: number): number {
    const [c1, s1, c2, s2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
    const { b0, b1, a1, a2 } = this;
    const top = (b0 + b1 * c1 + b0 * c2) ** 2 + (b1 * s1 + b0 * s2) ** 2;
    return top / ((1 + a1 * c1 + a2 * c2) ** 2 + (a1 * s1 + a2 * s2) ** 2);
  }
}

/** 一個八度音程的雜訊，A 加權能量固定為 1。 */
class BandNoise {
  private readonly stages: Biquad[];
  private readonly scale: number;
  private state: number;

  constructor(center: number, rate: number, seed: number) {
    const [low, high] = [center / Math.SQRT2, center * Math.SQRT2];
    this.stages = [
      new Biquad("high", low, rate),
      new Biquad("high", low, rate),
      new Biquad("low", high, rate),
      new Biquad("low", high, rate),
    ];
    this.state = seed;
    // −1 到 1 的均勻雜訊，變異數 1/3，平均分布在 0 到奈奎斯特頻率
    const points = 8192;
    let sum = 0;
    for (let i = 0; i < points; i++) {
      const x = (i + 0.5) / points;
      const gain = this.stages.reduce((g, stage) => g * stage.power(x * Math.PI), 1);
      sum += gain * aWeight((x * rate) / 2) ** 2;
    }
    this.scale = 1 / Math.sqrt(sum / points / 3);
  }

  next(): number {
    let s = this.state;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.state = s;
    let x = (s / 2 ** 31) * this.scale;
    for (const stage of this.stages) x = stage.run(x);
    return x;
  }
}

interface Harmonic {
  order: number;
  band: number;
  amplitude: number;
}

/** 每個頻帶裡的諧波振幅相同，A 加權能量合計為 1。1 kHz 以上不用諧波。 */
function harmonics(): Harmonic[] {
  return [0, 1, 2].flatMap((band) => {
    const [low, high] = [BAND_HZ[band]! / Math.SQRT2, BAND_HZ[band]! * Math.SQRT2];
    const orders = Array.from({ length: 12 }, (_, i) => i + 1).filter(
      (n) => n * FIRING_HZ >= low && n * FIRING_HZ < high,
    );
    const power = orders.reduce((sum, n) => sum + aWeight(n * FIRING_HZ) ** 2 / 2, 0);
    return orders.map((order) => ({ order, band, amplitude: 1 / Math.sqrt(power) }));
  });
}

/** 通過包絡的寬度參數：車速越慢，一輛車經過的聲音越長。 */
const passWidth = (kmh: number, period = PASS_PERIOD) => (2 * Math.PI * PASS_DISTANCE * 3.6) / kmh / period;

/**
 * 等間隔列車的能量：一列車是長 TRAIN_LENGTH 的一串點聲源，等於上面那個點聲源的式子在車長上取平均，
 * 有封閉解，平均一樣正好是 1。phase 是列車中點的位置（0 是正前方），width 是 passWidth(kmh, TRAIN_PERIOD)。
 */
export function trainEnergy(phase: number, width: number): number {
  const span = (width * TRAIN_LENGTH) / PASS_DISTANCE;
  const k = 1 / Math.tanh(width / 2);
  /** 上式的積分，跨過半圈時接成連續的 */
  const sum = (x: number) => {
    const turns = Math.round(x / (2 * Math.PI));
    return 2 * Math.atan(k * Math.tan((x - turns * 2 * Math.PI) / 2)) + turns * 2 * Math.PI;
  };
  return (sum(phase + span / 2) - sum(phase - span / 2)) / span;
}

/** now、target 裡排在十個振幅後面的三個數 */
const [ROAD_WIDTH, RAIL_WIDTH, RAIL_MIX] = [2 * BANDS, 2 * BANDS + 1, 2 * BANDS + 2];

export class TrafficSynth {
  /** 限制器動作過；讀的人負責清掉 */
  limited = false;

  private readonly rate: number;
  private readonly noises: BandNoise[];
  private readonly tones = harmonics();
  /** 前五個是雜訊、後五個是諧波的振幅，再來是兩種包絡寬度與鐵道所占比例 */
  private readonly now = new Float64Array(2 * BANDS + 3);
  private readonly step = new Float64Array(2 * BANDS + 3);
  private readonly target = new Float64Array(2 * BANDS + 3);
  private left = 0;
  private engine = 0;
  private wander = 0;
  private pass = Math.PI;
  /** 開始後一秒多第一列車到正前方 */
  private train = 1.7 * Math.PI;
  private sinh = 0;
  private cosh = 0;
  private gain = 1;

  constructor(rate: number, seed = 1) {
    this.rate = rate;
    this.noises = BAND_HZ.map((hz, b) => new BandNoise(hz, rate, (seed * 7919 + b * 104729) | 1));
    this.now[RAIL_WIDTH] = passWidth(50, TRAIN_PERIOD);
    this.setWidth(passWidth(50));
  }

  private setWidth(width: number): void {
    this.now[ROAD_WIDTH] = width;
    this.sinh = Math.sinh(width);
    this.cosh = Math.cosh(width);
  }

  /** 在 seconds 秒內線性漸變到新的聲音；null 是靜音。 */
  set(voice: Voice | null, seconds = RAMP): void {
    const { now, step, target } = this;
    for (let b = 0; b < BANDS; b++) {
      const power = voice ? 10 ** (voice.levels[b]! / 10) : 0;
      const tonal = voice && b < 3 ? voice.propulsion[b]! : 0;
      target[b] = Math.sqrt(power * (1 - tonal));
      target[BANDS + b] = Math.sqrt(power * tonal);
    }
    const rail = voice?.rail === true;
    target[ROAD_WIDTH] = voice && !rail ? passWidth(voice.kmh) : now[ROAD_WIDTH]!;
    target[RAIL_WIDTH] = rail ? passWidth(voice.kmh, TRAIN_PERIOD) : now[RAIL_WIDTH]!;
    target[RAIL_MIX] = voice ? Number(rail) : now[RAIL_MIX]!;
    this.left = Math.max(1, Math.round(seconds * this.rate));
    for (let i = 0; i < now.length; i++) step[i] = (target[i]! - now[i]!) / this.left;
  }

  /** 漸變結束而且是靜音 */
  get silent(): boolean {
    return this.left === 0 && this.now.subarray(0, 2 * BANDS).every((v) => v === 0);
  }

  render(out: Float32Array): void {
    const { now, step, rate } = this;
    for (let n = 0; n < out.length; n++) {
      if (this.left > 0) {
        this.left--;
        for (let i = 0; i < now.length; i++) now[i] = this.left === 0 ? this.target[i]! : now[i]! + step[i]!;
        this.setWidth(now[ROAD_WIDTH]!);
      }
      let x = 0;
      for (let b = 0; b < BANDS; b++) x += this.noises[b]!.next() * now[b]!;

      this.wander = (this.wander + (2 * Math.PI * WANDER_HZ) / rate) % (2 * Math.PI);
      this.engine += (2 * Math.PI * FIRING_HZ * (1 + WANDER * Math.sin(this.wander))) / rate;
      if (this.engine > 2 * Math.PI) this.engine -= 2 * Math.PI;
      for (const { order, band, amplitude } of this.tones) {
        // 起始相位錯開，波形才不會每個週期疊出一個尖峰
        x += Math.sin(order * this.engine + order * order * 0.7) * amplitude * now[BANDS + band]!;
      }

      // 等間隔車流的能量：很多個 1/(1 + (vt/d)²) 相加的封閉解，平均正好是 1
      this.pass = (this.pass + (2 * Math.PI) / (PASS_PERIOD * rate)) % (2 * Math.PI);
      this.train = (this.train + (2 * Math.PI) / (TRAIN_PERIOD * rate)) % (2 * Math.PI);
      let energy = this.sinh / (this.cosh - Math.cos(this.pass));
      // 換聲源時兩種包絡的能量線性混合，才不會在切換那一刻跳一下
      const mix = now[RAIL_MIX]!;
      if (mix > 0) energy += mix * (trainEnergy(this.train, now[RAIL_WIDTH]!) - energy);
      x *= Math.sqrt(energy);

      const size = Math.abs(x);
      this.gain = Math.min(size > LIMIT ? LIMIT / size : 1, this.gain + (1 - this.gain) / (RELEASE * rate));
      if (this.gain < 0.999) this.limited = true;
      out[n] = x * this.gain;
    }
  }
}
