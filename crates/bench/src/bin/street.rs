//! `cargo run --release -p sbl-bench --bin street`：街道剖面的附表（Markdown），貼到 docs/PHYSICS.md 第 8 節。

#![forbid(unsafe_code)]

use sbl_core::bands::level_a;
use sbl_core::street::{PATH, Road, Shape, Site, Street};
use std::sync::Mutex;

type Transfers = [[f64; 5]; 3];
type Job = (Street, f64, f64);

const FLOORS: [&str; 3] = ["一樓 1.5 m", "二樓 4.5 m", "三樓 7.5 m"];

fn run((street, dx, path): Job) -> Transfers {
    let mut shot = street.shot_with_path(dx, path).expect("場景參數");
    shot.advance(usize::MAX);
    std::array::from_fn(|r| shot.transfers(r))
}

/// 最多 4 個執行緒，結果照 jobs 的順序。
fn run_all(jobs: &[Job]) -> Vec<Transfers> {
    let queue = Mutex::new(jobs.iter().enumerate());
    let out = Mutex::new(vec![[[0.0; 5]; 3]; jobs.len()]);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                loop {
                    let Some((i, &job)) = queue.lock().expect("鎖").next() else {
                        break;
                    };
                    let result = run(job);
                    out.lock().expect("鎖")[i] = result;
                }
            });
        }
    });
    out.into_inner().expect("鎖")
}

fn street(shape: Shape, height: f64, absorptive: bool, road: Road) -> Street {
    Street {
        shape,
        height,
        absorptive,
        road,
        site: Site::Ground,
    }
}

/// 一列：五個頻帶的相對衰減，加上 50 km/h、大車 10% 的 dB(A) 差。
fn row(base: &[f64; 5], t: &[f64; 5]) -> String {
    let bands: String = (0..5)
        .map(|b| format!(" {:.1} |", base[b] - t[b]))
        .collect();
    let a = |t| level_a(t, 50.0, 0.1).expect("車速");
    format!("{bands} {:.1} |", a(base) - a(t))
}

fn main() {
    let dx = 1.0 / 70.0;
    let cases = [
        (
            "直立牆 3 m",
            street(Shape::Vertical, 3.0, false, Road::Dense),
        ),
        (
            "直立牆 3 m，吸音",
            street(Shape::Vertical, 3.0, true, Road::Dense),
        ),
        ("T 型頂 3 m", street(Shape::TTop, 3.0, false, Road::Dense)),
        ("Y 型頂 3 m", street(Shape::YTop, 3.0, false, Road::Dense)),
        ("弧形 3 m", street(Shape::Arc, 3.0, false, Road::Dense)),
        (
            "直立牆 5 m",
            street(Shape::Vertical, 5.0, false, Road::Dense),
        ),
        ("土堤 1.5 m", street(Shape::Berm, 1.5, false, Road::Dense)),
        (
            "直立牆 1.5 m",
            street(Shape::Vertical, 1.5, false, Road::Dense),
        ),
        ("綠籬 1.5 m", street(Shape::Hedge, 1.5, false, Road::Dense)),
        ("只換 PAC", street(Shape::None, 0.0, false, Road::Porous)),
        (
            "直立牆 3 m＋PAC",
            street(Shape::Vertical, 3.0, false, Road::Porous),
        ),
    ];
    let wall = cases[0].1;
    let mut jobs: Vec<Job> = vec![(Street::BASELINE, dx, PATH)];
    jobs.extend(cases.iter().map(|c| (c.1, dx, PATH)));
    // 收斂：紀錄加長一倍、格距換成 WASM 版的 1/40 m
    let extra = jobs.len();
    for (d, path) in [(1.0 / 40.0, 2.0 * PATH), (1.0 / 40.0, PATH)] {
        jobs.extend([(Street::BASELINE, d, path), (wall, d, path)]);
    }
    let results = run_all(&jobs);
    let base = &results[0];

    for (r, floor) in FLOORS.iter().enumerate() {
        println!("**{floor}**\n");
        println!("| 設施 | 125 Hz | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz | dB(A) |");
        println!("|---|---|---|---|---|---|---|");
        for ((name, _), t) in cases.iter().zip(&results[1..]) {
            println!("| {name} |{}", row(&base[r], &t[r]));
        }
        println!();
    }
    println!("收斂（直立牆 3 m）\n");
    println!("| 接收點 | 設定 | 125 Hz | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz | dB(A) |");
    println!("|---|---|---|---|---|---|---|---|");
    for (r, floor) in FLOORS.iter().enumerate() {
        println!(
            "| {floor} | dx 1/70 m、{PATH} m |{}",
            row(&base[r], &results[1][r])
        );
        for (k, name) in ["dx 1/40 m、紀錄加倍", "dx 1/40 m（WASM 版）"]
            .iter()
            .enumerate()
        {
            let [b, t] = [&results[extra + 2 * k], &results[extra + 2 * k + 1]];
            println!("| | {name} |{}", row(&b[r], &t[r]));
        }
    }
}
