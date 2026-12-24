//! Deterministic polyline resampling (matches TS `resamplePolyline`).

use crate::coordinate::RESAMPLE_MIN_STEP_MM;
use crate::point::Point;
use crate::ring::Ring;

/// Resample a polyline so consecutive points are at most `max_spacing` apart.
///
/// Every segment is divided into `max(1, ceil(segment_length / step))` equal
/// parts; the start point is kept and each segment includes its end point.
/// `step` is clamped to at least `RESAMPLE_MIN_STEP_MM` (0.1 mm). A polyline
/// with fewer than two points is copied unchanged.
pub fn resample_polyline(points: &[Point], max_spacing: f64) -> Vec<Point> {
    if points.len() < 2 {
        return points.to_vec();
    }
    let mut result = Vec::with_capacity(points.len());
    result.push(points[0]);
    let step = if max_spacing.is_finite() {
        max_spacing.max(RESAMPLE_MIN_STEP_MM)
    } else {
        RESAMPLE_MIN_STEP_MM
    };
    for pair in points.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let segment_length = a.distance(b);
        if !segment_length.is_finite() {
            continue;
        }
        let raw_count = (segment_length / step).ceil();
        let count = if raw_count.is_finite() && raw_count >= 1.0 {
            raw_count as usize
        } else {
            1
        };
        for k in 1..=count {
            let t = k as f64 / count as f64;
            result.push(a.lerp(b, t));
        }
    }
    result
}

/// Resample a closed ring: append the first point, then resample.
/// An empty ring yields an empty vector.
pub fn resample_closed_ring(ring: &Ring, max_spacing: f64) -> Vec<Point> {
    if ring.is_empty() {
        return Vec::new();
    }
    resample_polyline(&ring.closed_points(), max_spacing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_inputs_are_copied() {
        let single = [Point::new(1.0, 2.0)];
        assert_eq!(resample_polyline(&single, 2.0), single);
        assert_eq!(resample_polyline(&[], 2.0), Vec::<Point>::new());
        assert_eq!(resample_closed_ring(&Ring::default(), 2.0), Vec::<Point>::new());
    }

    #[test]
    fn splits_segments_by_ceil_count() {
        let points = [Point::new(0.0, 0.0), Point::new(10.0, 0.0)];
        let resampled = resample_polyline(&points, 3.0);
        assert_eq!(resampled.len(), 5);
        assert_eq!(resampled[0], Point::new(0.0, 0.0));
        assert!(resampled[1].approx_eq(Point::new(2.5, 0.0), 1e-12));
        assert!(resampled[2].approx_eq(Point::new(5.0, 0.0), 1e-12));
        assert!(resampled[4].approx_eq(Point::new(10.0, 0.0), 1e-12));
    }

    #[test]
    fn step_is_clamped_to_minimum() {
        let points = [Point::new(0.0, 0.0), Point::new(1.0, 0.0)];
        let resampled = resample_polyline(&points, 0.01);
        assert_eq!(resampled.len(), 11); // 1.0 mm / 0.1 mm + start
        assert!(resampled.last().unwrap().approx_eq(Point::new(1.0, 0.0), 1e-12));
    }

    #[test]
    fn closed_ring_appends_start_and_resamples_closing_segment() {
        let ring = Ring::from_xy([[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]);
        let resampled = resample_closed_ring(&ring, 5.0);
        assert_eq!(resampled.len(), 9);
        assert_eq!(resampled[0], Point::new(0.0, 0.0));
        assert_eq!(resampled[8], Point::new(0.0, 0.0));
        assert!(resampled[2].approx_eq(Point::new(10.0, 0.0), 1e-12));
    }

    #[test]
    fn multi_segment_polyline_keeps_vertices() {
        let points = [
            Point::new(20.0, 20.0),
            Point::new(50.0, 30.0),
            Point::new(80.0, 25.0),
            Point::new(100.0, 50.0),
        ];
        let resampled = resample_polyline(&points, 2.5);
        assert_eq!(resampled[0], points[0]);
        assert!(resampled.contains(&points[1]));
        assert!(resampled.contains(&points[2]));
        assert!(resampled.last().unwrap().approx_eq(points[3], 1e-12));
        for pair in resampled.windows(2) {
            assert!(pair[0].distance(pair[1]) <= 2.5 + 1e-9);
        }
    }
}
