//! Closed ring primitive: an ordered list of points treated as a closed loop.

use crate::coordinate::{COORD_EPSILON, DEDUPE_TOLERANCE_MM};
use crate::point::Point;
use crate::rect::Rect;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Ring {
    points: Vec<Point>,
}

impl Ring {
    pub fn new(points: Vec<Point>) -> Self {
        Self { points }
    }

    pub fn from_xy<I: IntoIterator<Item = [f64; 2]>>(points: I) -> Self {
        Self {
            points: points.into_iter().map(Point::from_array).collect(),
        }
    }

    pub fn points(&self) -> &[Point] {
        &self.points
    }

    pub fn points_mut(&mut self) -> &mut Vec<Point> {
        &mut self.points
    }

    pub fn into_points(self) -> Vec<Point> {
        self.points
    }

    pub fn len(&self) -> usize {
        self.points.len()
    }

    pub fn is_empty(&self) -> bool {
        self.points.is_empty()
    }

    pub fn bounds(&self) -> Rect {
        Rect::from_points(self.points.iter().copied())
    }

    /// Shoelace signed area treating the ring as closed.
    /// In the canonical Y-down frame a positive value is clockwise on screen.
    pub fn signed_area(&self) -> f64 {
        let len = self.points.len();
        if len < 3 {
            return 0.0;
        }
        let mut sum = 0.0;
        for i in 0..len {
            let current = self.points[i];
            let next = self.points[(i + 1) % len];
            sum += current.x * next.y - next.x * current.y;
        }
        sum / 2.0
    }

    pub fn area(&self) -> f64 {
        self.signed_area().abs()
    }

    /// Closed perimeter (last point connects back to the first).
    pub fn perimeter_closed(&self) -> f64 {
        let len = self.points.len();
        if len < 2 {
            return 0.0;
        }
        let mut sum = 0.0;
        for i in 0..len {
            sum += self.points[i].distance(self.points[(i + 1) % len]);
        }
        sum
    }

    /// Open polyline length (does not add the closing segment).
    pub fn perimeter_open(&self) -> f64 {
        self.points.windows(2).map(|pair| pair[0].distance(pair[1])).sum()
    }

    /// Polygon centroid; degenerate rings (|signed area| < EPSILON) fall back
    /// to the arithmetic mean of points, empty rings return the origin.
    pub fn centroid(&self) -> Point {
        let len = self.points.len();
        if len == 0 {
            return Point::ZERO;
        }
        let area = self.signed_area();
        if area.abs() < COORD_EPSILON {
            let mut sum_x = 0.0;
            let mut sum_y = 0.0;
            for point in &self.points {
                sum_x += point.x;
                sum_y += point.y;
            }
            return Point::new(sum_x / len as f64, sum_y / len as f64);
        }
        let mut cx = 0.0;
        let mut cy = 0.0;
        for i in 0..len {
            let a = self.points[i];
            let b = self.points[(i + 1) % len];
            let factor = a.x * b.y - b.x * a.y;
            cx += (a.x + b.x) * factor;
            cy += (a.y + b.y) * factor;
        }
        Point::new(cx / (6.0 * area), cy / (6.0 * area))
    }

    /// Ensure winding matches `clockwise` in the canonical Y-down frame
    /// (positive signed area is clockwise on screen). Returns true if reversed.
    pub fn ensure_winding(&mut self, clockwise: bool) -> bool {
        let positive = self.signed_area() > 0.0;
        if positive == clockwise {
            false
        } else {
            self.points.reverse();
            true
        }
    }

    /// Drop consecutive duplicates and a closing duplicate (TS `dedupeRing`).
    pub fn dedupe(&self, tolerance: f64) -> Ring {
        let mut result: Vec<Point> = Vec::with_capacity(self.points.len());
        for point in &self.points {
            match result.last() {
                Some(last) if last.distance(*point) <= tolerance => {}
                _ => result.push(*point),
            }
        }
        if result.len() > 1 {
            let first = result[0];
            let last = *result.last().expect("non-empty");
            if first.distance(last) <= tolerance {
                result.pop();
            }
        }
        Ring { points: result }
    }

    /// Dedupe with the shared default tolerance (0.0001 mm).
    pub fn deduped(&self) -> Ring {
        self.dedupe(DEDUPE_TOLERANCE_MM)
    }

    /// Ring points plus the first point repeated at the end (for closed
    /// polylines such as Builtin `runningPass` closed rings).
    pub fn closed_points(&self) -> Vec<Point> {
        let mut points = self.points.clone();
        if let Some(first) = self.points.first() {
            points.push(*first);
        }
        points
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(size: f64) -> Ring {
        Ring::from_xy([[0.0, 0.0], [size, 0.0], [size, size], [0.0, size]])
    }

    #[test]
    fn area_perimeter_centroid_and_bounds() {
        let ring = square(10.0);
        assert_eq!(ring.signed_area(), 100.0);
        assert_eq!(ring.area(), 100.0);
        assert_eq!(ring.perimeter_closed(), 40.0);
        assert_eq!(ring.perimeter_open(), 30.0);
        assert_eq!(ring.centroid(), Point::new(5.0, 5.0));
        assert_eq!(ring.bounds(), Rect::new(0.0, 0.0, 10.0, 10.0));
        assert_eq!(Ring::default().bounds(), Rect::ZERO);
        assert_eq!(Ring::default().signed_area(), 0.0);
        assert_eq!(Ring::default().centroid(), Point::ZERO);
    }

    #[test]
    fn degenerate_ring_centroid_uses_point_mean() {
        let line = Ring::from_xy([[0.0, 0.0], [10.0, 0.0], [20.0, 0.0]]);
        assert_eq!(line.signed_area(), 0.0);
        assert_eq!(line.centroid(), Point::new(10.0, 0.0));
    }

    #[test]
    fn winding_control() {
        let mut ring = square(10.0);
        assert!(ring.signed_area() > 0.0);
        assert!(!ring.ensure_winding(true));
        assert!(ring.ensure_winding(false));
        assert!(ring.signed_area() < 0.0);
        assert_eq!(ring.signed_area(), -100.0);
    }

    #[test]
    fn dedupe_removes_consecutive_and_closing_duplicates() {
        let ring = Ring::from_xy([
            [0.0, 0.0],
            [0.0, 0.00001],
            [10.0, 0.0],
            [10.0, 10.0],
            [0.0, 10.0],
            [0.0, 0.0],
        ]);
        let deduped = ring.deduped();
        assert_eq!(deduped.len(), 4);
        assert_eq!(deduped.points()[0], Point::new(0.0, 0.0));
        assert_eq!(deduped.points()[3], Point::new(0.0, 10.0));
        // Tolerance strictly smaller than point distance keeps the near-duplicate.
        let kept = ring.dedupe(1e-6);
        assert_eq!(kept.len(), 5);
    }

    #[test]
    fn closed_points_appends_start() {
        let ring = square(5.0);
        let closed = ring.closed_points();
        assert_eq!(closed.len(), 5);
        assert_eq!(closed[0], closed[4]);
        assert!(Ring::default().closed_points().is_empty());
    }
}
