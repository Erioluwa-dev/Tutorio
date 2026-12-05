// Tutorio hand-drawn diagrams.
//
// The tutor describes a diagram as data (a `kind` and a few fields); this library works out the exact
// geometry and draws it like a careful student's pen sketch: slightly wobbly blue lines, open arrowheads,
// hatched shading and Patrick Hand labels. Every field is optional apart from `kind`, so a partial
// description still draws something sensible. Coordinates are in points; y grows downwards on the canvas.

#import "@preview/mitex:0.2.7": mitext

#let pen = rgb("#1d3f8f")
#let pen-light = rgb("#1d3f8f").transparentize(55%)
#let hand = ("Patrick Hand", "Libertinus Serif", "New Computer Modern")

#let ink(w: 1.1, dash: none, paint: pen) = (paint: paint, thickness: w * 1pt, cap: "round", join: "round", dash: dash)
#let hatch = tiling(size: (6pt, 6pt))[
  #place(line(start: (0pt, 6pt), end: (6pt, 0pt), stroke: 0.6pt + pen-light))
]

// ---------------------------------------------------------------------------------------------------------
// Small helpers

#let num(v, default) = if type(v) == int or type(v) == float { float(v) } else { default }
#let field(spec, key, default) = if type(spec) == dictionary { spec.at(key, default: default) } else { default }
#let list-of(v) = if type(v) == array { v } else { () }
#let text-of(v) = if v == none { "" } else { str(v) }
#let pair(v, default) = if type(v) == array and v.len() >= 2 { (num(v.at(0), default.at(0)), num(v.at(1), default.at(1))) } else { default }

// Deterministic "random" in [0, 1) so the same diagram always looks the same.
#let rnd(seed) = {
  let v = calc.sin(seed * 12.9898 + 78.233) * 43758.5453
  v - calc.floor(v)
}

#let P(p) = (p.at(0) * 1pt, p.at(1) * 1pt)
#let add(a, b) = (a.at(0) + b.at(0), a.at(1) + b.at(1))
#let sub(a, b) = (a.at(0) - b.at(0), a.at(1) - b.at(1))
#let mul(a, k) = (a.at(0) * k, a.at(1) * k)
#let len(a) = calc.sqrt(a.at(0) * a.at(0) + a.at(1) * a.at(1))
#let unit(a) = { let l = len(a); if l < 0.0001 { (1.0, 0.0) } else { (a.at(0) / l, a.at(1) / l) } }
#let perp(a) = (-a.at(1), a.at(0))
#let lerp(a, b, t) = (a.at(0) + (b.at(0) - a.at(0)) * t, a.at(1) + (b.at(1) - a.at(1)) * t)
#let polar(c, r, deg) = (c.at(0) + r * calc.cos(deg * 1deg), c.at(1) - r * calc.sin(deg * 1deg))
#let angle-of(v) = calc.atan2(v.at(0), -v.at(1)).deg()
#let seed-of(a, b) = a.at(0) * 0.37 + a.at(1) * 0.71 + b.at(0) * 0.13 + b.at(1) * 0.29

// ---------------------------------------------------------------------------------------------------------
// Pen strokes

// One slightly wobbly pen stroke from a to b, with a tiny overshoot or gap at each end like a real line.
#let seg(a, b, w: 1.1, dash: none, amp: 1.0, paint: pen) = {
  let d = sub(b, a)
  let l = len(d)
  if l < 0.01 { return [] }
  let u = unit(d)
  let n = perp(u)
  let s = seed-of(a, b)
  let k = calc.min(amp * (0.35 + l / 160), 1.6)
  let o1 = (rnd(s) - 0.5) * 2 * k
  let o2 = (rnd(s + 1.7) - 0.5) * 2 * k
  let e1 = (rnd(s + 3.1) - 0.5) * calc.min(1.4, l / 30)
  let e2 = (rnd(s + 4.3) - 0.5) * calc.min(1.4, l / 30)
  let start = sub(a, mul(u, e1))
  let end = add(b, mul(u, e2))
  let c1 = add(lerp(a, b, 1 / 3), mul(n, o1))
  let c2 = add(lerp(a, b, 2 / 3), mul(n, o2))
  place(top + left, curve(stroke: ink(w: w, dash: dash, paint: paint), curve.move(P(start)), curve.cubic(P(c1), P(c2), P(end))))
}

#let polyline(pts, w: 1.1, dash: none, closed: false) = {
  for i in range(pts.len() - 1) { seg(pts.at(i), pts.at(i + 1), w: w, dash: dash) }
  if closed and pts.len() > 2 { seg(pts.last(), pts.first(), w: w, dash: dash) }
}

// A smooth curve through the points (Catmull-Rom), as a confident freehand stroke.
#let smooth(pts, w: 1.2, dash: none, closed: false, fill: none) = {
  let n = pts.len()
  if n < 2 { return [] }
  let at(i) = if closed { pts.at(calc.rem(i + n, n)) } else { pts.at(calc.max(0, calc.min(n - 1, i))) }
  let parts = (curve.move(P(pts.at(0))),)
  let last = if closed { n } else { n - 1 }
  for i in range(last) {
    let p0 = at(i - 1)
    let p1 = at(i)
    let p2 = at(i + 1)
    let p3 = at(i + 2)
    let c1 = add(p1, mul(sub(p2, p0), 1 / 6))
    let c2 = sub(p2, mul(sub(p3, p1), 1 / 6))
    parts.push(curve.cubic(P(c1), P(c2), P(p2)))
  }
  if closed { parts.push(curve.close()) }
  place(top + left, curve(stroke: if w > 0 { ink(w: w, dash: dash) } else { none }, fill: fill, ..parts))
}

// A hand-drawn circle: slightly uneven radius and an overlapping finish, like one pen loop.
#let circle-at(c, r, w: 1.1, fill: none, dash: none) = {
  if fill != none {
    place(top + left, dx: (c.at(0) - r) * 1pt, dy: (c.at(1) - r) * 1pt, circle(radius: r * 1pt, fill: fill, stroke: none))
  }
  let s = c.at(0) * 0.31 + c.at(1) * 0.17 + r
  let start = rnd(s) * 360
  let n = calc.max(10, calc.min(40, calc.ceil(r / 2.5)))
  let sweep = 372
  let pts = range(n + 1).map(i => {
    let a = start + i * sweep / n
    let rr = r * (1 + (rnd(s + i * 1.37) - 0.5) * 0.014)
    polar(c, rr, a)
  })
  smooth(pts, w: w, dash: dash)
}

#let ellipse-at(c, rx, ry, w: 1.1, fill: none) = {
  if fill != none {
    place(top + left, dx: (c.at(0) - rx) * 1pt, dy: (c.at(1) - ry) * 1pt, ellipse(width: 2 * rx * 1pt, height: 2 * ry * 1pt, fill: fill, stroke: none))
  }
  let s = c.at(0) * 0.23 + c.at(1) * 0.41 + rx
  let start = rnd(s) * 360
  let pts = range(25).map(i => {
    let a = (start + i * 372 / 24) * 1deg
    (c.at(0) + rx * calc.cos(a) * (1 + (rnd(s + i) - 0.5) * 0.03), c.at(1) - ry * calc.sin(a))
  })
  smooth(pts, w: w)
}

// Open, hand-written arrowhead: two short strokes back from the tip.
#let head(tip, from, size: 7, w: 1.1) = {
  let u = unit(sub(tip, from))
  let n = perp(u)
  let back = sub(tip, mul(u, size))
  seg(tip, add(back, mul(n, size * 0.5)), w: w, amp: 0.3)
  seg(tip, sub(back, mul(n, size * 0.5)), w: w, amp: 0.3)
}

#let arrow(a, b, w: 1.1, dash: none, both: false, size: 7) = {
  seg(a, b, w: w, dash: dash)
  head(b, a, size: size, w: w)
  if both { head(a, b, size: size, w: w) }
}

#let dot(p, r: 2.2) = place(top + left, dx: (p.at(0) - r) * 1pt, dy: (p.at(1) - r) * 1pt, circle(radius: r * 1pt, fill: pen, stroke: none))

#let fill-poly(pts, fill: hatch) = {
  if pts.len() < 3 { return [] }
  place(top + left, curve(fill: fill, stroke: none, curve.move(P(pts.at(0))), ..pts.slice(1).map(p => curve.line(P(p))), curve.close()))
}

// ---------------------------------------------------------------------------------------------------------
// Labels

#let write(s, size: 12) = {
  let s = text-of(s)
  set text(font: hand, size: size * 1pt, fill: pen)
  if s.contains("$") { mitext(s) } else { s }
}

