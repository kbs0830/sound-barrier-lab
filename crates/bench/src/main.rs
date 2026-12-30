//! `cargo run --release -p sbl-bench`：跑 A、B、C、D 與附表。
//! 寫出 docs/data/phase0.json，並把給 docs/PHYSICS.md 貼的 Markdown 印到標準輸出。

#![forbid(unsafe_code)]

use sbl_core::fdtd::{Edges, PML_ALPHA_MAX, PML_CELLS, PML_ORDER, PML_R0};
use sbl_core::scenario::*;
use sbl_core::theory::exact_insertion_loss;
use sbl_core::{C, CFL, Error, RHO};
use std::fmt::Write as _;

/// 附表用的格距：目前的兩倍、目前、一半。
const DX_SWEEP: [f64; 3] = [1.0 / 35.0, DX, 1.0 / 140.0];
/// 找可信上限時多量的頻率。
const HIGH_FREQS: [f64; 5] = [2000.0, 2500.0, 3150.0, 4000.0, 5000.0];
const HIGH_PEAK_HZ: f64 = 2000.0;

fn pass(ok: bool) -> &'static str {
    if ok { "過" } else { "沒過" }
}

fn ppw(dx: f64, freq: f64) -> f64 {
    C / freq / dx
}

fn grid_json(g: &GridInfo) -> String {
    format!(
        r#"{{"dx_m":{},"dt_s":{},"nx":{},"ny":{},"cells":{},"steps":{}}}"#,
        g.dx,
        g.dt,
        g.nx,
        g.ny,
        g.nx * g.ny,
        g.steps
    )
}

