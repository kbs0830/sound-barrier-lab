//! 從接收紀錄算八度音程的傳遞量，再配上聲源頻譜得到 dB(A)。

use crate::C;
use crate::fdtd::{Real, dft};
use crate::shot::Shot;
use crate::theory::hankel0;
use crate::traffic::{A_WEIGHT, BANDS, emission, sum_db};
use std::f64::consts::{PI, SQRT_2};

/// 每個八度音程取幾個頻率（對數等距）平均。
const TONES: usize = 12;

/// 一個八度音程裡取樣的頻率。
pub fn tones(band: usize) -> [f64; TONES] {
    std::array::from_fn(|i| BANDS[band] / SQRT_2 * 2.0_f64.powf((i as f64 + 0.5) / TONES as f64))
}

impl<T: Real> Shot<T> {
    /// 接收點的八度音程聲壓級，相對於「同一個聲源在自由場、距離 1 m」（dB）。
    ///
    /// 自由場 1 m 的值用解析解：軟聲源每步加 s，相當於源項 s·dx²/dt，
    /// 線聲源的聲壓是 |S|·dx²·ω/(4c²·dt)·|H₀(ω/c·1 m)|。
    pub fn transfer(&self, receiver: usize, band: usize) -> f64 {
        let trace = self.trace(receiver);
        let (dt, dx) = (self.sim.dt, self.sim.dx);
        let mean = tones(band)
            .iter()
            .map(|&freq| {
                let (re, im) = dft(&trace, dt, freq);
                let (sr, si) = dft(&self.wave, dt, freq);
                let omega = 2.0 * PI * freq;
                // 頻率固定在 88–2829 Hz，hankel0 不會超出範圍
                let h = hankel0(omega / C).map_or(f64::NAN, |h| h.re.hypot(h.im));
                let free = sr.hypot(si) * dx * dx * omega / (4.0 * C * C * dt) * h;
                (re * re + im * im) / (free * free)
            })
            .sum::<f64>()
            / TONES as f64;
        10.0 * mean.log10()
    }

    pub fn transfers(&self, receiver: usize) -> [f64; 5] {
        std::array::from_fn(|band| self.transfer(receiver, band))
    }
}

/// 五個頻帶合計的 A 加權聲級。基準任意，只能拿來相減。
pub fn level_a(transfer: &[f64; 5], kmh: f64, heavy: f64) -> Option<f64> {
    let source = emission(kmh, heavy)?;
    Some(sum_db(
        (0..5).map(|b| source[b] + A_WEIGHT[b] + transfer[b]),
    ))
}
