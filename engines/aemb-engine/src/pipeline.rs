//! Engine pipeline: canonical input -> object-level generators -> global
//! planner/optimizer -> quality checks -> canonical plan.
//!
//! Object-level generators only write into a local `StitchBuilder`. Production
//! mode then orders objects/colors, routes inter-object travel (with hidden
//! underpath), assembles stitches and runs trim/jump + min/max stitch
//! optimization. Demo mode preserves the P5.4 minimal running subset.

use crate::algorithms::{
    bean_pass, compensation_rings, effective_max_stitch, fill_rings, points_from_rings, running_pass,
    satin_rings, with_underlay,
};
use crate::algorithms::common::check_cancel;
use crate::engine::validate_generate_input;
use crate::model::{
    engine_ref, CanonicalStitchPlan, EmbroideryParameters, EngineDiagnostic, EngineError,
    EngineGenerateInput, StitchInputObject, StitchKind, StitchRole, MAX_STITCHES,
    PLAN_SCHEMA_VERSION,
};
use crate::planner::{
    check_plan_quality, optimize::optimize_with_anchors, order_objects,
    travel::{route_travel_with_mode, TravelMode}, OptimizeStats, OrderResult, PlannedObject, TravelStats,
};
use crate::stitch::StitchBuilder;
use aemb_geometry::{Point, Ring, Shape};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

pub const DEMO_ALGORITHM: &str = "running-polyline";
pub const DEMO_DIAGNOSTIC_CODE: &str = "demo-only-running-polyline";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipelineMode {
    Production,
    Demo,
}

fn validate_demo_support(object: &StitchInputObject) -> Result<(), EngineError> {
    if object.stitch_type != "running" {
        return Err(EngineError::new(
            "unsupported-feature",
            format!(
                "P5.4 demo supports only running stitch objects; object {} uses {}",
                object.embroidery_object_id, object.stitch_type
            ),
        )
        .with_detail("objectId", object.embroidery_object_id.clone())
        .with_detail("stitchType", object.stitch_type.clone()));
    }
    if object.parameters.pull_compensation_mm.abs() > 1e-9 {
        return Err(EngineError::new(
            "unsupported-feature",
            format!(
                "P5.4 demo supports pullCompensationMm=0 only; object {} requests {}",
                object.embroidery_object_id, object.parameters.pull_compensation_mm
            ),
        )
        .with_detail("objectId", object.embroidery_object_id.clone())
        .with_detail("pullCompensationMm", object.parameters.pull_compensation_mm));
    }
    Ok(())
}

fn diagnostic_for_object(
    code: &str,
    message: String,
    object: &StitchInputObject,
) -> EngineDiagnostic {
    EngineDiagnostic {
        code: code.to_string(),
        severity: "warning".to_string(),
        message,
        embroidery_object_id: Some(object.embroidery_object_id.clone()),
        design_object_id: Some(object.design_object_id.clone()),
        stitch_index: None,
        details: None,
    }
}

fn outline_usable(object: &StitchInputObject) -> bool {
    let open = object.open_contours.unwrap_or(false);
    let minimum_points = if open { 2 } else { 3 };
    !object.rings.is_empty() && object.rings[0].len() >= minimum_points
}

