//! 交錯網格 FDTD：聲壓 p 在格子中心，vx、vy 在格邊。全部用 f32（之後要和 WGSL 對拍）。
//!
//! 吸收邊界是 CPML（卷積完全匹配層），遞迴式取自
//! Roden & Gedney (2000) 與 Komatitsch & Martin (2007) 的聲波版本，取 κ = 1：
//!
//! - 深度 d（0 到層厚 L）的衰減率 σ(d) = σmax·(d/L)^m，σmax = −(m+1)·c·ln(R0) / (2L)
//! - 頻移 α(d) = αmax·(1 − d/L)
//! - b = exp(−(σ+α)·dt)，a = σ/(σ+α)·(b − 1)
//! - 每步 ψ ← b·ψ + a·Δf，再把 ψ 加到原本的差分上
//!
//! 本專案取 m = 3、R0 = 1e-6、αmax = π·100 s⁻¹。層的最外面是剛性壁。

use crate::{C, CFL_LIMIT, Error, RHO};

pub const PML_CELLS: usize = 20;
pub const PML_ORDER: i32 = 3;
pub const PML_R0: f64 = 1e-6;
pub const PML_ALPHA_MAX: f64 = std::f64::consts::PI * 100.0;

/// 哪幾邊是吸收邊界。false 就是剛性壁。
#[derive(Debug, Clone, Copy)]
pub struct Edges {
    pub left: bool,
    pub right: bool,
    pub bottom: bool,
    pub top: bool,
}

impl Edges {
    pub const ABSORBING: Edges = Edges {
        left: true,
        right: true,
        bottom: true,
        top: true,
    };
    pub const RIGID: Edges = Edges {
        left: false,
        right: false,
        bottom: false,
        top: false,
    };
}

/// 網格設定。x0..x1、y0..y1 是「內部區域」；CPML 加在它外面。
#[derive(Debug, Clone, Copy)]
pub struct Config {
    pub dx: f64,
    pub x0: f64,
    pub x1: f64,
    pub y0: f64,
    pub y1: f64,
    pub cfl: f64,
    pub edges: Edges,
    pub pml_cells: usize,
}

/// 一段 CPML：沿某個方向的索引範圍、每個索引的係數、記憶變數。
struct Strip {
    lo: usize,
    b: Vec<f32>,
    a: Vec<f32>,
    psi: Vec<f32>,
}

pub struct Sim {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dt: f64,
    /// 整個網格（含 CPML）左下角的座標。
    ox: f64,
    oy: f64,
    pub p: Vec<f32>,
    vx: Vec<f32>,
    vy: Vec<f32>,
    walls: Vec<usize>,
    vx_strips: Vec<Strip>,
    px_strips: Vec<Strip>,
    vy_strips: Vec<Strip>,
    py_strips: Vec<Strip>,
}

/// 雙線性內插用的四個格子與權重。
#[derive(Debug, Clone, Copy)]
pub struct Probe {
    idx: [usize; 4],
    w: [f32; 4],
}

