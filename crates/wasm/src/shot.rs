//! 「目前這一次模擬」的匯出：建場景、給 GPU 要上傳的資料、在 CPU 上跑、從接收紀錄算結果。
//!
//! WebGPU 路線：載入場景 → 讀出緩衝區上傳 → 在 GPU 跑 → 把接收紀錄寫回 `traces` → 用同一套函式算結果。
//! CPU 路線：載入場景 → `sbl_advance` 分段跑 → 算結果。

use sbl_core::fdtd::{Edges, Sim};
use sbl_core::scenario::{
    A_HALF, A_TIME, BarrierSetup, D_STEPS, DX, PEAK_HZ, a_reference_half, barrier_shot, geometry,
    pulse_sim, random_sim, spreading_shot,
};
use sbl_core::shot::Shot;
use sbl_core::street::{Road, Shape, Site, Street, View, Wall};
use sbl_core::traffic::{A_WEIGHT, emission, propulsion_share, rail_emission};
use sbl_core::{C, CFL, Error};
use std::cell::RefCell;

struct Loaded {
    shot: Shot,
    cells: Vec<u32>,
    table: Vec<f32>,
    probes: Vec<u32>,
}

thread_local! {
    static CURRENT: RefCell<Option<Loaded>> = const { RefCell::new(None) };
}

fn load(shot: Result<Shot, Error>) -> u32 {
    CURRENT.with_borrow_mut(|current| {
        *current = shot.ok().map(|shot| Loaded {
            cells: shot.sim.packed_cells(),
            table: shot.sim.packed_table(),
            probes: shot.packed_probes(),
            shot,
        });
        u32::from(current.is_some())
    })
}

fn with<R>(default: R, f: impl FnOnce(&mut Loaded) -> R) -> R {
    CURRENT.with_borrow_mut(|current| current.as_mut().map_or(default, f))
}

/// 沒有聲源、只有初始場的模擬（門檻 A、D）。
fn quiet(sim: Result<Sim, Error>, steps: usize) -> Result<Shot, Error> {
    let mut shot = Shot::new(sim?, (0.0, 1.0), &[(0.5, 1.0)], steps, PEAK_HZ)?;
    shot.wave.fill(0.0);
    Ok(shot)
}

/// 門檻 C 的場景（牆高 1–6 m、其餘幾何固定）。wall = 0 是沒有牆的對照。成功回 1。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_load_screen(height: f64, dx: f64, wall: u32) -> u32 {
    let ok = (1.0..=6.0).contains(&height) && (1.0 / 80.0..=0.1).contains(&dx);
    if !ok {
        return load(Err(Error::OutOfRange));
    }
    load(barrier_shot(
        BarrierSetup::new(geometry(height), dx),
        wall != 0,
    ))
}

/// 其他門檻的場景。0：B；1：A 的試驗場；2：A 的參考場；3：D 剛性；4：D 吸收邊界。成功回 1。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_load_gate(kind: u32) -> u32 {
    let a_steps = (A_TIME * C / (CFL * DX)).ceil() as usize;
    load(match kind {
        0 => spreading_shot(DX),
        1 => quiet(pulse_sim(DX, A_HALF, Edges::ABSORBING), a_steps),
        2 => quiet(pulse_sim(DX, a_reference_half(), Edges::RIGID), a_steps),
        3 => quiet(random_sim(DX, false), D_STEPS),
        4 => quiet(random_sim(DX, true), D_STEPS),
        _ => Err(Error::OutOfRange),
    })
}

/// `view` 的位元：1 鐵道聲源、2 十樓接收點。
fn view(bits: u32) -> View {
    View {
        rail: bits & 1 != 0,
        tenth: bits & 2 != 0,
    }
}

/// 街道剖面。shape 依 `Shape::ALL` 的順序；road：0 密級配、1 多孔隙；elevated：0 地面道路、1 高架。
/// bits 見 `view`。成功回 1。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_load_street(
    shape: u32,
    height: f64,
    absorptive: u32,
    road: u32,
    elevated: u32,
    bits: u32,
    dx: f64,
) -> u32 {
    let Some(&shape) = Shape::ALL.get(shape as usize) else {
        return load(Err(Error::OutOfRange));
    };
    load(street(shape, height, absorptive, road, elevated).shot_view(dx, view(bits)))
}

fn street(shape: Shape, height: f64, absorptive: u32, road: u32, elevated: u32) -> Street {
    Street {
        shape,
        height,
        absorptive: absorptive != 0,
        road: if road == 0 { Road::Dense } else { Road::Porous },
        site: if elevated == 0 {
            Site::Ground
        } else {
            Site::Elevated
        },
    }
}

