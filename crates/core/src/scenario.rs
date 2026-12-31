//! docs/PHYSICS.md 第 1 節的四組模擬（A、B、C、D）。測試、bench、WASM 共用同一份。

use crate::fdtd::{Config, Edges, PML_CELLS, Real, Sim};
use crate::shot::Shot;
use crate::theory::{Geometry, exact_insertion_loss, maekawa};
use crate::{C, CFL, Error};

pub const FREQS: [f64; 4] = [250.0, 500.0, 1000.0, 2000.0];
pub const HEIGHTS: [f64; 3] = [3.0, 4.0, 5.0];
pub const SOURCE: (f64, f64) = (-5.0, 0.5);
pub const RECEIVER: (f64, f64) = (5.0, 1.5);

/// 驗證用的格距：2000 Hz 波長的 1/12。
pub const DX: f64 = 1.0 / 70.0;
/// 寬頻脈衝的峰值頻率（涵蓋 250 到 2000 Hz）。
pub const PEAK_HZ: f64 = 900.0;

pub const LIMIT_A_DB: f64 = -40.0;
pub const LIMIT_B_DB: f64 = 0.5;
pub const LIMIT_C1_DB: f64 = 1.0;
pub const LIMIT_C2_DB: f64 = 2.0;
pub const LIMIT_D_RATIO: f64 = 1.01;
pub const D_STEPS: usize = 10_000;
/// 距離加倍的理論衰減：10·log10(2)。
pub const B_EXPECTED_DB: f64 = 3.01;

pub fn geometry(height: f64) -> Geometry {
    Geometry {
        height,
        source: SOURCE,
        receiver: RECEIVER,
    }
}

/// 一次模擬的規模。
#[derive(Debug, Clone, Copy)]
pub struct GridInfo {
    pub dx: f64,
    pub dt: f64,
    pub nx: usize,
    pub ny: usize,
    pub steps: usize,
}

/// 隔音牆模擬的設定。
#[derive(Debug, Clone, Copy)]
pub struct BarrierSetup {
    pub geometry: Geometry,
    pub dx: f64,
    pub peak_hz: f64,
    /// true：y = 0 是剛性地面，牆從地面蓋到牆頂（附表用，不當門檻）。
    pub ground: bool,
    /// 在「繞頂路徑」之外多錄多長（以聲音走的公尺數表示）。
    pub extra_path: f64,
}

impl BarrierSetup {
    pub fn new(geometry: Geometry, dx: f64) -> BarrierSetup {
        BarrierSetup {
            geometry,
            dx,
            peak_hz: PEAK_HZ,
            ground: false,
            extra_path: 14.0,
        }
    }
}

/// 建一次隔音牆模擬（還沒跑）。wall = false 就是沒有牆的對照。
pub fn barrier_shot<T: Real>(s: BarrierSetup, wall: bool) -> Result<Shot<T>, Error> {
    let g = s.geometry;
    // 障礙、聲源、接收點離 CPML 內緣至少 1 m。左、下邊界對齊格線，牆才會正好落在 x = 0。
    let snap = |v: f64| (v / s.dx + 1e-9).floor() * s.dx;
    let cfg = Config {
        dx: s.dx,
        x0: snap((g.source.0 - 1.5).min(-1.5)),
        x1: (g.receiver.0 + 1.5).max(1.5),
        y0: if s.ground {
            0.0
        } else {
            (g.source.1.min(g.receiver.1) - 1.5).floor()
        },
        y1: g.height.max(g.source.1).max(g.receiver.1) + 2.0,
        cfl: CFL,
        edges: Edges {
            bottom: !s.ground,
            ..Edges::ABSORBING
        },
        pml_cells: PML_CELLS,
    };
    let dt = CFL * s.dx / C;
    let path = g.top_path().max(g.direct_distance()) + s.extra_path;
    let steps = (path / C / dt).ceil() as usize;
    let mut sim = Sim::new(cfg)?;
    if wall {
        sim.add_wall(0.0, f64::NEG_INFINITY, g.height);
    }
    Shot::new(sim, g.source, &[g.receiver], steps, s.peak_hz)
}

fn grid_info<T: Real>(shot: &Shot<T>) -> GridInfo {
    GridInfo {
        dx: shot.sim.dx,
        dt: shot.sim.dt,
        nx: shot.sim.nx,
        ny: shot.sim.ny,
        steps: shot.steps(),
    }
}

