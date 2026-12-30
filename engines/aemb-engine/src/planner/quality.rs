//! Structured post-generation quality checks emitted as canonical diagnostics.
//!
//! These mirror the existing TypeScript quality rules (density range, long/tiny
//! stitches, soft stitch-count limit, empty output) so the Rust engine reports
//! the same issues at plan time without re-running the Builtin digitizer.

use crate::model::{
    EngineDiagnostic, EngineGenerateInput, EmbroideryParameters, Stitch, StitchStatistics,
};
use crate::planner::optimize::length_issues;
use std::collections::BTreeMap;

pub const RECOMMENDED_DENSITY_MIN_MM: f64 = 0.2;
pub const RECOMMENDED_DENSITY_MAX_MM: f64 = 1.2;
pub const STITCH_COUNT_SOFT_LIMIT: usize = 250_000;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QualitySummary {
    pub tiny_stitches: usize,
    pub long_stitches: usize,
    pub density_warnings: usize,
}

fn warning(
    code: &str,
    message: String,
    embroidery_object_id: Option<String>,
    design_object_id: Option<String>,
    details: Option<BTreeMap<String, serde_json::Value>>,
) -> EngineDiagnostic {
    EngineDiagnostic {
        code: code.to_string(),
        severity: "warning".to_string(),
        message,
        embroidery_object_id,
        design_object_id,
        stitch_index: None,
        details,
    }
}

