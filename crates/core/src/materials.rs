//! 介質：硬表面、多孔隙鋪面、草地土堤、枝葉。係數出處與假設列在 docs/PHYSICS.md 第 6 節。

use crate::fdtd::{FaceLaw, Medium};
use crate::{C, RHO};
use std::f64::consts::PI;

/// 局部反應表面的阻抗 Z(ω) = r + iωm + k/(iω)（質量、彈簧、阻尼各一）。
/// 三個數都不是負的，所以表面只會吸收能量，不會產生能量。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Surface {
    /// 阻尼（Pa·s/m）
    pub r: f64,
    /// 質量（kg/m²）
    pub m: f64,
    /// 彈簧（Pa/m）
    pub k: f64,
}

/// 流阻率（Pa·s/m²）：CNOSSOS-EU 表 2.5.a 的 G 級「一般柏油、混凝土」。
pub const SIGMA_HARD: f64 = 20_000e3;
/// 同一張表的 C 級「未壓實的鬆地（草皮、草地、鬆土）」。
pub const SIGMA_GRASS: f64 = 80e3;

/// 多孔隙瀝青試體（Applied Sciences 2022, 12, 11050 表 5 的 A3）：孔隙率、厚度、吸音峰值與頻率。
pub const PAC_VOIDS: f64 = 0.2078;
pub const PAC_THICKNESS: f64 = 0.040;
pub const PAC_PEAK_ALPHA: f64 = 0.88;
pub const PAC_PEAK_HZ: f64 = 1050.0;

/// 吸音型隔音牆面向道路那一側的吸音係數。**假設**，不是任何產品的量測值。
pub const ABSORBER_ALPHA: f64 = 0.8;

/// ISO 9613-2:1996 表 A.1，濃密枝葉、路徑 20–200 m：（Hz, dB/m）。
pub const FOLIAGE: [(f64, f64); 5] = [
    (125.0, 0.03),
    (250.0, 0.04),
    (500.0, 0.05),
    (1000.0, 0.06),
    (2000.0, 0.08),
];

/// Delany–Bazley 阻抗（除以 ρc），回傳（實部, 虛部的大小）。虛部是彈簧性的。
pub fn delany_bazley(sigma: f64, freq: f64) -> (f64, f64) {
    let x = 1000.0 * freq / sigma;
    (1.0 + 9.08 * x.powf(-0.75), 11.9 * x.powf(-0.73))
}

impl Surface {
    /// 用「阻尼＋彈簧」去配 Delany–Bazley 的吸音係數：125–2000 Hz 五個中心頻率，誤差平方和最小。
    /// 起點取 500 Hz 的阻抗，再輪流縮放兩個數，每次沒有進步就把步幅減半。
    pub fn porous_ground(sigma: f64) -> Surface {
        let target = FOLIAGE.map(|(freq, _)| {
            let (re, im) = delany_bazley(sigma, freq);
            (freq, 4.0 * re / ((1.0 + re).powi(2) + im * im))
        });
        let error = |s: &Surface| -> f64 {
            target
                .iter()
                .map(|&(freq, alpha)| (s.absorption(freq) - alpha).powi(2))
                .sum()
        };
        let (re, im) = delany_bazley(sigma, 500.0);
        let mut best = Surface {
            r: RHO * C * re,
            m: 0.0,
            k: RHO * C * im * 2.0 * PI * 500.0,
        };
        let mut step = 0.5_f64;
        while step > 1e-5 {
            let up = 1.0 + step;
            let next = [(up, 1.0), (1.0 / up, 1.0), (1.0, up), (1.0, 1.0 / up)]
                .map(|(r, k)| Surface {
                    r: best.r * r,
                    k: best.k * k,
                    ..best
                })
                .into_iter()
                .min_by(|a, b| error(a).total_cmp(&error(b)));
            match next {
                Some(s) if error(&s) < error(&best) => best = s,
                _ => step /= 2.0,
            }
        }
        best
    }

    /// 背面是硬底的多孔層，只保留第一個共振。
    /// 彈簧是孔隙裡空氣的剛性 ρc²/(孔隙率·厚度)，質量由峰值頻率決定，阻尼由峰值吸音係數決定。
    /// 同一個峰值有兩個阻尼解，這裡取大於 ρc 的那個（吸音帶比較寬）；這是假設。
    pub fn porous_asphalt() -> Surface {
        let k = RHO * C * C / (PAC_VOIDS * PAC_THICKNESS);
        Surface {
            m: k / (2.0 * PI * PAC_PEAK_HZ).powi(2),
            k,
            ..Surface::flat(PAC_PEAK_ALPHA)
        }
    }

