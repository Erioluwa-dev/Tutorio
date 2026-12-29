use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{OffsetDateTime, macros::format_description};
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration as TypstDuration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;
use typst_svg::SvgOptions;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Formula {
    pub latex: String,
    pub meaning: String,
}

#[derive(Clone, Debug)]
pub struct NoteSection {
    pub title: String,
    pub summary: String,
    pub body: String,
    pub formulas: Vec<Formula>,
    pub example: String,
    pub practice: &'static str,
    /// Hand-drawn diagrams placed with `[[diagram N]]` lines in the body or example.
    pub diagrams: Vec<Value>,
}

/// The hand-drawn diagram library, served to Typst as `/diagram.typ`.
const DIAGRAM_LIB: &str = include_str!("diagram.typ");

/// Patrick Hand (SIL Open Font License 1.1, see ui/fonts/PatrickHand-OFL.txt), used for worked examples.
const HANDWRITING_FONT: &[u8] = include_bytes!("../../ui/fonts/PatrickHand-Regular.ttf");

struct FontStore {
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
}

static FONTS: LazyLock<FontStore> = LazyLock::new(|| {
    let fonts: Vec<Font> = typst_assets::fonts()
        .chain([HANDWRITING_FONT])
        .flat_map(|data| Font::iter(Bytes::new(data)))
        .collect();
    let book = LazyHash::new(FontBook::from_fonts(&fonts));
    FontStore { book, fonts }
});

static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(|| LazyHash::new(Library::default()));

const NOTES_TEMPLATE: &str = r##"// Tutorio study notes template.
#import "@preview/cmarker:0.1.10"
#import "@preview/mitex:0.2.7": mitex

#import "diagram.typ": diagram
#let data = json("notes.json")
#let ink = rgb("#0d0d0d")
#let accent = rgb("#0d0d0d")
#let soft = rgb("#f4f4f4")
#let warm = rgb("#f7f7f7")
#let warm-edge = rgb("#5d5d5d")
#let muted = rgb("#5d5d5d")
#let pen = rgb("#262626")
#let hand = ("Patrick Hand", "Libertinus Serif", "New Computer Modern")
#let squared-paper = tiling(size: (14pt, 14pt))[
  #place(rect(width: 14pt, height: 14pt, fill: rgb("#ffffff")))
  #place(line(start: (0pt, 0pt), end: (14pt, 0pt), stroke: 0.4pt + rgb("#e8e8e8")))
  #place(line(start: (0pt, 0pt), end: (0pt, 14pt), stroke: 0.4pt + rgb("#e8e8e8")))
]

#let md(content, use-math: true) = cmarker.render(
  content,
  math: if use-math { mitex } else { none },
  raw-typst: false,
  set-document-title: false,
  h1-level: 2,
  html: (:),
)

#set document(title: data.course + " · " + data.kind, author: "Tutorio")
#set page(
  paper: "a4",
  margin: (x: 2.2cm, top: 2.4cm, bottom: 2.2cm),
  header: context {
    if counter(page).get().first() > 1 [
      #set text(8.5pt, fill: muted)
      #data.course #h(1fr) #data.kind
      #v(-0.6em)
      #line(length: 100%, stroke: 0.4pt + rgb("#e5e5e5"))
    ]
  },
  footer: context [
    #set text(8.5pt, fill: muted)
    Tutorio #h(1fr) #counter(page).display("1 / 1", both: true)
  ],
)
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 11.5pt, fill: ink, lang: "en")
#set par(justify: false, leading: 0.72em, spacing: 1.1em)
#show math.equation: set text(font: "New Computer Modern Math")
#show math.equation.where(block: true): set block(spacing: 1.1em)
#show heading: set text(font: "Libertinus Serif", fill: accent)
#show heading: set block(above: 1.45em, below: 0.75em)
#show heading.where(level: 1, outlined: true): it => {
  if data.concepts.len() > 1 { pagebreak(weak: true) }
  set text(22pt)
  block(below: 0.9em, it)
}
#show heading.where(level: 2): set text(15pt)
#show heading.where(level: 3): set text(13pt)
#show heading.where(level: 4): set text(11.5pt, style: "italic")
#show quote.where(block: true): it => block(
  width: 100%,
  inset: (left: 12pt, y: 6pt),
  stroke: (left: 2pt + rgb("#a3a3a3")),
  text(fill: rgb("#0d0d0d"), style: "italic", it.body),
)
#show raw: set text(font: "DejaVu Sans Mono", size: 9.5pt)
#show raw.where(block: true): it => block(
  fill: rgb("#f4f4f4"),
  inset: 10pt,
  radius: 4pt,
  width: 100%,
  it,
)
#set table(stroke: 0.5pt + rgb("#e5e5e5"), inset: 7pt)
#show table.cell.where(y: 0): set text(weight: "bold")
#set list(indent: 0.6em)
#set enum(indent: 0.6em)

