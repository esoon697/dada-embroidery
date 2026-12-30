//! Continuous fill. Sweep the face once, extending a band at most once per
//! row. A split starts a sibling band and a merge retires all but one band.
//! A turn is legal only if its entire chord clears the intervening edges.
use super::common::{check_cancel, stitch_limited};
use crate::model::{EngineError, MAX_STITCHES};
use crate::stitch::StitchBuilder;
use aemb_geometry::{scanline::ScanlineSweep, Point};
use std::sync::atomic::AtomicBool;

#[derive(Clone, Copy)]
struct Row {
    left: f64,
    right: f64,
    y: f64,
    reverse: bool,
    // Optional short return along the preceding span, then across the strip.
    bridge: Option<f64>,
    diagonal: bool,
}

impl Row {
    fn start(self) -> f64 {
        if self.reverse { self.right } else { self.left }
    }
    fn end(self) -> f64 {
        if self.reverse { self.left } else { self.right }
    }
}

// Edges are clipped to the closed strip between adjacent rows. Since the
// candidate endpoints lie inside their respective spans, a separating sign
// change (including a vertex hit) rejects a turn, even for sub-row holes.
fn clear(edges: &[(Point, Point)], a: Point, b: Point) -> bool {
    let side = |p: Point| p.x - a.x - (b.x - a.x) * ((p.y - a.y) / (b.y - a.y));
    edges.iter().all(|&(p, q)| {
        let (u, v) = (side(p), side(q));
        (u > 0.008 && v > 0.008) || (u < -0.008 && v < -0.008)
    })
}

fn turn(edges: &[(Point, Point)], prev: Row, next: &mut Row, limit: f64) -> bool {
    next.reverse = !prev.reverse;
    let a = prev.end();
    let b = next.start();
    if (a - b).abs() > limit {
        return false;
    }
    if clear(edges, Point::new(a, prev.y), Point::new(b, next.y)) {
        return true;
    }
    let left = prev.left.max(next.left);
    let right = prev.right.min(next.right);
    for inset in [0.0, 0.12, 0.25, 0.5, 0.85, 1.25] {
        let x = if next.reverse { right - inset } else { left + inset };
        if x < left || x > right || (a - x).abs() + (b - x).abs() > limit {
            break;
        }
        if clear(edges, Point::new(x, prev.y), Point::new(x, next.y)) {
            next.bridge = Some(x);
            return true;
        }
    }
    false
}

// A piecewise affine shear straightens the direction field. Split BOTH
// polygon edges and sewing chords at every crease, so the inverse never
// turns a valid straight segment into a shortcut across an excluded region.
#[derive(Default)]
pub(super) struct Field {
    cuts: Vec<f64>,
    slope: f64,
    origin: f64,
}

impl Field {
    pub fn new(min: f64, width: f64, bend: f64) -> Self {
        if bend == 0.0 || width < 1.6 { return Self::default(); }
        let count = ((width / 3.5).floor() as usize).clamp(2, 8);
        Self {
            cuts: (1..count).map(|i| min + width * i as f64 / count as f64).collect(),
            slope: aemb_geometry::js_math::tan_deg(bend),
            origin: min,
        }
    }

    pub fn offset(&self, x: f64) -> f64 {
        if self.cuts.is_empty() { return 0.0; }
        let ramps: f64 = self.cuts.iter().map(|cut| (x-cut).max(0.0)).sum();
        self.slope * (x - self.origin - 2.0 * ramps / self.cuts.len() as f64)
    }

    fn between(&self, a: Point, b: Point, mut visit: impl FnMut(Point)) {
        for i in 0..self.cuts.len() {
            let x = self.cuts[if a.x < b.x { i } else { self.cuts.len()-1-i }];
            if x > a.x.min(b.x) && x < a.x.max(b.x) {
                visit(Point::new(x, a.y + (b.y-a.y) * ((x-a.x)/(b.x-a.x))));
            }
        }
    }

