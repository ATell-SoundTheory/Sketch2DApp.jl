// Viewport (pan and zoom, y up), SVG rendering and picking in screen space.

import { iconPaths } from "./icons";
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
  fit(points: XY[], margin = 70): void {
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
  /** Grid spacing in sketch units: 1, 2 or 5 × 10ⁿ, at least 12 pixels apart. */
  gridStep(): number {
    const target = 12 / this.scale;
    const e = Math.pow(10, Math.floor(Math.log10(target)));
    return [1, 2, 5, 10].map((k) => k * e).find((s) => s >= target)!;
  }
}

// --- geometry helpers ---------------------------------------------------------------------

export const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const add = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const mul = (a: XY, k: number): XY => [a[0] * k, a[1] * k];
const norm = (a: XY): XY => mul(a, 1 / (Math.hypot(a[0], a[1]) || 1));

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

/** A point and the unit direction of a line or segment. */
export function lineOf(e: Entity): { p: XY; d: XY } {
  if (e.type === "line") return { p: e.xy!, d: lineDir(e) };
  return { p: e.shape!.a!, d: norm(sub(e.shape!.b!, e.shape!.a!)) };
}

/** A representative point of an entity (midpoint of a curve, top of a circle). */
export function anchor(e: Entity): XY {
  if (e.type === "point" || e.type === "line") return e.xy!;
  const sh = e.shape!;
  if (sh.type === "segment") return mul(add(sh.a!, sh.b!), 0.5);
  if (sh.type === "circle") return [sh.center![0], sh.center![1] + sh.radius!];
  const t = sh.start! + sh.sweep! / 2;
  return [sh.center![0] + sh.radius! * Math.cos(t), sh.center![1] + sh.radius! * Math.sin(t)];
}

/** Points used to fit the view. */
export function extentPoints(m: Model): XY[] {
  const pts: XY[] = [];
  const addShape = (sh: Shape) => {
    if (sh.type === "segment") pts.push(sh.a!, sh.b!);
    else {
      const [cx, cy] = sh.center!;
      const r = sh.radius!;
      pts.push([cx - r, cy - r], [cx + r, cy + r]);
    }
  };
  for (const e of m.entities.values()) {
    if (e.type === "point") pts.push(e.xy!);
    else if (e.shape) addShape(e.shape);
  }
  for (const f of m.features.values()) f.shapes?.forEach(addShape);
  return pts;
}

// --- rendering ----------------------------------------------------------------------------

export interface RenderState {
  selection: number[];
  hover: number | null;
  selectedItem: number | null; // a constraint or feature
  hoverItem: number | null;
  highlight: Set<number>;
  preview: string; // extra SVG (screen coordinates)
  showConstraints: boolean;
  showDimensions: boolean;
  showPoints: boolean;
  showGrid: boolean;
}

const f1 = (v: number) => v.toFixed(1);
const P = (p: XY) => `${f1(p[0])} ${f1(p[1])}`;

