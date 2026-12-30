//! Object-level Satin generator (matches Builtin `satinRings`).

use crate::algorithms::common::{
    check_cancel, effective_max_stitch, rotate_rings, stitch_limited, unrotate,
};
use crate::model::{EmbroideryParameters, EngineError};
use crate::stitch::StitchBuilder;
use aemb_geometry::{
    clamp, principal_axis, vertical_spans, Point, Rect,
};
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Copy)]
struct SatinSpan {
    x: f64,
    y0: f64,
    y1: f64,
}

fn span_overlap(a0: f64, a1: f64, b0: f64, b1: f64) -> f64 {
    a1.min(b1) - a0.max(b0)
}

fn oriented_satin_span(
    rotated: &[Vec<Point>],
    x: f64,
    raw: (f64, f64),
    tan_lean: f64,
) -> SatinSpan {
    let mut y0 = raw.0;
    let mut y1 = raw.1;
    if tan_lean.abs() > 1e-6 {
        let width = raw.1 - raw.0;
        let shift = (width / 2.0) * tan_lean;
        let top_candidates = vertical_spans(rotated, x - shift);
        let bottom_candidates = vertical_spans(rotated, x + shift);
        let mid = (raw.0 + raw.1) / 2.0;
        let mut top: Option<(f64, f64)> = None;
        let mut best_top = f64::INFINITY;
        for candidate in &top_candidates {
            let distance = ((candidate.0 + candidate.1) / 2.0 - mid).abs();
            if distance < best_top {
                best_top = distance;
                top = Some(*candidate);
            }
        }
        let mut bottom: Option<(f64, f64)> = None;
        let mut best_bottom = f64::INFINITY;
        for candidate in &bottom_candidates {
            let distance = ((candidate.0 + candidate.1) / 2.0 - mid).abs();
            if distance < best_bottom {
                best_bottom = distance;
                bottom = Some(*candidate);
            }
        }
        if let (Some(top), Some(bottom)) = (top, bottom) {
            y0 = top.0;
            y1 = bottom.1;
        }
    }
    SatinSpan { x, y0, y1 }
}