#let panel(title, body, fill: soft, edge: accent) = block(
  width: 100%,
  fill: fill,
  inset: (x: 12pt, y: 10pt),
  radius: 5pt,
  stroke: (left: 3pt + edge),
  breakable: true,
  spacing: 1.2em,
)[
  #text(size: 9.5pt, weight: "bold", fill: edge, tracking: 0.06em, upper(title))
  #v(0.25em)
  #body
]

// Worked examples look like neat working on squared paper: a handwritten pen line for every move,
// a red margin, underlined step headings and highlighter for key results. Equations stay typeset.
#let notebook(body) = block(
  width: 100%,
  fill: squared-paper,
  inset: (left: 20pt, right: 14pt, y: 12pt),
  radius: 3pt,
  stroke: (left: 1.4pt + rgb("#a3a3a3"), rest: 0.5pt + rgb("#e8e8e8")),
  breakable: true,
  spacing: 1.2em,
)[
  #set text(font: hand, size: 13.5pt, fill: pen)
  #set par(leading: 0.8em)
  #set heading(outlined: false)
  #show heading: it => block(above: 1.1em, below: 0.55em, text(
    font: hand, size: 15pt, weight: "regular", style: "normal", fill: pen,
    underline(stroke: 1pt + pen, offset: 3pt, it.body),
  ))
  #show strong: it => highlight(fill: rgb("#e0e0e0"), top-edge: 0.9em, it.body)
  #show math.equation: set text(fill: pen)
  #text(17pt, underline(stroke: 1.2pt + pen, offset: 3.5pt)[Worked example])
  #v(0.3em)
  #body
]

#if data.concepts.len() > 1 { v(2.6cm) }
#box(fill: accent, radius: 5pt, inset: (x: 10pt, y: 5pt), text(15pt, fill: rgb("#ffffff"), weight: "bold", "Tutorio"))
#h(0.65em)
#text(9pt, fill: accent, tracking: 0.1em, weight: "bold", upper(data.kind))
#v(0.3em)
#text(size: 26pt, fill: accent, weight: "bold", data.course)
#v(0.25em)
#text(10pt, fill: muted, data.generated)
#v(0.6em)
#line(length: 100%, stroke: 0.6pt + rgb("#e5e5e5"))
#if data.concepts.len() > 1 {
  v(1em)
  outline(title: text(13pt)[Contents], depth: 1, indent: auto)
}

// A note's text with its diagrams drawn where the tutor placed them.
#let parts(list) = for part in list {
  if "diagram" in part { block(width: 100%, spacing: 1.2em, align(center, diagram(part.diagram))) } else { md(part.md, use-math: part.math) }
}

#for concept in data.concepts [
  = #concept.title
  #panel("In short", md(concept.summary, use-math: concept.summary_math))
  #link(concept.video_search)[Find video explanations on YouTube]
  #if concept.body_parts.len() > 0 {
    parts(concept.body_parts)
  }
  #if concept.formulas.len() > 0 {
    panel("Key formulas", {
      for f in concept.formulas {
        block(width: 100%, breakable: false, spacing: 0.95em)[
          #if f.valid_math {
            align(center, mitex(f.latex, block: true))
          } else {
            align(center, raw(f.latex))
          }
          #if f.meaning != "" {
            align(center, text(10pt, fill: muted, md(f.meaning, use-math: f.meaning_math)))
          }
        ]
      }
    })
  }
  #if concept.example != "" {
    notebook(parts(concept.example_parts))
  }
  #if concept.deeper_parts.len() > 0 {
    heading(level: 2)[Go deeper]
    text(10pt, fill: muted)[Optional extension material for when the core ideas feel solid.]
    parts(concept.deeper_parts)
  }
  #if concept.example != "" and concept.practice != "" {
    heading(level: 2)[Class exercise]
    concept.practice
  }
]
"##;

