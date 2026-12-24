//! Shared helpers for object-level stitch generators.

use crate::model::{EmbroideryParameters, EngineError};
use crate::stitch::StitchBuilder;
use aemb_geometry::{
    inset_ring, resample_polyline, Point, STITCH_MIN_DISTANCE_MM,
};
use std::sync::atomic::{AtomicBool, Ordering};

pub fn cancelled_error() -> EngineError {
    EngineError::new("cancelled", "generation cancelled before completion")
}

pub fn check_cancel(cancel: &AtomicBool) -> Result<(), EngineError> {
    if cancel.load(Ordering::SeqCst) {
        Err(cancelled_error())
    } else {
        Ok(())
    }
}

/// Mirrors Builtin `effectiveMaxStitch`: finite fallback 7, clamped 0.5..12.7.
pub fn effective_max_stitch(parameters: &EmbroideryParameters) -> f64 {
    let value = if parameters.max_stitch_length_mm.is_finite() {
        parameters.max_stitch_length_mm
    } else {
        7.0
    };
    value.clamp(0.5, 12.7)
}

/// Mirrors Builtin `effectiveMinStitch`: finite fallback 0.6, clamped 0..max.
pub fn effective_min_stitch(parameters: &EmbroideryParameters) -> f64 {
    let max = effective_max_stitch(parameters);
    let value = if parameters.min_stitch_length_mm.is_finite() {
        parameters.min_stitch_length_mm
    } else {
        0.6
    };
    value.clamp(0.0, max)
}

/// Mirrors Builtin `stitchLimited`: split a move into steps <= max stitch.
pub fn stitch_limited(builder: &mut StitchBuilder, target: Point, max_stitch_mm: f64) {
    let max_len = max_stitch_mm.max(0.2);
    let from = builder.current_point();
    let distance = from.distance(target);
    if distance < STITCH_MIN_DISTANCE_MM {
        return;
    }
    let raw_steps = (distance / max_len).ceil();
    let steps = if raw_steps.is_finite() && raw_steps >= 1.0 {
        raw_steps as u64
    } else {
        1
    };
    for index in 1..=steps {
        let t = index as f64 / steps as f64;
        builder.stitch_to(
            from.x + (target.x - from.x) * t,
            from.y + (target.y - from.y) * t,
        );
    }
}

/// Convert input ring arrays (`[x, y]`) into geometry points.
pub fn points_from_rings(rings: &[Vec<[f64; 2]>]) -> Vec<Vec<Point>> {
    rings
        .iter()
        .map(|ring| ring.iter().map(|[x, y]| Point::new(*x, *y)).collect())
        .collect()
}

/// Apply pull compensation: outer ring expands, holes shrink (TS `compensationRings`).
pub fn compensation_rings(rings: &[Vec<Point>], pull_compensation_mm: f64) -> Vec<Vec<Point>> {
    if pull_compensation_mm <= 0.0 {
        return rings.to_vec();
    }
    rings
        .iter()
        .enumerate()
        .map(|(index, ring)| {
            let distance = if index == 0 {
                -pull_compensation_mm
            } else {
                pull_compensation_mm
            };
            inset_ring(ring, distance)
        })
        .collect()
}

/// Rotate rings by `-angle_deg` around `center` (TS `rotateRings`).
pub fn rotate_rings(rings: &[Vec<Point>], angle_deg: f64, center: Point) -> Vec<Vec<Point>> {
    rings
        .iter()
        .map(|ring| {
            ring.iter()
                .map(|point| point.rotated_around(center, -angle_deg))
                .collect()
        })
        .collect()
}

/// Undo the rotation applied by `rotate_rings` (TS `unrotate`).
pub fn unrotate(point: Point, angle_deg: f64, center: Point) -> Point {
    point.rotated_around(center, angle_deg)
}

/// Resample a ring as an open or closed polyline (TS `runningPass` input).
pub fn resampled_ring(ring: &[Point], close: bool, step: f64) -> Vec<Point> {
    if ring.len() < 2 {
        return Vec::new();
    }
    let mut points = ring.to_vec();
    if close {
        points.push(ring[0]);
    }
    resample_polyline(&points, step)
}
