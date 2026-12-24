//! Two-dimensional millimetre point/vector type.

use crate::coordinate::{approx_equal, valid_coordinate, COORD_EPSILON};
use std::ops::{Add, Mul, Sub};

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    #[inline]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    #[inline]
    pub const fn from_array([x, y]: [f64; 2]) -> Self {
        Self { x, y }
    }

    #[inline]
    pub const fn to_array(self) -> [f64; 2] {
        [self.x, self.y]
    }

    #[inline]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }

    #[inline]
    pub fn is_valid_coordinate(self) -> bool {
        valid_coordinate(self.x) && valid_coordinate(self.y)
    }

    #[inline]
    pub fn add(self, other: Self) -> Self {
        Self::new(self.x + other.x, self.y + other.y)
    }

    #[inline]
    pub fn sub(self, other: Self) -> Self {
        Self::new(self.x - other.x, self.y - other.y)
    }

    #[inline]
    pub fn scale(self, factor: f64) -> Self {
        Self::new(self.x * factor, self.y * factor)
    }

    #[inline]
    pub fn dot(self, other: Self) -> f64 {
        self.x * other.x + self.y * other.y
    }

    #[inline]
    pub fn cross(self, other: Self) -> f64 {
        self.x * other.y - self.y * other.x
    }

    #[inline]
    pub fn length_squared(self) -> f64 {
        self.x * self.x + self.y * self.y
    }

    #[inline]
    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }

    #[inline]
    pub fn distance(self, other: Self) -> f64 {
        (self.x - other.x).hypot(self.y - other.y)
    }

    /// Unit vector, or `None` when shorter than `COORD_EPSILON`.
    #[inline]
    pub fn normalized(self) -> Option<Self> {
        let length = self.length();
        if length < COORD_EPSILON {
            None
        } else {
            Some(Self::new(self.x / length, self.y / length))
        }
    }

    #[inline]
    pub fn lerp(self, other: Self, t: f64) -> Self {
        Self::new(self.x + (other.x - self.x) * t, self.y + (other.y - self.y) * t)
    }

    /// Rotate around `center` by degrees. In the canonical Y-down frame a
    /// positive angle rotates clockwise on screen (matches TS `rotatePoint`).
    pub fn rotated_around(self, center: Self, degrees: f64) -> Self {
        // V8/fdlibm-compatible sin/cos and TS operation order.
        let radians = crate::coordinate::js_math::radians(degrees);
        let cos = crate::coordinate::js_math::cos(radians);
        let sin = crate::coordinate::js_math::sin(radians);
        let dx = self.x - center.x;
        let dy = self.y - center.y;
        Self::new(center.x + dx * cos - dy * sin, center.y + dx * sin + dy * cos)
    }

    #[inline]
    pub fn approx_eq(self, other: Self, eps: f64) -> bool {
        approx_equal(self.x, other.x, eps) && approx_equal(self.y, other.y, eps)
    }
}

impl Add for Point {
    type Output = Self;
    fn add(self, rhs: Self) -> Self {
        Point::add(self, rhs)
    }
}

impl Sub for Point {
    type Output = Self;
    fn sub(self, rhs: Self) -> Self {
        Point::sub(self, rhs)
    }
}

impl Mul<f64> for Point {
    type Output = Self;
    fn mul(self, rhs: f64) -> Self {
        self.scale(rhs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vector_arithmetic_and_lengths() {
        let a = Point::new(3.0, 4.0);
        let b = Point::new(1.0, 2.0);
        assert_eq!(a.length(), 5.0);
        assert_eq!(a.distance(b), (4.0_f64 + 4.0).sqrt());
        assert_eq!(a + b, Point::new(4.0, 6.0));
        assert_eq!(a - b, Point::new(2.0, 2.0));
        assert_eq!(a * 2.0, Point::new(6.0, 8.0));
        assert_eq!(Point::new(1.0, 0.0).dot(Point::new(0.0, 1.0)), 0.0);
        assert_eq!(Point::new(1.0, 0.0).cross(Point::new(0.0, 1.0)), 1.0);
        assert_eq!(Point::new(0.0, 0.0).normalized(), None);
        assert_eq!(Point::new(3.0, 4.0).normalized(), Some(Point::new(0.6, 0.8)));
        assert_eq!(Point::new(0.0, 0.0).lerp(Point::new(10.0, 20.0), 0.25), Point::new(2.5, 5.0));
    }

    #[test]
    fn positive_rotation_is_clockwise_in_y_down_frame() {
        let origin = Point::ZERO;
        // +X rotated 90 degrees clockwise points down (+Y).
        let rotated = Point::new(1.0, 0.0).rotated_around(origin, 90.0);
        assert!(rotated.approx_eq(Point::new(0.0, 1.0), 1e-12));
        let around = Point::new(2.0, 2.0).rotated_around(Point::new(1.0, 2.0), 180.0);
        assert!(around.approx_eq(Point::new(0.0, 2.0), 1e-12));
    }

    #[test]
    fn finite_and_coordinate_validation() {
        assert!(Point::new(10.0, -20.0).is_valid_coordinate());
        assert!(!Point::new(f64::NAN, 0.0).is_finite());
        assert!(!Point::new(10_001.0, 0.0).is_valid_coordinate());
    }
}