    /// 各頻率吸音係數都相同（垂直入射）的純阻尼表面。
    pub fn flat(alpha: f64) -> Surface {
        let q = (1.0 - alpha).sqrt();
        Surface {
            r: RHO * C * (1.0 + q) / (1.0 - q),
            m: 0.0,
            k: 0.0,
        }
    }

    /// 垂直入射的吸音係數。
    pub fn absorption(&self, freq: f64) -> f64 {
        let omega = 2.0 * PI * freq;
        let re = self.r / (RHO * C);
        let im = (omega * self.m - self.k / omega) / (RHO * C);
        4.0 * re / ((1.0 + re).powi(2) + im * im)
    }

    /// 換成格邊更新式。表面和格子中心隔半格，那半格空氣的質量是 ρ·dx/2。
    /// 阻尼用前後平均、彈簧用 (1, 2, 1)/4 平均，所以不會縮小原本的穩定範圍。
    pub fn medium(&self, dt: f64, dx: f64) -> Medium {
        let inertia = (RHO * dx / 2.0 + self.m) / dt;
        let spring = self.k * dt / 4.0;
        let den = inertia + self.r / 2.0 + spring;
        Medium {
            solid: true,
            law: FaceLaw {
                a: (inertia - self.r / 2.0 + spring) / den,
                b: 1.0 / den,
                c: self.k / den,
                d: 1.0,
                e: dt,
            },
        }
    }
}

/// 枝葉：空氣動量多一個固定阻力，加一個隨頻率上升的阻力（單一鬆弛時間）。
/// 每公尺衰減 = 8.686/(2ρc)·[s0 + s1·f²/(f² + fr²)]，三個數配 `FOLIAGE`。
#[derive(Debug, Clone, Copy)]
pub struct Foliage {
    s0: f64,
    s1: f64,
    fr: f64,
}

const DB_PER_NEPER: f64 = 8.685_889_638;

impl Foliage {
    pub fn iso9613() -> Foliage {
        let rise = |f: f64, fr: f64| f * f / (f * f + fr * fr);
        let mut best = (f64::INFINITY, 0.0, 0.0, 0.0);
        for step in 1..200 {
            let fr = 20.0 * f64::from(step);
            // 兩個未知數的線性最小平方
            let (mut n, mut x, mut xx, mut y, mut xy) = (0.0, 0.0, 0.0, 0.0, 0.0);
            for (f, db) in FOLIAGE {
                let r = rise(f, fr);
                n += 1.0;
                x += r;
                xx += r * r;
                y += db;
                xy += r * db;
            }
            let slope = (n * xy - x * y) / (n * xx - x * x);
            let base = (y - slope * x) / n;
            let error: f64 = FOLIAGE
                .iter()
                .map(|&(f, db)| (base + slope * rise(f, fr) - db).powi(2))
                .sum();
            if base >= 0.0 && slope >= 0.0 && error < best.0 {
                best = (error, base, slope, fr);
            }
        }
        let scale = 2.0 * RHO * C / DB_PER_NEPER;
        Foliage {
            s0: best.1 * scale,
            s1: best.2 * scale,
            fr: best.3,
        }
    }

    /// 平面波每公尺衰減（dB）。阻力遠小於 ωρ 時成立。
    pub fn db_per_metre(&self, f: f64) -> f64 {
        let rise = f * f / (f * f + self.fr * self.fr);
        DB_PER_NEPER / (2.0 * RHO * C) * (self.s0 + self.s1 * rise)
    }

    pub fn medium(&self, dt: f64, dx: f64) -> Medium {
        let (s0, s1) = (self.s0 * dt / RHO, self.s1 * dt / RHO);
        let q = 2.0 * PI * self.fr * dt;
        let den = 1.0 + (s0 + s1) / 2.0;
        Medium {
            solid: false,
            law: FaceLaw {
                a: (1.0 - (s0 + s1) / 2.0) / den,
                b: dt / (RHO * dx) / den,
                c: -s1 / den,
                d: (1.0 - q / 2.0) / (1.0 + q / 2.0),
                e: q / (1.0 + q / 2.0),
            },
        }
    }
}