fn embedded_package_file(pkg: &str, vpath: &str) -> Option<&'static [u8]> {
    match (pkg, vpath) {
        ("@preview/cmarker:0.1.10", "/typst.toml") => Some(include_bytes!(
            "../typst-packages/cmarker-0.1.10/typst.toml"
        )),
        ("@preview/cmarker:0.1.10", "/lib.typ") => {
            Some(include_bytes!("../typst-packages/cmarker-0.1.10/lib.typ"))
        }
        ("@preview/cmarker:0.1.10", "/plugin.wasm") => Some(include_bytes!(
            "../typst-packages/cmarker-0.1.10/plugin.wasm"
        )),
        ("@preview/mitex:0.2.7", "/typst.toml") => {
            Some(include_bytes!("../typst-packages/mitex-0.2.7/typst.toml"))
        }
        ("@preview/mitex:0.2.7", "/lib.typ") => {
            Some(include_bytes!("../typst-packages/mitex-0.2.7/lib.typ"))
        }
        ("@preview/mitex:0.2.7", "/mitex.typ") => {
            Some(include_bytes!("../typst-packages/mitex-0.2.7/mitex.typ"))
        }
        ("@preview/mitex:0.2.7", "/mitex.wasm") => {
            Some(include_bytes!("../typst-packages/mitex-0.2.7/mitex.wasm"))
        }
        ("@preview/mitex:0.2.7", "/specs/mod.typ") => Some(include_bytes!(
            "../typst-packages/mitex-0.2.7/specs/mod.typ"
        )),
        ("@preview/mitex:0.2.7", "/specs/prelude.typ") => Some(include_bytes!(
            "../typst-packages/mitex-0.2.7/specs/prelude.typ"
        )),
        ("@preview/mitex:0.2.7", "/specs/latex/standard.typ") => Some(include_bytes!(
            "../typst-packages/mitex-0.2.7/specs/latex/standard.typ"
        )),
        _ => None,
    }
}

struct MemoryWorld {
    main_id: FileId,
    main_source: Source,
    notes_json: Bytes,
}

impl MemoryWorld {
    fn new(main_text: String, notes_json: Vec<u8>) -> Self {
        let main_id = RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new("/main.typ").expect("valid virtual path"),
        )
        .intern();
        let main_source = Source::new(main_id, main_text);
        Self {
            main_id,
            main_source,
            notes_json: Bytes::new(notes_json),
        }
    }

    fn resolve_bytes(&self, id: FileId) -> FileResult<Bytes> {
        let vpath = id.vpath().get_with_slash();
        match id.root() {
            VirtualRoot::Project => match vpath {
                "/main.typ" => Ok(Bytes::from_string(self.main_source.text().to_owned())),
                "/notes.json" => Ok(self.notes_json.clone()),
                "/diagram.typ" => Ok(Bytes::from_string(DIAGRAM_LIB.to_owned())),
                _ => Err(FileError::NotFound(PathBuf::from(vpath))),
            },
            VirtualRoot::Package(spec) => embedded_package_file(&spec.to_string(), vpath)
                .map(Bytes::new)
                .ok_or_else(|| FileError::NotFound(PathBuf::from(vpath))),
        }
    }
}

impl World for MemoryWorld {
    fn library(&self) -> &LazyHash<Library> {
        &LIBRARY
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &FONTS.book
    }

    fn main(&self) -> FileId {
        self.main_id
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main_id {
            return Ok(self.main_source.clone());
        }
        let bytes = self.resolve_bytes(id)?;
        let text = std::str::from_utf8(bytes.as_slice()).map_err(|_| FileError::InvalidUtf8)?;
        Ok(Source::new(id, text.to_owned()))
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        self.resolve_bytes(id)
    }

    fn font(&self, index: usize) -> Option<Font> {
        FONTS.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<TypstDuration>) -> Option<Datetime> {
        let now = OffsetDateTime::now_utc();
        Datetime::from_ymd(now.year(), now.month() as u8, now.day())
    }
}

fn strip_outer_math_delimiters(latex: &str) -> &str {
    let s = latex.trim();
    if let Some(inner) = s.strip_prefix("$$").and_then(|r| r.strip_suffix("$$")) {
        return inner.trim();
    }
    if let Some(inner) = s.strip_prefix("\\[").and_then(|r| r.strip_suffix("\\]")) {
        return inner.trim();
    }
    if let Some(inner) = s.strip_prefix('$').and_then(|r| r.strip_suffix('$'))
        && !inner.contains('$')
    {
        return inner.trim();
    }
    s
}

