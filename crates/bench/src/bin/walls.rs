//! `cargo run --release -p sbl-bench --bin walls`：自己畫的牆能放多近，貼到 docs/PHYSICS.md 第 12 節。
//! 先印新位置和精確解的差，再印兩段以上的牆在不同格距、紀錄長度下差多少。

#![forbid(unsafe_code)]

use sbl_core::bands::level_a;
use sbl_core::scenario::{BarrierSetup, FREQS, run_barrier};
use sbl_core::street::{PATH, Road, SOURCE, Shape, Site, Street, Wall, Walls};
use sbl_core::theory::{Geometry, exact_insertion_loss};
use std::sync::Mutex;

const FINE: f64 = 1.0 / 70.0;
const COARSE: f64 = 1.0 / 40.0;

/// 最多 7 個執行緒，結果照輸入的順序。
fn run_all<J: Copy + Sync, T: Send>(jobs: &[J], work: impl Fn(J) -> T + Sync) -> Vec<T> {
    let queue = Mutex::new(jobs.iter().enumerate());
    let out = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for _ in 0..7 {
            s.spawn(|| {
                loop {
                    let Some((i, &job)) = queue.lock().expect("鎖").next() else {
                        break;
                    };
                    let result = work(job);
                    out.lock().expect("鎖").push((i, result));
                }
            });
        }
    });
    let mut out = out.into_inner().expect("鎖");
    out.sort_by_key(|(i, _)| *i);
    out.into_iter().map(|(_, result)| result).collect()
}

fn street(list: &[(u32, u32)], site: Site) -> Street {
    let mut walls: Walls = [None; 3];
    for (slot, &(at, height)) in walls.iter_mut().zip(list) {
        *slot = Some(Wall { at, height });
    }
    Street {
        shape: Shape::Walls(walls),
        height: 0.0,
        absorptive: false,
        road: Road::Dense,
        site,
    }
}

fn main() {
    // 牆離聲源、牆高（m）；接收點離聲源 14 m
    let places = [
        (1.2, 0.5),
        (1.2, 3.0),
        (1.2, 6.0),
        (2.0, 2.0),
        (3.5, 1.5),
        (8.0, 4.0),
        (11.5, 5.5),
        (12.0, 0.5),
        (12.0, 3.0),
        (12.0, 6.0),
    ];
    let checks: Vec<(f64, f64, f64, f64)> = places
        .iter()
        .flat_map(|&(at, height)| {
            [FINE, COARSE]
                .into_iter()
                .flat_map(move |dx| [1.5, 7.5].map(|y| (at, height, dx, y)))
        })
        .collect();
    let errors = run_all(&checks, |(at, height, dx, y)| {
        let geometry = Geometry {
            height,
            source: (-at, SOURCE.1),
            receiver: (14.0 - at, y),
        };
        let run = run_barrier(BarrierSetup::new(geometry, dx)).expect("場景");
        FREQS.map(|f| run.insertion_loss(f) - exact_insertion_loss(&geometry, f).expect("理論"))
    });
    println!(
        "| 牆離聲源 | 牆高 | 接收點離地 | 格距 | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|---|---|---|"
    );
    for ((at, height, dx, y), e) in checks.iter().zip(&errors) {
        let cells = e.map(|v| format!("{v:+.2}")).join(" | ");
        println!(
            "| {at} m | {height} m | {y} m | 1/{:.0} m | {cells} |",
            1.0 / dx
        );
    }

    let scenes: [(&[(u32, u32)], Site); 10] = [
        (&[(12, 30)], Site::Ground),
        (&[(120, 30)], Site::Ground),
        (&[(120, 50)], Site::Ground),
        (&[(50, 30), (57, 30)], Site::Ground),
        (&[(50, 30), (60, 30)], Site::Ground),
        (&[(50, 30), (70, 30)], Site::Ground),
        (&[(12, 30), (120, 30)], Site::Ground),
        (&[(35, 20), (50, 35), (80, 50)], Site::Ground),
        (&[(12, 60), (70, 60), (120, 60)], Site::Ground),
        (&[(12, 10), (31, 20), (50, 30)], Site::Elevated),
    ];
    let settings = [(FINE, 1.0), (COARSE, 1.0), (COARSE, 2.0)];
    let jobs: Vec<_> = scenes
        .iter()
        .flat_map(|&s| settings.map(|(dx, longer)| (s, dx, longer)))
        .collect();
    let levels = run_all(&jobs, |((list, site), dx, longer)| {
        let mut shot = street(list, site)
            .shot_with_path(dx, PATH * longer)
            .expect("場景參數");
        shot.advance(usize::MAX);
        (0..shot.probes.len())
            .map(|r| level_a(&shot.transfers(r), 50.0, 0.1).expect("車速"))
            .collect::<Vec<_>>()
    });
    println!(
        "\n| 牆（離聲源×高，m） | 位置 | 1/70 m 的 dB(A)，一樓起 | 1/40 m 差多少 | 1/40 m 紀錄加倍再差多少 |\n|---|---|---|---|---|"
    );
    for ((list, site), rows) in scenes.iter().zip(levels.chunks(3)) {
        let name: Vec<String> = list
            .iter()
            .map(|&(at, h)| format!("{}×{}", f64::from(at) / 10.0, f64::from(h) / 10.0))
            .collect();
        let minus = |a: &[f64], b: &[f64]| -> String {
            let d: Vec<String> = a
                .iter()
                .zip(b)
                .map(|(a, b)| format!("{:+.2}", a - b))
                .collect();
            d.join("／")
        };
        let fine: Vec<String> = rows[0].iter().map(|v| format!("{v:.1}")).collect();
        println!(
            "| {} | {} | {} | {} | {} |",
            name.join("、"),
            if *site == Site::Ground {
                "地面"
            } else {
                "高架"
            },
            fine.join("／"),
            minus(&rows[1], &rows[0]),
            minus(&rows[2], &rows[1])
        );
    }
}
