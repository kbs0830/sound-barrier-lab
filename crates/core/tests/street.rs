//! 街道剖面的結果：頻帶換算、單調性。格距 1/40 m（和瀏覽器的 WASM 版相同）。

use sbl_core::CFL;
use sbl_core::bands::level_a;
use sbl_core::fdtd::{Config, Edges, PML_CELLS, Sim};
use sbl_core::scenario::{DX, PEAK_HZ};
use sbl_core::shot::Shot;
use sbl_core::street::{Road, Shape, Site, Street};
use std::sync::OnceLock;

const COARSE: f64 = 1.0 / 40.0;

/// 直立牆 0、3、5 m 在三個接收點的傳遞量，只算一次。
fn walls() -> &'static [[[f64; 5]; 3]; 3] {
    static CACHE: OnceLock<[[[f64; 5]; 3]; 3]> = OnceLock::new();
    CACHE.get_or_init(|| {
        std::thread::scope(|s| {
            [0.0, 3.0, 5.0]
                .map(|height| {
                    s.spawn(move || {
                        let shape = if height == 0.0 {
                            Shape::None
                        } else {
                            Shape::Vertical
                        };
                        let street = Street {
                            shape,
                            height,
                            absorptive: false,
                            road: Road::Dense,
                            site: Site::Ground,
                        };
                        let mut shot = street.shot(COARSE).unwrap();
                        shot.advance(usize::MAX);
                        std::array::from_fn(|r| shot.transfers(r))
                    })
                })
                .map(|h| h.join().unwrap())
        })
    })
}

/// 自由場線聲源在 2、4、8 m 應該是 −3.01、−6.02、−9.03 dB，每個頻帶都一樣。
/// 聲源與接收點放在格子正中央；放在格線交點時，雙線性內插會讓 2 kHz 少約 0.5 dB
/// （有設施與沒有設施都一樣少，相減之後抵消）。
#[test]
fn transfer_is_calibrated_to_one_metre() {
    let half = DX / 2.0;
    let sim: Sim = Sim::new(Config {
        dx: DX,
        x0: -1.5,
        x1: 9.5,
        y0: -3.0,
        y1: 3.0,
        cfl: CFL,
        edges: Edges::ABSORBING,
        pml_cells: PML_CELLS,
    })
    .unwrap();
    let receivers = [2.0, 4.0, 8.0].map(|d| (d + half, half));
    let mut shot = Shot::new(sim, (half, half), &receivers, 2567, PEAK_HZ).unwrap();
    shot.advance(usize::MAX);
    for (r, want) in [-3.01, -6.02, -9.03].into_iter().enumerate() {
        let got = shot.transfers(r);
        println!("{want}: {got:.3?}");
        assert!(
            got.iter().all(|v| (v - want).abs() < 0.15),
            "{want} {got:?}"
        );
    }
}

/// 牆高 0 → 3 → 5 m：三個樓層在兩種牆高都在聲影區，dB(A) 要一路變小。
#[test]
fn taller_walls_are_quieter_in_the_shadow() {
    for (r, floor) in ["一樓", "二樓", "三樓"].iter().enumerate() {
        println!("{floor}：{:.1?}", walls().map(|w| w[r]));
        for speed in [30.0, 50.0, 70.0] {
            for heavy in [0.0, 0.1, 0.3, 1.0] {
                let l = walls().map(|w| level_a(&w[r], speed, heavy).unwrap());
                println!("  {speed} km/h 大車 {heavy}：{l:.2?}");
                assert!(l[1] < l[0] && l[2] < l[1], "{floor} {speed} {heavy} {l:?}");
            }
        }
    }
}

/// 車速 70 → 50 → 30 km/h（車流量固定）：dB(A) 要一路變小。
#[test]
fn slower_traffic_is_quieter() {
    for (h, height) in [0, 3, 5].iter().enumerate() {
        for r in 0..3 {
            for heavy in [0.0, 0.1, 0.3, 1.0] {
                let l = [70.0, 50.0, 30.0].map(|v| level_a(&walls()[h][r], v, heavy).unwrap());
                println!("牆 {height} m、樓層 {}、大車 {heavy}：{l:.2?}", r + 1);
                assert!(l[1] < l[0] && l[2] < l[1], "{height} {r} {heavy} {l:?}");
            }
        }
    }
}

/// 高架：聲源在橋面上、五個接收點，牆讓每一層都變小聲；植物與土堤不能放在橋面上。
#[test]
fn elevated_road_reaches_five_floors() {
    let street = |shape, height| Street {
        shape,
        height,
        absorptive: false,
        road: Road::Dense,
        site: Site::Elevated,
    };
    let run = |s: Street| {
        let mut shot = s.shot(0.1).unwrap();
        shot.advance(usize::MAX);
        assert_eq!(shot.probes.len(), 5);
        [0, 1, 2, 3, 4].map(|r| level_a(&shot.transfers(r), 70.0, 0.1).unwrap())
    };
    let (low, high) = (
        run(street(Shape::Vertical, 1.0)),
        run(street(Shape::TTop, 3.0)),
    );
    println!("{low:.1?} {high:.1?}");
    assert!(low.iter().zip(&high).all(|(a, b)| b < a));
    let deck = street(Shape::Vertical, 1.0);
    // 橋面板、橋下的空氣、牆、地面
    assert_eq!(deck.material(-3.0, 6.9), 1);
    assert_eq!(deck.material(-3.0, 5.9), 0);
    assert_eq!(deck.material(0.5, 6.9), 0);
    assert_eq!(deck.material(-0.1, 7.9), 1);
    assert_eq!(deck.material(-3.0, -0.01), 1);
    for shape in [Shape::Berm, Shape::Hedge, Shape::BermArc, Shape::Trees] {
        assert!(street(shape, shape.heights().0).shot(0.1).is_err());
    }
}

/// 推進噪音占的比例：低頻、低速、大車多時比較大。
#[test]
fn propulsion_share_is_a_fraction() {
    use sbl_core::traffic::propulsion_share;
    let share = |v, h, b| propulsion_share(v, h, b).unwrap();
    println!("{:.3?}", [0, 1, 2, 3, 4].map(|b| share(50.0, 0.1, b)));
    for b in 0..5 {
        assert!((0.0..=1.0).contains(&share(50.0, 0.1, b)));
        assert!(share(30.0, 0.1, b) > share(90.0, 0.1, b));
    }
    assert!(propulsion_share(50.0, 0.1, 5).is_none());
    assert!(propulsion_share(10.0, 0.1, 0).is_none());
}
