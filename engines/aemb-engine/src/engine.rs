//! P5.3 empty engine: validates the canonical envelope and returns a valid
//! empty CanonicalStitchPlan with an explicit stub diagnostic. It does NOT
//! implement or approximate fill, satin, running or any other stitch algorithm.

use crate::model::{
    descriptor, engine_ref, CanonicalStitchPlan, EngineDescriptor, EngineDiagnostic, EngineError,
    EngineGenerateInput, StitchInputObject, MAX_COORD_MM, MAX_OBJECTS, PROTOCOL_VERSION,
};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::model::STITCH_TYPES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ValidatedInputInfo {
    pub object_count: usize,
}

pub fn describe() -> EngineDescriptor {
    descriptor()
}

fn invalid(message: impl Into<String>) -> EngineError {
    EngineError::new("invalid-input", message)
}

fn valid_digest(value: &str) -> bool {
    value.len() == 16 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(|ch| ch.is_control())
}

fn valid_coord(value: f64) -> bool {
    value.is_finite() && value.abs() <= MAX_COORD_MM
}

fn validate_object(index: usize, object: &StitchInputObject) -> Result<(), EngineError> {
    let prefix = format!("snapshot.objects[{index}]");
    if !valid_id(&object.embroidery_object_id) {
        return Err(invalid(format!("{prefix}.embroideryObjectId is missing or invalid")));
    }
    if !valid_id(&object.design_object_id) {
        return Err(invalid(format!("{prefix}.designObjectId is missing or invalid")));
    }
    if !object.sequence.is_finite() || object.sequence < 0.0 {
        return Err(invalid(format!("{prefix}.sequence must be a non-negative finite number")));
    }
    if let Some(z_order) = object.z_order {
        if !z_order.is_finite() {
            return Err(invalid(format!("{prefix}.zOrder must be finite when present")));
        }
    }
    if !STITCH_TYPES.contains(&object.stitch_type.as_str()) {
        return Err(invalid(format!(
            "{prefix}.stitchType \"{}\" is not part of the canonical input model",
            object.stitch_type
        )));
    }
    if !valid_id(&object.thread_color_id) {
        return Err(invalid(format!("{prefix}.threadColorId is missing or invalid")));
    }
    let parameters = &object.parameters;
    let numeric_fields = [
        ("densityMm", parameters.density_mm),
        ("angleDeg", parameters.angle_deg),
        ("pullCompensationMm", parameters.pull_compensation_mm),
        ("maxStitchLengthMm", parameters.max_stitch_length_mm),
        ("minStitchLengthMm", parameters.min_stitch_length_mm),
        ("satinSpacingMm", parameters.satin_spacing_mm),
        ("runningStitchLengthMm", parameters.running_stitch_length_mm),
    ];
    for (label, value) in numeric_fields {
        if !value.is_finite() {
            return Err(invalid(format!("{prefix}.parameters.{label} must be finite")));
        }
    }
    if let Some(width) = parameters.outline_width_mm {
        if !(0.4..=8.0).contains(&width) {
            return Err(invalid(format!("{prefix}.parameters.outlineWidthMm is outside 0.4–8 mm")));
        }
    }
    if !(-35.0..=35.0).contains(&parameters.flow_bend_deg) {
        return Err(invalid(format!("{prefix}.parameters.flowBendDeg must be between -35 and 35")));
    }
    if let Some(lean) = parameters.satin_lean_deg {
        if !lean.is_finite() {
            return Err(invalid(format!("{prefix}.parameters.satinLeanDeg must be finite")));
        }
    }
    if let Some(center) = parameters.direction_center_mm {
        if !valid_coord(center.x) || !valid_coord(center.y) {
            return Err(invalid(format!(
                "{prefix}.parameters.directionCenterMm must be a finite millimetre point"
            )));
        }
    }
    if !["none", "center", "edge", "zigzag"].contains(&parameters.underlay.as_str()) {
        return Err(invalid(format!(
            "{prefix}.parameters.underlay \"{}\" is not supported",
            parameters.underlay
        )));
    }
    if !(0.15..=2.0).contains(&parameters.density_mm) {
        return Err(invalid(format!(
            "{prefix}.parameters.densityMm {} is outside 0.15–2.0 mm",
            parameters.density_mm
        )));
    }
    if parameters.max_stitch_length_mm <= 0.0 {
        return Err(invalid(format!(
            "{prefix}.parameters.maxStitchLengthMm must be greater than 0"
        )));
    }
    if parameters.min_stitch_length_mm < 0.0
        || parameters.min_stitch_length_mm > parameters.max_stitch_length_mm
    {
        return Err(invalid(format!(
            "{prefix}.parameters.minStitchLengthMm must be between 0 and maxStitchLengthMm"
        )));
    }
    if !(0.0..=1.0).contains(&parameters.pull_compensation_mm) {
        return Err(invalid(format!(
            "{prefix}.parameters.pullCompensationMm must be between 0 and 1 mm"
        )));
    }
    for (ring_index, ring) in object.rings.iter().enumerate() {
        for (point_index, [x, y]) in ring.iter().enumerate() {
            if !valid_coord(*x) || !valid_coord(*y) {
                return Err(invalid(format!(
                    "{prefix}.rings[{ring_index}][{point_index}] must be a finite millimetre coordinate"
                )));
            }
        }
    }
    for (label, point) in [("startPoint", &object.start_point), ("endPoint", &object.end_point)] {
        if let Some(point) = point {
            if !valid_coord(point.x) || !valid_coord(point.y) {
                return Err(invalid(format!("{prefix}.{label} must be a finite millimetre coordinate")));
            }
        }
    }
    Ok(())
}

