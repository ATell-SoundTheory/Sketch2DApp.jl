import "./style.css";
import { Model } from "./model";
import { Connection, type Answer, type Constraint, type XY } from "./protocol";
import { Viewport, dist, extentPoints, lineDir, pick, pickFeature, render } from "./view";

const conn = new Connection();
const model = new Model();
const vp = new Viewport();
const svg = document.getElementById("canvas") as unknown as SVGSVGElement;
const wrap = document.getElementById("canvas-wrap")!;
const panel = document.getElementById("panel")!;
const toolbar = document.getElementById("toolbar")!;
const statusbar = document.getElementById("statusbar")!;

// --- state ---------------------------------------------------------------------------------

type ToolId = "select" | "point" | "segment" | "line" | "circle" | "arc" | "trim" | "extend";
interface Tool {
  id: ToolId;
  label: string;
  key: string;
  hint: string[]; // hint for each click of the tool
}
const TOOLS: Tool[] = [
  { id: "select", label: "Select", key: "s", hint: ["Click to select (Shift adds), drag points to move them, double-click a dimension to edit it"] },
  { id: "point", label: "Point", key: "p", hint: ["Click to place a point"] },
  { id: "segment", label: "Segment", key: "l", hint: ["Click the start point", "Click the end point (Esc ends the chain)"] },
  { id: "line", label: "Line", key: "i", hint: ["Click a point of the construction line", "Click to set its direction"] },
  { id: "circle", label: "Circle", key: "c", hint: ["Click the center", "Click to set the radius"] },
  { id: "arc", label: "Arc", key: "a", hint: ["Click the center", "Click the start point", "Click the end point (the shorter way round)"] },
  { id: "trim", label: "Trim", key: "t", hint: ["Click the part of a curve to remove"] },
  { id: "extend", label: "Extend", key: "e", hint: ["Click near the end of a segment or arc to extend it"] },
];

let tool: ToolId = "select";
let draft: (number | XY)[] = []; // clicks of the active drawing tool: point ids or world positions
let selection: number[] = []; // entity ids in selection order
let selectedItem: number | null = null; // a constraint or feature id
let hover: number | null = null;
let hoverItem: number | null = null;
let mouse: XY = [0, 0]; // screen
let lastClick: XY | null = null; // world
let showConstraints = true;
let message = "";
let inspected: { id: number; data: any } | null = null;
let fitted = false;

// --- commands ------------------------------------------------------------------------------

async function run(cmd: Record<string, unknown>): Promise<Answer | null> {
  const a = await conn.request(cmd);
  if (!a.ok) {
    toast(a.error ?? "error", true);
    return null;
  }
  model.apply(a);
  if (a.solve && a.solve.status !== "ok")
    toast(a.solve.status === "conflict" ? "Conflicting constraints (shown in red); undo or delete one" : "The solver did not converge", true);
  afterChange();
  return a;
}

const constrain = (spec: Record<string, unknown>) => run({ op: "constrain", constraint: spec });
const feature = (spec: Record<string, unknown>) => run({ op: "feature", feature: spec });

async function loadState(): Promise<void> {
  const a = await conn.request({ op: "state" });
  if (!a.ok) return;
  model.reset(a.result);
  model.dof = a.dof ?? null;
  model.undo = a.undo ?? 0;
  model.redo = a.redo ?? 0;
  model.solve = null;
  afterChange();
  if (!fitted) fit(); // only when the first state arrives, never while drawing
}

function afterChange(): void {
  selection = selection.filter((id) => model.entities.has(id));
  draft = draft.filter((d) => typeof d !== "number" || model.entities.has(d));
  if (selectedItem != null && !model.constraints.has(selectedItem) && !model.features.has(selectedItem)) selectedItem = null;
  refreshInspector();
  redraw();
}

// --- drawing tools ------------------------------------------------------------------------

/** A point id under the cursor or the world position. */
function ref(s: XY): number | XY {
  const id = pick(vp, model, s, 8, (e) => e.type === "point");
  return id ?? vp.toWorld(s);
}
const pos = (r: number | XY): XY => (typeof r === "number" ? model.xy(r)! : r);
const arg = (r: number | XY) => (typeof r === "number" ? r : [r[0], r[1]]);
const wedge = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];

