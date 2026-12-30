//! Basic underlay generators: edge, center, zigzag (matches Builtin).

use crate::algorithms::common::{
    check_cancel, effective_max_stitch, rotate_rings, stitch_limited, unrotate,
};
use crate::algorithms::running::running_pass;
use crate::model::{EmbroideryParameters, EngineError, StitchRole};
use crate::stitch::StitchBuilder;
use aemb_geometry::{clamp, inset_ring, resample_polyline, spans_at, Point, Rect};
use std::sync::atomic::AtomicBool;

pub fn edge_underlay(
    builder: &mut StitchBuilder,
    outer_ring: &[Point],
    inset_mm: f64,
    max_stitch_length_mm: f64,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    if outer_ring.len() < 3 {
        return Ok(());
    }
    let ring = inset_ring(outer_ring, inset_mm);
    running_pass(
        builder,
        &[ring],
        max_stitch_length_mm.min(2.2),
        true,
        max_stitch_length_mm,
        cancel,
    )
}

pub fn center_underlay(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    angle_deg: f64,
    stitch_length_mm: f64,
    max_stitch_length_mm: f64,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let bounds = Rect::from_points(rings.iter().flat_map(|ring| ring.iter().copied()));
    let center = bounds.center();
    let rotated = rotate_rings(rings, angle_deg, center);
    // Rotating around `center` keeps the shape centered on `center`; the
    // center underlay line is the horizontal line through that point in the
    // rotated frame. (Builtin's y=0 query missed shapes away from the origin;
    // this is an intentional correction to the legacy algorithm.)
    let spans = spans_at(&rotated, center.y);
    let Some(middle) = spans.get(spans.len() / 2).copied() else {
        return Ok(());
    };
    let start = unrotate(Point::new(middle.0, center.y), angle_deg, center);
    let end = unrotate(Point::new(middle.1, center.y), angle_deg, center);
    let points = resample_polyline(&[start, end], stitch_length_mm.min(max_stitch_length_mm));
    if points.len() < 2 {
        return Ok(());
    }
    builder.jump_to(points[0].x, points[0].y);
    for point in points.iter().skip(1) {
        check_cancel(cancel)?;
        stitch_limited(builder, *point, max_stitch_length_mm);
    }
    Ok(())
}

pub fn zigzag_underlay(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    angle_deg: f64,
    spacing_mm: f64,
    max_stitch_length_mm: f64,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    if rings.is_empty() {
        return Ok(());
    }
    let bounds = Rect::from_points(rings.iter().flat_map(|ring| ring.iter().copied()));
    let center = bounds.center();
    let rotated = rotate_rings(rings, angle_deg, center);
    let rotated_bounds = Rect::from_points(rotated.iter().flat_map(|ring| ring.iter().copied()));
    let height = rotated_bounds.height();
    if height <= 0.0 {
        return Ok(());
    }
    let spacing = clamp(spacing_mm, 0.4, 1.2);
    let raw_row_count = (height / spacing).ceil().max(2.0);
    let row_count = if raw_row_count.is_finite() {
        raw_row_count as usize
    } else {
        2
    };
    let mut started = false;
    for row in 0..=row_count {
        check_cancel(cancel)?;
        let y = rotated_bounds.min_y + height * row as f64 / row_count as f64;
        let spans = spans_at(&rotated, y);
        if spans.is_empty() {
            continue;
        }
        let mut widest = spans[0];
        for span in &spans {
            if span.1 - span.0 > widest.1 - widest.0 {
                widest = *span;
            }
        }
        let local = Point::new(
            if row % 2 == 0 { widest.0 } else { widest.1 },
            y,
        );
        let point = unrotate(local, angle_deg, center);
        if !started {
            builder.jump_to(point.x, point.y);
            started = true;
        } else {
            stitch_limited(builder, point, max_stitch_length_mm);
        }
    }
    Ok(())
}

