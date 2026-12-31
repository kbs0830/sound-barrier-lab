//! 交錯網格 FDTD：聲壓 p 在格子中心，vx、vy 在格邊。
//! 預設單精度（和 `src/gpu/fdtd.wgsl` 同一套算式）；`Sim<f64>` 只用來量單精度的捨入誤差。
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
use std::ops::{Add, AddAssign, Mul, Sub, SubAssign};

/// 求解器用的浮點數：f32 或 f64。
pub trait Real:
    Copy
    + Default
    + Into<f64>
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + AddAssign
    + SubAssign
{
    fn of(v: f64) -> Self;
}

impl Real for f32 {
    fn of(v: f64) -> f32 {
        v as f32
    }
}

impl Real for f64 {
    fn of(v: f64) -> f64 {
        v
    }
}

/// 格邊速度的更新式：v ← a·v − b·Δp − c·w，接著 w ← d·w + e·v。w 是每個格邊自己的記憶變數。
/// 一般空氣的格邊是 a = 1、b = dt/(ρ·dx)、其餘 0。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceLaw {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
}

impl FaceLaw {
    /// 速度永遠是 0。
    pub const RIGID: FaceLaw = FaceLaw {
        a: 0.0,
        b: 0.0,
        c: 0.0,
        d: 0.0,
        e: 0.0,
    };
}

/// 填進格子的介質。solid：格子裡沒有聲場，`law` 用在它和空氣相鄰的格邊；
/// 否則聲音可以穿過，`law` 用在碰到這種格子的每一個格邊。
#[derive(Debug, Clone, Copy)]
pub struct Medium {
    pub solid: bool,
    pub law: FaceLaw,
}

/// 格邊規則的編號：0 是空氣、1 是剛性、2 起是 `set_media` 給的介質。
const LAW_RIGID: u8 = 1;
/// 編號上限；給 WGSL 的表也是這個大小。
pub const MAX_LAWS: usize = 16;

/// 不走一般更新式的格邊。
struct Special<T> {
    /// 在 vx 或 vy 裡的索引
    k: usize,
    /// 索引較小那一側與較大那一側的格子
    lo: usize,
    hi: usize,
    law: u8,
    memory: T,
    next: T,
}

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
struct Strip<T> {
    lo: usize,
    b: Vec<T>,
    a: Vec<T>,
    psi: Vec<T>,
}

pub struct Sim<T = f32> {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dt: f64,
    /// 整個網格（含 CPML）左下角的座標。
    ox: f64,
    oy: f64,
    pub p: Vec<T>,
    pub vx: Vec<T>,
    pub vy: Vec<T>,
    laws: Vec<FaceLaw>,
    special_x: Vec<Special<T>>,
    special_y: Vec<Special<T>>,
    solid: Vec<usize>,
    vx_strips: Vec<Strip<T>>,
    px_strips: Vec<Strip<T>>,
    vy_strips: Vec<Strip<T>>,
    py_strips: Vec<Strip<T>>,
}

/// 雙線性內插用的四個格子與權重。
#[derive(Debug, Clone, Copy)]
pub struct Probe {
    pub idx: [usize; 4],
    pub w: [f32; 4],
}

impl<T: Real> Sim<T> {
    pub fn new(cfg: Config) -> Result<Sim<T>, Error> {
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
        let coeff = |depth: f64| -> (T, T) {
            let u = (depth / cfg.pml_cells as f64).clamp(0.0, 1.0);
            if u <= 0.0 {
                return (T::default(), T::default());
            }
            let sigma_max = -f64::from(PML_ORDER + 1) * C * PML_R0.ln() / (2.0 * thick);
            let sigma = sigma_max * u.powi(PML_ORDER);
            let alpha = PML_ALPHA_MAX * (1.0 - u);
            let decay = (-(sigma + alpha) * dt).exp();
            (T::of(decay), T::of(sigma / (sigma + alpha) * (decay - 1.0)))
        };
        // 兩側的 CPML。n 是這個方向的格數，other 是另一個方向的格數。
        let strips =
            |n: usize, other: usize, low: usize, high: usize, faces: bool| -> Vec<Strip<T>> {
                let shift = if faces { 0.0 } else { 0.5 };
                let mut out = Vec::new();
                let mut push = |lo: usize, hi: usize, depth: &dyn Fn(f64) -> f64| {
                    let (mut bs, mut aa) = (Vec::new(), Vec::new());
                    for i in lo..hi {
                        let (bv, av) = coeff(depth(i as f64 + shift));
                        bs.push(bv);
                        aa.push(av);
                    }
                    let psi = vec![T::default(); (hi - lo) * other];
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
            p: vec![T::default(); nx * ny],
            vx: vec![T::default(); (nx + 1) * ny],
            vy: vec![T::default(); nx * (ny + 1)],
            laws: vec![
                FaceLaw {
                    a: 1.0,
                    b: dt / (RHO * cfg.dx),
                    ..FaceLaw::RIGID
                },
                FaceLaw::RIGID,
            ],
            special_x: Vec::new(),
            special_y: Vec::new(),
            solid: Vec::new(),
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
                let hi = j * self.nx + i;
                self.special_x.push(Special {
                    k: j * (self.nx + 1) + i,
                    lo: hi - 1,
                    hi,
                    law: LAW_RIGID,
                    memory: T::default(),
                    next: T::default(),
                });
            }
        }
    }