// Put a label next to a point. anchor says where the label sits relative to the point. The label is
// measured first so it stays on one line and is centred properly.
#let label-at(p, s, anchor: "c", gap: 4, size: 12) = {
  if text-of(s) == "" { return [] }
  let body = write(s, size: size)
  context {
    let m = measure(body)
    let (w, h) = (m.width / 1pt, m.height / 1pt)
    let g = gap
    let g2 = gap * 0.7
    let (x, y) = p
    let (dx, dy) = if anchor == "n" { (x - w / 2, y - h - g) }
      else if anchor == "s" { (x - w / 2, y + g) }
      else if anchor == "e" { (x + g, y - h / 2) }
      else if anchor == "w" { (x - w - g, y - h / 2) }
      else if anchor == "ne" { (x + g2, y - h - g2) }
      else if anchor == "nw" { (x - w - g2, y - h - g2) }
      else if anchor == "se" { (x + g2, y + g2) }
      else if anchor == "sw" { (x - w - g2, y + g2) }
      else { (x - w / 2, y - h / 2) }
    place(top + left, dx: dx * 1pt, dy: dy * 1pt, body)
  }
}

// The anchor that keeps a label on the far side of a point when pushed in direction dir (screen coordinates).
#let anchor-for(dir) = {
  let a = angle-of(dir)
  let a = calc.rem(a + 360, 360)
  if a < 22.5 or a >= 337.5 { "e" } else if a < 67.5 { "ne" } else if a < 112.5 { "n" } else if a < 157.5 { "nw" }
  else if a < 202.5 { "w" } else if a < 247.5 { "sw" } else if a < 292.5 { "s" } else { "se" }
}

// A label pushed away from a point in a direction, never covering the point itself.
#let label-toward(p, dir, s, dist: 11, size: 12) = label-at(add(p, mul(unit(dir), dist * 0.45)), s, anchor: anchor-for(dir), gap: dist * 0.55, size: size)

#let wrapped(s, width, size: 11) = box(width: width * 1pt, align(center, write(s, size: size)))

#let canvas(w, h, body) = box(width: w * 1pt, height: h * 1pt, body)

#let nice-step(span) = {
  let raw = span / 5
  let mag = calc.pow(10, calc.floor(calc.log(raw, base: 10)))
  let f = raw / mag
  (if f < 1.5 { 1 } else if f < 3 { 2 } else if f < 7 { 5 } else { 10 }) * mag
}

#let fmt(v) = {
  let r = calc.round(v, digits: 2)
  if calc.abs(r - calc.round(r)) < 0.001 { str(int(calc.round(r))) } else { str(r) }
}

// Fits data points (y up) into a canvas (y down) keeping the aspect ratio.
#let fitter(pts, w, h, margin) = {
  let xs = pts.map(p => p.at(0))
  let ys = pts.map(p => p.at(1))
  let x0 = calc.min(..xs)
  let x1 = calc.max(..xs)
  let y0 = calc.min(..ys)
  let y1 = calc.max(..ys)
  let sx = if x1 - x0 < 0.0001 { 1e9 } else { (w - 2 * margin) / (x1 - x0) }
  let sy = if y1 - y0 < 0.0001 { 1e9 } else { (h - 2 * margin) / (y1 - y0) }
  let s = calc.min(sx, sy)
  let s = if s > 1e8 { 1.0 } else { s }
  let ox = (w - (x1 - x0) * s) / 2
  let oy = (h - (y1 - y0) * s) / 2
  (p => (ox + (p.at(0) - x0) * s, h - oy - (p.at(1) - y0) * s), s)
}

// ---------------------------------------------------------------------------------------------------------
// graph: distance-time, velocity-time, functions, supply and demand, titration curves