/// Renders a LaTeX math expression into a crisp inline SVG picture using Typst + MiTeX.
/// Returns `None` if the expression uses unsupported macros so callers can fall back gracefully.
pub fn render_formula_svg(latex: &str) -> Option<String> {
    render_math_svg(latex, "#111827")
}

/// Display-math lines (`$$...$$`) in a note body, keyed by their trimmed LaTeX.
pub fn body_math(markdown: &str) -> Vec<(String, String)> {
    display_math_svgs(markdown, "#0d0d0d", 80)
}

/// Display-math lines (`$$...$$`) in a worked example, keyed by their trimmed LaTeX as the UI splits them.
pub fn working_math(markdown: &str) -> Vec<(String, String)> {
    display_math_svgs(markdown, "#262626", 60)
}

/// Inline math (`$...$`) in a note body, rendered as compact inline SVGs.
pub fn inline_math(markdown: &str) -> Vec<(String, String)> {
    inline_math_svgs(markdown, "#0d0d0d", 120)
}

/// Inline math (`$...$`) in a worked example, rendered in pen blue as a fallback for complex expressions.
pub fn inline_math_pen(markdown: &str) -> Vec<(String, String)> {
    inline_math_svgs(markdown, "#262626", 80)
}

fn display_math_svgs(markdown: &str, ink: &'static str, limit: usize) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    markdown
        .split("$$")
        .skip(1)
        .step_by(2)
        .map(str::trim)
        .filter(|latex| !latex.is_empty() && seen.insert(*latex))
        .take(limit)
        .filter_map(|latex| render_math_svg(latex, ink).map(|svg| (latex.to_owned(), svg)))
        .collect()
}

fn inline_math_svgs(markdown: &str, ink: &'static str, limit: usize) -> Vec<(String, String)> {
    let mut seen = std::collections::HashSet::new();
    let mut results = Vec::new();
    let without_display: String = markdown
        .split("$$")
        .enumerate()
        .filter_map(|(index, part)| (index % 2 == 0).then_some(part))
        .collect::<Vec<_>>()
        .join("\n");
    let mut in_fence = false;
    for line in without_display.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        for token in extract_inline_math_tokens(line) {
            if seen.insert(token.clone()) {
                if let Some(svg) = render_inline_math_svg(&token, ink) {
                    results.push((token, svg));
                    if results.len() >= limit {
                        return results;
                    }
                }
            }
        }
    }
    results
}

fn extract_inline_math_tokens(line: &str) -> Vec<String> {
    let bytes = line.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    let mut in_code = false;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            in_code = !in_code;
            i += 1;
            continue;
        }
        if !in_code && bytes[i] == b'$' {
            let start = i + 1;
            if start < bytes.len() && !bytes[start].is_ascii_whitespace() && bytes[start] != b'$' {
                let mut end = start;
                while end < bytes.len() && bytes[end] != b'$' {
                    end += 1;
                }
                if end < bytes.len()
                    && !bytes[end - 1].is_ascii_whitespace()
                    && bytes.get(end + 1).is_none_or(|next| !next.is_ascii_digit())
                {
                    if let Some(slice) = line.get(start..end) {
                        let trimmed = slice.trim();
                        if !trimmed.is_empty() {
                            tokens.push(trimmed.to_owned());
                        }
                    }
                    i = end + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    tokens
}

static MATH_SVGS: LazyLock<Mutex<HashMap<(String, &'static str, bool), Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn render_math_svg(latex: &str, ink: &'static str) -> Option<String> {
    render_math_svg_mode(latex, ink, true)
}

pub(crate) fn render_inline_math_svg(latex: &str, ink: &'static str) -> Option<String> {
    render_math_svg_mode(latex, ink, false)
}

fn render_math_svg_mode(latex: &str, ink: &'static str, block: bool) -> Option<String> {
    let cleaned = strip_outer_math_delimiters(latex);
    if cleaned.is_empty() || cleaned.len() > 800 {
        return None;
    }
    let key = (cleaned.to_owned(), ink, block);
    if let Some(hit) = MATH_SVGS.lock().ok().and_then(|cache| cache.get(&key).cloned()) {
        return hit;
    }
    let svg = typeset_math_svg(cleaned, ink, block);
    if let Ok(mut cache) = MATH_SVGS.lock() {
        if cache.len() >= 4096 {
            cache.clear();
        }
        cache.insert(key, svg.clone());
    }
    svg
}

fn typeset_math_svg(cleaned: &str, ink: &str, block: bool) -> Option<String> {
    let payload = serde_json::to_vec(&json!({ "latex": cleaned, "ink": ink, "block": block })).ok()?;
    let snippet = r##"
#import "@preview/mitex:0.2.7": mitex
#let data = json("notes.json")
#set page(width: auto, height: auto, margin: if data.block { (x: 6pt, y: 5pt) } else { (x: 1.5pt, y: 1.5pt) }, fill: none)
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: if data.block { 13pt } else { 11.5pt }, fill: rgb(data.ink))
#show math.equation: set text(font: "New Computer Modern Math")
// A formula in a sentence keeps its full height, with equal space around the middle of the text line.
#if data.block { mitex(data.latex) } else {
  let formula(bottom) = { set text(top-edge: "bounds", bottom-edge: bottom); box(mitex(data.latex, block: false)) }
  context {
    let up = measure(formula("baseline")).height
    let down = measure(formula("bounds")).height - up
    let middle = 2.8pt
    let half = calc.max(up - middle, down + middle)
    pad(top: half - up + middle, bottom: half - down - middle, formula("bounds"))
  }
}
"##
    .to_owned();
    let world = MemoryWorld::new(snippet, payload);
    let document: PagedDocument = typst::compile(&world).output.ok()?;
    let page = document.pages().first()?;
    Some(typst_svg::svg(page, &SvgOptions::default()))
}

