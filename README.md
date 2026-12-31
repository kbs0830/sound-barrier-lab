# Sound Barrier Lab · 都市交通噪音與隔音牆物理實驗室

> **2D WebGPU FDTD urban traffic noise & sound barrier simulator with live Web Audio listening lab.**
>
> 用瀏覽器 WebGPU 跑 2D 聲波波動方程（FDTD），畫一條台灣馬路、高架橋與隔音牆，戴上耳機直接「聽見」降速與隔音牆改造前後的噪音差異。

- **License**: MIT
- **Target Stack (2027 Standards)**: WebGPU (WGSL) · Web Audio API (AudioWorklet) · TypeScript · Vite / Static Web · Optional Rust/WASM CPU Fallback
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## What It Does / 核心功能

- **2D Acoustic Wave Physics (WebGPU FDTD + PML Absorbing Boundaries)** — Simulates multi-frequency sound wave propagation, reflection, and barrier diffraction at 60 FPS directly in the browser.
- **Live Binaural / Frequency-Filtered Listening (Web Audio `AudioWorklet`)** — Click any building facade or window to *hear* realistic traffic noise (rolling tire + engine spectra) before and after speed reduction (50 → 30 km/h), quiet asphalt, straight vs. T-top/curved noise barriers, and vegetation buffers.
- **Engineering Validation** — Calibrated against classical **Maekawa barrier diffraction** ($N$ Fresnel number attenuation) and ISO 9613-2 geometric spreading before exposing interactive claims.
- **100% Client-Side & Open Source** — Zero backend server required; shareable scenario URLs + downloadable A/B acoustic comparison cards.

## 目前狀態

- 做完：CPU 版 2D FDTD 的物理驗證（[issue 1](https://github.com/kbs0830/sound-barrier-lab/issues/1)）；WebGPU 求解器、隔音設施與路面介質、車流頻譜、各樓層頻帶衰減（[issue 2](https://github.com/kbs0830/sound-barrier-lab/issues/2)）。沒有 WebGPU 時退回 WASM 低解析度版。
- 做完：四個情境（降速、高架旁 T 型牆、土堤＋弧形牆、一排樹）的 A／B 比較、各樓層降幅、戴耳機試聽、分享網址與結果圖卡（[issue 3](https://github.com/kbs0830/sound-barrier-lab/issues/3)）。試聽是相對衰減的模擬，不是校正過的分貝計，也還沒有請真人做過聽感測試。
- 做完：在剖面圖上直接改牆。拖圓點改高度與位置、點空白處加一段（最多 3 段直立牆），也可以用方向鍵或數字欄位；A、B 方案都能改，可以復原。土堤、T 型頂這些設施只能改高度，位置固定。
- 還沒做：十樓、鐵道聲、雙耳（方向感）試聽；手機實機、Safari、Firefox 沒有測。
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
