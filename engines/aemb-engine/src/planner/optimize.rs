//! Post-assembly trim/jump optimization and min/max stitch length enforcement.

use crate::algorithms::common::{check_cancel, effective_max_stitch};
use crate::model::{
    ColorBlock, EmbroideryParameters, EngineError, Stitch, StitchKind, StitchStatistics,
};
use crate::planner::travel::MAX_UNTRIMMED_JUMP_MM;
use crate::stitch::compute_statistics;
use aemb_geometry::{round_stitch_coord, Point};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OptimizeStats {
    pub jumps_collapsed: usize,
    pub trims_removed: usize,
    pub trims_inserted: usize,
    pub normal_points_removed: usize,
    pub max_splits_added: usize,
    pub tiny_before: usize,
    pub tiny_after: usize,
    pub long_before: usize,
    pub long_after: usize,
}

#[derive(Debug, Clone)]
pub struct OptimizeResult {
    pub stitches: Vec<Stitch>,
    pub color_blocks: Vec<ColorBlock>,
    pub statistics: StitchStatistics,
    pub stats: OptimizeStats,
}

#[derive(Debug, Clone)]
struct TStitch {
    stitch: Stitch,
    thread: Option<String>,
    anchor: bool,
}

fn expand_threads(stitches: &[Stitch], blocks: &[ColorBlock]) -> Vec<Option<String>> {
    let mut threads = vec![None; stitches.len()];
    for block in blocks {
        let end = block.end_stitch.min(stitches.len().saturating_sub(1));
        if block.start_stitch >= stitches.len() {
            continue;
        }
        for slot in threads.iter_mut().take(end + 1).skip(block.start_stitch) {
            *slot = Some(block.thread_color_id.clone());
        }
    }
    threads
}

fn previous_sewing(stitches: &[Stitch], index: usize) -> Option<usize> {
    if index == 0 {
        return None;
    }
    for i in (0..index).rev() {
        match stitches[i].kind {
            StitchKind::Normal => return Some(i),
            StitchKind::Jump | StitchKind::Trim | StitchKind::ColorChange => return None,
            StitchKind::Stop | StitchKind::End => continue,
        }
    }
    None
}

pub(crate) fn length_issues(
    stitches: &[Stitch],
    params_by_design: &BTreeMap<String, EmbroideryParameters>,
) -> (usize, usize) {
    let mut tiny = 0usize;
    let mut long = 0usize;
    for index in 0..stitches.len() {
        if stitches[index].kind != StitchKind::Normal {
            continue;
        }
        let Some(prev_index) = previous_sewing(stitches, index) else {
            continue;
        };
        let length = (stitches[index].x - stitches[prev_index].x)
            .hypot(stitches[index].y - stitches[prev_index].y);
        let params = stitches[index]
            .source_object_id
            .as_ref()
            .and_then(|id| params_by_design.get(id));
        let max_threshold = params.map(|p| p.max_stitch_length_mm).unwrap_or(7.0);
        let min_threshold = params.map(|p| p.min_stitch_length_mm).unwrap_or(0.4);
        if length > max_threshold + 0.05 {
            long += 1;
        }
        if length < min_threshold - 1e-6 {
            tiny += 1;
        }
    }
    (tiny, long)
}

fn point_of(stitch: &Stitch) -> Point {
    Point::new(stitch.x, stitch.y)
}

fn same_run_meta(a: &TStitch, b: &TStitch) -> bool {
    a.thread == b.thread
        && a.stitch.source_object_id == b.stitch.source_object_id
        && a.stitch.role == b.stitch.role
}

