//! aemb-engine — single Rust digitizing engine core.
//!
//! P5.3 scope: canonical boundary types, NDJSON protocol v1 and an empty
//! engine skeleton. Geometry/stitch/algorithm modules arrive in P5.4+.

#[cfg(target_arch = "wasm32")]
mod wasm;
pub mod algorithms;
pub mod demo;
pub mod engine;
pub mod model;
pub mod pipeline;
pub mod planner;
pub mod protocol;
pub mod stitch;

pub use algorithms::{bean_pass, fill_rings, running_pass, satin_rings, with_underlay, BEAN_PASSES};
pub use demo::{generate_demo_plan, DEMO_ALGORITHM, DEMO_DIAGNOSTIC_CODE};
pub use engine::{describe, generate_empty_plan, validate_generate_input, ValidatedInputInfo};
pub use model::{
    descriptor, engine_ref, CanonicalStitchPlan, EngineDescriptor, EngineDiagnostic, EngineError,
    EngineGenerateInput, EngineRef, ENGINE_ID, ENGINE_VERSION, MAX_LINE_BYTES, PLAN_SCHEMA_VERSION,
    PROTOCOL_VERSION,
};
pub use pipeline::{generate_plan, generate_plan_with_mode, PipelineMode};
pub use planner::{order_objects, optimize_stitches, route_travel, PlannedObject};
pub use stitch::{compute_statistics, StitchBuilder};
