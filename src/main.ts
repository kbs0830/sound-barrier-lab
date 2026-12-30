import { compute, loadWasm, type Result } from "./engine.ts";

const status = document.querySelector<HTMLElement>("#status");
const body = document.querySelector<HTMLElement>("#rows");
const form = document.querySelector<HTMLFormElement>("#controls");

function show({ choice, rows }: Result, height: number): void {
  if (!status || !body) return;
  status.textContent = `目前路線：${choice.route}。${choice.note}`;
  body.replaceChildren(
    ...rows.map((row) => {
      const tr = document.createElement("tr");
      const head = document.createElement("th");
      head.scope = "row";
      head.textContent = `${row.freq} Hz`;
      tr.append(head);
      for (const value of [row.simulated, row.maekawa]) {
        const td = document.createElement("td");
        td.textContent = value === null ? "—" : `${value.toFixed(1)} dB`;
        tr.append(td);
      }
      return tr;
    }),
  );
  const caption = document.querySelector("#caption");
  if (caption) caption.textContent = `牆高 ${height} m 的插入損失`;
}

const wasm =
  typeof WebAssembly === "object"
    ? loadWasm(async () => {
        const response = await fetch(`${import.meta.env.BASE_URL}sbl.wasm`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
    : Promise.resolve(null);

let latest = 0;

async function update(): Promise<void> {
  if (!form || !status) return;
  const height = Number(new FormData(form).get("height"));
  const ticket = ++latest;
  status.textContent = "計算中……";
  const simulate = await wasm;
  // 讓瀏覽器先畫出「計算中」，再做會占住主執行緒的計算
  await new Promise((resolve) => setTimeout(resolve, 30));
  if (ticket !== latest) return;
  show(compute(height, simulate, { hasWebGpu: "gpu" in navigator }), height);
}

form?.addEventListener("change", () => void update());
void update();
