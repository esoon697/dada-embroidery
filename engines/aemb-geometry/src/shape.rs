//! Multi-ring shape with even-odd point containment and TS-compatible area.

use crate::coordinate::COORD_EPSILON;
use crate::point::Point;
use crate::rect::Rect;
use crate::ring::Ring;

/// Ordered rings: outer ring first, holes after (even-odd containment).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Shape {
    rings: Vec<Ring>,
}

impl Shape {
    pub fn new(rings: Vec<Ring>) -> Self {
        Self { rings }
    }

    pub fn rings(&self) -> &[Ring] {
        &self.rings
    }

    pub fn into_rings(self) -> Vec<Ring> {
        self.rings
    }

    pub fn len(&self) -> usize {
        self.rings.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rings.is_empty()
    }

    pub fn bounds(&self) -> Rect {
        Rect::from_points(self.rings.iter().flat_map(|ring| ring.points().iter().copied()))
    }

    /// TS `ringsArea` semantics: if all rings share a winding direction they
    /// are treated as disjoint outers and absolute areas are summed;
    /// otherwise the first ring is the outer and the rest are holes.
    pub fn area(&self) -> f64 {
        if self.rings.is_empty() {
            return 0.0;
        }
        let signed: Vec<f64> = self.rings.iter().map(Ring::signed_area).collect();
        let all_non_negative = signed.iter().all(|area| *area >= 0.0);
        let all_non_positive = signed.iter().all(|area| *area <= 0.0);
        if all_non_negative || all_non_positive {
            return signed.iter().map(|area| area.abs()).sum();
        }
        let mut area = signed[0].abs();
        for value in signed.iter().skip(1) {
            area -= value.abs();
        }
        area.max(0.0)
    }

    pub fn perimeter_closed(&self) -> f64 {
        self.rings.iter().map(Ring::perimeter_closed).sum()
    }

    /// Even-odd containment across all rings, matching TS `pointInRings`
    /// (including its `+ COORD_EPSILON` denominator guard).
    pub fn contains(&self, point: Point) -> bool {
        let mut inside = false;
        for ring in &self.rings {
            let points = ring.points();
            let len = points.len();
            if len < 2 {
                continue;
            }
            let mut j = len - 1;
            for i in 0..len {
                let a = points[i];
                let b = points[j];
                let crosses = (a.y > point.y) != (b.y > point.y);
                if crosses {
                    let x_intersection =
                        ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y + COORD_EPSILON) + a.x;
                    if point.x < x_intersection {
                        inside = !inside;
                    }
                }
                j = i;
            }
        }
        inside
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(x: f64, y: f64, size: f64) -> Ring {
        Ring::from_xy([
            [x, y],
            [x + size, y],
            [x + size, y + size],
            [x, y + size],
        ])
    }

    #[test]
    fn point_in_shape_with_hole() {
        let shape = Shape::new(vec![ring(0.0, 0.0, 10.0), ring(4.0, 4.0, 2.0)]);
        assert!(shape.contains(Point::new(2.0, 2.0)));
        assert!(!shape.contains(Point::new(5.0, 5.0)));
        assert!(!shape.contains(Point::new(11.0, 5.0)));
        assert_eq!(shape.bounds(), Rect::new(0.0, 0.0, 10.0, 10.0));
    }

    #[test]
    fn area_uses_hole_winding_semantics() {
        // Opposite winding: outer 100 minus hole 4.
        let hole_ccw = Ring::from_xy([[4.0, 4.0], [4.0, 6.0], [6.0, 6.0], [6.0, 4.0]]);
        let with_hole = Shape::new(vec![ring(0.0, 0.0, 10.0), hole_ccw]);
        assert_eq!(with_hole.area(), 96.0);

        // Same winding: TS treats all rings as disjoint outers.
        let same_winding = Shape::new(vec![ring(0.0, 0.0, 10.0), ring(4.0, 4.0, 2.0)]);
        assert_eq!(same_winding.area(), 104.0);

        assert_eq!(Shape::default().area(), 0.0);
        assert_eq!(Shape::default().bounds(), Rect::ZERO);
        assert!(!Shape::default().contains(Point::ZERO));
    }

    #[test]
    fn perimeter_sums_rings() {
        let shape = Shape::new(vec![ring(0.0, 0.0, 10.0), ring(4.0, 4.0, 2.0)]);
        assert_eq!(shape.perimeter_closed(), 48.0);
    }
}