/// Generate one object's stitches into the given builder. Outline validity and
/// pull compensation are handled by the caller.
fn generate_object_with_rings(
    builder: &mut StitchBuilder,
    object: &StitchInputObject,
    rings: &[Vec<Point>],
    cancel: &AtomicBool,
    diagnostics: &mut Vec<EngineDiagnostic>,
) -> Result<(), EngineError> {
    let open = object.open_contours.unwrap_or(false);
    builder.set_source_object(Some(&object.design_object_id));
    with_underlay(
        builder,
        rings,
        &object.parameters,
        &object.stitch_type,
        cancel,
    )?;

    let max_stitch = effective_max_stitch(&object.parameters);
    match object.stitch_type.as_str() {
        "satin" => {
            let mut warnings = Vec::new();
            satin_rings(builder, rings, &object.parameters, cancel, &mut warnings)?;
            for warning in warnings {
                diagnostics.push(diagnostic_for_object("satin-column-wide", warning, object));
            }
        }
        kind @ ("running" | "bean") if open && object.parameters.continuous_fill => {
            // Frozen tone trails are separated only at genuine interruptions.
            // Avoid leaving a long uncut float between disconnected islands.
            for (index, ring) in rings.iter().enumerate() {
                if index > 0 { builder.trim(); }
                let pass = if kind == "running" { running_pass } else { bean_pass };
                pass(builder, std::slice::from_ref(ring),
                    object.parameters.running_stitch_length_mm, false, max_stitch, cancel)?;
            }
        }
        "running" => {
            running_pass(
                builder,
                rings,
                object.parameters.running_stitch_length_mm,
                !open,
                max_stitch,
                cancel,
            )?;
        }
        "bean" => {
            bean_pass(
                builder,
                rings,
                object.parameters.running_stitch_length_mm,
                !open,
                max_stitch,
                cancel,
            )?;
        }
        kind @ ("doubleRun" | "sculpture" | "zigzag" | "blanket" | "stem") => {
            crate::algorithms::outline::outline_pass(
                builder, rings, kind, &object.parameters, !open, cancel,
            )?;
        }
        "fill" | "tatami" => {
            fill_rings(builder, rings, &object.parameters, cancel)?;
        }
        other => {
            return Err(EngineError::new(
                "unsupported-feature",
                format!(
                    "object {} uses unsupported stitch type \"{other}\"",
                    object.embroidery_object_id
                ),
            )
            .with_detail("objectId", object.embroidery_object_id.clone())
            .with_detail("stitchType", other.to_string()));
        }
    }
    Ok(())
}

/// Legacy P5.4 demo object generation (pull compensation applied even to open
/// contours and without global planning/optimization).
fn generate_object_legacy(
    builder: &mut StitchBuilder,
    object: &StitchInputObject,
    cancel: &AtomicBool,
    diagnostics: &mut Vec<EngineDiagnostic>,
) -> Result<(), EngineError> {
    if !outline_usable(object) {
        diagnostics.push(diagnostic_for_object(
            "object-empty-outline",
            format!(
                "Object \"{}\" has no usable outline and was skipped.",
                object.embroidery_object_id
            ),
            object,
        ));
        return Ok(());
    }
    let raw_rings = points_from_rings(&object.rings);
    let rings = compensation_rings(&raw_rings, object.parameters.pull_compensation_mm);
    generate_object_with_rings(builder, object, &rings, cancel, diagnostics)
}

fn generate_local_object(
    input_index: usize,
    object: &StitchInputObject,
    cancel: &AtomicBool,
    diagnostics: &mut Vec<EngineDiagnostic>,
) -> Result<Option<PlannedObject>, EngineError> {
    check_cancel(cancel)?;
    if !outline_usable(object) {
        diagnostics.push(diagnostic_for_object(
            "object-empty-outline",
            format!(
                "Object \"{}\" has no usable outline and was skipped.",
                object.embroidery_object_id
            ),
            object,
        ));
        return Ok(None);
    }

    let open = object.open_contours.unwrap_or(false);
    let raw_rings = points_from_rings(&object.rings);
    // P5.7 pull compensation: only closed shapes have an enclosed area to
    // compensate; open outline paths are left unchanged.
    let rings = if open {
        raw_rings
    } else {
        compensation_rings(&raw_rings, object.parameters.pull_compensation_mm)
    };

    let sentinel = Point::new(-1_000_000.0, -1_000_000.0);
    let start_point = object.start_point.map(|p| Point::new(p.x, p.y));
    let local_origin = start_point.unwrap_or(sentinel);
    let mut local = StitchBuilder::with_origin(local_origin);
    local.set_thread(&object.thread_color_id);
    generate_object_with_rings(&mut local, object, &rings, cancel, diagnostics)?;
    let mut local_stitches = local.into_raw_stitches();

    let target = if let Some(start) = start_point {
        start
    } else if let Some(first) = local_stitches.first() {
        if first.kind == StitchKind::Jump {
            let first = local_stitches.remove(0);
            Point::new(first.x, first.y)
        } else {
            Point::new(first.x, first.y)
        }
    } else {
        diagnostics.push(diagnostic_for_object(
            "object-no-stitches",
            format!(
                "Object \"{}\" produced no stitches and was skipped.",
                object.embroidery_object_id
            ),
            object,
        ));
        return Ok(None);
    };

    if local_stitches.is_empty() {
        diagnostics.push(diagnostic_for_object(
            "object-no-stitches",
            format!(
                "Object \"{}\" produced no stitches and was skipped.",
                object.embroidery_object_id
            ),
            object,
        ));
        return Ok(None);
    }

    let shape = Shape::new(rings.iter().map(|ring| Ring::new(ring.clone())).collect());
    let bounds = shape.bounds();
    let entry_role = if start_point.is_some() {
        Some(StitchRole::Top)
    } else {
        local_stitches
            .first()
            .and_then(|stitch| stitch.role)
            .or(Some(StitchRole::Top))
    };
    Ok(Some(PlannedObject {
        input_index,
        embroidery_object_id: object.embroidery_object_id.clone(),
        design_object_id: object.design_object_id.clone(),
        thread_color_id: object.thread_color_id.clone(),
        stitch_type: object.stitch_type.clone(),
        z_order: object.z_order.unwrap_or(0.0),
        sequence: object.sequence,
        bounds,
        shape,
        stitches: local_stitches,
        target,
        entry_role,
        trim_before: object.trim_before,
        trim_after: object.trim_after,
        stop_after: object.stop_after,
        parameters: object.parameters.clone(),
    }))
}

