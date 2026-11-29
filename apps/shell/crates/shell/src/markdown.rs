//! A small markdown renderer for the terminal: headings, bold, italics, inline code, fenced code
//! blocks, lists, quotes and rules, word-wrapped to a width. It is deliberately forgiving,
//! because it renders text that is still streaming in (an unclosed fence or `**` is shown as is).
//!
//! Colours are limited to ones that read on both light and dark terminals; emphasis uses
//! modifiers (bold, underline, dim) rather than white or black.

use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

type Seg = (String, Style);

fn code_style() -> Style {
    Style::default().fg(Color::Cyan)
}

/// Split inline markup into styled segments. A marker with no closing partner is literal text.
fn inline(text: &str, base: Style) -> Vec<Seg> {
    let chars: Vec<char> = text.chars().collect();
    let mut segs: Vec<Seg> = Vec::new();
    let mut buf = String::new();
    let (mut bold, mut italic) = (false, false);
    let style_now = |bold: bool, italic: bool| {
        let mut s = base;
        if bold {
            s = s.add_modifier(Modifier::BOLD);
        }
        if italic {
            s = s.add_modifier(Modifier::ITALIC);
        }
        s
    };
    let has_later = |from: usize, pat: &[char]| chars[from..].windows(pat.len()).any(|w| w == pat);
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '`' && has_later(i + 1, &['`']) {
            if !buf.is_empty() {
                segs.push((std::mem::take(&mut buf), style_now(bold, italic)));
            }
            let end = chars[i + 1..]
                .iter()
                .position(|&x| x == '`')
                .map_or(chars.len(), |p| i + 1 + p);
            let code: String = chars[i + 1..end].iter().collect();
            segs.push((code, code_style()));
            i = end + 1;
            continue;
        }
        if c == '*' && chars.get(i + 1) == Some(&'*') && (bold || has_later(i + 2, &['*', '*'])) {
            if !buf.is_empty() {
                segs.push((std::mem::take(&mut buf), style_now(bold, italic)));
            }
            bold = !bold;
            i += 2;
            continue;
        }
        let opens_italic = c == '*'
            && !italic
            && chars
                .get(i + 1)
                .is_some_and(|n| !n.is_whitespace() && *n != '*')
            && has_later(i + 1, &['*']);
        if opens_italic || (c == '*' && italic && chars.get(i + 1) != Some(&'*')) {
            if !buf.is_empty() {
                segs.push((std::mem::take(&mut buf), style_now(bold, italic)));
            }
            italic = !italic;
            i += 1;
            continue;
        }
        buf.push(c);
        i += 1;
    }
    if !buf.is_empty() {
        segs.push((buf, style_now(bold, italic)));
    }
    segs
}

/// Word-wrap styled segments. `first` and `rest` are the line prefixes (bullets, quote bars).
fn wrap(
    segs: &[Seg],
    width: usize,
    first: &str,
    rest: &str,
    prefix_style: Style,
) -> Vec<Line<'static>> {
    let width = width.max(8);
    let mut lines: Vec<Line<'static>> = Vec::new();
    let mut spans: Vec<Span<'static>> = vec![Span::styled(first.to_string(), prefix_style)];
    let mut cur = first.width();
    let mut content = false;
    let mut pending_space: Option<Style> = None;
    let mut newline = |spans: &mut Vec<Span<'static>>, cur: &mut usize, content: &mut bool| {
        lines.push(Line::from(std::mem::replace(
            spans,
            vec![Span::styled(rest.to_string(), prefix_style)],
        )));
        *cur = rest.width();
        *content = false;
    };
    for (text, style) in segs {
        let mut tokens: Vec<(bool, String)> = Vec::new();
        for ch in text.chars() {
            let is_space = ch.is_whitespace();
            match tokens.last_mut() {
                Some((sp, s)) if *sp == is_space => s.push(ch),
                _ => tokens.push((is_space, ch.to_string())),
            }
        }
        for (is_space, tok) in tokens {
            if is_space {
                if content {
                    pending_space = Some(*style);
                }
                continue;
            }
            let w = tok.width();
            let space = usize::from(pending_space.is_some() && content);
            if content && cur + space + w > width {
                newline(&mut spans, &mut cur, &mut content);
            } else if space == 1 {
                spans.push(Span::styled(
                    " ".to_string(),
                    pending_space.unwrap_or_default(),
                ));
                cur += 1;
            }
            pending_space = None;
            if cur + w > width {
                // A word longer than a whole line: break it by characters.
                let mut piece = String::new();
                let mut pw = 0;
                for ch in tok.chars() {
                    let cw = ch.width().unwrap_or(0);
                    if cur + pw + cw > width && !piece.is_empty() {
                        spans.push(Span::styled(std::mem::take(&mut piece), *style));
                        newline(&mut spans, &mut cur, &mut content);
                        pw = 0;
                    }
                    piece.push(ch);
                    pw += cw;
                }
                cur += pw;
                spans.push(Span::styled(piece, *style));
            } else {
                spans.push(Span::styled(tok, *style));
                cur += w;
            }
            content = true;
        }
    }
    if content || lines.is_empty() {
        lines.push(Line::from(spans));
    }
    lines
}

