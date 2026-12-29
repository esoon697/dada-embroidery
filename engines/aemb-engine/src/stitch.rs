//! Shared stitch output buffer and canonical statistics.
//!
//! Every future algorithm writes into `StitchBuilder`; no algorithm owns a
//! private stitch DTO. Behaviour mirrors the TypeScript `StitchBuilder` and
//! `computeStatistics` so Builtin parity tests can compare output exactly.

use crate::model::{
    Bounds, ColorBlock, NormalLength, Stitch, StitchKind, StitchRole, StitchStatistics,
};
use aemb_geometry::{round_mm, round_stat, round_stitch_coord, Point, STITCH_MIN_DISTANCE_MM};

#[derive(Debug, Clone)]
pub struct StitchBuilder {
    stitches: Vec<Stitch>,
    color_blocks: Vec<ColorBlock>,
    current_thread: Option<String>,
    current_source: Option<String>,
    current_role: Option<StitchRole>,
    point: Point,
    started: bool,
    block_start: usize,
    block_count: usize,
}

impl Default for StitchBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl StitchBuilder {
    pub fn new() -> Self {
        Self {
            stitches: Vec::new(),
            color_blocks: Vec::new(),
            current_thread: None,
            current_source: None,
            current_role: None,
            point: Point::ZERO,
            started: false,
            block_start: 0,
            block_count: 0,
        }
    }

    /// Local object builders start at an arbitrary origin (no leading travel
    /// event is emitted to reach it).
    pub fn with_origin(origin: Point) -> Self {
        let mut builder = Self::new();
        builder.point = origin;
        builder
    }

    /// Take the accumulated stitches without adding an implicit `end` command.
    /// Used by the object-level planner before global assembly.
    pub fn into_raw_stitches(self) -> Vec<Stitch> {
        self.stitches
    }

    pub fn last_stitch_kind(&self) -> Option<StitchKind> {
        self.stitches.last().map(|stitch| stitch.kind)
    }

    pub(crate) fn stitch_count(&self) -> usize {
        self.stitches.len()
    }

    /// Append a pre-computed (already rounded) stitch, preserving the same
    /// block/point state rules as `push`/`trim`/`end`.
    pub fn append_raw_stitch(&mut self, stitch: Stitch) {
        let kind = stitch.kind;
        let point = Point::new(stitch.x, stitch.y);
        self.stitches.push(stitch);
        match kind {
            StitchKind::Normal => {
                self.point = point;
                self.started = true;
                self.block_count += 1;
            }
            StitchKind::Jump => {
                self.point = point;
                self.started = true;
            }
            StitchKind::Trim => {
                self.point = point;
                self.close_block();
                self.block_start = self.stitches.len();
                self.block_count = 0;
            }
            StitchKind::ColorChange => {
                self.point = point;
                self.close_block();
                self.block_start = self.stitches.len();
                self.block_count = 0;
            }
            StitchKind::Stop => {
                self.point = point;
            }
            StitchKind::End => {
                self.point = point;
                self.close_block();
            }
        }
    }

    pub fn set_source_object(&mut self, id: Option<&str>) {
        self.current_source = id.map(str::to_string);
    }

    pub fn set_role(&mut self, role: Option<StitchRole>) {
        self.current_role = role;
    }

    pub fn set_thread(&mut self, thread_color_id: &str) {
        if self.current_thread.as_deref() == Some(thread_color_id) {
            return;
        }
        if self.current_thread.is_some() {
            let point = self.point;
            self.push(point.x, point.y, StitchKind::ColorChange);
            self.close_block();
        }
        self.current_thread = Some(thread_color_id.to_string());
        self.block_start = self.stitches.len();
        self.block_count = 0;
    }

    fn close_block(&mut self) {
        let Some(thread) = self.current_thread.as_ref() else {
            return;
        };
        if self.block_count == 0 {
            return;
        }
        let index = self.color_blocks.len();
        self.color_blocks.push(ColorBlock {
            index,
            thread_color_id: thread.clone(),
            start_stitch: self.block_start,
            end_stitch: self.stitches.len() - 1,
            stitch_count: self.block_count,
        });
    }

    fn push(&mut self, x: f64, y: f64, kind: StitchKind) {
        let rx = round_stitch_coord(x);
        let ry = round_stitch_coord(y);
        let stitch = Stitch {
            x: rx,
            y: ry,
            kind,
            source_object_id: self.current_source.clone(),
            role: self.current_role,
        };
        self.stitches.push(stitch);
        if kind == StitchKind::Normal {
            self.block_count += 1;
        }
    }

