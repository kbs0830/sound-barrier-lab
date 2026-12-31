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

只做完 Phase 0（[issue 1](https://github.com/kbs0830/sound-barrier-lab/issues/1)）：CPU 版 2D FDTD 的物理驗證、WASM 低解析度版、一頁最小的插入損失頁面。
上面「What It Does」列的 WebGPU 求解器、試聽、街道編輯器都還沒做。驗證數字與限制見 [docs/PHYSICS.md](docs/PHYSICS.md)。

## 怎麼跑

需要 Node 24 以上與 pnpm。WASM 已經提交在 `public/`，只跑網頁不需要 Rust。

```sh
pnpm install
pnpm dev          # 本機開發伺服器
pnpm test         # 前端測試
pnpm typecheck && pnpm lint && pnpm build
```

改 Rust 時（Rust stable，含 `wasm32-unknown-unknown` 目標）：

```sh
cargo test --workspace
cargo run --release -p sbl-bench   # 重跑門檻與附表，寫出 docs/data/phase0.json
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