    pub fn flatten(&self, rings: &mut [Vec<Point>]) {
        if self.cuts.is_empty() { return; }
        for ring in rings {
            let mut flat = Vec::with_capacity(ring.len());
            let mut add = |p: Point| flat.push(Point::new(p.x, p.y - self.offset(p.x)));
            for (i,&p) in ring.iter().enumerate() {
                add(p);
                self.between(p, ring[(i+1)%ring.len()], &mut add);
            }
            *ring = flat;
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn sew_bands(
    builder: &mut StitchBuilder,
    rings: &[Vec<Point>],
    start_y: f64,
    rows: usize,
    density: f64,
    step: f64,
    max_stitch: f64,
    min_stitch: f64,
    satin: bool,
    field: &Field,
    restore: impl Fn(Point) -> Point,
    cancel: &AtomicBool,
) -> Result<(), EngineError> {
    let mut pending = Vec::new();
    for ring in rings {
        for (i, &a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            pending.push(if a.y <= b.y { (a, b) } else { (b, a) });
        }
    }
    pending.sort_unstable_by(|a, b| b.0.y.total_cmp(&a.0.y));
    let mut active: Vec<(Point, Point)> = Vec::new();
    let mut edges = Vec::new();
    let mut sweep = ScanlineSweep::new(rings);
    let mut bands: Vec<Vec<Row>> = Vec::new();
    let mut previous: Vec<usize> = Vec::new();
    let mut current = Vec::new();
    let mut budget = MAX_STITCHES;
    let mut last_y = start_y - density;
    for i in 0..rows {
        check_cancel(cancel)?;
        let y = start_y + density * i as f64;
        while pending.last().is_some_and(|e| e.0.y <= y) {
            active.push(pending.pop().unwrap());
        }
        active.retain(|e| e.1.y >= last_y);
        edges.clear();
        for &(p, q) in &active {
            let at = |v| Point::new(p.x + (q.x - p.x) * ((v - p.y) / (q.y - p.y)), v);
            let low = if p.y < last_y { at(last_y) } else { p };
            let high = if q.y > y { at(y) } else { q };
            edges.push((low, high));
        }
        let mut cursor = 0;
        current.clear();
        for &(left, right) in sweep.advance(y).iter() {
            if right - left < 0.045 {
                continue;
            }
            budget = budget.checked_sub(((right - left) / step).ceil() as usize)
                .ok_or_else(|| EngineError::new("invalid-input", "填针过多，请降低密度或缩小绣幅"))?;
            let pad = ((right - left - 0.32) * 0.5).clamp(0.012, 0.06);
            let mut row = Row { left: left + pad, right: right - pad, y, reverse: false, bridge: None, diagonal: false };
            while cursor < previous.len() && bands[previous[cursor]].last().unwrap().right < row.left {
                cursor += 1;
            }
            let mut chosen = None;
            for (offset, &id) in previous[cursor..].iter().enumerate() {
                let prior = *bands[id].last().unwrap();
                if prior.left > row.right { break; }
                if turn(&edges, prior, &mut row, (density * 3.0).clamp(1.6, 3.2)) {
                    if satin && clear(&edges, Point::new(prior.end(),prior.y),Point::new(row.end(),row.y)) {
                        row.diagonal = true;
                        row.bridge = None;
                    }
                    // Dense, parallel edges can put a puncture at every row pitch.
                    // Move only the incoming endpoint inwards, keeping the previous
                    // edge landing. Recheck the whole diagonal against this strip.
                    // A bridged turn or a sheared field must retain all its corners.
                    if !satin && field.cuts.is_empty() && row.bridge.is_none() && density < min_stitch {
                        let from = Point::new(prior.end(), prior.y);
                        let sign = if row.reverse { -1.0 } else { 1.0 };
                        let distance = from.distance(Point::new(row.start(), y));
                        if distance < min_stitch {
                            // Include a margin for independent DST coordinate rounding.
                            let goal = (min_stitch + 0.14).min(max_stitch);
                            let delta = (goal * goal - density * density).max(0.0).sqrt();
                            let x = from.x + sign * delta;
                            let inset = (x - row.start()) * sign;
                            if inset > 0.0 && inset <= 0.8 && (row.end() - x) * sign >= 2.0 * goal
                                && clear(&edges, from, Point::new(x, y))
                            {
                                if row.reverse { row.right = x; } else { row.left = x; }
                            }
                        }
                    }
                    cursor += offset + 1;
                    chosen = Some(id);
                    break;
                }
            }
            let id = chosen.unwrap_or_else(|| {
                row.reverse = false;
                bands.push(Vec::new());
                bands.len() - 1
            });
            bands[id].push(row);
            current.push(id);
        }
        std::mem::swap(&mut previous, &mut current);
        last_y = y;
    }

    let world = |p: Point| restore(Point::new(p.x, p.y + field.offset(p.x)));
    let sew = |builder: &mut StitchBuilder, from: Point, to: Point, spacing: f64| {
        let mut start = from;
        let mut segment = |end: Point| {
            let count = ((end.x-start.x).abs() / spacing).ceil().max(1.0) as usize;
            for n in 1..=count {
                let t = n as f64 / count as f64;
                let p = Point::new(start.x + (end.x-start.x)*t, start.y + (end.y-start.y)*t);
                stitch_limited(builder, world(p), max_stitch);
            }
            start = end;
        };
        field.between(from, to, &mut segment);
        segment(to);
    };
    for (index, band) in bands.iter().enumerate() {
        let mut last = Point::new(0.0,0.0);
        check_cancel(cancel)?;
        if index > 0 { builder.trim(); }
        for (i, &row) in band.iter().enumerate() {
            check_cancel(cancel)?;
            // Shift the turn itself for very short returns. The new endpoints
            // stay inside the span and use the exact same verified bridge.
            let enter = row.bridge.filter(|x| (row.start() - x).abs() < 0.3 && (row.end() - x).abs() >= 0.32)
                .unwrap_or(row.start());
            let exit = band.get(i+1).and_then(|next| next.bridge)
                .filter(|x| (row.end() - x).abs() < 0.3 && (row.start() - x).abs() >= 0.32)
                .unwrap_or(row.end());
            // Alternating rail endpoints form a satin stitch only when the
            // entire diagonal through the strip is safe. At a notch use the
            // verified turn and a full transverse pass instead.
            if row.diagonal && exit == row.end() {
                let target = Point::new(exit,row.y);
                sew(builder,last,target,max_stitch);
                last = target;
                continue;
            }
            let entry = Point::new(enter, row.y);
            let first = world(entry);
            if i == 0 {
                builder.jump_to(first.x, first.y);
            } else {
                if let Some(x) = row.bridge {
                    let corner = Point::new(x, last.y);
                    sew(builder, last, corner, max_stitch);
                    last = Point::new(x, row.y);
                    sew(builder, corner, last, max_stitch);
                }
                sew(builder, last, entry, max_stitch);
            }
            last = Point::new(exit, row.y);
            sew(builder, entry, last, step);
        }
    }
    Ok(())
}
