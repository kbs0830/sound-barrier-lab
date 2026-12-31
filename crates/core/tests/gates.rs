//! docs/PHYSICS.md 第 1 節的門檻。斷言值就是門檻，不可放寬。

use sbl_core::fdtd::{Config, Edges, PML_CELLS, Sim};
use sbl_core::scenario::*;
use sbl_core::{CFL_LIMIT, Error};
use std::sync::OnceLock;

/// 每個牆高只模擬一次，C1、C2 共用。
fn cells(i: usize) -> &'static [Cell] {
    static CACHE: [OnceLock<Vec<Cell>>; 3] = [OnceLock::new(), OnceLock::new(), OnceLock::new()];
    CACHE[i].get_or_init(|| gate_c(HEIGHTS[i], DX).unwrap().1)
}

fn check_c1(i: usize) {
    for c in cells(i) {
        let diff = c.simulated - c.exact;
        println!(
            "H={} f={} 模擬 {:.2} 精確 {:.2} 差 {diff:+.2}",
            c.height, c.freq, c.simulated, c.exact
        );
        assert!(
            diff.abs() <= LIMIT_C1_DB,
            "H={} f={}: 差 {diff:.2} dB",
            c.height,
            c.freq
        );
    }
}

fn check_c2(i: usize) {
    for c in cells(i) {
        let diff = c.simulated - c.maekawa;
        assert!(
            diff.abs() <= LIMIT_C2_DB,
            "H={} f={}: 差 {diff:.2} dB",
            c.height,
            c.freq
        );
    }
}

#[test]
fn a_cpml_reflection() {
    let a = gate_a(DX).unwrap();
    println!("A: {:.1} dB", a.error_db);
    assert!(a.error_db <= LIMIT_A_DB, "{} dB", a.error_db);
}

/// 反向對照：把吸收邊界換成剛性壁，同一套量法要抓得到回音。
#[test]
fn a_detects_reflection_from_rigid_walls() {
    let a = reflection_error(DX, Edges::RIGID).unwrap();
    println!("A 對照（剛性）：{:.1} dB", a.error_db);
    assert!(a.error_db > -20.0, "{} dB", a.error_db);
}

#[test]
fn b_geometric_spreading() {
    for d in gate_b(DX).unwrap().1 {
        println!(
            "B: {} Hz {}→{} m：{:.2} dB",
            d.freq, d.from, d.to, d.drop_db
        );
        assert!((d.drop_db - B_EXPECTED_DB).abs() <= LIMIT_B_DB, "{d:?}");
    }
}

#[test]
fn c1_height_3() {
    check_c1(0);
}

#[test]
fn c1_height_4() {
    check_c1(1);
}

#[test]
fn c1_height_5() {
    check_c1(2);
}

#[test]
fn c2_maekawa_and_trend() {
    for i in 0..3 {
        check_c2(i);
    }
    let all: Vec<Cell> = (0..3).flat_map(|i| cells(i).iter().copied()).collect();
    assert!(monotonic(&all), "{all:?}");
}

fn check_d(absorbing: bool) {
    let d = gate_d(DX, absorbing).unwrap();
    println!("D（吸收={absorbing}）：能量比 {}", d.ratio);
    assert!(d.finite);
    assert!(d.ratio <= LIMIT_D_RATIO, "{}", d.ratio);
}

#[test]
fn d_stability_rigid() {
    check_d(false);
}

#[test]
fn d_stability_cpml() {
    check_d(true);
}

#[test]
fn cfl_above_limit_is_an_error() {
    let cfg = |cfl| Config {
        dx: DX,
        x0: 0.0,
        x1: 1.0,
        y0: 0.0,
        y1: 1.0,
        cfl,
        edges: Edges::ABSORBING,
        pml_cells: PML_CELLS,
    };
    assert_eq!(
        Sim::<f32>::new(cfg(CFL_LIMIT * 1.001)).err(),
        Some(Error::Cfl)
    );
    assert_eq!(Sim::<f32>::new(cfg(f64::NAN)).err(), Some(Error::Cfl));
    assert!(Sim::<f32>::new(cfg(CFL_LIMIT)).is_ok());
}