    pub fn jump_to(&mut self, x: f64, y: f64) {
        let rx = round_stitch_coord(x);
        let ry = round_stitch_coord(y);
        let distance = (rx - self.point.x).hypot(ry - self.point.y);
        if distance < STITCH_MIN_DISTANCE_MM {
            return;
        }
        self.push(rx, ry, StitchKind::Jump);
        self.point = Point::new(rx, ry);
        self.started = true;
    }

    pub fn stitch_to(&mut self, x: f64, y: f64) {
        let rx = round_stitch_coord(x);
        let ry = round_stitch_coord(y);
        let distance = (rx - self.point.x).hypot(ry - self.point.y);
        if distance < STITCH_MIN_DISTANCE_MM {
            return;
        }
        self.push(rx, ry, StitchKind::Normal);
        self.point = Point::new(rx, ry);
        self.started = true;
    }

    pub fn trim(&mut self) {
        let point = self.point;
        self.push(point.x, point.y, StitchKind::Trim);
        self.close_block();
        self.block_start = self.stitches.len();
        self.block_count = 0;
    }

    pub fn stop(&mut self) {
        let point = self.point;
        self.push(point.x, point.y, StitchKind::Stop);
    }

    pub fn end(&mut self) {
        let point = self.point;
        self.push(point.x, point.y, StitchKind::End);
        self.close_block();
    }

    pub fn current_point(&self) -> Point {
        self.point
    }

    pub fn is_started(&self) -> bool {
        self.started
    }

    /// Finalize like TS `StitchBuilder.finish`: if nothing ever moved, emit a
    /// single `(0, 0, end)` command before computing statistics.
    pub fn finish(mut self) -> (Vec<Stitch>, Vec<ColorBlock>, StitchStatistics) {
        if !self.started {
            self.push(0.0, 0.0, StitchKind::End);
            self.close_block();
        }
        let statistics = compute_statistics(&self.stitches, &self.color_blocks);
        (self.stitches, self.color_blocks, statistics)
    }
}

/// Canonical statistics, matching TS `computeStatistics`/`computeStitchMetrics`.
pub fn compute_statistics(stitches: &[Stitch], color_blocks: &[ColorBlock]) -> StitchStatistics {
    let mut normal = 0usize;
    let mut jump = 0usize;
    let mut trim = 0usize;
    let mut stops = 0usize;
    let mut color_changes = 0usize;
    let mut normal_path = 0.0_f64;
    let mut min_length = f64::INFINITY;
    let mut max_length = 0.0_f64;
    let mut length_sum = 0.0_f64;
    let mut normal_length_count = 0usize;

    for (index, stitch) in stitches.iter().enumerate() {
        let previous = if index > 0 { Some(&stitches[index - 1]) } else { None };
        match stitch.kind {
            StitchKind::Normal => {
                normal += 1;
                if let Some(previous) = previous {
                    if previous.kind == StitchKind::Normal {
                        let length = (stitch.x - previous.x).hypot(stitch.y - previous.y);
                        if length > 0.0 {
                            normal_path += length;
                            length_sum += length;
                            normal_length_count += 1;
                            min_length = min_length.min(length);
                            max_length = max_length.max(length);
                        }
                    }
                }
            }
            StitchKind::Jump => jump += 1,
            StitchKind::Trim => trim += 1,
            StitchKind::ColorChange => color_changes += 1,
            StitchKind::Stop => stops += 1,
            StitchKind::End => {}
        }
    }

    let normal_path_mm = round_mm(normal_path, 2);
    let normal_length = NormalLength {
        min: if min_length.is_finite() {
            round_mm(min_length, 2)
        } else {
            0.0
        },
        max: round_mm(max_length, 2),
        average: if normal_length_count > 0 {
            round_mm(length_sum / normal_length_count as f64, 2)
        } else {
            0.0
        },
    };

    let bounds = bounds_of_stitches(stitches);
    StitchStatistics {
        total: stitches.len(),
        normal,
        jump,
        trim,
        color_changes,
        stops,
        color_blocks: color_blocks.len(),
        normal_length,
        travel_mm: round_stat(normal_path_mm),
        bounds,
    }
}