fn list_marker(line: &str) -> Option<(usize, String, &str)> {
    let indent = line.len() - line.trim_start().len();
    let t = line.trim_start();
    for b in ["- ", "* ", "+ "] {
        if let Some(rest) = t.strip_prefix(b) {
            return Some((indent, "• ".to_string(), rest));
        }
    }
    let digits = t.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && digits <= 3 {
        let after = &t[digits..];
        if let Some(rest) = after
            .strip_prefix(". ")
            .or_else(|| after.strip_prefix(") "))
        {
            return Some((indent, format!("{}. ", &t[..digits]), rest));
        }
    }
    None
}

fn is_rule(line: &str) -> bool {
    let t = line.trim();
    t.len() >= 3
        && ["-", "*", "_"]
            .iter()
            .any(|c| t.chars().all(|x| x.to_string() == *c))
}

fn push_blank(out: &mut Vec<Line<'static>>) {
    if out
        .last()
        .is_some_and(|l| !l.spans.iter().all(|s| s.content.trim().is_empty()))
    {
        out.push(Line::default());
    }
}

/// Render markdown to lines no wider than `width` columns.
pub fn render(md: &str, width: usize) -> Vec<Line<'static>> {
    let mut out: Vec<Line<'static>> = Vec::new();
    let mut para: Vec<String> = Vec::new();
    let mut in_code = false;
    let dim = Style::default().add_modifier(Modifier::DIM);

    let flush = |para: &mut Vec<String>, out: &mut Vec<Line<'static>>| {
        if para.is_empty() {
            return;
        }
        let text = para.join(" ");
        para.clear();
        out.extend(wrap(
            &inline(&text, Style::default()),
            width,
            "",
            "",
            Style::default(),
        ));
    };

    for raw in md.lines() {
        let line = raw.trim_end();
        if line.trim_start().starts_with("```") {
            flush(&mut para, &mut out);
            in_code = !in_code;
            continue;
        }
        if in_code {
            // Code keeps its own layout; only over-long lines are broken.
            let text = format!("  {line}");
            let mut cur = String::new();
            let mut w = 0;
            for ch in text.chars() {
                let cw = ch.width().unwrap_or(0);
                if w + cw > width.max(8) {
                    out.push(Line::from(Span::styled(
                        std::mem::take(&mut cur),
                        code_style(),
                    )));
                    w = 0;
                }
                cur.push(ch);
                w += cw;
            }
            out.push(Line::from(Span::styled(cur, code_style())));
            continue;
        }
        if line.trim().is_empty() {
            flush(&mut para, &mut out);
            push_blank(&mut out);
            continue;
        }
        let t = line.trim_start();
        let hashes = t.chars().take_while(|&c| c == '#').count();
        if (1..=6).contains(&hashes) && t[hashes..].starts_with(' ') {
            flush(&mut para, &mut out);
            push_blank(&mut out);
            let style = match hashes {
                1 => Style::default()
                    .fg(Color::Cyan)
                    .add_modifier(Modifier::BOLD | Modifier::UNDERLINED),
                2 => Style::default()
                    .fg(Color::Cyan)
                    .add_modifier(Modifier::BOLD),
                _ => Style::default().add_modifier(Modifier::BOLD),
            };
            out.extend(wrap(
                &inline(t[hashes..].trim(), style),
                width,
                "",
                "",
                style,
            ));
            continue;
        }
        if is_rule(line) {
            flush(&mut para, &mut out);
            out.push(Line::from(Span::styled(
                "─".repeat(width.clamp(3, 60)),
                dim,
            )));
            continue;
        }
        if let Some((indent, marker, rest)) = list_marker(line) {
            flush(&mut para, &mut out);
            let pad = " ".repeat(indent.min(8));
            let first = format!("{pad}{marker}");
            let cont = format!("{pad}{}", " ".repeat(marker.width()));
            out.extend(wrap(
                &inline(rest, Style::default()),
                width,
                &first,
                &cont,
                Style::default(),
            ));
            continue;
        }
        if let Some(rest) = t.strip_prefix('>') {
            flush(&mut para, &mut out);
            let style = dim;
            out.extend(wrap(
                &inline(rest.trim_start(), style),
                width,
                "│ ",
                "│ ",
                dim,
            ));
            continue;
        }
        para.push(t.to_string());
    }
    flush(&mut para, &mut out);
    while out
        .last()
        .is_some_and(|l| l.spans.iter().all(|s| s.content.trim().is_empty()))
    {
        out.pop();
    }
    out
}