/// 對每個牆高跑一次，各自一個執行緒（最多 3 個）。
fn per_height<T: Send>(f: impl Fn(f64) -> Result<T, Error> + Sync) -> Result<Vec<T>, Error> {
    std::thread::scope(|s| {
        let handles: Vec<_> = HEIGHTS
            .iter()
            .map(|&h| {
                let f = &f;
                s.spawn(move || f(h))
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("模擬執行緒失敗"))
            .collect()
    })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut md = String::new();

    // A
    let a = gate_a(DX)?;
    let a_rigid = reflection_error(DX, Edges::RIGID)?;
    let a_ok = a.error_db <= LIMIT_A_DB;
    writeln!(md, "### A：CPML 殘餘反射\n")?;
    writeln!(
        md,
        "| 外框 | 誤差能量 ÷ 參考場最大能量 | 門檻 | 結果 |\n|---|---|---|---|"
    )?;
    writeln!(
        md,
        "| CPML {PML_CELLS} 格 | {:.1} dB | ≤ {LIMIT_A_DB} dB | {} |",
        a.error_db,
        pass(a_ok)
    )?;
    writeln!(
        md,
        "| 剛性壁（反向對照） | {:.1} dB | 不當門檻 | — |\n",
        a_rigid.error_db
    )?;

    // B
    let (b_grid, b) = gate_b(DX)?;
    let b_ok = b
        .iter()
        .all(|d| (d.drop_db - B_EXPECTED_DB).abs() <= LIMIT_B_DB);
    writeln!(md, "### B：自由場幾何擴散\n")?;
    writeln!(
        md,
        "| 頻率 | 2→4 m | 4→8 m | 理論 | 結果 |\n|---|---|---|---|---|"
    )?;
    for pair in b.chunks(2) {
        let ok = pair
            .iter()
            .all(|d| (d.drop_db - B_EXPECTED_DB).abs() <= LIMIT_B_DB);
        writeln!(
            md,
            "| {} Hz | {:.3} dB | {:.3} dB | {B_EXPECTED_DB} dB | {} |",
            pair[0].freq,
            pair[0].drop_db,
            pair[1].drop_db,
            pass(ok)
        )?;
    }

    // C
    let c = per_height(|h| gate_c(h, DX))?;
    let c_grids: Vec<GridInfo> = c.iter().map(|x| x.0).collect();
    let cells: Vec<Cell> = c.iter().flat_map(|x| x.1.iter().copied()).collect();
    let c1_ok = cells
        .iter()
        .all(|c| (c.simulated - c.exact).abs() <= LIMIT_C1_DB);
    let trend = monotonic(&cells);
    let c2_ok = trend
        && cells
            .iter()
            .all(|c| (c.simulated - c.maekawa).abs() <= LIMIT_C2_DB);
    writeln!(md, "\n### C：隔音牆插入損失（dB）\n")?;
    writeln!(
        md,
        "| 牆高 | 頻率 | dx 對波長 | 模擬 | 精確解 | 差（C1 ≤ {LIMIT_C1_DB}） | Maekawa | 差（C2 ≤ {LIMIT_C2_DB}） | C1 | C2 |\n|---|---|---|---|---|---|---|---|---|---|"
    )?;
    for c in &cells {
        let (d1, d2) = (c.simulated - c.exact, c.simulated - c.maekawa);
        writeln!(
            md,
            "| {} m | {} Hz | 1/{:.1} | {:.2} | {:.2} | {d1:+.2} | {:.2} | {d2:+.2} | {} | {} |",
            c.height,
            c.freq,
            ppw(DX, c.freq),
            c.simulated,
            c.exact,
            c.maekawa,
            pass(d1.abs() <= LIMIT_C1_DB),
            pass(d2.abs() <= LIMIT_C2_DB)
        )?;
    }
    writeln!(
        md,
        "\n牆越高、頻率越高插入損失越大：{}。",
        if trend { "成立" } else { "不成立" }
    )?;

    // D
    let d = [gate_d(DX, false)?, gate_d(DX, true)?];
    let d_ok = d.iter().all(|d| d.finite && d.ratio <= LIMIT_D_RATIO);
    writeln!(md, "\n### D：10,000 步數值穩定\n")?;
    writeln!(
        md,
        "| 邊界 | NaN／Infinity | 最後能量 ÷ 初始能量 | 門檻 | 結果 |\n|---|---|---|---|---|"
    )?;
    for (name, d) in ["四邊剛性＋隔音牆", "地面剛性、三邊 CPML＋隔音牆"]
        .iter()
        .zip(&d)
    {
        writeln!(
            md,
            "| {name} | {} | {:.6} | ≤ {LIMIT_D_RATIO} | {} |",
            if d.finite { "無" } else { "有" },
            d.ratio,
            pass(d.finite && d.ratio <= LIMIT_D_RATIO)
        )?;
    }

    // 附表 1：剛性地面
    let ground = per_height(|h| {
        let setup = BarrierSetup {
            ground: true,
            ..BarrierSetup::new(geometry(h), DX)
        };
        let run = run_barrier(setup)?;
        Ok(FREQS.map(|f| run.insertion_loss(f)))
    })?;
    writeln!(md, "\n### 附表 1：有剛性地面時的插入損失（dB，不當門檻）\n")?;
    writeln!(
        md,
        "| 牆高 | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|"
    )?;
    for (h, row) in HEIGHTS.iter().zip(&ground) {
        writeln!(
            md,
            "| {h} m | {:.2} | {:.2} | {:.2} | {:.2} |",
            row[0], row[1], row[2], row[3]
        )?;
    }

    // 附表 2：格距與收斂（含瀏覽器低解析度版）
    let mut sweep = Vec::new();
    for dx in DX_SWEEP {
        let runs = per_height(|h| gate_c(h, dx))?;
        sweep.push((dx, runs.into_iter().flat_map(|r| r.1).collect::<Vec<_>>()));
    }
    writeln!(
        md,
        "\n### 附表 2：格距對 C1 誤差的影響（三個牆高裡最大的 |模擬 − 精確解|，dB）\n"
    )?;
    writeln!(
        md,
        "| dx | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|"
    )?;
    for (dx, cells) in &sweep {
        let mut row = format!("| 1/{:.0} m |", 1.0 / dx);
        for f in FREQS {
            let worst = cells
                .iter()
                .filter(|c| c.freq == f)
                .map(|c| (c.simulated - c.exact).abs())
                .fold(0.0, f64::max);
            write!(row, " {worst:.2}（1/{:.1}） |", ppw(*dx, f))?;
        }
        writeln!(md, "{row}")?;
    }
    writeln!(md, "\n括號內是 dx 對波長的比。")?;

    // 瀏覽器版：直接呼叫 wasm crate 的同一個函式（原生執行）
    let browser = per_height(|h| {
        let (s, r) = (SOURCE, RECEIVER);
        FREQS
            .iter()
            .map(|&f| {
                let sim = sbl_wasm::insertion_loss(h, s.0, s.1, r.0, r.1, f);
                Ok((f, sim, exact_insertion_loss(&geometry(h), f)?))
            })
            .collect::<Result<Vec<_>, Error>>()
    })?;
    // 附表 3：目前網格能量到多高
    let high = per_height(|h| {
        let setup = BarrierSetup {
            peak_hz: HIGH_PEAK_HZ,
            ..BarrierSetup::new(geometry(h), DX)
        };
        let run = run_barrier(setup)?;
        HIGH_FREQS
            .iter()
            .map(|&f| {
                Ok((
                    f,
                    run.insertion_loss(f),
                    exact_insertion_loss(&geometry(h), f)?,
                ))
            })
            .collect::<Result<Vec<_>, Error>>()
    })?;
    let mut trusted = None;
    let mut still = true;
    writeln!(
        md,
        "\n### 附表 3：目前網格（dx = 1/70 m）往高頻量（模擬 − 精確解，dB）\n"
    )?;
    writeln!(
        md,
        "| 頻率 | dx 對波長 | 3 m | 4 m | 5 m | 三格都 ≤ {LIMIT_C1_DB} |\n|---|---|---|---|---|---|"
    )?;
    for (i, f) in HIGH_FREQS.iter().enumerate() {
        let diff: Vec<f64> = high.iter().map(|r| r[i].1 - r[i].2).collect();
        let ok = diff.iter().all(|d| d.abs() <= LIMIT_C1_DB);
        still &= ok;
        if still {
            trusted = Some(*f);
        }
        writeln!(
            md,
            "| {f} Hz | 1/{:.1} | {:+.2} | {:+.2} | {:+.2} | {} |",
            ppw(DX, *f),
            diff[0],
            diff[1],
            diff[2],
            if ok { "是" } else { "否" }
        )?;
    }
    let trusted_text = trusted.map_or("null".into(), |f: f64| f.to_string());
    writeln!(
        md,
        "\n以這個標準，目前網格量到可信的最高頻率：{trusted_text} Hz。"
    )?;

    writeln!(
        md,
        "\n### 附表 4：瀏覽器低解析度版（dx = 1/{:.0} m），模擬 − 精確解（dB，不當門檻）\n",
        1.0 / sbl_wasm::DX
    )?;
    writeln!(
        md,
        "| 牆高 | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz |\n|---|---|---|---|---|"
    )?;
    let mut browser_rows = Vec::new();
    for (h, row) in HEIGHTS.iter().zip(&browser) {
        let mut line = format!("| {h} m |");
        for (f, sim, exact) in row {
            write!(line, " {:+.2} |", sim - exact)?;
            browser_rows.push(format!(
                r#"{{"height_m":{h},"freq_hz":{f},"simulated_db":{sim:.3},"exact_db":{exact:.3}}}"#
            ));
        }
        writeln!(md, "{line}")?;
    }

    // 紀錄長度加倍，結果變多少
    let longer = per_height(|h| {
        let base = BarrierSetup::new(geometry(h), DX);
        let run = run_barrier(BarrierSetup {
            extra_path: base.extra_path * 2.0,
            ..base
        })?;
        Ok(FREQS.map(|f| run.insertion_loss(f)))
    })?;
    let length_change = cells
        .iter()
        .zip(longer.iter().flatten())
        .map(|(c, v)| (c.simulated - v).abs())
        .fold(0.0, f64::max);
    writeln!(
        md,
        "\n紀錄長度加長（繞頂路徑外多錄的 14 m 改成 28 m），12 格最大變化 {length_change:.3} dB。"
    )?;

    // JSON
    let mut j = String::new();
    writeln!(j, "{{")?;
    writeln!(
        j,
        r#"  "constants": {{"c_m_s":{C},"rho_kg_m3":{RHO},"cfl":{CFL},"dx_m":{DX},"peak_hz":{PEAK_HZ}}},"#
    )?;
    writeln!(
        j,
        r#"  "cpml": {{"cells":{PML_CELLS},"order":{PML_ORDER},"r0":{PML_R0},"alpha_max":{PML_ALPHA_MAX},"kappa":1}},"#
    )?;
    writeln!(
        j,
        r#"  "A": {{"grid":{},"reference_n":{},"error_db":{:.3},"rigid_control_db":{:.3},"limit_db":{LIMIT_A_DB},"pass":{a_ok}}},"#,
        grid_json(&a.grid),
        a.ref_n,
        a.error_db,
        a_rigid.error_db
    )?;
    let b_rows: Vec<String> = b.iter().map(|d| format!(
        r#"{{"freq_hz":{},"from_m":{},"to_m":{},"drop_db":{:.4},"dx_per_wavelength":{:.2}}}"#,
        d.freq, d.from, d.to, d.drop_db, ppw(DX, d.freq))).collect();
    writeln!(
        j,
        r#"  "B": {{"grid":{},"expected_db":{B_EXPECTED_DB},"limit_db":{LIMIT_B_DB},"pass":{b_ok},"rows":[{}]}},"#,
        grid_json(&b_grid),
        b_rows.join(",")
    )?;
    let cell_json = |dx: f64, c: &Cell| {
        format!(
            r#"{{"height_m":{},"freq_hz":{},"dx_per_wavelength":{:.2},"simulated_db":{:.3},"exact_db":{:.3},"maekawa_db":{:.3},"c1_pass":{},"c2_pass":{}}}"#,
            c.height,
            c.freq,
            ppw(dx, c.freq),
            c.simulated,
            c.exact,
            c.maekawa,
            (c.simulated - c.exact).abs() <= LIMIT_C1_DB,
            (c.simulated - c.maekawa).abs() <= LIMIT_C2_DB
        )
    };
    let grids: Vec<String> = c_grids.iter().map(grid_json).collect();
    let rows: Vec<String> = cells.iter().map(|c| cell_json(DX, c)).collect();
    writeln!(
        j,
        r#"  "C": {{"grids":[{}],"c1_limit_db":{LIMIT_C1_DB},"c2_limit_db":{LIMIT_C2_DB},"c1_pass":{c1_ok},"c2_pass":{c2_ok},"monotonic":{trend},"cells":[{}]}},"#,
        grids.join(","),
        rows.join(",")
    )?;
    let d_rows: Vec<String> = d
        .iter()
        .zip([false, true])
        .map(|(d, absorbing)| {
            format!(
                r#"{{"cpml":{absorbing},"grid":{},"finite":{},"energy_ratio":{:.6}}}"#,
                grid_json(&d.grid),
                d.finite,
                d.ratio
            )
        })
        .collect();
    writeln!(
        j,
        r#"  "D": {{"limit_ratio":{LIMIT_D_RATIO},"pass":{d_ok},"runs":[{}]}},"#,
        d_rows.join(",")
    )?;
    let ground_rows: Vec<String> = HEIGHTS
        .iter()
        .zip(&ground)
        .map(|(h, r)| {
            format!(
                r#"{{"height_m":{h},"insertion_loss_db":[{:.3},{:.3},{:.3},{:.3}]}}"#,
                r[0], r[1], r[2], r[3]
            )
        })
        .collect();
    writeln!(j, r#"  "ground": [{}],"#, ground_rows.join(","))?;
    let sweep_rows: Vec<String> = sweep
        .iter()
        .map(|(dx, cells)| {
            let rows: Vec<String> = cells.iter().map(|c| cell_json(*dx, c)).collect();
            format!(r#"{{"dx_m":{dx},"cells":[{}]}}"#, rows.join(","))
        })
        .collect();
    writeln!(j, r#"  "dx_sweep": [{}],"#, sweep_rows.join(","))?;
    let high_rows: Vec<String> = HEIGHTS
        .iter()
        .zip(&high)
        .flat_map(|(h, r)| {
            r.iter().map(move |(f, sim, exact)| format!(
            r#"{{"height_m":{h},"freq_hz":{f},"simulated_db":{sim:.3},"exact_db":{exact:.3}}}"#))
        })
        .collect();
    writeln!(
        j,
        r#"  "high_frequency": {{"trusted_max_hz":{trusted_text},"cells":[{}]}},"#,
        high_rows.join(",")
    )?;
    writeln!(
        j,
        r#"  "browser": {{"dx_m":{},"cells":[{}]}},"#,
        sbl_wasm::DX,
        browser_rows.join(",")
    )?;
    writeln!(j, r#"  "record_length_max_change_db": {length_change:.6}"#)?;
    writeln!(j, "}}")?;

    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/data");
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join("phase0.json"), j)?;
    println!("{md}");
    eprintln!("寫出 docs/data/phase0.json");
    Ok(())
}
