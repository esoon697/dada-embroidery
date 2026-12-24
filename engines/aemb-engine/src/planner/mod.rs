//! Global planning layer for P5.7: object/color ordering, travel routing,
//! underpath, trim/jump optimization and post-stitch quality checks.

pub mod optimize;
pub mod order;
pub mod quality;
pub mod travel;

use crate::model::{EmbroideryParameters, Stitch, StitchRole};
use aemb_geometry::{Point, Rect, Shape};

pub use optimize::{optimize_stitches, OptimizeResult, OptimizeStats};
pub use order::{order_objects, OrderResult};
pub use quality::{check_plan_quality, QualitySummary};
pub use travel::{
    route_travel, segment_hidden, TravelStats, MAX_UNTRIMMED_JUMP_MM, UNDERPATH_MAX_DISTANCE_MM,
};

/// One object's locally generated stitch sequence plus planner metadata.
#[derive(Debug, Clone)]
pub struct PlannedObject {
    pub input_index: usize,
    pub embroidery_object_id: String,
    pub design_object_id: String,
    pub thread_color_id: String,
    pub stitch_type: String,
    pub z_order: f64,
    pub sequence: f64,
    pub bounds: Rect,
    /// Compensated shape used for overlap precedence and hidden underpath tests.
    pub shape: Shape,
    /// Object-local sewing stitches without the leading travel jump and
    /// without a final `end` command.
    pub stitches: Vec<Stitch>,
    /// First global travel target (startPoint or the stripped leading jump).
    pub target: Point,
    /// Role for the travel jump entering this object (underlay if the object's
    /// first local stitch is underlay, otherwise top).
    pub entry_role: Option<StitchRole>,
    pub trim_before: bool,
    pub trim_after: bool,
    pub stop_after: bool,
    pub parameters: EmbroideryParameters,
}