/// 自己畫的直立牆，最多三段。at 是靠建築那一面離聲源多遠、h 是高度，單位 0.1 m；h = 0 表示沒有這一段。
/// 其他參數和 `sbl_load_street` 相同。成功回 1。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_load_walls(
    at1: u32,
    h1: u32,
    at2: u32,
    h2: u32,
    at3: u32,
    h3: u32,
    absorptive: u32,
    road: u32,
    elevated: u32,
    bits: u32,
    dx: f64,
) -> u32 {
    let walls = [(at1, h1), (at2, h2), (at3, h3)]
        .map(|(at, height)| (height > 0).then_some(Wall { at, height }));
    load(street(Shape::Walls(walls), 0.0, absorptive, road, elevated).shot_view(dx, view(bits)))
}

/// 場景的數字。0 nx、1 ny、2 步數、3 接收點數、4 dt、5 dx、6 與 7 是速度與聲壓的更新係數。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_info(which: u32) -> f64 {
    with(f64::NAN, |l| {
        let sim = &l.shot.sim;
        match which {
            0 => sim.nx as f64,
            1 => sim.ny as f64,
            2 => l.shot.steps() as f64,
            3 => l.shot.probes.len() as f64,
            4 => sim.dt,
            5 => sim.dx,
            6 => sim.coefficients().0,
            7 => sim.coefficients().1,
            _ => f64::NAN,
        }
    })
}

/// 緩衝區（位址, 元素個數）；每個元素都是 4 位元組。
fn buffer(l: &mut Loaded, which: u32) -> (usize, usize) {
    fn of<T>(v: &mut [T]) -> (usize, usize) {
        (v.as_mut_ptr() as usize, v.len())
    }
    match which {
        0 => of(&mut l.shot.sim.p),
        1 => of(&mut l.shot.sim.vx),
        2 => of(&mut l.shot.sim.vy),
        3 => of(&mut l.shot.traces),
        4 => of(&mut l.cells),
        5 => of(&mut l.table),
        6 => of(&mut l.probes),
        7 => of(&mut l.shot.wave),
        _ => (0, 0),
    }
}

/// 緩衝區位址：0 p、1 vx、2 vy、3 接收紀錄、4 格子代碼、5 係數表、6 聲源與接收點、7 聲源波形。
/// 重新載入場景之後，舊的位址就失效。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_ptr(which: u32) -> u32 {
    with(0, |l| buffer(l, which).0 as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn sbl_len(which: u32) -> u32 {
    with(0, |l| buffer(l, which).1 as u32)
}

/// 在 CPU 上最多再跑 n 步，回傳累計步數。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_advance(n: u32) -> u32 {
    with(0, |l| l.shot.advance(n as usize) as u32)
}

/// 接收紀錄在單一頻率的聲壓級（dB，基準任意）。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_level(receiver: u32, freq: f64) -> f64 {
    with(f64::NAN, |l| {
        if (receiver as usize) < l.shot.probes.len() {
            l.shot.level(receiver as usize, freq)
        } else {
            f64::NAN
        }
    })
}

/// 接收點在一個八度音程（0 到 4：125 Hz 到 2 kHz）的聲壓級，相對於自由場 1 m（dB）。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_transfer(receiver: u32, band: u32) -> f64 {
    with(f64::NAN, |l| {
        if (receiver as usize) < l.shot.probes.len() && band < 5 {
            l.shot.transfer(receiver as usize, band as usize)
        } else {
            f64::NAN
        }
    })
}

/// 每公尺車道的聲功率級，已加 A 加權（dB）。車速 20–130 km/h、大車比例 0–1，超出範圍回 NaN。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_emission(kmh: f64, heavy: f64, band: u32) -> f64 {
    let band = band as usize;
    match (emission(kmh, heavy), A_WEIGHT.get(band)) {
        (Some(levels), Some(weight)) => levels[band] + weight,
        _ => f64::NAN,
    }
}

/// 鐵道車輛的 A 加權聲級（dB，基準任意）。車速 30–100 km/h，超出範圍回 NaN。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_rail_emission(kmh: f64, band: u32) -> f64 {
    rail_emission(kmh)
        .and_then(|levels| levels.get(band as usize).copied())
        .unwrap_or(f64::NAN)
}

/// 推進噪音占這個頻帶能量的比例（0 到 1）；超出範圍回 NaN。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_propulsion_share(kmh: f64, heavy: f64, band: u32) -> f64 {
    propulsion_share(kmh, heavy, band as usize).unwrap_or(f64::NAN)
}

/// 門檻 D 用的離散能量。
#[unsafe(no_mangle)]
pub extern "C" fn sbl_energy() -> f64 {
    with(f64::NAN, |l| l.shot.sim.energy())
}
