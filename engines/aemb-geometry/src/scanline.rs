//! Scanline spans and principal-axis helpers shared by fill, satin and underlay.

use crate::point::Point;
use std::cmp::Ordering;

/// Intersect rings (even-odd) with the horizontal line `y`; sorted x crossings.
pub fn scanline_intersections(rings: &[Vec<Point>], y: f64) -> Vec<f64> {
    let mut xs = Vec::new();
    for ring in rings {
        let len = ring.len();
        if len == 0 {
            continue;
        }
        for i in 0..len {
            let a = ring[i];
            let b = ring[(i + 1) % len];
            if (a.y <= y && b.y > y) || (b.y <= y && a.y > y) {
                let t = (y - a.y) / (b.y - a.y);
                xs.push(a.x + (b.x - a.x) * t);
            }
        }
    }
    xs.sort_by(|left, right| left.partial_cmp(right).unwrap_or(Ordering::Equal));
    xs
}

/// Pair horizontal scanline crossings into even-odd interior spans.
pub fn spans_at(rings: &[Vec<Point>], y: f64) -> Vec<(f64, f64)> {
    let xs = scanline_intersections(rings, y);
    let mut spans = Vec::new();
    let mut i = 0;
    while i + 1 < xs.len() {
        let start = xs[i];
        let end = xs[i + 1];
        if end - start > 1e-6 {
            spans.push((start, end));
        }
        i += 2;
    }
    spans
}

/// Active edge table for monotonically increasing fill rows. Keep original
/// endpoint order to match the arithmetic of independent scanline queries.
pub struct ScanlineSweep {
    pending: Vec<(Point, Point)>,
    active: Vec<(Point, Point)>,
    crossings: Vec<f64>,
    spans: Vec<(f64, f64)>,
}

impl ScanlineSweep {
    pub fn new(rings: &[Vec<Point>]) -> Self {
        let mut pending = Vec::new();
        for ring in rings {
            for (i, &a) in ring.iter().enumerate() {
                let b = ring[(i + 1) % ring.len()];
                if a.y != b.y {
                    pending.push((a, b));
                }
            }
        }
        pending.sort_unstable_by(|(a, b), (c, d)| c.y.min(d.y).total_cmp(&a.y.min(b.y)));
        Self { pending, active: Vec::new(), crossings: Vec::new(), spans: Vec::new() }
    }

    pub fn advance(&mut self, y: f64) -> &mut [(f64, f64)] {
        while let Some(&(a, b)) = self.pending.last() {
            if a.y.min(b.y) > y {
                break;
            }
            self.pending.pop();
            self.active.push((a, b));
        }
        self.active.retain(|(a, b)| a.y.max(b.y) > y);
        self.crossings.clear();
        for &(a, b) in &self.active {
            let t = (y - a.y) / (b.y - a.y);
            self.crossings.push(a.x + (b.x - a.x) * t);
        }
        self.crossings.sort_unstable_by(f64::total_cmp);
        self.spans.clear();
        for pair in self.crossings.chunks_exact(2) {
            if pair[1] - pair[0] > 1e-6 {
                self.spans.push((pair[0], pair[1]));
            }
        }
        &mut self.spans
    }
}

/// Intersect rings (even-odd) with the vertical line `x`; sorted y crossings.
pub fn vertical_intersections(rings: &[Vec<Point>], x: f64) -> Vec<f64> {
    let mut ys = Vec::new();
    for ring in rings {
        let len = ring.len();
        if len == 0 {
            continue;
        }
        for i in 0..len {
            let a = ring[i];
            let b = ring[(i + 1) % len];
            if (a.x <= x && b.x > x) || (b.x <= x && a.x > x) {
                let t = (x - a.x) / (b.x - a.x);
                ys.push(a.y + (b.y - a.y) * t);
            }
        }
    }
    ys.sort_by(|left, right| left.partial_cmp(right).unwrap_or(Ordering::Equal));
    ys
}

