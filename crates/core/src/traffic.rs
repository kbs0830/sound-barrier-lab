//! 交通聲源頻譜：CNOSSOS-EU 道路噪音的輪胎（滾動）與推進兩項。
//!
//! 係數取自委派指令 (EU) 2021/1226 附錄 F 的表 F-1（參考車速 70 km/h，單位 dB）。
//! 沒有套用坡度、加減速、氣溫、釘胎、路面修正。

/// 八度音程中心頻率（Hz）。
pub const BANDS: [f64; 5] = [125.0, 250.0, 500.0, 1000.0, 2000.0];
/// A 加權（IEC 61672-1）。
pub const A_WEIGHT: [f64; 5] = [-16.1, -8.6, -3.2, 0.0, 1.2];

const REFERENCE_KMH: f64 = 70.0;
/// CNOSSOS-EU 的係數適用的車速範圍。
pub const SPEEDS: (f64, f64) = (20.0, 130.0);

/// 一種車的係數，依 `BANDS` 排列。
pub struct Vehicle {
    pub ar: [f64; 5],
    pub br: [f64; 5],
    pub ap: [f64; 5],
    pub bp: [f64; 5],
}

/// 第 1 類：小客車等輕型車。
pub const LIGHT: Vehicle = Vehicle {
    ar: [89.2, 87.7, 93.1, 100.1, 96.7],
    br: [41.5, 38.9, 25.7, 32.5, 37.2],
    ap: [92.5, 90.7, 87.2, 84.7, 88.0],
    bp: [7.2, 7.7, 8.0, 8.0, 8.0],
};

/// 第 3 類：三軸以上大型車。
pub const HEAVY: Vehicle = Vehicle {
    ar: [96.2, 98.2, 104.9, 105.1, 98.5],
    br: [33.5, 31.3, 25.4, 31.8, 37.1],
    ap: [104.2, 103.5, 102.9, 102.6, 98.5],
    bp: [3.0, 4.6, 5.0, 5.0, 5.0],
};

impl Vehicle {
    /// 輪胎噪音的聲功率級：A_R + B_R·log10(v/70)。
    pub fn rolling(&self, band: usize, kmh: f64) -> f64 {
        self.ar[band] + self.br[band] * (kmh / REFERENCE_KMH).log10()
    }

    /// 推進噪音的聲功率級：A_P + B_P·(v − 70)/70。
    pub fn propulsion(&self, band: usize, kmh: f64) -> f64 {
        self.ap[band] + self.bp[band] * (kmh - REFERENCE_KMH) / REFERENCE_KMH
    }

    /// 單一車輛的聲功率級。
    pub fn power(&self, band: usize, kmh: f64) -> f64 {
        sum_db([self.rolling(band, kmh), self.propulsion(band, kmh)])
    }
}

/// 分貝的能量和。
pub fn sum_db(levels: impl IntoIterator<Item = f64>) -> f64 {
    10.0 * levels
        .into_iter()
        .map(|l| 10.0_f64.powf(l / 10.0))
        .sum::<f64>()
        .log10()
}

/// 推進噪音占一個頻帶能量的比例（0 到 1）。試聽用它決定引擎諧波有多大。超出範圍回 None。
pub fn propulsion_share(kmh: f64, heavy: f64, band: usize) -> Option<f64> {
    let total = emission(kmh, heavy)?.get(band).copied()?;
    let part = |vehicle: &Vehicle, fraction: f64| {
        vehicle.propulsion(band, kmh) + 10.0 * (fraction / kmh).log10()
    };
    let propulsion = sum_db([part(&LIGHT, 1.0 - heavy), part(&HEAVY, heavy)]);
    Some(10.0_f64.powf((propulsion - total) / 10.0))
}

/// 每公尺車道的聲功率級（沒有 A 加權），每小時 1000 輛、大車占 heavy（0 到 1）。
///
/// CNOSSOS-EU 式 2.2.1：L_W + 10·log10(Q/(1000·v))。車流量固定時，開得越慢，路上同時的車越多。
/// 車速或比例超出範圍（含 NaN）回 None。
pub fn emission(kmh: f64, heavy: f64) -> Option<[f64; 5]> {
    if !((SPEEDS.0..=SPEEDS.1).contains(&kmh) && (0.0..=1.0).contains(&heavy)) {
        return None;
    }
    Some(std::array::from_fn(|band| {
        let share = |vehicle: &Vehicle, fraction: f64| {
            vehicle.power(band, kmh) + 10.0 * (fraction / kmh).log10()
        };
        sum_db([share(&LIGHT, 1.0 - heavy), share(&HEAVY, heavy)])
    }))
}

/// 鐵道聲源：荷蘭 Reken- en meetvoorschrift geluid 2012 附件 IV 表 3.1 的第 7 類車（碟煞的捷運與輕軌），
/// 125 Hz–2 kHz 的 a、b。官方公報 Staatscourant 2012, 11810。不是台灣實測。見 docs/PHYSICS.md 第 14 節。
pub const RAIL_A: [f64; 5] = [62.0, 53.0, 57.0, 37.0, 36.0];
pub const RAIL_B: [f64; 5] = [7.0, 18.0, 18.0, 31.0, 30.0];
/// 這組係數適用的車速；上限是第 7 類的最高速。
pub const RAIL_SPEEDS: (f64, f64) = (40.0, 100.0);
/// 畫面上最慢可以選 30 km/h，低於適用範圍，是外插，畫面會註明。
const RAIL_EXTRAPOLATE_FROM: f64 = 30.0;

/// a + b·log10(v)，這組數字本身已經是 A 加權。車流量那一項（10·log10 Q）前後相減會消掉，沒有放。
pub fn rail_emission(kmh: f64) -> Option<[f64; 5]> {
    if !(RAIL_EXTRAPOLATE_FROM..=RAIL_SPEEDS.1).contains(&kmh) {
        return None;
    }
    Some(std::array::from_fn(|band| {
        RAIL_A[band] + RAIL_B[band] * kmh.log10()
    }))
}