/// Apply the selected basic underlay, then set the role back to top.
///
/// Outline stitches ignore underlay (decorative/top-stitch paths); Fill/Tatami
/// and Satin support none/edge/center/zigzag; Satin + edge also gets a center run.
pub fn with_underlay(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    parameters: &EmbroideryParameters,
    stitch_type: &str,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let max_stitch = effective_max_stitch(parameters);
    if matches!(stitch_type, "satin" | "fill" | "tatami") && parameters.underlay != "none" {
        builder.set_role(Some(StitchRole::Underlay));
        match parameters.underlay.as_str() {
            "edge" => {
                if let Some(outer) = rings.first() {
                    edge_underlay(
                        builder,
                        outer,
                        0.8_f64.min(parameters.density_mm * 2.0),
                        max_stitch,
                        cancel,
                    )?;
                }
            }
            "center" => {
                center_underlay(
                    builder,
                    rings,
                    parameters.angle_deg,
                    parameters.running_stitch_length_mm,
                    max_stitch,
                    cancel,
                )?;
            }
            "zigzag" => {
                zigzag_underlay(
                    builder,
                    rings,
                    parameters.angle_deg,
                    1.0_f64.min(parameters.density_mm * 2.0),
                    max_stitch,
                    cancel,
                )?;
            }
            _ => {}
        }
        if stitch_type == "satin" && parameters.underlay == "edge" {
            center_underlay(
                builder,
                rings,
                parameters.angle_deg,
                parameters.running_stitch_length_mm,
                max_stitch,
                cancel,
            )?;
        }
    }
    builder.set_role(Some(StitchRole::Top));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{EmbroideryParameters, StitchKind};

    fn params(underlay: &str) -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 0.0,
            underlay: underlay.to_string(),
            pull_compensation_mm: 0.0,
            max_stitch_length_mm: 7.0,
            min_stitch_length_mm: 0.6,
            satin_spacing_mm: 0.45,
            outline_width_mm: None,
            satin_lean_deg: Some(0.0),
            running_stitch_length_mm: 2.5,
            direction_center_mm: None,
            flow_bend_deg: 0.0,
            continuous_fill: false,
        }
    }

    fn square(size: f64) -> Vec<Vec<Point>> {
        vec![vec![
            Point::new(0.0, 0.0),
            Point::new(size, 0.0),
            Point::new(size, size),
            Point::new(0.0, size),
        ]]
    }

    fn square_at(x: f64, y: f64, size: f64) -> Vec<Vec<Point>> {
        vec![vec![
            Point::new(x, y),
            Point::new(x + size, y),
            Point::new(x + size, y + size),
            Point::new(x, y + size),
        ]]
    }

    #[test]
    fn edge_center_and_zigzag_underlays_are_tagged_and_non_empty() {
        let cancel = AtomicBool::new(false);
        for mode in ["edge", "center", "zigzag"] {
            let mut builder = StitchBuilder::new();
            builder.set_thread("th_red");
            builder.set_source_object(Some("obj"));
            with_underlay(&mut builder, &square(20.0), &params(mode), "fill", &cancel).unwrap();
            builder.jump_to(1.0, 1.0);
            builder.stitch_to(2.0, 1.0);
            let (stitches, _, _) = builder.finish();
            let underlay_count = stitches
                .iter()
                .filter(|s| s.role == Some(StitchRole::Underlay))
                .count();
            assert!(underlay_count > 0, "underlay {mode} produced no stitches");
            assert!(stitches.iter().any(|s| s.role == Some(StitchRole::Top)));
            let _ = StitchKind::Normal;
        }
    }

    #[test]
    fn center_underlay_works_for_shapes_away_from_origin() {
        let cancel = AtomicBool::new(false);
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj"));
        builder.set_role(Some(StitchRole::Underlay));
        center_underlay(&mut builder, &square_at(40.0, 40.0, 20.0), 45.0, 2.5, 7.0, &cancel).unwrap();
        let (stitches, _, stats) = builder.finish();
        assert!(stats.normal > 5, "center underlay should stitch through the shape center");
        // The center line must pass through the shape center (50, 50).
        let normals: Vec<_> = stitches.iter().filter(|s| s.kind == StitchKind::Normal).collect();
        assert!(normals.iter().any(|s| (s.x - 50.0).abs() < 6.0 && (s.y - 50.0).abs() < 6.0));
    }

    #[test]
    fn running_and_bean_ignore_underlay() {
        let cancel = AtomicBool::new(false);
        for stitch_type in ["running", "bean"] {
            let mut builder = StitchBuilder::new();
            builder.set_thread("th_red");
            builder.set_source_object(Some("obj"));
            with_underlay(&mut builder, &square(20.0), &params("edge"), stitch_type, &cancel).unwrap();
            let (stitches, _, _) = builder.finish();
            assert!(stitches.iter().all(|s| s.role != Some(StitchRole::Underlay)));
        }
    }
}