fn bounds_of_stitches(stitches: &[Stitch]) -> Bounds {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for stitch in stitches {
        if stitch.x < min_x {
            min_x = stitch.x;
        }
        if stitch.y < min_y {
            min_y = stitch.y;
        }
        if stitch.x > max_x {
            max_x = stitch.x;
        }
        if stitch.y > max_y {
            max_y = stitch.y;
        }
    }
    if !min_x.is_finite() {
        min_x = 0.0;
        min_y = 0.0;
        max_x = 0.0;
        max_y = 0.0;
    }
    Bounds {
        min_x: round_stat(min_x),
        min_y: round_stat(min_y),
        max_x: round_stat(max_x),
        max_y: round_stat(max_y),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builder_emits_rounded_stitches_and_blocks_like_typescript() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.set_source_object(Some("obj_1"));
        builder.set_role(Some(StitchRole::Top));
        builder.jump_to(0.0, 0.0); // distance 0 from origin: ignored
        builder.jump_to(10.004, 0.0); // rounds to 10.00
        builder.stitch_to(12.5, 0.0);
        builder.stitch_to(15.0, 0.0);
        builder.trim();
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert_eq!(stitches.len(), 5);
        assert_eq!(stitches[0].kind, StitchKind::Jump);
        assert_eq!(stitches[0].x, 10.0);
        assert_eq!(stitches[1].kind, StitchKind::Normal);
        assert_eq!(stitches[2].x, 15.0);
        assert_eq!(stitches[3].kind, StitchKind::Trim);
        assert_eq!(stitches[4].kind, StitchKind::End);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].start_stitch, 0);
        assert_eq!(blocks[0].end_stitch, 3);
        assert_eq!(blocks[0].stitch_count, 2);
        assert_eq!(stats.total, 5);
        assert_eq!(stats.normal, 2);
        assert_eq!(stats.jump, 1);
        assert_eq!(stats.trim, 1);
        assert_eq!(stats.normal_length.min, 2.5);
        assert_eq!(stats.normal_length.max, 2.5);
        assert_eq!(stats.travel_mm, 2.5);
    }

    #[test]
    fn thread_change_and_same_thread_trim_split_blocks() {
        let mut builder = StitchBuilder::new();
        builder.set_thread("th_red");
        builder.jump_to(1.0, 1.0);
        builder.stitch_to(2.0, 1.0);
        builder.set_thread("th_blue");
        builder.stitch_to(3.0, 1.0);
        builder.trim();
        builder.set_thread("th_blue");
        builder.stitch_to(4.0, 1.0);
        builder.end();
        let (stitches, blocks, stats) = builder.finish();
        assert_eq!(stitches[2].kind, StitchKind::ColorChange);
        assert_eq!(stitches[2].x, 2.0);
        // Thread change closes the red block; the trim splits the blue run
        // into two same-thread blocks (matching TS StitchBuilder).
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0].thread_color_id, "th_red");
        assert_eq!((blocks[0].start_stitch, blocks[0].end_stitch, blocks[0].stitch_count), (0, 2, 1));
        assert_eq!(blocks[1].thread_color_id, "th_blue");
        assert_eq!((blocks[1].start_stitch, blocks[1].end_stitch, blocks[1].stitch_count), (3, 4, 1));
        assert_eq!(blocks[2].thread_color_id, "th_blue");
        assert_eq!((blocks[2].start_stitch, blocks[2].end_stitch, blocks[2].stitch_count), (5, 6, 1));
        assert_eq!(stats.color_changes, 1);
        assert_eq!(stats.trim, 1);
        assert_eq!(stats.color_blocks, 3);
    }

    #[test]
    fn empty_builder_finishes_with_origin_end() {
        let (stitches, blocks, stats) = StitchBuilder::new().finish();
        assert_eq!(stitches.len(), 1);
        assert_eq!(stitches[0].kind, StitchKind::End);
        assert_eq!((stitches[0].x, stitches[0].y), (0.0, 0.0));
        assert!(blocks.is_empty());
        assert_eq!(stats.total, 1);
        assert_eq!(stats.bounds.min_x, 0.0);
    }

    #[test]
    fn statistics_match_typescript_rounding() {
        let stitches = vec![
            Stitch { x: 0.0, y: 0.0, kind: StitchKind::Jump, source_object_id: None, role: None },
            Stitch { x: 0.0, y: 0.0, kind: StitchKind::Normal, source_object_id: None, role: None },
            Stitch { x: 3.0, y: 4.0, kind: StitchKind::Normal, source_object_id: None, role: None },
            Stitch { x: 3.0, y: 4.0, kind: StitchKind::End, source_object_id: None, role: None },
        ];
        let blocks = vec![ColorBlock {
            index: 0,
            thread_color_id: "th_red".to_string(),
            start_stitch: 0,
            end_stitch: 3,
            stitch_count: 2,
        }];
        let stats = compute_statistics(&stitches, &blocks);
        assert_eq!(stats.normal, 2);
        assert_eq!(stats.jump, 1);
        assert_eq!(stats.normal_length.min, 5.0);
        assert_eq!(stats.normal_length.max, 5.0);
        assert_eq!(stats.normal_length.average, 5.0);
        assert_eq!(stats.travel_mm, 5.0);
        assert_eq!(stats.bounds.max_x, 3.0);
        assert_eq!(stats.bounds.max_y, 4.0);
    }
}
