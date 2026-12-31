// 結果圖卡：畫在畫布上，存成 PNG。固定用淺色底，印出來或貼到別處都看得清楚。

export interface CardBar {
  label: string;
  /** 改造後比改造前少幾 dB(A)；負數是變大聲 */
  value: number;
}

export interface CardText {
  title: string;
  before: string;
  after: string;
  /** 有自己畫的牆，要加註誤差 */
  drawn: boolean;
}

export const CARD = { width: 1200, height: 630 } as const;
const MARGIN = 60;
const FONT = 'system-ui, "Noto Sans TC", sans-serif';

/** 一位小數；加 0 是為了把 −0.0 顯示成 0.0 */
export const oneDecimal = (value: number) => (Math.round(value * 10) / 10 + 0).toFixed(1);

/** 字太長就縮小到放得下為止。 */
function line(g: CanvasRenderingContext2D, text: string, y: number, size: number, weight = 400): void {
  let fitted = size;
  do g.font = `${weight} ${fitted}px ${FONT}`;
  while (g.measureText(text).width > CARD.width - 2 * MARGIN && --fitted > 12);
  g.fillText(text, MARGIN, y);
}

export function drawCard(canvas: HTMLCanvasElement, { title, before, after, drawn }: CardText, bars: CardBar[]): void {
  canvas.width = CARD.width;
  canvas.height = CARD.height;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("無法建立畫布");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, CARD.width, CARD.height);
  g.fillStyle = "#1a1a1a";
  g.textBaseline = "alphabetic";
  line(g, title, 96, 46, 700);
  line(g, `A 改造前 Before：${before}`, 146, 26);
  line(g, `B 改造後 After：${after}`, 184, 26);
  line(g, "B 比 A 少幾 dB(A) / Reduction from A to B", 244, 24, 600);

  const top = 264;
  const row = Math.min(76, 270 / bars.length);
  const start = MARGIN + 210;
  const room = CARD.width - MARGIN - start - 190;
  // 刻度至少 10 dB，差很小的時候不會被放大成很長的一條
  const scale = room / Math.max(10, ...bars.map((bar) => Math.abs(bar.value)));
  g.textBaseline = "middle";
  bars.forEach(({ label, value }, i) => {
    const middle = top + row * (i + 0.5);
    g.fillStyle = "#1a1a1a";
    g.font = `400 24px ${FONT}`;
    g.fillText(label, MARGIN, middle);
    g.fillStyle = value < 0 ? "#b3401a" : "#1f5fa8";
    const length = Math.max(2, Math.abs(value) * scale);
    g.fillRect(start, middle - row * 0.3, length, row * 0.6);
    g.fillStyle = "#1a1a1a";
    g.font = `700 26px ${FONT}`;
    const text = Number(oneDecimal(value)) < 0 ? `變大 +${oneDecimal(-value)} dB` : `${oneDecimal(value)} dB`;
    g.fillText(text, start + length + 14, middle);
  });
  g.textBaseline = "alphabetic";
  g.fillStyle = "#4a4a4a";
  if (drawn) line(g, "自己畫的牆約有 ±1 dB 誤差，差距更小就分不出高低。 / Drawn walls: about ±1 dB error.", 554, 20);
  line(g, "二維模型算出來的相對衰減，尺寸與車流是假設，不是噪音計量測。", 580, 20);
  line(g, "2D model, relative attenuation, assumed dimensions. Not a measurement. · Sound Barrier Lab", 608, 20);
}

export async function downloadCard(canvas: HTMLCanvasElement, name: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("無法產生圖片");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  // 等瀏覽器開始下載再釋放
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
