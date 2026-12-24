//! Coordinate and precision rules shared by all engine modules.

/// Canonical coordinate system constants (mirrored in the canonical plan DTO).
pub const CANONICAL_UNITS: &str = "mm";
pub const CANONICAL_ORIGIN: &str = "top-left";
pub const CANONICAL_Y_AXIS: &str = "down";

/// Tolerance for geometric predicates (point on segment, winding, equality).
pub const COORD_EPSILON: f64 = 1e-9;
/// Largest accepted absolute coordinate in millimetres.
pub const MAX_COORD_MM: f64 = 10_000.0;
/// Stitch builder ignores moves shorter than this distance (0.01 mm).
pub const STITCH_MIN_DISTANCE_MM: f64 = 0.01;
/// Resampling never uses a step below 0.1 mm.
pub const RESAMPLE_MIN_STEP_MM: f64 = 0.1;
/// Canonical stitch coordinates are rounded to 0.01 mm.
pub const STITCH_COORD_DECIMALS: u32 = 2;
/// Statistics (bounds, travel, lengths) are rounded to 0.001 mm.
pub const STATISTICS_DECIMALS: u32 = 3;
/// Default ring dedupe tolerance (matches TS geometry `dedupeRing`).
pub const DEDUPE_TOLERANCE_MM: f64 = 1e-4;

pub const MM_PER_INCH: f64 = 25.4;
/// Tajima DST machine units per millimetre (1/10 mm); codec boundary only.
pub const DST_UNITS_PER_MM: f64 = 10.0;

/// Normalize negative zero to positive zero so JSON output is stable.
#[inline]
pub fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

/// JavaScript `Math.round` compatible rounding: halves go toward +infinity.
///
/// TS code uses `Math.round(value * 10^digits) / 10^digits`; matching that
/// exactly is required for Builtin-vs-Rust parity on negative coordinates.
#[inline]
pub fn js_round(value: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    (value + 0.5).floor()
}

/// Round a millimetre value to `digits` decimal places using JS semantics.
#[inline]
pub fn round_mm(value: f64, digits: u32) -> f64 {
    if !value.is_finite() {
        return value;
    }
    let factor = 10_f64.powi(digits as i32);
    normalize_zero(js_round(value * factor) / factor)
}

/// Canonical stitch coordinate rounding (0.01 mm).
#[inline]
pub fn round_stitch_coord(value: f64) -> f64 {
    round_mm(value, STITCH_COORD_DECIMALS)
}

/// Canonical statistics rounding (0.001 mm).
#[inline]
pub fn round_stat(value: f64) -> f64 {
    round_mm(value, STATISTICS_DECIMALS)
}

#[inline]
pub fn approx_equal(a: f64, b: f64, eps: f64) -> bool {
    (a - b).abs() <= eps
}

#[inline]
pub fn clamp(value: f64, min: f64, max: f64) -> f64 {
    if value < min {
        min
    } else if value > max {
        max
    } else {
        value
    }
}

/// True when a value is a finite millimetre coordinate within canonical limits.
#[inline]
pub fn valid_coordinate(value: f64) -> bool {
    value.is_finite() && value.abs() <= MAX_COORD_MM
}

/// JavaScript/V8-compatible trigonometry helpers (fdlibm-style via `libm`).
///
/// V8's Math.sin/cos/tan/atan2 are fdlibm-based; the system MSVC libm can
/// differ by 1 ulp (e.g. sin(45°) = 0.7071067811865476 vs JS 0.7071067811865475),
/// which flips 0.01 mm rounding at half-way coordinates. Using the `libm` crate
/// keeps Rust geometry bit-compatible with the TypeScript Builtin reference.
pub mod js_math {
    use std::f64::consts::PI;

    #[inline]
    pub fn radians(degrees: f64) -> f64 {
        // Match TS `(degrees * Math.PI) / 180` operation order.
        (degrees * PI) / 180.0
    }

    #[inline]
    pub fn sin_deg(degrees: f64) -> f64 {
        libm::sin(radians(degrees))
    }

    #[inline]
    pub fn cos_deg(degrees: f64) -> f64 {
        libm::cos(radians(degrees))
    }

    #[inline]
    pub fn tan_deg(degrees: f64) -> f64 {
        libm::tan(radians(degrees))
    }

    #[inline]
    pub fn atan2(y: f64, x: f64) -> f64 {
        libm::atan2(y, x)
    }

    #[inline]
    pub fn cos(radians: f64) -> f64 {
        libm::cos(radians)
    }

    #[inline]
    pub fn sin(radians: f64) -> f64 {
        libm::sin(radians)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_round_semantics_match_typescript() {
        assert_eq!(round_mm(1.5, 0), 2.0);
        assert_eq!(round_mm(-1.5, 0), -1.0);
        assert_eq!(round_mm(-1.6, 0), -2.0);
        assert_eq!(round_mm(-0.5, 0), 0.0);
        assert!(round_mm(-0.5, 0).is_sign_positive());
        assert_eq!(round_mm(1.23456, 2), 1.23);
        assert_eq!(round_mm(-1.23456, 2), -1.23);
        assert_eq!(round_stitch_coord(-0.001), 0.0);
        assert_eq!(round_stat(12.3456), 12.346);
        assert_eq!(round_mm(-0.0, 3), 0.0);
    }

    #[test]
    fn non_finite_values_pass_through_unchanged() {
        assert!(round_mm(f64::NAN, 2).is_nan());
        assert!(round_mm(f64::INFINITY, 2).is_infinite());
    }

    #[test]
    fn coordinate_limits_are_enforced() {
        assert!(valid_coordinate(0.0));
        assert!(valid_coordinate(-10_000.0));
        assert!(!valid_coordinate(10_000.001));
        assert!(!valid_coordinate(f64::NAN));
        assert!(!valid_coordinate(f64::INFINITY));
    }
}