static DIAGRAM_SVGS: LazyLock<Mutex<HashMap<String, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Draws one hand-drawn diagram as SVG for the app. `None` when the description cannot be drawn.
pub fn render_diagram_svg(spec: &Value) -> Option<String> {
    let key = serde_json::to_string(spec).ok()?;
    if let Some(hit) = DIAGRAM_SVGS.lock().ok().and_then(|cache| cache.get(&key).cloned()) {
        return hit;
    }
    let svg = typeset_diagram_svg(&key);
    if let Ok(mut cache) = DIAGRAM_SVGS.lock() {
        if cache.len() >= 512 {
            cache.clear();
        }
        cache.insert(key, svg.clone());
    }
    svg
}

fn typeset_diagram_svg(spec_json: &str) -> Option<String> {
    let payload = format!("{{\"spec\":{spec_json}}}").into_bytes();
    let snippet = r##"
#import "diagram.typ": diagram
#let data = json("notes.json")
#set page(width: auto, height: auto, margin: 4pt, fill: none)
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 12pt)
#show math.equation: set text(font: "New Computer Modern Math")
#diagram(data.spec)
"##
    .to_owned();
    let world = MemoryWorld::new(snippet, payload);
    let document: PagedDocument = typst::compile(&world).output.ok()?;
    let page = document.pages().first()?;
    Some(typst_svg::svg(page, &SvgOptions::default()))
}

/// Splits Markdown around `[[diagram N]]` lines into text and diagram parts for the PDF template,
/// then appends any diagrams listed in `extra` (ones the tutor never placed).
fn note_parts(markdown: &str, diagrams: &[Value], extra: &[usize]) -> Vec<Value> {
    let mut parts = Vec::new();
    let mut text = String::new();
    let flush = |text: &mut String, parts: &mut Vec<Value>| {
        if !text.trim().is_empty() {
            parts.push(json!({ "md": text.as_str(), "math": can_render_markdown_with_math(text) }));
        }
        text.clear();
    };
    for line in markdown.lines() {
        match crate::diagram::marker(line).and_then(|n| diagrams.get(n - 1)) {
            Some(spec) => {
                flush(&mut text, &mut parts);
                parts.push(json!({ "diagram": spec }));
            }
            None if crate::diagram::marker(line).is_some() => {}
            None => {
                text.push_str(line);
                text.push('\n');
            }
        }
    }
    flush(&mut text, &mut parts);
    parts.extend(extra.iter().filter_map(|n| diagrams.get(n - 1)).map(|spec| json!({ "diagram": spec })));
    parts
}

