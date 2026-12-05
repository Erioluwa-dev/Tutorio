//! Hand-drawn diagrams. The tutor describes a diagram as data (a `kind` plus a few fields) and
//! `diagram.typ` works out the exact geometry and draws it in pen. The same drawing is used in the app
//! (as SVG) and in the PDF guides, and a description is only accepted once it actually draws.

use serde_json::{Value, json};

pub const KINDS: [&str; 16] = [
    "graph", "axes", "geometry", "forces", "vectors", "motion", "circuit", "rays", "wave", "flow",
    "timeline", "atom", "particles", "apparatus", "bars", "sketch",
];

/// Most diagrams a single concept note may carry.
pub const MAX_PER_NOTE: usize = 10;

const MAX_BYTES: usize = 12_000;

const GUIDE: &str = "A hand-drawn diagram. Tutorio computes the geometry and draws it in pen from these fields, \
so give real values from the lesson and keep labels short ($...$ is allowed for symbols). Fields by kind: \
graph: x_label, y_label, x_range [min,max], y_range [min,max], series [{points [[x,y],...], label, smooth, dashed}], \
shade {series, from, to, label}, tangent {at [x,y], slope, label}, marks [{x, y, label}]. \
axes: frames [{name, origin, x, y, z (omit z for 2D), velocity}], layout row|column. \
geometry: circle {centre, radius}, points [{name, at [x,y]} or {name, angle (degrees round the circle)}], \
segments [{from, to, label, dashed, ticks}], angles [{at, from, to, label, right}], tangents [{at, label}]. \
forces: body box|ball|point, surface none|ground|slope|ceiling, slope_deg, \
forces [{label, angle_deg (0 = right, 90 = up), size 0.3-1.6, show_angle}]. \
vectors: vectors [{from [x,y], to [x,y], label, dashed}], points [{at [x,y], label}], axes, grid, x_label, y_label. \
motion: range [min,max], step, unit, rows [{label, markers [{x, label, object car|train|ball|box|person|dot}], \
arrows [{from, to, label}]}]. \
circuit: source {kind cell|battery, label}, series [{kind, label}], parallel [[{kind, label}], ...] \
with kinds cell, battery, resistor, variable_resistor, lamp, ammeter, voltmeter, switch, diode, capacitor. \
rays: element convex_lens|concave_lens|concave_mirror|convex_mirror|plane_mirror, focal_length, object_distance, object_height. \
wave: type transverse|longitudinal, cycles, wavelength_label, amplitude_label, x_label. \
flow: nodes [{id, label}], edges [{from, to, label}], layout row|column|cycle. \
timeline: events [{when, text}]. atom: symbol, nucleus, shells [2,8,1]. \
particles: boxes [{state solid|liquid|gas, label}]. \
apparatus: items [{type beaker|conical_flask|round_flask|test_tube|measuring_cylinder|burette|funnel|thermometer|\
bunsen_burner|evaporating_dish, label, fill 0-1, liquid}]. \
bars: categories, values, x_label, y_label, histogram. \
sketch (anything else, e.g. a cell, leaf, heart or map, on a 0-100 grid with y up): \
shapes [{shape line|arrow|curve|polygon|closed_curve|circle|ellipse|rect|dot|text, points [[x,y],...], at [x,y], \
r, rx, ry, text, dashed, shaded}], labels [{point [x,y], text_at [x,y], text}]. \
Optional for every kind: title, caption.";

/// JSON schema the tutor sees for one diagram.
pub fn schema() -> Value {
    json!({
        "type": "object",
        "description": GUIDE,
        "required": ["kind"],
        "properties": {
            "kind": {"type": "string", "enum": KINDS},
            "title": {"type": "string", "maxLength": 120},
            "caption": {"type": "string", "maxLength": 200}
        },
        "additionalProperties": true
    })
}

/// Accepts a diagram only when its description is a sensible size and actually draws.
pub fn validate(value: &Value) -> Result<(), String> {
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .ok_or("Each diagram needs a kind.")?;
    if !KINDS.contains(&kind) {
        return Err(format!(
            "Unknown diagram kind \"{kind}\". Use one of: {}.",
            KINDS.join(", ")
        ));
    }
    if serde_json::to_string(value).map_or(true, |text| text.len() > MAX_BYTES) {
        return Err("A diagram description is too long. Keep it to the parts the learner needs.".into());
    }
    if !within_limits(value, 0) {
        return Err("Keep diagram labels under 200 characters, lists under 60 items and numbers reasonable.".into());
    }
    if crate::notes_pdf::render_diagram_svg(value).is_none() {
        return Err(format!(
            "The {kind} diagram could not be drawn. Check its fields against the description."
        ));
    }
    Ok(())
}

fn within_limits(value: &Value, depth: usize) -> bool {
    if depth > 6 {
        return false;
    }
    match value {
        Value::String(text) => text.chars().count() <= 200,
        Value::Array(items) => {
            items.len() <= 60 && items.iter().all(|item| within_limits(item, depth + 1))
        }
        Value::Object(map) => {
            map.len() <= 30 && map.values().all(|item| within_limits(item, depth + 1))
        }
        Value::Number(number) => number.as_f64().is_some_and(|v| v.abs() <= 1e6),
        _ => true,
    }
}

/// The diagram number (1-based) when a line is a `[[diagram N]]` placement marker.
pub fn marker(line: &str) -> Option<usize> {
    let inner = line.trim().strip_prefix("[[")?.strip_suffix("]]")?.trim();
    let (word, number) = inner.split_once(char::is_whitespace)?;
    if !word.eq_ignore_ascii_case("diagram") {
        return None;
    }
    number.trim().parse::<usize>().ok().filter(|n| *n >= 1)
}

/// Diagram numbers placed by markers anywhere in the given texts.
pub fn referenced(texts: &[&str]) -> Vec<usize> {
    let mut numbers: Vec<usize> = texts
        .iter()
        .flat_map(|text| text.lines().filter_map(marker))
        .collect();
    numbers.sort_unstable();
    numbers.dedup();
    numbers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_placement_markers() {
        assert_eq!(marker("[[diagram 2]]"), Some(2));
        assert_eq!(marker("  [[ Diagram   1 ]]  "), Some(1));
        assert_eq!(marker("[[diagram 0]]"), None);
        assert_eq!(marker("See [[diagram 1]] below"), None);
        assert_eq!(referenced(&["a\n[[diagram 2]]\nb", "[[diagram 1]]\n[[diagram 2]]"]), [1, 2]);
    }

    #[test]
    fn accepts_drawable_diagrams_and_rejects_the_rest() {
        let circle = json!({
            "kind": "geometry",
            "circle": {"centre": "O", "radius": 5},
            "points": [{"name": "A", "angle": 200}, {"name": "B", "angle": -20}, {"name": "C", "angle": 95}],
            "segments": [{"from": "A", "to": "C"}, {"from": "B", "to": "C"}],
            "angles": [{"at": "C", "from": "A", "to": "B", "label": "x"}]
        });
        assert!(validate(&circle).is_ok());
        let svg = crate::notes_pdf::render_diagram_svg(&circle).unwrap();
        assert!(svg.contains("<svg"));
        for kind in KINDS {
            assert!(validate(&json!({"kind": kind})).is_ok(), "{kind} should draw with defaults");
        }
        assert!(validate(&json!({"kind": "hologram"})).is_err());
        assert!(validate(&json!({"title": "no kind"})).is_err());
        assert!(validate(&json!({"kind": "bars", "categories": vec!["x"; 61]})).is_err());
    }
}
