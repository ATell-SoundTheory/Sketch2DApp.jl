// Viewport (pan and zoom, y up), SVG rendering and picking in screen space.

import type { Model } from "./model";
import type { Constraint, Entity, Shape, XY } from "./protocol";

export class Viewport {
  scale = 8; // pixels per sketch unit
  ox = 0; // screen position of the world origin
  oy = 0;
  width = 800;
  height = 600;

  toScreen([x, y]: XY): XY {
    return [this.ox + x * this.scale, this.oy - y * this.scale];
  }
  toWorld([sx, sy]: XY): XY {
    return [(sx - this.ox) / this.scale, (this.oy - sy) / this.scale];
  }
  zoomAt([sx, sy]: XY, factor: number): void {
    const s = Math.min(1e5, Math.max(1e-3, this.scale * factor));
    const f = s / this.scale;
    this.ox = sx - (sx - this.ox) * f;
    this.oy = sy - (sy - this.oy) * f;
    this.scale = s;
  }
  fit(points: XY[], margin = 40): void {
    if (points.length === 0) {
      this.scale = 8;
      this.ox = this.width / 2;
      this.oy = this.height / 2;
      return;
    }
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(x1 - x0, 1e-6);
    const h = Math.max(y1 - y0, 1e-6);
    this.scale = Math.min((this.width - 2 * margin) / w, (this.height - 2 * margin) / h, 200);
    this.ox = this.width / 2 - ((x0 + x1) / 2) * this.scale;
    this.oy = this.height / 2 + ((y0 + y1) / 2) * this.scale;
  }
}

// --- geometry helpers ---------------------------------------------------------------------

export const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
  return dist(p, [a[0] + t * dx, a[1] + t * dy]);
}

