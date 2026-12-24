//! Object-level Bean Stitch generator.
//!
//! Bean stitch (triple stitch) builds a raised cord along a path: each
//! resampled segment is traversed forward, back to its start, and forward
//! again (three normal stitches per segment). This is an original design for
//! the unified Rust engine; Builtin has no bean stitch reference.

use crate::algorithms::common::{check_cancel, resampled_ring, stitch_limited};
use crate::model::EngineError;
use crate::stitch::StitchBuilder;
use aemb_geometry::Point;
use std::sync::atomic::AtomicBool;

pub const BEAN_PASSES: usize = 3;

pub fn bean_pass(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    stitch_length_mm: f64,
    close: bool,
    max_stitch_length_mm: f64,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let step = 0.2_f64.max(stitch_length_mm.min(max_stitch_length_mm));
    for ring in rings {
        check_cancel(cancel)?;
        if ring.len() < 2 {
            continue;
        }
        let resampled = resampled_ring(ring, close, step);
        if resampled.len() < 2 {
            continue;
        }
        let first = resampled[0];
        builder.jump_to(first.x, first.y);
        for pair in resampled.windows(2) {
            check_cancel(cancel)?;
            let a = pair[0];
            let b = pair[1];
            // forward, back, forward: 3 passes over the same segment.
            stitch_limited(builder, b, max_stitch_length_mm);
            stitch_limited(builder, a, max_stitch_length_mm);
            stitch_limited(builder, b, max_stitch_length_mm);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{StitchKind, StitchRole};

    fn straight_line() -> Vec<Vec<Point>> {
        vec![vec![Point::new(10.0, 0.0), Point::new(20.0, 0.0)]]
    }

    #[test]
    fn bean_emits_three_passes_per_segment() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_bean"));
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        // 10 mm segment with 2.5 mm stitch length -> resampled into 4 segments.
        bean_pass(&mut builder, &straight_line(), 2.5, false, 7.0, &cancel).unwrap();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert_eq!(stitches[0].kind, StitchKind::Jump);
        assert_eq!(stats.normal, 4 * BEAN_PASSES);
        assert_eq!(blocks.len(), 1);
        let normal_positions: Vec<(f64, f64)> = stitches
            .iter()
            .filter(|stitch| stitch.kind == StitchKind::Normal)
            .map(|stitch| (stitch.x, stitch.y))
            .collect();
        assert_eq!(
            &normal_positions[..6],
            &[
                (12.5, 0.0),
                (10.0, 0.0),
                (12.5, 0.0),
                (15.0, 0.0),
                (12.5, 0.0),
                (15.0, 0.0)
            ]
        );
        assert_eq!(normal_positions.last().copied(), Some((20.0, 0.0)));
    }

    #[test]
    fn bean_closed_ring_returns_to_start_and_cancel_works() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_blue");
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let ring = vec![vec![
            Point::new(0.0, 0.0),
            Point::new(5.0, 0.0),
            Point::new(5.0, 5.0),
            Point::new(0.0, 5.0),
        ]];
        bean_pass(&mut builder, &ring, 2.5, true, 7.0, &cancel).unwrap();
        builder.end();
        let (stitches, _, stats) = builder.finish();
        let last_normal = stitches
            .iter()
            .rev()
            .find(|stitch| stitch.kind == StitchKind::Normal)
            .unwrap();
        assert_eq!((last_normal.x, last_normal.y), (0.0, 0.0));
        assert!(stats.normal > 0);

        let mut builder = StitchBuilder::new();
        let cancelled = AtomicBool::new(true);
        let error = bean_pass(&mut builder, &straight_line(), 2.5, false, 7.0, &cancelled).unwrap_err();
        assert_eq!(error.code, "cancelled");
    }

    #[test]
    fn bean_respects_max_stitch_length() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let ring = vec![vec![Point::new(10.0, 0.0), Point::new(30.0, 0.0)]];
        bean_pass(&mut builder, &ring, 20.0, false, 5.0, &cancel).unwrap();
        builder.end();
        let (stitches, _, _) = builder.finish();
        for pair in stitches.windows(2) {
            if pair[0].kind == StitchKind::Normal && pair[1].kind == StitchKind::Normal {
                let length = (pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y);
                assert!(length <= 5.0 + 1e-6);
            }
        }
    }
}