fn optimize_min_run(
    run: &[TStitch],
    min_len: f64,
    max_len: f64,
    removed: &mut usize,
) -> Vec<TStitch> {
    if run.len() < 2 || min_len <= 0.0 {
        return run.to_vec();
    }
    let mut kept: Vec<TStitch> = vec![run[0].clone()];
    for idx in 1..run.len() {
        let current = &run[idx];
        let previous = kept.last().expect("kept starts with first point");
        let distance = point_of(&previous.stitch).distance(point_of(&current.stitch));
        if distance >= min_len - 1e-9 {
            kept.push(current.clone());
            continue;
        }
        if idx == run.len() - 1 {
            // Last stitch of the run is too short: try merging it with the
            // previous kept point instead of moving the endpoint inward.
            if kept.len() > 1 {
                let before = &kept[kept.len() - 2];
                let merged = point_of(&before.stitch).distance(point_of(&current.stitch));
                if merged >= min_len - 1e-9 && merged <= max_len + 1e-9 {
                    kept.pop();
                    kept.push(current.clone());
                    *removed += 1;
                    continue;
                }
            }
            kept.push(current.clone());
        } else {
            // Internal short segment: skip this point when the merged segment
            // to the next point stays within max stitch length.
            let next = &run[idx + 1];
            let from = point_of(&previous.stitch);
            let to = point_of(&next.stitch);
            let merged = from.distance(to);
            // Preserve a deliberate out-and-back (e.g. a narrow blanket
            // tooth) and the turn onto the next edge. Report these as short
            // at quality time instead of removing the motif.
            let returns_to_start = merged < 1e-9 || (kept.len() >= 2 &&
                point_of(&kept[kept.len() - 2].stitch).distance(point_of(&current.stitch)) < 1e-9);
            if !returns_to_start && merged <= max_len + 1e-9 {
                *removed += 1;
            } else {
                kept.push(current.clone());
            }
        }
    }
    kept
}

/// Rebuild canonical color blocks from per-stitch thread labels.
/// Blocks end after a trim or at a thread change; only segments with normal
/// stitches become blocks.
pub fn rebuild_color_blocks(stitches: &[Stitch], threads: &[Option<String>]) -> Vec<ColorBlock> {
    let mut blocks = Vec::new();
    let mut index = 0usize;
    while index < stitches.len() {
        let Some(thread) = threads.get(index).and_then(|value| value.clone()) else {
            index += 1;
            continue;
        };
        let start = index;
        let mut end = index;
        let mut normals = 0usize;
        while index < stitches.len()
            && threads.get(index).and_then(|value| value.as_deref()) == Some(thread.as_str())
        {
            if stitches[index].kind == StitchKind::Normal {
                normals += 1;
            }
            end = index;
            let was_trim = stitches[index].kind == StitchKind::Trim;
            index += 1;
            if was_trim {
                break;
            }
        }
        if normals > 0 {
            blocks.push(ColorBlock {
                index: blocks.len(),
                thread_color_id: thread,
                start_stitch: start,
                end_stitch: end,
                stitch_count: normals,
            });
        }
    }
    blocks
}

pub fn optimize_stitches(
    stitches: Vec<Stitch>,
    color_blocks: &[ColorBlock],
    params_by_design: &BTreeMap<String, EmbroideryParameters>,
    cancel: &AtomicBool,
) -> Result<OptimizeResult, EngineError> {
    optimize_with_anchors(stitches, color_blocks, params_by_design, &[], cancel)
}

