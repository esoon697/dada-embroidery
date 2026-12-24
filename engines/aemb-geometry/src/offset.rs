//! Polygon offset helper shared by pull compensation and underlay.

use crate::point::Point;

fn signed_area(points: &[Point]) -> f64 {
    let len = points.len();
    if len < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..len {
        let current = points[i];
        let next = points[(i + 1) % len];
        sum += current.x * next.y - next.x * current.y;
    }
    sum / 2.0
}

/// Offset a closed ring by `distance_mm` (miter offset matching TS `insetRing`).
///
/// Positive distance moves toward the interior for a positive-area ring;
/// negative distance expands outward. Degenerate inputs (fewer than 3 points or
/// distance == 0) are copied unchanged. The miter denominator is clamped to
/// 0.35 to avoid spikes at sharp corners.
pub fn inset_ring(ring: &[Point], distance_mm: f64) -> Vec<Point> {
    if ring.len() < 3 || distance_mm == 0.0 {
        return ring.to_vec();
    }
    let orientation = if signed_area(ring) >= 0.0 { 1.0 } else { -1.0 };
    let len = ring.len();
    let mut result = Vec::with_capacity(len);
    for i in 0..len {
        let prev = ring[(i + len - 1) % len];
        let current = ring[i];
        let next = ring[(i + 1) % len];
        let prev_dir = (current - prev).normalized().unwrap_or(Point::ZERO);
        let next_dir = (next - current).normalized().unwrap_or(Point::ZERO);
        let prev_normal = Point::new(-prev_dir.y * orientation, prev_dir.x * orientation);
        let next_normal = Point::new(-next_dir.y * orientation, next_dir.x * orientation);
        let miter = (prev_normal + next_normal).normalized().unwrap_or(Point::ZERO);
        let denominator = miter.dot(next_normal).max(0.35);
        let scale = distance_mm / denominator;
        result.push(Point::new(
            current.x + miter.x * scale,
            current.y + miter.y * scale,
        ));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, y: f64, size: f64) -> Vec<Point> {
        vec![
            Point::new(x, y),
            Point::new(x + size, y),
            Point::new(x + size, y + size),
            Point::new(x, y + size),
        ]
    }

    #[test]
    fn degenerate_inputs_are_copied() {
        let line = vec![Point::new(0.0, 0.0), Point::new(10.0, 0.0)];
        assert_eq!(inset_ring(&line, 0.5), line);
        let ring = square(0.0, 0.0, 10.0);
        assert_eq!(inset_ring(&ring, 0.0), ring);
    }

    #[test]
    fn positive_distance_insets_positive_area_ring() {
        // Positive shoelace area is clockwise on screen; inset moves toward interior.
        let ring = square(0.0, 0.0, 10.0);
        let inset = inset_ring(&ring, 1.0);
        assert!(inset[0].approx_eq(Point::new(1.0, 1.0), 1e-12));
        assert!(inset[1].approx_eq(Point::new(9.0, 1.0), 1e-12));
        assert!(inset[2].approx_eq(Point::new(9.0, 9.0), 1e-12));
        assert!(inset[3].approx_eq(Point::new(1.0, 9.0), 1e-12));
    }

    #[test]
    fn negative_distance_expands_outward() {
        let ring = square(0.0, 0.0, 10.0);
        let expanded = inset_ring(&ring, -0.5);
        assert!(expanded[0].approx_eq(Point::new(-0.5, -0.5), 1e-12));
        assert!(expanded[2].approx_eq(Point::new(10.5, 10.5), 1e-12));
    }
}