/// Structural validation of the host-normalized input envelope. Digest
/// authenticity is checked by the host before and after the call; the engine
/// checks the digest's format and snapshot/engine consistency.
pub fn validate_generate_input(input: &EngineGenerateInput) -> Result<ValidatedInputInfo, EngineError> {
    if !valid_digest(&input.input_digest) {
        return Err(invalid("inputDigest must be 16 lowercase hexadecimal characters"));
    }
    let snapshot = &input.snapshot;
    if snapshot.hash_version != 2 {
        return Err(invalid(format!(
            "snapshot.hashVersion {} is not supported; expected 2",
            snapshot.hash_version
        )));
    }
    if snapshot.engine != engine_ref() {
        return Err(invalid(format!(
            "snapshot engine {}@{} does not match sidecar {}@{}",
            snapshot.engine.id,
            snapshot.engine.version,
            engine_ref().id,
            engine_ref().version
        )));
    }
    if !snapshot.canvas.width_mm.is_finite()
        || !snapshot.canvas.height_mm.is_finite()
        || snapshot.canvas.width_mm <= 0.0
        || snapshot.canvas.height_mm <= 0.0
        || snapshot.canvas.width_mm > MAX_COORD_MM
        || snapshot.canvas.height_mm > MAX_COORD_MM
    {
        return Err(invalid("snapshot.canvas dimensions must be positive finite millimetres"));
    }
    if !snapshot.fabric.is_object() {
        return Err(invalid("snapshot.fabric must be an object"));
    }
    if snapshot.objects.len() > MAX_OBJECTS {
        return Err(invalid(format!(
            "snapshot contains {} objects; limit is {MAX_OBJECTS}",
            snapshot.objects.len()
        )));
    }
    for (index, object) in snapshot.objects.iter().enumerate() {
        validate_object(index, object)?;
    }
    Ok(ValidatedInputInfo {
        object_count: snapshot.objects.len(),
    })
}

fn cancelled_error() -> EngineError {
    EngineError::new("cancelled", "generation cancelled before completion")
}

