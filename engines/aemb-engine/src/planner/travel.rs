//! Inter-object travel routing with hidden underpath and trim/jump policy.

use crate::algorithms::common::{check_cancel, effective_max_stitch};
use crate::model::{EngineError, StitchRole};
use crate::planner::PlannedObject;
use crate::stitch::StitchBuilder;
use aemb_geometry::{Point, Shape, STITCH_MIN_DISTANCE_MM};
use std::sync::atomic::AtomicBool;

/// Jumps longer than this are considered visible connectors and get a trim
/// unless a cut/color-change already happened.
pub const MAX_UNTRIMMED_JUMP_MM: f64 = 4.0;
/// Maximum travel distance eligible for hidden underpath stitches.
pub const UNDERPATH_MAX_DISTANCE_MM: f64 = 8.0;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TravelStats {
    pub jump_count: usize,
    pub underpath_segments: usize,
    pub trim_inserted: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum TravelMode {
    First,
    Automatic,
    JumpOnly,
}

/// True when sampled interior points of the straight travel segment lie inside
/// the union of the previous and next compensated shapes.
pub fn segment_hidden(prev: Option<&Shape>, next: &Shape, from: Point, to: Point) -> bool {
    let distance = from.distance(to);
    if !distance.is_finite() || distance <= STITCH_MIN_DISTANCE_MM {
        return false;
    }
    for step in 1..=9 {
        let t = step as f64 / 10.0;
        let point = from.lerp(to, t);
        let in_prev = prev.map(|shape| shape.contains(point)).unwrap_or(false);
        if !in_prev && !next.contains(point) {
            return false;
        }
    }
    true
}

/// Route the thread from the builder's current point to `target` before
/// appending the next object's local stitches.
///
/// - First object / not started: plain jump.
/// - Same thread, no cut yet, travel inside previous/next shapes and within
///   `UNDERPATH_MAX_DISTANCE_MM`: hidden underpath normal stitches tagged
///   `role=underlay` (split by the next object's max stitch length).
/// - Same thread, no cut yet, visible travel > `MAX_UNTRIMMED_JUMP_MM`: trim
///   then jump.
/// - Thread change or trim already applied: jump (cut/color-change already done).
pub fn route_travel(
    builder: &mut StitchBuilder,
    previous: Option<&PlannedObject>,
    next: &PlannedObject,
    target: Point,
    same_thread: bool,
    trim_already: bool,
    is_first: bool,
    cancel: &AtomicBool,
    stats: &mut TravelStats,
) -> Result<(), EngineError> {
    let mode = if is_first { TravelMode::First } else { TravelMode::Automatic };
    route_travel_with_mode(builder, previous, next, target, same_thread, trim_already, mode, cancel, stats)
}

pub(crate) fn route_travel_with_mode(
    builder: &mut StitchBuilder,
    previous: Option<&PlannedObject>,
    next: &PlannedObject,
    target: Point,
    same_thread: bool,
    trim_already: bool,
    mode: TravelMode,
    cancel: &AtomicBool,
    stats: &mut TravelStats,
) -> Result<(), EngineError> {
    check_cancel(cancel)?;
    let from = builder.current_point();
    let distance = from.distance(target);
    if distance < STITCH_MIN_DISTANCE_MM {
        return Ok(());
    }

    if mode == TravelMode::First || !builder.is_started() {
        builder.set_source_object(Some(&next.design_object_id));
        builder.set_role(Some(next.entry_role.unwrap_or(StitchRole::Top)));
        builder.jump_to(target.x, target.y);
        stats.jump_count += 1;
        return Ok(());
    }

    let previous_object = previous.expect("non-first travel requires a previous object");
    let can_underpath = mode == TravelMode::Automatic
        && same_thread
        && !trim_already
        && !next.trim_before
        && previous_object.thread_color_id == next.thread_color_id
        // An outline leaves its interior exposed. A polygonal hit test alone
        // would turn visible travel across it into a line of underlay stitches.
        && matches!(next.stitch_type.as_str(), "fill" | "tatami" | "satin")
        && matches!(previous_object.stitch_type.as_str(), "fill" | "tatami" | "satin")
        && distance <= UNDERPATH_MAX_DISTANCE_MM
        && segment_hidden(Some(&previous_object.shape), &next.shape, from, target);

    if can_underpath {
        builder.set_source_object(Some(&next.design_object_id));
        builder.set_role(Some(StitchRole::Underlay));
        let max_len = effective_max_stitch(&next.parameters).max(0.2);
        let raw_steps = (distance / max_len).ceil();
        let steps = if raw_steps.is_finite() && raw_steps >= 1.0 {
            raw_steps as u64
        } else {
            1
        };
        for index in 1..=steps {
            check_cancel(cancel)?;
            let t = index as f64 / steps as f64;
            builder.stitch_to(
                from.x + (target.x - from.x) * t,
                from.y + (target.y - from.y) * t,
            );
        }
        builder.set_role(Some(StitchRole::Top));
        stats.underpath_segments += 1;
        return Ok(());
    }

    if same_thread && !trim_already && distance > MAX_UNTRIMMED_JUMP_MM {
        builder.set_source_object(Some(&previous_object.design_object_id));
        builder.set_role(Some(StitchRole::Top));
        builder.trim();
        stats.trim_inserted += 1;
    }

    builder.set_source_object(Some(&next.design_object_id));
    builder.set_role(Some(next.entry_role.unwrap_or(StitchRole::Top)));
    builder.jump_to(target.x, target.y);
    stats.jump_count += 1;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{EmbroideryParameters, Stitch};
    use aemb_geometry::{Rect, Ring};

    fn params() -> EmbroideryParameters {
        EmbroideryParameters {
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
            flow_bend_deg: 0.0,
            continuous_fill: false,
        }
    }

    fn square_shape(x: f64, y: f64, size: f64) -> Shape {
        Shape::new(vec![Ring::from_xy([
            [x, y],
            [x + size, y],
            [x + size, y + size],
            [x, y + size],
        ])])
    }

    fn object(id: &str, thread: &str, shape: Shape, trim_before: bool) -> PlannedObject {
        let bounds: Rect = shape.bounds();
        PlannedObject {
            input_index: 0,
            embroidery_object_id: format!("emb_{id}"),
            design_object_id: format!("obj_{id}"),
            thread_color_id: thread.to_string(),
            stitch_type: "fill".to_string(),
            z_order: 0.0,
            sequence: 0.0,
            bounds,
            shape,
            stitches: vec![Stitch {
                x: bounds.min_x,
                y: bounds.min_y,
                kind: crate::model::StitchKind::Normal,
                source_object_id: Some(format!("obj_{id}")),
                role: Some(StitchRole::Top),
            }],
            target: Point::new(bounds.min_x, bounds.min_y),
            entry_role: Some(StitchRole::Top),
            trim_before,
            trim_after: false,
            stop_after: false,
            parameters: params(),
        }
    }

    #[test]
    fn hidden_segment_detection() {
        let outer = square_shape(0.0, 0.0, 40.0);
        let inner = square_shape(10.0, 10.0, 10.0);
        assert!(segment_hidden(Some(&outer), &inner, Point::new(5.0, 5.0), Point::new(15.0, 15.0)));
        assert!(!segment_hidden(Some(&outer), &inner, Point::new(5.0, 5.0), Point::new(80.0, 80.0)));
    }

    #[test]
    fn underpath_is_used_for_hidden_same_thread_travel() {
        let outer = object("a", "th_red", square_shape(0.0, 0.0, 40.0), true);
        let inner = object("b", "th_red", square_shape(10.0, 10.0, 10.0), false);
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_a"));
        builder.set_role(Some(StitchRole::Top));
        builder.jump_to(5.0, 5.0);
        builder.stitch_to(6.0, 5.0);
        let cancel = AtomicBool::new(false);
        let mut stats = TravelStats::default();
        // Travel from (6,5) to (10,10) stays inside the outer shape.
        route_travel(
            &mut builder,
            Some(&outer),
            &inner,
            Point::new(10.0, 10.0),
            true,
            false,
            false,
            &cancel,
            &mut stats,
        )
        .unwrap();
        let (stitches, _, _) = builder.finish();
        assert_eq!(stats.underpath_segments, 1);
        assert_eq!(stats.trim_inserted, 0);
        let underpath: Vec<_> = stitches
            .iter()
            .filter(|stitch| stitch.role == Some(StitchRole::Underlay))
            .collect();
        assert!(!underpath.is_empty());
        assert!(underpath.iter().all(|stitch| stitch.kind == crate::model::StitchKind::Normal));
    }

    #[test]
    fn outlines_do_not_hide_travel_across_their_interior() {
        let mut outer = object("a", "th_red", square_shape(0., 0., 40.), true);
        let mut inner = object("b", "th_red", square_shape(10., 10., 10.), false);
        outer.stitch_type = "blanket".into();
        inner.stitch_type = "zigzag".into();
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.jump_to(5., 5.);
        builder.stitch_to(6., 5.);
        let mut stats = TravelStats::default();
        route_travel(
            &mut builder, Some(&outer), &inner, Point::new(10., 10.),
            true, false, false, &AtomicBool::new(false), &mut stats,
        ).unwrap();
        assert_eq!(stats.underpath_segments, 0);
        assert_eq!(stats.jump_count, 1);
    }

    #[test]
    fn long_visible_same_thread_travel_inserts_trim_before_jump() {
        let left = object("a", "th_red", square_shape(0.0, 0.0, 10.0), true);
        let right = object("b", "th_red", square_shape(50.0, 0.0, 10.0), false);
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_a"));
        builder.set_role(Some(StitchRole::Top));
        builder.jump_to(5.0, 5.0);
        builder.stitch_to(6.0, 5.0);
        let cancel = AtomicBool::new(false);
        let mut stats = TravelStats::default();
        route_travel(
            &mut builder,
            Some(&left),
            &right,
            Point::new(50.0, 0.0),
            true,
            false,
            false,
            &cancel,
            &mut stats,
        )
        .unwrap();
        builder.end();
        let (stitches, _, _) = builder.finish();
        assert_eq!(stats.trim_inserted, 1);
        assert_eq!(stats.underpath_segments, 0);
        assert!(stitches.iter().any(|stitch| stitch.kind == crate::model::StitchKind::Trim));
        assert_eq!(stitches.last().unwrap().kind, crate::model::StitchKind::End);
    }

    #[test]
    fn short_visible_same_thread_travel_uses_plain_jump() {
        let left = object("a", "th_red", square_shape(0.0, 0.0, 10.0), true);
        let right = object("b", "th_red", square_shape(11.0, 0.0, 10.0), false);
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_a"));
        builder.set_role(Some(StitchRole::Top));
        builder.jump_to(9.0, 1.0);
        builder.stitch_to(9.5, 1.0);
        let cancel = AtomicBool::new(false);
        let mut stats = TravelStats::default();
        route_travel(
            &mut builder,
            Some(&left),
            &right,
            Point::new(11.0, 1.0),
            true,
            false,
            false,
            &cancel,
            &mut stats,
        )
        .unwrap();
        assert_eq!(stats.trim_inserted, 0);
        assert_eq!(stats.jump_count, 1);
        assert_eq!(stats.underpath_segments, 0);
    }
}