function shapePath(v: Viewport, sh: Shape): string {
  if (sh.type === "segment") return `M${P(v.toScreen(sh.a!))}L${P(v.toScreen(sh.b!))}`;
  const c = sh.center!;
  const r = sh.radius!;
  const R = f1(r * v.scale);
  const full = sh.type === "circle" || Math.abs(sh.sweep!) >= 2 * Math.PI - 1e-9;
  const t0 = full ? 0 : sh.start!;
  const sweep = full ? 2 * Math.PI : sh.sweep!;
  // Arcs go out in pieces of at most a quarter turn: SVG finds an arc's center from its
  // rounded end points and radius, which is ill-conditioned near half turns (rounding
  // there moved the centers of half circles by pixels, stretching circles).
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const flag = sweep > 0 ? 0 : 1; // the y flip reverses the sweep direction
  const at = (t: number) => v.toScreen([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  let d = `M${P(at(t0))}`;
  for (let k = 1; k <= n; k++) d += `A${R} ${R} 0 0 ${flag} ${P(at(t0 + (sweep * k) / n))}`;
  return full ? d + "Z" : d;
}

function linePath(v: Viewport, e: Entity): string {
  const p = e.xy!;
  const d = lineDir(e);
  const L = (v.width + v.height) / v.scale;
  const c = v.toWorld([v.width / 2, v.height / 2]);
  const t = (c[0] - p[0]) * d[0] + (c[1] - p[1]) * d[1];
  const m: XY = [p[0] + t * d[0], p[1] + t * d[1]];
  return `M${P(v.toScreen([m[0] - L * d[0], m[1] - L * d[1]]))}L${P(v.toScreen([m[0] + L * d[0], m[1] + L * d[1]]))}`;
}

function gridSvg(v: Viewport): string {
  const s = v.gridStep();
  const [x0, y1] = v.toWorld([0, 0]);
  const [x1, y0] = v.toWorld([v.width, v.height]);
  const minor: string[] = [];
  const major: string[] = [];
  for (let k = Math.floor(x0 / s); k <= Math.ceil(x1 / s); k++) {
    const sx = f1(v.toScreen([k * s, 0])[0]);
    (k % 5 === 0 ? major : minor).push(`M${sx} 0V${v.height}`);
  }
  for (let k = Math.floor(y0 / s); k <= Math.ceil(y1 / s); k++) {
    const sy = f1(v.toScreen([0, k * s])[1]);
    (k % 5 === 0 ? major : minor).push(`M0 ${sy}H${v.width}`);
  }
  const [ax, ay] = v.toScreen([0, 0]);
  return `<path class="grid minor" d="${minor.join("")}"/><path class="grid major" d="${major.join("")}"/>` +
    `<path class="axis x" d="M0 ${f1(ay)}H${v.width}"/><path class="axis y" d="M${f1(ax)} 0V${v.height}"/>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
export const fmtNum = (x: number) => (Math.abs(x - Math.round(x)) < 1e-6 ? String(Math.round(x)) : String(Math.round(x * 100) / 100));

function entityClass(e: Entity, st: RenderState, conflicting: Set<number>): string {
  const cls = ["ent", `st-${conflicting.has(e.id) ? "over" : (e.status ?? "under")}`];
  if (e.construction) cls.push("construction");
  if (st.selection.includes(e.id)) cls.push("selected");
  if (st.hover === e.id) cls.push("hover");
  if (st.highlight.has(e.id)) cls.push("highlight");
  return cls.join(" ");
}

// --- dimensions ------------------------------------------------------------------------------

function arrow(tip: XY, dir: XY): string {
  const n: XY = [-dir[1], dir[0]];
  const base = add(tip, mul(dir, -8));
  return `M${P(tip)}L${P(add(base, mul(n, 3)))}L${P(add(base, mul(n, -3)))}Z`;
}

export type Place = Record<string, number>;

/** The geometry a dimension is drawn from, in sketch units. */
export type DimFrame =
  | { kind: "linear"; a: XY; b: XY; n: XY; from?: XY; text: string }
  | { kind: "radial"; center: XY; r: number; text: string; arc: { start: number; sweep: number } | null }
  | { kind: "angle"; vtx: XY; a0: number; angle: number; text: string };

function intersect(l1: { p: XY; d: XY }, l2: { p: XY; d: XY }): XY | null {
  const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
  if (Math.abs(den) < 1e-12) return null;
  const w = sub(l2.p, l1.p);
  return add(l1.p, mul(l1.d, (w[0] * l2.d[1] - w[1] * l2.d[0]) / den));
}

function linearFrame(a: XY, b: XY, text: string, from?: XY): DimFrame | null {
  if (dist(a, b) < 1e-9) return null;
  const u = norm(sub(b, a));
  let n: XY = [-u[1], u[0]];
  if (n[1] < -1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] < 0)) n = mul(n, -1); // above, or to the right
  return { kind: "linear", a, b, n, from, text };
}

/** Whether a dimension has a name of its own (not the default d<id>). */
export const customName = (c: Constraint) => typeof c.name === "string" && !/^d\d+$/.test(c.name);

/** The text of a dimension: measured ones in parentheses, named ones with their name. */
export function dimLabel(c: Constraint, value: string): string {
  if (c.reference) return `(${value})`;
  if (customName(c)) return `${c.name} = ${value}`;
  return c.expr ? `fx: ${value}` : value;
}

export function dimFrame(m: Model, c: Constraint): DimFrame | null {
  const f = rawFrame(m, c);
  if (f) f.text = dimLabel(c, f.text);
  return f;
}

function rawFrame(m: Model, c: Constraint): DimFrame | null {
  const ent = (k: string) => m.entities.get(c[k] as number);
  switch (c.type) {
    case "Distance": {
      const a = ent("a");
      if (!a) return null;
      const text = fmtNum(c.d as number);
      if (c.b == null) return a.shape ? linearFrame(a.shape.a!, a.shape.b!, text) : null;
      const b = ent("b");
      if (!b) return null;
      if (b.type === "point") return linearFrame(a.xy!, b.xy!, text);
      const l = lineOf(b);
      const t = (a.xy![0] - l.p[0]) * l.d[0] + (a.xy![1] - l.p[1]) * l.d[1];
      return linearFrame(a.xy!, add(l.p, mul(l.d, t)), text);
    }
    case "HorizontalDistance":
    case "VerticalDistance": {
      const a = ent("a")?.xy;
      const b = ent("b")?.xy;
      if (!a || !b) return null;
      const b2: XY = c.type === "HorizontalDistance" ? [b[0], a[1]] : [a[0], b[1]];
      return linearFrame(a, b2, fmtNum(Math.abs(c.d as number)), b);
    }
    case "Radius":
    case "Diameter": {
      const sh = ent("c")?.shape;
      if (!sh) return null;
      const text = (c.type === "Radius" ? "R" : "⌀") + fmtNum((c.type === "Radius" ? c.r : c.d) as number);
      return { kind: "radial", center: sh.center!, r: sh.radius!, text, arc: sh.type === "arc" ? { start: sh.start!, sweep: sh.sweep! } : null };
    }
    case "Angle": {
      let vtx: XY | null;
      let d1: XY;
      if (c.v != null) {
        vtx = ent("v")?.xy ?? null;
        const pa = ent("a")?.xy;
        if (!vtx || !pa) return null;
        d1 = norm(sub(pa, vtx));
      } else {
        const ea = ent("a");
        const eb = ent("b");
        if (!ea || !eb) return null;
        const l1 = lineOf(ea);
        vtx = intersect(l1, lineOf(eb));
        d1 = l1.d;
      }
      if (!vtx) return null;
      const angle = c.angle as number;
      return { kind: "angle", vtx, a0: Math.atan2(d1[1], d1[0]), angle, text: `${fmtNum((angle * 180) / Math.PI)}°` };
    }
  }
  return null;
}

// defaults, in pixels so that new dimensions look the same at every zoom level
const DEFAULT_OFFSET = 26;
const DEFAULT_ARC = 38;

/** The placement that puts a dimension's text at the world position w. */
export function placementAt(f: DimFrame, w: XY): Place {
  if (f.kind === "linear") return { offset: (w[0] - f.a[0]) * f.n[0] + (w[1] - f.a[1]) * f.n[1] };
  if (f.kind === "radial") return { angle: Math.atan2(w[1] - f.center[1], w[0] - f.center[0]) };
  return { radius: Math.max(dist(w, f.vtx), 1e-9) };
}

interface Box {
  x: number; // center, screen
  y: number;
  w: number;
  h: number;
}

/** Where the label of a dimension is drawn (screen), as in dimSvg. */
function labelBox(v: Viewport, f: DimFrame, place: Place | undefined): Box {
  const S = (p: XY) => v.toScreen(p);
  const w = f.text.length * 7.4 + 8;
  if (f.kind === "linear") {
    const o = place?.offset ?? DEFAULT_OFFSET / v.scale;
    const sa2 = S(add(f.a, mul(f.n, o)));
    const sb2 = S(add(f.b, mul(f.n, o)));
    const out = norm(sub(sa2, S(f.a)));
    const m = mul(add(sa2, sb2), 0.5);
    return { x: m[0], y: m[1] + (out[1] <= 0 ? -5 : 14) - 4, w, h: 16 };
  }
  if (f.kind === "radial") {
    const t = place?.angle ?? (f.arc ? f.arc.start + f.arc.sweep / 2 : Math.PI / 4);
    const c0 = S(f.center);
    const onc = S(add(f.center, [f.r * Math.cos(t), f.r * Math.sin(t)]));
    const su = norm(sub(onc, c0));
    const p = add(onc, mul(su, 28));
    return { x: p[0] + (su[0] >= 0 ? w / 2 : -w / 2), y: p[1] + su[1] * 4, w, h: 16 };
  }
  const r = (place?.radius ?? DEFAULT_ARC / v.scale) * v.scale;
  const vs = S(f.vtx);
  const mid = f.a0 + f.angle / 2;
  return { x: vs[0] + (r + 16) * Math.cos(mid), y: vs[1] - (r + 16) * Math.sin(mid), w, h: 16 };
}

const overlaps = (a: Box, b: Box) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 2;

/**
 * A placement for a new dimension `c` whose label does not cover the labels of the other
 * dimensions, or undefined if the default placement is clear (or nothing better is found).
 */
export function freePlacement(v: Viewport, m: Model, c: Constraint): Place | undefined {
  const f = dimFrame(m, c);
  if (!f) return undefined;
  const others: Box[] = [];
  for (const o of m.constraints.values()) {
    if (o.id === c.id || !DIMENSIONS.has(o.type)) continue;
    const g = dimFrame(m, o);
    if (g) others.push(labelBox(v, g, o.place as Place | undefined));
  }
  const clear = (p: Place | undefined) => !others.some((o) => overlaps(o, labelBox(v, f, p)));
  if (clear(undefined)) return undefined;
  const cands: Place[] =
    f.kind === "linear" ? [2, -1, 3, -2, 4, -3, 5].map((k) => ({ offset: (k * DEFAULT_OFFSET) / v.scale }))
    : f.kind === "radial" ? [1, -1, 2, -2, 3, -3, 4, -4, 6].map((j) => ({ angle: (f.arc ? f.arc.start + f.arc.sweep / 2 : Math.PI / 4) + (j * Math.PI) / 8 }))
    : [1, 2, 3, 4].map((j) => ({ radius: (DEFAULT_ARC + 24 * j) / v.scale }));
  return cands.find(clear);
}

function dimSvg(v: Viewport, f: DimFrame, place: Place | undefined, cls: string, id: number): string {
  const S = (p: XY) => v.toScreen(p);
  const g = (body: string) => `<g class="dim ${cls}" data-constraint="${id}">${body}</g>`;
  if (f.kind === "linear") {
    const o = place?.offset ?? DEFAULT_OFFSET / v.scale;
    const a2 = add(f.a, mul(f.n, o));
    const b2 = add(f.b, mul(f.n, o));
    const [sa, sb, sa2, sb2] = [S(f.a), S(f.b), S(a2), S(b2)];
    const out = norm(sub(sa2, sa)); // screen direction away from the geometry
    const gap = (p: XY, q: XY) => (dist(p, q) > 6 ? `M${P(add(p, mul(out, 4)))}L${P(add(q, mul(out, 5)))}` : "");
    const ext = gap(sa, sa2) + gap(sb, sb2) + (f.from ? `M${P(S(f.from))}L${P(sb)}` : "");
    const u = norm(sub(sb2, sa2));
    const m = mul(add(sa2, sb2), 0.5);
    const up = out[1] <= 0 ? -5 : 14; // text on the far side of the dimension line
    return g(`<path class="ext" d="${ext}"/><path class="dline" d="M${P(sa2)}L${P(sb2)}"/>` +
      `<path class="arrow" d="${arrow(sa2, mul(u, -1))}${arrow(sb2, u)}"/><rect class="hit" x="${f1(m[0] - 24)}" y="${f1(m[1] - 16)}" width="48" height="26"/>` +
      `<text x="${f1(m[0])}" y="${f1(m[1] + up)}" text-anchor="middle">${esc(f.text)}</text>`);
  }
  if (f.kind === "radial") {
    const t = place?.angle ?? (f.arc ? f.arc.start + f.arc.sweep / 2 : Math.PI / 4);
    const c0 = S(f.center);
    const onc = S(add(f.center, [f.r * Math.cos(t), f.r * Math.sin(t)]));
    const su = norm(sub(onc, c0));
    const out = add(onc, mul(su, 24));
    // a leader outside an arc's sweep gets a thin extension of the arc from its nearest end
    let ext = "";
    if (f.arc && !inSweep(t, f.arc.start, f.arc.sweep)) {
      const wrap = (x: number) => ((((x + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const ends = [f.arc.start, f.arc.start + f.arc.sweep];
      const e = Math.abs(wrap(t - ends[0])) < Math.abs(wrap(t - ends[1])) ? ends[0] : ends[1];
      const delta = wrap(t - e);
      const pts = Array.from({ length: 17 }, (_, k) => S(add(f.center, [f.r * Math.cos(e + (delta * k) / 16), f.r * Math.sin(e + (delta * k) / 16)])));
      ext = `<path class="ext" d="M${pts.map(P).join("L")}"/>`;
    }
    return g(`${ext}<path class="dline" d="M${P(c0)}L${P(out)}"/><path class="arrow" d="${arrow(onc, su)}"/>` +
      `<circle class="hit" cx="${f1(out[0])}" cy="${f1(out[1])}" r="16"/>` +
      `<text x="${f1(out[0] + su[0] * 4)}" y="${f1(out[1] + su[1] * 4 + 4)}" text-anchor="${su[0] >= 0 ? "start" : "end"}">${esc(f.text)}</text>`);
  }
  const r = (place?.radius ?? DEFAULT_ARC / v.scale) * v.scale;
  const vs = S(f.vtx);
  const pts: XY[] = [];
  for (let k = 0; k <= 24; k++) {
    const t = f.a0 + (f.angle * k) / 24;
    pts.push([vs[0] + r * Math.cos(t), vs[1] - r * Math.sin(t)]);
  }
  const mid = f.a0 + f.angle / 2;
  const tp: XY = [vs[0] + (r + 16) * Math.cos(mid), vs[1] - (r + 16) * Math.sin(mid) + 4];
  return g(`<path class="dline" d="M${pts.map(P).join("L")}"/><circle class="hit" cx="${f1(tp[0])}" cy="${f1(tp[1] - 4)}" r="16"/>` +
    `<text x="${f1(tp[0])}" y="${f1(tp[1])}" text-anchor="middle">${esc(f.text)}</text>`);
}

function dimensionSvg(v: Viewport, m: Model, c: Constraint, cls: string): string {
  const f = dimFrame(m, c);
  return f ? dimSvg(v, f, c.place as Place | undefined, c.reference ? `${cls} ref` : cls, c.id) : "";
}

export const DIMENSIONS = new Set(["Distance", "HorizontalDistance", "VerticalDistance", "Radius", "Diameter", "Angle"]);

export const GLYPH: Record<string, string> = {
  Coincident: "coincident", PointOn: "coincident", Midpoint: "midpoint", Horizontal: "horizontal", Vertical: "vertical",
  Parallel: "parallel", Perpendicular: "perpendicular", Collinear: "collinear", Tangent: "tangent", Concentric: "concentric",
  Equal: "equal", Symmetry: "symmetric", Fix: "fix", Angle: "angle", Distance: "dimension", HorizontalDistance: "dimension",
  VerticalDistance: "dimension", Radius: "dimension", Diameter: "dimension",
};

function itemClass(base: string, id: number, st: RenderState, conflict: Set<number>): string {
  return [base, st.selectedItem === id ? "selected" : "", st.hoverItem === id ? "hover" : "", conflict.has(id) ? "conflict" : ""].join(" ");
}

export function render(svg: SVGSVGElement, v: Viewport, m: Model, st: RenderState): void {
  const conflict = new Set(m.solve?.conflicting ?? []);
  const conflicting = new Set<number>();
  for (const id of conflict) {
    const c = m.constraints.get(id);
    if (c) m.refs(c).forEach((r) => conflicting.add(r));
  }
  const out: string[] = [`<rect class="bg" x="0" y="0" width="${v.width}" height="${v.height}"/>`];
  if (st.showGrid) out.push(gridSvg(v));
  for (const f of m.features.values()) {
    const d = (f.shapes ?? []).map((sh) => shapePath(v, sh)).join("");
    out.push(`<path class="${itemClass("feature", f.id, st, conflict)}" d="${d}"/>`);
  }
  const ents = [...m.entities.values()];
  for (const e of ents) {
    if (e.type === "point") continue;
    const d = e.type === "line" ? linePath(v, e) : shapePath(v, e.shape!);
    out.push(`<path class="${entityClass(e, st, conflicting)}" d="${d}"/>`);
  }
  for (const c of m.constraints.values())
    if (DIMENSIONS.has(c.type) && (st.showDimensions || st.selectedItem === c.id)) out.push(dimensionSvg(v, m, c, itemClass("", c.id, st, conflict)));
  for (const e of ents) {
    if (e.type !== "point") continue;
    if (!(st.showPoints || st.selection.includes(e.id) || st.hover === e.id || st.highlight.has(e.id))) continue;
    const [x, y] = v.toScreen(e.xy!);
    out.push(`<circle class="${entityClass(e, st, conflicting)} pt" cx="${f1(x)}" cy="${f1(y)}" r="3.5"/>`);
  }
  // constraint badges next to the geometry they refer to (on both lines for pairs)
  if (st.showConstraints) {
    const slots = new Map<number, number>();
    for (const c of m.constraints.values()) {
      if (DIMENSIONS.has(c.type)) continue;
      const g = GLYPH[c.type];
      if (!g) continue;
      const refs = m.refs(c);
      // corner points kept by fillets and chamfers are helpers: their constraints stay quiet
      if (refs.length && refs.every((r) => m.isPoint(r) ? m.entities.get(r)!.construction : false) && c.type !== "Fix") continue;
      if (c.type === "PointOn" && m.entities.get(c.p as number)?.construction) continue;
      const curves = refs.filter((r) => !m.isPoint(r));
      const pts = refs.filter((r) => m.isPoint(r));
      const at = ["Coincident", "PointOn", "Midpoint"].includes(c.type) || c.type === "Symmetry" ? pts.slice(0, 2) : curves.length ? curves.slice(0, 2) : pts.slice(0, 1);
      for (const r of at) {
        const e = m.entities.get(r)!;
        const k = slots.get(r) ?? 0;
        slots.set(r, k + 1);
        const [x, y] = v.toScreen(anchor(e));
        out.push(`<g class="${itemClass("badge", c.id, st, conflict)}" data-constraint="${c.id}" transform="translate(${f1(x + 7 + k * 20)} ${f1(y + 7)})">` +
          `<rect width="18" height="18" rx="4"/><g transform="translate(3 3) scale(0.5)" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${iconPaths(g)}</g></g>`);
      }
    }
  }
  out.push(st.preview);
  svg.innerHTML = out.join("");
}

// --- picking ------------------------------------------------------------------------------

/** The entity under the screen position, preferring points. */
export function pick(v: Viewport, m: Model, s: XY, tol = 8, filter: (e: Entity) => boolean = () => true): number | null {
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

export function pickFeature(v: Viewport, m: Model, s: XY, tol = 8): number | null {
  const w = v.toWorld(s);
  for (const f of m.features.values())
    if ((f.shapes ?? []).some((sh) => distToShape(w, sh) * v.scale <= tol)) return f.id;
  return null;
}
