//! 單精度與雙精度的差。GPU 只有單精度，先知道捨入誤差有多大，才知道對照要多嚴。

use sbl_core::fdtd::Real;
use sbl_core::scenario::*;
use sbl_core::shot::Shot;

fn max_abs<T: Real>(v: &[T]) -> f64 {
    v.iter().fold(0.0, |m, &x| m.max(x.into().abs()))
}

#[test]
fn single_precision_matches_double() {
    let setup = BarrierSetup::new(geometry(3.0), 1.0 / 40.0);
    let mut single: Shot<f32> = barrier_shot(setup, true).unwrap();
    let mut double: Shot<f64> = barrier_shot(setup, true).unwrap();
    single.advance(usize::MAX);
    double.advance(usize::MAX);
    let diff = |a: &[f32], b: &[f64]| {
        a.iter()
            .zip(b)
            .fold(0.0_f64, |m, (&x, &y)| m.max((f64::from(x) - y).abs()))
    };
    // 最後一步聲音幾乎都離開了，所以聲場的誤差也除以接收訊號的峰值，不除以殘餘聲場自己
    let peak = max_abs(&double.traces);
    let field = diff(&single.sim.p, &double.sim.p) / peak;
    let trace = diff(&single.traces, &double.traces) / peak;
    println!("最後一步聲場 {field:.2e}、接收紀錄 {trace:.2e}（相對於接收訊號峰值）");
    for freq in FREQS {
        let db = single.level(0, freq) - double.level(0, freq);
        println!("{freq} Hz 聲壓級差 {db:+.5} dB");
        assert!(db.abs() < 0.01, "{freq} Hz：{db} dB");
    }
    assert!(field < 1e-4 && trace < 1e-4, "{field:e} {trace:e}");
}
