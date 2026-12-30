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
//! 4. A lettering line is scheduled as one unit. Its separate contours retain
//!    their input order, so the final stop follows all of the line's stitches.

use crate::planner::PlannedObject;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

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

// normalizeStitchInput retains the original embroidery ID on the first
// component and emits contiguous part_ IDs in sewing order for the rest.
fn scheduling_units(objects: &[PlannedObject]) -> Vec<Range<usize>> {
    let mut units: Vec<Range<usize>> = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        if let Some(unit) = units.last_mut() {
            let first = &objects[unit.start];
            if object.embroidery_object_id.starts_with("part_")
                && object.design_object_id == first.design_object_id
                && object.thread_color_id == first.thread_color_id
                && object.z_order == first.z_order
            {
                unit.end += 1;
                continue;
            }
        }
        units.push(index..index + 1);
    }
    units
}

pub fn order_objects(objects: &[PlannedObject]) -> OrderResult {
    let units = scheduling_units(objects);
    let count = units.len();
    let first = |index: usize| &objects[units[index].start];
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
            let a = first(i);
            let b = first(j);
            // Check the actual component boxes. A gap between letters must
            // not introduce a precedence constraint for a nearby object.
            if a.z_order == b.z_order || !objects[units[i].clone()].iter().any(|left| {
                objects[units[j].clone()].iter().any(|right| bounds_overlap(left, right))
            }) {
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
    let mut order: Vec<usize> = Vec::with_capacity(objects.len());
    let mut previous_thread: Option<String> = None;

    while order.len() < objects.len() {
        let mut ready: Vec<usize> = (0..count)
            .filter(|index| remaining[*index] && indegree[*index] == 0)
            .collect();
        if ready.is_empty() {
            // Defensive fallback (should not happen for z-order-derived edges).
            ready = (0..count).filter(|index| remaining[*index]).collect();
            ready.sort_by(|left, right| {
                let a = first(*left);
                let b = first(*right);
                a.sequence
                    .total_cmp(&b.sequence)
                    .then_with(|| a.embroidery_object_id.cmp(&b.embroidery_object_id))
            });
        }
        ready.sort_by(|left, right| {
            let a = first(*left);
            let b = first(*right);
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
        order.extend(units[chosen].clone());
        previous_thread = Some(first(chosen).thread_color_id.clone());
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
            outline_width_mm: None,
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

    fn line_and_background(background_x: f64) -> Vec<PlannedObject> {
        let first = object("line", "th_red", 0.0, 1.0, 0.0, 0.0, 5.0);
        let mut middle = object("line", "th_red", 1.0, 1.0, 20.0, 0.0, 5.0);
        let mut last = object("line", "th_red", 2.0, 1.0, 40.0, 0.0, 5.0);
        middle.embroidery_object_id = "part_1234567890abcdef_1".into();
        last.embroidery_object_id = "part_1234567890abcdef_2".into();
        last.stop_after = true;
        let background = object("bg", "th_blue", 3.0, 0.0, background_x, 0.0, 5.0);
        vec![first, middle, last, background]
    }

    #[test]
    fn lower_layer_overlapping_one_component_precedes_the_whole_line_and_its_stop() {
        for x in [0.0, 20.0, 40.0] {
            let objects = line_and_background(x);
            let result = order_objects(&objects);
            assert_eq!(result.order, vec![3, 0, 1, 2]);
            assert_eq!(result.constraints, 1);
            assert_eq!(result.color_changes, 1);
            assert_eq!(result.order.iter().position(|&i| objects[i].stop_after), Some(3));
        }
    }

    #[test]
    fn inter_letter_space_and_touching_edges_do_not_count_as_overlap() {
        for x in [5.0, 10.0, 15.0] {
            let result = order_objects(&line_and_background(x));
            assert_eq!(result.order, vec![0, 1, 2, 3]);
            assert_eq!(result.constraints, 0);
        }
    }

    #[test]
    fn ordinary_rows_and_unrelated_parts_keep_their_own_precedence() {
        let mut objects = line_and_background(0.0);
        objects[1].embroidery_object_id = "emb_other".into();
        objects[2].embroidery_object_id = "emb_last".into();
        assert_eq!(order_objects(&objects).order, vec![1, 2, 3, 0]);

        for field in ["design", "thread", "z"] {
            let mut objects = line_and_background(0.0);
            match field {
                "design" => objects[1].design_object_id = "different".into(),
                "thread" => objects[1].thread_color_id = "th_green".into(),
                _ => objects[1].z_order = 2.0,
            }
            // The final part cannot rejoin a line across an unrelated row.
            assert_eq!(scheduling_units(&objects), vec![0..1, 1..2, 2..3, 3..4]);
        }
    }

    #[test]
    fn empty_input_is_deterministic() {
        let result = order_objects(&[]);
        assert!(result.order.is_empty());
        assert_eq!(result.color_changes, 0);
    }
}
