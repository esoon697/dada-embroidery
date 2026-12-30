//! Canonical engine data model (mirrors packages/core/src/engineContract.ts).
//!
//! P5.3 intentionally contains no stitch generation algorithms. The types are
//! the shared boundary future modules must produce/consume.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const STITCH_TYPES: &[&str] = &["running", "tatami", "fill", "satin", "bean", "doubleRun", "sculpture", "zigzag", "blanket", "stem"];
pub const ENGINE_ID: &str = "aemb-engine";
pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PLAN_SCHEMA_VERSION: u32 = 1;
pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_COORD_MM: f64 = 10_000.0;
pub const MAX_STITCHES: usize = 1_000_000;
pub const MAX_OBJECTS: usize = 100_000;
pub const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineRef {
    pub id: String,
    pub version: String,
}

pub fn engine_ref() -> EngineRef {
    EngineRef {
        id: ENGINE_ID.to_string(),
        version: ENGINE_VERSION.to_string(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineLimits {
    pub max_design_width_mm: f64,
    pub max_design_height_mm: f64,
    pub max_stitches: usize,
    pub max_objects: usize,
    pub max_line_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineDescriptor {
    pub engine: EngineRef,
    pub protocol_versions: Vec<u32>,
    /// "poc-empty" until real algorithms replace the stub.
    pub implementation: &'static str,
    pub stitch_types: Vec<&'static str>,
    pub events: Vec<&'static str>,
    pub parameters: Vec<serde_json::Value>,
    pub supports_underlay: bool,
    pub supports_pull_compensation: bool,
    pub supports_angle: bool,
    pub deterministic: bool,
    pub supports_partial: bool,
    pub supports_cancellation: bool,
    pub supports_progress: bool,
    pub export_formats: Vec<&'static str>,
    /// Explicit non-production demo capabilities (never part of `generate`).
    pub demo_algorithms: Vec<&'static str>,
    pub limits: EngineLimits,
}

pub fn descriptor() -> EngineDescriptor {
    use serde_json::json;
    EngineDescriptor {
        engine: engine_ref(),
        protocol_versions: vec![PROTOCOL_VERSION],
        implementation: "production",
        stitch_types: STITCH_TYPES.to_vec(),
        events: vec!["normal", "jump", "trim", "color-change", "stop", "end"],
        parameters: vec![
            json!({"key":"densityMm","stitchTypes":["fill","tatami"],"valueType":"number","unit":"mm","min":0.15,"max":2.0,"step":0.05,"support":"native"}),
            json!({"key":"angleDeg","stitchTypes":["fill","tatami","satin"],"valueType":"number","unit":"deg","min":0.0,"max":180.0,"step":5.0,"support":"native"}),
            json!({"key":"underlay","stitchTypes":["fill","tatami","satin"],"valueType":"enum","support":"native"}),
            json!({"key":"pullCompensationMm","stitchTypes":STITCH_TYPES,"valueType":"number","unit":"mm","min":0.0,"max":1.0,"step":0.05,"support":"native"}),
            json!({"key":"maxStitchLengthMm","stitchTypes":STITCH_TYPES,"valueType":"number","unit":"mm","min":0.5,"max":12.7,"step":0.1,"support":"native"}),
            json!({"key":"minStitchLengthMm","stitchTypes":["fill","tatami"],"valueType":"number","unit":"mm","min":0.0,"max":12.7,"step":0.1,"support":"native"}),
            json!({"key":"satinSpacingMm","stitchTypes":["satin"],"valueType":"number","unit":"mm","min":0.25,"max":1.2,"step":0.05,"support":"native"}),
            json!({"key":"satinLeanDeg","stitchTypes":["satin"],"valueType":"number","unit":"deg","min":-45.0,"max":45.0,"step":5.0,"support":"native"}),
            json!({"key":"outlineWidthMm","stitchTypes":["zigzag","blanket","stem"],"valueType":"number","unit":"mm","min":0.4,"max":8.0,"step":0.1,"support":"native"}),
            json!({"key":"runningStitchLengthMm","stitchTypes":["running","bean","doubleRun","sculpture","zigzag","blanket","stem"],"valueType":"number","unit":"mm","min":0.2,"max":7.0,"step":0.1,"support":"native"}),
            json!({"key":"flowBendDeg","stitchTypes":["fill","tatami"],"valueType":"number","unit":"deg","min":-35.0,"max":35.0,"step":5.0,"support":"native"}),
            json!({"key":"continuousFill","stitchTypes":["fill","tatami","running","bean","satin"],"valueType":"boolean","support":"native"}),
            json!({"key":"directionCenterMm","stitchTypes":["fill","tatami"],"valueType":"object","support":"native"}),
        ],
        supports_underlay: true,
        supports_pull_compensation: true,
        supports_angle: true,
        deterministic: true,
        supports_partial: false,
        supports_cancellation: true,
        supports_progress: true,
        export_formats: vec![],
        demo_algorithms: vec!["running-polyline"],
        limits: EngineLimits {
            max_design_width_mm: MAX_COORD_MM,
            max_design_height_mm: MAX_COORD_MM,
            max_stitches: MAX_STITCHES,
            max_objects: MAX_OBJECTS,
            max_line_bytes: MAX_LINE_BYTES,
        },
    }
}

// ---------------------------------------------------------------------------
// Input (host-normalized StitchInputSnapshot, hashVersion 2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineGenerateInput {
    pub input_digest: String,
    pub snapshot: StitchInputSnapshot,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchInputSnapshot {
    pub hash_version: u32,
    pub engine: EngineRef,
    pub canvas: CanvasSize,
    pub fabric: serde_json::Value,
    pub objects: Vec<StitchInputObject>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSize {
    pub width_mm: f64,
    pub height_mm: f64,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmbroideryParameters {
    pub density_mm: f64,
    pub angle_deg: f64,
    pub underlay: String,
    pub pull_compensation_mm: f64,
    pub max_stitch_length_mm: f64,
    pub min_stitch_length_mm: f64,
    pub satin_spacing_mm: f64,
    #[serde(default)]
    pub satin_lean_deg: Option<f64>,
    #[serde(default)]
    pub outline_width_mm: Option<f64>,
    pub running_stitch_length_mm: f64,
    #[serde(default)]
    pub direction_center_mm: Option<Point>,
    #[serde(default)]
    pub flow_bend_deg: f64,
    #[serde(default)]
    pub continuous_fill: bool,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StitchInputObject {
    pub embroidery_object_id: String,
    pub design_object_id: String,
    pub sequence: f64,
    #[serde(default)]
    pub z_order: Option<f64>,
    pub stitch_type: String,
    pub thread_color_id: String,
    pub parameters: EmbroideryParameters,
    pub rings: Vec<Vec<[f64; 2]>>,
    #[serde(default)]
    pub open_contours: Option<bool>,
    #[serde(default)]
    pub start_point: Option<Point>,
    #[serde(default)]
    pub end_point: Option<Point>,
    pub trim_before: bool,
    pub trim_after: bool,
    pub stop_after: bool,
}

// ---------------------------------------------------------------------------
// Output (deterministic canonical StitchPlan DTO)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormalLength {
    pub min: f64,
    pub max: f64,
    pub average: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StitchStatistics {
    pub total: usize,
    pub normal: usize,
    pub jump: usize,
    pub trim: usize,
    pub color_changes: usize,
    pub stops: usize,
    pub color_blocks: usize,
    pub normal_length: NormalLength,
    pub travel_mm: f64,
    pub bounds: Bounds,
}

impl StitchStatistics {
    pub fn empty() -> Self {
        Self {
            total: 0,
            normal: 0,
            jump: 0,
            trim: 0,
            color_changes: 0,
            stops: 0,
            color_blocks: 0,
            normal_length: NormalLength {
                min: 0.0,
                max: 0.0,
                average: 0.0,
            },
            travel_mm: 0.0,
            bounds: Bounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: 0.0,
                max_y: 0.0,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum StitchKind {
    Normal,
    Jump,
    Trim,
    ColorChange,
    Stop,
    End,
}

impl StitchKind {
    pub fn as_str(self) -> &'static str {
        match self {
            StitchKind::Normal => "normal",
            StitchKind::Jump => "jump",
            StitchKind::Trim => "trim",
            StitchKind::ColorChange => "color-change",
            StitchKind::Stop => "stop",
            StitchKind::End => "end",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StitchRole {
    Underlay,
    Top,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stitch {
    pub x: f64,
    pub y: f64,
    pub kind: StitchKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_object_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<StitchRole>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ColorBlock {
    pub index: usize,
    pub thread_color_id: String,
    pub start_stitch: usize,
    pub end_stitch: usize,
    pub stitch_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineDiagnostic {
    pub code: String,
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embroidery_object_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub design_object_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stitch_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<BTreeMap<String, serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalStitchPlan {
    pub schema_version: u32,
    pub engine: EngineRef,
    pub input_digest: String,
    pub units: String,
    pub origin: String,
    pub y_axis: String,
    pub stitches: Vec<Stitch>,
    pub color_blocks: Vec<ColorBlock>,
    pub statistics: StitchStatistics,
    pub diagnostics: Vec<EngineDiagnostic>,
    pub partial: bool,
}

impl CanonicalStitchPlan {
    pub fn empty(input_digest: &str, diagnostics: Vec<EngineDiagnostic>) -> Self {
        Self {
            schema_version: PLAN_SCHEMA_VERSION,
            engine: engine_ref(),
            input_digest: input_digest.to_string(),
            units: "mm".to_string(),
            origin: "top-left".to_string(),
            y_axis: "down".to_string(),
            stitches: Vec::new(),
            color_blocks: Vec::new(),
            statistics: StitchStatistics::empty(),
            diagnostics,
            partial: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct EngineError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
    pub details: Option<BTreeMap<String, serde_json::Value>>,
}

impl EngineError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: false,
            details: None,
        }
    }

    pub fn with_detail(mut self, key: &str, value: impl Into<serde_json::Value>) -> Self {
        self.details
            .get_or_insert_with(BTreeMap::new)
            .insert(key.to_string(), value.into());
        self
    }
}
