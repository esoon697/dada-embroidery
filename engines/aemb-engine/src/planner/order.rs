//! Object and color ordering.
//!
//! Rules:
//! 1. Overlapping objects (strict bounding-box overlap) with different z-order
//!    get a precedence edge: lower zOrder must be sewn before higher zOrder.
//! 2. Among ready objects, prefer the previous thread color (group colors to
//!    reduce thread changes), then color rank (first occurrence order by
//!    input sequence), then zOrder, sequence and id for determinism.
//! 3. Constraints derived from strict z-order are acyclic; a deterministic
//!    fallback still protects malformed data.

use crate::planner::PlannedObject;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrderResult {
    /// Indices into the input slice in sewing order.
    pub order: Vec<usize>,
    pub constraints: usize,
    pub color_changes: usize,
    /// Thread colors in first-occurrence order of the input sequence.
    pub color_order: Vec<String>,
}

const OVERLAP_EPSILON: f64 = 1e-6;

fn bounds_overlap(a: &PlannedObject, b: &PlannedObject) -> bool {
    a.bounds.min_x < b.bounds.max_x - OVERLAP_EPSILON
        && a.bounds.max_x > b.bounds.min_x + OVERLAP_EPSILON
        && a.bounds.min_y < b.bounds.max_y - OVERLAP_EPSILON
        && a.bounds.max_y > b.bounds.min_y + OVERLAP_EPSILON
}