    /// 填介質。cells 每格一個數字：0 是空氣，m 是 media[m − 1]。會取代之前的牆與介質。
    pub fn set_media(&mut self, media: &[Medium], cells: &[u8]) -> Result<(), Error> {
        if cells.len() != self.p.len()
            || media.len() + 2 > MAX_LAWS
            || cells.iter().any(|&m| usize::from(m) > media.len())
        {
            return Err(Error::OutOfRange);
        }
        self.laws.truncate(2);
        self.laws.extend(media.iter().map(|m| m.law));
        let is_solid = |m: u8| m > 0 && media[usize::from(m) - 1].solid;
        // 兩側格子的介質決定格邊規則；0 表示一般空氣
        let law = |a: u8, b: u8| match (is_solid(a), is_solid(b)) {
            (true, true) => LAW_RIGID,
            (true, false) => a + 1,
            (false, true) => b + 1,
            (false, false) => match a.max(b) {
                0 => 0,
                m => m + 1,
            },
        };
        let special = |k: usize, lo: usize, hi: usize| {
            let law = law(cells[lo], cells[hi]);
            (law != 0).then(|| Special {
                k,
                lo,
                hi,
                law,
                memory: T::default(),
                next: T::default(),
            })
        };
        let (nx, ny) = (self.nx, self.ny);
        self.special_x = (0..ny)
            .flat_map(|j| (1..nx).map(move |i| (j, i)))
            .filter_map(|(j, i)| special(j * (nx + 1) + i, j * nx + i - 1, j * nx + i))
            .collect();
        self.special_y = (nx..nx * ny)
            .filter_map(|k| special(k, k - nx, k))
            .collect();
        self.solid = (0..nx * ny).filter(|&k| is_solid(cells[k])).collect();
        Ok(())
    }

    /// 給 WGSL 的每格代碼：位元 0–7 是左邊格邊的規則、8–15 是下邊格邊的規則、16 是實心。
    pub fn packed_cells(&self) -> Vec<u32> {
        let mut out = vec![0_u32; self.p.len()];
        for s in &self.special_x {
            out[s.hi] |= u32::from(s.law);
        }
        for s in &self.special_y {
            out[s.hi] |= u32::from(s.law) << 8;
        }
        for &k in &self.solid {
            out[k] |= 1 << 16;
        }
        out
    }

    /// 給 WGSL 的係數表：先是 MAX_LAWS 組規則（每組 8 個數：a b c d e 0 0 0），
    /// 再依序是 vx（nx 組）、p 的 x 方向（nx 組）、vy（ny 組）、p 的 y 方向（ny 組）的 CPML (b, a)。
    pub fn packed_table(&self) -> Vec<f32> {
        let mut out = Vec::new();
        for i in 0..MAX_LAWS {
            let l = self.laws.get(i).copied().unwrap_or(FaceLaw::RIGID);
            out.extend([l.a, l.b, l.c, l.d, l.e, 0.0, 0.0, 0.0].map(|v| v as f32));
        }
        for (strips, n) in [
            (&self.vx_strips, self.nx),
            (&self.px_strips, self.nx),
            (&self.vy_strips, self.ny),
            (&self.py_strips, self.ny),
        ] {
            let mut part = vec![0.0_f32; 2 * n];
            for s in strips {
                for (k, (&b, &a)) in s.b.iter().zip(&s.a).enumerate() {
                    part[2 * (s.lo + k)] = b.into() as f32;
                    part[2 * (s.lo + k) + 1] = a.into() as f32;
                }
            }
            out.extend(part);
        }
        out
    }