/// 有牆與沒牆各跑一次後的接收紀錄。
pub struct BarrierRun {
    pub grid: GridInfo,
    free: Shot,
    screened: Shot,
}

impl BarrierRun {
    pub fn insertion_loss(&self, freq: f64) -> f64 {
        self.free.level(0, freq) - self.screened.level(0, freq)
    }
}

pub fn run_barrier(s: BarrierSetup) -> Result<BarrierRun, Error> {
    let run = |wall: bool| -> Result<Shot, Error> {
        let mut shot = barrier_shot(s, wall)?;
        shot.advance(usize::MAX);
        Ok(shot)
    };
    let free = run(false)?;
    Ok(BarrierRun {
        grid: grid_info(&free),
        free,
        screened: run(true)?,
    })
}

/// C 的一格。
#[derive(Debug, Clone, Copy)]
pub struct Cell {
    pub height: f64,
    pub freq: f64,
    pub simulated: f64,
    pub exact: f64,
    pub maekawa: f64,
}

/// 一個牆高的四個頻率（同一次模擬取出）。
pub fn gate_c(height: f64, dx: f64) -> Result<(GridInfo, Vec<Cell>), Error> {
    let g = geometry(height);
    let run = run_barrier(BarrierSetup::new(g, dx))?;
    let cells = FREQS
        .iter()
        .map(|&freq| {
            Ok(Cell {
                height,
                freq,
                simulated: run.insertion_loss(freq),
                exact: exact_insertion_loss(&g, freq)?,
                maekawa: maekawa(&g, freq)?,
            })
        })
        .collect::<Result<_, Error>>()?;
    Ok((run.grid, cells))
}

/// C2 的趨勢條件：牆越高、頻率越高，插入損失越大。cells 依牆高、頻率排序。
pub fn monotonic(cells: &[Cell]) -> bool {
    cells.iter().all(|a| {
        cells.iter().all(|b| {
            let higher = (a.height == b.height && b.freq > a.freq)
                || (a.freq == b.freq && b.height > a.height);
            !higher || b.simulated > a.simulated
        })
    })
}

#[derive(Debug, Clone, Copy)]
pub struct GateA {
    pub grid: GridInfo,
    /// 參考場的網格邊長（格）。
    pub ref_n: usize,
    pub error_db: f64,
}

/// 開放場 4 m × 4 m、四邊 CPML，和大到來不及反射的剛性參考場逐格相減。
pub fn gate_a(dx: f64) -> Result<GateA, Error> {
    reflection_error(dx, Edges::ABSORBING)
}

/// A 的初始場：中央一個高斯脈衝。half 是半邊長（m）。
pub fn pulse_sim(dx: f64, half: f64, edges: Edges) -> Result<Sim, Error> {
    let sigma = 0.08_f64;
    let mut sim: Sim = Sim::new(Config {
        dx,
        x0: -half,
        x1: half,
        y0: -half,
        y1: half,
        cfl: CFL,
        edges,
        pml_cells: PML_CELLS,
    })?;
    for j in 0..sim.ny {
        for i in 0..sim.nx {
            let (x, y) = sim.center(i, j);
            sim.p[j * sim.nx + i] = (-(x * x + y * y) / (2.0 * sigma * sigma)).exp() as f32;
        }
    }
    Ok(sim)
}

/// A 的試驗場半邊長（m）、時間長度（s）。
pub const A_HALF: f64 = 2.0;
pub const A_TIME: f64 = 0.030;

/// 參考場的半邊長：每邊多留 c·t/2 以上，回音來不及進到比較的範圍。
pub fn a_reference_half() -> f64 {
    A_HALF + (C * A_TIME / 2.0 + 0.5).ceil()
}