fn can_render_markdown_with_math(markdown: &str) -> bool {
    if !markdown.contains('$') {
        return true;
    }
    let Ok(payload) = serde_json::to_vec(&json!({ "md": markdown })) else {
        return false;
    };
    let snippet = r##"
#import "@preview/cmarker:0.1.10"
#import "@preview/mitex:0.2.7": mitex
#let data = json("notes.json")
#set page(width: 420pt, height: auto, margin: 8pt)
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 11pt)
#show math.equation: set text(font: "New Computer Modern Math")
#cmarker.render(data.md, math: mitex, raw-typst: false, set-document-title: false, html: (:))
"##
    .to_owned();
    let world = MemoryWorld::new(snippet, payload);
    typst::compile::<PagedDocument>(&world).output.is_ok()
}

pub fn render_notes_pdf(course_title: &str, sections: &[NoteSection]) -> Result<Vec<u8>, String> {
    render_study_pdf(course_title, sections, false)
}

fn typeset_study(
    course_title: &str,
    sections: &[NoteSection],
    concept_guide: bool,
) -> Result<PagedDocument, String> {
    if sections.is_empty() {
        return Err("Add or generate concept notes before exporting a PDF.".into());
    }
    let generated = OffsetDateTime::now_utc()
        .format(format_description!(
            "Generated [day padding:none] [month repr:long] [year]"
        ))
        .unwrap_or_else(|_| "Study notes".into());

    let prepared: Vec<_> = sections
        .iter()
        .map(|section| {
            let formulas: Vec<_> = section
                .formulas
                .iter()
                .map(|f| {
                    let clean = strip_outer_math_delimiters(&f.latex).to_owned();
                    let valid_math = render_formula_svg(&clean).is_some();
                    let meaning_math = can_render_markdown_with_math(&f.meaning);
                    json!({
                        "latex": clean,
                        "valid_math": valid_math,
                        "meaning": f.meaning,
                        "meaning_math": meaning_math,
                    })
                })
                .collect();
            let placed = crate::diagram::referenced(&[section.body.as_str(), section.example.as_str()]);
            let unplaced: Vec<usize> = (1..=section.diagrams.len()).filter(|n| !placed.contains(n)).collect();
            let (core, deeper) = crate::study::split_go_deeper(&section.body);
            json!({
                "title": section.title,
                "video_search": video_search_url(&section.title),
                "summary": section.summary,
                "summary_math": can_render_markdown_with_math(&section.summary),
                "body_parts": note_parts(core, &section.diagrams, &unplaced),
                "deeper_parts": note_parts(deeper, &section.diagrams, &[]),
                "formulas": formulas,
                "example": section.example,
                "practice": section.practice,
                "example_parts": note_parts(&section.example, &section.diagrams, &[]),
            })
        })
        .collect();

    let data = serde_json::to_vec(&json!({
        "course": if course_title.trim().is_empty() { "Tutorio Course" } else { course_title.trim() },
        "generated": generated,
        "kind": if concept_guide { "Concept guide" } else { "Study notes" },
        "concepts": prepared,
    }))
    .map_err(|_| "Could not serialize study notes for PDF layout.".to_owned())?;

    let world = MemoryWorld::new(NOTES_TEMPLATE.to_owned(), data);
    typst::compile(&world)
        .output
        .map_err(|_| "Tutorio could not typeset the study notes into a PDF.".to_owned())
}

pub fn render_study_pdf(
    course_title: &str,
    sections: &[NoteSection],
    concept_guide: bool,
) -> Result<Vec<u8>, String> {
    let document = typeset_study(course_title, sections, concept_guide)?;
    typst_pdf::pdf(&document, &PdfOptions::default())
        .map_err(|_| "Tutorio could not write the PDF document.".to_owned())
}

pub fn safe_filename_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || matches!(ch, ' ' | '-' | '_') {
                ch
            } else {
                ' '
            }
        })
        .collect();
    let squashed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = squashed.trim();
    if trimmed.is_empty() {
        "Tutorio Study Notes".into()
    } else {
        trimmed.chars().take(60).collect()
    }
}

pub fn save_to_downloads(course_title: &str, pdf_bytes: &[u8]) -> Result<PathBuf, String> {
    let downloads = dirs::download_dir()
        .or_else(dirs::document_dir)
        .ok_or_else(|| "Could not locate your Downloads folder.".to_owned())?;
    std::fs::create_dir_all(&downloads)
        .map_err(|_| "Could not access your Downloads folder.".to_owned())?;
    let stem = safe_filename_stem(course_title);
    let mut candidate = downloads.join(format!("{stem} - Study Notes.pdf"));
    let mut counter = 2u32;
    while candidate.exists() && counter <= 200 {
        candidate = downloads.join(format!("{stem} - Study Notes ({counter}).pdf"));
        counter += 1;
    }
    std::fs::write(&candidate, pdf_bytes)
        .map_err(|_| "Tutorio could not save the PDF to your Downloads folder.".to_owned())?;
    Ok(candidate)
}

