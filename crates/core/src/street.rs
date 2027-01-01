//! 街道剖面：一條車道（線聲源）、一道隔音設施、一面建築外牆、各樓層的接收點（地面道路三個，高架五個）。
//! 尺寸都是示範用的假設，列在 docs/PHYSICS.md 第 6 節。

use crate::fdtd::{Config, Edges, Medium, PML_CELLS, Sim};
use crate::materials::{ABSORBER_ALPHA, Foliage, SIGMA_GRASS, SIGMA_HARD, Surface};
use crate::shot::Shot;
use crate::{C, CFL, Error};

/// CNOSSOS-EU：等效聲源在路面上方 0.05 m。
pub const SOURCE: (f64, f64) = (-5.0, 0.05);
/// 建築外牆的位置。外牆當成無限高。
pub const FACADE_X: f64 = 10.0;
/// 外牆前 1 m，一、二、三樓窗戶高度。
pub const RECEIVERS: [(f64, f64); 3] = [(9.0, 1.5), (9.0, 4.5), (9.0, 7.5)];
/// 高架橋面離地。
pub const DECK_Y: f64 = 7.0;
/// 橋面板厚度。
pub const DECK_THICKNESS: f64 = 1.0;
/// 高架旁的建築多算到五樓。
pub const RECEIVERS_ELEVATED: [(f64, f64); 5] =
    [(9.0, 1.5), (9.0, 4.5), (9.0, 7.5), (9.0, 10.5), (9.0, 13.5)];
/// 十樓窗戶（1.5 + 9 × 3 m）。網格要加高很多，所以另外跑，不和低樓層一起。理由與檢查見 docs/PHYSICS.md 第 13 節。
pub const RECEIVER_TENTH: [(f64, f64); 1] = [(9.0, 28.5)];
/// 鐵道聲源在軌頂上方 0.5 m；軌頂假設和路面（橋面）齊平。見 docs/PHYSICS.md 第 14 節。
pub const RAIL_SOURCE_HEIGHT: f64 = 0.5;
/// 路面到這裡為止，再往右是一般硬鋪面。
pub const KERB_X: f64 = -1.5;
/// 牆體厚度。
pub const THICKNESS: f64 = 0.2;
/// 聲源子波的峰值頻率：涵蓋 125 到 2000 Hz 八度音程。
pub const PEAK_HZ: f64 = 900.0;
/// 錄多久（以聲音走的公尺數表示）。直立硬牆和外牆平行，聲音在中間來回很久，太短會高估一樓的衰減。
pub const PATH: f64 = 270.0;
/// 沒有設施時只有外牆一面反射，聲音很快就離開，不用錄那麼久。
pub const PATH_OPEN: f64 = 90.0;

const LEFT: f64 = -7.0;
const TOP: f64 = 9.5;
const TOP_ELEVATED: f64 = 15.5;
const TOP_TENTH: f64 = 30.5;
/// T、Y 型頂往兩邊各伸出多少。
const CAP_REACH: f64 = 0.5;
const ARC_RADIUS: f64 = 1.5;
const HEDGE_WIDTH: f64 = 1.0;
const BERM_TOP: f64 = 1.0;
/// 土堤邊坡：高 1、寬 1.5。
const BERM_SLOPE: f64 = 1.5;
/// 土堤上再立弧形牆時，土堤本身的高度。
const BERM_UNDER_ARC: f64 = 1.5;
/// 一排樹：樹冠寬度，與樹冠底離地多高（樹幹不算）。
const CROWN_WIDTH: f64 = 3.0;
const CROWN_BASE: f64 = 2.0;

/// 自己畫的牆最多幾段。
pub const MAX_WALLS: usize = 3;
/// 自己畫的牆：靠建築那一面離聲源多遠（0.1 m 為單位）。下限讓牆面離聲源至少 1 m，上限離接收點 2 m，再近粗格距會差超過 1.2 dB。
pub const WALL_AT: (u32, u32) = (12, 120);
/// 高架時牆只能立在橋面上，橋面到 x = 0 為止。
pub const WALL_AT_ELEVATED: (u32, u32) = (12, 50);
/// 自己畫的牆高度範圍（0.1 m 為單位），和固定位置的直立牆相同。
pub const WALL_HEIGHT: (u32, u32) = (5, 60);
/// 兩段牆的位置至少差多少（0.1 m 為單位）：牆厚 0.2 m，中間的空隙至少 0.5 m。
pub const WALL_SPACING: u32 = 7;

/// 自己畫的一段直立牆，厚 0.2 m。單位是 0.1 m：1/70 m 與 1/40 m 兩種格距都剛好是整數格，不會被四捨五入。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Wall {
    /// 靠建築那一面離聲源的水平距離
    pub at: u32,
    pub height: u32,
}

pub type Walls = [Option<Wall>; MAX_WALLS];