impl Sim {
    pub fn new(cfg: Config) -> Result<Sim, Error> {
        if !(cfg.cfl > 0.0 && cfg.cfl <= CFL_LIMIT) {
            return Err(Error::Cfl);
        }
        if !(cfg.dx > 0.0 && cfg.x1 > cfg.x0 && cfg.y1 > cfg.y0) {
            return Err(Error::OutOfRange);
        }
        let pml = |on: bool| if on { cfg.pml_cells } else { 0 };
        let (l, r) = (pml(cfg.edges.left), pml(cfg.edges.right));
        let (b, t) = (pml(cfg.edges.bottom), pml(cfg.edges.top));
        let inner = |len: f64| (len / cfg.dx).round() as usize;
        let nx = inner(cfg.x1 - cfg.x0) + l + r;
        let ny = inner(cfg.y1 - cfg.y0) + b + t;
        if nx < 3 || ny < 3 || nx.saturating_mul(ny) > 20_000_000 {
            return Err(Error::OutOfRange);
        }
        let dt = cfg.cfl * cfg.dx / C;
        let thick = cfg.pml_cells as f64 * cfg.dx;
        // depth 以「格」為單位
        let coeff = |depth: f64| -> (f32, f32) {
            let u = (depth / cfg.pml_cells as f64).clamp(0.0, 1.0);
            if u <= 0.0 {
                return (0.0, 0.0);
            }
            let sigma_max = -f64::from(PML_ORDER + 1) * C * PML_R0.ln() / (2.0 * thick);
            let sigma = sigma_max * u.powi(PML_ORDER);
            let alpha = PML_ALPHA_MAX * (1.0 - u);
            let decay = (-(sigma + alpha) * dt).exp();
            (
                decay as f32,
                (sigma / (sigma + alpha) * (decay - 1.0)) as f32,
            )
        };
        // 兩側的 CPML。n 是這個方向的格數，other 是另一個方向的格數。
        let strips = |n: usize, other: usize, low: usize, high: usize, faces: bool| -> Vec<Strip> {
            let shift = if faces { 0.0 } else { 0.5 };
            let mut out = Vec::new();
            let mut push = |lo: usize, hi: usize, depth: &dyn Fn(f64) -> f64| {
                let (mut bs, mut aa) = (Vec::new(), Vec::new());
                for i in lo..hi {
                    let (bv, av) = coeff(depth(i as f64 + shift));
                    bs.push(bv);
                    aa.push(av);
                }
                let psi = vec![0.0; (hi - lo) * other];
                out.push(Strip {
                    lo,
                    b: bs,
                    a: aa,
                    psi,
                });
            };
            // 最外面那一面的速度固定為 0，所以面的索引從 1 到 n-1
            if low > 0 {
                push(usize::from(faces), low, &|pos| low as f64 - pos);
            }
            if high > 0 {
                let start = n - high;
                push(start, n, &|pos| pos - start as f64);
            }
            out
        };
        Ok(Sim {
            nx,
            ny,
            dx: cfg.dx,
            dt,
            ox: cfg.x0 - l as f64 * cfg.dx,
            oy: cfg.y0 - b as f64 * cfg.dx,
            p: vec![0.0; nx * ny],
            vx: vec![0.0; (nx + 1) * ny],
            vy: vec![0.0; nx * (ny + 1)],
            walls: Vec::new(),
            vx_strips: strips(nx, ny, l, r, true),
            px_strips: strips(nx, ny, l, r, false),
            vy_strips: strips(ny, nx, b, t, true),
            py_strips: strips(ny, nx, b, t, false),
        })
    }

    /// 格子中心座標。
    pub fn center(&self, i: usize, j: usize) -> (f64, f64) {
        (
            self.ox + (i as f64 + 0.5) * self.dx,
            self.oy + (j as f64 + 0.5) * self.dx,
        )
    }

    /// 零厚度剛性牆：位在最接近 x 的格邊上，蓋住格子中心落在 y_lo..y_hi 的列。
    /// 傳無限大就會一直延伸到網格邊緣（穿進 CPML）。做法是把那些面的法向速度固定為 0。
    pub fn add_wall(&mut self, x: f64, y_lo: f64, y_hi: f64) {
        let i = ((x - self.ox) / self.dx).round();
        if !(i >= 1.0 && i < self.nx as f64) {
            return;
        }
        let i = i as usize;
        for j in 0..self.ny {
            let y = self.center(i, j).1;
            if y > y_lo && y < y_hi {
                self.walls.push(j * (self.nx + 1) + i);
            }
        }
    }

    /// 在任意位置取樣或加聲源（雙線性內插）。
    pub fn probe(&self, x: f64, y: f64) -> Result<Probe, Error> {
        let fx = (x - self.ox) / self.dx - 0.5;
        let fy = (y - self.oy) / self.dx - 0.5;
        if !(fx >= 0.0 && fy >= 0.0 && fx < (self.nx - 1) as f64 && fy < (self.ny - 1) as f64) {
            return Err(Error::OutOfRange);
        }
        let (i, j) = (fx as usize, fy as usize);
        let (u, v) = ((fx - i as f64) as f32, (fy - j as f64) as f32);
        let k = j * self.nx + i;
        Ok(Probe {
            idx: [k, k + 1, k + self.nx, k + self.nx + 1],
            w: [(1.0 - u) * (1.0 - v), u * (1.0 - v), (1.0 - u) * v, u * v],
        })
    }

