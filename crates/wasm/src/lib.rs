//! 給瀏覽器的匯出函式。不用 wasm-bindgen，參數和回傳值都是數字。
//!
//! `shot` 模組會回傳緩衝區的位址，讓 JavaScript 自己讀寫；這裡從不把數字當成位址來讀。
//! 整個工作區只有這個 crate 出現 `unsafe`，而且只有 `#[unsafe(no_mangle)]`。

pub mod shot;

use sbl_core::scenario::{BarrierRun, BarrierSetup, run_barrier};
use sbl_core::theory::Geometry;
use std::cell::RefCell;

/// 低解析度格距（2000 Hz 一個波長約 6.9 格）。誤差見 docs/PHYSICS.md。
pub const DX: f64 = 1.0 / 40.0;
/// 繞頂路徑外多錄的長度（m）。比驗證版的 14 m 短，換取瀏覽器上的速度。
const EXTRA_PATH: f64 = 6.0;

thread_local! {
    /// 上一次的幾何與模擬紀錄。同一組幾何換頻率時不重跑。
    static CACHE: RefCell<Option<([f64; 5], BarrierRun)>> = const { RefCell::new(None) };
}

/// 插入損失（dB）。輸入超出範圍、是 NaN 或接收點不在聲影區時回 NaN。
///
/// 範圍（公尺、Hz）：牆高 1–6；聲源 x −10 到 −1、y 0–3；接收點 x 1–10、y 0–3；頻率 250–2000。
pub fn insertion_loss(height: f64, sx: f64, sy: f64, rx: f64, ry: f64, freq: f64) -> f64 {
    let inside = |v: f64, lo: f64, hi: f64| v >= lo && v <= hi; // NaN 一律不通過
    if !(inside(height, 1.0, 6.0)
        && inside(sx, -10.0, -1.0)
        && inside(sy, 0.0, 3.0)
        && inside(rx, 1.0, 10.0)
        && inside(ry, 0.0, 3.0)
        && inside(freq, 250.0, 2000.0))
    {
        return f64::NAN;
    }
    let geometry = Geometry {
        height,
        source: (sx, sy),
        receiver: (rx, ry),
    };
    if !geometry.is_shadowed() {
        return f64::NAN;
    }
    let key = [height, sx, sy, rx, ry];
    CACHE.with_borrow_mut(|cache| {
        if cache.as_ref().is_none_or(|(k, _)| *k != key) {
            let setup = BarrierSetup {
                extra_path: EXTRA_PATH,
                ..BarrierSetup::new(geometry, DX)
            };
            *cache = run_barrier(setup).ok().map(|run| (key, run));
        }
        cache
            .as_ref()
            .map_or(f64::NAN, |(_, run)| run.insertion_loss(freq))
    })
}

/// 匯出給 JavaScript。
// 前提：`no_mangle` 是 unsafe 屬性，因為重複的符號名稱是未定義行為。
// `sbl_` 前綴在整個連結結果裡只有這一個定義。函式本身不碰指標，沒有其他前提。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_insertion_loss(
    height: f64,
    sx: f64,
    sy: f64,
    rx: f64,
    ry: f64,
    freq: f64,
) -> f64 {
    insertion_loss(height, sx, sy, rx, ry, freq)
}
