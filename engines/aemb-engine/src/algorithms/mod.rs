//! Object-level stitch generators and underlay.
//!
//! These modules only append stitches to the shared `StitchBuilder`; object
//! sequencing, color changes, trims/stops and plan assembly belong to the
//! pipeline/facade layer.

mod bands;
pub mod bean;
pub mod common;
pub mod fill;
pub mod outline;
pub mod running;
pub mod satin;
pub mod underlay;

pub use bean::{bean_pass, BEAN_PASSES};
pub use common::{
    compensation_rings, effective_max_stitch, effective_min_stitch, points_from_rings, stitch_limited,
};
pub use fill::fill_rings;
pub use running::running_pass;
pub use satin::satin_rings;
pub use underlay::{center_underlay, edge_underlay, with_underlay, zigzag_underlay};
