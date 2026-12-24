//! Object-level Running Stitch generator (matches Builtin `runningPass`).

use crate::algorithms::common::{check_cancel, resampled_ring, stitch_limited};
use crate::model::EngineError;
use crate::stitch::StitchBuilder;
use aemb_geometry::Point;
use std::sync::atomic::AtomicBool;

pub fn running_pass(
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
        let Some(first) = resampled.first().copied() else {
            continue;
        };
        builder.jump_to(first.x, first.y);
        for target in resampled.iter().skip(1) {
            check_cancel(cancel)?;
            stitch_limited(builder, *target, max_stitch_length_mm);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{StitchKind, StitchRole};
    use std::sync::atomic::Ordering;

    fn line() -> Vec<Vec<Point>> {
        vec![vec![
            Point::new(20.0, 20.0),
            Point::new(50.0, 30.0),
            Point::new(80.0, 25.0),
            Point::new(100.0, 50.0),
        ]]
    }

    #[test]
    fn open_running_does_not_close_and_respects_max_stitch() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_1"));
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        running_pass(&mut builder, &line(), 2.5, false, 7.0, &cancel).unwrap();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert_eq!(stitches[0].kind, StitchKind::Jump);
        assert_eq!(stitches.last().unwrap().kind, StitchKind::End);
        assert!(stats.normal > 20);
        assert_eq!(blocks.len(), 1);
        // Open path ends at the last input point, not back at the start.
        let last_normal = stitches
            .iter()
            .rev()
            .find(|stitch| stitch.kind == StitchKind::Normal)
            .unwrap();
        assert_eq!((last_normal.x, last_normal.y), (100.0, 50.0));
        for pair in stitches.windows(2) {
            if pair[0].kind == StitchKind::Normal && pair[1].kind == StitchKind::Normal {
                let length = (pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y);
                assert!(length <= 7.0 + 1e-6);
            }
        }
    }

    #[test]
    fn closed_running_returns_to_start() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_blue");
        builder.set_source_object(Some("obj_box"));
        builder.set_role(Some(StitchRole::Top));
        let cancel = AtomicBool::new(false);
        let ring = vec![vec![
            Point::new(10.0, 10.0),
            Point::new(20.0, 10.0),
            Point::new(20.0, 20.0),
            Point::new(10.0, 20.0),
        ]];
        running_pass(&mut builder, &ring, 2.5, true, 7.0, &cancel).unwrap();
        builder.end();
        let (stitches, _, _) = builder.finish();
        let last_normal = stitches
            .iter()
            .rev()
            .find(|stitch| stitch.kind == StitchKind::Normal)
            .unwrap();
        assert_eq!((last_normal.x, last_normal.y), (10.0, 10.0));
    }

    #[test]
    fn running_stops_when_cancelled() {
        let mut builder = StitchBuilder::new();
        let cancel = AtomicBool::new(true);
        let error = running_pass(&mut builder, &line(), 2.5, false, 7.0, &cancel).unwrap_err();
        assert_eq!(error.code, "cancelled");
        assert!(cancel.load(Ordering::SeqCst));
    }
}
