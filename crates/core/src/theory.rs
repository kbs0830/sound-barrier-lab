//! 對照理論：剛性半無限屏的二維精確解（Macdonald 解）與 Maekawa 公式。
//! 定義見 docs/PHYSICS.md 第 2 節。

use crate::{C, Error};
use std::f64::consts::PI;

#[derive(Debug, Clone, Copy)]
pub struct Complex {
    pub re: f64,
    pub im: f64,
}

impl Complex {
    pub fn abs(self) -> f64 {
        self.re.hypot(self.im)
    }
    fn add(self, o: Complex) -> Complex {
        Complex {
            re: self.re + o.re,
            im: self.im + o.im,
        }
    }
}

/// H₀⁽¹⁾(x) = J₀(x) + i·Y₀(x)。
///
/// - x > 10：漸近展開到 x⁻⁴ 項，相對誤差小於 1e-5。
/// - 0 < x ≤ 10：冪級數（f64）。需要它是因為鏡像聲源可能離接收點很近
///   （本專案的 12 格只差 1 m，250 Hz 時 kR 約 4.6）。
///
/// x ≤ 0、NaN、無限大回錯誤。
pub fn hankel0(x: f64) -> Result<Complex, Error> {
    if !(x > 0.0 && x.is_finite()) {
        return Err(Error::OutOfRange);
    }
    Ok(if x > 10.0 {
        hankel0_asymptotic(x)
    } else {
        hankel0_series(x)
    })
}

fn hankel0_asymptotic(x: f64) -> Complex {
    let p = 1.0 - 9.0 / (128.0 * x * x) + 3675.0 / (32768.0 * x.powi(4));
    let q = -1.0 / (8.0 * x) + 75.0 / (1024.0 * x.powi(3));
    let amp = (2.0 / (PI * x)).sqrt();
    let (s, c) = (x - PI / 4.0).sin_cos();
    Complex {
        re: amp * (c * p - s * q),
        im: amp * (s * p + c * q),
    }
}

fn hankel0_series(x: f64) -> Complex {
    let z = x * x / 4.0;
    let (mut term, mut j0, mut tail, mut harmonic) = (1.0, 1.0, 0.0, 0.0);
    for k in 1..60 {
        let k = f64::from(k);
        term *= -z / (k * k);
        harmonic += 1.0 / k;
        j0 += term;
        tail -= harmonic * term;
    }
    Complex {
        re: j0,
        im: 2.0 / PI * (((x / 2.0).ln() + std::f64::consts::EULER_GAMMA) * j0 + tail),
    }
}

/// 隔音牆與聲源、接收點。牆在 x = 0、頂端高度 height，往下無限延伸。
#[derive(Debug, Clone, Copy)]
pub struct Geometry {
    pub height: f64,
    pub source: (f64, f64),
    pub receiver: (f64, f64),
}

impl Geometry {
    pub fn direct_distance(&self) -> f64 {
        (self.receiver.0 - self.source.0).hypot(self.receiver.1 - self.source.1)
    }

    /// 繞過牆頂的路徑長。
    pub fn top_path(&self) -> f64 {
        self.source.0.hypot(self.source.1 - self.height)
            + self.receiver.0.hypot(self.receiver.1 - self.height)
    }

    /// 聲源與接收點在牆兩側，而且直線被牆擋住。
    pub fn is_shadowed(&self) -> bool {
        let (sx, sy) = self.source;
        let (rx, ry) = self.receiver;
        sx < 0.0 && rx > 0.0 && sy + (ry - sy) * (-sx) / (rx - sx) < self.height
    }
}