#let graph(spec) = {
  let W = 370
  let H = 230
  let (ml, mr, mt, mb) = (40, 66, 22, 34)
  let series = list-of(field(spec, "series", ())).filter(s => list-of(field(s, "points", ())).len() >= 2)
  let all = series.map(s => list-of(s.points).map(p => pair(p, (0.0, 0.0)))).flatten().chunks(2)
  let xr = pair(field(spec, "x_range", none), if all.len() > 0 { (calc.min(0.0, ..all.map(p => p.at(0))), calc.max(..all.map(p => p.at(0)))) } else { (0.0, 10.0) })
  let yr = pair(field(spec, "y_range", none), if all.len() > 0 { (calc.min(0.0, ..all.map(p => p.at(1))), calc.max(..all.map(p => p.at(1))) * 1.1) } else { (0.0, 10.0) })
  let (a, b) = if xr.at(1) - xr.at(0) < 0.0001 { (xr.at(0), xr.at(0) + 1) } else { xr }
  let (c, d) = if yr.at(1) - yr.at(0) < 0.0001 { (yr.at(0), yr.at(0) + 1) } else { yr }
  let X(x) = ml + (x - a) / (b - a) * (W - ml - mr)
  let Y(y) = H - mb - (y - c) / (d - c) * (H - mb - mt)
  let pt(p) = (X(p.at(0)), Y(p.at(1)))
  let x-axis-y = if c <= 0 and d >= 0 { Y(0) } else { Y(c) }
  let y-axis-x = if a <= 0 and b >= 0 { X(0) } else { X(a) }
  canvas(W, H, {
    // shading under a series, e.g. distance travelled as area under a velocity-time graph
    let shade = field(spec, "shade", none)
    if shade != none {
      let s = series.at(int(num(field(shade, "series", 0), 0)), default: none)
      if s != none {
        let ps = list-of(s.points).map(p => pair(p, (0.0, 0.0)))
        let from = num(field(shade, "from", none), ps.first().at(0))
        let to = num(field(shade, "to", none), ps.last().at(0))
        let interp(x) = {
          let y = ps.first().at(1)
          for i in range(ps.len() - 1) {
            let (p, q) = (ps.at(i), ps.at(i + 1))
            if x >= p.at(0) and x <= q.at(0) and q.at(0) > p.at(0) { y = p.at(1) + (q.at(1) - p.at(1)) * (x - p.at(0)) / (q.at(0) - p.at(0)) }
          }
          y
        }
        let inner = ps.filter(p => p.at(0) > from and p.at(0) < to)
        let top = ((from, interp(from)),) + inner + ((to, interp(to)),)
        let base = if c <= 0 and d >= 0 { 0.0 } else { c }
        fill-poly(top.map(pt) + ((X(to), Y(base)), (X(from), Y(base))))
        let lbl = text-of(field(shade, "label", ""))
        if lbl != "" { label-at(((X(from) + X(to)) / 2, (Y(base) + Y(interp((from + to) / 2))) / 2), lbl, size: 12) }
      }
    }
    // axes
    arrow((y-axis-x, H - mb + 4), (y-axis-x, mt - 10), w: 1.2)
    arrow((ml - 4, x-axis-y), (W - mr + 14, x-axis-y), w: 1.2)
    label-at((W - mr + 14, x-axis-y), field(spec, "x_label", "x"), anchor: "e", gap: 5, size: 12)
    label-at((y-axis-x, mt - 10), field(spec, "y_label", "y"), anchor: "e", gap: 6, size: 12)
    if field(spec, "ticks", true) != false {
      let sx = nice-step(b - a)
      let sy = nice-step(d - c)
      let i = calc.ceil(a / sx)
      while i * sx <= b + 0.0001 {
        let x = i * sx
        if calc.abs(X(x) - y-axis-x) > 3 {
          seg((X(x), x-axis-y - 3), (X(x), x-axis-y + 3), w: 0.9, amp: 0.2)
          label-at((X(x), x-axis-y + 3), fmt(x), anchor: "s", gap: 2, size: 10)
        }
        i += 1
      }
      let j = calc.ceil(c / sy)
      while j * sy <= d + 0.0001 {
        let y = j * sy
        if calc.abs(Y(y) - x-axis-y) > 3 {
          seg((y-axis-x - 3, Y(y)), (y-axis-x + 3, Y(y)), w: 0.9, amp: 0.2)
          label-at((y-axis-x - 3, Y(y)), fmt(y), anchor: "w", gap: 3, size: 10)
        }
        j += 1
      }
      if a <= 0 and b >= 0 and c <= 0 and d >= 0 { label-at((X(0), Y(0)), "0", anchor: "sw", gap: 3, size: 10) }
    }
    // series
    for (k, s) in series.enumerate() {
      let ps = list-of(s.points).map(p => pt(pair(p, (0.0, 0.0))))
      let dash = if field(s, "dashed", false) == true { "dashed" } else { none }
      if field(s, "smooth", false) == true { smooth(ps, w: 1.6, dash: dash) } else { polyline(ps, w: 1.6, dash: dash) }
      let lbl = text-of(field(s, "label", ""))
      if lbl != "" { label-at(ps.last(), lbl, anchor: if k == 0 { "ne" } else { "se" }, gap: 5, size: 12) }
    }
    // tangent line showing a gradient
    let tan = field(spec, "tangent", none)
    if tan != none {
      let p = pair(field(tan, "at", none), (a, c))
      let m = num(field(tan, "slope", 0), 0)
      let half = (b - a) * 0.22
      let p1 = (p.at(0) - half, p.at(1) - m * half)
      let p2 = (p.at(0) + half, p.at(1) + m * half)
      seg(pt(p1), pt(p2), w: 1.1, dash: "dashed")
      dot(pt(p))
      label-at(pt(p2), field(tan, "label", ""), anchor: "e", gap: 4, size: 11)
    }
    // marked points, with dashed guide lines down to the axes
    for m in list-of(field(spec, "marks", ())) {
      let p = pair((field(m, "x", 0), field(m, "y", 0)), (0.0, 0.0))
      let q = pt(p)
      if field(m, "guides", true) != false {
        seg(q, (q.at(0), x-axis-y), w: 0.8, dash: "dashed", amp: 0.3)
        seg(q, (y-axis-x, q.at(1)), w: 0.8, dash: "dashed", amp: 0.3)
      }
      dot(q)
      label-at(q, field(m, "label", ""), anchor: "ne", gap: 5, size: 11)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// axes: 2D or 3D coordinate frames, e.g. two reference frames side by side

#let axes(spec) = {
  let frames = list-of(field(spec, "frames", ()))
  let frames = if frames.len() == 0 { ((:),) } else { frames.slice(0, calc.min(frames.len(), 3)) }
  let stacked = field(spec, "layout", "row") == "column"
  let fw = 130
  let fh = 120
  let W = if stacked { fw + 40 } else { frames.len() * fw + 30 }
  let H = if stacked { frames.len() * fh + 20 } else { fh + 30 }
  canvas(W, H, {
    for (i, f) in frames.enumerate() {
      let ox = if stacked { 40 } else { 30 + i * fw + 20 }
      let oy = if stacked { 20 + i * fh + 80 } else { 100 }
      let o = (ox, oy)
      let three = text-of(field(f, "z", "")) != ""
      arrow(o, (ox + 80, oy), w: 1.3)
      arrow(o, (ox, oy - 75), w: 1.3)
      label-at((ox + 80, oy), field(f, "x", "x"), anchor: "e", gap: 5, size: 13)
      label-at((ox, oy - 75), field(f, "y", "y"), anchor: "ne", gap: 5, size: 13)
      if three {
        arrow(o, (ox - 34, oy + 26), w: 1.3)
        label-at((ox - 34, oy + 26), field(f, "z", "z"), anchor: "sw", gap: 3, size: 13)
      }
      label-at(o, field(f, "origin", ""), anchor: "sw", gap: 4, size: 12)
      label-at((ox + 62, oy - 58), field(f, "name", ""), size: 15)
      let v = text-of(field(f, "velocity", ""))
      if v != "" {
        arrow((ox + 20, oy + 16), (ox + 70, oy + 16), w: 1.1)
        label-at((ox + 70, oy + 16), v, anchor: "e", gap: 4, size: 12)
      }
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// geometry: circle theorems, triangles, polygons, Pythagoras, similar shapes

#let geometry(spec) = {
  let W = 320
  let H = 240
  let circ = field(spec, "circle", none)
  let r = num(field(circ, "radius", 1), 1.0)
  let centre-name = text-of(field(circ, "centre", ""))
  let raw = list-of(field(spec, "points", ()))
  let named = (:)
  for p in raw {
    let name = text-of(field(p, "name", ""))
    if name == "" { continue }
    let ang = field(p, "angle", none)
    if ang != none and circ != none {
      named.insert(name, (r * calc.cos(num(ang, 0) * 1deg), r * calc.sin(num(ang, 0) * 1deg)))
    } else {
      named.insert(name, pair(field(p, "at", none), (0.0, 0.0)))
    }
  }
  if circ != none and centre-name != "" and centre-name not in named { named.insert(centre-name, (0.0, 0.0)) }
  let extent = named.values()
  if circ != none { extent += ((-r, -r), (r, r)) }
  if extent.len() == 0 { extent = ((0.0, 0.0), (1.0, 1.0)) }
  let (map, scale) = fitter(extent, W, H, 30)
  let pts = (:)
  for (k, v) in named { pts.insert(k, map(v)) }
  let centroid = if circ != none { map((0.0, 0.0)) } else {
    let vs = pts.values()
    if vs.len() == 0 { (W / 2, H / 2) } else { (vs.map(p => p.at(0)).sum() / vs.len(), vs.map(p => p.at(1)).sum() / vs.len()) }
  }
  let get(n) = pts.at(text-of(n), default: none)
  canvas(W, H, {
    if circ != none {
      circle-at(map((0.0, 0.0)), r * scale, w: 1.3)
      if centre-name != "" { dot(map((0.0, 0.0)), r: 1.8) }
    }
    for s in list-of(field(spec, "segments", ())) {
      let (p, q) = (get(field(s, "from", "")), get(field(s, "to", "")))
      if p == none or q == none { continue }
      seg(p, q, w: 1.2, dash: if field(s, "dashed", false) == true { "dashed" } else { none })
      let mid = lerp(p, q, 0.5)
      let n = perp(unit(sub(q, p)))
      let away = if (mid.at(0) - centroid.at(0)) * n.at(0) + (mid.at(1) - centroid.at(1)) * n.at(1) >= 0 { n } else { mul(n, -1) }
      label-toward(mid, away, field(s, "label", ""), dist: 11, size: 12)
      let ticks = int(num(field(s, "ticks", 0), 0))
      for t in range(calc.min(ticks, 3)) {
        let c = add(mid, mul(unit(sub(q, p)), (t - (ticks - 1) / 2) * 4))
        seg(add(c, mul(n, 4)), sub(c, mul(n, 4)), w: 1, amp: 0.2)
      }
    }
    for t in list-of(field(spec, "tangents", ())) {
      let p = get(field(t, "at", ""))
      if p == none or circ == none { continue }
      let dir = unit(perp(sub(p, map((0.0, 0.0)))))
      let l = num(field(t, "length", none), 70)
      seg(add(p, mul(dir, l / 2)), sub(p, mul(dir, l / 2)), w: 1.2)
      label-at(add(p, mul(dir, l / 2)), field(t, "label", ""), anchor: "e", gap: 3, size: 11)
    }
    for a in list-of(field(spec, "angles", ())) {
      let (v, p, q) = (get(field(a, "at", "")), get(field(a, "from", "")), get(field(a, "to", "")))
      if v == none or p == none or q == none { continue }
      let u1 = unit(sub(p, v))
      let u2 = unit(sub(q, v))
      if field(a, "right", false) == true {
        let k = 9
        polyline((add(v, mul(u1, k)), add(add(v, mul(u1, k)), mul(u2, k)), add(v, mul(u2, k))), w: 1)
      } else {
        let a1 = angle-of(u1)
        let a2 = angle-of(u2)
        let d = calc.rem(a2 - a1 + 540, 360) - 180
        let rr = 15
        let steps = calc.max(3, calc.ceil(calc.abs(d) / 12))
        smooth(range(steps + 1).map(i => polar(v, rr, a1 + d * i / steps)), w: 1)
        label-at(polar(v, rr + 12, a1 + d / 2), field(a, "label", ""), size: 11)
      }
    }
    for (name, p) in pts {
      if circ == none or name != centre-name or centre-name != "" { dot(p, r: 1.8) }
      let away = sub(p, centroid)
      let dir = if len(away) < 1 { (0.7, -0.7) } else { away }
      label-toward(p, dir, name, dist: 11, size: 13)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// forces: free-body diagrams on flat ground, on a slope, or hanging

#let forces(spec) = {
  let W = 320
  let H = 240
  let surface = field(spec, "surface", "none")
  let slope = if surface == "slope" { num(field(spec, "slope_deg", 30), 30.0) } else { 0.0 }
  let body = field(spec, "body", "box")
  let c = (160, 128)
  canvas(W, H, {
    let down = (0.0, 0.0)
    if surface == "slope" {
      let foot = (40, 200)
      let run = 240
      let top = (foot.at(0) + run, foot.at(1) - run * calc.tan(slope * 1deg))
      let top = if top.at(1) < 40 { (foot.at(0) + 160 / calc.tan(slope * 1deg), 40) } else { top }
      seg(foot, (top.at(0), foot.at(1)), w: 1.3)
      seg(foot, top, w: 1.3)
      seg((top.at(0), foot.at(1)), top, w: 1.3)
      smooth(range(5).map(i => polar(foot, 30, slope * i / 4)), w: 1)
      label-at(polar(foot, 42, slope / 2), field(spec, "slope_label", str(calc.round(slope)) + "°"), size: 12)
      let along = (calc.cos(slope * 1deg), -calc.sin(slope * 1deg))
      let normal = (-calc.sin(slope * 1deg), -calc.cos(slope * 1deg))
      let base = lerp(foot, top, 0.55)
      c = add(base, mul(normal, 18))
      if body == "ball" {
        circle-at(c, 18, w: 1.3)
      } else {
        let corners = ((-22, 0), (22, 0), (22, 36), (-22, 36)).map(q => add(add(base, mul(along, q.at(0))), mul(normal, q.at(1))))
        polyline(corners, w: 1.3, closed: true)
      }
    } else {
      if surface == "ground" {
        seg((40, 160), (280, 160), w: 1.3)
        for i in range(12) { seg((52 + i * 20, 160), (44 + i * 20, 168), w: 0.8, amp: 0.2) }
        c = (160, 142)
      }
      if surface == "ceiling" {
        seg((100, 30), (220, 30), w: 1.3)
        for i in range(6) { seg((108 + i * 20, 30), (100 + i * 20, 22), w: 0.8, amp: 0.2) }
        seg((160, 30), (160, 110), w: 1)
        c = (160, 128)
      }
      if body == "ball" { circle-at(c, 18, w: 1.3) }
      else if body == "point" { dot(c, r: 3) }
      else { polyline(((c.at(0) - 24, c.at(1) - 18), (c.at(0) + 24, c.at(1) - 18), (c.at(0) + 24, c.at(1) + 18), (c.at(0) - 24, c.at(1) + 18)), w: 1.3, closed: true) }
    }
    label-at(c, field(spec, "body_label", ""), size: 11)
    for f in list-of(field(spec, "forces", ())).slice(0, calc.min(list-of(field(spec, "forces", ())).len(), 8)) {
      let ang = num(field(f, "angle_deg", 0), 0.0)
      let size = calc.max(0.3, calc.min(1.6, num(field(f, "size", 1), 1.0)))
      let l = 34 + size * 46
      let start = if body == "point" { c } else { polar(c, if body == "ball" { 18 } else { 0 }, ang) }
      let tip = polar(c, l + 18, ang)
      arrow(start, tip, w: 1.6, size: 8)
      label-toward(tip, sub(tip, c), field(f, "label", ""), dist: 13, size: 13)
      if field(f, "show_angle", false) == true {
        let ref = if calc.cos(ang * 1deg) >= 0 { 0 } else { 180 }
        let d = calc.rem(ang - ref + 540, 360) - 180
        seg(c, polar(c, 52, ref), w: 0.8, dash: "dashed", amp: 0.2)
        smooth(range(5).map(i => polar(c, 34, ref + d * i / 4)), w: 0.9)
        label-at(polar(c, 46, ref + d / 2), str(calc.round(calc.abs(d))) + "°", size: 11)
      }
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// vectors: adding vectors tip to tail, resultants, components, displacement in 2D

#let vectors(spec) = {
  let W = 320
  let H = 230
  let vs = list-of(field(spec, "vectors", ()))
  let marks = list-of(field(spec, "points", ()))
  let extent = vs.map(v => (pair(field(v, "from", none), (0.0, 0.0)), pair(field(v, "to", none), (1.0, 1.0)))).flatten().chunks(2) + marks.map(m => pair(field(m, "at", none), (0.0, 0.0)))
  let extent = if extent.len() == 0 { ((0.0, 0.0), (1.0, 1.0)) } else { extent + ((0.0, 0.0),) }
  let (map, scale) = fitter(extent, W, H, 34)
  canvas(W, H, {
    if field(spec, "grid", false) == true {
      let xs = extent.map(p => p.at(0))
      let ys = extent.map(p => p.at(1))
      for x in range(int(calc.floor(calc.min(..xs))), int(calc.ceil(calc.max(..xs))) + 1) {
        place(top + left, line(start: P(map((x, calc.min(..ys)))), end: P(map((x, calc.max(..ys)))), stroke: 0.4pt + pen-light))
      }
      for y in range(int(calc.floor(calc.min(..ys))), int(calc.ceil(calc.max(..ys))) + 1) {
        place(top + left, line(start: P(map((calc.min(..xs), y))), end: P(map((calc.max(..xs), y))), stroke: 0.4pt + pen-light))
      }
    }
    if field(spec, "axes", false) == true {
      let o = map((0.0, 0.0))
      arrow((16, o.at(1)), (W - 10, o.at(1)), w: 1)
      arrow((o.at(0), H - 10), (o.at(0), 10), w: 1)
      label-at((W - 10, o.at(1)), field(spec, "x_label", "x"), anchor: "sw", gap: 4, size: 12)
      label-at((o.at(0), 10), field(spec, "y_label", "y"), anchor: "e", gap: 5, size: 12)
    }
    for v in vs {
      let a = map(pair(field(v, "from", none), (0.0, 0.0)))
      let b = map(pair(field(v, "to", none), (1.0, 1.0)))
      arrow(a, b, w: if field(v, "dashed", false) == true { 1.1 } else { 1.6 }, dash: if field(v, "dashed", false) == true { "dashed" } else { none }, size: 8)
      let mid = lerp(a, b, 0.5)
      label-toward(mid, perp(sub(b, a)), field(v, "label", ""), dist: 12, size: 13)
    }
    for m in marks {
      let p = map(pair(field(m, "at", none), (0.0, 0.0)))
      dot(p)
      label-at(p, field(m, "label", ""), anchor: "sw", gap: 4, size: 12)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// Small objects for motion diagrams

#let object(kind, p) = {
  let (x, y) = p
  if kind == "car" {
    polyline(((x - 20, y - 4), (x - 20, y - 14), (x - 10, y - 14), (x - 5, y - 24), (x + 9, y - 24), (x + 14, y - 14), (x + 20, y - 14), (x + 20, y - 4)), w: 1.2, closed: true)
    circle-at((x - 11, y - 3), 4.5, w: 1.1, fill: white)
    circle-at((x + 11, y - 3), 4.5, w: 1.1, fill: white)
  } else if kind == "train" {
    polyline(((x - 30, y - 5), (x - 30, y - 28), (x + 24, y - 28), (x + 30, y - 18), (x + 30, y - 5)), w: 1.2, closed: true)
    for i in range(3) { polyline(((x - 24 + i * 15, y - 23), (x - 14 + i * 15, y - 23), (x - 14 + i * 15, y - 15), (x - 24 + i * 15, y - 15)), w: 0.9, closed: true) }
    circle-at((x - 18, y - 3), 4, w: 1.1, fill: white)
    circle-at((x + 18, y - 3), 4, w: 1.1, fill: white)
  } else if kind == "ball" {
    circle-at((x, y - 10), 9, w: 1.2)
  } else if kind == "box" {
    polyline(((x - 12, y), (x + 12, y), (x + 12, y - 22), (x - 12, y - 22)), w: 1.2, closed: true)
  } else if kind == "person" {
    circle-at((x, y - 30), 5, w: 1.1)
    seg((x, y - 25), (x, y - 12), w: 1.1)
    seg((x, y - 12), (x - 6, y), w: 1.1)
    seg((x, y - 12), (x + 6, y), w: 1.1)
    seg((x - 7, y - 21), (x + 7, y - 21), w: 1.1)
  } else {
    dot((x, y - 1), r: 3)
  }
}

// ---------------------------------------------------------------------------------------------------------
// motion: positions on a line, displacement arrows, objects; one row per reference frame

#let motion(spec) = {
  let W = 340
  let rows = list-of(field(spec, "rows", ()))
  let rows = if rows.len() == 0 { ((:),) } else { rows.slice(0, calc.min(rows.len(), 3)) }
  let rh = 112
  let H = rows.len() * rh + 10
  let (a, b) = pair(field(spec, "range", none), (0.0, 10.0))
  let (a, b) = if b - a < 0.0001 { (a, a + 1) } else { (a, b) }
  let ml = 30
  let mr = 26
  let X(x) = ml + (x - a) / (b - a) * (W - ml - mr)
  let step = num(field(spec, "step", none), nice-step(b - a))
  let step = if step < (b - a) / 40 { nice-step(b - a) } else { step }
  let unit-label = text-of(field(spec, "unit", ""))
  canvas(W, H, {
    for (i, row) in rows.enumerate() {
      let y = i * rh + 86
      let arrows = list-of(field(row, "arrows", ()))
      arrow((ml - 10, y), (W - mr + 12, y), w: 1.2)
      label-at((W - mr + 12, y), unit-label, anchor: "s", gap: 6, size: 10)
      let k = calc.ceil(a / step)
      while k * step <= b + 0.0001 {
        let x = k * step
        seg((X(x), y - 4), (X(x), y + 4), w: 0.9, amp: 0.2)
        label-at((X(x), y + 4), fmt(x), anchor: "s", gap: 2, size: 10)
        k += 1
      }
      label-at((ml - 14, y - 76), field(row, "label", ""), anchor: "e", gap: 0, size: 12)
      for m in list-of(field(row, "markers", ())) {
        let x = X(num(field(m, "x", a), a))
        object(text-of(field(m, "object", "dot")), (x, y))
        label-at((x, y + 18), field(m, "label", ""), anchor: "s", gap: 2, size: 11)
      }
      for (j, ar) in arrows.enumerate() {
        let level = y - 38 - calc.rem(j, 2) * 17
        let p = (X(num(field(ar, "from", a), a)), level)
        let q = (X(num(field(ar, "to", b), b)), level)
        arrow(p, q, w: 1.3)
        seg((p.at(0), level - 4), (p.at(0), level + 4), w: 0.9, amp: 0.2)
        label-at(lerp(p, q, 0.5), field(ar, "label", ""), anchor: "n", gap: 3, size: 12)
      }
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// circuit: cells, resistors, lamps, meters, switches in series with optional parallel branches

#let component(kind, c, vertical, lbl, outside: 1) = {
  // local (u along the wire, v across it) -> canvas
  let at(u, v) = if vertical { (c.at(0) + v, c.at(1) + u) } else { (c.at(0) + u, c.at(1) + v) }
  let S(p, q, w: 1.2) = seg(at(..p), at(..q), w: w, amp: 0.3)
  let lead(gap) = { S((-20, 0), (-gap, 0)); S((gap, 0), (20, 0)) }
  if kind == "cell" or kind == "battery" {
    let n = if kind == "battery" { 2 } else { 1 }
    let w0 = n * 8 - 2
    lead(w0 / 2 + 1)
    for i in range(n) {
      let u = -w0 / 2 + i * 8
      S((u, -12), (u, 12), w: 1.4)
      S((u + 4, -6), (u + 4, 6), w: 2.2)
    }
  } else if kind == "resistor" or kind == "variable_resistor" {
    lead(14)
    polyline((at(-14, -6), at(14, -6), at(14, 6), at(-14, 6)), w: 1.2, closed: true)
    if kind == "variable_resistor" { arrow(at(-14, 11), at(14, -11), w: 1, size: 5) }
  } else if kind == "lamp" {
    lead(9)
    circle-at(c, 9, w: 1.2)
    S((-6, -6), (6, 6), w: 1)
    S((-6, 6), (6, -6), w: 1)
  } else if kind == "ammeter" or kind == "voltmeter" {
    lead(10)
    circle-at(c, 10, w: 1.2)
    label-at(c, if kind == "ammeter" { "A" } else { "V" }, size: 12)
  } else if kind == "switch" {
    S((-20, 0), (-9, 0))
    S((9, 0), (20, 0))
    dot(at(-9, 0), r: 1.8)
    dot(at(9, 0), r: 1.8)
    S((-9, 0), (8, -9))
  } else if kind == "diode" {
    lead(7)
    polyline((at(-7, -7), at(-7, 7), at(7, 0)), w: 1.2, closed: true)
    S((7, -7), (7, 7))
  } else if kind == "capacitor" {
    lead(3)
    S((-3, -10), (-3, 10), w: 1.4)
    S((3, -10), (3, 10), w: 1.4)
  } else {
    S((-20, 0), (20, 0))
  }
  if vertical {
    label-at((c.at(0) + outside * 14, c.at(1)), lbl, anchor: if outside > 0 { "e" } else { "w" }, gap: 2, size: 11)
  } else {
    label-at(at(0, -13), lbl, anchor: "n", gap: 1, size: 11)
  }
}

#let circuit(spec) = {
  let W = 330
  let H = 210
  let (x0, x1, y0, y1) = (46, 290, 40, 180)
  let source = field(spec, "source", (kind: "cell"))
  let series = list-of(field(spec, "series", ())).slice(0, calc.min(list-of(field(spec, "series", ())).len(), 4))
  let branches = list-of(field(spec, "parallel", ())).slice(0, calc.min(list-of(field(spec, "parallel", ())).len(), 3))
  let kind-of(c) = text-of(field(c, "kind", "wire"))
  let label-of(c) = text-of(field(c, "label", ""))
  // places components evenly along a straight side and joins them with wire
  let side(p, q, comps, outside: 1) = {
    let vertical = calc.abs(q.at(0) - p.at(0)) < 0.5
    let n = comps.len()
    let cur = p
    for (i, comp) in comps.enumerate() {
      let centre = lerp(p, q, (i + 1) / (n + 1))
      let dir = unit(sub(q, p))
      seg(cur, sub(centre, mul(dir, 20)), w: 1.2, amp: 0.4)
      component(kind-of(comp), centre, vertical, label-of(comp), outside: outside)
      cur = add(centre, mul(dir, 20))
    }
    seg(cur, q, w: 1.2, amp: 0.4)
  }
  canvas(W, H, {
    side((x0, y1), (x0, y0), (source,), outside: -1)
    let split = if branches.len() > 0 { x1 - (branches.len() - 1) * 56 } else { x1 }
    side((x0, y0), (split, y0), series)
    if branches.len() == 0 {
      side((x1, y0), (x1, y1), ())
    } else {
      for (i, br) in branches.enumerate() {
        let x = split + i * 56
        if i > 0 {
          seg((x - 56, y0), (x, y0), w: 1.2, amp: 0.4)
          seg((x - 56, y1), (x, y1), w: 1.2, amp: 0.4)
        }
        side((x, y0), (x, y1), list-of(br).slice(0, calc.min(list-of(br).len(), 2)))
        if i < branches.len() - 1 { dot((x, y0), r: 2.4); dot((x, y1), r: 2.4) }
      }
    }
    seg((split, y1), (x0, y1), w: 1.2, amp: 0.4)
  })
}

// ---------------------------------------------------------------------------------------------------------
// rays: lenses and mirrors, with the image found from 1/f = 1/u + 1/v (real is positive)

#let rays(spec) = {
  let W = 340
  let H = 220
  let element = text-of(field(spec, "element", "convex_lens"))
  let mirror = element.contains("mirror")
  let f0 = calc.abs(num(field(spec, "focal_length", 10), 10.0))
  let f0 = if f0 < 0.01 { 10.0 } else { f0 }
  let f = if element == "concave_lens" or element == "convex_mirror" { -f0 } else if element == "plane_mirror" { 1e7 } else { f0 }
  let u = calc.abs(num(field(spec, "object_distance", 2 * f0), 2 * f0))
  let u = if u < 0.01 { 2 * f0 } else { u }
  let h = num(field(spec, "object_height", f0 * 0.5), f0 * 0.5)
  let inv = 1 / f - 1 / u
  let at-infinity = calc.abs(inv) < 1e-9
  let v = if at-infinity { 0 } else { 1 / inv }
  let m = if at-infinity { 0 } else { -v / u }
  let hi = m * h
  // real-world x of the image: lens images form behind the lens when v > 0; mirror images in front.
  let ix = if mirror { -v } else { v }
  let fs = if element == "plane_mirror" { () } else { (f0, 2 * f0) }
  let xs = (-u, 0.0) + fs.map(x => -x) + (if mirror { () } else { fs })
  let xs = if at-infinity { xs } else { xs + (calc.max(-6 * f0, calc.min(6 * f0, ix)),) }
  let x0 = calc.min(..xs) * 1.15 - f0 * 0.2
  let x1 = calc.max(..xs, f0 * 0.6) * 1.15 + f0 * 0.2
  let yh = calc.max(calc.abs(h), if at-infinity { 0 } else { calc.min(calc.abs(hi), 6 * calc.abs(h)) }) * 1.35
  let yh = calc.max(yh, f0 * 0.3)
  let sx = (W - 30) / (x1 - x0)
  let sy = (H / 2 - 18) / yh
  let X(x) = 15 + (x - x0) * sx
  let Y(y) = H / 2 - y * sy
  let pt(p) = (X(p.at(0)), Y(p.at(1)))
  // extends a ray from p along direction d to the edge of the drawing
  let to-edge(p, d) = {
    let ts = ()
    if d.at(0) > 1e-9 { ts.push((x1 - p.at(0)) / d.at(0)) }
    if d.at(0) < -1e-9 { ts.push((x0 - p.at(0)) / d.at(0)) }
    if d.at(1) > 1e-9 { ts.push((yh - p.at(1)) / d.at(1)) }
    if d.at(1) < -1e-9 { ts.push((-yh - p.at(1)) / d.at(1)) }
    let t = if ts.len() == 0 { 0 } else { calc.min(..ts) }
    add(p, mul(d, t))
  }
  let flip(d) = if mirror { (-d.at(0), d.at(1)) } else { d }
  canvas(W, H, {
    seg((6, Y(0)), (W - 6, Y(0)), w: 0.9, dash: "dash-dotted", amp: 0.2)
    // the lens or mirror
    let top = (X(0), Y(yh * 0.92))
    let bot = (X(0), Y(-yh * 0.92))
    if element == "convex_lens" {
      smooth((top, (X(0) + 9, Y(0)), bot), w: 1.3)
      smooth((top, (X(0) - 9, Y(0)), bot), w: 1.3)
    } else if element == "concave_lens" {
      polyline(((X(0) - 9, top.at(1)), (X(0) + 9, top.at(1)), (X(0) + 3, Y(0)), (X(0) + 9, bot.at(1)), (X(0) - 9, bot.at(1)), (X(0) - 3, Y(0))), w: 1.3, closed: true)
    } else {
      let bulge = if element == "concave_mirror" { 10 } else if element == "convex_mirror" { -10 } else { 0 }
      smooth((top, (X(0) + bulge, Y(0)), bot), w: 1.5)
      for i in range(9) {
        let y = top.at(1) + (bot.at(1) - top.at(1)) * (i + 0.5) / 9
        let k = (y - Y(0)) / (top.at(1) - Y(0))
        let x = X(0) + bulge * (1 - k * k)
        seg((x + 1, y), (x + 8, y - 6), w: 0.7, amp: 0.1)
      }
    }
    // focal points
    let fx = if mirror { fs.map(x => -x) } else { fs.map(x => -x) + fs }
    for (i, x) in fx.enumerate() {
      dot(pt((x, 0)), r: 1.8)
      let name = if calc.abs(calc.abs(x) - f0) < 0.001 { "F" } else if mirror { "C" } else { "2F" }
      label-at(pt((x, 0)), name, anchor: "s", gap: 4, size: 11)
    }
    // object
    let ob = (-u, 0.0)
    let ot = (-u, h)
    arrow(pt(ob), pt(ot), w: 1.6, size: 7)
    label-at(pt(ob), field(spec, "object_label", "object"), anchor: "s", gap: 4, size: 11)
    // ray 1: parallel to the axis, then through (or away from) the focal point
    let hit1 = (0.0, h)
    seg(pt(ot), pt(hit1), w: 1.1)
    let d1 = if element == "plane_mirror" { (1.0, 0.0) } else { (calc.abs(f), -h * calc.abs(f) / f) }
    let out1 = flip(d1)
    let e1 = to-edge(hit1, out1)
    arrow(pt(hit1), pt(lerp(hit1, e1, 0.55)), w: 1.1, size: 6)
    seg(pt(lerp(hit1, e1, 0.55)), pt(e1), w: 1.1)
    // ray 2: through the optical centre (lens) or to the pole (mirror)
    let d2 = (u, -h)
    let out2 = flip(d2)
    seg(pt(ot), (X(0), Y(0)), w: 1.1)
    let e2 = to-edge((0.0, 0.0), out2)
    arrow((X(0), Y(0)), pt(lerp((0.0, 0.0), e2, 0.55)), w: 1.1, size: 6)
    seg(pt(lerp((0.0, 0.0), e2, 0.55)), pt(e2), w: 1.1)
    if not at-infinity and calc.abs(ix) <= 6 * f0 + 0.001 {
      let real = v > 0
      if not real {
        // virtual image: trace the rays back behind the lens or mirror as dashed lines
        seg(pt(hit1), pt((ix, hi)), w: 0.9, dash: "dashed")
        seg((X(0), Y(0)), pt((ix, hi)), w: 0.9, dash: "dashed")
      }
      let ib = pt((ix, 0.0))
      let it = pt((ix, hi))
      if real { arrow(ib, it, w: 1.6, size: 7) } else { arrow(ib, it, w: 1.3, dash: "dashed", size: 7) }
      label-at(if hi >= 0 { it } else { it }, field(spec, "image_label", if real { "image (real)" } else { "image (virtual)" }), anchor: if hi >= 0 { "n" } else { "s" }, gap: 4, size: 11)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// wave: transverse or longitudinal, with wavelength and amplitude marked

#let wave(spec) = {
  let W = 340
  let H = 190
  let type = text-of(field(spec, "type", "transverse"))
  let cycles = calc.max(1, calc.min(4, num(field(spec, "cycles", 2), 2.0)))
  let x0 = 30
  let x1 = W - 26
  let lam = (x1 - x0) / cycles
  let mid = 100
  let A = 48
  canvas(W, H, {
    if type == "longitudinal" {
      let n = int(cycles * 14)
      for i in range(n + 1) {
        let base = x0 + i * (x1 - x0) / n
        let x = base - 7 * calc.sin(2 * calc.pi * (base - x0) / lam)
        seg((x, mid - 40), (x, mid + 40), w: 1, amp: 0.3)
      }
      for k in range(int(cycles)) {
        let xc = x0 + k * lam
        label-at((xc + 1, mid + 40), "C", anchor: "s", gap: 4, size: 11)
        label-at((xc + lam / 2, mid + 40), "R", anchor: "s", gap: 4, size: 11)
      }
      arrow((x0, mid - 54), (x0 + lam, mid - 54), w: 1, both: true, size: 6)
      label-at((x0 + lam / 2, mid - 54), field(spec, "wavelength_label", "λ"), anchor: "n", gap: 3, size: 13)
      label-at(((x0 + x1) / 2, mid + 66), "C = compression,   R = rarefaction", size: 11)
    } else {
      arrow((x0 - 6, mid), (x1 + 14, mid), w: 1)
      label-at((x1 + 14, mid), field(spec, "x_label", "distance"), anchor: "s", gap: 5, size: 11)
      let n = int(cycles * 24)
      smooth(range(n + 1).map(i => (x0 + i * (x1 - x0) / n, mid - A * calc.sin(2 * calc.pi * i / 24))), w: 1.6)
      let crest = x0 + lam / 4
      arrow((crest, mid - A - 14), (crest + lam, mid - A - 14), w: 1, both: true, size: 6)
      label-at((crest + lam / 2, mid - A - 14), field(spec, "wavelength_label", "λ (wavelength)"), anchor: "n", gap: 3, size: 12)
      let trough = x0 + 3 * lam / 4
      seg((crest + 3, mid), (crest + 3, mid - A), w: 0.8, dash: "dashed", amp: 0.2)
      arrow((trough + lam * 0.18, mid), (trough + lam * 0.18, mid + A), w: 1, both: true, size: 5)
      label-at((trough + lam * 0.18, mid + A / 2), field(spec, "amplitude_label", "A (amplitude)"), anchor: "e", gap: 5, size: 11)
      label-at((crest, mid - A), "crest", anchor: "w", gap: 6, size: 10)
      label-at((trough, mid + A), "trough", anchor: "w", gap: 6, size: 10)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// flow: processes and cycles (biology, chemistry, economics), boxes joined by arrows

#let rough-box(c, w, h) = {
  let (x, y) = c
  polyline(((x - w / 2, y - h / 2), (x + w / 2, y - h / 2), (x + w / 2, y + h / 2), (x - w / 2, y + h / 2)), w: 1.2, closed: true)
}

// where the line from the centre of a w x h box towards p leaves the box
#let box-edge(c, w, h, p) = {
  let d = sub(p, c)
  let tx = if calc.abs(d.at(0)) < 0.001 { 1e9 } else { (w / 2 + 3) / calc.abs(d.at(0)) }
  let ty = if calc.abs(d.at(1)) < 0.001 { 1e9 } else { (h / 2 + 3) / calc.abs(d.at(1)) }
  add(c, mul(d, calc.min(tx, ty, 1)))
}

#let flow(spec) = {
  let nodes = list-of(field(spec, "nodes", ())).slice(0, calc.min(list-of(field(spec, "nodes", ())).len(), 8))
  let edges = list-of(field(spec, "edges", ()))
  if nodes.len() == 0 { return canvas(120, 40, []) }
  let layout = text-of(field(spec, "layout", "row"))
  let n = nodes.len()
  let bw = if layout == "cycle" { 92 } else if layout == "column" { 150 } else { calc.min(96, 300 / n - 14) }
  let bh = 40
  let (W, H, centres) = if layout == "cycle" {
    let R = calc.max(70, n * 17)
    let W = 2 * R + bw + 20
    let H = 2 * R + bh + 20
    (W, H, range(n).map(i => polar((W / 2, H / 2), R, 90 - i * 360 / n)))
  } else if layout == "column" {
    (200, n * (bh + 30) + 10, range(n).map(i => (100, 25 + i * (bh + 30))))
  } else {
    let W = n * (bw + 26) + 10
    (calc.max(W, 120), 90, range(n).map(i => (18 + bw / 2 + i * (bw + 26), 45)))
  }
  let index = (:)
  for (i, nd) in nodes.enumerate() { index.insert(text-of(field(nd, "id", str(i + 1))), i) }
  let edges = if edges.len() == 0 and layout != "cycle" {
    range(n - 1).map(i => (from: text-of(field(nodes.at(i), "id", str(i + 1))), to: text-of(field(nodes.at(i + 1), "id", str(i + 2)))))
  } else if edges.len() == 0 {
    range(n).map(i => (from: text-of(field(nodes.at(i), "id", str(i + 1))), to: text-of(field(nodes.at(calc.rem(i + 1, n)), "id", str(calc.rem(i + 1, n) + 1)))))
  } else { edges }
  canvas(W, H, {
    for (i, nd) in nodes.enumerate() {
      let c = centres.at(i)
      rough-box(c, bw, bh)
      place(top + left, dx: (c.at(0) - bw / 2 + 3) * 1pt, dy: (c.at(1) - bh / 2) * 1pt, box(width: (bw - 6) * 1pt, height: bh * 1pt, align(center + horizon, write(field(nd, "label", ""), size: 11))))
    }
    for e in edges {
      let i = index.at(text-of(field(e, "from", "")), default: none)
      let j = index.at(text-of(field(e, "to", "")), default: none)
      if i == none or j == none or i == j { continue }
      let (p, q) = (centres.at(i), centres.at(j))
      let a = box-edge(p, bw, bh, q)
      let b = box-edge(q, bw, bh, p)
      arrow(a, b, w: 1.2, size: 7)
      label-toward(lerp(a, b, 0.5), perp(sub(b, a)), field(e, "label", ""), dist: 10, size: 10)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// timeline: events in order along a line

#let timeline(spec) = {
  let events = list-of(field(spec, "events", ())).slice(0, calc.min(list-of(field(spec, "events", ())).len(), 8))
  let n = calc.max(events.len(), 1)
  let W = calc.max(320, n * 76)
  let H = 190
  let y = 95
  canvas(W, H, {
    arrow((10, y), (W - 8, y), w: 1.3)
    for (i, e) in events.enumerate() {
      let x = 40 + i * (W - 70) / calc.max(n - 1, 1)
      dot((x, y), r: 3)
      label-at((x, y), field(e, "when", ""), anchor: if calc.rem(i, 2) == 0 { "s" } else { "n" }, gap: 5, size: 12)
      let ty = if calc.rem(i, 2) == 0 { y - 14 } else { y + 14 }
      seg((x, y), (x, ty), w: 0.8, amp: 0.2)
      place(top + left, dx: (x - 36) * 1pt, dy: (if calc.rem(i, 2) == 0 { 4 } else { y + 34 }) * 1pt, box(width: 72pt, height: 58pt, align(center + if calc.rem(i, 2) == 0 { bottom } else { top }, write(field(e, "text", ""), size: 10))))
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// atom: Bohr model with electron shells

#let atom(spec) = {
  let shells = list-of(field(spec, "shells", (2, 8, 1))).slice(0, calc.min(list-of(field(spec, "shells", (2, 8, 1))).len(), 5))
  let R = 26 + shells.len() * 22
  let W = 2 * R + 40
  let H = 2 * R + 30
  let c = (W / 2, H / 2)
  canvas(W, H, {
    circle-at(c, 20, w: 1.3, fill: rgb("#fff1a8"))
    label-at(c, field(spec, "nucleus", field(spec, "symbol", "")), size: 11)
    for (i, count) in shells.enumerate() {
      let r = 34 + i * 22
      circle-at(c, r, w: 1)
      let k = int(calc.max(0, calc.min(32, num(count, 0))))
      for j in range(k) {
        let p = polar(c, r, 90 + j * 360 / calc.max(k, 1) + i * 17)
        place(top + left, dx: (p.at(0) - 3.4) * 1pt, dy: (p.at(1) - 3.4) * 1pt, circle(radius: 3.4pt, fill: pen, stroke: none))
      }
    }
    label-at((W - 8, 14), field(spec, "symbol", ""), anchor: "w", gap: 0, size: 16)
  })
}

// ---------------------------------------------------------------------------------------------------------
// particles: solid, liquid and gas boxes

#let particles(spec) = {
  let boxes = list-of(field(spec, "boxes", ((state: "solid", label: "solid"), (state: "liquid", label: "liquid"), (state: "gas", label: "gas"))))
  let boxes = boxes.slice(0, calc.min(boxes.len(), 4))
  let bw = 92
  let W = boxes.len() * (bw + 18) + 10
  let H = 140
  canvas(W, H, {
    for (i, b) in boxes.enumerate() {
      let x = 14 + i * (bw + 18)
      let y = 12
      polyline(((x, y), (x + bw, y), (x + bw, y + 92), (x, y + 92)), w: 1.2, closed: true)
      let state = text-of(field(b, "state", "solid"))
      let r = 6.4
      if state == "solid" {
        for row in range(6) { for col in range(6) {
          circle-at((x + 13 + col * 13.2, y + 92 - 9 - row * 13.2), r, w: 1)
        } }
      } else if state == "liquid" {
        for row in range(4) { for col in range(6) {
          let s = i * 31 + row * 7 + col
          if rnd(s) < 0.12 { continue }
          circle-at((x + 12 + col * 13.4 + (rnd(s + 0.5) - 0.5) * 4, y + 92 - 8 - row * 12.8 + (rnd(s + 0.9) - 0.5) * 3), r, w: 1)
        } }
      } else {
        for k in range(7) {
          let s = i * 17 + k * 3.3
          let p = (x + 14 + rnd(s) * (bw - 28), y + 14 + rnd(s + 1.1) * 64)
          circle-at(p, r, w: 1)
          let a = rnd(s + 2.2) * 360
          arrow(polar(p, r + 2, a), polar(p, r + 13, a), w: 0.8, size: 4)
        }
      }
      label-at((x + bw / 2, y + 92), field(b, "label", state), anchor: "s", gap: 8, size: 12)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// apparatus: laboratory glassware in a row, with liquid levels

#let liquid(pts) = fill-poly(pts, fill: hatch)

#let vessel(kind, x, base, level) = {
  // returns nothing; draws one item standing on `base` centred at x
  let lv = calc.max(0, calc.min(1, level))
  if kind == "beaker" {
    polyline(((x - 26, base - 70), (x - 24, base), (x + 24, base), (x + 26, base - 70)), w: 1.3)
    seg((x - 26, base - 70), (x - 31, base - 74), w: 1.3)
    if lv > 0 { let ly = base - 66 * lv; liquid(((x - 24, ly), (x + 24, ly), (x + 24, base), (x - 24, base))); seg((x - 24, ly), (x + 24, ly), w: 0.9) }
    for i in range(3) { seg((x + 14, base - 18 - i * 16), (x + 24, base - 18 - i * 16), w: 0.7, amp: 0.1) }
  } else if kind == "conical_flask" {
    polyline(((x - 7, base - 88), (x - 7, base - 62), (x - 32, base), (x + 32, base), (x + 7, base - 62), (x + 7, base - 88)), w: 1.3)
    if lv > 0 {
      let ly = base - 58 * lv
      let half = 32 - (25 * (base - ly) / 62)
      liquid(((x - half, ly), (x + half, ly), (x + 32, base), (x - 32, base)))
      seg((x - half, ly), (x + half, ly), w: 0.9)
    }
  } else if kind == "round_flask" {
    seg((x - 7, base - 96), (x - 7, base - 58), w: 1.3)
    seg((x + 7, base - 96), (x + 7, base - 58), w: 1.3)
    circle-at((x, base - 30), 30, w: 1.3)
    if lv > 0 { let ly = base - 52 * lv; let hw = calc.sqrt(calc.max(0, 900 - calc.pow(ly - (base - 30), 2))); liquid(((x - hw, ly), (x + hw, ly), (x + 20, base - 8), (x, base), (x - 20, base - 8))); seg((x - hw, ly), (x + hw, ly), w: 0.9) }
  } else if kind == "test_tube" {
    polyline(((x - 10, base - 96), (x - 10, base - 10)), w: 1.3)
    polyline(((x + 10, base - 96), (x + 10, base - 10)), w: 1.3)
    smooth(((x - 10, base - 10), (x, base), (x + 10, base - 10)), w: 1.3)
    if lv > 0 { let ly = base - 10 - 80 * lv; liquid(((x - 10, ly), (x + 10, ly), (x + 10, base - 10), (x, base), (x - 10, base - 10))); seg((x - 10, ly), (x + 10, ly), w: 0.9) }
  } else if kind == "measuring_cylinder" {
    polyline(((x - 12, base - 104), (x - 12, base - 6), (x + 12, base - 6), (x + 12, base - 104)), w: 1.3)
    seg((x - 22, base), (x + 22, base), w: 1.4)
    for i in range(9) { seg((x + 4, base - 14 - i * 10), (x + 12, base - 14 - i * 10), w: 0.7, amp: 0.1) }
    if lv > 0 { let ly = base - 6 - 94 * lv; liquid(((x - 12, ly), (x + 12, ly), (x + 12, base - 6), (x - 12, base - 6))); seg((x - 12, ly), (x + 12, ly), w: 0.9) }
  } else if kind == "burette" {
    polyline(((x - 6, base - 150), (x - 6, base - 40), (x - 2, base - 28)), w: 1.2)
    polyline(((x + 6, base - 150), (x + 6, base - 40), (x + 2, base - 28)), w: 1.2)
    seg((x - 12, base - 44), (x + 12, base - 44), w: 2)
    for i in range(10) { seg((x - 6, base - 140 + i * 10), (x, base - 140 + i * 10), w: 0.6, amp: 0.1) }
    if lv > 0 { let ly = base - 48 - 96 * lv; liquid(((x - 6, ly), (x + 6, ly), (x + 6, base - 48), (x - 6, base - 48))); seg((x - 6, ly), (x + 6, ly), w: 0.9) }
  } else if kind == "funnel" {
    polyline(((x - 30, base - 80), (x - 5, base - 46), (x - 5, base - 10)), w: 1.3)
    polyline(((x + 30, base - 80), (x + 5, base - 46), (x + 5, base - 10)), w: 1.3)
    seg((x - 30, base - 80), (x + 30, base - 80), w: 1)
  } else if kind == "thermometer" {
    polyline(((x - 4, base - 110), (x - 4, base - 14)), w: 1.2)
    polyline(((x + 4, base - 110), (x + 4, base - 14)), w: 1.2)
    smooth(((x - 4, base - 110), (x, base - 114), (x + 4, base - 110)), w: 1.2)
    circle-at((x, base - 8), 7, w: 1.2, fill: pen-light)
    if lv > 0 { place(top + left, dx: (x - 1.5) * 1pt, dy: (base - 14 - 92 * lv) * 1pt, rect(width: 3pt, height: (92 * lv) * 1pt, fill: pen-light, stroke: none)) }
    for i in range(8) { seg((x + 4, base - 24 - i * 11), (x + 9, base - 24 - i * 11), w: 0.6, amp: 0.1) }
  } else if kind == "bunsen_burner" {
    polyline(((x - 6, base - 70), (x - 6, base - 12), (x - 24, base - 6), (x - 24, base), (x + 24, base), (x + 24, base - 6), (x + 6, base - 12), (x + 6, base - 70)), w: 1.3)
    seg((x + 6, base - 20), (x + 26, base - 20), w: 1.1)
    smooth(((x - 6, base - 72), (x - 9, base - 92), (x, base - 112), (x + 9, base - 92), (x + 6, base - 72)), w: 1.1)
    smooth(((x - 3, base - 74), (x, base - 94), (x + 3, base - 74)), w: 0.9)
  } else if kind == "evaporating_dish" {
    smooth(((x - 34, base - 24), (x - 22, base - 4), (x, base), (x + 22, base - 4), (x + 34, base - 24)), w: 1.3)
    if lv > 0 { liquid(((x - 26, base - 14), (x + 26, base - 14), (x + 18, base - 4), (x, base - 1), (x - 18, base - 4))) }
  } else {
    polyline(((x - 26, base - 70), (x - 24, base), (x + 24, base), (x + 26, base - 70)), w: 1.3)
  }
}

#let apparatus(spec) = {
  let items = list-of(field(spec, "items", ((type: "beaker", label: "beaker", fill: 0.5),)))
  let items = items.slice(0, calc.min(items.len(), 5))
  let step = 92
  let W = items.len() * step + 30
  let H = 210
  let base = 170
  canvas(W, H, {
    seg((6, base), (W - 6, base), w: 1, amp: 0.4)
    for (i, it) in items.enumerate() {
      let x = 20 + step / 2 + i * step
      let lv = num(field(it, "fill", 0), 0.0)
      vessel(text-of(field(it, "type", "beaker")), x, base, lv)
      label-at((x, base), field(it, "label", ""), anchor: "s", gap: 6, size: 11)
      let liq = text-of(field(it, "liquid", ""))
      if liq != "" and lv > 0 {
        let ly = base - 30 * lv - 8
        arrow((x + 44, ly - 26), (x + 8, ly), w: 0.9, size: 5)
        label-at((x + 44, ly - 26), liq, anchor: "n", gap: 2, size: 10)
      }
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// bars: bar charts and histograms

#let bars(spec) = {
  let cats = list-of(field(spec, "categories", ()))
  let vals = list-of(field(spec, "values", ())).map(v => num(v, 0.0))
  let n = calc.min(cats.len(), vals.len(), 10)
  let W = 330
  let H = 220
  let (ml, mb, mt) = (40, 40, 20)
  let top = if n == 0 { 1.0 } else { calc.max(..vals.slice(0, n), 0.0001) * 1.12 }
  let Y(v) = H - mb - v / top * (H - mb - mt)
  let slot = (W - ml - 16) / calc.max(n, 1)
  canvas(W, H, {
    arrow((ml, H - mb + 2), (ml, mt - 10), w: 1.2)
    arrow((ml - 2, H - mb), (W - 6, H - mb), w: 1.2)
    label-at((ml, mt - 10), field(spec, "y_label", ""), anchor: "e", gap: 6, size: 11)
    label-at((W - 6, H - mb), field(spec, "x_label", ""), anchor: "n", gap: 6, size: 11)
    let st = nice-step(top)
    let j = 1
    while j * st <= top {
      seg((ml - 3, Y(j * st)), (ml + 3, Y(j * st)), w: 0.9, amp: 0.2)
      label-at((ml - 3, Y(j * st)), fmt(j * st), anchor: "w", gap: 3, size: 10)
      j += 1
    }
    for i in range(n) {
      let x = ml + 8 + i * slot
      let bw = slot * (if field(spec, "histogram", false) == true { 1.0 } else { 0.62 })
      let x = if field(spec, "histogram", false) == true { x - 8 } else { x + (slot - bw) / 2 - 4 }
      let pts = ((x, H - mb), (x, Y(vals.at(i))), (x + bw, Y(vals.at(i))), (x + bw, H - mb))
      fill-poly(pts)
      polyline(pts, w: 1.2)
      label-at((x + bw / 2, H - mb), cats.at(i), anchor: "s", gap: 4, size: 10)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------
// sketch: free drawing on a 100 x 100 grid (y up) for anything the other kinds do not cover,
// such as a labelled cell, a leaf, the heart, a map or an experiment set-up.

#let sketch(spec) = {
  let S = 2.6
  let W = 100 * S + 120
  let H = 100 * S + 60
  let M(p) = { let q = pair(p, (50.0, 50.0)); (60 + q.at(0) * S, 30 + (100 - q.at(1)) * S) }
  canvas(W, H, {
    for e in list-of(field(spec, "shapes", ())).slice(0, calc.min(list-of(field(spec, "shapes", ())).len(), 40)) {
      let shape = text-of(field(e, "shape", "line"))
      let dash = if field(e, "dashed", false) == true { "dashed" } else { none }
      let fill = if field(e, "shaded", false) == true { hatch } else { none }
      let pts = list-of(field(e, "points", ())).map(M)
      if shape == "line" and pts.len() >= 2 { polyline(pts, dash: dash) }
      else if shape == "arrow" and pts.len() >= 2 { polyline(pts.slice(0, -1) + (pts.last(),), dash: dash); head(pts.last(), pts.at(-2), size: 7) }
      else if shape == "curve" and pts.len() >= 2 { smooth(pts, dash: dash) }
      else if shape == "polygon" and pts.len() >= 3 { if fill != none { fill-poly(pts) }; polyline(pts, closed: true, dash: dash) }
      else if shape == "closed_curve" and pts.len() >= 3 { smooth(pts, closed: true, fill: fill, w: 1.2) }
      else if shape == "circle" { circle-at(M(field(e, "at", (50, 50))), num(field(e, "r", 10), 10.0) * S, fill: fill) }
      else if shape == "ellipse" { ellipse-at(M(field(e, "at", (50, 50))), num(field(e, "rx", 20), 20.0) * S, num(field(e, "ry", 10), 10.0) * S, fill: fill) }
      else if shape == "rect" and pts.len() >= 2 {
        let (a, b) = (pts.at(0), pts.at(1))
        let r = ((a.at(0), a.at(1)), (b.at(0), a.at(1)), (b.at(0), b.at(1)), (a.at(0), b.at(1)))
        if fill != none { fill-poly(r) }
        polyline(r, closed: true, dash: dash)
      }
      else if shape == "dot" { dot(M(field(e, "at", (50, 50)))) }
      else if shape == "text" { label-at(M(field(e, "at", (50, 50))), field(e, "text", ""), size: 12) }
    }
    // labels with leader lines, the usual way to name parts of a structure
    for l in list-of(field(spec, "labels", ())).slice(0, calc.min(list-of(field(spec, "labels", ())).len(), 14)) {
      let p = M(field(l, "point", (50, 50)))
      let t = M(field(l, "text_at", (95, 50)))
      seg(t, p, w: 0.8, amp: 0.3)
      dot(p, r: 1.4)
      label-at(t, field(l, "text", ""), anchor: if t.at(0) >= p.at(0) { "e" } else { "w" }, gap: 3, size: 11)
    }
  })
}

// ---------------------------------------------------------------------------------------------------------

#let kinds = (
  graph: graph, axes: axes, geometry: geometry, forces: forces, vectors: vectors, motion: motion,
  circuit: circuit, rays: rays, wave: wave, flow: flow, timeline: timeline, atom: atom,
  particles: particles, apparatus: apparatus, bars: bars, sketch: sketch,
)

// Draws one diagram with its optional title and caption. Unknown kinds draw nothing.
#let diagram(spec, width: none) = {
  if type(spec) != dictionary { return [] }
  let draw = kinds.at(text-of(field(spec, "kind", "")), default: none)
  if draw == none { return [] }
  let body = draw(spec)
  let title = text-of(field(spec, "title", ""))
  let caption = text-of(field(spec, "caption", ""))
  block(breakable: false, width: if width == none { auto } else { width }, {
    set align(center)
    if title != "" { block(below: 0.4em, underline(stroke: 0.8pt + pen, offset: 2.5pt, write(title, size: 13))) }
    layout(size => {
      let m = measure(body)
      if size.width < 1e6pt and m.width > size.width { scale(size.width / m.width * 100%, reflow: true, body) } else { body }
    })
    if caption != "" { block(above: 0.5em, width: 92%, write(caption, size: 11)) }
  })
}