async function toolClick(s: XY): Promise<void> {
  const w = vp.toWorld(s);
  switch (tool) {
    case "point":
      await run({ op: "point", x: w[0], y: w[1] });
      return;
    case "trim":
    case "extend": {
      const id = pick(vp, model, s, 8, (e) => (tool === "trim" ? ["segment", "arc", "circle"] : ["segment", "arc"]).includes(e.type));
      if (id != null) await run({ op: tool, id, at: w });
      return;
    }
  }
  draft.push(ref(s));
  if (tool === "segment" && draft.length === 2) {
    const [a, b] = draft;
    if (dist(pos(a), pos(b)) * vp.scale < 3) return void draft.pop();
    const r = await run({ op: "segment", start: arg(a), end: arg(b) });
    const seg = r ? model.entities.get(r.result) : undefined;
    draft = seg ? [seg.end!] : [];
  } else if (tool === "line" && draft.length === 2) {
    const [p, q] = draft.map(pos);
    await run({ op: "line", point: arg(draft[0]), angle: Math.atan2(q[1] - p[1], q[0] - p[0]) });
    draft = [];
  } else if (tool === "circle" && draft.length === 2) {
    const r = dist(pos(draft[0]), pos(draft[1]));
    if (r * vp.scale >= 3) await run({ op: "circle", center: arg(draft[0]), radius: r });
    draft = [];
  } else if (tool === "arc" && draft.length === 3) {
    const [c, a, b] = draft.map(pos);
    await run({ op: "arc", center: arg(draft[0]), start: arg(draft[1]), end: arg(draft[2]), ccw: wedge(sub(a, c), sub(b, c)) > 0 });
    draft = [];
  }
  redraw();
}