/// Anchor indices refer to the assembled stream in ascending order. They are
/// local to this run and never become part of a stitch or the wire format.
pub(crate) fn optimize_with_anchors(
    stitches: Vec<Stitch>,
    color_blocks: &[ColorBlock],
    params_by_design: &BTreeMap<String, EmbroideryParameters>,
    anchors: &[usize],
    cancel: &AtomicBool,
) -> Result<OptimizeResult, EngineError> {
    let mut stats = OptimizeStats::default();
    let (tiny_before, long_before) = length_issues(&stitches, params_by_design);
    stats.tiny_before = tiny_before;
    stats.long_before = long_before;

    let threads = expand_threads(&stitches, color_blocks);
    let mut collapsed: Vec<TStitch> = Vec::with_capacity(stitches.len());
    let mut threaded = stitches
        .into_iter()
        .zip(threads)
        .enumerate()
        .map(|(index, (stitch, thread))| {
            let anchor = stitch.kind == StitchKind::Jump && anchors.binary_search(&index).is_ok();
            TStitch { stitch, thread, anchor }
        })
        .peekable();

    // 1) Only automatic jumps may be elided. Stop at each requested waypoint.
    check_cancel(cancel)?;
    while let Some(mut item) = threaded.next() {
        if item.stitch.kind == StitchKind::Jump {
            let first_thread = item.thread.take();
            while !item.anchor && threaded.peek().is_some_and(|next| next.stitch.kind == StitchKind::Jump) {
                item = threaded.next().expect("peeked jump");
                stats.jumps_collapsed += 1;
            }
            item.thread = item.thread.or(first_thread);
        }
        collapsed.push(item);
    }

    // 2) Remove redundant trims (more than one trim without a normal stitch).
    let mut deduped: Vec<TStitch> = Vec::with_capacity(collapsed.len());
    let mut normal_since_trim = true;
    for item in collapsed {
        if item.stitch.kind == StitchKind::Trim {
            if !normal_since_trim {
                stats.trims_removed += 1;
                continue;
            }
            normal_since_trim = false;
        } else if item.stitch.kind == StitchKind::Normal {
            normal_since_trim = true;
        }
        deduped.push(item);
    }

    // 3) Insert trims before long visible inter-object jumps.
    let mut trimmed: Vec<TStitch> = Vec::with_capacity(deduped.len());
    let mut seen_normal = false;
    // Mirrors the quality rule: a trim is redundant if no normal stitch has
    // occurred since the previous trim (jumps/color-changes do not reset it).
    let mut cut_since_normal = false;
    for index in 0..deduped.len() {
        let item = &deduped[index];
        match item.stitch.kind {
            StitchKind::Normal => {
                seen_normal = true;
                cut_since_normal = false;
                trimmed.push(item.clone());
            }
            StitchKind::Trim => {
                cut_since_normal = true;
                trimmed.push(item.clone());
            }
            StitchKind::Jump => {
                let previous = trimmed.last().cloned();
                let from = previous
                    .as_ref()
                    .map(|p| point_of(&p.stitch))
                    .unwrap_or(Point::ZERO);
                let to = point_of(&item.stitch);
                let length = from.distance(to);
                let previous_kind = previous.as_ref().map(|p| p.stitch.kind);
                let previous_source = previous
                    .as_ref()
                    .and_then(|p| p.stitch.source_object_id.as_deref());
                let next_kind = deduped.get(index + 1).map(|next| next.stitch.kind);
                let next_source = deduped
                    .get(index + 1)
                    .and_then(|next| next.stitch.source_object_id.as_deref());
                let trim_adjacent = previous_kind == Some(StitchKind::Trim)
                    || next_kind == Some(StitchKind::Trim)
                    || next_kind == Some(StitchKind::ColorChange);
                let internal_same = previous_source.is_some() && previous_source == next_source;
                // Entry travel has already applied the routing trim policy.
                // An exit anchor must precede any trim of its object.
                if !item.anchor
                    && seen_normal
                    && length > MAX_UNTRIMMED_JUMP_MM
                    && !trim_adjacent
                    && !internal_same
                    && !cut_since_normal
                {
                    if let Some(previous) = &previous {
                        let mut trim_stitch = previous.stitch.clone();
                        trim_stitch.kind = StitchKind::Trim;
                        trimmed.push(TStitch {
                            stitch: trim_stitch,
                            thread: previous.thread.clone().or_else(|| item.thread.clone()),
                            anchor: false,
                        });
                        stats.trims_inserted += 1;
                        cut_since_normal = true;
                    }
                }
                trimmed.push(item.clone());
            }
            _ => trimmed.push(item.clone()),
        }
    }

    // 4) Split any normal stitch longer than the destination object's max.
    check_cancel(cancel)?;
    let mut split: Vec<TStitch> = Vec::with_capacity(trimmed.len());
    for item in trimmed {
        if item.stitch.kind == StitchKind::Normal {
            if let Some(previous) = split.last() {
                if previous.stitch.kind == StitchKind::Normal {
                    let max_len = item
                        .stitch
                        .source_object_id
                        .as_ref()
                        .and_then(|id| params_by_design.get(id))
                        .map(effective_max_stitch)
                        .unwrap_or(7.0);
                    let from = point_of(&previous.stitch);
                    let to = point_of(&item.stitch);
                    let distance = from.distance(to);
                    if distance > max_len + 1e-9 {
                        let safe = (max_len - 0.011).max(0.2);
                        let steps = ((distance / safe).ceil() as u64).max(2);
                        let previous_thread = previous.thread.clone();
                        for k in 1..steps {
                            let t = k as f64 / steps as f64;
                            let mut intermediate = item.stitch.clone();
                            intermediate.kind = StitchKind::Normal;
                            intermediate.x = round_stitch_coord(from.x + (to.x - from.x) * t);
                            intermediate.y = round_stitch_coord(from.y + (to.y - from.y) * t);
                            split.push(TStitch {
                                stitch: intermediate,
                                thread: item.thread.clone().or_else(|| previous_thread.clone()),
                                anchor: false,
                            });
                            stats.max_splits_added += 1;
                        }
                    }
                }
            }
        }
        split.push(item);
    }

    // 5) Remove too-short internal normal stitches when merging stays <= max.
    check_cancel(cancel)?;
    let mut optimized: Vec<TStitch> = Vec::with_capacity(split.len());
    let mut index = 0usize;
    while index < split.len() {
        if split[index].stitch.kind != StitchKind::Normal {
            optimized.push(split[index].clone());
            index += 1;
            continue;
        }
        let mut end = index + 1;
        while end < split.len()
            && split[end].stitch.kind == StitchKind::Normal
            && same_run_meta(&split[index], &split[end])
        {
            end += 1;
        }
        let run = &split[index..end];
        if run.len() >= 2 {
            let params = run[0]
                .stitch
                .source_object_id
                .as_ref()
                .and_then(|id| params_by_design.get(id));
            let min_len = params.map(|p| p.min_stitch_length_mm).unwrap_or(0.4);
            let max_len = params.map(effective_max_stitch).unwrap_or(7.0);
            // Removing a corner of a checked turn can sew straight through a hole.
            if min_len > 0.0 && !params.is_some_and(|p| p.continuous_fill || p.flow_bend_deg != 0.0) {
                let kept = optimize_min_run(run, min_len, max_len, &mut stats.normal_points_removed);
                optimized.extend(kept);
            } else {
                optimized.extend(run.iter().cloned());
            }
        } else {
            optimized.extend(run.iter().cloned());
        }
        index = end;
    }

    let (final_stitches, final_threads): (Vec<Stitch>, Vec<Option<String>>) = optimized
        .into_iter()
        .map(|item| (item.stitch, item.thread))
        .unzip();
    let final_blocks = rebuild_color_blocks(&final_stitches, &final_threads);
    let statistics = compute_statistics(&final_stitches, &final_blocks);
    let (tiny_after, long_after) = length_issues(&final_stitches, params_by_design);
    stats.tiny_after = tiny_after;
    stats.long_after = long_after;

    Ok(OptimizeResult {
        stitches: final_stitches,
        color_blocks: final_blocks,
        statistics,
        stats,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::StitchRole;

    fn params(min: f64, max: f64) -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 45.0,
            underlay: "none".to_string(),
            pull_compensation_mm: 0.0,
            max_stitch_length_mm: max,
            min_stitch_length_mm: min,
            satin_spacing_mm: 0.45,
            outline_width_mm: None,
            satin_lean_deg: Some(0.0),
            running_stitch_length_mm: 2.5,
            direction_center_mm: None,
            flow_bend_deg: 0.0,
            continuous_fill: false,
        }
    }

    fn params_map(min: f64, max: f64) -> BTreeMap<String, EmbroideryParameters> {
        BTreeMap::from([("obj".to_string(), params(min, max))])
    }

    fn normal(x: f64, y: f64) -> Stitch {
        Stitch {
            x,
            y,
            kind: StitchKind::Normal,
            source_object_id: Some("obj".to_string()),
            role: Some(StitchRole::Top),
        }
    }

    fn event(x: f64, y: f64, kind: StitchKind) -> Stitch {
        Stitch {
            x,
            y,
            kind,
            source_object_id: Some("obj".to_string()),
            role: Some(StitchRole::Top),
        }
    }

    fn single_block(stitches: &[Stitch], thread: &str) -> Vec<ColorBlock> {
        let normal_count = stitches
            .iter()
            .filter(|stitch| stitch.kind == StitchKind::Normal)
            .count();
        if normal_count == 0 {
            return Vec::new();
        }
        vec![ColorBlock {
            index: 0,
            thread_color_id: thread.to_string(),
            start_stitch: 0,
            end_stitch: stitches.len() - 1,
            stitch_count: normal_count,
        }]
    }

    fn assert_blocks_valid(stitches: &[Stitch], blocks: &[ColorBlock]) {
        let mut covered = vec![false; stitches.len()];
        let mut previous_end = None;
        for (index, block) in blocks.iter().enumerate() {
            assert_eq!(block.index, index);
            assert!(block.start_stitch <= block.end_stitch);
            assert!(block.end_stitch < stitches.len());
            if let Some(prev) = previous_end {
                assert!(block.start_stitch > prev);
            }
            previous_end = Some(block.end_stitch);
            let mut count = 0;
            for i in block.start_stitch..=block.end_stitch {
                assert!(!covered[i], "overlapping blocks at {i}");
                covered[i] = true;
                if stitches[i].kind == StitchKind::Normal {
                    count += 1;
                }
            }
            assert_eq!(count, block.stitch_count);
        }
        for (index, stitch) in stitches.iter().enumerate() {
            if stitch.kind == StitchKind::Normal {
                assert!(covered[index], "normal stitch {index} uncovered");
            }
        }
    }

    #[test]
    fn collapses_consecutive_jumps_and_removes_duplicate_trims() {
        let stitches = vec![
            event(1.0, 1.0, StitchKind::Jump),
            normal(2.0, 1.0),
            event(10.0, 1.0, StitchKind::Jump),
            event(20.0, 1.0, StitchKind::Jump),
            event(20.0, 1.0, StitchKind::Trim),
            event(20.0, 1.0, StitchKind::Trim),
            normal(21.0, 1.0),
            event(21.0, 1.0, StitchKind::End),
        ];
        let blocks = single_block(&stitches, "th_red");
        let cancel = AtomicBool::new(false);
        let result = optimize_stitches(stitches, &blocks, &params_map(0.6, 7.0), &cancel).unwrap();
        assert_eq!(result.stats.jumps_collapsed, 1);
        assert_eq!(result.stats.trims_removed, 1);
        assert_eq!(
            result
                .stitches
                .iter()
                .filter(|stitch| stitch.kind == StitchKind::Jump)
                .count(),
            2
        );
        assert_eq!(
            result
                .stitches
                .iter()
                .filter(|stitch| stitch.kind == StitchKind::Trim)
                .count(),
            1
        );
        assert_blocks_valid(&result.stitches, &result.color_blocks);
    }

    #[test]
    fn inserts_trim_before_long_inter_object_jump() {
        // Use two objects to force a visible inter-object connector.
        let mut first = normal(1.0, 1.0);
        first.source_object_id = Some("obj_a".to_string());
        let mut jump = event(30.0, 1.0, StitchKind::Jump);
        jump.source_object_id = Some("obj_b".to_string());
        let mut second = normal(30.0, 1.0);
        second.source_object_id = Some("obj_b".to_string());
        let mut end = event(30.0, 1.0, StitchKind::End);
        end.source_object_id = Some("obj_b".to_string());
        let stitches = vec![first, jump, second, end];
        let blocks = single_block(&stitches, "th_red");
        let cancel = AtomicBool::new(false);
        let result = optimize_stitches(stitches, &blocks, &params_map(0.6, 7.0), &cancel).unwrap();
        assert_eq!(result.stats.trims_inserted, 1);
        let trim_pos = result
            .stitches
            .iter()
            .position(|stitch| stitch.kind == StitchKind::Trim)
            .expect("trim inserted");
        assert_eq!(result.stitches[trim_pos + 1].kind, StitchKind::Jump);
        assert_blocks_valid(&result.stitches, &result.color_blocks);
    }

    #[test]
    fn splits_long_normal_segments_to_max_length() {
        let stitches = vec![
            normal(0.0, 0.0),
            normal(10.0, 0.0),
            event(10.0, 0.0, StitchKind::End),
        ];
        let blocks = single_block(&stitches, "th_red");
        let cancel = AtomicBool::new(false);
        let result = optimize_stitches(stitches, &blocks, &params_map(0.6, 7.0), &cancel).unwrap();
        assert!(result.stats.max_splits_added >= 1);
        assert_eq!(result.stats.long_after, 0);
        let normals: Vec<_> = result
            .stitches
            .iter()
            .filter(|stitch| stitch.kind == StitchKind::Normal)
            .collect();
        assert!(normals.len() >= 3);
        for pair in normals.windows(2) {
            let length = (pair[1].x - pair[0].x).hypot(pair[1].y - pair[0].y);
            assert!(length <= 7.0 + 1e-6);
        }
        assert_blocks_valid(&result.stitches, &result.color_blocks);
    }

    #[test]
    fn keeps_narrow_out_and_back_stitches_and_reports_short_lengths() {
        let stitches = vec![
            normal(0., 0.), normal(0., 0.4), normal(0., 0.),
            normal(2., 0.), normal(2., 0.4), normal(2., 0.),
            event(2., 0., StitchKind::End),
        ];
        let blocks = single_block(&stitches, "th_red");
        let result = optimize_stitches(
            stitches.clone(), &blocks, &params_map(0.6, 7.), &AtomicBool::new(false),
        ).unwrap();
        assert_eq!(result.stitches, stitches);
        assert_eq!(result.stats.tiny_after, 4);
    }

    #[test]
    fn removes_short_internal_stitch_when_merge_fits_max() {
        let stitches = vec![
            normal(0.0, 0.0),
            normal(0.2, 0.0),
            normal(5.0, 0.0),
            event(5.0, 0.0, StitchKind::End),
        ];
        let blocks = single_block(&stitches, "th_red");
        let cancel = AtomicBool::new(false);
        let result = optimize_stitches(stitches, &blocks, &params_map(0.6, 7.0), &cancel).unwrap();
        assert_eq!(result.stats.normal_points_removed, 1);
        assert_eq!(result.statistics.normal, 2);
        assert_eq!(result.stats.tiny_after, 0);
        assert_blocks_valid(&result.stitches, &result.color_blocks);
    }

    #[test]
    fn max_split_enables_removing_short_stitch() {
        let stitches = vec![
            normal(0.0, 0.0),
            normal(0.2, 0.0),
            normal(9.0, 0.0),
            event(9.0, 0.0, StitchKind::End),
        ];
        let blocks = single_block(&stitches, "th_red");
        let cancel = AtomicBool::new(false);
        let result = optimize_stitches(stitches, &blocks, &params_map(0.6, 7.0), &cancel).unwrap();
        // The 0.2 mm stitch is merged after the long segment is split so the
        // merged segment stays within max length.
        assert_eq!(result.stats.normal_points_removed, 1);
        assert_eq!(result.stats.tiny_after, 0);
        assert_eq!(result.stats.long_after, 0);
        assert_blocks_valid(&result.stitches, &result.color_blocks);
    }
}
