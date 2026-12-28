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

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/sound-barrier-lab/issues) for phased milestones:
1. Phase 0: Maekawa diffraction & geometric-spreading physics benchmark + WebGPU / WASM fallback check
2. Core Engine: 2D FDTD + PML solver (multi-octave bands) in WGSL + Rust/WASM fallback
3. Live Listening: Web Audio `AudioWorklet` traffic synthesizer + real-time receiver filter bank
4. Interactive Street & Barrier Editor: Taiwan urban road / elevated rail presets, A/B split comparison, bilingual `zh-TW`/`en`, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