function previewSvg(): string {
  if (draft.length === 0) return "";
  const m = vp.toWorld(mouse);
  const S = (p: XY) => vp.toScreen(p);
  const line = (a: XY, b: XY) => `<path class="preview" d="M${S(a)[0]} ${S(a)[1]}L${S(b)[0]} ${S(b)[1]}"/>`;
  const circle = (c: XY, r: number) => `<circle class="preview" cx="${S(c)[0]}" cy="${S(c)[1]}" r="${r * vp.scale}"/>`;
  const p0 = pos(draft[0]);
  switch (tool) {
    case "segment":
    case "line":
      return line(p0, m);
    case "circle":
      return circle(p0, dist(p0, m)) + line(p0, m);
    case "arc": {
      if (draft.length === 1) return line(p0, m);
      const a = pos(draft[1]);
      const r = dist(p0, a);
      const t0 = Math.atan2(a[1] - p0[1], a[0] - p0[0]);
      const t1 = Math.atan2(m[1] - p0[1], m[0] - p0[0]);
      const sw = ((((t1 - t0 + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI; // shorter way
      const n = 48;
      const pts = Array.from({ length: n + 1 }, (_, k) => S([p0[0] + r * Math.cos(t0 + (sw * k) / n), p0[1] + r * Math.sin(t0 + (sw * k) / n)]));
      return `<path class="preview" d="M${pts.map((p) => p.join(" ")).join("L")}"/>` + line(p0, a);
    }
  }
  return "";
}

// --- selection-based actions --------------------------------------------------------------

type Sel = number[];
const all = (sel: Sel, f: (id: number) => boolean) => sel.length > 0 && sel.every(f);
const isPt = (id: number) => model.isPoint(id);
const isLin = (id: number) => model.isLinear(id);
const isRound = (id: number) => model.isRound(id);
const isCurve = (id: number) => model.isCurve(id);
const isSeg = (id: number) => model.type(id) === "segment";
const isEdge = (id: number) => ["segment", "arc"].includes(model.type(id) ?? "");
const deg = (r: number) => (r * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

function direction(id: number): XY {
  const e = model.entities.get(id)!;
  if (e.type === "line") return lineDir(e);
  return sub(e.shape!.b!, e.shape!.a!);
}

function currentDistance(sel: Sel): number {
  if (sel.length === 1) {
    const sh = model.entities.get(sel[0])!.shape!;
    return dist(sh.a!, sh.b!);
  }
  const p = model.xy(sel[0])!;
  if (isPt(sel[1])) return dist(p, model.xy(sel[1])!);
  const e = model.entities.get(sel[1])!;
  const a = e.type === "line" ? e.xy! : e.shape!.a!;
  const d = direction(sel[1]);
  return Math.abs(wedge(d, sub(p, a))) / Math.hypot(d[0], d[1]);
}

function currentAngle(sel: Sel): number {
  let d1: XY, d2: XY;
  if (sel.length === 3) {
    const v = model.xy(sel[1])!;
    d1 = sub(model.xy(sel[0])!, v);
    d2 = sub(model.xy(sel[2])!, v);
  } else [d1, d2] = [direction(sel[0]), direction(sel[1])];
  return deg(Math.atan2(wedge(d1, d2), d1[0] * d2[0] + d1[1] * d2[1]));
}

interface Action {
  label: string;
  title: string;
  when: (sel: Sel) => boolean;
  run: (sel: Sel) => Promise<unknown>;
}

const CONSTRAIN: Action[] = [
  { label: "Coincident", title: "Two points coincide", when: (s) => s.length === 2 && all(s, isPt), run: ([a, b]) => constrain({ type: "Coincident", a, b }) },
  { label: "On curve", title: "A point lies on a line, circle or arc", when: (s) => s.length === 2 && isPt(s[0]) && isCurve(s[1]), run: ([p, c]) => constrain({ type: "PointOn", p, c }) },
  { label: "Midpoint", title: "A point is the midpoint of a segment", when: (s) => s.length === 2 && isPt(s[0]) && isSeg(s[1]), run: ([p, l]) => constrain({ type: "Midpoint", p, l }) },
  { label: "Horizontal", title: "A line, or two points, horizontal", when: (s) => (s.length === 1 && isLin(s[0])) || (s.length === 2 && all(s, isPt)), run: ([a, b]) => constrain({ type: "Horizontal", a, b: b ?? null }) },
  { label: "Vertical", title: "A line, or two points, vertical", when: (s) => (s.length === 1 && isLin(s[0])) || (s.length === 2 && all(s, isPt)), run: ([a, b]) => constrain({ type: "Vertical", a, b: b ?? null }) },
  { label: "Parallel", title: "Two lines are parallel (outer product of the directions)", when: (s) => s.length === 2 && all(s, isLin), run: ([a, b]) => constrain({ type: "Parallel", a, b }) },
  { label: "Perpendicular", title: "Two lines are perpendicular (inner product of the directions)", when: (s) => s.length === 2 && all(s, isLin), run: ([a, b]) => constrain({ type: "Perpendicular", a, b }) },
  { label: "Collinear", title: "Two lines lie on one line", when: (s) => s.length === 2 && all(s, isLin), run: ([a, b]) => constrain({ type: "Collinear", a, b }) },
  { label: "Tangent", title: "Two curves touch (Lie inner product of the oriented cycles)", when: (s) => s.length === 2 && all(s, isCurve) && !all(s, isLin), run: ([a, b]) => constrain({ type: "Tangent", a, b }) },
  { label: "Equal", title: "Equal lengths or radii", when: (s) => s.length === 2 && (all(s, isSeg) || all(s, isRound)), run: ([a, b]) => constrain({ type: "Equal", a, b }) },
  { label: "Concentric", title: "Two circles or arcs share their center", when: (s) => s.length === 2 && all(s, isRound), run: ([a, b]) => constrain({ type: "Concentric", a, b }) },
  { label: "Symmetric", title: "Two points are mirror images in a line (PGA reflection); select the line last", when: (s) => s.length === 3 && isPt(s[0]) && isPt(s[1]) && isLin(s[2]), run: ([p, q, axis]) => constrain({ type: "Symmetry", p, q, axis }) },
  { label: "Fix", title: "Keep the selected entities where they are", when: (s) => s.length > 0, run: async (s) => { for (const e of s) await constrain({ type: "Fix", e }); } },
  {
    label: "Distance…", title: "Distance between points, from a point to a line, or the length of a segment",
    when: (s) => (s.length === 1 && isSeg(s[0])) || (s.length === 2 && isPt(s[0]) && (isPt(s[1]) || isLin(s[1]))),
    run: async (s) => {
      const v = await askNumber(`Distance (${model.unit})`, currentDistance(s));
      if (v != null) await constrain({ type: "Distance", a: s[0], b: s[1] ?? null, d: v });
    },
  },
  {
    label: "Radius…", title: "Radius of a circle or arc", when: (s) => s.length === 1 && isRound(s[0]),
    run: async ([c]) => {
      const v = await askNumber(`Radius (${model.unit})`, model.entities.get(c)!.shape!.radius!);
      if (v != null) await constrain({ type: "Radius", c, r: v });
    },
  },
  {
    label: "Angle…", title: "Signed angle between two lines, or at a vertex (select point, vertex, point)",
    when: (s) => (s.length === 2 && all(s, isLin)) || (s.length === 3 && all(s, isPt)),
    run: async (s) => {
      const v = await askNumber("Angle (degrees, counterclockwise)", currentAngle(s));
      if (v == null) return;
      await constrain(s.length === 2 ? { type: "Angle", a: s[0], v: null, b: s[1], angle: rad(v) } : { type: "Angle", a: s[0], v: s[1], b: s[2], angle: rad(v) });
    },
  },
];

const near = () => (lastClick ? [lastClick[0], lastClick[1]] : undefined);

const EDIT: Action[] = [
  {
    label: "Fillet…", title: "Round the corner between two segments or arcs", when: (s) => s.length === 2 && all(s, isEdge),
    run: async ([a, b]) => { const r = await askNumber(`Fillet radius (${model.unit})`, 5); if (r != null) await run({ op: "fillet", a, b, radius: r }); },
  },
  {
    label: "Chamfer…", title: "Cut the corner between two segments", when: (s) => s.length === 2 && all(s, isSeg),
    run: async ([a, b]) => { const d = await askNumber(`Chamfer distance (${model.unit})`, 3); if (d != null) await run({ op: "chamfer", a, b, distance: d }); },
  },
  {
    label: "Mirror", title: "Mirror the selection in the line selected last (PGA reflection, with symmetry constraints)",
    when: (s) => s.length >= 2 && isLin(s[s.length - 1]), run: (s) => run({ op: "mirror", ids: s.slice(0, -1), axis: s[s.length - 1] }),
  },
  {
    label: "Tangent line", title: "Common tangent of two circles (or a point and a circle), nearest to the last click",
    when: (s) => s.length === 2 && s.every((id) => isPt(id) || isRound(id)) && s.some(isRound),
    run: ([a, b]) => run({ op: "tangent_line", a, b, near: near() }),
  },
  {
    label: "Tangent circle", title: "Circle tangent to three curves or through points (Lie sphere Apollonius), nearest to the last click",
    when: (s) => s.length === 3 && s.every((id) => isPt(id) || isCurve(id)),
    run: ([a, b, c]) => run({ op: "tangent_circle", a, b, c, near: near() }),
  },
  {
    label: "Construction", title: "Toggle construction geometry", when: (s) => s.length > 0,
    run: async (s) => { const v = !model.entities.get(s[0])!.construction; for (const id of s) await run({ op: "construction", id, value: v }); },
  },
  { label: "Delete", title: "Delete the selection (Del)", when: (s) => s.length > 0 || selectedItem != null, run: () => deleteSelection() },
];

const FEATURES: Action[] = [
  {
    label: "Offset…", title: "Live offset of the selected curves (Laguerre offset in LSG2D)", when: (s) => all(s, isCurve) && !s.some((id) => model.type(id) === "line"),
    run: async (s) => { const d = await askNumber(`Offset distance (${model.unit}, positive outward)`, 2); if (d != null) await feature({ type: "OffsetFeature", sources: s, distance: d, join: "round" }); },
  },
  {
    label: "Mirror", title: "Live mirror image in the line selected last", when: (s) => s.length >= 2 && isLin(s[s.length - 1]),
    run: (s) => feature({ type: "MirrorFeature", sources: s.slice(0, -1), axis: s[s.length - 1] }),
  },
  {
    label: "Fillet…", title: "Live, non-destructive fillet", when: (s) => s.length === 2 && all(s, isEdge),
    run: async ([a, b]) => { const r = await askNumber(`Fillet radius (${model.unit})`, 5); if (r != null) await feature({ type: "FilletFeature", a, b, radius: r }); },
  },
  {
    label: "Linear pattern…", title: "Live linear pattern of the selection", when: (s) => s.length > 0 && s.every((id) => !isPt(id)),
    run: async (s) => {
      const v = await ask("Linear pattern", [["Step x", "10"], ["Step y", "0"], ["Count", "3"]]);
      if (v) await feature({ type: "LinearPatternFeature", sources: s, dx: +v[0], dy: +v[1], n: Math.max(1, Math.round(+v[2])) });
    },
  },
  {
    label: "Circular pattern…", title: "Live circular pattern around the point selected last", when: (s) => s.length >= 2 && isPt(s[s.length - 1]),
    run: async (s) => {
      const v = await ask("Circular pattern", [["Count", "6"], ["Angle (degrees)", "360"]]);
      if (v) await feature({ type: "CircularPatternFeature", sources: s.slice(0, -1), center: s[s.length - 1], n: Math.max(1, Math.round(+v[0])), angle: rad(+v[1]) });
    },
  },
];

async function deleteSelection(): Promise<void> {
  if (selectedItem != null) {
    const op = model.constraints.has(selectedItem) ? "delete_constraint" : "delete_feature";
    await run({ op, id: selectedItem });
    selectedItem = null;
    return;
  }
  for (const id of [...selection].reverse()) if (model.entities.has(id)) await run({ op: "delete", id, cascade: true });
  selection = [];
  redraw();
}

// --- dialogs -------------------------------------------------------------------------------

const modal = document.getElementById("modal")!;

function ask(title: string, fields: [string, string][]): Promise<string[] | null> {
  return new Promise((resolve) => {
    modal.innerHTML = `<form class="dialog"><h3>${title}</h3>${fields
      .map(([l, v], i) => `<label>${l}<input name="f${i}" value="${v}" autocomplete="off"></label>`)
      .join("")}<div class="buttons"><button type="button" class="cancel">Cancel</button><button type="submit">OK</button></div></form>`;
    modal.hidden = false;
    const form = modal.querySelector("form")!;
    const first = form.querySelector("input")!;
    first.focus();
    first.select();
    const done = (v: string[] | null) => {
      modal.hidden = true;
      modal.innerHTML = "";
      svg.focus();
      resolve(v);
    };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      done(fields.map((_, i) => (form.elements.namedItem(`f${i}`) as HTMLInputElement).value));
    };
    form.querySelector(".cancel")!.addEventListener("click", () => done(null));
    form.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") done(null);
    });
  });
}

async function askNumber(title: string, value: number): Promise<number | null> {
  const v = await ask(title, [["Value", String(round3(value))]]);
  if (!v) return null;
  const x = Number(v[0]);
  if (!Number.isFinite(x)) {
    toast("Not a number", true);
    return null;
  }
  return x;
}

let toastTimer = 0;
function toast(text: string, error = false): void {
  const el = document.getElementById("toast")!;
  el.textContent = text;
  el.className = error ? "error" : "";
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 4000);
}

// --- dimensions ------------------------------------------------------------------------------

function dimensionValue(c: Constraint): number | null {
  switch (c.type) {
    case "Distance": case "HorizontalDistance": case "VerticalDistance": case "Diameter": return c.d as number;
    case "Radius": return c.r as number;
    case "Angle": return deg(c.angle as number);
  }
  return null;
}

async function editDimension(id: number): Promise<void> {
  const c = model.constraints.get(id);
  const v = c ? dimensionValue(c) : null;
  if (c == null || v == null) return;
  const x = await askNumber(c.type === "Angle" ? "Angle (degrees)" : `${c.type} (${model.unit})`, v);
  if (x != null) await run({ op: "set_value", id, value: c.type === "Angle" ? rad(x) : x });
}

// --- inspector -------------------------------------------------------------------------------

const inspectTarget = () => (selection.length === 1 && selectedItem == null ? selection[0] : selection.length === 0 ? selectedItem : null);
let inspectSeq = 0;

async function refreshInspector(): Promise<void> {
  const id = inspectTarget();
  const seq = ++inspectSeq;
  if (id == null) {
    if (inspected) (inspected = null), renderPanel();
    return;
  }
  const a = await conn.request({ op: "inspect", id });
  if (seq !== inspectSeq || inspectTarget() !== id) return; // a newer request or selection superseded this one
  inspected = a.ok ? { id, data: a.result } : null;
  renderPanel();
}

// --- panel and toolbar ----------------------------------------------------------------------

const name = (id: number) => `${model.type(id) ?? "?"} ${id}`;
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

function actionButtons(group: string, actions: Action[]): string {
  return actions
    .map((a, i) => `<button data-action="${group}:${i}" title="${escape(a.title)}" ${a.when(selection) ? "" : "disabled"}>${a.label}</button>`)
    .join("");
}

function renderPanel(): void {
  const dof = model.dof;
  const conflict = model.solve?.status === "conflict";
  const badge = conflict
    ? `<span class="badge over">Conflict</span>`
    : dof === 0
      ? `<span class="badge full">Fully constrained</span>`
      : dof != null
        ? `<span class="badge under">${dof} degree${dof === 1 ? "" : "s"} of freedom</span>`
        : "";
  const sel = selection.length
    ? selection.map((id) => `<span class="chip">${name(id)}</span>`).join("")
    : selectedItem != null
      ? `<span class="chip">${model.constraints.get(selectedItem)?.type ?? model.features.get(selectedItem)?.type} ${selectedItem}</span>`
      : `<span class="muted">Nothing selected. Click entities to select them; the order matters for some actions.</span>`;
  const list = (selection.length ? model.constraintsOn(selection) : [...model.constraints.values()]).slice(0, 200);
  const rows = list
    .map((c) => {
      const v = dimensionValue(c);
      const cls = [model.solve?.conflicting.includes(c.id) ? "conflict" : "", selectedItem === c.id ? "selected" : ""].join(" ");
      return `<li class="${cls}" data-constraint="${c.id}"><span class="ctype">${c.type}</span><span class="crefs">${model.refs(c).map(name).join(", ")}</span>${v != null ? `<button class="value" data-edit="${c.id}" title="Edit">${round3(v)}${c.type === "Angle" ? "°" : ""}</button>` : ""}<button class="del" data-delete="${c.id}" title="Delete constraint">×</button></li>`;
    })
    .join("");
  const feats = [...model.features.values()]
    .map((f) => `<li class="${selectedItem === f.id ? "selected" : ""} ${f.shapes ? "" : "conflict"}" data-feature="${f.id}"><span class="ctype">${f.type.replace("Feature", "")}</span><span class="crefs">${f.shapes ? `${f.shapes.length} shapes` : "cannot be computed"}</span><button class="del" data-delete-feature="${f.id}" title="Delete feature">×</button></li>`)
    .join("");
  let insp = "";
  if (inspected && inspected.id === inspectTarget()) {
    const d = inspected.data;
    insp = d.kind === "entity"
      ? d.representations.map((r: any) => `<div class="rep"><div class="model">${r.model} <span class="muted">${r.algebra}</span></div><code>${escape(r.object)}</code><code class="mv">${escape(r.multivector)}</code></div>`).join("")
      : d.kind === "constraint"
        ? `<div class="rep"><div class="model">${d.type}</div><code>${escape(d.formula)}</code><div class="muted">residual ${d.residual.map((x: number) => x.toExponential(2)).join(", ")}</div></div>`
        : `<div class="rep"><div class="model">${d.type}</div><div class="muted">from ${d.sources.map(name).join(", ")}</div></div>`;
  }
  panel.innerHTML = `
    <section><h2>Sketch <span class="muted">${model.unit}</span></h2>${badge}</section>
    <section><h2>Selection</h2><div class="chips">${sel}</div></section>
    <section><h2>Constrain</h2><div class="buttons">${actionButtons("c", CONSTRAIN)}</div></section>
    <section><h2>Edit</h2><div class="buttons">${actionButtons("e", EDIT)}</div></section>
    <section><h2>Live features</h2><div class="buttons">${actionButtons("f", FEATURES)}</div></section>
    <section><h2>Constraints ${selection.length ? "on selection" : ""} <span class="muted">${list.length}</span></h2><ul class="list">${rows || `<li class="muted">none</li>`}</ul></section>
    ${feats ? `<section><h2>Features</h2><ul class="list">${feats}</ul></section>` : ""}
    ${insp ? `<section><h2>Geometric algebra</h2>${insp}</section>` : ""}`;
}

panel.addEventListener("click", async (ev) => {
  const t = ev.target as HTMLElement;
  const btn = t.closest("button");
  if (btn?.dataset.action) {
    const [g, i] = btn.dataset.action.split(":");
    const act = { c: CONSTRAIN, e: EDIT, f: FEATURES }[g as "c" | "e" | "f"][+i];
    await act.run([...selection]);
    return;
  }
  if (btn?.dataset.edit) return editDimension(+btn.dataset.edit);
  if (btn?.dataset.delete) return void (await run({ op: "delete_constraint", id: +btn.dataset.delete }));
  if (btn?.dataset.deleteFeature) return void (await run({ op: "delete_feature", id: +btn.dataset.deleteFeature }));
  const li = t.closest("li") as HTMLElement | null;
  const item = li?.dataset.constraint ?? li?.dataset.feature;
  if (item) {
    selectedItem = +item;
    selection = [];
    afterChange();
  }
});
panel.addEventListener("mouseover", (ev) => {
  const li = (ev.target as HTMLElement).closest("li") as HTMLElement | null;
  const id = li?.dataset.constraint ? +li.dataset.constraint : null;
  if (id !== hoverItem) {
    hoverItem = id;
    redraw(false);
  }
});

function renderToolbar(): void {
  const tools = TOOLS.map((t) => `<button class="tool ${tool === t.id ? "active" : ""}" data-tool="${t.id}" title="${t.label} (${t.key.toUpperCase()})">${t.label}</button>`).join("");
  toolbar.innerHTML = `<span class="brand">Sketch2D</span>${tools}<span class="sep"></span>
    <button data-cmd="undo" ${model.undo ? "" : "disabled"} title="Undo (Ctrl+Z)">Undo</button>
    <button data-cmd="redo" ${model.redo ? "" : "disabled"} title="Redo (Ctrl+Shift+Z)">Redo</button>
    <button data-cmd="fit" title="Fit the view (F)">Fit</button>
    <label class="toggle"><input type="checkbox" data-cmd="glyphs" ${showConstraints ? "checked" : ""}> Constraints</label>
    <span class="sep"></span>
    <select data-cmd="example"><option value="">Examples…</option></select>
    <button data-cmd="new" title="New sketch">New</button>
    <button data-cmd="open" title="Open a JSON sketch">Open</button>
    <button data-cmd="save" title="Save as JSON">Save</button>
    <button data-cmd="svg" title="Export SVG">SVG</button>
    <button data-cmd="dxf" title="Export DXF">DXF</button>
    <input type="file" id="file" accept=".json,application/json" hidden>`;
}

async function loadExamples(): Promise<void> {
  const a = await conn.request({ op: "examples" });
  const sel = toolbar.querySelector("select")!;
  sel.length = 1;
  if (a.ok) for (const e of a.result) sel.insertAdjacentHTML("beforeend", `<option value="${e.name}">${escape(e.title)}</option>`);
}

function updateToolbar(): void {
  toolbar.querySelectorAll<HTMLButtonElement>("button.tool").forEach((b) => b.classList.toggle("active", b.dataset.tool === tool));
  (toolbar.querySelector('[data-cmd="undo"]') as HTMLButtonElement).disabled = model.undo === 0;
  (toolbar.querySelector('[data-cmd="redo"]') as HTMLButtonElement).disabled = model.redo === 0;
}

function download(name: string, text: string, type: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function exportAs(format: string): Promise<void> {
  const a = await conn.request({ op: "export", format });
  if (!a.ok) return toast(a.error ?? "export failed", true);
  const types: Record<string, string> = { json: "application/json", svg: "image/svg+xml", dxf: "application/dxf" };
  download(`sketch.${format}`, a.result, types[format]);
}

toolbar.addEventListener("click", async (ev) => {
  const b = (ev.target as HTMLElement).closest("button");
  if (!b) return;
  if (b.dataset.tool) return setTool(b.dataset.tool as ToolId);
  switch (b.dataset.cmd) {
    case "undo": case "redo": await run({ op: b.dataset.cmd }); break;
    case "fit": fit(); break;
    case "new": await run({ op: "new", unit: model.unit }); break;
    case "open": (toolbar.querySelector("#file") as HTMLInputElement).click(); break;
    case "save": await exportAs("json"); break;
    case "svg": await exportAs("svg"); break;
    case "dxf": await exportAs("dxf"); break;
  }
});
toolbar.addEventListener("change", async (ev) => {
  const t = ev.target as HTMLInputElement;
  if (t.dataset.cmd === "glyphs") {
    showConstraints = t.checked;
    redraw();
  } else if (t.dataset.cmd === "example" && t.value) {
    selection = [];
    if (await run({ op: "example", name: t.value })) fit();
    t.value = "";
  } else if (t.id === "file" && t.files?.[0]) {
    try {
      const doc = JSON.parse(await t.files[0].text());
      selection = [];
      if (await run({ op: "load", document: doc })) fit();
    } catch (e) {
      toast(`Could not read the file: ${e}`, true);
    }
    t.value = "";
  }
});

function setTool(t: ToolId): void {
  tool = t;
  draft = [];
  updateToolbar();
  redraw();
}

function fit(): void {
  vp.fit(extentPoints(model));
  fitted = model.entities.size > 0 || fitted;
  redraw(false);
}

// --- rendering ------------------------------------------------------------------------------

function redraw(withPanel = true): void {
  const highlight = new Set<number>();
  for (const id of [selectedItem, hoverItem]) {
    const c = id != null ? model.constraints.get(id) : undefined;
    if (c) model.refs(c).forEach((r) => highlight.add(r));
  }
  render(svg, vp, model, { selection, hover, selectedConstraint: selectedItem, highlight, preview: previewSvg(), showConstraints });
  if (withPanel) {
    renderPanel();
    updateToolbar();
  }
  renderStatus();
}

function renderStatus(): void {
  const w = vp.toWorld(mouse);
  const t = TOOLS.find((x) => x.id === tool)!;
  const hint = message || t.hint[Math.min(draft.length, t.hint.length - 1)];
  statusbar.innerHTML = `<span class="${conn.connected ? "on" : "off"}">${conn.connected ? "●" : "○ connecting…"}</span>
    <span>${hint}</span><span class="coords">${w[0].toFixed(2)}, ${w[1].toFixed(2)} ${model.unit}</span>`;
}

// --- pointer and keyboard -------------------------------------------------------------------

const screenPos = (ev: MouseEvent): XY => {
  const r = svg.getBoundingClientRect();
  return [ev.clientX - r.left, ev.clientY - r.top];
};

let pan: { start: XY; ox: number; oy: number } | null = null;
let drag: { id: number; start: XY; moved: boolean } | null = null;
let dragInFlight = false;
let dragTarget: XY | null = null;
let spaceDown = false;

async function sendDrag(): Promise<void> {
  if (!drag || dragInFlight || !dragTarget) return;
  dragInFlight = true;
  const target = dragTarget;
  dragTarget = null;
  const a = await conn.request({ op: "drag", id: drag.id, x: target[0], y: target[1] });
  dragInFlight = false;
  if (a.ok) {
    model.apply(a);
    redraw(false);
  }
  if (dragTarget) sendDrag();
}

svg.addEventListener("contextmenu", (ev) => ev.preventDefault());

svg.addEventListener("mousedown", (ev) => {
  svg.focus();
  const s = screenPos(ev);
  if (ev.button === 1 || ev.button === 2 || spaceDown) {
    if (ev.button === 2 && draft.length) {
      draft = [];
      return redraw(false);
    }
    pan = { start: s, ox: vp.ox, oy: vp.oy };
    return;
  }
  if (ev.button !== 0) return;
  lastClick = vp.toWorld(s);
  if (tool !== "select") return void toolClick(s);
  const id = pick(vp, model, s);
  if (id != null && model.isPoint(id)) drag = { id, start: s, moved: false };
  else select(s, ev);
});

function select(s: XY, ev: MouseEvent): void {
  const target = ev.target as Element;
  const label = target.closest?.("[data-constraint]") as HTMLElement | null;
  const id = pick(vp, model, s);
  if (id == null && label) {
    selectedItem = +label.dataset.constraint!;
    selection = [];
  } else if (id == null) {
    const f = pickFeature(vp, model, s);
    selectedItem = f;
    selection = [];
  } else {
    selectedItem = null;
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) selection = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
    else selection = selection.length === 1 && selection[0] === id ? [] : [id];
  }
  afterChange();
}

window.addEventListener("mousemove", (ev) => {
  const s = screenPos(ev);
  mouse = s;
  if (pan) {
    vp.ox = pan.ox + s[0] - pan.start[0];
    vp.oy = pan.oy + s[1] - pan.start[1];
    return redraw(false);
  }
  if (drag) {
    if (!drag.moved && dist(s, drag.start) < 3) return;
    drag.moved = true;
    dragTarget = vp.toWorld(s);
    sendDrag();
    return;
  }
  if (ev.target !== svg && !svg.contains(ev.target as Node)) return;
  const h = tool === "select" || tool === "trim" || tool === "extend" ? pick(vp, model, s) : pick(vp, model, s, 8, (e) => e.type === "point");
  hover = h;
  redraw(false); // also updates the tool preview and the coordinates
});

window.addEventListener("mouseup", async (ev) => {
  if (pan) {
    pan = null;
    return;
  }
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.moved) {
    while (dragInFlight) await new Promise((r) => setTimeout(r, 5));
    await run({ op: "drag_end" });
  } else select(screenPos(ev), ev);
});

