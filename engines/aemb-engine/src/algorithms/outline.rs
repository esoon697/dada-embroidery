//! Decorative outline stitches. Pitch is measured along the path, independent
//! of the number of vertices used to flatten curves.
use super::common::{check_cancel, effective_max_stitch, stitch_limited};
use crate::model::{EmbroideryParameters, EngineError, MAX_STITCHES};
use crate::stitch::StitchBuilder;
use aemb_geometry::Point;
use std::sync::atomic::AtomicBool;

fn limit_error() -> EngineError {
    EngineError::new("unsupported-feature", "outline exceeds the stitch limit")
}

// Split at sharp corners. Within each smooth section, redistribute the final
// short remainder across all intervals rather than bunching needles at a join.
fn stations(
    ring: &[Point],
    close: bool,
    pitch: f64,
    cancel: &AtomicBool,
) -> Result<Vec<Point>, EngineError> {
    let mut path = ring.to_vec();
    if close {
        path.push(ring[0]);
    }
    path.dedup_by(|a, b| a.distance(*b) < 1e-8);
    let mut out = vec![path[0]];
    let mut start = 0;
    let mut length = 0.0;
    for end in 1..path.len() {
        check_cancel(cancel)?;
        let edge = path[end] - path[end - 1];
        length += edge.length();
        if end + 1 < path.len() {
            let next = path[end + 1] - path[end];
            if edge.dot(next) > std::f64::consts::FRAC_1_SQRT_2 * edge.length() * next.length() {
                continue;
            }
        }
        let full_ring = start == 0 && close && end + 1 == path.len();
        let count = ((length / pitch).ceil() as usize).max(if full_ring { 3 } else { 1 });
        if out.len() + count > MAX_STITCHES {
            return Err(limit_error());
        }
        let mut i = start;
        let mut prior = 0.0;
        for k in 1..count {
            let offset = length * k as f64 / count as f64;
            while i + 1 < end && prior + path[i].distance(path[i + 1]) < offset {
                prior += path[i].distance(path[i + 1]);
                i += 1;
            }
            let t = (offset - prior) / path[i].distance(path[i + 1]);
            out.push(path[i].lerp(path[i + 1], t));
        }
        out.push(path[end]);
        length = 0.0;
        start = end;
    }
    Ok(out)
}

pub fn outline_pass(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    kind: &str,
    parameters: &EmbroideryParameters,
    close: bool,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let max = effective_max_stitch(parameters);
    let pitch = parameters.running_stitch_length_mm.clamp(0.2, max);
    let width = parameters.outline_width_mm.unwrap_or(2.0);
    for ring in rings {
        check_cancel(cancel)?;
        if ring.len() < 2 {
            continue;
        }
        let points = stations(ring, close, pitch, cancel)?;
        if points.len() < 2 {
            continue;
        }
        let first = points[0];
        builder.jump_to(first.x, first.y);
        let mut sew = |point| -> Result<(), EngineError> {
            check_cancel(cancel)?;
            if builder.stitch_count() >= MAX_STITCHES {
                return Err(limit_error());
            }
            stitch_limited(builder, point, max);
            Ok(())
        };
        for (i, pair) in points.windows(2).enumerate() {
            let (a, b) = (pair[0], pair[1]);
            let Some(unit) = (b - a).normalized() else { continue };
            let across = Point::new(-unit.y, unit.x) * width;
            match kind {
                "doubleRun" => sew(b)?,
                "sculpture" => {
                    sew(b)?;
                    if i % 2 == 0 {
                        sew(a)?;
                        sew(b)?;
                    }
                }
                "zigzag" => {
                    // Centre the two ends on the path, including a closed seam.
                    sew(a.lerp(b, 0.25) + across * 0.5)?;
                    sew(a.lerp(b, 0.75) - across * 0.5)?;
                }
                "blanket" => {
                    sew(b)?;
                    sew(b + across)?;
                    sew(b)?;
                }
                "stem" => {
                    // Overlapping slanted stitches with a half-step return.
                    sew(b + across * 0.5)?;
                    sew(a.lerp(b, 0.5) - across * 0.5)?;
                }
                _ => return Err(EngineError::new("unsupported-feature", "unknown outline stitch")),
            }
        }
        if kind == "doubleRun" {
            for &point in points.iter().rev().skip(1) {
                sew(point)?;
            }
        } else if matches!(kind, "zigzag" | "stem") {
            sew(*points.last().unwrap())?;
        }
    }
    Ok(())
}