pub fn order_objects(objects: &[PlannedObject]) -> OrderResult {
    let count = objects.len();
    if count == 0 {
        return OrderResult {
            order: Vec::new(),
            constraints: 0,
            color_changes: 0,
            color_order: Vec::new(),
        };
    }

    // Color order follows first occurrence in the canonical input order.
    let mut color_rank: BTreeMap<String, usize> = BTreeMap::new();
    let mut color_order: Vec<String> = Vec::new();
    for object in objects {
        if !color_rank.contains_key(&object.thread_color_id) {
            let rank = color_order.len();
            color_rank.insert(object.thread_color_id.clone(), rank);
            color_order.push(object.thread_color_id.clone());
        }
    }

    let mut adjacency: Vec<Vec<usize>> = vec![Vec::new(); count];
    let mut indegree = vec![0usize; count];
    let mut constraints = 0usize;
    let mut edges: BTreeSet<(usize, usize)> = BTreeSet::new();
    for i in 0..count {
        for j in (i + 1)..count {
            let a = &objects[i];
            let b = &objects[j];
            if !bounds_overlap(a, b) || a.z_order == b.z_order {
                continue;
            }
            let (from, to) = if a.z_order < b.z_order { (i, j) } else { (j, i) };
            if edges.insert((from, to)) {
                adjacency[from].push(to);
                indegree[to] += 1;
                constraints += 1;
            }
        }
    }

    let mut remaining = vec![true; count];
    let mut order: Vec<usize> = Vec::with_capacity(count);
    let mut previous_thread: Option<String> = None;

    while order.len() < count {
        let mut ready: Vec<usize> = (0..count)
            .filter(|index| remaining[*index] && indegree[*index] == 0)
            .collect();
        if ready.is_empty() {
            // Defensive fallback (should not happen for z-order-derived edges).
            ready = (0..count).filter(|index| remaining[*index]).collect();
            ready.sort_by(|left, right| {
                let a = &objects[*left];
                let b = &objects[*right];
                a.sequence
                    .total_cmp(&b.sequence)
                    .then_with(|| a.embroidery_object_id.cmp(&b.embroidery_object_id))
            });
        }
        ready.sort_by(|left, right| {
            let a = &objects[*left];
            let b = &objects[*right];
            let same_a = usize::from(previous_thread.as_deref() != Some(a.thread_color_id.as_str()));
            let same_b = usize::from(previous_thread.as_deref() != Some(b.thread_color_id.as_str()));
            let rank_a = *color_rank.get(&a.thread_color_id).unwrap_or(&usize::MAX);
            let rank_b = *color_rank.get(&b.thread_color_id).unwrap_or(&usize::MAX);
            same_a
                .cmp(&same_b)
                .then_with(|| rank_a.cmp(&rank_b))
                .then_with(|| a.z_order.total_cmp(&b.z_order))
                .then_with(|| a.sequence.total_cmp(&b.sequence))
                .then_with(|| a.embroidery_object_id.cmp(&b.embroidery_object_id))
                .then_with(|| left.cmp(right))
        });
        let chosen = ready[0];
        remaining[chosen] = false;
        order.push(chosen);
        previous_thread = Some(objects[chosen].thread_color_id.clone());
        for target in &adjacency[chosen] {
            if indegree[*target] > 0 {
                indegree[*target] -= 1;
            }
        }
    }

    let mut color_changes = 0usize;
    for window in order.windows(2) {
        if objects[window[0]].thread_color_id != objects[window[1]].thread_color_id {
            color_changes += 1;
        }
    }

    OrderResult {
        order,
        constraints,
        color_changes,
        color_order,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{EmbroideryParameters, Stitch, StitchRole};
    use aemb_geometry::{Point, Rect, Shape};

    fn params() -> EmbroideryParameters {
        EmbroideryParameters {
            density_mm: 0.4,
            angle_deg: 45.0,
            underlay: "none".to_string(),
            pull_compensation_mm: 0.0,
            max_stitch_length_mm: 7.0,
            min_stitch_length_mm: 0.6,
            satin_spacing_mm: 0.45,
            satin_lean_deg: Some(0.0),
            running_stitch_length_mm: 2.5,
            direction_center_mm: None,
        }
    }

    fn object(id: &str, thread: &str, sequence: f64, z: f64, x: f64, y: f64, size: f64) -> PlannedObject {
        PlannedObject {
            input_index: 0,
            embroidery_object_id: format!("emb_{id}"),
            design_object_id: format!("obj_{id}"),
            thread_color_id: thread.to_string(),
            stitch_type: "fill".to_string(),
            z_order: z,
            sequence,
            bounds: Rect::new(x, y, x + size, y + size),
            shape: Shape::default(),
            stitches: vec![Stitch {
                x,
                y,
                kind: crate::model::StitchKind::Normal,
                source_object_id: Some(format!("obj_{id}")),
                role: None,
            }],
            target: Point::new(x, y),
            entry_role: Some(StitchRole::Top),
            trim_before: true,
            trim_after: false,
            stop_after: false,
            parameters: params(),
        }
    }

    #[test]
    fn overlapping_lower_z_is_sewn_first() {
        let objects = vec![
            object("red", "th_red", 0.0, 1.0, 0.0, 0.0, 20.0),
            object("blue", "th_blue", 1.0, 0.0, 5.0, 5.0, 20.0),
        ];
        let result = order_objects(&objects);
        assert_eq!(result.order, vec![1, 0]);
        assert_eq!(result.constraints, 1);
    }

    #[test]
    fn colors_are_grouped_by_first_occurrence() {
        let objects = vec![
            object("a", "th_red", 0.0, 0.0, 0.0, 0.0, 5.0),
            object("b", "th_blue", 1.0, 0.0, 20.0, 0.0, 5.0),
            object("c", "th_red", 2.0, 0.0, 40.0, 0.0, 5.0),
            object("d", "th_blue", 3.0, 0.0, 60.0, 0.0, 5.0),
        ];
        let result = order_objects(&objects);
        assert_eq!(result.order, vec![0, 2, 1, 3]);
        assert_eq!(result.color_order, vec!["th_red", "th_blue"]);
        assert_eq!(result.color_changes, 1);
        assert_eq!(result.constraints, 0);
    }

    #[test]
    fn same_thread_grouping_respects_precedence_constraints() {
        let objects = vec![
            object("a", "th_red", 0.0, 0.0, 0.0, 0.0, 20.0),
            object("b", "th_blue", 1.0, 1.0, 5.0, 5.0, 20.0),
            object("c", "th_red", 2.0, 0.0, 50.0, 0.0, 5.0),
        ];
        // a overlaps b and has lower z: a before b. c is independent and red,
        // so it groups with previous red before switching to blue.
        let result = order_objects(&objects);
        assert_eq!(result.order, vec![0, 2, 1]);
        assert_eq!(result.color_changes, 1);
        assert_eq!(result.constraints, 1);
    }

    #[test]
    fn empty_input_is_deterministic() {
        let result = order_objects(&[]);
        assert!(result.order.is_empty());
        assert_eq!(result.color_changes, 0);
    }
}
