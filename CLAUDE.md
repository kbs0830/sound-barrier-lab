# CLAUDE.md
## 專案目標：`sound-barrier-lab`

打造 100% 瀏覽器端執行的 **2D 交通噪音波動模擬（WebGPU FDTD）＋ Web Audio 即時試聽實驗室**。

### 領域與物理紅線
- 物理模型須先與 **Maekawa 隔音牆繞射衰減公式** 與自由場點源／線源幾何擴散（$1/r$、$1/\sqrt{r}$）對照驗證，誤差超標須先調正網格解析度／PML 吸收邊界。
- 音訊試聽預設靜音（必須由使用者主動點擊播放按鈕啟動 `AudioContext`），嚴格限制輸出音量並提供明確 dB(A) 相對衰減標示（誠實標註「此為相對衰減模擬示範，非經校正之噪音計量測」）。
- 無 WebGPU 的瀏覽器須自動降級至低解析度 Rust/WASM（或純解析 Maekawa 模式），不可整頁白屏。

## 開發原則（必守）

1. **公開倉庫零個資紅線**：本倉庫為公開開源專案，嚴禁提交任何本機電腦路徑、個人真實姓名、私人 Email、內網 IP、API 金鑰或未授權商業資料。
2. **證據優先與 Phase 0 閘門**：每項演算法、物理或資料集實作皆須先通過對應 Issue 的 Phase 0 可行性與精準度檢核；若實證未達門檻，誠實記錄數據並縮減或止損，絕不捏造參數或硬湊結論。
3. **2027 工程基準**：
   - Rust 一律採用 **Edition 2024**，並配 `deny.toml`（`cargo-deny`）檢查授權與漏洞；
   - 前端與工具鏈採用 **Node 24 LTS**、嚴格 TypeScript、零 `unsafe-inline` 腳本之 CSP（含 Trusted Types 規劃）、`@view-transition`、`forced-colors: active` 與 WCAG 2.2 AA / 320px 無溢出；
   - GitHub Actions 一律使用 Node 24 版 Action、鎖定完整 **40 碼 commit SHA**、設定最小 `permissions` 與 `timeout-minutes`；
   - 公開互動頁提供中英雙語（`zh-TW` + `en`）與清楚的模型假設／限制揭露。