/// Empty engine generate path. Progress is real (accept -> validate -> per
/// object cooperative cancellation -> finalize), but produces zero stitches.
pub fn generate_empty_plan(
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<CanonicalStitchPlan, EngineError> {
    progress(0.05, "accepted");
    if cancel.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }
    let info = validate_generate_input(input)?;
    progress(0.15, "validated");
    if info.object_count > 0 {
        let step = (info.object_count / 20).max(1);
        for index in 0..info.object_count {
            if cancel.load(Ordering::SeqCst) {
                return Err(cancelled_error());
            }
            if index % step == 0 {
                let fraction = 0.15 + 0.7 * (index as f64 / info.object_count as f64);
                progress(fraction, "validating");
            }
        }
    }
    if cancel.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }
    progress(0.95, "finalizing");

    let mut details = BTreeMap::new();
    details.insert(
        "implementation".to_string(),
        serde_json::Value::String("poc-empty".to_string()),
    );
    details.insert(
        "objectCount".to_string(),
        serde_json::Value::from(info.object_count),
    );
    details.insert(
        "protocolVersion".to_string(),
        serde_json::Value::from(PROTOCOL_VERSION),
    );
    let diagnostic = EngineDiagnostic {
        code: "engine-stub-no-stitches".to_string(),
        severity: "warning".to_string(),
        message: "aemb-engine P5.3 scaffold: no stitch algorithm is implemented; returned an empty plan."
            .to_string(),
        embroidery_object_id: None,
        design_object_id: None,
        stitch_index: None,
        details: Some(details),
    };
    progress(1.0, "complete");
    Ok(CanonicalStitchPlan::empty(&input.input_digest, vec![diagnostic]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{CanvasSize, EngineRef, StitchInputSnapshot};
    use serde_json::json;

    fn sample_input() -> EngineGenerateInput {
        EngineGenerateInput {
            input_digest: "0123456789abcdef".to_string(),
            snapshot: StitchInputSnapshot {
                hash_version: 2,
                engine: EngineRef {
                    id: "aemb-engine".to_string(),
                    version: crate::model::ENGINE_VERSION.to_string(),
                },
                canvas: CanvasSize {
                    width_mm: 120.0,
                    height_mm: 120.0,
                },
                fabric: json!({"id": "fabric_cotton_woven"}),
                objects: vec![StitchInputObject {
                    embroidery_object_id: "emb_1".to_string(),
                    design_object_id: "obj_1".to_string(),
                    sequence: 0.0,
                    z_order: Some(0.0),
                    stitch_type: "fill".to_string(),
                    thread_color_id: "th_red".to_string(),
                    parameters: crate::model::EmbroideryParameters {
                        density_mm: 0.4,
                        angle_deg: 45.0,
                        underlay: "edge".to_string(),
                        pull_compensation_mm: 0.2,
                        max_stitch_length_mm: 7.0,
                        min_stitch_length_mm: 0.6,
                        satin_spacing_mm: 0.45,
                        outline_width_mm: None,
                        satin_lean_deg: Some(0.0),
                        running_stitch_length_mm: 2.5,
                        direction_center_mm: None,
                        flow_bend_deg: 0.0,
                        continuous_fill: false,
                    },
                    rings: vec![vec![[20.0, 20.0], [60.0, 20.0], [60.0, 60.0], [20.0, 60.0]]],
                    open_contours: None,
                    start_point: None,
                    end_point: None,
                    trim_before: true,
                    trim_after: false,
                    stop_after: false,
                }],
            },
        }
    }

    #[test]
    fn descriptor_is_truthful_for_production_basic_algorithms() {
        let descriptor = describe();
        assert_eq!(descriptor.implementation, "production");
        assert_eq!(
            descriptor.stitch_types,
            STITCH_TYPES
        );
        assert!(!descriptor.parameters.is_empty());
        assert!(descriptor.supports_underlay);
        assert!(descriptor.supports_pull_compensation);
        assert!(descriptor.supports_angle);
        assert!(!descriptor.supports_partial);
        assert!(descriptor.supports_cancellation);
        assert_eq!(descriptor.protocol_versions, vec![1]);
        assert_eq!(descriptor.demo_algorithms, vec!["running-polyline"]);
    }

    #[test]
    fn rejects_density_outside_supported_range() {
        let mut input = sample_input();
        input.snapshot.objects[0].parameters.density_mm = 5.0;
        let error = validate_generate_input(&input).unwrap_err();
        assert_eq!(error.code, "invalid-input");
        assert!(error.message.contains("densityMm"));
    }

    #[test]
    fn rejects_pull_compensation_outside_supported_range() {
        let mut input = sample_input();
        input.snapshot.objects[0].parameters.pull_compensation_mm = 1.5;
        let error = validate_generate_input(&input).unwrap_err();
        assert_eq!(error.code, "invalid-input");
        assert!(error.message.contains("pullCompensationMm"));
    }

    #[test]
    fn valid_input_produces_deterministic_empty_plan() {
        let input = sample_input();
        let cancel = AtomicBool::new(false);
        let first = generate_empty_plan(&input, &cancel, |_, _| {}).expect("stub plan");
        let second = generate_empty_plan(&input, &cancel, |_, _| {}).expect("stub plan");
        assert_eq!(first, second);
        assert!(first.stitches.is_empty());
        assert!(first.color_blocks.is_empty());
        assert!(!first.partial);
        assert_eq!(first.engine, engine_ref());
        assert_eq!(first.input_digest, "0123456789abcdef");
        assert_eq!(first.diagnostics.len(), 1);
        assert_eq!(first.diagnostics[0].code, "engine-stub-no-stitches");
        assert_eq!(first.diagnostics[0].severity, "warning");
    }

    #[test]
    fn rejects_engine_mismatch_and_bad_digest() {
        let mut input = sample_input();
        input.input_digest = "XYZ".to_string();
        assert_eq!(validate_generate_input(&input).unwrap_err().code, "invalid-input");

        let mut input = sample_input();
        input.snapshot.engine.version = "9.9.9".to_string();
        assert_eq!(validate_generate_input(&input).unwrap_err().code, "invalid-input");
    }

    #[test]
    fn rejects_out_of_range_coordinate() {
        let mut input = sample_input();
        input.snapshot.objects[0].rings[0][0] = [f64::INFINITY, 0.0];
        assert_eq!(validate_generate_input(&input).unwrap_err().code, "invalid-input");
    }

    #[test]
    fn cancellation_before_generation_returns_cancelled() {
        let cancel = AtomicBool::new(true);
        let error = generate_empty_plan(&sample_input(), &cancel, |_, _| {}).unwrap_err();
        assert_eq!(error.code, "cancelled");
    }
}
