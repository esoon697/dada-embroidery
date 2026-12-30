//! P5.4 minimal running demo request handler.
//!
//! The demo is an explicit non-production mode of the same pipeline: it
//! restricts inputs to `stitchType = "running"` with zero pull compensation
//! and adds a `demo-only-running-polyline` warning diagnostic.

pub use crate::pipeline::{DEMO_ALGORITHM, DEMO_DIAGNOSTIC_CODE};
use crate::pipeline::{generate_plan_with_mode, PipelineMode};
use crate::model::{CanonicalStitchPlan, EngineError, EngineGenerateInput};
use std::sync::atomic::AtomicBool;

pub fn generate_demo_plan(
    input: &EngineGenerateInput,
    cancel: &AtomicBool,
    progress: impl Fn(f64, &str),
) -> Result<CanonicalStitchPlan, EngineError> {
    generate_plan_with_mode(input, cancel, progress, PipelineMode::Demo)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        CanvasSize, EmbroideryParameters, EngineRef, StitchInputObject, StitchInputSnapshot,
        ENGINE_VERSION,
    };
    use serde_json::json;
    use std::sync::atomic::Ordering;

    fn params(pull_compensation_mm: f64) -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 45.0,
            underlay: "none".to_string(),
            pull_compensation_mm,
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

    fn running_object(
        id: &str,
        sequence: f64,
        stitch_type: &str,
        thread: &str,
        open: bool,
        rings: Vec<Vec<[f64; 2]>>,
    ) -> StitchInputObject {
        StitchInputObject {
            embroidery_object_id: format!("emb_{id}"),
            design_object_id: format!("obj_{id}"),
            sequence,
            z_order: Some(sequence),
            stitch_type: stitch_type.to_string(),
            thread_color_id: thread.to_string(),
            parameters: params(0.0),
            rings,
            open_contours: Some(open),
            start_point: None,
            end_point: None,
            trim_before: true,
            trim_after: false,
            stop_after: false,
        }
    }

    fn demo_input(objects: Vec<StitchInputObject>) -> EngineGenerateInput {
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

    fn open_line() -> StitchInputObject {
        running_object(
            "line",
            0.0,
            "running",
            "th_red",
            true,
            vec![vec![[20.0, 20.0], [50.0, 30.0], [80.0, 25.0], [100.0, 50.0]]],
        )
    }

    #[test]
    fn demo_generates_deterministic_running_plan() {
        let input = demo_input(vec![open_line()]);
        let cancel = AtomicBool::new(false);
        let first = generate_demo_plan(&input, &cancel, |_, _| {}).expect("demo plan");
        let second = generate_demo_plan(&input, &cancel, |_, _| {}).expect("demo plan");
        assert_eq!(first, second);
        assert!(first.statistics.normal > 10);
        assert_eq!(first.statistics.color_blocks, 1);
        assert_eq!(first.color_blocks.len(), 1);
        assert_eq!(first.color_blocks[0].thread_color_id, "th_red");
        assert_eq!(first.stitches[0].kind, crate::model::StitchKind::Jump);
        assert_eq!(first.stitches.last().unwrap().kind, crate::model::StitchKind::End);
        assert!(first
            .stitches
            .iter()
            .filter(|s| s.kind == crate::model::StitchKind::Normal)
            .all(|s| {
                s.source_object_id.as_deref() == Some("obj_line")
                    && s.role == Some(crate::model::StitchRole::Top)
            }));
        assert_eq!(first.diagnostics[0].code, DEMO_DIAGNOSTIC_CODE);
        assert_eq!(first.partial, false);
        assert_eq!(first.engine, crate::model::engine_ref());
    }

    #[test]
    fn demo_rejects_non_running_objects_and_pull_compensation() {
        let mut fill = open_line();
        fill.stitch_type = "fill".to_string();
        let cancel = AtomicBool::new(false);
        let error = generate_demo_plan(&demo_input(vec![fill]), &cancel, |_, _| {}).unwrap_err();
        assert_eq!(error.code, "unsupported-feature");
        assert_eq!(
            error.details.as_ref().and_then(|d| d.get("stitchType")).and_then(|v| v.as_str()),
            Some("fill")
        );

        let mut compensated = open_line();
        compensated.parameters.pull_compensation_mm = 0.2;
        let error = generate_demo_plan(&demo_input(vec![compensated]), &cancel, |_, _| {}).unwrap_err();
        assert_eq!(error.code, "unsupported-feature");
        assert!(error.message.contains("pullCompensationMm=0"));
    }

    #[test]
    fn demo_checks_cooperative_cancellation_between_objects() {
        let objects = vec![
            running_object("a", 0.0, "running", "th_red", true, vec![vec![[0.0, 0.0], [20.0, 0.0]]]),
            running_object("b", 1.0, "running", "th_red", true, vec![vec![[0.0, 10.0], [20.0, 10.0]]]),
            running_object("c", 2.0, "running", "th_red", true, vec![vec![[0.0, 20.0], [20.0, 20.0]]]),
        ];
        let cancel = AtomicBool::new(false);
        let error = generate_demo_plan(&demo_input(objects), &cancel, |value, stage| {
            if stage == "stitching" && value >= 0.3 {
                cancel.store(true, Ordering::SeqCst);
            }
        })
        .unwrap_err();
        assert_eq!(error.code, "cancelled");
    }

    #[test]
    fn closed_ring_returns_to_start() {
        let ring = running_object(
            "box",
            0.0,
            "running",
            "th_blue",
            false,
            vec![vec![[10.0, 10.0], [20.0, 10.0], [20.0, 20.0], [10.0, 20.0]]],
        );
        let cancel = AtomicBool::new(false);
        let plan = generate_demo_plan(&demo_input(vec![ring]), &cancel, |_, _| {}).unwrap();
        let normals: Vec<_> = plan
            .stitches
            .iter()
            .filter(|s| s.kind == crate::model::StitchKind::Normal)
            .collect();
        let last = normals.last().unwrap();
        assert_eq!((last.x, last.y), (10.0, 10.0));
    }
}
