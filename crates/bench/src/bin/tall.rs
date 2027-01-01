//! `cargo run --release -p sbl-bench --bin tall`：十樓（接收點離地 28.5 m）的 Phase 0 檢查。
//! 沒有地面與外牆的剛性屏，FDTD 和精確解比插入損失，印出 Markdown 表貼到 docs/PHYSICS.md 第 13 節。
//! 聲源高度 0.05 m 是道路、0.5 m 是鐵道。牆離聲源 5 m 時十樓看得到聲源；1.2 m 時高牆會擋住視線，兩種都比。

#![forbid(unsafe_code)]

use sbl_core::scenario::{BarrierSetup, FREQS, run_barrier};
use sbl_core::theory::{Geometry, exact_insertion_loss};

const FINE: f64 = 1.0 / 70.0;
const COARSE: f64 = 1.0 / 40.0;

fn main() {
    // （聲源高, 牆高, 牆離聲源）
    let screens = [
        (0.05, 3.0, 5.0),
        (0.05, 6.0, 5.0),
        (0.5, 3.0, 5.0),
        (0.5, 6.0, 5.0),
        (0.05, 3.0, 1.2),
        (0.05, 6.0, 1.2),
        (0.5, 6.0, 1.2),
    ];
    let cases: Vec<(f64, f64, f64, f64)> = [FINE, COARSE]
        .into_iter()
        .flat_map(|dx| screens.map(|(s, h, d)| (dx, s, h, d)))
        .collect();
    let rows: Vec<_> = std::thread::scope(|scope| {
        let handles: Vec<_> = cases
            .iter()
            .map(|&(dx, source, height, distance)| {
                scope.spawn(move || {
                    let geometry = Geometry {
                        height,
                        source: (-distance, source),
                        // 聲源到接收點的水平距離固定 14 m
                        receiver: (14.0 - distance, 28.5),
                    };
                    let run = run_barrier(BarrierSetup::new(geometry, dx)).expect("場景");
                    FREQS.map(|f| {
                        let exact = exact_insertion_loss(&geometry, f).expect("理論");
                        (exact, run.insertion_loss(f) - exact)
                    })
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("執行緒"))
            .collect()
    });
    println!(
        "| 格距 | 聲源高 | 牆高 | 牆離聲源 | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|---|---|---|"
    );
    for ((dx, source, height, distance), row) in cases.iter().zip(&rows) {
        let cells = row
            .map(|(exact, error)| format!("{exact:+.2}（{error:+.2}）"))
            .join(" | ");
        println!(
            "| 1/{:.0} m | {source} m | {height} m | {distance} m | {cells} |",
            1.0 / dx
        );
    }
}
