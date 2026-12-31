//! 介質：模擬出來的吸音與衰減要等於公式，而且長時間不發散。

use sbl_core::fdtd::{Config, Edges, Medium, PML_CELLS, Sim, dft};
use sbl_core::materials::*;
use sbl_core::street::{Road, Shape, Site, Street};
use sbl_core::{C, CFL};

const DX: f64 = 1.0 / 70.0;
const BANDS: [f64; 5] = [125.0, 250.0, 500.0, 1000.0, 2000.0];

/// 三格寬、兩側剛性的管子，等於垂直入射的平面波。y < 0 是 `floor`，y 在 leaves 範圍內是 `fill`。
/// 回傳高度 `at` 的紀錄。
fn tube(
    floor: Option<Medium>,
    fill: Option<(Medium, f64, f64)>,
    start: f64,
    at: f64,
    len: f64,
) -> Vec<f32> {
    let mut sim: Sim = Sim::new(Config {
        dx: DX,
        x0: 0.0,
        x1: 3.0 * DX,
        y0: -2.0 * DX,
        y1: 30.0,
        cfl: CFL,
        edges: Edges {
            top: true,
            ..Edges::RIGID
        },
        pml_cells: PML_CELLS,
    })
    .unwrap();
    let solid = floor.unwrap_or_else(|| Surface::flat(1e-9).medium(sim.dt, DX));
    let leaves = fill.map_or(solid, |f| f.0);
    let cells: Vec<u8> = (0..sim.nx * sim.ny)
        .map(|k| {
            let y = sim.center(0, k / sim.nx).1;
            match fill {
                _ if y < 0.0 => 1,
                Some((_, lo, hi)) if y > lo && y < hi => 2,
                _ => 0,
            }
        })
        .collect();
    sim.set_media(&[solid, leaves], &cells).unwrap();
    // 初始壓力脈衝：一半往上、一半往下
    let width = 0.06;
    for k in 0..sim.p.len() {
        let u = (sim.center(0, k / sim.nx).1 - start) / width;
        sim.p[k] = (-u * u).exp() as f32;
    }
    let probe = sim.probe(1.5 * DX, at).unwrap();
    let steps = (len / C / sim.dt) as usize;
    (0..steps)
        .map(|_| {
            sim.step();
            sim.sample(&probe)
        })
        .collect()
}

fn energy_at(trace: &[f32], dt: f64, freq: f64) -> f64 {
    let (re, im) = dft(trace, dt, freq);
    re * re + im * im
}

/// 反射能量：接收點在脈衝上方，先收到直達波、再收到地面反射，用時間切開。
fn simulated_absorption(surface: Surface, freq: f64) -> f64 {
    let dt = CFL * DX / C;
    let trace = tube(Some(surface.medium(dt, DX)), None, 8.0, 10.0, 30.0);
    // 直達波 2 m；反射波 18 m
    let cut = (10.0 / C / dt) as usize;
    let direct = energy_at(&trace[..cut], dt, freq);
    1.0 - energy_at(&trace[cut..], dt, freq) / direct
}

#[test]
fn surfaces_absorb_what_the_formula_says() {
    for (name, surface) in [
        ("硬表面", Surface::porous_ground(SIGMA_HARD)),
        ("多孔隙瀝青", Surface::porous_asphalt()),
        ("吸音牆面", Surface::flat(ABSORBER_ALPHA)),
        ("草地", Surface::porous_ground(SIGMA_GRASS)),
    ] {
        for freq in BANDS {
            let (got, want) = (
                simulated_absorption(surface, freq),
                surface.absorption(freq),
            );
            println!("{name} {freq} Hz：模擬 {got:.3}、公式 {want:.3}");
            assert!((got - want).abs() < 0.02, "{name} {freq} Hz：{got} {want}");
        }
    }
}

#[test]
fn ground_fit_is_close_to_delany_bazley() {
    for (sigma, limit) in [(SIGMA_HARD, 0.02), (SIGMA_GRASS, 0.12)] {
        let fit = Surface::porous_ground(sigma);
        for freq in BANDS {
            let (re, im) = delany_bazley(sigma, freq);
            let want = 4.0 * re / ((1.0 + re).powi(2) + im * im);
            let got = fit.absorption(freq);
            println!("σ={sigma} {freq} Hz：配適 {got:.3}、Delany–Bazley {want:.3}");
            assert!((got - want).abs() < limit, "{sigma} {freq}: {got} {want}");
        }
    }
}