fn planner_summary_diagnostic(
    objects: usize,
    order: &OrderResult,
    travel: &TravelStats,
    optimize: &OptimizeStats,
    color_changes: usize,
) -> EngineDiagnostic {
    let mut details = BTreeMap::new();
    let mut put = |key: &str, value: usize| {
        details.insert(key.to_string(), serde_json::Value::from(value));
    };
    put("objects", objects);
    put("orderingConstraints", order.constraints);
    put("colorChanges", color_changes);
    put("underpathSegments", travel.underpath_segments);
    put("travelJumps", travel.jump_count);
    put("travelTrimsInserted", travel.trim_inserted);
    put("jumpsCollapsed", optimize.jumps_collapsed);
    put("trimsInserted", optimize.trims_inserted);
    put("trimsRemoved", optimize.trims_removed);
    put("normalPointsRemoved", optimize.normal_points_removed);
    put("maxSplitsAdded", optimize.max_splits_added);
    put("tinyBefore", optimize.tiny_before);
    put("tinyAfter", optimize.tiny_after);
    put("longBefore", optimize.long_before);
    put("longAfter", optimize.long_after);
    details.insert(
        "colorOrder".to_string(),
        serde_json::Value::String(order.color_order.join(",")),
    );
    EngineDiagnostic {
        code: "planner-summary".to_string(),
        severity: "info".to_string(),
        message: "Global object/color ordering, travel routing and stitch optimization applied."
            .to_string(),
        embroidery_object_id: None,
        design_object_id: None,
        stitch_index: None,
        details: Some(details),
    }
}