/// 同一套量法，外框邊界可指定。傳剛性邊界是反向對照：量得到回音，才能相信 A 的數字。
pub fn reflection_error(dx: f64, edges: Edges) -> Result<GateA, Error> {
    let mut open = pulse_sim(dx, A_HALF, edges)?;
    let mut reference = pulse_sim(dx, a_reference_half(), Edges::RIGID)?;
    let pml = if edges.left { PML_CELLS } else { 0 };
    let inner = open.nx - 2 * pml;
    let offset = (reference.nx - inner) / 2;
    let steps = (A_TIME / open.dt).ceil() as usize;
    let region = (pml, pml, inner, inner);
    let (mut worst, mut peak) = (0.0_f64, 0.0_f64);
    for n in 0..=steps {
        // 能量每 5 步量一次
        if n % 5 == 0 {
            worst = worst.max(open.region_energy(region, Some((&reference, offset, offset))));
            peak = peak.max(reference.region_energy((offset, offset, inner, inner), None));
        }
        open.step();
        reference.step();
    }
    Ok(GateA {
        grid: GridInfo {
            dx,
            dt: open.dt,
            nx: open.nx,
            ny: open.ny,
            steps,
        },
        ref_n: reference.nx,
        error_db: 10.0 * (worst / peak).log10(),
    })
}

#[derive(Debug, Clone, Copy)]
pub struct Doubling {
    pub freq: f64,
    pub from: f64,
    pub to: f64,
    pub drop_db: f64,
}

const B_DISTANCES: [f64; 3] = [2.0, 4.0, 8.0];

/// 線聲源的自由場（還沒跑）：接收點在 2、4、8 m。
pub fn spreading_shot<T: Real>(dx: f64) -> Result<Shot<T>, Error> {
    let sim = Sim::new(Config {
        dx,
        x0: -1.5,
        x1: 9.5,
        y0: -3.0,
        y1: 3.0,
        cfl: CFL,
        edges: Edges::ABSORBING,
        pml_cells: PML_CELLS,
    })?;
    let steps = (22.0 / C / sim.dt).ceil() as usize;
    let receivers = B_DISTANCES.map(|d| (d, 0.0));
    Shot::new(sim, (0.0, 0.0), &receivers, steps, PEAK_HZ)
}

pub fn gate_b(dx: f64) -> Result<(GridInfo, Vec<Doubling>), Error> {
    let mut shot: Shot = spreading_shot(dx)?;
    shot.advance(usize::MAX);
    let mut out = Vec::new();
    for freq in FREQS {
        for i in 0..2 {
            out.push(Doubling {
                freq,
                from: B_DISTANCES[i],
                to: B_DISTANCES[i + 1],
                drop_db: shot.level(i, freq) - shot.level(i + 1, freq),
            });
        }
    }
    Ok((grid_info(&shot), out))
}

#[derive(Debug, Clone, Copy)]
pub struct GateD {
    pub grid: GridInfo,
    pub finite: bool,
    /// 最後能量 ÷ 初始能量。
    pub ratio: f64,
}

/// D 的初始狀態。absorbing = false：四邊全剛性；true：地面剛性、其他三邊 CPML。
pub fn random_sim(dx: f64, absorbing: bool) -> Result<Sim, Error> {
    let edges = if absorbing {
        Edges {
            bottom: false,
            ..Edges::ABSORBING
        }
    } else {
        Edges::RIGID
    };
    let mut sim: Sim = Sim::new(Config {
        dx,
        x0: -3.0,
        x1: 3.0,
        y0: 0.0,
        y1: 4.0,
        cfl: CFL,
        edges,
        pml_cells: PML_CELLS,
    })?;
    sim.add_wall(0.0, f64::NEG_INFINITY, 2.5);
    // 固定種子的 xorshift，結果可重現
    let mut seed = 0x2545_f491_u32;
    for p in &mut sim.p {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *p = (f64::from(seed) / f64::from(u32::MAX) * 2.0 - 1.0) as f32;
    }
    Ok(sim)
}

/// 不規則初始場跑 10,000 步。
pub fn gate_d(dx: f64, absorbing: bool) -> Result<GateD, Error> {
    let mut sim = random_sim(dx, absorbing)?;
    let initial = sim.energy();
    let mut finite = true;
    for n in 1..=D_STEPS {
        sim.step();
        if n % 100 == 0 {
            finite &= sim.p.iter().all(|p| p.is_finite());
        }
    }
    let ratio = sim.energy() / initial;
    Ok(GateD {
        grid: GridInfo {
            dx,
            dt: sim.dt,
            nx: sim.nx,
            ny: sim.ny,
            steps: D_STEPS,
        },
        finite: finite && ratio.is_finite(),
        ratio,
    })
}