/// F(R, ψ) = (1/iπ) ∫ exp(ikR·cosh μ) dμ，μ 從 −m 到 ∞。
/// 因為被積函數是偶函數，可改寫成 H₀/2 + (1/iπ) ∫₀ᵐ，只剩有限區間，用 Simpson 法。
fn half_plane_term(k: f64, r: f64, r0: f64, psi: f64, refine: usize) -> Result<Complex, Error> {
    let big_r = (r * r + r0 * r0 - 2.0 * r * r0 * psi.cos()).max(0.0).sqrt();
    let h = hankel0(k * big_r)?;
    let m = (2.0 * (r * r0).sqrt() / big_r * (psi / 2.0).cos()).asinh();
    // 分段數跟著相位總變化量走
    let phase = k * big_r * (m.cosh() - 1.0);
    let n = 2 * (64 + (16.0 * phase) as usize) * refine;
    let step = m / n as f64;
    let (mut re, mut im) = (0.0, 0.0);
    for i in 0..=n {
        let w = if i == 0 || i == n {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        let (s, c) = (k * big_r * (step * i as f64).cosh()).sin_cos();
        re += w * c;
        im += w * s;
    }
    let (re, im) = (re * step / 3.0, im * step / 3.0);
    // 除以 iπ
    Ok(Complex {
        re: h.re / 2.0 + im / PI,
        im: h.im / 2.0 - re / PI,
    })
}

/// 精確解的場（以自由場 H₀⁽¹⁾(kR) 為單位）。refine 只用來做收斂測試。
pub fn screen_field(g: &Geometry, freq: f64, refine: usize) -> Result<Complex, Error> {
    let k = 2.0 * PI * freq / C;
    // 極座標原點在牆頂，角度從牆面（正下方）逆時針量，0 到 2π
    let polar = |(x, y): (f64, f64)| {
        let dy = y - g.height;
        (x.hypot(dy), (dy.atan2(x) + PI / 2.0).rem_euclid(2.0 * PI))
    };
    let (r, phi) = polar(g.receiver);
    let (r0, phi0) = polar(g.source);
    Ok(
        half_plane_term(k, r, r0, phi - phi0, refine)?.add(half_plane_term(
            k,
            r,
            r0,
            phi + phi0,
            refine,
        )?),
    )
}

/// 精確解的插入損失（dB）：和沒有牆的自由場比。
pub fn exact_insertion_loss(g: &Geometry, freq: f64) -> Result<f64, Error> {
    let free = hankel0(2.0 * PI * freq / C * g.direct_distance())?;
    Ok(20.0 * (free.abs() / screen_field(g, freq, 1)?.abs()).log10())
}

/// Maekawa 公式 10·log10(3 + 20N)，N = 2δ/λ。只接受接收點在聲影區（δ ≥ 0）的情況。
pub fn maekawa(g: &Geometry, freq: f64) -> Result<f64, Error> {
    if !(freq > 0.0 && freq.is_finite() && g.is_shadowed()) {
        return Err(Error::OutOfRange);
    }
    let n = 2.0 * (g.top_path() - g.direct_distance()) * freq / C;
    Ok(10.0 * (3.0 + 20.0 * n).log10())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scenario::{FREQS, HEIGHTS, geometry};

    #[test]
    fn matches_reference_values() {
        let expected = [
            [14.08, 16.92, 19.88, 22.87],
            [16.57, 19.53, 22.53, 25.53],
            [18.42, 21.41, 24.42, 27.43],
        ];
        for (h, row) in HEIGHTS.iter().zip(expected) {
            for (f, want) in FREQS.iter().zip(row) {
                let got = exact_insertion_loss(&geometry(*h), *f).unwrap();
                assert!((got - want).abs() <= 0.02, "H={h} f={f}: {got} != {want}");
            }
        }
    }

    #[test]
    fn integral_converges() {
        for h in HEIGHTS {
            for f in FREQS {
                let a = screen_field(&geometry(h), f, 1).unwrap();
                let b = screen_field(&geometry(h), f, 4).unwrap();
                assert!(
                    (a.re - b.re).hypot(a.im - b.im) < 1e-6 * b.abs(),
                    "H={h} f={f}"
                );
            }
        }
    }

    #[test]
    fn lit_region_approaches_free_field() {
        // 牆頂遠低於聲線
        let g = Geometry {
            height: -200.0,
            source: (-5.0, 0.5),
            receiver: (5.0, 1.5),
        };
        for f in FREQS {
            assert!(exact_insertion_loss(&g, f).unwrap().abs() < 0.1, "f={f}");
        }
    }

    #[test]
    fn reciprocity() {
        let g = Geometry {
            height: 4.0,
            source: (-3.0, 0.2),
            receiver: (6.0, 2.0),
        };
        // 交換後聲源在右邊，對牆做鏡像，幾何相同
        let swapped = Geometry {
            source: (-6.0, 2.0),
            receiver: (3.0, 0.2),
            ..g
        };
        for f in FREQS {
            let a = exact_insertion_loss(&g, f).unwrap();
            let b = exact_insertion_loss(&swapped, f).unwrap();
            assert!((a - b).abs() < 1e-6, "f={f}: {a} {b}");
        }
    }

    #[test]
    fn hankel_matches_tables_and_is_continuous() {
        // 教科書表值：J₀(1)、Y₀(1)
        let h = hankel0(1.0).unwrap();
        assert!((h.re - 0.765_197_686_6).abs() < 1e-9 && (h.im - 0.088_256_964_2).abs() < 1e-9);
        let (a, b) = (hankel0_series(10.0), hankel0_asymptotic(10.0));
        assert!((a.re - b.re).hypot(a.im - b.im) < 1e-5 * a.abs());
    }

    /// 和 TypeScript 版同一份參考值。
    #[test]
    fn maekawa_matches_shared_reference() {
        for line in include_str!("../../../testdata/maekawa.csv")
            .lines()
            .skip(1)
        {
            let v: Vec<f64> = line.split(',').map(|s| s.parse().unwrap()).collect();
            let got = maekawa(&geometry(v[0]), v[1]).unwrap();
            assert!((got - v[2]).abs() < 1e-3, "{line}: {got}");
        }
    }

    #[test]
    fn rejects_out_of_range() {
        assert_eq!(hankel0(0.0).unwrap_err(), Error::OutOfRange);
        assert!(hankel0(f64::NAN).is_err());
        let lit = Geometry {
            height: 0.0,
            source: (-5.0, 1.0),
            receiver: (5.0, 1.0),
        };
        assert!(maekawa(&lit, 500.0).is_err());
    }
}