fn generate_simple_demo(
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<CanonicalStitchPlan, EngineError> {
    progress(0.05, "accepted");
    check_cancel(cancel)?;
    let info = validate_generate_input(input)?;
    progress(0.15, "validated");
    for object in &input.snapshot.objects {
        validate_demo_support(object)?;
    }

    let mut diagnostics = vec![EngineDiagnostic {
        code: DEMO_DIAGNOSTIC_CODE.to_string(),
        severity: "warning".to_string(),
        message: format!(
            "P5.4 minimal running-stitch demo ({DEMO_ALGORITHM}); not a production digitizer."
        ),
        embroidery_object_id: None,
        design_object_id: None,
        stitch_index: None,
        details: Some(BTreeMap::from([
            (
                "algorithm".to_string(),
                serde_json::Value::String(DEMO_ALGORITHM.to_string()),
            ),
            (
                "objectCount".to_string(),
                serde_json::Value::from(info.object_count),
            ),
        ])),
    }];

    let mut builder = StitchBuilder::new();
    let mut previous_thread: Option<String> = None;
    let mut is_first = true;
    let object_count = input.snapshot.objects.len();
    for (index, object) in input.snapshot.objects.iter().enumerate() {
        check_cancel(cancel)?;
        let thread = &object.thread_color_id;
        if previous_thread.is_some() && previous_thread.as_deref() != Some(thread.as_str()) {
            builder.trim();
        } else if !is_first
            && previous_thread.as_deref() == Some(thread.as_str())
            && object.trim_before
        {
            builder.trim();
        }
        builder.set_thread(thread);

        if let Some(start) = object.start_point {
            builder.set_role(Some(StitchRole::Top));
            builder.jump_to(start.x, start.y);
        }
        generate_object_legacy(&mut builder, object, cancel, &mut diagnostics)?;
        if let Some(end) = object.end_point {
            builder.set_role(Some(StitchRole::Top));
            builder.jump_to(end.x, end.y);
        }
        if object.trim_after {
            builder.trim();
        }
        if object.stop_after {
            builder.stop();
        }

        previous_thread = Some(thread.clone());
        is_first = false;
        let fraction = 0.15 + 0.75 * ((index + 1) as f64 / object_count.max(1) as f64);
        progress(fraction, "stitching");
    }

    check_cancel(cancel)?;
    progress(0.95, "finalizing");
    builder.end();
    let (stitches, color_blocks, statistics) = builder.finish();
    if stitches.len() > MAX_STITCHES {
        return Err(EngineError::new(
            "unsupported-feature",
            format!(
                "engine output {} stitches exceeds the canonical limit {MAX_STITCHES}",
                stitches.len()
            ),
        ));
    }
    progress(1.0, "complete");
    Ok(CanonicalStitchPlan {
        schema_version: PLAN_SCHEMA_VERSION,
        engine: engine_ref(),
        input_digest: input.input_digest.clone(),
        units: "mm".to_string(),
        origin: "top-left".to_string(),
        y_axis: "down".to_string(),
        stitches,
        color_blocks,
        statistics,
        diagnostics,
        partial: false,
    })
}

/// Only reusable object-local output from the preceding production run.
/// Travel, color blocks, optimization and quality always run on the complete job.
#[derive(Default)]
pub struct LocalObjectCache {
    entries: BTreeMap<String, (StitchInputObject, PlannedObject)>,
    reused: usize,
}

impl LocalObjectCache {
    pub fn generate(
        &mut self,
        input: &EngineGenerateInput,
        cancel: &AtomicBool,
        progress: impl Fn(f64, &str),
    ) -> Result<CanonicalStitchPlan, EngineError> {
        generate_production(Some(self), input, cancel, progress)
    }
}

fn generate_production(
    mut cache: Option<&mut LocalObjectCache>,
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<CanonicalStitchPlan, EngineError> {
    progress(0.05, "accepted");
    check_cancel(cancel)?;
    validate_generate_input(input)?;
    progress(0.15, "validated");

    let mut diagnostics: Vec<EngineDiagnostic> = Vec::new();
    let object_count = input.snapshot.objects.len();
    // Move cache hits into this run, avoiding a second copy of their stitch arrays.
    let mut previous = cache.as_deref_mut().map(|c| std::mem::take(&mut c.entries)).unwrap_or_default();
    let mut reused = 0;
    let mut cacheable = Vec::with_capacity(object_count);
    let mut planned_objects: Vec<PlannedObject> = Vec::new();
    for (index, object) in input.snapshot.objects.iter().enumerate() {
        check_cancel(cancel)?;
        let diagnostic_count = diagnostics.len();
        // Preview clones get fresh embroidery ids, while design ids remain
        // stable. Locally generated points reference the design id only.
        let hit = previous.remove(&object.design_object_id)
            .and_then(|(mut key, local)| {
                key.embroidery_object_id.clone_from(&object.embroidery_object_id);
                (key == *object).then_some((key, local))
            });
        let planned = if let Some((_, mut local)) = hit {
            local.input_index = index;
            local.embroidery_object_id.clone_from(&object.embroidery_object_id);
            reused += 1;
            Some(local)
        } else {
            generate_local_object(index, object, cancel, &mut diagnostics)?
        };
        if let Some(local) = planned {
            // Regenerate objects with diagnostics so warnings cannot go missing on a hit.
            cacheable.push(diagnostic_count == diagnostics.len());
            planned_objects.push(local);
        }
        let fraction = 0.15 + 0.55 * ((index + 1) as f64 / object_count.max(1) as f64);
        progress(fraction, "generating");
    }

    check_cancel(cancel)?;
    progress(0.72, "planning");
    let order = order_objects(&planned_objects);
    if order.layer_order_only {
        diagnostics.push(EngineDiagnostic {
            code: "layer-order-only".to_string(),
            severity: "warning".to_string(),
            message: "图形重叠过多，已按图层顺序制版，请核对换色次数。".to_string(),
            embroidery_object_id: None,
            design_object_id: None,
            stitch_index: None,
            details: None,
        });
    }

    progress(0.76, "stitching");
    let mut builder = StitchBuilder::new();
    let mut previous_thread: Option<String> = None;
    let mut previous_object: Option<&PlannedObject> = None;
    let mut is_first = true;
    let mut travel_stats = TravelStats::default();
    let mut anchors = Vec::new();
    let ordered_count = order.order.len();

    for (position, object_index) in order.order.iter().enumerate() {
        check_cancel(cancel)?;
        let object = &planned_objects[*object_index];
        let same_thread = previous_thread.as_deref() == Some(object.thread_color_id.as_str());
        let mut trim_already = false;
        if is_first {
            builder.set_thread(&object.thread_color_id);
        } else {
            let previous = previous_object.expect("previous object exists after first");
            builder.set_source_object(Some(&previous.design_object_id));
            builder.set_role(Some(StitchRole::Top));
            if !same_thread {
                if builder.last_stitch_kind() != Some(StitchKind::Trim) {
                    builder.trim();
                }
                builder.set_thread(&object.thread_color_id);
                trim_already = true;
            } else {
                if object.trim_before {
                    if builder.last_stitch_kind() != Some(StitchKind::Trim) {
                        builder.trim();
                    }
                    trim_already = true;
                }
                builder.set_thread(&object.thread_color_id);
            }
        }

        let source = &input.snapshot.objects[object.input_index];
        let has_start = source.start_point.is_some();
        let from_end = previous_object
            .is_some_and(|prev| input.snapshot.objects[prev.input_index].end_point.is_some());
        // A manual waypoint must not become a hidden line of normal stitches.
        let mode = if is_first {
            TravelMode::First
        } else if has_start || from_end {
            TravelMode::JumpOnly
        } else {
            TravelMode::Automatic
        };
        let before_travel = builder.stitch_count();
        route_travel_with_mode(
            &mut builder,
            previous_object,
            object,
            object.target,
            same_thread,
            trim_already,
            mode,
            cancel,
            &mut travel_stats,
        )?;
        if has_start && builder.stitch_count() > before_travel
            && builder.last_stitch_kind() == Some(StitchKind::Jump)
        {
            anchors.push(builder.stitch_count() - 1);
        }

        for stitch in &object.stitches {
            builder.append_raw_stitch(stitch.clone());
        }

        builder.set_source_object(Some(&object.design_object_id));
        builder.set_role(Some(StitchRole::Top));
        if let Some(end) = source.end_point {
            let index = builder.stitch_count();
            builder.jump_to(end.x, end.y);
            if builder.stitch_count() > index {
                anchors.push(index);
                travel_stats.jump_count += 1;
            }
        }
        if object.trim_after && builder.last_stitch_kind() != Some(StitchKind::Trim) {
            builder.trim();
        }
        if object.stop_after {
            builder.stop();
        }

        previous_thread = Some(object.thread_color_id.clone());
        previous_object = Some(object);
        is_first = false;
        let fraction = 0.76 + 0.14 * ((position + 1) as f64 / ordered_count.max(1) as f64);
        progress(fraction, "stitching");
    }

    let (raw_stitches, raw_blocks) = if is_first {
        // No usable objects: finish() emits a single origin end command.
        let (stitches, blocks, _) = builder.finish();
        (stitches, blocks)
    } else {
        builder.end();
        let (stitches, blocks, _) = builder.finish();
        (stitches, blocks)
    };

    check_cancel(cancel)?;
    progress(0.91, "optimizing");
    let params_by_design: BTreeMap<String, EmbroideryParameters> = planned_objects
        .iter()
        .map(|object| {
            (
                object.design_object_id.clone(),
                object.parameters.clone(),
            )
        })
        .collect();
    let optimized = optimize_with_anchors(raw_stitches, &raw_blocks, &params_by_design, &anchors, cancel)?;
    if optimized.stitches.len() > MAX_STITCHES {
        return Err(EngineError::new(
            "unsupported-feature",
            format!(
                "engine output {} stitches exceeds the canonical limit {MAX_STITCHES}",
                optimized.stitches.len()
            ),
        ));
    }
    progress(0.95, "finalizing");

    let quality = check_plan_quality(
        &optimized.stitches,
        &optimized.statistics,
        input,
        &mut diagnostics,
    );
    let _ = quality;
    diagnostics.push(planner_summary_diagnostic(
        planned_objects.len(),
        &order,
        &travel_stats,
        &optimized.stats,
        optimized.statistics.color_changes,
    ));
    check_cancel(cancel)?;
    if let Some(cache) = cache {
        cache.reused = reused;
        // Bound retained work even when dense local output is reduced by optimization.
        let mut budget = 250_000usize;
        for (local, eligible) in planned_objects.into_iter().zip(cacheable) {
            let object = &input.snapshot.objects[local.input_index];
            let cost = local.stitches.len() + object.rings.iter().map(Vec::len).sum::<usize>();
            if eligible && cost <= budget {
                budget -= cost;
                cache.entries.insert(object.design_object_id.clone(), (object.clone(), local));
            }
        }
    }
    progress(1.0, "complete");

    Ok(CanonicalStitchPlan {
        schema_version: PLAN_SCHEMA_VERSION,
        engine: engine_ref(),
        input_digest: input.input_digest.clone(),
        units: "mm".to_string(),
        origin: "top-left".to_string(),
        y_axis: "down".to_string(),
        stitches: optimized.stitches,
        color_blocks: optimized.color_blocks,
        statistics: optimized.statistics,
        diagnostics,
        partial: false,
    })
}

/// Production pipeline: validates input, generates all supported stitch types
/// (running, bean, fill, tatami, satin + basic underlay/pull compensation),
/// then applies object/color ordering, travel routing/underpath, trim/jump and
/// min/max stitch optimization plus quality diagnostics.
pub fn generate_plan(
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<CanonicalStitchPlan, EngineError> {
    generate_plan_with_mode(input, cancel, progress, PipelineMode::Production)
}

pub fn generate_plan_with_mode(
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
    mode: PipelineMode,
) -> Result<CanonicalStitchPlan, EngineError> {
    match mode {
        PipelineMode::Demo => generate_simple_demo(input, cancel, progress),
        PipelineMode::Production => generate_production(None, input, cancel, progress),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        CanvasSize, EmbroideryParameters, EngineRef, Point as InputPoint, StitchInputObject, StitchInputSnapshot,
        ENGINE_VERSION,
    };
    use serde_json::json;

    fn params(pull: f64) -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 45.0,
            underlay: "none".to_string(),
            pull_compensation_mm: pull,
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

    fn object(open: bool, pull: f64, stitch_type: &str, rings: Vec<Vec<[f64; 2]>>) -> StitchInputObject {
        StitchInputObject {
            embroidery_object_id: "emb_1".to_string(),
            design_object_id: "obj_1".to_string(),
            sequence: 0.0,
            z_order: Some(0.0),
            stitch_type: stitch_type.to_string(),
            thread_color_id: "th_red".to_string(),
            parameters: params(pull),
            rings,
            open_contours: Some(open),
            start_point: None,
            end_point: None,
            trim_before: true,
            trim_after: false,
            stop_after: false,
        }
    }

    fn input(objects: Vec<StitchInputObject>) -> EngineGenerateInput {
        EngineGenerateInput {
            input_digest: "0123456789abcdef".to_string(),
            snapshot: StitchInputSnapshot {
                hash_version: 2,
                engine: EngineRef {
                    id: "aemb-engine".to_string(),
                    version: ENGINE_VERSION.to_string(),
                },
                canvas: CanvasSize {
                    width_mm: 120.0,
                    height_mm: 120.0,
                },
                fabric: json!({"id": "fabric_cotton_woven"}),
                objects,
            },
        }
    }

    #[test]
    fn decorative_stitches_follow_open_paths_without_implicit_underlay() {
        let cancel = AtomicBool::new(false);
        for (kind, expected) in [
            ("doubleRun", vec![(12., 10.), (14., 10.), (12., 10.), (10., 10.)]),
            ("sculpture", vec![(12., 10.), (10., 10.), (12., 10.), (14., 10.)]),
            ("zigzag", vec![(10.5, 11.), (11.5, 9.), (12.5, 11.), (13.5, 9.), (14., 10.)]),
            ("blanket", vec![(12., 10.), (12., 12.), (12., 10.), (14., 10.), (14., 12.), (14., 10.)]),
            ("stem", vec![(12., 11.), (11., 9.), (14., 11.), (13., 9.), (14., 10.)]),
        ] {
            let mut item = object(true, 0.5, kind, vec![vec![
                [10., 10.], [10.1, 10.], [11., 10.], [11., 10.], [14., 10.],
            ]]);
            item.parameters.running_stitch_length_mm = 2.;
            item.parameters.underlay = "edge".into();
            let plan = generate_plan(&input(vec![item]), &cancel, |_, _| {}).unwrap();
            let normal: Vec<_> = plan.stitches.iter().filter(|s| s.kind == StitchKind::Normal)
                .map(|s| (s.x, s.y)).collect();
            assert_eq!(normal, expected, "{kind}");
            assert!(!plan.stitches.iter().any(|s| s.role == Some(StitchRole::Underlay)));
        }
    }

    #[test]
    fn decorative_closed_paths_obey_limits_and_cancel() {
        for kind in ["doubleRun", "sculpture", "zigzag", "blanket", "stem"] {
            let mut item = object(false, 0., kind, vec![vec![
                [10., 10.], [22., 10.], [22., 20.], [10., 20.],
            ]]);
            item.parameters.outline_width_mm = Some(6.);
            item.parameters.max_stitch_length_mm = 2.;
            let job = input(vec![item]);
            let plan = generate_plan(&job, &AtomicBool::new(false), |_, _| {}).unwrap();
            let end = plan.stitches.iter().rev().find(|s| s.kind == StitchKind::Normal).unwrap();
            assert_eq!((end.x, end.y), (10., 10.), "{kind}");
            for pair in plan.stitches.windows(2) {
                if pair[1].kind == StitchKind::Normal {
                    assert!((pair[1].x-pair[0].x).hypot(pair[1].y-pair[0].y) <= 2.001, "{kind}");
                }
            }
            assert!(generate_plan(&job, &AtomicBool::new(true), |_, _| {}).is_err());
        }
    }

    #[test]
    fn local_reuse_preserves_full_plan_after_changes_and_cancellation() {
        let cancel = AtomicBool::new(false);
        let mut cache = LocalObjectCache::default();
        let square = vec![vec![[5., 5.], [23., 5.], [23., 23.], [5., 23.]]];
        let first = object(false, 0.1, "fill", square.clone());
        let mut second = object(false, 0.0, "running", square);
        second.embroidery_object_id = "emb_2".into();
        second.design_object_id = "obj_2".into();
        second.sequence = 1.0;
        second.z_order = Some(1.);
        for p in &mut second.rings[0] { p[0] += 40.; }
        let mut job = input(vec![first, second]);
        let mut compare = |job: &EngineGenerateInput, count| {
            let warm = cache.generate(job, &cancel, |_, _| {}).unwrap();
            let cold = generate_plan(job, &cancel, |_, _| {}).unwrap();
            assert_eq!(cache.reused, count);
            assert_eq!(serde_json::to_value(warm).unwrap(), serde_json::to_value(cold).unwrap());
        };
        compare(&job, 0);
        compare(&job, 2);
        job.snapshot.objects[0].embroidery_object_id = "fresh_preview".into();
        compare(&job, 2);
        job.snapshot.objects[0].parameters.flow_bend_deg = 20.;
        compare(&job, 1);
        job.snapshot.objects[0].parameters.angle_deg = 17.;
        compare(&job, 1);
        job.snapshot.objects[1].rings[0][0][0] += 2.;
        compare(&job, 1);
        job.snapshot.objects[1].thread_color_id = "th_blue".into();
        compare(&job, 1);
        job.snapshot.objects[0].stop_after = true;
        compare(&job, 1);
        job.snapshot.objects[1].start_point = Some(InputPoint { x: 45., y: 1. });
        compare(&job, 1);
        job.snapshot.objects[1].end_point = Some(InputPoint { x: 66., y: 8. });
        compare(&job, 1);
        compare(&job, 2);
        job.snapshot.objects.remove(0);
        compare(&job, 1);
        assert!(cache.generate(&job, &AtomicBool::new(true), |_, _| {}).is_err());
        assert_eq!(cache.entries.len(), 1);
    }

    #[test]
    fn lettering_uses_one_entry_and_exit_before_trim_and_stop() {
        let mut first = object(true, 0., "running", vec![vec![[10., 10.], [15., 10.]]]);
        let mut last = object(true, 0., "running", vec![vec![[20., 10.], [25., 10.]]]);
        first.start_point = Some(InputPoint { x: 6.123, y: 6. });
        last.embroidery_object_id = "part_2".into();
        last.sequence = 1.;
        last.end_point = Some(InputPoint { x: 105., y: 105. });
        last.trim_after = true;
        last.stop_after = true;
        let plan = generate_plan(&input(vec![first, last]), &AtomicBool::new(false), |_, _| {}).unwrap();
        use StitchKind::*;
        let events: Vec<_> = plan.stitches.iter()
            .filter(|s| s.kind != Normal)
            .map(|s| (s.kind, s.x, s.y))
            .collect();
        assert_eq!(events, vec![
            (Jump, 6.12, 6.), (Jump, 10., 10.), (Trim, 15., 10.), (Jump, 20., 10.),
            (Jump, 105., 105.), (Trim, 105., 105.), (Stop, 105., 105.), (End, 105., 105.),
        ]);
        assert_eq!(plan.statistics.normal, 4);
        assert_eq!(plan.color_blocks.len(), 2);
        assert!(plan.stitches.iter().all(|s| s.source_object_id.as_deref() == Some("obj_1")));
    }

    #[test]
    fn adjacent_exit_and_entry_are_not_collapsed_trimmed_or_sewn_as_underpath() {
        let mut first = object(false, 0., "running", vec![vec![
            [5., 5.], [35., 5.], [35., 35.], [5., 35.],
        ]]);
        first.end_point = Some(InputPoint { x: 14., y: 14. });
        let mut second = object(true, 0., "running", vec![vec![[16., 14.], [21., 14.]]]);
        second.embroidery_object_id = "emb_2".into();
        second.design_object_id = "obj_2".into();
        second.sequence = 1.;
        second.trim_before = false;
        second.start_point = Some(InputPoint { x: 15., y: 14. });
        let plan = generate_plan(&input(vec![first, second]), &AtomicBool::new(false), |_, _| {}).unwrap();
        let jumps: Vec<_> = plan.stitches.iter()
            .filter(|s| s.kind == StitchKind::Jump)
            .map(|s| (s.x, s.y, s.source_object_id.as_deref().unwrap()))
            .collect();
        assert_eq!(jumps, vec![
            (5., 5., "obj_1"), (14., 14., "obj_1"), (15., 14., "obj_2"), (16., 14., "obj_2"),
        ]);
        assert_eq!(plan.statistics.trim, 0);
        assert!(!plan.stitches.iter().any(|s| s.role == Some(StitchRole::Underlay)));
    }

    #[test]
    fn open_running_skips_pull_compensation_while_closed_fill_applies_it() {
        let cancel = AtomicBool::new(false);
        let open_line = vec![vec![[20.0, 20.0], [50.0, 30.0], [80.0, 25.0], [100.0, 50.0]]];
        let with_comp = generate_plan(
            &input(vec![object(true, 0.5, "running", open_line.clone())]),
            &cancel,
            |_, _| {},
        )
        .unwrap();
        let without_comp = generate_plan(
            &input(vec![object(true, 0.0, "running", open_line)]),
            &cancel,
            |_, _| {},
        )
        .unwrap();
        assert_eq!(with_comp.stitches, without_comp.stitches);
        assert_eq!(with_comp.statistics, without_comp.statistics);

        let square = vec![vec![[20.0, 20.0], [50.0, 20.0], [50.0, 50.0], [20.0, 50.0]]];
        let closed_comp = generate_plan(
            &input(vec![object(false, 0.3, "fill", square.clone())]),
            &cancel,
            |_, _| {},
        )
        .unwrap();
        let closed_plain = generate_plan(
            &input(vec![object(false, 0.0, "fill", square)]),
            &cancel,
            |_, _| {},
        )
        .unwrap();
        assert_ne!(closed_comp.statistics.bounds, closed_plain.statistics.bounds);
        assert!(closed_comp.statistics.bounds.max_x > closed_plain.statistics.bounds.max_x);
    }

    #[test]
    fn empty_input_produces_single_end_and_quality_warning() {
        let cancel = AtomicBool::new(false);
        let plan = generate_plan(&input(vec![]), &cancel, |_, _| {}).unwrap();
        assert_eq!(plan.stitches.len(), 1);
        assert_eq!(plan.stitches[0].kind, StitchKind::End);
        assert!(plan.diagnostics.iter().any(|item| item.code == "stitch-count-empty"));
        assert!(plan.diagnostics.iter().any(|item| item.code == "planner-summary"));
    }
}