pub fn check_plan_quality(
    stitches: &[Stitch],
    statistics: &StitchStatistics,
    input: &EngineGenerateInput,
    diagnostics: &mut Vec<EngineDiagnostic>,
) -> QualitySummary {
    let params_by_design: BTreeMap<String, EmbroideryParameters> = input
        .snapshot
        .objects
        .iter()
        .map(|object| {
            (
                object.design_object_id.clone(),
                object.parameters.clone(),
            )
        })
        .collect();
    let (tiny_stitches, long_stitches) = length_issues(stitches, &params_by_design);
    let mut summary = QualitySummary {
        tiny_stitches,
        long_stitches,
        density_warnings: 0,
    };

    // Density check (mirrors TS density-range check: recommended 0.2–1.2 mm).
    for object in &input.snapshot.objects {
        let density = object.parameters.density_mm;
        if density < RECOMMENDED_DENSITY_MIN_MM || density > RECOMMENDED_DENSITY_MAX_MM {
            summary.density_warnings += 1;
            diagnostics.push(warning(
                "density-out-of-recommended-range",
                format!(
                    "Object \"{}\" densityMm {:.2} is outside the recommended {:.2}–{:.2} mm range.",
                    object.embroidery_object_id, density, RECOMMENDED_DENSITY_MIN_MM, RECOMMENDED_DENSITY_MAX_MM
                ),
                Some(object.embroidery_object_id.clone()),
                Some(object.design_object_id.clone()),
                Some(BTreeMap::from([
                    ("densityMm".to_string(), serde_json::Value::from(density)),
                    (
                        "recommendedMinMm".to_string(),
                        serde_json::Value::from(RECOMMENDED_DENSITY_MIN_MM),
                    ),
                    (
                        "recommendedMaxMm".to_string(),
                        serde_json::Value::from(RECOMMENDED_DENSITY_MAX_MM),
                    ),
                ])),
            ));
        }
    }

    // Stitch count checks.
    if statistics.normal == 0 {
        diagnostics.push(warning(
            "stitch-count-empty",
            "Plan contains no sewing stitches (normal count is 0).".to_string(),
            None,
            None,
            Some(BTreeMap::from([
                ("total".to_string(), serde_json::Value::from(statistics.total)),
                ("normal".to_string(), serde_json::Value::from(statistics.normal)),
            ])),
        ));
    }
    if statistics.total > STITCH_COUNT_SOFT_LIMIT {
        diagnostics.push(warning(
            "stitch-count-soft-limit",
            format!(
                "Stitch count {} exceeds the soft limit of {}; consider simplifying the design.",
                statistics.total, STITCH_COUNT_SOFT_LIMIT
            ),
            None,
            None,
            Some(BTreeMap::from([
                ("total".to_string(), serde_json::Value::from(statistics.total)),
                (
                    "softLimit".to_string(),
                    serde_json::Value::from(STITCH_COUNT_SOFT_LIMIT),
                ),
            ])),
        ));
    }

    // Stitch length checks.
    if long_stitches > 0 {
        diagnostics.push(warning(
            "stitch-length-exceeds-max",
            format!(
                "{} stitch(es) exceed the object's maxStitchLengthMm threshold.",
                long_stitches
            ),
            None,
            None,
            Some(BTreeMap::from([
                (
                    "longStitches".to_string(),
                    serde_json::Value::from(long_stitches),
                ),
                ("normal".to_string(), serde_json::Value::from(statistics.normal)),
            ])),
        ));
    }
    if tiny_stitches > 0 {
        let severity = if tiny_stitches * 20 > statistics.normal.max(1) {
            "warning"
        } else {
            "info"
        };
        diagnostics.push(EngineDiagnostic {
            code: "stitch-length-below-min".to_string(),
            severity: severity.to_string(),
            message: format!(
                "{} stitch(es) are shorter than the object's minStitchLengthMm threshold.",
                tiny_stitches
            ),
            embroidery_object_id: None,
            design_object_id: None,
            stitch_index: None,
            details: Some(BTreeMap::from([
                (
                    "tinyStitches".to_string(),
                    serde_json::Value::from(tiny_stitches),
                ),
                ("normal".to_string(), serde_json::Value::from(statistics.normal)),
            ])),
        });
    }

    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        CanvasSize, EngineRef, StitchInputObject, StitchInputSnapshot, StitchKind, StitchRole,
        ENGINE_VERSION,
    };
    use serde_json::json;

    fn params(density: f64) -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: density,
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

    fn input_with(density: f64) -> EngineGenerateInput {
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
                objects: vec![StitchInputObject {
                    embroidery_object_id: "emb_1".to_string(),
                    design_object_id: "obj_1".to_string(),
                    sequence: 0.0,
                    z_order: Some(0.0),
                    stitch_type: "fill".to_string(),
                    thread_color_id: "th_red".to_string(),
                    parameters: params(density),
                    rings: vec![vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]],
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

    fn normal(x: f64, y: f64) -> Stitch {
        Stitch {
            x,
            y,
            kind: StitchKind::Normal,
            source_object_id: Some("obj_1".to_string()),
            role: Some(StitchRole::Top),
        }
    }

    #[test]
    fn reports_density_outside_recommended_range() {
        let input = input_with(1.5);
        let stitches = vec![normal(0.0, 0.0), normal(3.0, 0.0)];
        let stats = crate::stitch::compute_statistics(&stitches, &[]);
        let mut diagnostics = Vec::new();
        let summary = check_plan_quality(&stitches, &stats, &input, &mut diagnostics);
        assert_eq!(summary.density_warnings, 1);
        assert!(diagnostics
            .iter()
            .any(|item| item.code == "density-out-of-recommended-range"));
    }

    #[test]
    fn reports_stitch_count_soft_limit_and_empty_plan() {
        let input = input_with(0.4);
        let mut stats = crate::stitch::compute_statistics(&[], &[]);
        stats.total = 300_000;
        stats.normal = 300_000;
        let mut diagnostics = Vec::new();
        let summary = check_plan_quality(&[], &stats, &input, &mut diagnostics);
        assert_eq!(summary.density_warnings, 0);
        assert!(diagnostics.iter().any(|item| item.code == "stitch-count-soft-limit"));

        let empty_stats = crate::stitch::compute_statistics(&[], &[]);
        let mut empty_diagnostics = Vec::new();
        check_plan_quality(&[], &empty_stats, &input, &mut empty_diagnostics);
        assert!(empty_diagnostics.iter().any(|item| item.code == "stitch-count-empty"));
    }

    #[test]
    fn reports_long_and_tiny_stitches() {
        let input = input_with(0.4);
        let stitches = vec![normal(0.0, 0.0), normal(0.1, 0.0), normal(8.0, 0.0)];
        let stats = crate::stitch::compute_statistics(&stitches, &[]);
        let mut diagnostics = Vec::new();
        let summary = check_plan_quality(&stitches, &stats, &input, &mut diagnostics);
        assert_eq!(summary.tiny_stitches, 1);
        assert_eq!(summary.long_stitches, 1);
        assert!(diagnostics.iter().any(|item| item.code == "stitch-length-below-min"));
        assert!(diagnostics.iter().any(|item| item.code == "stitch-length-exceeds-max"));
    }
}
