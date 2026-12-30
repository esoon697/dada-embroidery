//! Object-level Tatami / Fill generator (matches Builtin `fillRings`).

use crate::algorithms::common::{
    check_cancel, effective_max_stitch, effective_min_stitch, rotate_rings, stitch_limited, unrotate,
};
use crate::model::{EmbroideryParameters, EngineError};
use crate::stitch::StitchBuilder;
use aemb_geometry::{clamp, scanline::ScanlineSweep, Point, Rect};
use std::sync::atomic::AtomicBool;

pub fn fill_rings(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    parameters: &EmbroideryParameters,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let bounds = Rect::from_points(rings.iter().flat_map(|ring| ring.iter().copied()));
    let center = bounds.center();
    let angle = parameters.angle_deg;
    let rotated = rotate_rings(rings, angle, center);
    let rotated_bounds = Rect::from_points(rotated.iter().flat_map(|ring| ring.iter().copied()));
    let density = clamp(parameters.density_mm, 0.2, 2.0);
    let max_stitch = effective_max_stitch(parameters);
    let min_stitch = effective_min_stitch(parameters);
    let stitch_length = max_stitch
        .min(0.5_f64.max(min_stitch))
        .max(clamp(density * 8.0, 2.0, 4.0).min(max_stitch));
    let height = rotated_bounds.height();
    if height <= 0.0 {
        return Ok(());
    }
    let mut phase_shift = 0.0;
    if let Some(direction_center) = parameters.direction_center_mm {
        let rotated_center = Point::new(direction_center.x, direction_center.y)
            .rotated_around(center, -angle);
        let delta = rotated_center.y - center.y;
        let normalized = ((delta % density) + density) % density;
        phase_shift = if normalized > density / 2.0 {
            normalized - density
        } else {
            normalized
        };
    }
    let start_y = rotated_bounds.min_y + density * 0.5 + phase_shift;
    let raw_row_count = (height / density).ceil() + 2.0;
    let row_count = if raw_row_count.is_finite() && raw_row_count >= 1.0 {
        raw_row_count as usize
    } else {
        1
    };
    let mut sweep = ScanlineSweep::new(&rotated);
    let mut first_row = true;
    let mut previous_end: Option<Point> = None;
    for row in 0..row_count {
        check_cancel(cancel)?;
        let y = start_y + density * row as f64;
        if y > rotated_bounds.max_y {
            break;
        }
        if y < rotated_bounds.min_y {
            continue;
        }
        let spans = sweep.advance(y);
        if spans.is_empty() {
            continue;
        }
        let reverse = row % 2 != 0;
        if reverse {
            spans.reverse();
        }
        for (index, &(raw_start, raw_end)) in spans.iter().enumerate() {
            check_cancel(cancel)?;
            let span_length = raw_end - raw_start;
            if span_length < 1e-6 {
                continue;
            }
            let raw_count = (span_length / stitch_length).ceil().max(1.0);
            let count = if raw_count.is_finite() && raw_count >= 1.0 {
                raw_count as usize
            } else {
                1
            };
            // Visit in sewing order without allocating or reversing a point
            // buffer for every span. Preserve the original interpolation order.
            let at = |step: usize| {
                let index = if reverse { count - step } else { step };
                let t = index as f64 / count as f64;
                unrotate(Point::new(raw_start + span_length * t, y), angle, center)
            };
            let first = at(0);
            if first_row {
                builder.jump_to(first.x, first.y);
                first_row = false;
            } else if let Some(previous_end) = previous_end {
                let gap = previous_end.distance(first);
                // Only join turns between rows. Even a narrow same-row gap
                // represents an excluded interval (a hole or concave notch).
                if gap < 0.01 || (index == 0 && gap <= 1.5_f64.max(density * 3.0)) {
                    stitch_limited(builder, first, max_stitch);
                } else {
                    builder.trim();
                    builder.jump_to(first.x, first.y);
                }
            }
            for step in 1..=count {
                check_cancel(cancel)?;
                let point = at(step);
                stitch_limited(builder, point, max_stitch);
                previous_end = Some(point);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        EmbroideryParameters, StitchKind, StitchRole,
    };

    fn params(extra: impl FnOnce(&mut EmbroideryParameters)) -> EmbroideryParameters {
        let mut params = EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 45.0,
            underlay: "none".to_string(),
            pull_compensation_mm: 0.0,
            max_stitch_length_mm: 7.0,
            min_stitch_length_mm: 0.6,
            satin_spacing_mm: 0.45,
            outline_width_mm: None,
            satin_lean_deg: Some(0.0),
            running_stitch_length_mm: 2.5,
            direction_center_mm: None,
        };
        extra(&mut params);
        params
    }

    fn square(x: f64, y: f64, size: f64) -> Vec<Vec<Point>> {
        vec![vec![
            Point::new(x, y),
            Point::new(x + size, y),
            Point::new(x + size, y + size),
            Point::new(x, y + size),
        ]]
    }

    #[test]
    fn fill_generates_rows_within_bounds_and_max_length() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_square"));
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let p = params(|_| {});
        fill_rings(&mut builder, &square(20.0, 20.0, 40.0), &p, &cancel).unwrap();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert!(stats.normal > 500);
        assert_eq!(blocks.len(), 1);
        assert_eq!(stitches[0].kind, StitchKind::Jump);
        assert_eq!(stitches.last().unwrap().kind, StitchKind::End);
        for stitch in &stitches {
            if stitch.kind == StitchKind::Normal {
                assert!(stitch.x >= 19.5 && stitch.x <= 60.5);
                assert!(stitch.y >= 19.5 && stitch.y <= 60.5);
            }
        }
        for pair in stitches.windows(2) {
            if pair[0].kind == StitchKind::Normal && pair[1].kind == StitchKind::Normal {
                let length = (pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y);
                assert!(length <= 7.0 + 1e-6);
            }
        }
    }

    #[test]
    fn fill_handles_hole_without_stitching_inside_it() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_blue");
        builder.set_source_object(Some("obj_ring"));
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let rings = vec![
            vec![
                Point::new(0.0, 0.0),
                Point::new(40.0, 0.0),
                Point::new(40.0, 40.0),
                Point::new(0.0, 40.0),
            ],
            vec![
                Point::new(16.0, 16.0),
                Point::new(24.0, 16.0),
                Point::new(24.0, 24.0),
                Point::new(16.0, 24.0),
            ],
        ];
        let p = params(|p| p.angle_deg = 0.0);
        fill_rings(&mut builder, &rings, &p, &cancel).unwrap();
        builder.end();
        let (stitches, _, stats) = builder.finish();
        assert!(stats.normal > 0);
        // No normal stitch may sit strictly inside the hole.
        for stitch in stitches.iter().filter(|s| s.kind == StitchKind::Normal) {
            let inside_hole = stitch.x > 16.0 && stitch.x < 24.0 && stitch.y > 16.0 && stitch.y < 24.0;
            assert!(!inside_hole, "stitch inside hole: {stitch:?}");
        }
    }

    #[test]
    fn short_gaps_across_a_counter_are_not_sewn() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_blue");
        let mut rings = square(0., 0., 12.);
        rings.extend(square(5., 5., 1.));
        let p = params(|p| p.angle_deg = 0.);
        fill_rings(&mut builder, &rings, &p, &AtomicBool::new(false)).unwrap();
        let stitches = builder.into_raw_stitches();
        assert!(stitches.iter().any(|s| s.kind == StitchKind::Jump && s.y > 5. && s.y < 6.));
        for pair in stitches.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            assert!(!(b.kind == StitchKind::Normal && b.y > 5. && b.y < 6. &&
                a.x.min(b.x) <= 5. && a.x.max(b.x) >= 6.));
        }
    }

    #[test]
    fn fill_direction_center_changes_row_phase_deterministically() {
        let rings = square(0.0, 0.0, 20.0);
        let cancel = AtomicBool::new(false);
        let run = |direction: Option<[f64; 2]>| {
            let mut builder = StitchBuilder::new();
            builder.set_thread("th_red");
            builder.set_source_object(Some("obj"));
            builder.set_role(Some(StitchRole::Top));
            let p = params(|p| {
                p.angle_deg = 0.0;
                p.direction_center_mm = direction.map(|[x, y]| crate::model::Point { x, y });
            });
            fill_rings(&mut builder, &rings, &p, &cancel).unwrap();
            builder.end();
            let (stitches, _, stats) = builder.finish();
            (stitches, stats)
        };
        let (first, first_stats) = run(None);
        let (again, again_stats) = run(None);
        assert_eq!(first, again);
        assert_eq!(first_stats, again_stats);
        let (shifted, shifted_stats) = run(Some([0.0, 0.2]));
        assert_ne!(first, shifted);
        assert_ne!(first_stats.bounds, shifted_stats.bounds);
    }

    #[test]
    fn fill_cancellation_returns_error() {
        let mut builder = StitchBuilder::new();
        let cancel = AtomicBool::new(true);
        let error = fill_rings(&mut builder, &square(0.0, 0.0, 20.0), &params(|_| {}), &cancel).unwrap_err();
        assert_eq!(error.code, "cancelled");
    }
}