pub fn video_search_url(topic: &str) -> String {
    use std::fmt::Write as _;
    let mut url = String::from("https://www.youtube.com/results?search_query=");
    for byte in topic.trim().as_bytes().iter().copied() {
        if byte.is_ascii_alphanumeric() {
            url.push(char::from(byte));
        } else {
            let _ = write!(url, "%{byte:02X}");
        }
    }
    url.push_str("+explained+worked+example");
    url
}

pub fn open_in_viewer(path: &Path) -> Result<(), String> {
    open_with_default_app(path.as_os_str())
        .map_err(|_| "Tutorio saved the PDF, but could not open your default PDF viewer.".into())
}

/// Hands the target straight to Windows, so an `&` in a link is never read as a command.
#[cfg(target_os = "windows")]
pub fn open_with_default_app(target: &std::ffi::OsStr) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> *mut std::ffi::c_void;
    }
    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let file: Vec<u16> = target.encode_wide().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as isize <= 32 {
        Err(std::io::Error::other("ShellExecuteW could not open the target"))
    } else {
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
pub fn open_with_default_app(target: &std::ffi::OsStr) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg(target);
        cmd
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut cmd = std::process::Command::new("xdg-open");
        cmd.arg(target);
        cmd
    };

    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentence_maths_keeps_its_full_height() {
        let height = |latex: &str| -> f64 {
            let svg = render_inline_math_svg(latex, "#111827").unwrap();
            let view = svg.split("viewBox=\"").nth(1).unwrap().split('"').next().unwrap();
            view.split(' ').nth(3).unwrap().parse().unwrap()
        };
        let letter = height("x");
        assert!(height(r"\frac{d}{dx}") > letter * 1.8);
        assert!(height(r"\int x\,dx") > letter * 1.4);
    }

    #[test]
    fn renders_formula_svg_and_publication_pdf_offline() {
        let svg = render_formula_svg(r"\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i")
            .expect("formula SVG should render");
        assert!(svg.contains("<svg"));

        let sections = vec![
            NoteSection {
                title: "Confidence intervals".into(),
                summary: "An interval estimate $\\bar{x} \\pm t^* \\frac{s}{\\sqrt{n}}$ quantifies sampling uncertainty.".into(),
                body: "## Core idea\n\nLarger samples shrink the standard error $\\mathrm{SE} = s / \\sqrt{n}$.\n\n| Confidence | Multiplier $z^*$ |\n|---|---|\n| 90% | 1.645 |\n| 95% | 1.960 |".into(),
                formulas: vec![
                    Formula {
                        latex: r"\bar{x} \pm z^* \frac{\sigma}{\sqrt{n}}".into(),
                        meaning: "Confidence interval for a population mean".into(),
                    },
                    Formula {
                        latex: r"\notarealmacro{{{".into(),
                        meaning: "Graceful fallback when LaTeX is malformed".into(),
                    },
                ],
                example: "[[diagram 2]]\n\n## Step 1: Write the rule\n\nFor $\\bar{x} = 7.1$, $s = 1.5$, $n = 100$:\n\n$$\\bar{x} \\pm 1.96 \\frac{s}{\\sqrt{n}}$$\n\n### Step 2: Substitute\n\n$$7.1 \\pm 1.96 \\times 0.15$$\n\nSo the interval is **[6.81, 7.39]**.".into(),
                practice: "",
                diagrams: vec![
                    json!({"kind": "graph", "x_label": "t (s)", "y_label": "v (m/s)", "series": [{"points": [[0, 0], [4, 20], [8, 20]]}], "shade": {"series": 0, "from": 0, "to": 4, "label": "distance"}}),
                    json!({"kind": "geometry", "circle": {"centre": "O", "radius": 5}, "points": [{"name": "A", "angle": 200}, {"name": "B", "angle": -20}], "segments": [{"from": "A", "to": "B", "label": "chord"}]}),
                ],
            },
        ];

        let pdf = render_notes_pdf("Introductory Statistics", &sections)
            .expect("study notes PDF should compile");
        assert!(pdf.starts_with(b"%PDF-"));
        assert!(pdf.len() > 5_000);
    }

    /// A note at every authoring limit (2,500 words, 6 formulas, 4 diagrams) must fit in 12 pages.
    #[test]
    fn note_at_the_limits_fits_in_twelve_pages() {
        let paragraph = |n: usize| "A free puck keeps its velocity because no net force acts on it here. ".repeat(n);
        let mut body = String::new();
        for (index, heading) in ["The law", "According to whom", "Inertial frames", "Not just F = 0"].iter().enumerate() {
            body += &format!("## {heading}\n\n{}\n\n$$a' = a - \\frac{{dV}}{{dt}}$$\n\n{}\n\n[[diagram {}]]\n\n", paragraph(14), paragraph(14), index + 1);
        }
        body += "## Common Misconceptions\n\n| Wrong idea | What happens | Counter-example |\n|---|---|---|\n";
        for _ in 0..5 {
            body += "| Motion needs a force | Force changes motion | A coasting probe keeps going |\n";
        }
        body += &format!("\n## Go deeper\n\n{}\n\n{}\n", paragraph(14), paragraph(14));
        let mut example = String::new();
        for number in 1..=2 {
            example += &format!("### Worked Example {number}: A puck seen from a cart\n\nGiven and find.\n\n");
            for _ in 0..8 {
                example += "Subtract the cart's position from the puck's:\n\n$$x'' = 3.0 t - 1.0 t^2$$\n\n";
            }
            example += &format!("{}\n\nSo **a'' = -2.0 m/s^2**.\n\n", paragraph(6));
        }
        let summary = paragraph(4);
        let words = crate::study::note_words(&summary) + crate::study::note_words(&body) + crate::study::note_words(&example);
        assert!((2_300..=crate::study::NOTE_WORD_LIMIT).contains(&words), "sample has {words} words");

        let graph = json!({"kind": "graph", "x_label": "t (s)", "y_label": "x (m)", "series": [{"points": [[0, 0], [1.5, 2.25], [3, 0]]}]});
        let geometry = json!({"kind": "geometry", "circle": {"centre": "O", "radius": 5}, "points": [{"name": "A", "angle": 200}, {"name": "B", "angle": -20}], "segments": [{"from": "A", "to": "B", "label": "path"}]});
        let section = NoteSection {
            title: "Newton's First Law and Inertial Frames".into(),
            summary,
            body,
            formulas: (0..crate::study::NOTE_FORMULA_LIMIT)
                .map(|_| Formula {
                    latex: r"\vec{a}' = \vec{a} - \frac{d\vec{V}}{dt}".into(),
                    meaning: "Acceleration seen from a frame moving with velocity V; constant V leaves it unchanged.".into(),
                })
                .collect(),
            example,
            practice: "",
            diagrams: vec![graph.clone(), geometry.clone(), graph, geometry],
        };
        assert_eq!(section.diagrams.len(), crate::study::NOTE_DIAGRAM_LIMIT);
        let pages = typeset_study("Mechanics", &[section], true).expect("note should typeset").pages().len();
        assert!(pages <= 12, "a note at the limits took {pages} pages");
        eprintln!("note at the limits: {words} words, {pages} pages");
    }

    #[test]
    fn worked_example_lines_render_as_pen_math() {
        let example = "Given $n = 4$.\n\n$$\\sqrt{n} = 2$$\n\nAgain:\n\n$$ \\sqrt{n} = 2 $$\n\n$$\\notarealmacro{{{$$";
        let lines = working_math(example);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].0, r"\sqrt{n} = 2");
        assert!(lines[0].1.contains("<svg"));
        assert!(lines[0].1.contains("#262626"));
        assert!(working_math("No display maths here, just $x$.").is_empty());

        let prose = "For force $\\vec{F} = m\\vec{a}$ costing $5 to $10, kinetic energy is $K = \\frac{1}{2}mv^2$, not `$raw$`, with:\n\n$$\\sum F_x = m a_x$$";
        let display = body_math(prose);
        assert_eq!(display.len(), 1);
        assert_eq!(display[0].0, r"\sum F_x = m a_x");
        let inlines = inline_math(prose);
        assert_eq!(inlines.len(), 2);
        assert_eq!(inlines[0].0, r"\vec{F} = m\vec{a}");
        assert_eq!(inlines[1].0, r"K = \frac{1}{2}mv^2");
        assert!(inlines[0].1.contains("<svg"));
    }
}