    pub fn sample(&self, probe: &Probe) -> f32 {
        probe
            .idx
            .iter()
            .zip(probe.w)
            .map(|(&k, w)| self.p[k] * w)
            .sum()
    }

    /// 軟聲源：加到 p 上，不覆蓋。
    pub fn inject(&mut self, probe: &Probe, value: f32) {
        for (&k, w) in probe.idx.iter().zip(probe.w) {
            self.p[k] += value * w;
        }
    }

    /// 前進一步：先更新速度，再更新聲壓。
    pub fn step(&mut self) {
        self.update_velocity();
        self.update_pressure();
    }

    fn update_velocity(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let cv = (self.dt / (RHO * self.dx)) as f32;
        for (vx, p) in self
            .vx
            .chunks_exact_mut(nx + 1)
            .zip(self.p.chunks_exact(nx))
        {
            for ((v, hi), lo) in vx[1..nx].iter_mut().zip(&p[1..]).zip(&p[..nx - 1]) {
                *v -= cv * (hi - lo);
            }
        }
        for j in 1..ny {
            let (lo, hi) = self.p[(j - 1) * nx..(j + 1) * nx].split_at(nx);
            for ((v, hi), lo) in self.vy[j * nx..(j + 1) * nx].iter_mut().zip(hi).zip(lo) {
                *v -= cv * (hi - lo);
            }
        }
        for s in &mut self.vx_strips {
            let w = s.b.len();
            for (j, psi) in s.psi.chunks_exact_mut(w).enumerate() {
                let p = &self.p[j * nx..(j + 1) * nx];
                let vx = &mut self.vx[j * (nx + 1) + s.lo..][..w];
                for (k, (psi, v)) in psi.iter_mut().zip(vx).enumerate() {
                    let i = s.lo + k;
                    *psi = s.b[k] * *psi + s.a[k] * (p[i] - p[i - 1]);
                    *v -= cv * *psi;
                }
            }
        }
        for s in &mut self.vy_strips {
            for (k, psi) in s.psi.chunks_exact_mut(nx).enumerate() {
                let j = s.lo + k;
                let (b, a) = (s.b[k], s.a[k]);
                let (lo, hi) = self.p[(j - 1) * nx..(j + 1) * nx].split_at(nx);
                let vy = &mut self.vy[j * nx..(j + 1) * nx];
                for (((psi, v), hi), lo) in psi.iter_mut().zip(vy).zip(hi).zip(lo) {
                    *psi = b * *psi + a * (hi - lo);
                    *v -= cv * *psi;
                }
            }
        }
        for &k in &self.walls {
            self.vx[k] = 0.0;
        }
    }

    fn update_pressure(&mut self) {
        let nx = self.nx;
        let cp = (RHO * C * C * self.dt / self.dx) as f32;
        for (j, p) in self.p.chunks_exact_mut(nx).enumerate() {
            let vx = &self.vx[j * (nx + 1)..(j + 1) * (nx + 1)];
            let lo = &self.vy[j * nx..(j + 1) * nx];
            let hi = &self.vy[(j + 1) * nx..(j + 2) * nx];
            for ((((p, l), r), lo), hi) in p.iter_mut().zip(&vx[..nx]).zip(&vx[1..]).zip(lo).zip(hi)
            {
                *p -= cp * ((r - l) + (hi - lo));
            }
        }
        for s in &mut self.px_strips {
            let w = s.b.len();
            for (j, psi) in s.psi.chunks_exact_mut(w).enumerate() {
                let vx = &self.vx[j * (nx + 1) + s.lo..][..w + 1];
                let p = &mut self.p[j * nx + s.lo..][..w];
                for (k, (psi, p)) in psi.iter_mut().zip(p).enumerate() {
                    *psi = s.b[k] * *psi + s.a[k] * (vx[k + 1] - vx[k]);
                    *p -= cp * *psi;
                }
            }
        }
        for s in &mut self.py_strips {
            for (k, psi) in s.psi.chunks_exact_mut(nx).enumerate() {
                let j = s.lo + k;
                let (b, a) = (s.b[k], s.a[k]);
                let lo = &self.vy[j * nx..(j + 1) * nx];
                let hi = &self.vy[(j + 1) * nx..(j + 2) * nx];
                let p = &mut self.p[j * nx..(j + 1) * nx];
                for (((psi, p), hi), lo) in psi.iter_mut().zip(p).zip(hi).zip(lo) {
                    *psi = b * *psi + a * (hi - lo);
                    *p -= cp * *psi;
                }
            }
        }
    }

