//! Axis-aligned bounding rectangle in millimetres.

use crate::point::Point;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Rect {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Rect {
    pub const ZERO: Self = Self {
        min_x: 0.0,
        min_y: 0.0,
        max_x: 0.0,
        max_y: 0.0,
    };

    #[inline]
    pub const fn new(min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> Self {
        Self {
            min_x,
            min_y,
            max_x,
            max_y,
        }
    }

    /// Bounds of points; an empty iterator yields the canonical zero rect
    /// (matching TS `boundsOfRings`/`boundsOfPoints`).
    pub fn from_points<I: IntoIterator<Item = Point>>(points: I) -> Self {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for point in points {
            if point.x < min_x {
                min_x = point.x;
            }
            if point.y < min_y {
                min_y = point.y;
            }
            if point.x > max_x {
                max_x = point.x;
            }
            if point.y > max_y {
                max_y = point.y;
            }
        }
        if !min_x.is_finite() {
            return Self::ZERO;
        }
        Self {
            min_x,
            min_y,
            max_x,
            max_y,
        }
    }

    #[inline]
    pub fn width(self) -> f64 {
        self.max_x - self.min_x
    }

    #[inline]
    pub fn height(self) -> f64 {
        self.max_y - self.min_y
    }

    #[inline]
    pub fn center(self) -> Point {
        Point::new((self.min_x + self.max_x) / 2.0, (self.min_y + self.max_y) / 2.0)
    }

    #[inline]
    pub fn contains(self, point: Point) -> bool {
        point.x >= self.min_x && point.x <= self.max_x && point.y >= self.min_y && point.y <= self.max_y
    }

    #[inline]
    pub fn union(self, other: Self) -> Self {
        Self {
            min_x: self.min_x.min(other.min_x),
            min_y: self.min_y.min(other.min_y),
            max_x: self.max_x.max(other.max_x),
            max_y: self.max_y.max(other.max_y),
        }
    }

    #[inline]
    pub fn expand(self, margin: f64) -> Self {
        Self {
            min_x: self.min_x - margin,
            min_y: self.min_y - margin,
            max_x: self.max_x + margin,
            max_y: self.max_y + margin,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_of_points_and_empty_default() {
        assert_eq!(Rect::from_points([]), Rect::ZERO);
        let rect = Rect::from_points([
            Point::new(20.0, 10.0),
            Point::new(5.0, 30.0),
            Point::new(15.0, 25.0),
        ]);
        assert_eq!(rect, Rect::new(5.0, 10.0, 20.0, 30.0));
        assert_eq!(rect.width(), 15.0);
        assert_eq!(rect.height(), 20.0);
        assert_eq!(rect.center(), Point::new(12.5, 20.0));
        assert!(rect.contains(Point::new(5.0, 10.0)));
        assert!(!rect.contains(Point::new(21.0, 10.0)));
    }

    #[test]
    fn union_and_expand() {
        let a = Rect::new(0.0, 0.0, 10.0, 10.0);
        let b = Rect::new(5.0, -2.0, 12.0, 4.0);
        assert_eq!(a.union(b), Rect::new(0.0, -2.0, 12.0, 10.0));
        assert_eq!(a.expand(0.5), Rect::new(-0.5, -0.5, 10.5, 10.5));
    }
}