function inSweep(theta: number, start: number, sweep: number): boolean {
  const d = (((Math.sign(sweep) * (theta - start)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return d <= Math.abs(sweep) + 1e-9;
}

/** Distance in world units from p to a shape. */
export function distToShape(p: XY, sh: Shape): number {
  if (sh.type === "segment") return distToSegment(p, sh.a!, sh.b!);
  const c = sh.center!;
  const r = sh.radius!;
  if (sh.type === "circle" || inSweep(Math.atan2(p[1] - c[1], p[0] - c[0]), sh.start!, sh.sweep!))
    return Math.abs(dist(p, c) - r);
  const e1: XY = [c[0] + r * Math.cos(sh.start!), c[1] + r * Math.sin(sh.start!)];
  const t = sh.start! + sh.sweep!;
  return Math.min(dist(p, e1), dist(p, [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]));
}

export function lineDir(e: Entity): XY {
  return [Math.cos(e.angle!), Math.sin(e.angle!)];
}

/** Points used to fit the view. */
export function extentPoints(m: Model): XY[] {
  const pts: XY[] = [];
  const add = (sh: Shape) => {
    if (sh.type === "segment") pts.push(sh.a!, sh.b!);
    else {
      const [cx, cy] = sh.center!;
      const r = sh.radius!;
      pts.push([cx - r, cy - r], [cx + r, cy + r]);
    }
  };
  for (const e of m.entities.values()) {
    if (e.type === "point") pts.push(e.xy!);
    else if (e.shape) add(e.shape);
  }
  for (const f of m.features.values()) f.shapes?.forEach(add);
  return pts;
}

// --- rendering ----------------------------------------------------------------------------

export interface RenderState {
  selection: number[];
  hover: number | null;
  selectedConstraint: number | null;
  highlight: Set<number>; // entities of the hovered or selected constraint
  preview: string; // extra SVG for tool previews (screen coordinates)
  showConstraints: boolean;
}

const fmt = (v: number) => v.toFixed(2);

function shapePath(v: Viewport, sh: Shape): string {
  if (sh.type === "segment") {
    const [a, b] = [v.toScreen(sh.a!), v.toScreen(sh.b!)];
    return `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`;
  }
  const c = sh.center!;
  const r = sh.radius!;
  const R = r * v.scale;
  if (sh.type === "circle" || Math.abs(sh.sweep!) >= 2 * Math.PI - 1e-9) {
    const [sx, sy] = v.toScreen(c);
    return `M${fmt(sx + R)} ${fmt(sy)}A${fmt(R)} ${fmt(R)} 0 1 0 ${fmt(sx - R)} ${fmt(sy)}A${fmt(R)} ${fmt(R)} 0 1 0 ${fmt(sx + R)} ${fmt(sy)}`;
  }
  const t0 = sh.start!;
  const t1 = t0 + sh.sweep!;
  const a = v.toScreen([c[0] + r * Math.cos(t0), c[1] + r * Math.sin(t0)]);
  const b = v.toScreen([c[0] + r * Math.cos(t1), c[1] + r * Math.sin(t1)]);
  const large = Math.abs(sh.sweep!) > Math.PI ? 1 : 0;
  const flag = sh.sweep! > 0 ? 0 : 1; // the y flip reverses the sweep direction
  return `M${fmt(a[0])} ${fmt(a[1])}A${fmt(R)} ${fmt(R)} 0 ${large} ${flag} ${fmt(b[0])} ${fmt(b[1])}`;
}

function linePath(v: Viewport, e: Entity): string {
  const p = e.xy!;
  const d = lineDir(e);
  const L = (v.width + v.height) / v.scale; // long enough to cross the view
  const c = v.toWorld([v.width / 2, v.height / 2]);
  const t = (c[0] - p[0]) * d[0] + (c[1] - p[1]) * d[1];
  const m: XY = [p[0] + t * d[0], p[1] + t * d[1]];
  const a = v.toScreen([m[0] - L * d[0], m[1] - L * d[1]]);
  const b = v.toScreen([m[0] + L * d[0], m[1] + L * d[1]]);
  return `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function entityClass(e: Entity, st: RenderState, conflicting: Set<number>): string {
  const cls = ["ent", `st-${conflicting.has(e.id) ? "over" : (e.status ?? "under")}`];
  if (e.construction) cls.push("construction");
  if (st.selection.includes(e.id)) cls.push("selected");
  if (st.hover === e.id) cls.push("hover");
  if (st.highlight.has(e.id)) cls.push("highlight");
  return cls.join(" ");
}

/** Label anchor (world) and text of a dimensional constraint, or a glyph position. */
export function constraintLabel(m: Model, c: Constraint): { at: XY; text: string; dim: boolean } | null {
  const P = (k: string) => m.xy(c[k] as number);
  const mid = (a?: XY, b?: XY): XY | undefined => (a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : undefined);
  const ent = (k: string) => m.entities.get(c[k] as number);
  const anchorOf = (e?: Entity): XY | undefined => {
    if (!e) return undefined;
    if (e.type === "point" || e.type === "line") return e.xy;
    const sh = e.shape!;
    if (sh.type === "segment") return mid(sh.a, sh.b);
    if (sh.type === "circle") return [sh.center![0], sh.center![1] + sh.radius!];
    const t = sh.start! + sh.sweep! / 2;
    return [sh.center![0] + sh.radius! * Math.cos(t), sh.center![1] + sh.radius! * Math.sin(t)];
  };
  const num = (x: number) => (Math.abs(x - Math.round(x)) < 1e-9 ? String(Math.round(x)) : x.toFixed(2));
  switch (c.type) {
    case "Distance": {
      const a = ent("a");
      const at = c.b == null ? anchorOf(a) : m.isPoint(c.b as number) ? mid(P("a"), P("b")) : mid(P("a"), anchorOf(ent("b")));
      return at ? { at, text: num(c.d as number), dim: true } : null;
    }
    case "HorizontalDistance":
    case "VerticalDistance": {
      const at = mid(P("a"), P("b"));
      return at ? { at, text: (c.type[0] === "H" ? "↔ " : "↕ ") + num(c.d as number), dim: true } : null;
    }
    case "Radius":
    case "Diameter": {
      const e = ent("c");
      if (!e?.shape) return null;
      const sh = e.shape;
      const t = sh.type === "arc" ? sh.start! + sh.sweep! / 2 : Math.PI / 4;
      const at: XY = [sh.center![0] + sh.radius! * Math.cos(t), sh.center![1] + sh.radius! * Math.sin(t)];
      return { at, text: (c.type === "Radius" ? "R" : "⌀") + num((c.type === "Radius" ? c.r : c.d) as number), dim: true };
    }
    case "Angle": {
      const at = c.v != null ? P("v") : mid(anchorOf(ent("a")), anchorOf(ent("b")));
      return at ? { at, text: num(((c.angle as number) * 180) / Math.PI) + "°", dim: true } : null;
    }
  }
  const glyphs: Record<string, string> = {
    Horizontal: "H", Vertical: "V", Parallel: "∥", Perpendicular: "⊥", Collinear: "—", Tangent: "T",
    Coincident: "●", PointOn: "∈", Midpoint: "M", Concentric: "◎", Equal: "=", Symmetry: "⇋", Fix: "⚓",
  };
  const g = glyphs[c.type];
  if (!g) return null;
  const at = anchorOf(ent(c.a != null ? "a" : c.p != null ? "p" : c.e != null ? "e" : "c"));
  return at ? { at, text: g, dim: false } : null;
}

export function render(svg: SVGSVGElement, v: Viewport, m: Model, st: RenderState): void {
  const conflicting = new Set<number>();
  for (const id of m.solve?.conflicting ?? []) {
    const c = m.constraints.get(id);
    if (c) m.refs(c).forEach((r) => conflicting.add(r));
  }
  const out: string[] = [];
  out.push(`<rect class="bg" x="0" y="0" width="${v.width}" height="${v.height}"/>`);
  // axes
  const [ax, ay] = v.toScreen([0, 0]);
  out.push(`<path class="axis" d="M0 ${fmt(ay)}H${v.width}M${fmt(ax)} 0V${v.height}"/>`);
  // derived features
  for (const f of m.features.values()) {
    const d = (f.shapes ?? []).map((sh) => shapePath(v, sh)).join("");
    const cls = st.selectedConstraint === f.id ? "feature selected" : "feature";
    out.push(`<path class="${cls}" data-feature="${f.id}" d="${d}"/>`);
  }
  // curves
  const ents = [...m.entities.values()];
  for (const e of ents) {
    if (e.type === "point") continue;
    const d = e.type === "line" ? linePath(v, e) : shapePath(v, e.shape!);
    out.push(`<path class="${entityClass(e, st, conflicting)}" data-id="${e.id}" d="${d}"/>`);
  }
  // points
  for (const e of ents) {
    if (e.type !== "point") continue;
    const [x, y] = v.toScreen(e.xy!);
    out.push(`<circle class="${entityClass(e, st, conflicting)} pt" data-id="${e.id}" cx="${fmt(x)}" cy="${fmt(y)}" r="3.5"/>`);
  }
  // constraint labels and glyphs, stacked per anchor
  const stacks = new Map<string, number>();
  for (const c of m.constraints.values()) {
    const lab = constraintLabel(m, c);
    if (!lab || (!lab.dim && !st.showConstraints)) continue;
    const [x, y] = v.toScreen(lab.at);
    const key = `${Math.round(x / 4)},${Math.round(y / 4)}`;
    const k = stacks.get(key) ?? 0;
    stacks.set(key, k + 1);
    const cls = ["label", lab.dim ? "dim" : "glyph"];
    if (st.selectedConstraint === c.id) cls.push("selected");
    if (m.solve?.conflicting.includes(c.id)) cls.push("conflict");
    out.push(`<text class="${cls.join(" ")}" data-constraint="${c.id}" x="${fmt(x + 8)}" y="${fmt(y - 8 - k * 14)}">${esc(lab.text)}</text>`);
  }
  out.push(st.preview);
  svg.innerHTML = out.join("");
}

// --- picking ------------------------------------------------------------------------------

/** The entity under the screen position, preferring points. */
export function pick(v: Viewport, m: Model, s: XY, tol = 7, filter: (e: Entity) => boolean = () => true): number | null {
  const w = v.toWorld(s);
  let best: number | null = null;
  let bestD = Infinity;
  let bestPt = false;
  for (const e of m.entities.values()) {
    if (!filter(e)) continue;
    let d: number;
    if (e.type === "point") d = dist(v.toScreen(e.xy!), s);
    else if (e.type === "line") {
      const p = e.xy!;
      const dir = lineDir(e);
      d = Math.abs(dir[0] * (w[1] - p[1]) - dir[1] * (w[0] - p[0])) * v.scale;
    } else d = distToShape(w, e.shape!) * v.scale;
    if (d > tol) continue;
    const pt = e.type === "point";
    if ((pt && !bestPt) || (pt === bestPt && d < bestD)) {
      best = e.id;
      bestD = d;
      bestPt = pt;
    }
  }
  return best;
}

export function pickFeature(v: Viewport, m: Model, s: XY, tol = 7): number | null {
  const w = v.toWorld(s);
  for (const f of m.features.values())
    if ((f.shapes ?? []).some((sh) => distToShape(w, sh) * v.scale <= tol)) return f.id;
  return null;
}