    /// 剛性邊界下的離散能量（每單位長度）：p²/(2ρc²) 加上 ρ/2·v(n−½)·v(n+½)。
    /// 蛙跳格式守恆的是這個量；直接把 p² 與 v² 相加會隨時間擺動。
    pub fn energy(&self) -> f64 {
        let nx = self.nx;
        let cv = self.dt / (RHO * self.dx);
        let potential: f64 =
            self.p.iter().map(|&p| f64::from(p).powi(2)).sum::<f64>() / (2.0 * RHO * C * C);
        let mut wall = vec![false; self.vx.len()];
        for &k in &self.walls {
            wall[k] = true;
        }
        let mut kinetic = 0.0;
        for j in 0..self.ny {
            for i in 1..nx {
                let k = j * (nx + 1) + i;
                if !wall[k] {
                    let v = f64::from(self.vx[k]);
                    let dp = f64::from(self.p[j * nx + i]) - f64::from(self.p[j * nx + i - 1]);
                    kinetic += v * (v - cv * dp);
                }
            }
        }
        for j in 1..self.ny {
            for i in 0..nx {
                let v = f64::from(self.vy[j * nx + i]);
                let dp = f64::from(self.p[j * nx + i]) - f64::from(self.p[(j - 1) * nx + i]);
                kinetic += v * (v - cv * dp);
            }
        }
        (potential + 0.5 * RHO * kinetic) * self.dx * self.dx
    }

    /// 兩個模擬在同一塊區域（self 的格子 i、j 對應 other 的 i+di、j+dj）的聲能。
    /// other 傳 None 就是 self 自己的聲能；傳 Some 就是兩者相減後的聲能。
    pub fn region_energy(
        &self,
        region: (usize, usize, usize, usize),
        other: Option<(&Sim, usize, usize)>,
    ) -> f64 {
        let (i0, j0, w, h) = region;
        let pot = 1.0 / (2.0 * RHO * C * C);
        let kin = 0.5 * RHO;
        let mut sum = 0.0;
        for j in j0..j0 + h {
            for i in i0..i0 + w {
                let mut p = f64::from(self.p[j * self.nx + i]);
                let mut u = f64::from(self.vx[j * (self.nx + 1) + i]);
                let mut v = f64::from(self.vy[j * self.nx + i]);
                if let Some((o, di, dj)) = other {
                    let (oi, oj) = (i + di - i0, j + dj - j0);
                    p -= f64::from(o.p[oj * o.nx + oi]);
                    u -= f64::from(o.vx[oj * (o.nx + 1) + oi]);
                    v -= f64::from(o.vy[oj * o.nx + oi]);
                }
                sum += pot * p * p + kin * (u * u + v * v);
            }
        }
        sum * self.dx * self.dx
    }
}

/// Ricker 子波（高斯二階導數）：寬頻、沒有直流成分。
pub fn ricker(t: f64, peak_hz: f64) -> f64 {
    let delay = 1.5 / peak_hz;
    let a = (std::f64::consts::PI * peak_hz * (t - delay)).powi(2);
    (1.0 - 2.0 * a) * (-a).exp()
}

/// 時間序列在單一頻率的傅立葉和（f64 累加），回傳（實部, 虛部）。
pub fn dft(trace: &[f32], dt: f64, freq: f64) -> (f64, f64) {
    let w = 2.0 * std::f64::consts::PI * freq * dt;
    trace
        .iter()
        .enumerate()
        .fold((0.0, 0.0), |(re, im), (n, &v)| {
            let (s, c) = (w * n as f64).sin_cos();
            (re + f64::from(v) * c, im + f64::from(v) * s)
        })
}
