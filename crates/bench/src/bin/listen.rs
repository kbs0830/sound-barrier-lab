//! `cargo run --release -p sbl-bench --bin listen`：試聽四個情境的傳遞量，寫出 docs/data/listen.json；
//! 另外印出高架五層樓的理論對照與收斂表（Markdown），貼到 docs/PHYSICS.md 第 10 節。
//! 情境要和 src/scenarios.ts 相同；`pnpm check:gpu` 會把兩邊對起來。

#![forbid(unsafe_code)]

use sbl_core::bands::level_a;
use sbl_core::scenario::{BarrierSetup, FREQS, run_barrier};
use sbl_core::street::{DECK_Y, PATH, PATH_OPEN, Road, SOURCE, Shape, Site, Street};
use sbl_core::theory::{Geometry, exact_insertion_loss};
use std::sync::Mutex;

const FINE: f64 = 1.0 / 70.0;
const COARSE: f64 = 1.0 / 40.0;

/// 最多 5 個執行緒，結果照輸入的順序。
fn run_all<J: Copy + Sync, T: Send>(jobs: &[J], work: impl Fn(J) -> T + Sync) -> Vec<T> {
    let queue = Mutex::new(jobs.iter().enumerate());
    let out = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for _ in 0..5 {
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

fn street(shape: Shape, height: f64, site: Site) -> Street {
    Street {
        shape,
        height,
        absorptive: false,
        road: Road::Dense,
        site,
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // 高架五層樓：沒有地面、沒有外牆的剛性屏，和精確解比
    let heights = [1.5, 4.5, 7.5, 10.5, 13.5];
    let checks: Vec<(f64, f64)> = [FINE, COARSE]
        .into_iter()
        .flat_map(|dx| heights.map(|y| (dx, y)))
        .collect();
    let errors = run_all(&checks, |(dx, y)| {
        let geometry = Geometry {
            height: 3.0,
            source: SOURCE,
            receiver: (9.0, y - DECK_Y),
        };
        let run = run_barrier(BarrierSetup::new(geometry, dx)).expect("場景");
        FREQS.map(|f| run.insertion_loss(f) - exact_insertion_loss(&geometry, f).expect("理論"))
    });
    println!(
        "| 格距 | 接收點離地 | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|---|"
    );
    for ((dx, y), e) in checks.iter().zip(&errors) {
        let cells = e.map(|v| format!("{v:+.2}")).join(" | ");
        println!("| 1/{:.0} m | {y} m | {cells} |", 1.0 / dx);
    }

    let scenes = [
        ("ground-none", street(Shape::None, 0.0, Site::Ground)),
        (
            "ground-berm-arc-4.5",
            street(Shape::BermArc, 4.5, Site::Ground),
        ),
        ("ground-trees-5", street(Shape::Trees, 5.0, Site::Ground)),
        (
            "elevated-vertical-1",
            street(Shape::Vertical, 1.0, Site::Elevated),
        ),
        ("elevated-t-top-3", street(Shape::TTop, 3.0, Site::Elevated)),
    ];
    let settings = [
        ("1/70 m", FINE, 1.0),
        ("1/40 m", COARSE, 1.0),
        ("1/40 m、紀錄加倍", COARSE, 2.0),
    ];
    let jobs: Vec<(Street, f64, f64)> = settings
        .iter()
        .flat_map(|&(_, dx, longer)| scenes.map(|(_, s)| (s, dx, longer)))
        .collect();
    let results = run_all(&jobs, |(s, dx, longer)| {
        let path = if s.shape == Shape::None {
            PATH_OPEN
        } else {
            PATH
        };
        let mut shot = s.shot_with_path(dx, path * longer).expect("場景參數");
        shot.advance(usize::MAX);
        (0..s.receivers().len())
            .map(|r| shot.transfers(r))
            .collect::<Vec<_>>()
    });

    // （名稱, 改造前, 改造後, 前後車速, 大車）
    let pairs = [
        ("主幹道 50→30", 0, 0, (50.0, 30.0), 0.1),
        ("高架＋T 型牆", 3, 4, (70.0, 70.0), 0.1),
        ("土堤＋弧形牆", 0, 1, (90.0, 90.0), 0.2),
        ("一排樹", 0, 2, (50.0, 50.0), 0.1),
    ];
    println!("\n| 情境 | 設定 | 一樓 | 二樓 | 三樓 | 四樓 | 五樓 |\n|---|---|---|---|---|---|---|");
    for (name, a, b, (from, to), heavy) in pairs {
        for (k, (setting, ..)) in settings.iter().enumerate() {
            let at = |i: usize| &results[k * scenes.len() + i];
            let drops: Vec<String> = at(a)
                .iter()
                .zip(at(b))
                .map(|(before, after)| {
                    let l = |t, v| level_a(t, v, heavy).expect("車速");
                    format!("{:.2}", l(before, from) - l(after, to))
                })
                .collect();
            println!("| {name} | {setting} | {} |", drops.join(" | "));
        }
    }

    let object = |offset: usize| {
        let rows: Vec<String> = scenes
            .iter()
            .enumerate()
            .map(|(i, (name, _))| {
                let floors: Vec<String> = results[offset * scenes.len() + i]
                    .iter()
                    .map(|t| format!("[{}]", t.map(|v| format!("{v:.3}")).join(", ")))
                    .collect();
                format!("    \"{name}\": [{}]", floors.join(", "))
            })
            .collect();
        format!("{{\n{}\n  }}", rows.join(",\n"))
    };
    let json = format!(
        "{{\n  \"note\": \"dB re free field at 1 m; floors x bands 125-2000 Hz\",\n  \"fine\": {},\n  \"coarse\": {}\n}}\n",
        object(0),
        object(1)
    );
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/data/listen.json");
    std::fs::write(path, json)?;
    Ok(())
}
