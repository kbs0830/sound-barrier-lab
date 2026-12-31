use sbl_core::traffic::*;

#[test]
fn reference_speed_gives_the_table_values() {
    for v in [LIGHT, HEAVY] {
        for band in 0..5 {
            assert_eq!(v.rolling(band, 70.0), v.ar[band]);
            assert_eq!(v.propulsion(band, 70.0), v.ap[band]);
        }
    }
}

/// 手算一格：小客車 1000 Hz、50 km/h。
#[test]
fn worked_example() {
    let rolling: f64 = 100.1 + 32.5 * (50.0_f64 / 70.0).log10();
    let propulsion: f64 = 84.7 - 8.0 * 20.0 / 70.0;
    assert!((rolling - 95.351).abs() < 1e-3 && (propulsion - 82.414).abs() < 1e-3);
    let total = 10.0 * (10f64.powf(rolling / 10.0) + 10f64.powf(propulsion / 10.0)).log10();
    assert!((LIGHT.power(3, 50.0) - total).abs() < 1e-12);
    // 每小時 1000 輛、全部小客車：1000/(1000·50) = 1/50
    let line = emission(50.0, 0.0).unwrap()[3];
    assert!((line - (total - 10.0 * 50f64.log10())).abs() < 1e-12);
}

/// 單一車輛：開得越慢，每個頻帶都越小聲。
#[test]
fn single_vehicle_is_quieter_when_slower() {
    for v in [LIGHT, HEAVY] {
        for band in 0..5 {
            let levels = [90.0, 70.0, 50.0, 30.0].map(|s| v.power(band, s));
            assert!(levels.windows(2).all(|w| w[1] < w[0]), "{band} {levels:?}");
        }
    }
}

/// 輪胎噪音隨車速變化比推進噪音快：低速以推進為主，高速以輪胎為主。
#[test]
fn rolling_takes_over_at_speed() {
    assert!(LIGHT.rolling(3, 50.0) > LIGHT.propulsion(3, 50.0));
    assert!(LIGHT.rolling(0, 30.0) < LIGHT.propulsion(0, 30.0));
    assert!(HEAVY.rolling(3, 30.0) < HEAVY.propulsion(3, 30.0));
    assert!(HEAVY.rolling(3, 90.0) > HEAVY.propulsion(3, 90.0));
}

#[test]
fn heavier_mix_is_louder_and_bad_input_is_rejected() {
    for band in 0..5 {
        let l = [0.0, 0.1, 0.3, 1.0].map(|h| emission(50.0, h).unwrap()[band]);
        assert!(l.windows(2).all(|w| w[1] > w[0]));
    }
    for (v, h) in [
        (10.0, 0.1),
        (140.0, 0.1),
        (f64::NAN, 0.1),
        (50.0, 1.1),
        (50.0, f64::NAN),
    ] {
        assert!(emission(v, h).is_none());
    }
}

/// 固定車流量：聲源的 dB(A) 合計隨車速下降；但大車多時，低頻頻帶在 50 → 30 km/h 反而變大。
/// 這是 CNOSSOS-EU 本來的結果（docs/PHYSICS.md 第 7 節），在這裡固定下來，免得被當成錯誤修掉。
#[test]
fn constant_flow_total_falls_but_low_bands_may_rise() {
    let total = |v, heavy| {
        let e = emission(v, heavy).unwrap();
        sum_db((0..5).map(|b| e[b] + A_WEIGHT[b]))
    };
    for heavy in [0.0, 0.1, 0.3, 1.0] {
        assert!(total(70.0, heavy) > total(50.0, heavy));
        assert!(total(50.0, heavy) > total(30.0, heavy));
    }
    assert!(emission(30.0, 0.1).unwrap()[0] > emission(50.0, 0.1).unwrap()[0]);
    assert!(emission(30.0, 0.0).unwrap()[0] < emission(50.0, 0.0).unwrap()[0]);
}