/// 每段都在範圍內、彼此不會太近，而且至少有一段。
pub fn walls_fit(walls: &Walls, site: Site) -> bool {
    let (near, far) = match site {
        Site::Ground => WALL_AT,
        Site::Elevated => WALL_AT_ELEVATED,
    };
    let list = || walls.iter().flatten().enumerate();
    list().count() > 0
        && list().all(|(i, w)| {
            (near..=far).contains(&w.at)
                && (WALL_HEIGHT.0..=WALL_HEIGHT.1).contains(&w.height)
                && list().all(|(j, other)| i == j || w.at.abs_diff(other.at) >= WALL_SPACING)
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    None,
    Vertical,
    TTop,
    YTop,
    /// 往道路彎的四分之一圓
    Arc,
    Berm,
    Hedge,
    /// 土堤頂上立弧形牆；高度從路面算到牆頂
    BermArc,
    /// 一排樹的樹冠
    Trees,
    /// 自己畫的直立牆；`Street::height` 不看
    Walls(Walls),
}

/// 車道在地面，還是在高架橋面。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Site {
    Ground,
    Elevated,
}

impl Shape {
    /// 固定的設施種類（不含自己畫的牆）。
    pub const ALL: [Shape; 9] = [
        Shape::None,
        Shape::Vertical,
        Shape::TTop,
        Shape::YTop,
        Shape::Arc,
        Shape::Berm,
        Shape::Hedge,
        Shape::BermArc,
        Shape::Trees,
    ];

    /// 可用的高度範圍（m）。土堤與綠籬只做低矮的。
    pub fn heights(self) -> (f64, f64) {
        match self {
            Shape::None | Shape::Walls(_) => (0.0, 0.0),
            Shape::Vertical => (0.5, 6.0),
            Shape::TTop | Shape::YTop => (1.5, 6.0),
            Shape::Arc => (2.0, 6.0),
            Shape::Berm => (0.5, 1.5),
            Shape::Hedge => (0.5, 2.0),
            Shape::BermArc => (3.5, 6.0),
            Shape::Trees => (3.0, 6.0),
        }
    }

    /// 土堤與植物不會長在橋面上。
    pub fn fits(self, site: Site) -> bool {
        site == Site::Ground
            || !matches!(
                self,
                Shape::Berm | Shape::Hedge | Shape::BermArc | Shape::Trees
            )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Road {
    /// 密級配瀝青
    Dense,
    /// 多孔隙瀝青
    Porous,
}

/// 同一個剖面的另一種算法：聲源換成鐵道、或接收點換成十樓。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct View {
    pub rail: bool,
    pub tenth: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct Street {
    pub shape: Shape,
    /// 設施頂端高度；`Shape::None` 時不看。
    pub height: f64,
    /// 牆面向道路那一側是否吸音（土堤與綠籬不看）。
    pub absorptive: bool,
    pub road: Road,
    pub site: Site,
}

impl Street {
    /// 比較的基準：沒有設施、密級配瀝青。
    pub const BASELINE: Street = Street {
        shape: Shape::None,
        height: 0.0,
        absorptive: false,
        road: Road::Dense,
        site: Site::Ground,
    };

    /// 路面高度；設施高度從這裡往上算。
    pub fn road_y(&self) -> f64 {
        match self.site {
            Site::Ground => 0.0,
            Site::Elevated => DECK_Y,
        }
    }

    pub fn source(&self) -> (f64, f64) {
        (SOURCE.0, self.road_y() + SOURCE.1)
    }

    pub fn receivers(&self) -> &'static [(f64, f64)] {
        match self.site {
            Site::Ground => &RECEIVERS,
            Site::Elevated => &RECEIVERS_ELEVATED,
        }
    }
}

const HARD: u8 = 1;
const POROUS: u8 = 2;
const ABSORBER: u8 = 3;
const GRASS: u8 = 4;
const LEAVES: u8 = 5;

/// 編號順序和上面的常數一致。
pub fn media(dt: f64, dx: f64) -> [Medium; 5] {
    [
        Surface::porous_ground(SIGMA_HARD).medium(dt, dx),
        Surface::porous_asphalt().medium(dt, dx),
        Surface::flat(ABSORBER_ALPHA).medium(dt, dx),
        Surface::porous_ground(SIGMA_GRASS).medium(dt, dx),
        Foliage::iso9613().medium(dt, dx),
    ]
}

impl Street {
    /// 這個位置是什麼介質；0 是空氣。設施靠建築那一面在 x = 0（土堤、綠籬以 x = 0 為中心）。
    pub fn material(&self, x: f64, y: f64) -> u8 {
        let road = match self.road {
            Road::Porous if x < KERB_X => POROUS,
            _ => HARD,
        };
        if y < 0.0 {
            return if self.site == Site::Ground {
                road
            } else {
                HARD
            };
        }
        if x > FACADE_X {
            return HARD;
        }
        let y = y - self.road_y();
        if y < 0.0 {
            // 橋面板（懸在空中）以外是空氣；鋪面只在上半部
            return match -y / DECK_THICKNESS {
                depth if x > 0.0 || depth > 1.0 => 0,
                depth if depth > 0.5 => HARD,
                _ => road,
            };
        }
        if let Shape::Walls(walls) = &self.shape {
            return walls
                .iter()
                .flatten()
                .find_map(|w| {
                    let from_face = x - (SOURCE.0 + f64::from(w.at) / 10.0);
                    let inside =
                        from_face < 0.0 && from_face > -THICKNESS && y < f64::from(w.height) / 10.0;
                    let road_side = from_face < -THICKNESS / 2.0;
                    inside.then_some(if self.absorptive && road_side {
                        ABSORBER
                    } else {
                        HARD
                    })
                })
                .unwrap_or(0);
        }
        let h = self.height;
        if self.shape == Shape::None || y > h {
            return 0;
        }
        let face = |road_side: bool| {
            if self.absorptive && road_side {
                ABSORBER
            } else {
                HARD
            }
        };
        let stem = x > -THICKNESS && x < 0.0;
        let road_side = x < -THICKNESS / 2.0;
        // 從牆的中線算起的水平距離
        let from_axis = (x + THICKNESS / 2.0).abs();
        match self.shape {
            Shape::Vertical if stem => face(road_side),
            Shape::TTop if y > h - THICKNESS && from_axis < CAP_REACH => HARD,
            Shape::TTop if stem => face(road_side),
            Shape::YTop => {
                // 45 度的兩支手臂：中線在高 h − CAP_REACH 分岔
                let rise = y - (h - CAP_REACH);
                if rise > 0.0 {
                    let near =
                        (from_axis - rise).abs() < THICKNESS * std::f64::consts::FRAC_1_SQRT_2;
                    u8::from(near) * HARD
                } else if stem {
                    face(road_side)
                } else {
                    0
                }
            }
            Shape::BermArc if x.abs() < BERM_TOP / 2.0 + BERM_SLOPE * (BERM_UNDER_ARC - y) => GRASS,
            Shape::Arc | Shape::BermArc => {
                let spring_line = h - ARC_RADIUS;
                if y < spring_line {
                    return if stem { face(road_side) } else { 0 };
                }
                let r = (x + ARC_RADIUS).hypot(y - spring_line);
                if x > -ARC_RADIUS && r < ARC_RADIUS && r > ARC_RADIUS - THICKNESS {
                    face(r < ARC_RADIUS - THICKNESS / 2.0)
                } else {
                    0
                }
            }
            Shape::Berm if x.abs() < BERM_TOP / 2.0 + BERM_SLOPE * (h - y) => GRASS,
            Shape::Hedge if x.abs() < HEDGE_WIDTH / 2.0 => LEAVES,
            Shape::Trees if y > CROWN_BASE && x.abs() < CROWN_WIDTH / 2.0 => LEAVES,
            _ => 0,
        }
    }

    /// 建好模擬（還沒跑）。
    pub fn shot(&self, dx: f64) -> Result<Shot, Error> {
        self.shot_view(dx, View::default())
    }

    pub fn shot_view(&self, dx: f64, view: View) -> Result<Shot, Error> {
        let path = match self.shape {
            Shape::None => PATH_OPEN,
            _ => PATH,
        };
        self.shot_view_with_path(dx, path, view)
    }

    pub fn shot_with_path(&self, dx: f64, path: f64) -> Result<Shot, Error> {
        self.shot_view_with_path(dx, path, View::default())
    }

    pub fn shot_view_with_path(&self, dx: f64, path: f64, view: View) -> Result<Shot, Error> {
        let (low, high) = self.shape.heights();
        let height_ok = match &self.shape {
            Shape::None => true,
            Shape::Walls(walls) => walls_fit(walls, self.site),
            _ => self.height >= low && self.height <= high,
        };
        if !(height_ok && self.shape.fits(self.site) && (1.0 / 80.0..=0.1).contains(&dx)) {
            return Err(Error::OutOfRange);
        }
        let mut sim: Sim = Sim::new(Config {
            dx,
            x0: LEFT,
            // 外牆表面後面留幾格實心
            x1: FACADE_X + 4.0 * dx,
            y0: -2.0 * dx,
            y1: match self.site {
                _ if view.tenth => TOP_TENTH,
                Site::Ground => TOP,
                Site::Elevated => TOP_ELEVATED,
            },
            cfl: CFL,
            edges: Edges {
                left: true,
                right: false,
                bottom: false,
                top: true,
            },
            pml_cells: PML_CELLS,
        })?;
        let cells: Vec<u8> = (0..sim.nx * sim.ny)
            .map(|k| {
                let (x, y) = sim.center(k % sim.nx, k / sim.nx);
                self.material(x, y)
            })
            .collect();
        sim.set_media(&media(sim.dt, dx), &cells)?;
        let steps = (path / C / sim.dt).ceil() as usize;
        let source = if view.rail {
            (SOURCE.0, self.road_y() + RAIL_SOURCE_HEIGHT)
        } else {
            self.source()
        };
        let receivers: &[(f64, f64)] = if view.tenth {
            &RECEIVER_TENTH
        } else {
            self.receivers()
        };
        Shot::new(sim, source, receivers, steps, PEAK_HZ)
    }
}