/// Satin columns across the principal axis; each continuous band is zig-zagged
/// independently so holes/concave shapes are covered without crossing holes.
/// Returns warnings (e.g. width > 12 mm) for the pipeline to turn into diagnostics.
pub fn satin_rings(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    parameters: &EmbroideryParameters,
    cancel: &AtomicBool,
    warnings: &mut Vec<String>,
) -> Result<(), EngineError> {
    let Some(outer) = rings.first() else {
        return Ok(());
    };
    if outer.len() < 3 {
        return Ok(());
    }
    let axis = principal_axis(outer);
    let angle = parameters.angle_deg;
    let center = axis.center;
    let rotated = rotate_rings(rings, angle, center);
    let bounds = Rect::from_points(rotated.iter().flat_map(|ring| ring.iter().copied()));
    let spacing = clamp(parameters.satin_spacing_mm, 0.25, 1.2);
    let max_stitch = effective_max_stitch(parameters);
    let length = bounds.width();
    if length <= 0.0 {
        return Ok(());
    }
    // A continuous column has two rails, sampled at the midpoint of
    // each station interval. Use the same verified turns as continuous
    // fill, but sew the full rail-to-rail width up to the machine limit.
    if parameters.continuous_fill && parameters.satin_lean_deg.unwrap_or(0.0) == 0.0 {
        let column: Vec<Vec<Point>> = rotated.iter().map(|ring|
            ring.iter().map(|p| Point::new(p.y,p.x)).collect()).collect();
        let count = (length*2.0/spacing).ceil().max(2.0) as usize;
        let pitch = length/count as f64;
        if bounds.height() > 12.0 {
            warnings.push("Satin column envelope exceeds 12 mm; check the axis or use tatami.".into());
        }
        return super::bands::sew_bands(
            builder, &column, bounds.min_x + pitch*0.5, count, pitch, max_stitch, max_stitch, 0.0,
            true, &super::bands::Field::default(),
            |p| unrotate(Point::new(p.y,p.x), angle, center), cancel,
        );
    }
    let tan_lean = aemb_geometry::js_math::tan_deg(parameters.satin_lean_deg.unwrap_or(0.0));
    let raw_station_count = (length / spacing).ceil().max(2.0);
    let station_count = if raw_station_count.is_finite() {
        raw_station_count as usize
    } else {
        2
    };
    let mut stations: Vec<(f64, Vec<(f64, f64)>)> = Vec::new();
    for index in 0..=station_count {
        check_cancel(cancel)?;
        let x = bounds.min_x + length * index as f64 / station_count as f64;
        let spans = vertical_spans(&rotated, x);
        if !spans.is_empty() {
            stations.push((x, spans));
        }
    }
    if stations.len() < 2 {
        return Ok(());
    }

    let mut bands: Vec<Vec<SatinSpan>> = Vec::new();
    let mut active: Vec<usize> = Vec::new();
    for (station_x, spans) in &stations {
        check_cancel(cancel)?;
        let mut used = vec![false; spans.len()];
        let mut next_active: Vec<usize> = Vec::new();
        for band_index in &active {
            let previous = *bands[*band_index].last().expect("active band has spans");
            let mut best_index: Option<usize> = None;
            let mut best_overlap = 0.0;
            for (index, span) in spans.iter().enumerate() {
                if used[index] {
                    continue;
                }
                let overlap = span_overlap(previous.y0, previous.y1, span.0, span.1);
                if overlap > best_overlap + 1e-9 {
                    best_overlap = overlap;
                    best_index = Some(index);
                }
            }
            if let Some(index) = best_index {
                used[index] = true;
                let oriented = oriented_satin_span(&rotated, *station_x, spans[index], tan_lean);
                bands[*band_index].push(oriented);
                next_active.push(*band_index);
            }
        }
        for (index, span) in spans.iter().enumerate() {
            if used[index] {
                continue;
            }
            let oriented = oriented_satin_span(&rotated, *station_x, *span, tan_lean);
            bands.push(vec![oriented]);
            next_active.push(bands.len() - 1);
        }
        active = next_active;
    }

    let finished: Vec<usize> = bands
        .iter()
        .enumerate()
        .filter(|(_, spans)| spans.len() >= 2)
        .map(|(index, _)| index)
        .collect();
    if finished.is_empty() {
        return Ok(());
    }
    let mut max_width = 0.0_f64;
    for index in &finished {
        for span in &bands[*index] {
            max_width = max_width.max(span.y1 - span.y0);
        }
    }
    if max_width > 12.0 {
        warnings.push(format!(
            "Satin column width {:.1} mm exceeds 12 mm; consider tatami fill for a more stable result.",
            max_width
        ));
    }

    for (band_order, band_index) in finished.iter().enumerate() {
        check_cancel(cancel)?;
        let band = &bands[*band_index];
        let first = band[0];
        let first_point = unrotate(Point::new(first.x, first.y0), angle, center);
        if band_order > 0 {
            builder.trim();
        }
        builder.jump_to(first_point.x, first_point.y);
        let mut top = true;
        for span in band {
            check_cancel(cancel)?;
            let local = Point::new(span.x, if top { span.y0 } else { span.y1 });
            let point = unrotate(local, angle, center);
            stitch_limited(builder, point, max_stitch);
            top = !top;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::StitchKind;

    fn params() -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 0.0,
            underlay: "none".to_string(),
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

    fn rectangle(x: f64, y: f64, w: f64, h: f64) -> Vec<Vec<Point>> {
        vec![vec![
            Point::new(x, y),
            Point::new(x + w, y),
            Point::new(x + w, y + h),
            Point::new(x, y + h),
        ]]
    }

    #[test]
    fn continuous_column_uses_alternating_rails_and_respects_a_small_counter() {
        let mut p = params();
        p.continuous_fill = true;
        p.satin_spacing_mm = 0.4;
        let mut rings = rectangle(2.,2.,32.,4.);
        rings.extend(rectangle(14.,3.,1.,2.));
        let mut builder = StitchBuilder::new();
        builder.set_thread("test");
        satin_rings(&mut builder,&rings,&p,&AtomicBool::new(false),&mut Vec::new()).unwrap();
        let rows = builder.into_raw_stitches();
        let mut diagonals=0;
        for pair in rows.windows(2) {
            let (a,b)=(&pair[0],&pair[1]);
            if b.kind != StitchKind::Normal { continue; }
            if (a.y-b.y).abs()>3.8 && (a.x-b.x).abs()>0.15 { diagonals+=1; }
            for n in 0..=50 {
                let t=n as f64/50.0;
                let x=a.x+(b.x-a.x)*t;
                let y=a.y+(b.y-a.y)*t;
                assert!(!(x>14. && x<15. && y>3. && y<5.));
            }
        }
        assert!(diagonals>140);
    }

    #[test]
    fn satin_band_zigzags_across_narrow_column() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_green");
        builder.set_source_object(Some("obj_band"));
        builder.set_role(Some(crate::model::StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let mut warnings = Vec::new();
        satin_rings(
            &mut builder,
            &rectangle(20.0, 50.0, 40.0, 8.0),
            &params(),
            &cancel,
            &mut warnings,
        )
        .unwrap();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert!(stats.normal > 50);
        assert_eq!(blocks.len(), 1);
        assert!(warnings.is_empty(), "unexpected warnings: {warnings:?}");
        assert_eq!(stitches[0].kind, StitchKind::Jump);
        // Stitches alternate between the two long edges of the horizontal column.
        let normals: Vec<_> = stitches
            .iter()
            .filter(|s| s.kind == StitchKind::Normal)
            .collect();
        assert!(normals.iter().any(|s| (s.y - 50.0).abs() < 0.2));
        assert!(normals.iter().any(|s| (s.y - 58.0).abs() < 0.2));
        for stitch in &normals {
            assert!(stitch.x >= 19.5 && stitch.x <= 60.5);
        }
    }

    #[test]
    fn wide_satin_emits_warning() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_green");
        builder.set_source_object(Some("obj_wide"));
        builder.set_role(Some(crate::model::StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let mut warnings = Vec::new();
        satin_rings(
            &mut builder,
            &rectangle(0.0, 0.0, 20.0, 20.0),
            &params(),
            &cancel,
            &mut warnings,
        )
        .unwrap();
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("exceeds 12 mm"));
    }

    #[test]
    fn satin_handles_hole_bands_without_crossing_hole() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_green");
        builder.set_source_object(Some("obj_hole"));
        builder.set_role(Some(crate::model::StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let mut warnings = Vec::new();
        let rings = vec![
            vec![
                Point::new(0.0, 0.0),
                Point::new(30.0, 0.0),
                Point::new(30.0, 40.0),
                Point::new(0.0, 40.0),
            ],
            vec![
                Point::new(10.0, 15.0),
                Point::new(20.0, 15.0),
                Point::new(20.0, 25.0),
                Point::new(10.0, 25.0),
            ],
        ];
        satin_rings(&mut builder, &rings, &params(), &cancel, &mut warnings).unwrap();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert!(stats.normal > 0);
        assert!(blocks.len() >= 2);
        let normals: Vec<_> = stitches
            .iter()
            .filter(|s| s.kind == StitchKind::Normal)
            .collect();
        // Both the region above the hole and below the hole are stitched as
        // separate bands (trim between them).
        assert!(normals.iter().any(|s| s.y < 15.0));
        assert!(normals.iter().any(|s| s.y > 25.0));
        assert!(stitches.iter().any(|s| s.kind == StitchKind::Trim));
    }
}