    /// 速度與聲壓更新式的係數 dt/(ρ·dx) 與 ρc²·dt/dx。
    pub fn coefficients(&self) -> (f64, f64) {
        (self.dt / (RHO * self.dx), RHO * C * C * self.dt / self.dx)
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

    pub fn sample(&self, probe: &Probe) -> T {
        probe
            .idx
            .iter()
            .zip(probe.w)
            .fold(T::default(), |sum, (&k, w)| {
                sum + self.p[k] * T::of(f64::from(w))
            })
    }

    /// 軟聲源：加到 p 上，不覆蓋。
    pub fn inject(&mut self, probe: &Probe, value: f64) {
        for (&k, w) in probe.idx.iter().zip(probe.w) {
            self.p[k] += T::of(value) * T::of(f64::from(w));
        }
    }

    /// 前進一步：先更新速度，再更新聲壓。
    pub fn step(&mut self) {
        self.update_velocity();
        self.update_pressure();
    }

    fn update_velocity(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let cv = T::of(self.dt / (RHO * self.dx));
        // 特殊格邊先用舊的速度算好，一般更新跑完再蓋上去
        for (list, v) in [
            (&mut self.special_x, &self.vx),
            (&mut self.special_y, &self.vy),
        ] {
            for s in list {
                let l = &self.laws[usize::from(s.law)];
                s.next = T::of(l.a) * v[s.k]
                    - T::of(l.b) * (self.p[s.hi] - self.p[s.lo])
                    - T::of(l.c) * s.memory;
                s.memory = T::of(l.d) * s.memory + T::of(l.e) * s.next;
            }
        }
        for (vx, p) in self
            .vx
            .chunks_exact_mut(nx + 1)
            .zip(self.p.chunks_exact(nx))
        {
            for ((v, hi), lo) in vx[1..nx].iter_mut().zip(&p[1..]).zip(&p[..nx - 1]) {
                *v -= cv * (*hi - *lo);
            }
        }
        for j in 1..ny {
            let (lo, hi) = self.p[(j - 1) * nx..(j + 1) * nx].split_at(nx);
            for ((v, hi), lo) in self.vy[j * nx..(j + 1) * nx].iter_mut().zip(hi).zip(lo) {
                *v -= cv * (*hi - *lo);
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
                    *psi = b * *psi + a * (*hi - *lo);
                    *v -= cv * *psi;
                }
            }
        }
        for s in &self.special_x {
            self.vx[s.k] = s.next;
        }
        for s in &self.special_y {
            self.vy[s.k] = s.next;
        }
    }

    fn update_pressure(&mut self) {
        let nx = self.nx;
        let cp = T::of(RHO * C * C * self.dt / self.dx);
        for (j, p) in self.p.chunks_exact_mut(nx).enumerate() {
            let vx = &self.vx[j * (nx + 1)..(j + 1) * (nx + 1)];
            let lo = &self.vy[j * nx..(j + 1) * nx];
            let hi = &self.vy[(j + 1) * nx..(j + 2) * nx];
            for ((((p, l), r), lo), hi) in p.iter_mut().zip(&vx[..nx]).zip(&vx[1..]).zip(lo).zip(hi)
            {
                *p -= cp * ((*r - *l) + (*hi - *lo));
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
                    *psi = b * *psi + a * (*hi - *lo);
                    *p -= cp * *psi;
                }
            }
        }
        for &k in &self.solid {
            self.p[k] = T::default();
        }
    }

    /// 剛性邊界與零厚度剛性牆下的離散能量（每單位長度）：p²/(2ρc²) 加上 ρ/2·v(n−½)·v(n+½)。
    /// 蛙跳格式守恆的是這個量；直接把 p² 與 v² 相加會隨時間擺動。
    pub fn energy(&self) -> f64 {
        let nx = self.nx;
        let cv = self.dt / (RHO * self.dx);
        let potential: f64 =
            self.p.iter().map(|&p| p.into().powi(2)).sum::<f64>() / (2.0 * RHO * C * C);
        let mut wall = vec![false; self.vx.len()];
        for s in &self.special_x {
            wall[s.k] = true;
        }
        let mut kinetic = 0.0;
        for j in 0..self.ny {
            for i in 1..nx {
                let k = j * (nx + 1) + i;
                if !wall[k] {
                    let v: f64 = self.vx[k].into();
                    let dp: f64 = self.p[j * nx + i].into() - self.p[j * nx + i - 1].into();
                    kinetic += v * (v - cv * dp);
                }
            }
        }
        for j in 1..self.ny {
            for i in 0..nx {
                let v: f64 = self.vy[j * nx + i].into();
                let dp: f64 = self.p[j * nx + i].into() - self.p[(j - 1) * nx + i].into();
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
        other: Option<(&Sim<T>, usize, usize)>,
    ) -> f64 {
        let (i0, j0, w, h) = region;
        let pot = 1.0 / (2.0 * RHO * C * C);
        let kin = 0.5 * RHO;
        let mut sum = 0.0;
        for j in j0..j0 + h {
            for i in i0..i0 + w {
                let mut p: f64 = self.p[j * self.nx + i].into();
                let mut u: f64 = self.vx[j * (self.nx + 1) + i].into();
                let mut v: f64 = self.vy[j * self.nx + i].into();
                if let Some((o, di, dj)) = other {
                    let (oi, oj) = (i + di - i0, j + dj - j0);
                    p -= Into::<f64>::into(o.p[oj * o.nx + oi]);
                    u -= Into::<f64>::into(o.vx[oj * (o.nx + 1) + oi]);
                    v -= Into::<f64>::into(o.vy[oj * o.nx + oi]);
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
pub fn dft<T: Real>(trace: &[T], dt: f64, freq: f64) -> (f64, f64) {
    let w = 2.0 * std::f64::consts::PI * freq * dt;
    trace
        .iter()
        .enumerate()
        .fold((0.0, 0.0), |(re, im), (n, &v)| {
            let (s, c) = (w * n as f64).sin_cos();
            (re + v.into() * c, im + v.into() * s)
        })
}
