# Sound Barrier Lab · 都市交通噪音與隔音牆物理實驗室

> **2D WebGPU FDTD urban traffic noise & sound barrier simulator with a Web Audio listening preview.**
>
> 用瀏覽器 WebGPU 跑 2D 聲波波動方程（FDTD），比較馬路與高架橋旁加隔音牆、降速的前後差別，戴上耳機聽合成的車流聲。結果是相對衰減的模擬，不是噪音計量測。

<p>
  <img src="docs/images/scenario-zh.webp" alt="中文介面：高架旁加 T 型牆情境，剖面圖上是聲波繞過牆頂的瞬間" width="49%">
  <img src="docs/images/floors-en.webp" alt="English interface: reduction by floor in dB(A), 1F to 5F" width="49%">
</p>
<p>
  <img src="docs/images/mobile-dark-zh.webp" alt="390 px 手機寬度、深色模式：A／B 切換與各樓層降幅" width="260">
</p>

- **License**: MIT
- **Target Stack (2027 Standards)**: WebGPU (WGSL) · Web Audio API (AudioWorklet) · TypeScript · Vite / Static Web · Optional Rust/WASM CPU Fallback
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## What It Does / 核心功能

- **2D wave simulation (WebGPU FDTD + PML)** — propagation, reflection and barrier diffraction in five octave bands (125 Hz–2 kHz), with a low-resolution WASM fallback.
- **Listening preview (Web Audio `AudioWorklet`)** — pick a floor and hear synthesized road or rail noise before and after a lower speed, porous asphalt, straight, T-top or curved barriers, or a row of trees.
- **Validation** — the solver was checked against the exact half-plane diffraction solution and the Maekawa formula before any interactive claim; figures and limits are in [docs/PHYSICS.md](docs/PHYSICS.md).
- **Client-side only** — no backend; shareable scenario URLs and downloadable A/B result cards.
- **Chinese and English** — Traditional Chinese by default, `en.html` for English (old `?lang=en` links still work).

## 目前狀態

- 做完：CPU 版 2D FDTD 的物理驗證（[issue 1](https://github.com/kbs0830/sound-barrier-lab/issues/1)）；WebGPU 求解器、隔音設施與路面介質、車流頻譜、各樓層頻帶衰減（[issue 2](https://github.com/kbs0830/sound-barrier-lab/issues/2)）。沒有 WebGPU 時退回 WASM 低解析度版。
- 做完：四個情境（降速、高架旁 T 型牆、土堤＋弧形牆、一排樹）的 A／B 比較、各樓層降幅、戴耳機試聽、分享網址與結果圖卡（[issue 3](https://github.com/kbs0830/sound-barrier-lab/issues/3)）。試聽是相對衰減的模擬，不是校正過的分貝計，也還沒有請真人做過聽感測試。
- 做完：在剖面圖上直接改牆。拖圓點改高度與位置、點空白處加一段（最多 3 段直立牆），也可以用方向鍵或數字欄位；A、B 方案都能改，可以復原。土堤、T 型頂這些設施只能改高度，位置固定。
- 做完：中英介面、鍵盤操作、波形的色盲友善與高對比配色、減少動態時的靜態聲壓圖（需要 WebGPU）、CSP、`llms.txt`、唯讀 WebMCP 工具（[issue 4](https://github.com/kbs0830/sound-barrier-lab/issues/4)）。CI 用真 Chrome 跑正式建置：axe-core（中英、深淺色、390／1440 px、forced-colors 與操作後的狀態）、只用鍵盤的主要流程、320 px 不左右捲、沒有 console 錯誤與 CSP 違規。CI 的機器沒有顯示卡，只測得到 WASM 路線；WebGPU 路線要在有顯示卡的電腦上跑同一組檢查。螢幕報讀軟體沒有實測。
- 做完：十樓（點了才算）與鐵道聲源（issue 3）。十樓大多直接看得到聲源（貼著聲源的高牆例外），畫面會逐方案講明差值是反射干涉還是遮蔽；鐵道頻譜來自荷蘭法定計算法，不是台灣實測。
- 做完：英文分享頁 `en.html` 與英文分享圖（issue 4）。
- 還沒做：雙耳（方向感）試聽；手機實機、Safari、Firefox 沒有測。
- 驗證數字、係數出處、哪些是假設、量到的幀率：[docs/PHYSICS.md](docs/PHYSICS.md)。

## 怎麼跑

需要 Node 24 以上與 pnpm。WASM 已經提交在 `public/`，只跑網頁不需要 Rust。

```sh
pnpm install
pnpm dev          # 本機開發伺服器
pnpm test         # 前端測試
pnpm typecheck && pnpm lint && pnpm build
pnpm check:gpu    # 用本機 Chrome 跑 WebGPU 對照、門檻、效能（需要顯示卡）
```

瀏覽器檢查要裝 Google Chrome。先 `pnpm build`，再照 [ci.yml](.github/workflows/ci.yml) 的 `browser` 工作裝好 `e2e/` 的套件，然後：

```sh
node e2e/e2e.mjs  e2e/node_modules/playwright-core
node e2e/a11y.mjs e2e/node_modules/playwright-core e2e/node_modules/@axe-core/playwright   # 後面可以加截圖資料夾
```

部署時可以設定的東西：

- `SITE_URL=https://你的網址/ pnpm build`：加上 `hreflang`、`og:url` 與分享圖。沒設就不輸出任何絕對網址。社群爬蟲不跑 JavaScript，所以英文是另一個頁面：分享 `en.html` 出現英文卡，分享首頁（含舊的 `?lang=en` 連結）出現中文卡。
- [public/_headers](public/_headers)：COOP、CORP、`frame-ancestors` 這類只能走標頭的規則。要靜態主機認得這個檔案才會生效（GitHub Pages 不會套用）；主要的 CSP 與 Trusted Types 寫在頁面的 `<meta>`，不靠主機。
- WebMCP 工具 `estimate_barrier_attenuation` 只回 Maekawa 公式的估算。規格還在變，只在開了實驗功能的 Chrome 159 呼叫成功過；沒有這個 API 的瀏覽器不受影響。

改 Rust 時（Rust stable，含 `wasm32-unknown-unknown` 目標）：

```sh
cargo test --workspace
cargo run --release -p sbl-bench   # 重跑門檻與附表，寫出 docs/data/phase0.json
cargo run --release -p sbl-bench --bin street   # 街道剖面的附表，約 10 分鐘
cargo run --release -p sbl-bench --bin listen   # 四個情境，寫出 docs/data/listen.json，約 8 分鐘
cargo run --release -p sbl-bench --bin walls    # 自己畫的牆能放多近的附表，約 6 分鐘
pnpm build:wasm                    # 重編 public/sbl.wasm
```

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/sound-barrier-lab/issues) for phased milestones:
1. Phase 0: Maekawa diffraction & geometric-spreading physics benchmark + WebGPU / WASM fallback check
2. Core Engine: 2D FDTD + PML solver (multi-octave bands) in WGSL + Rust/WASM fallback
3. Live Listening: Web Audio `AudioWorklet` traffic synthesizer + real-time receiver filter bank
4. Interactive Street & Barrier Editor: Taiwan urban road / elevated rail presets, A/B split comparison, bilingual `zh-TW`/`en`, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
