//! 2D 聲學 FDTD 與對照理論。
//!
//! 二維代表「線聲源」：聲源與隔音牆在垂直畫面的方向無限長。

#![forbid(unsafe_code)]

pub mod bands;
pub mod fdtd;
pub mod materials;
pub mod scenario;
pub mod shot;
pub mod street;
pub mod theory;
pub mod traffic;

/// 聲速（m/s）。假設乾空氣、約 20 °C。
pub const C: f64 = 343.0;
/// 空氣密度（kg/m³）。假設乾空氣、20 °C、一大氣壓。
pub const RHO: f64 = 1.204;
/// 使用的 CFL 數 S = c·dt/dx。二維交錯網格的穩定上限是 1/√2。
pub const CFL: f64 = 0.6;
/// 穩定上限 1/√2。
pub const CFL_LIMIT: f64 = std::f64::consts::FRAC_1_SQRT_2;

/// 求解器與理論公式的錯誤。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// CFL 數不是正數或超過 1/√2。
    Cfl,
    /// 參數超出公式或求解器的適用範圍（含 NaN）。
    OutOfRange,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::Cfl => "CFL 數必須大於 0 且不超過 1/√2",
            Error::OutOfRange => "參數超出適用範圍",
        })
    }
}

impl std::error::Error for Error {}