/// Pair vertical crossings into even-odd spans (TS `verticalSpans`).
pub fn vertical_spans(rings: &[Vec<Point>], x: f64) -> Vec<(f64, f64)> {
    let ys = vertical_intersections(rings, x);
    let mut spans = Vec::new();
    let mut i = 0;
    while i + 1 < ys.len() {
        let start = ys[i];
        let end = ys[i + 1];
        if end - start > 1e-6 {
            spans.push((start, end));
        }
        i += 2;
    }
    spans
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PrincipalAxis {
    pub center: Point,
    pub angle: f64,
    pub length: f64,
    pub width: f64,
}

/// Principal axis angle (degrees, image/Y-down coordinates) of boundary points.
/// Matches TS `principalAxis` exactly (including `atan2(2*sxy, sxx-syy)/2`).
pub fn principal_axis(points: &[Point]) -> PrincipalAxis {
    if points.is_empty() {
        return PrincipalAxis {
            center: Point::ZERO,
            angle: 0.0,
            length: 0.0,
            width: 0.0,
        };
    }
    let mut mean_x = 0.0;
    let mut mean_y = 0.0;
    for point in points {
        mean_x += point.x;
        mean_y += point.y;
    }
    mean_x /= points.len() as f64;
    mean_y /= points.len() as f64;
    let mut sxx = 0.0;
    let mut syy = 0.0;
    let mut sxy = 0.0;
    for point in points {
        let dx = point.x - mean_x;
        let dy = point.y - mean_y;
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
    }
    let angle_rad = 0.5 * crate::coordinate::js_math::atan2(2.0 * sxy, sxx - syy);
    let angle = angle_rad * 180.0 / std::f64::consts::PI;
    let mut min_along = f64::INFINITY;
    let mut max_along = f64::NEG_INFINITY;
    let mut min_across = f64::INFINITY;
    let mut max_across = f64::NEG_INFINITY;
    let cos = crate::coordinate::js_math::cos(angle_rad);
    let sin = crate::coordinate::js_math::sin(angle_rad);
    for point in points {
        let dx = point.x - mean_x;
        let dy = point.y - mean_y;
        let along = dx * cos + dy * sin;
        let across = -dx * sin + dy * cos;
        if along < min_along {
            min_along = along;
        }
        if along > max_along {
            max_along = along;
        }
        if across < min_across {
            min_across = across;
        }
        if across > max_across {
            max_across = across;
        }
    }
    PrincipalAxis {
        center: Point::new(mean_x, mean_y),
        angle,
        length: max_along - min_along,
        width: max_across - min_across,
    }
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
    fn sweep_matches_independent_rows_at_vertices_and_holes() {
        let rings = vec![
            square(0., 0., 15.), square(4., 4., 2.),
            vec![Point::new(8., 1.), Point::new(13., 7.), Point::new(8., 11.)],
        ];
        let mut sweep = ScanlineSweep::new(&rings);
        for row in -5..=65 {
            let y = row as f64 / 4.;
            assert_eq!(sweep.advance(y), spans_at(&rings, y));
        }
    }

    #[test]
    fn horizontal_spans_with_hole() {
        let rings = vec![square(0.0, 0.0, 10.0), square(4.0, 4.0, 2.0)];
        assert_eq!(spans_at(&rings, 2.0), vec![(0.0, 10.0)]);
        assert_eq!(spans_at(&rings, 5.0), vec![(0.0, 4.0), (6.0, 10.0)]);
        assert!(spans_at(&rings, 11.0).is_empty());
        assert_eq!(scanline_intersections(&[square(0.0, 0.0, 10.0)], 5.0), vec![0.0, 10.0]);
    }

    #[test]
    fn vertical_spans_match_horizontal_symmetry() {
        let rings = vec![square(0.0, 0.0, 10.0), square(4.0, 4.0, 2.0)];
        assert_eq!(vertical_spans(&rings, 2.0), vec![(0.0, 10.0)]);
        assert_eq!(vertical_spans(&rings, 5.0), vec![(0.0, 4.0), (6.0, 10.0)]);
        assert!(vertical_spans(&rings, 11.0).is_empty());
    }

    #[test]
    fn principal_axis_of_horizontal_rectangle() {
        let points = square(0.0, 0.0, 40.0);
        let axis = principal_axis(&points);
        assert!(axis.center.approx_eq(Point::new(20.0, 20.0), 1e-12));
        // Square has sxx == syy and sxy == 0: atan2(0, 0) == 0.
        assert_eq!(axis.angle, 0.0);
        assert!((axis.length - 40.0).abs() < 1e-9);
        assert!((axis.width - 40.0).abs() < 1e-9);

        let empty = principal_axis(&[]);
        assert_eq!(empty.center, Point::ZERO);
        assert_eq!(empty.length, 0.0);
    }

    #[test]
    fn principal_axis_of_vertical_rectangle() {
        let points = vec![
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 40.0),
            Point::new(0.0, 40.0),
        ];
        let axis = principal_axis(&points);
        assert!((axis.angle.abs() - 90.0).abs() < 1e-9);
        assert!((axis.length - 40.0).abs() < 1e-9);
        assert!((axis.width - 10.0).abs() < 1e-9);
    }
}
