//! Shared millimetre geometry core for the single Rust embroidery engine.
//!
//! Conventions (see docs/P5.4/03-COORDINATES-PRECISION.md):
//! - coordinates are millimetres, origin at top-left, +X right, +Y down;
//! - positive rotation degrees turn clockwise on screen (the standard
//!   rotation matrix applied in a Y-down frame);
//! - internal predicates use `COORD_EPSILON`; persisted stitch coordinates
//!   are rounded with JS `Math.round` semantics (half toward +infinity) to
//!   0.01 mm and statistics to 0.001 mm.
//!
//! This crate deliberately has no dependencies and knows nothing about
//! protocols, projects, threads, Electron or stitch algorithms.

pub mod coordinate;
pub mod offset;
pub mod point;
pub mod rect;
pub mod resample;
pub mod ring;
pub mod scanline;
pub mod shape;

pub use coordinate::{
    approx_equal, clamp, normalize_zero, round_mm, round_stat, round_stitch_coord, valid_coordinate,
    CANONICAL_ORIGIN, CANONICAL_UNITS, CANONICAL_Y_AXIS, COORD_EPSILON, DEDUPE_TOLERANCE_MM,
    DST_UNITS_PER_MM, MAX_COORD_MM, MM_PER_INCH, RESAMPLE_MIN_STEP_MM, STATISTICS_DECIMALS,
    STITCH_COORD_DECIMALS, STITCH_MIN_DISTANCE_MM,
};
pub use coordinate::js_math;
pub use offset::inset_ring;
pub use point::Point;
pub use rect::Rect;
pub use resample::{resample_closed_ring, resample_polyline};
pub use ring::Ring;
pub use scanline::{
    principal_axis, scanline_intersections, spans_at, vertical_intersections, vertical_spans,
    PrincipalAxis,
};
pub use shape::Shape;