svg.addEventListener("dblclick", (ev) => {
  const label = (ev.target as Element).closest?.("[data-constraint]") as HTMLElement | null;
  if (label) editDimension(+label.dataset.constraint!);
  else if (tool === "segment" && draft.length) {
    draft = [];
    redraw(false);
  }
});

svg.addEventListener(
  "wheel",
  (ev) => {
    ev.preventDefault();
    vp.zoomAt(screenPos(ev), Math.exp(-ev.deltaY * 0.0015));
    redraw(false);
  },
  { passive: false },
);

window.addEventListener("keydown", async (ev) => {
  if (!modal.hidden || (ev.target as HTMLElement).tagName === "INPUT" || (ev.target as HTMLElement).tagName === "SELECT") return;
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === "z") {
    ev.preventDefault();
    await run({ op: ev.shiftKey ? "redo" : "undo" });
  } else if (mod && ev.key.toLowerCase() === "y") {
    ev.preventDefault();
    await run({ op: "redo" });
  } else if (mod && ev.key.toLowerCase() === "a") {
    ev.preventDefault();
    selection = [...model.entities.keys()];
    afterChange();
  } else if (mod) return;
  else if (ev.key === "Escape") {
    if (draft.length) draft = [];
    else if (selection.length || selectedItem != null) (selection = []), (selectedItem = null);
    else setTool("select");
    afterChange();
  } else if (ev.key === "Delete" || ev.key === "Backspace") {
    ev.preventDefault();
    await deleteSelection();
  } else if (ev.key === " ") {
    spaceDown = true;
    ev.preventDefault();
  } else if (ev.key.toLowerCase() === "f") fit();
  else {
    const t = TOOLS.find((x) => x.key === ev.key.toLowerCase());
    if (t) setTool(t.id);
  }
});
window.addEventListener("keyup", (ev) => {
  if (ev.key === " ") spaceDown = false;
});

new ResizeObserver(() => {
  const r = wrap.getBoundingClientRect();
  const first = vp.width === 800 && vp.height === 600 && !fitted;
  vp.width = r.width;
  vp.height = r.height;
  svg.setAttribute("width", String(r.width));
  svg.setAttribute("height", String(r.height));
  if (first) vp.fit([]);
  redraw(false);
}).observe(wrap);

// --- start -----------------------------------------------------------------------------------

conn.onOpen = () => {
  message = "";
  loadState();
  loadExamples();
};
conn.onClose = () => renderStatus();
conn.onBroadcast = (a) => {
  model.apply(a);
  afterChange();
};
renderToolbar();
renderPanel();
conn.connect();
