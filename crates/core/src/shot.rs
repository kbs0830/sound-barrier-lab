//! 一次「發射脈衝、錄下各接收點」的模擬。CPU 與 WebGPU 吃同一份設定、寫同一種紀錄格式。

use crate::Error;
use crate::fdtd::{Probe, Real, Sim, dft, ricker};

pub struct Shot<T = f32> {
    pub sim: Sim<T>,
    pub source: Probe,
    pub probes: Vec<Probe>,
    /// 每一步加進聲源的量。
    pub wave: Vec<f32>,
    /// 接收紀錄，依「步、接收點」排列。
    pub traces: Vec<T>,
    done: usize,
}

impl<T: Real> Shot<T> {
    pub fn new(
        sim: Sim<T>,
        source: (f64, f64),
        receivers: &[(f64, f64)],
        steps: usize,
        peak_hz: f64,
    ) -> Result<Shot<T>, Error> {
        let probes = receivers
            .iter()
            .map(|&(x, y)| sim.probe(x, y))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Shot {
            source: sim.probe(source.0, source.1)?,
            wave: (0..steps)
                .map(|n| ricker(n as f64 * sim.dt, peak_hz) as f32)
                .collect(),
            traces: vec![T::default(); steps * probes.len()],
            probes,
            sim,
            done: 0,
        })
    }

    pub fn steps(&self) -> usize {
        self.wave.len()
    }

    /// 最多再跑 n 步，回傳累計跑了幾步。
    pub fn advance(&mut self, n: usize) -> usize {
        let end = self.steps().min(self.done.saturating_add(n));
        for step in self.done..end {
            self.sim.step();
            self.sim.inject(&self.source, f64::from(self.wave[step]));
            let row = step * self.probes.len();
            for (r, probe) in self.probes.iter().enumerate() {
                self.traces[row + r] = self.sim.sample(probe);
            }
        }
        self.done = end;
        end
    }

    pub fn trace(&self, receiver: usize) -> Vec<T> {
        self.traces
            .iter()
            .skip(receiver)
            .step_by(self.probes.len())
            .copied()
            .collect()
    }

    /// 接收點在單一頻率的聲壓級（dB，基準任意）。
    pub fn level(&self, receiver: usize, freq: f64) -> f64 {
        let (re, im) = dft(&self.trace(receiver), self.sim.dt, freq);
        10.0 * (re * re + im * im).log10()
    }

    /// 給 WGSL 的聲源與接收點：每個 8 個 32 位元字，前四個是格子索引，後四個是權重的位元。
    pub fn packed_probes(&self) -> Vec<u32> {
        std::iter::once(&self.source)
            .chain(&self.probes)
            .flat_map(|p| {
                p.idx
                    .map(|i| i as u32)
                    .into_iter()
                    .chain(p.w.map(f32::to_bits))
            })
            .collect()
    }
}