/// Word-wrap plain text (no markdown interpretation), keeping explicit newlines.
pub fn wrap_plain(text: &str, width: usize) -> Vec<String> {
    text.split('\n')
        .flat_map(|l| {
            wrap(
                &[(l.to_string(), Style::default())],
                width,
                "",
                "",
                Style::default(),
            )
        })
        .map(|l| plain(&l))
        .collect()
}

/// Plain text of a rendered line, for tests and width checks.
pub fn plain(line: &Line<'_>) -> String {
    line.spans.iter().map(|s| s.content.as_ref()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(md: &str, w: usize) -> Vec<String> {
        render(md, w).iter().map(plain).collect()
    }

    #[test]
    fn headings_are_styled_and_separated() {
        let lines = render("intro\n# Title\ntext", 40);
        let plain: Vec<String> = lines.iter().map(self::plain).collect();
        assert_eq!(plain, vec!["intro", "", "Title", "text"]);
        let h = &lines[2].spans[1];
        assert!(h.style.add_modifier.contains(Modifier::BOLD));
    }

    #[test]
    fn bold_italic_and_inline_code() {
        let lines = render("a **bold** and *it* and `code` end", 80);
        let spans = &lines[0].spans;
        let find = |t: &str| spans.iter().find(|s| s.content == t).map(|s| s.style);
        assert!(find("bold").is_some_and(|s| s.add_modifier.contains(Modifier::BOLD)));
        assert!(find("it").is_some_and(|s| s.add_modifier.contains(Modifier::ITALIC)));
        assert_eq!(find("code"), Some(code_style()));
        assert_eq!(plain(&lines[0]), "a bold and it and code end");
    }

    #[test]
    fn unclosed_markers_stay_literal() {
        assert_eq!(texts("2 ** 3 and a * b", 80), vec!["2 ** 3 and a * b"]);
        assert_eq!(texts("half `open", 80), vec!["half `open"]);
    }

    #[test]
    fn code_blocks_keep_layout_and_drop_fences() {
        let t = texts("before\n```python\ndef f():\n    return 1\n```\nafter", 40);
        assert_eq!(t, vec!["before", "  def f():", "      return 1", "after"]);
    }

    #[test]
    fn unclosed_fence_renders_as_code() {
        assert_eq!(texts("```rust\nlet x = 1;", 40), vec!["  let x = 1;"]);
    }

    #[test]
    fn lists_wrap_with_hanging_indent() {
        let t = texts("- alpha beta gamma delta epsilon", 16);
        assert_eq!(t, vec!["• alpha beta", "  gamma delta", "  epsilon"]);
        assert_eq!(texts("1. one\n2. two", 20), vec!["1. one", "2. two"]);
    }

    #[test]
    fn paragraphs_wrap_within_width_and_break_long_words() {
        for l in texts(
            "the quick brown fox jumps over the lazy dog again and again",
            20,
        ) {
            assert!(l.width() <= 20, "{l:?}");
        }
        for l in texts(&"x".repeat(50), 20) {
            assert!(l.width() <= 20, "{l:?}");
        }
    }

    #[test]
    fn quotes_and_rules() {
        assert_eq!(texts("> careful", 20), vec!["│ careful"]);
        assert!(texts("---", 20)[0].starts_with('─'));
    }
}
