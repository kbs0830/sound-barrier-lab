//! 自己畫的牆：對齊格線、和固定的直立牆一致、範圍檢查、新位置和精確解對照。

use sbl_core::scenario::{BarrierSetup, DX, FREQS, LIMIT_C1_DB, run_barrier};
use sbl_core::street::{Road, SOURCE, Shape, Site, Street, Wall, Walls};
use sbl_core::theory::{Geometry, exact_insertion_loss};

const COARSE: f64 = 1.0 / 40.0;

fn drawn(list: &[(u32, u32)], site: Site) -> Street {
    let mut walls: Walls = [None; 3];
    for (slot, &(at, height)) in walls.iter_mut().zip(list) {
        *slot = Some(Wall { at, height });
    }
    Street {
        shape: Shape::Walls(walls),
        height: 0.0,
        absorptive: true,
        road: Road::Porous,
        site,
    }
}

/// 三個新位置與高度，和精確解比。門檻是 docs/PHYSICS.md 第 1 節的 C1，不放寬。
#[test]
fn new_positions_match_the_exact_solution() {
    let places = [(1.2, 6.0), (3.5, 1.5), (11.5, 5.5)];
    std::thread::scope(|s| {
        for (at, height) in places {
            s.spawn(move || {
                let geometry = Geometry {
                    height,
                    source: (-at, SOURCE.1),
                    receiver: (14.0 - at, 1.5),
                };
                let run = run_barrier(BarrierSetup::new(geometry, DX)).unwrap();
                for f in FREQS {
                    let exact = exact_insertion_loss(&geometry, f).unwrap();
                    let diff = run.insertion_loss(f) - exact;
                    println!(
                        "離聲源 {at} m、高 {height} m、{f} Hz：精確 {exact:.2}，差 {diff:+.2}"
                    );
                    assert!(
                        diff.abs() <= LIMIT_C1_DB,
                        "{at} {height} {f}: {diff:+.2} dB"
                    );
                }
            });
        }
    });
}

/// 同位置、同高度時，每一格的介質都和固定的直立牆相同，所以結果逐位元相同。
#[test]
fn same_place_is_the_same_as_the_fixed_wall() {
    for site in [Site::Ground, Site::Elevated] {
        for dx in [DX, COARSE] {
            for height in [5, 30, 60] {
                let own = drawn(&[(50, height)], site);
                let fixed = Street {
                    shape: Shape::Vertical,
                    height: f64::from(height) / 10.0,
                    ..own
                };
                let (a, b) = (own.shot(dx).unwrap(), fixed.shot(dx).unwrap());
                assert_eq!(a.steps(), b.steps());
                assert!(
                    a.sim.packed_cells() == b.sim.packed_cells(),
                    "{height} {dx}"
                );
            }
        }
    }
    let own = drawn(&[(50, 30)], Site::Ground);
    let fixed = Street {
        shape: Shape::Vertical,
        height: 3.0,
        ..own
    };
    let [a, b] = [own, fixed].map(|s| {
        let mut shot = s.shot(0.1).unwrap();
        shot.advance(usize::MAX);
        shot.traces
    });
    assert!(a.iter().any(|&p| p != 0.0));
    assert_eq!(a, b);
}

/// 每個 0.1 m 的位置與高度，在兩種格距都剛好是整數格：沒有被四捨五入。
#[test]
fn every_step_lands_on_the_grid() {
    for (dx, per_step) in [(DX, 7), (COARSE, 4)] {
        for (at, height) in (12..=120).zip((5..=60).cycle()) {
            let sim = drawn(&[(at, height)], Site::Ground).shot(dx).unwrap().sim;
            let wall = |i: usize, j: usize| {
                let (x, y) = sim.center(i, j);
                y > 0.0 && x < 10.0 && drawn(&[(at, height)], Site::Ground).material(x, y) != 0
            };
            let first = ((SOURCE.0 + f64::from(at) / 10.0 - 0.2 - sim.center(0, 0).0) / dx).ceil();
            let row = (0..sim.nx).filter(|&i| wall(i, 2)).collect::<Vec<_>>();
            assert_eq!(row.len(), 2 * per_step, "{at} {dx}");
            assert_eq!(row[0], first as usize, "{at} {dx}");
            let column = (0..sim.ny).filter(|&j| wall(row[0], j)).count();
            assert_eq!(column, height as usize * per_step, "{height} {dx}");
        }
    }
}

#[test]
fn rejects_what_cannot_be_computed() {
    let ok = |list: &[(u32, u32)], site| drawn(list, site).shot(0.1).is_ok();
    assert!(ok(&[(12, 5), (19, 60), (120, 30)], Site::Ground));
    assert!(ok(&[(12, 5), (50, 60)], Site::Elevated));
    for (list, site) in [
        // 沒有牆、壓到聲源、碰到接收點、太矮、太高、兩段太近、超出橋面
        (&[][..], Site::Ground),
        (&[(11, 30)], Site::Ground),
        (&[(121, 30)], Site::Ground),
        (&[(50, 4)], Site::Ground),
        (&[(50, 61)], Site::Ground),
        (&[(50, 30), (56, 30)], Site::Ground),
        (&[(51, 30)], Site::Elevated),
    ] {
        assert!(!ok(list, site), "{list:?}");
    }
}