#[test]
fn porous_asphalt_peaks_where_it_was_measured() {
    let pac = Surface::porous_asphalt();
    assert!((pac.absorption(PAC_PEAK_HZ) - PAC_PEAK_ALPHA).abs() < 1e-9);
    let peak = (100..3000)
        .map(f64::from)
        .max_by(|a, b| pac.absorption(*a).total_cmp(&pac.absorption(*b)))
        .unwrap();
    assert!((peak - PAC_PEAK_HZ).abs() <= 1.0, "{peak}");
}

#[test]
fn leaves_attenuate_like_iso_9613() {
    let leaves = Foliage::iso9613();
    let dt = CFL * DX / C;
    let clear = tube(None, None, 2.0, 27.0, 26.5);
    let dense = tube(
        None,
        Some((leaves.medium(dt, DX), 4.0, 24.0)),
        2.0,
        27.0,
        26.5,
    );
    for (freq, want) in FOLIAGE {
        let db = 10.0 * (energy_at(&clear, dt, freq) / energy_at(&dense, dt, freq)).log10() / 20.0;
        println!(
            "枝葉 {freq} Hz：模擬 {db:.4}、公式 {:.4}、表 {want} dB/m",
            leaves.db_per_metre(freq)
        );
        assert!((db - want).abs() < 0.006, "{freq} Hz：{db} {want}");
    }
}

/// 門檻 D 的做法套到每一種設施：不規則初始場跑 10,000 步，能量不可以變大。
#[test]
fn every_street_is_stable() {
    for shape in Shape::ALL {
        let street = Street {
            shape,
            height: shape.heights().1.min(3.0).max(shape.heights().0),
            absorptive: true,
            road: Road::Porous,
            site: Site::Ground,
        };
        let mut sim = street.shot(0.1).unwrap().sim;
        let mut seed = 0x2545_f491_u32;
        for p in &mut sim.p {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            *p = (f64::from(seed) / f64::from(u32::MAX) * 2.0 - 1.0) as f32;
        }
        sim.step();
        let all = (0, 0, sim.nx, sim.ny);
        let start = sim.region_energy(all, None);
        for _ in 0..10_000 {
            sim.step();
        }
        let ratio = sim.region_energy(all, None) / start;
        println!("{shape:?}：能量比 {ratio:.4}");
        assert!(ratio.is_finite() && ratio <= 1.01, "{shape:?} {ratio}");
    }
}

/// 反向對照：設施真的有畫進網格，接收點與聲源不會被埋住。
#[test]
fn shapes_are_where_they_should_be() {
    let street = |shape, height| Street {
        shape,
        height,
        absorptive: false,
        road: Road::Dense,
        site: Site::Ground,
    };
    assert_eq!(street(Shape::Vertical, 3.0).material(-0.1, 2.9), 1);
    assert_eq!(street(Shape::Vertical, 3.0).material(-0.1, 3.1), 0);
    assert_eq!(street(Shape::TTop, 3.0).material(-0.5, 2.9), 1);
    assert_eq!(street(Shape::TTop, 3.0).material(-0.5, 2.7), 0);
    assert_eq!(street(Shape::YTop, 3.0).material(-0.1 - 0.45, 2.95), 1);
    assert_eq!(street(Shape::YTop, 3.0).material(-0.1, 2.95), 0);
    assert_eq!(street(Shape::Arc, 3.0).material(-1.4, 2.9), 1);
    assert_eq!(street(Shape::Arc, 3.0).material(-0.1, 1.0), 1);
    assert_eq!(street(Shape::Berm, 1.5).material(-2.0, 0.3), 4);
    assert_eq!(street(Shape::Hedge, 1.5).material(0.0, 1.0), 5);
    assert_eq!(street(Shape::BermArc, 4.5).material(-2.0, 0.3), 4);
    assert_eq!(street(Shape::BermArc, 4.5).material(-0.1, 2.0), 1);
    assert_eq!(street(Shape::BermArc, 4.5).material(-1.4, 4.4), 1);
    assert_eq!(street(Shape::BermArc, 4.5).material(-1.0, 2.0), 0);
    assert_eq!(street(Shape::Trees, 5.0).material(1.0, 4.0), 5);
    assert_eq!(street(Shape::Trees, 5.0).material(0.0, 1.9), 0);
    for shape in Shape::ALL {
        let s = street(shape, shape.heights().1);
        for (x, y) in sbl_core::street::RECEIVERS
            .into_iter()
            .chain([sbl_core::street::SOURCE])
        {
            assert_eq!(s.material(x, y), 0, "{shape:?}");
        }
    }
    assert!(street(Shape::Berm, 3.0).shot(0.1).is_err());
    assert!(street(Shape::Vertical, f64::NAN).shot(0.1).is_err());
}
