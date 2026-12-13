import "./style.css";
import { icon } from "./icons";
import { Model } from "./model";
import { Connection, type Answer, type Config, type Constraint, type Entity, type Param, type XY } from "./protocol";
import { DIMENSIONS, GLYPH, Viewport, customName, dimFrame, freePlacement, dist, extentPoints, fmtNum, lineOf, pick, pickFeature, placementAt, render, sub, type Place } from "./view";

const $ = (id: string) => document.getElementById(id)!;
const conn = new Connection();
const model = new Model();
const vp = new Viewport();
const svg = $("canvas") as unknown as SVGSVGElement;
const wrap = $("canvas-wrap");

// --- names and messages ----------------------------------------------------------------------

const KIND: Record<string, string> = { point: "Point", line: "Guide line", segment: "Line", circle: "Circle", arc: "Arc" };
const CNAME: Record<string, string> = {
  Coincident: "Coincident", PointOn: "On curve", Midpoint: "Midpoint", Horizontal: "Horizontal", Vertical: "Vertical",
  Parallel: "Parallel", Perpendicular: "Perpendicular", Collinear: "Collinear", Angle: "Angle", Tangent: "Tangent",
  Concentric: "Concentric", Equal: "Equal", Symmetry: "Symmetric", Distance: "Distance", HorizontalDistance: "Horizontal distance",
  VerticalDistance: "Vertical distance", Radius: "Radius", Diameter: "Diameter", Fix: "Fixed",
};
const FNAME: Record<string, string> = {
  OffsetFeature: "Offset", MirrorFeature: "Mirror", LinearPatternFeature: "Pattern", CircularPatternFeature: "Circular pattern",
  FilletFeature: "Fillet", ChamferFeature: "Chamfer",
};
const name = (id: number) => `${KIND[model.type(id) ?? ""] ?? "Item"} ${id}`;
const cname = (c: Constraint) => (c.type === "Distance" && c.b == null ? "Length" : CNAME[c.type] ?? c.type);

function humanize(err: string): string {
  const e = err.replace(/^\w*(Error|Exception):\s*/, "");
  const rules: [RegExp, string][] = [
    [/no fillet of radius/i, "That radius doesn't fit here. Try a smaller one."],
    [/share exactly one end point|is not an end point/i, "Pick two lines that meet at a corner."],
    [/chamfer longer/i, "The chamfer is longer than the lines."],
    [/no curve to extend/i, "There's nothing to extend to in that direction."],
    [/needs two intersections/i, "A circle needs two crossing curves before it can be trimmed."],
    [/no common tangent/i, "These circles have no common tangent."],
    [/no circle is tangent/i, "No circle touches all three."],
    [/two lines cannot be tangent/i, "Two lines can't be tangent. Use Collinear instead."],
    [/nothing to (undo|redo)/i, "Nothing to $1."],
    [/not connected|connection lost/i, "Lost the connection to Julia. Reconnecting…"],
    [/must be positive/i, "The value must be greater than zero."],
    [/must be non-negative/i, "The value can't be negative."],
    [/unknown name "(.+?)"/, "There's nothing called $1. Add it under Parameters."],
    [/circular reference: (.*)/, "That goes round in a circle: $1."],
    [/it is measured from the sketch, so it cannot drive/, "Measured dimensions can't set other sizes."],
    [/is measured from the sketch and cannot be set/, "This dimension only measures. Turn off Measure only to set it."],
    [/is used by (.*)/, "It's still used by $1."],
    [/the expression is incomplete|expected "\)"/, "The expression isn't finished."],
    [/is not a valid name/, "Names use letters, digits and _, and start with a letter."],
    [/reserved for a unit|reserved for dimensions/, "That name is taken by a unit, function or dimension."],
    [/there is already a (parameter|dimension)/, "That name is already used."],
  ];
  for (const [re, msg] of rules) {
    const m = e.match(re);
    if (m) return msg.replace("$1", m[1] ?? "");
  }
  const s = e.charAt(0).toUpperCase() + e.slice(1);
  return s.length > 140 ? s.slice(0, 137) + "…" : s;
}

let toastTimer = 0;
let toastAction: (() => Promise<unknown>) | null = null;
function toast(text: string, kind: "info" | "error" = "info", undo = false, action?: { label: string; run: () => Promise<unknown> }): void {
  const el = $("toast");
  el.className = kind;
  toastAction = action?.run ?? null;
  el.innerHTML = `<span>${escape(text)}</span>${action ? `<button data-toast="action">${escape(action.label)}</button>` : ""}${undo ? `<button data-toast="undo">Undo</button>` : ""}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), undo || action ? 7000 : 4000);
}
$("toast").addEventListener("click", async (ev) => {
  const what = (ev.target as HTMLElement).dataset.toast;
  if (!what) return;
  $("toast").hidden = true;
  if (what === "undo") await run({ op: "undo" });
  else await toastAction?.();
});
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

// --- state -------------------------------------------------------------------------------------

type DrawTool = "line" | "circle" | "arc" | "point" | "guide" | "trim" | "extend";
interface Step {
  prompt: string;
  filter: (id: number, done: number[][]) => boolean;
  many?: boolean; // collect any number, then Done
  optional?: boolean; // Done (or tapping empty space) skips it
}
interface Cmd {
  id: string;
  label: string;
  icon: string;
  tip: string;
  key?: string;
  next: (done: number[][]) => Step | null;
  run: (done: number[][]) => Promise<unknown>;
  prefill?: (sel: number[]) => number[][] | null;
}

type Mode = { kind: "select" } | { kind: "draw"; tool: DrawTool } | { kind: "cmd"; cmd: Cmd; done: number[][]; collecting: number[] };
let mode: Mode = { kind: "select" };
let draft: (number | XY)[] = []; // clicks of a drawing tool: point ids or positions
let selection: number[] = [];
let selectedItem: number | null = null; // constraint or feature
let hover: number | null = null;
let hoverItem: number | null = null;
let mouse: XY = [0, 0];
let lastTap: XY = [0, 0]; // screen
const opts = { grid: true, snap: true, points: true, constraints: true, dims: true, cons: false, browser: true, palette: true };
const open = new Set(["dimensions", "constraints", "features", "selection"]); // expanded sections
let inspected: { id: number; data: any } | null = null;
let fitted = false;

if (window.innerWidth < 900) opts.browser = opts.palette = false;

// --- server commands ---------------------------------------------------------------------------

async function run(cmd: Record<string, unknown>): Promise<Answer | null> {
  const a = await conn.request(cmd);
  if (!a.ok) {
    toast(humanize(a.error ?? "Something went wrong."), "error");
    return null;
  }
  model.apply(a);
  if (a.solve?.status === "conflict") toast("That conflicts with other constraints. The ones in the way are red.", "error", true);
  else if (a.solve && a.solve.status !== "ok") toast("The sketch couldn't be solved.", "error", true);
  changed();
  return a;
}
const constrain = (spec: Record<string, unknown>) => run({ op: "constrain", constraint: spec });

async function loadState(): Promise<void> {
  const a = await conn.request({ op: "state" });
  if (!a.ok) return;
  model.reset(a.result);
  model.dof = a.dof ?? null;
  model.undo = a.undo ?? 0;
  model.redo = a.redo ?? 0;
  model.solve = null;
  if (!fitted) fit();
  changed();
}

function changed(): void {
  selection = selection.filter((id) => model.entities.has(id));
  draft = draft.filter((d) => typeof d !== "number" || model.entities.has(d));
  if (mode.kind === "cmd") {
    mode.done = mode.done.map((p) => p.filter((id) => model.entities.has(id)));
    mode.collecting = mode.collecting.filter((id) => model.entities.has(id));
  }
  if (selectedItem != null && !model.constraints.has(selectedItem) && !model.features.has(selectedItem)) selectedItem = null;
  refreshInspector();
  redraw();
  renderPanels();
}

// --- predicates -------------------------------------------------------------------------------

const isPt = (id: number) => model.isPoint(id);
const isLin = (id: number) => model.isLinear(id);
const isRound = (id: number) => model.isRound(id);
const isCurve = (id: number) => model.isCurve(id);
const isSeg = (id: number) => model.type(id) === "segment";
const isEdge = (id: number) => isSeg(id) || model.type(id) === "arc";
const deg = (r: number) => (r * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;
const used = (done: number[][]) => done.flat();
const fresh = (id: number, done: number[][]) => !used(done).includes(id);
const wedge = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const nice = (x: number) => {
  const e = Math.pow(10, Math.floor(Math.log10(Math.max(x, 1e-9))));
  return [1, 2, 5, 10].map((k) => k * e).reverse().find((s) => s <= x) ?? e;
};
const segLength = (id: number) => {
  const sh = model.entities.get(id)!.shape!;
  return sh.type === "segment" ? dist(sh.a!, sh.b!) : Math.abs(sh.sweep ?? 2 * Math.PI) * sh.radius!;
};

// --- floating value box -------------------------------------------------------------------------

let floatResolve: ((v: any) => void) | null = null;

function placeFloat(el: HTMLElement, at: XY): void {
  el.hidden = false;
  const r = wrap.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.width - el.offsetWidth - 8, at[0] + 16))}px`;
  el.style.top = `${Math.max(8, Math.min(r.height - el.offsetHeight - 8, at[1] + 16))}px`;
}
const FBUTTONS = `<div class="fbuttons"><button type="button" class="cancel" title="Cancel (Esc)">${icon("close", 16)}</button><button type="submit" class="ok" title="OK (Enter)">${icon("check", 16)}</button></div>`;
const TEXT_INPUT = `inputmode="text" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off"`;
const isNumber = (s: string) => /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(s);
type Kind = "length" | "angle" | "number" | "count";
const unitOf = (k: Kind) => (k === "angle" ? "°" : k === "length" ? model.unit : "");
const fmtKind = (v: number, k: Kind) => (k === "angle" ? `${fmtNum(deg(v))}°` : k === "length" ? `${fmtNum(v)} ${model.unit}` : fmtNum(v));

interface ExprField {
  label: string;
  initial: string;
  kind: Kind;
}
/** A typed value: an expression, and a name if it was typed as "name = expression". */
interface Entry {
  value: string;
  name?: string;
}
const NAMED = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
function entry(text: string): Entry {
  const t = text.trim().replace(/^(-?\d+),(\d+)$/, "$1.$2");
  const m = t.match(NAMED);
  return m ? { name: m[1], value: m[2].trim() } : { value: t };
}
const evalKind = (k: Kind) => (k === "count" ? "number" : k);

/**
 * Ask for values that may be expressions such as "width / 2", showing each result as you
 * type. "name = expression" also names the value.
 */
function askExprs(title: string, fields: ExprField[], at: XY = lastTap): Promise<Entry[] | null> {
  const el = $("float");
  floatResolve?.(null);
  el.innerHTML = `<form><div class="ftitle">${escape(title)}</div>${fields.map((f, i) =>
    `<label><span>${escape(f.label)}</span><input name="f${i}" class="expr" ${TEXT_INPUT} value="${escape(f.initial)}"><em>${unitOf(f.kind)}</em></label><div class="preview" data-i="${i}"></div>`).join("")}` +
    `<div class="hint">Type a number, an expression like <b>width / 2</b>, or <b>name = 10</b> to name it.</div>${FBUTTONS}</form>`;
  placeFloat(el, at);
  const form = el.querySelector("form")!;
  const inputs = [...form.querySelectorAll("input")] as HTMLInputElement[];
  const previews = [...form.querySelectorAll(".preview")] as HTMLElement[];
  inputs[0].focus();
  inputs[0].select();
  const seq = fields.map(() => 0);
  // null if the expression is fine, else a message
  const check = async (i: number): Promise<string | null> => {
    const { value, name } = entry(inputs[i].value);
    const n = ++seq[i];
    const kind = fields[i].kind;
    const a = await conn.request({ op: "evaluate", expr: value || "?", kind: evalKind(kind) });
    if (n !== seq[i]) return null;
    let msg = a.ok ? null : humanize(a.error ?? "");
    if (a.ok && kind === "count" && !(Number.isInteger(Math.round(a.result * 1e9) / 1e9) && a.result >= 1)) msg = "This needs a whole number of at least 1.";
    previews[i].className = msg ? "preview error" : "preview";
    previews[i].textContent = msg ?? (isNumber(value) && !name ? "" : `= ${fmtKind(a.result, kind)}${name ? `, named ${name}` : ""}`);
    return msg;
  };
  const timers = fields.map(() => 0);
  inputs.forEach((input, i) =>
    input.addEventListener("input", () => {
      clearTimeout(timers[i]);
      if (!input.value.trim() || isNumber(input.value)) return void ((previews[i].textContent = ""), (previews[i].className = "preview"));
      timers[i] = window.setTimeout(() => check(i), 150);
    }));
  fields.forEach((f, i) => isNumber(f.initial) || check(i));
  return new Promise((resolve) => {
    floatResolve = resolve;
    const done = (v: Entry[] | null) => {
      el.hidden = true;
      el.innerHTML = "";
      floatResolve = null;
      svg.focus();
      resolve(v);
    };
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      timers.forEach(clearTimeout);
      if (inputs.some((x) => !x.value.trim())) return;
      const errors = await Promise.all(fields.map((_, i) => check(i)));
      if (errors.every((e) => e == null)) done(inputs.map((x) => entry(x.value)));
    };
    form.querySelector(".cancel")!.addEventListener("click", () => done(null));
    form.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") done(null);
    });
  });
}
const askExpr = async (title: string, label: string, initial: string, kind: Kind, at: XY = lastTap) =>
  (await askExprs(title, [{ label, initial, kind }], at))?.[0] ?? null;

// --- name suggestions while typing expressions -------------------------------------------------

const FUNCS = ["sqrt", "abs", "min", "max", "sin", "cos", "tan", "asin", "acos", "atan"];
const EXPR_INPUTS = "input.expr, input.pexpr, input.dimval, input[data-dexpr], input[data-fval]";
const suggestBox = document.createElement("div");
suggestBox.id = "suggest";
suggestBox.hidden = true;
document.body.appendChild(suggestBox);
let suggestFor: HTMLInputElement | null = null;
let suggestItems: { name: string; insert: string; info: string }[] = [];
let suggestPick = -1;

function names(): { name: string; insert: string; info: string }[] {
  const out = model.parameters.map((p) => ({ name: p.name, insert: p.name, info: p.value != null ? fmtKind(p.value, p.kind) : "" }));
  const dims = [...model.constraints.values()].filter((c) => typeof c.name === "string").sort((a, b) => Number(customName(b)) - Number(customName(a)) || a.id - b.id);
  for (const c of dims) out.push({ name: c.name as string, insert: c.name as string, info: `${cname(c)} ${c.type === "Angle" ? fmtKind(c.angle as number, "angle") : fmtKind(dimValue(c)!, "length")}` });
  for (const f of FUNCS) out.push({ name: `${f}( )`, insert: `${f}(`, info: "" });
  return out;
}
const wordBefore = (el: HTMLInputElement) => (el.value.slice(0, el.selectionStart ?? el.value.length).match(/[A-Za-z_][A-Za-z0-9_]*$/) ?? [""])[0];

function updateSuggest(el: HTMLInputElement): void {
  const w = wordBefore(el);
  const before = el.value.slice(0, (el.selectionStart ?? 0) - w.length);
  // not right after a number (that is a unit, as in 3 mm), not for the name in "name = …"
  if (!w || /\d\s*$/.test(before) || /^\s*[A-Za-z_]\w*$/.test(el.value) && el.classList.contains("pname"))
    return hideSuggest();
  suggestItems = names().filter((n) => n.insert.toLowerCase().startsWith(w.toLowerCase()) && n.insert !== w).slice(0, 8);
  if (!suggestItems.length) return hideSuggest();
  suggestFor = el;
  suggestPick = -1;
  suggestBox.innerHTML = suggestItems.map((n, i) => `<div class="sitem" data-i="${i}"><b>${escape(n.name)}</b><span>${escape(n.info)}</span></div>`).join("");
  const r = el.getBoundingClientRect();
  suggestBox.style.left = `${r.left}px`;
  suggestBox.style.top = `${r.bottom + 2}px`;
  suggestBox.style.minWidth = `${Math.max(160, r.width)}px`;
  suggestBox.hidden = false;
}
function hideSuggest(): void {
  suggestBox.hidden = true;
  suggestFor = null;
}
function acceptSuggest(i: number): void {
  const el = suggestFor;
  const n = suggestItems[i];
  if (!el || !n) return;
  const end = el.selectionStart ?? el.value.length;
  const start = end - wordBefore(el).length;
  el.value = el.value.slice(0, start) + n.insert + el.value.slice(end);
  el.setSelectionRange(start + n.insert.length, start + n.insert.length);
  hideSuggest();
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
document.addEventListener("input", (ev) => {
  const el = ev.target as HTMLElement;
  if (el.matches?.(EXPR_INPUTS)) updateSuggest(el as HTMLInputElement);
});
document.addEventListener("focusout", () => setTimeout(() => document.activeElement !== suggestFor && hideSuggest(), 0));
// capture: before Enter submits the value box or Escape closes it
document.addEventListener("keydown", (ev) => {
  if (suggestBox.hidden || ev.target !== suggestFor) return;
  const move = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
  if (move) {
    suggestPick = (suggestPick + move + suggestItems.length) % suggestItems.length;
    suggestBox.querySelectorAll(".sitem").forEach((x, i) => x.classList.toggle("on", i === suggestPick));
  } else if (ev.key === "Tab" || (ev.key === "Enter" && suggestPick >= 0)) acceptSuggest(Math.max(0, suggestPick));
  else if (ev.key === "Escape") hideSuggest();
  else return;
  ev.preventDefault();
  ev.stopPropagation();
}, true);
suggestBox.addEventListener("pointerdown", (ev) => {
  ev.preventDefault(); // keep the focus in the input
  const i = (ev.target as HTMLElement).closest(".sitem") as HTMLElement | null;
  if (i) acceptSuggest(+i.dataset.i!);
});

/** The expression to send for a value of an operation or feature: a typed name becomes a parameter. */
async function named(e: Entry, kind: Kind): Promise<string | null> {
  if (!e.name) return e.value;
  const a = await run({ op: "parameter", name: e.name, expr: e.value, kind: evalKind(kind) });
  return a ? e.name : null;
}


// --- commands that pick geometry ---------------------------------------------------------------

const two = (prompt1: string, prompt2: string, f: (id: number) => boolean, g: (id: number, first: number) => boolean = f) =>
  (done: number[][]): Step | null =>
    done.length === 0 ? { prompt: prompt1, filter: f } : done.length === 1 ? { prompt: prompt2, filter: (id, d) => fresh(id, d) && g(id, d[0][0]) } : null;

const CONSTRAIN: Cmd[] = [
  {
    id: "coincident", label: "Coincident", icon: "coincident", tip: "Join a point to another point or put it on a curve",
    next: two("Pick a point", "Pick another point or a curve", isPt, (id) => isPt(id) || isCurve(id)),
    run: ([[p], [q]]) => constrain(isPt(q) ? { type: "Coincident", a: p, b: q } : { type: "PointOn", p, c: q }),
  },
  {
    id: "hv", label: "Horizontal / vertical", icon: "hv", tip: "Make a line horizontal or vertical, whichever is closer",
    next: (d) => (d.length === 0 ? { prompt: "Pick a line or a point", filter: (id) => isLin(id) || isPt(id) }
      : d.length === 1 && isPt(d[0][0]) ? { prompt: "Pick a second point", filter: (id, dd) => isPt(id) && fresh(id, dd) } : null),
    run: ([[a], b]) => {
      const dir = isPt(a) ? sub(model.xy(b[0])!, model.xy(a)!) : lineOf(model.entities.get(a)!).d;
      const type = Math.abs(dir[0]) >= Math.abs(dir[1]) ? "Horizontal" : "Vertical";
      return constrain({ type, a, b: b?.[0] ?? null });
    },
  },
  { id: "parallel", label: "Parallel", icon: "parallel", tip: "Make two lines parallel", next: two("Pick a line", "Pick the second line", isLin), run: ([[a], [b]]) => constrain({ type: "Parallel", a, b }) },
  { id: "perpendicular", label: "Perpendicular", icon: "perpendicular", tip: "Make two lines meet at a right angle", next: two("Pick a line", "Pick the second line", isLin), run: ([[a], [b]]) => constrain({ type: "Perpendicular", a, b }) },
  {
    id: "tangent", label: "Tangent", icon: "tangent", tip: "Make a line and a circle, or two circles, touch smoothly",
    next: two("Pick a line, circle or arc", "Pick the curve it should touch", isCurve, (id, a) => isCurve(id) && !(isLin(id) && isLin(a))),
    run: ([[a], [b]]) => constrain({ type: "Tangent", a, b }),
  },
  {
    id: "equal", label: "Equal", icon: "equal", tip: "Give two lines the same length, or two circles the same size",
    next: two("Pick a line or circle", "Pick the second one", (id) => isSeg(id) || isRound(id), (id, a) => (isSeg(a) ? isSeg(id) : isRound(id))),
    run: ([[a], [b]]) => constrain({ type: "Equal", a, b }),
  },
  { id: "concentric", label: "Concentric", icon: "concentric", tip: "Give two circles or arcs the same center", next: two("Pick a circle or arc", "Pick the second one", isRound), run: ([[a], [b]]) => constrain({ type: "Concentric", a, b }) },
  { id: "collinear", label: "Collinear", icon: "collinear", tip: "Put two lines on the same line", next: two("Pick a line", "Pick the second line", isLin), run: ([[a], [b]]) => constrain({ type: "Collinear", a, b }) },
  { id: "midpoint", label: "Midpoint", icon: "midpoint", tip: "Put a point in the middle of a line", next: two("Pick a point", "Pick the line", isPt, (id) => isSeg(id)), run: ([[p], [l]]) => constrain({ type: "Midpoint", p, l }) },
  {
    id: "symmetric", label: "Symmetric", icon: "symmetric", tip: "Mirror two points across a line",
    next: (d) => (d.length === 0 ? { prompt: "Pick a point", filter: isPt } : d.length === 1 ? { prompt: "Pick the second point", filter: (id, dd) => isPt(id) && fresh(id, dd) }
      : d.length === 2 ? { prompt: "Pick the line of symmetry", filter: isLin } : null),
    run: ([[p], [q], [axis]]) => constrain({ type: "Symmetry", p, q, axis }),
  },
  { id: "fix", label: "Fix", icon: "fix", tip: "Lock something in place", next: (d) => (d.length ? null : { prompt: "Pick what to lock", filter: () => true }), run: ([[e]]) => constrain({ type: "Fix", e }) },
];

function currentAngle(a: number, b: number): number {
  const [d1, d2] = [lineOf(model.entities.get(a)!).d, lineOf(model.entities.get(b)!).d];
  return deg(Math.atan2(wedge(d1, d2), d1[0] * d2[0] + d1[1] * d2[1]));
}

const DIMENSION: Cmd = {
  id: "dimension", label: "Dimension", icon: "dimension", key: "d", tip: "Set a length, distance, radius or angle",
  next: (d) => {
    if (d.length === 0) return { prompt: "Pick a line, circle, arc or point", filter: (id) => isCurve(id) || isPt(id) };
    const a = d[0][0];
    if (d.length === 1) {
      if (isPt(a)) return { prompt: "Pick a second point or a line", filter: (id, dd) => fresh(id, dd) && (isPt(id) || isLin(id)) };
      if (isLin(a))
        return model.type(a) === "segment"
          ? { prompt: "Pick another line for an angle, or tap empty space for the length", filter: (id, dd) => fresh(id, dd) && (isLin(id) || isPt(id)), optional: true }
          : { prompt: "Pick another line or a point", filter: (id, dd) => fresh(id, dd) && (isLin(id) || isPt(id)) };
    }
    return null;
  },
  run: async ([[a], b]) => {
    const c = b?.[0];
    if (c == null) {
      if (isRound(a)) {
        const r = await askExpr("Radius", "Radius", fmtNum(model.entities.get(a)!.shape!.radius!), "length");
        return r != null && addDimension({ type: "Radius", c: a, r: r.value, name: r.name }, "r", model.entities.get(a)!.shape!.radius!);
      }
      const L = await askExpr("Length", "Length", fmtNum(segLength(a)), "length");
      return L != null && addDimension({ type: "Distance", a, b: null, d: L.value, name: L.name }, "d", segLength(a));
    }
    const [p, q] = isPt(a) ? [a, c] : [c, a]; // point first
    if (isLin(a) && isLin(c)) {
      const v = await askExpr("Angle", "Angle", fmtNum(currentAngle(a, c)), "angle");
      return v != null && addDimension({ type: "Angle", a, v: null, b: c, angle: v.value, name: v.name }, "angle", rad(currentAngle(a, c)));
    }
    let d0: number;
    if (isPt(q)) d0 = dist(model.xy(p)!, model.xy(q)!);
    else {
      const l = lineOf(model.entities.get(q)!);
      d0 = Math.abs(wedge(l.d, sub(model.xy(p)!, l.p)));
    }
    const d = await askExpr("Distance", "Distance", fmtNum(d0), "length");
    return d != null && addDimension({ type: "Distance", a: p, b: q, d: d.value, name: d.name }, "d", d0);
  },
};

// A dimension that other constraints already determine can measure instead.
// `field` holds the value, `now` is the current size: used to keep the new label clear of others
async function addDimension(spec: Record<string, unknown>, field: string, now: number): Promise<Answer | null> {
  const typed = String(spec[field]);
  const guess = isNumber(typed) ? (field === "angle" ? rad(Number(typed)) : Number(typed)) : now;
  const place = freePlacement(vp, model, { id: -1, ...spec, [field]: guess } as Constraint);
  const sent = place ? { ...spec, place } : spec;
  const a = await constrain(sent);
  const id = a?.result as number | undefined;
  if (a && id != null && (a.solve?.conflicting.includes(id) || a.solve?.redundant.includes(id)))
    toast("Other constraints already set this size.", "error", false, {
      label: "Measure it instead",
      run: async () => (await run({ op: "undo" })) && constrain({ ...sent, reference: true }),
    });
  return a;
}

// the values of live features that can be edited, with their labels
const FEATURE_FIELDS: Record<string, [string, string, Kind][]> = {
  OffsetFeature: [["distance", "Distance", "length"]],
  LinearPatternFeature: [["n", "Copies", "count"], ["dx", "Spacing x", "length"], ["dy", "Spacing y", "length"]],
  CircularPatternFeature: [["n", "Copies", "count"], ["angle", "Angle", "angle"]],
  FilletFeature: [["radius", "Radius", "length"]],
  ChamferFeature: [["d1", "Distance", "length"], ["d2", "Second distance", "length"]],
};

/** Ask for feature values; returns field → expression, after creating any named parameters. */
async function askNamed(title: string, fields: [string, string, Kind][], initial: string[]): Promise<Record<string, string> | null> {
  const es = await askExprs(title, fields.map(([, label, kind], i) => ({ label, initial: initial[i], kind })));
  if (!es) return null;
  const out: Record<string, string> = {};
  for (const [i, [field, , kind]] of fields.entries()) {
    const v = await named(es[i], kind);
    if (v == null) return null;
    out[field] = v;
  }
  return out;
}

const many = (prompt: string, filter: (id: number) => boolean): Step => ({ prompt: `${prompt}, then press Done`, filter, many: true });

const MODIFY: Cmd[] = [
  {
    id: "fillet", label: "Fillet", icon: "fillet", tip: "Round a corner",
    next: two("Pick the first line at the corner", "Pick the second line", isEdge),
    run: async ([[a], [b]]) => {
      const e = await askExpr("Fillet", "Radius", fmtNum(nice(Math.min(segLength(a), segLength(b)) / 4)), "length");
      const r = e && (await named(e, "length"));
      return r != null && run({ op: "fillet", a, b, radius: r });
    },
  },
  {
    id: "chamfer", label: "Chamfer", icon: "chamfer", tip: "Cut a corner at an angle",
    next: two("Pick the first line at the corner", "Pick the second line", isSeg),
    run: async ([[a], [b]]) => {
      const e = await askExpr("Chamfer", "Distance", fmtNum(nice(Math.min(segLength(a), segLength(b)) / 4)), "length");
      const d = e && (await named(e, "length"));
      return d != null && run({ op: "chamfer", a, b, distance: d });
    },
  },
  {
    id: "offset", label: "Offset", icon: "offset", key: "o", tip: "Draw a parallel copy at a set distance. It follows the original.",
    next: (d) => (d.length ? null : many("Pick the curves to offset", (id) => isCurve(id) && model.type(id) !== "line")),
    run: async ([ids]) => {
      const e = await askExpr("Offset", "Distance", "2", "length");
      const d = e && (await named(e, "length"));
      return d != null && run({ op: "feature", feature: { type: "OffsetFeature", sources: ids, distance: d, join: "round" } });
    },
  },
  {
    id: "mirror", label: "Mirror", icon: "mirror", key: "m", tip: "Mirror geometry across a line. The copy stays symmetric.",
    next: (d) => (d.length === 0 ? many("Pick what to mirror", () => true) : d.length === 1 ? { prompt: "Pick the mirror line", filter: isLin } : null),
    run: ([ids, [axis]]) => run({ op: "mirror", ids: ids.filter((i) => i !== axis), axis }),
    prefill: (sel) => (sel.length >= 2 && isLin(sel[sel.length - 1]) ? [sel.slice(0, -1), [sel[sel.length - 1]]] : null),
  },
  {
    id: "rpattern", label: "Pattern", icon: "rpattern", tip: "Repeat geometry in a row. The copies follow the original.",
    next: (d) => (d.length ? null : many("Pick what to repeat", (id) => !isPt(id))),
    run: async ([ids]) => {
      const v = await askNamed("Pattern", FEATURE_FIELDS.LinearPatternFeature, ["3", "10", "0"]);
      return v && run({ op: "feature", feature: { type: "LinearPatternFeature", sources: ids, ...v } });
    },
  },
  {
    id: "cpattern", label: "Circular", icon: "cpattern", tip: "Repeat geometry around a center point. The copies follow the original.",
    next: (d) => (d.length === 0 ? many("Pick what to repeat", (id) => !isPt(id)) : d.length === 1 ? { prompt: "Pick the center point", filter: isPt } : null),
    run: async ([ids, [c]]) => {
      const v = await askNamed("Circular pattern", FEATURE_FIELDS.CircularPatternFeature, ["6", "360"]);
      return v && run({ op: "feature", feature: { type: "CircularPatternFeature", sources: ids, center: c, ...v } });
    },
  },
  {
    id: "construction", label: "Construction", icon: "construction", key: "x", tip: "Turn geometry into dashed helper geometry, or back",
    next: (d) => (d.length ? null : many("Pick the geometry", () => true)),
    run: async ([ids]) => {
      const v = !model.entities.get(ids[0])!.construction;
      for (const id of ids) await run({ op: "construction", id, value: v });
    },
  },
];

const CREATE_PICK: Cmd[] = [
  {
    id: "tline", label: "Tangent line", icon: "tline", tip: "A line touching two circles",
    next: two("Pick a circle or point", "Pick the second circle or point", (id) => isRound(id) || isPt(id), (id, a) => (isRound(id) || isPt(id)) && (isRound(id) || isRound(a))),
    run: ([[a], [b]]) => run({ op: "tangent_line", a, b, near: vp.toWorld(lastTap) }),
  },
  {
    id: "tcircle", label: "Tangent circle", icon: "tcircle", tip: "A circle touching three curves or points. The one nearest your last tap is used.",
    next: (d) => (d.length < 3 ? { prompt: ["Pick the first curve or point", "Pick the second", "Pick the third"][d.length], filter: (id, dd) => fresh(id, dd) && (isCurve(id) || isPt(id)) } : null),
    run: ([[a], [b], [c]]) => run({ op: "tangent_circle", a, b, c, near: vp.toWorld(lastTap) }),
  },
];

const ALL_CMDS = [...CONSTRAIN, DIMENSION, ...MODIFY, ...CREATE_PICK];

interface DrawDef {
  id: DrawTool;
  label: string;
  icon: string;
  key: string;
  tip: string;
  prompts: string[];
}
const DRAW: DrawDef[] = [
  { id: "line", label: "Line", icon: "line", key: "l", tip: "Draw connected lines", prompts: ["Pick the start point", "Pick the next point. Press Esc or tap Done to stop."] },
  { id: "circle", label: "Circle", icon: "circle", key: "c", tip: "Draw a circle from its center", prompts: ["Pick the center", "Pick a point on the circle"] },
  { id: "arc", label: "Arc", icon: "arc", key: "a", tip: "Draw an arc from its center", prompts: ["Pick the center", "Pick where the arc starts", "Pick where it ends"] },
  { id: "point", label: "Point", icon: "point", key: "p", tip: "Place a point", prompts: ["Pick where to place the point"] },
  { id: "guide", label: "Guide line", icon: "cline", key: "g", tip: "An endless dashed line to line things up", prompts: ["Pick a point on the line", "Pick its direction"] },
  { id: "trim", label: "Trim", icon: "trim", key: "t", tip: "Cut away part of a curve up to where it crosses others", prompts: ["Tap the part you want to remove"] },
  { id: "extend", label: "Extend", icon: "extend", key: "e", tip: "Lengthen a line or arc to the next curve", prompts: ["Tap near the end you want to extend"] },
];

// --- the command engine -------------------------------------------------------------------------

function step(): Step | null {
  return mode.kind === "cmd" ? mode.cmd.next(mode.done) : null;
}

function startCmd(cmd: Cmd): void {
  draft = [];
  const sel = [...selection];
  selection = [];
  selectedItem = null;
  const m: Mode = { kind: "cmd", cmd, done: [], collecting: [] };
  mode = m;
  const pre = cmd.prefill?.(sel);
  if (pre) m.done = pre;
  else {
    let rest = [...sel];
    for (let s = step(); s && rest.length; s = step()) {
      if (s.many) {
        const take = rest.filter((id) => s!.filter(id, m.done));
        if (!take.length) break;
        m.done.push(take);
        rest = rest.filter((id) => !take.includes(id));
      } else {
        const i = rest.findIndex((id) => s!.filter(id, m.done));
        if (i < 0) break;
        m.done.push([rest[i]]);
        rest.splice(i, 1);
      }
    }
    if (sel.length && step()?.optional) m.done.push([]);
  }
  if (sel.length && !step()) void finishCmd();
  else changed();
}

async function finishCmd(): Promise<void> {
  if (mode.kind !== "cmd") return;
  const { cmd, done } = mode;
  mode = { kind: "cmd", cmd, done: [], collecting: [] }; // ready for the next use
  changed();
  await cmd.run(done);
  changed();
}

function pickFor(id: number): void {
  if (mode.kind !== "cmd") return;
  const s = step();
  if (!s) return;
  if (s.many) {
    mode.collecting = mode.collecting.includes(id) ? mode.collecting.filter((x) => x !== id) : [...mode.collecting, id];
    return changed();
  }
  mode.done.push([id]);
  if (!step()) void finishCmd();
  else changed();
}

function doneStep(): void {
  if (mode.kind === "cmd") {
    const s = step();
    if (s?.many && mode.collecting.length) {
      mode.done.push(mode.collecting);
      mode.collecting = [];
    } else if (s?.optional) mode.done.push([]);
    else return;
    if (!step()) void finishCmd();
    else changed();
  } else if (mode.kind === "draw") {
    draft = [];
    changed();
  }
}

function setMode(m: Mode): void {
  mode = m;
  draft = [];
  if (m.kind !== "select") selectedItem = null;
  changed();
}
const toSelect = () => setMode({ kind: "select" });
const activeIds = (): number[] => (mode.kind === "cmd" ? [...mode.done.flat(), ...mode.collecting] : selection);

// --- drawing tools ------------------------------------------------------------------------------

function snapped(s: XY): XY {
  const w = vp.toWorld(s);
  if (!opts.snap || !opts.grid) return w;
  const g = vp.gridStep();
  return [Math.round(w[0] / g) * g, Math.round(w[1] / g) * g];
}
function ref(s: XY, tol: number): number | XY {
  return pick(vp, model, s, tol, (e) => e.type === "point") ?? snapped(s);
}

// Nearly horizontal or vertical lines snap straight, as in Fusion and FreeCAD.
function axisSnap(from: XY, to: XY): { p: XY; axis: "Horizontal" | "Vertical" | null } {
  const d = sub(to, from);
  const ang = Math.abs(Math.atan2(d[1], d[0]));
  const tol = rad(4);
  if (Math.min(ang, Math.PI - ang) < tol) return { p: [to[0], from[1]], axis: "Horizontal" };
  if (Math.abs(ang - Math.PI / 2) < tol) return { p: [from[0], to[1]], axis: "Vertical" };
  return { p: to, axis: null };
}
const pos = (r: number | XY): XY => (typeof r === "number" ? model.xy(r)! : r);
const arg = (r: number | XY) => (typeof r === "number" ? r : [r[0], r[1]]);

async function drawTap(tool: DrawTool, s: XY, tol: number): Promise<void> {
  if (tool === "point") {
    const w = snapped(s);
    await run({ op: "point", x: w[0], y: w[1], construction: opts.cons });
    return;
  }
  if (tool === "trim" || tool === "extend") {
    const id = pick(vp, model, s, tol, (e) => (tool === "trim" ? ["segment", "arc", "circle"] : ["segment", "arc"]).includes(e.type));
    if (id == null) return toast(tool === "trim" ? "Tap right on the curve you want to cut." : "Tap right on a line or arc.");
    await run({ op: tool, id, at: vp.toWorld(s) });
    return;
  }
  draft.push(ref(s, tol));
  if (tool === "line" && draft.length === 2) {
    const a = draft[0];
    let b = draft[1];
    const snap = axisSnap(pos(a), pos(b));
    if (typeof b !== "number") b = snap.p;
    if (dist(pos(a), pos(b)) * vp.scale < 3) return void draft.pop();
    const r = await run({ op: "segment", start: arg(a), end: arg(b), construction: opts.cons });
    const seg = r ? model.entities.get(r.result) : undefined;
    draft = seg ? [seg.end!] : [];
    if (seg && snap.axis && dist(axisSnap(pos(a), pos(b)).p, pos(b)) < 1e-9) await constrain({ type: snap.axis, a: seg.id, b: null });
  } else if (tool === "guide" && draft.length === 2) {
    const [p, q] = draft.map(pos);
    const d0 = draft[0];
    draft = [];
    await run({ op: "line", point: arg(d0), angle: Math.atan2(q[1] - p[1], q[0] - p[0]) });
  } else if (tool === "circle" && draft.length === 2) {
    const r = dist(pos(draft[0]), pos(draft[1]));
    const c = draft[0];
    draft = [];
    if (r * vp.scale >= 3) await run({ op: "circle", center: arg(c), radius: r, construction: opts.cons });
  } else if (tool === "arc" && draft.length === 3) {
    const [c, a, b] = draft.map(pos);
    const d = draft;
    draft = [];
    await run({ op: "arc", center: arg(d[0]), start: arg(d[1]), end: arg(d[2]), ccw: wedge(sub(a, c), sub(b, c)) > 0, construction: opts.cons });
  }
  redraw();
  renderPrompt();
}

function previewSvg(): string {
  if (mode.kind !== "draw" || draft.length === 0) return "";
  const m = snapped(mouse);
  const S = (p: XY) => vp.toScreen(p);
  const seg = (a: XY, b: XY) => `<path class="preview" d="M${S(a).join(" ")}L${S(b).join(" ")}"/>`;
  const p0 = pos(draft[0]);
  switch (mode.tool) {
    case "line": {
      const { p, axis } = axisSnap(p0, m);
      return seg(p0, p) + `<text class="preview-label" x="${S(p)[0] + 12}" y="${S(p)[1] - 10}">${fmtNum(dist(p0, p))} ${model.unit}${axis ? ` · ${axis === "Horizontal" ? "H" : "V"}` : ""}</text>`;
    }
    case "guide":
      return seg(p0, m) + `<text class="preview-label" x="${S(m)[0] + 12}" y="${S(m)[1] - 10}">${fmtNum(deg(Math.atan2(m[1] - p0[1], m[0] - p0[0])))}°</text>`;
    case "circle":
      return `<circle class="preview" cx="${S(p0)[0]}" cy="${S(p0)[1]}" r="${dist(p0, m) * vp.scale}"/>` + seg(p0, m) +
        `<text class="preview-label" x="${S(m)[0] + 12}" y="${S(m)[1] - 10}">R${fmtNum(dist(p0, m))}</text>`;
    case "arc": {
      if (draft.length === 1) return seg(p0, m);
      const a = pos(draft[1]);
      const r = dist(p0, a);
      const t0 = Math.atan2(a[1] - p0[1], a[0] - p0[0]);
      const t1 = Math.atan2(m[1] - p0[1], m[0] - p0[0]);
      const sw = ((((t1 - t0 + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const pts = Array.from({ length: 49 }, (_, k) => S([p0[0] + r * Math.cos(t0 + (sw * k) / 48), p0[1] + r * Math.sin(t0 + (sw * k) / 48)]));
      return `<path class="preview" d="M${pts.map((p) => p.join(" ")).join("L")}"/>` + seg(p0, a);
    }
  }
  return "";
}

// --- taps ----------------------------------------------------------------------------------------

async function onTap(s: XY, target: Element | null, touch: boolean): Promise<void> {
  const tol = touch ? 18 : 9;
  lastTap = s;
  if (mode.kind === "draw") return drawTap(mode.tool, s, tol);
  if (mode.kind === "cmd") {
    const st = step();
    if (!st) return;
    const d = mode.done;
    const id = pick(vp, model, s, tol, (e) => st.filter(e.id, d));
    if (id != null) return pickFor(id);
    if (st.optional) return doneStep();
    if (pick(vp, model, s, tol) != null) toast(st.prompt.replace(/, then press Done$/, "") + ".");
    return;
  }
  // select mode: entities first, then dimensions and badges, then features
  const id = pick(vp, model, s, tol);
  const item = (target?.closest?.("[data-constraint]") as HTMLElement | null)?.dataset.constraint;
  if (id == null && item) {
    selection = [];
    selectedItem = +item;
    changed();
    const c = model.constraints.get(+item);
    if (c && DIMENSIONS.has(c.type)) await editDimension(c.id, s);
    return;
  }
  if (id == null) {
    selectedItem = pickFeature(vp, model, s, tol);
    selection = [];
    return changed();
  }
  selectedItem = null;
  selection = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
  changed();
}

function dimValue(c: Constraint): number | null {
  switch (c.type) {
    case "Distance": case "HorizontalDistance": case "VerticalDistance": case "Diameter": return c.d as number;
    case "Radius": return c.r as number;
    case "Angle": return deg(c.angle as number);
  }
  return null;
}

const dimText = (c: Constraint) => (c.expr as string | undefined) ?? fmtNum(dimValue(c)!);
const dimKind = (c: Constraint): Kind => (c.type === "Angle" ? "angle" : "length");

async function editDimension(id: number, at: XY = lastTap): Promise<void> {
  const c = model.constraints.get(id);
  if (!c || dimValue(c) == null) return;
  if (c.reference) return toast("This dimension only measures. Turn off Measure only to set it.");
  const x = await askExpr(customName(c) ? `${cname(c)} ${c.name}` : cname(c), cname(c), dimText(c), dimKind(c), at);
  if (x != null && (x.value !== dimText(c) || (x.name && x.name !== c.name))) await run({ op: "set_value", id, value: x.value, name: x.name });
}

async function deleteSelection(): Promise<void> {
  if (selectedItem != null) {
    const id = selectedItem;
    selectedItem = null;
    await run({ op: model.constraints.has(id) ? "delete_constraint" : "delete_feature", id });
    return;
  }
  const ids = [...selection].reverse();
  selection = [];
  for (const id of ids) if (model.entities.has(id)) await run({ op: "delete", id, cascade: true });
  changed();
}

async function saveConfiguration(): Promise<void> {
  const input = document.getElementById("cfgname") as HTMLInputElement | null;
  const name = input?.value.trim() || `Set ${model.configurations.length + 1}`;
  await run({ op: "save_configuration", name });
}

async function addParameter(): Promise<void> {
  let n = model.parameters.length + 1;
  while (model.parameters.some((p) => p.name === `p${n}`)) n++;
  open.add("parameters");
  if (!(await run({ op: "parameter", name: `p${n}`, expr: "10", kind: "length" }))) return;
  const input = document.querySelector(`[data-pname="p${n}"]`) as HTMLInputElement | null;
  input?.focus();
  input?.select();
}

// --- inspector ----------------------------------------------------------------------------------

const inspectTarget = () => (mode.kind === "select" ? (selection.length === 1 && selectedItem == null ? selection[0] : selection.length === 0 ? selectedItem : null) : null);
let inspectSeq = 0;
async function refreshInspector(): Promise<void> {
  const id = inspectTarget();
  const seq = ++inspectSeq;
  if (id == null || !open.has("ga")) return void (inspected = null);
  const a = await conn.request({ op: "inspect", id });
  if (seq !== inspectSeq || inspectTarget() !== id) return;
  inspected = a.ok ? { id, data: a.result } : null;
  renderPalette();
}

// --- panels ---------------------------------------------------------------------------------------

function section(key: string, title: string, body: string, count?: number): string {
  return `<details data-key="${key}" ${open.has(key) ? "open" : ""}><summary>${title}${count != null ? `<span class="count">${count}</span>` : ""}</summary><div class="sbody">${body}</div></details>`;
}

function renderBrowser(): void {
  const el = $("browser");
  el.hidden = !opts.browser;
  if (!opts.browser) return;
  const ents = [...model.entities.values()].filter((e) => e.type !== "point" || isLonePoint(e)).sort((a, b) => a.id - b.id);
  const geo = ents.map((e) => row(e.id, `${KIND[e.type]} ${e.id}`, iconFor(e), "entity", selection.includes(e.id), e.construction ? "construction" : "")).join("");
  const cs = [...model.constraints.values()].sort((a, b) => a.id - b.id);
  const plain = cs.filter((c) => !DIMENSIONS.has(c.type));
  const dims = cs.filter((c) => DIMENSIONS.has(c.type));
  const conflict = new Set(model.solve?.conflicting ?? []);
  const crow = (c: Constraint) => row(c.id, `${cname(c)} <span class="muted">${model.refs(c).map(name).join(", ")}</span>`, GLYPH[c.type] ?? "dimension", "constraint", selectedItem === c.id, conflict.has(c.id) ? "conflict" : "", true);
  const drow = (c: Constraint) => {
    const val = c.reference ? `<span class="dimval measured" title="Measured">(${fmtNum(dimValue(c)!)})</span>`
      : `<input class="dimval" data-dim="${c.id}" ${TEXT_INPUT} value="${escape(dimText(c))}" title="${c.expr ? `= ${fmtNum(dimValue(c)!)}` : "A number or an expression"}">`;
    return `<li class="${selectedItem === c.id ? "selected" : ""} ${conflict.has(c.id) ? "conflict" : ""}" data-constraint="${c.id}">${icon(GLYPH[c.type] ?? "dimension", 16)}<span class="label">${cname(c)} <span class="muted">${escape(String(c.name ?? ""))}</span></span>` +
      `${val}<em>${unitOf(dimKind(c))}</em><button class="del" data-del="${c.id}" title="Remove">${icon("close", 14)}</button></li>`;
  };
  const kinds = (p: Param) => `<select data-pkind="${escape(p.name)}" title="What it measures">${(["length", "angle", "number"] as const).map((k) => `<option value="${k}" ${p.kind === k ? "selected" : ""}>${k === "number" ? "Number" : k === "angle" ? "Angle" : "Length"}</option>`).join("")}</select>`;
  const prow = (p: Param) => `<li class="param ${p.error ? "conflict" : ""}">` +
    `<input class="pname" data-pname="${escape(p.name)}" ${TEXT_INPUT} value="${escape(p.name)}" title="Name"><span class="eq">=</span>` +
    `<input class="pexpr" data-pexpr="${escape(p.name)}" ${TEXT_INPUT} value="${escape(p.expr)}" title="A number or an expression">` +
    `<button class="del" data-pdel="${escape(p.name)}" title="Remove">${icon("close", 14)}</button>` +
    `<div class="pinfo">${kinds(p)}<em>${p.error ? escape(humanize(p.error)) : p.value != null && !isNumber(p.expr) ? `= ${fmtKind(p.value, p.kind)}` : unitOf(p.kind)}</em></div></li>`;
  const cfgrow = (c: Config) => `<li class="config ${c.active ? "active" : ""}" data-config="${escape(c.name)}" title="Use these values">` +
    `${icon(c.active ? "check" : "dot", 16)}<span class="label">${escape(c.name)}</span>` +
    `<button class="del" data-cdel="${escape(c.name)}" title="Remove">${icon("close", 14)}</button></li>`;
  const sets = model.parameters.length ? `<div class="subhead">Sets</div>` +
    (model.configurations.length ? `<ul>${model.configurations.map(cfgrow).join("")}</ul>` : `<p class="muted">Save the current values as a set, like Small or Large, to switch between them.</p>`) +
    `<div class="row save"><input id="cfgname" ${TEXT_INPUT} placeholder="Set name"><button data-act="savecfg">Save values</button></div>` : "";
  const params = `${model.parameters.length ? `<ul>${model.parameters.map(prow).join("")}</ul>` : `<p class="muted">Name the sizes you reuse, like width or wall, then type them into dimensions: width / 2</p>`}` +
    `<div class="row"><button data-act="addparam">${icon("plus", 16)} Add parameter</button></div>` + sets;
  const feats = [...model.features.values()].map((f) =>
    row(f.id, `${FNAME[f.type] ?? f.type}${f.shapes ? "" : ` <span class="warn">can't be built</span>`}`, f.type === "OffsetFeature" ? "offset" : f.type === "MirrorFeature" ? "mirror" : f.type === "CircularPatternFeature" ? "cpattern" : "rpattern", "feature", selectedItem === f.id, "", true)).join("");
  el.innerHTML = `<div class="ptitle">Sketch <span class="muted">${model.unit}</span></div>` +
    section("parameters", "Parameters", params, model.parameters.length || undefined) +
    section("geometry", "Geometry", ents.length ? `<ul>${geo}</ul>` : `<p class="muted">Nothing drawn yet.</p>`, ents.length) +
    section("dimensions", "Dimensions", dims.length ? `<ul>${dims.map(drow).join("")}</ul>` : `<p class="muted">Use Dimension to set sizes.</p>`, dims.length) +
    section("constraints", "Constraints", plain.length ? `<ul>${plain.map(crow).join("")}</ul>` : `<p class="muted">None yet.</p>`, plain.length) +
    (feats ? section("features", "Offsets and patterns", `<ul>${feats}</ul>`, model.features.size) : "");
}

// points that are not the end or center of a curve
function isLonePoint(e: Entity): boolean {
  return ![...model.entities.values()].some((x) => x.start === e.id || x.end === e.id || x.center === e.id || x.point === e.id);
}
function isHelperPoint(e: Entity): boolean {
  return e.construction && [...model.entities.values()].some((x) => x.center === e.id);
}
function iconFor(e: Entity): string {
  return { point: "point", line: "cline", segment: "line", circle: "circle", arc: "arc" }[e.type];
}
function row(id: number, label: string, ic: string, kind: string, sel: boolean, cls: string, del = false): string {
  return `<li class="${sel ? "selected" : ""} ${cls}" data-${kind}="${id}">${icon(ic, 16)}<span class="label">${label}</span>${del ? `<button class="del" data-del="${id}" title="Remove">${icon("close", 14)}</button>` : ""}</li>`;
}

function statusCard(): string {
  if (model.entities.size === 0) return `<div class="status empty">Empty sketch<small>Pick a tool from Create to start drawing.</small></div>`;
  if (model.solve?.status === "conflict") return `<div class="status over">Conflicting constraints<small>Remove or undo the ones shown in red.</small></div>`;
  const d = model.dof;
  if (d === 0) return `<div class="status full">Fully constrained<small>Every size and position is defined.</small></div>`;
  return `<div class="status under">${d ?? "?"} degree${d === 1 ? "" : "s"} of freedom left<small>Blue geometry can still move. Add dimensions or constraints to fix it.</small></div>`;
}

function measure(id: number): string {
  const e = model.entities.get(id);
  if (!e) return "";
  const u = model.unit;
  if (e.type === "point") return `${fmtNum(e.xy![0])}, ${fmtNum(e.xy![1])} ${u}`;
  if (e.type === "segment") return `${fmtNum(segLength(id))} ${u} long`;
  if (e.type === "circle") return `radius ${fmtNum(e.shape!.radius!)} ${u}`;
  if (e.type === "arc") return `radius ${fmtNum(e.shape!.radius!)} ${u}, ${fmtNum(Math.abs(deg(e.shape!.sweep!)))}°`;
  return `at ${fmtNum(deg(e.angle!))}°`;
}

function renderPalette(): void {
  const el = $("palette");
  el.hidden = !opts.palette;
  if (!opts.palette) return;
  const toggle = (key: keyof typeof opts, label: string) => `<label class="switch"><input type="checkbox" data-opt="${key}" ${opts[key] ? "checked" : ""}><span>${label}</span></label>`;
  let sel: string;
  if (selection.length) {
    sel = `<ul>${selection.map((id) => `<li data-entity="${id}">${icon(iconFor(model.entities.get(id)!), 16)}<span class="label">${name(id)} <span class="muted">${measure(id)}</span></span></li>`).join("")}</ul>` +
      `<label class="switch"><input type="checkbox" data-cons ${selection.every((id) => model.entities.get(id)?.construction) ? "checked" : ""}><span>Construction</span></label>` +
      `<div class="row"><button data-act="delete">${icon("trash", 16)} Delete</button><button data-act="clear">Clear</button></div>`;
  } else if (selectedItem != null) {
    const c = model.constraints.get(selectedItem);
    const f = model.features.get(selectedItem);
    const label = c ? `${cname(c)} <span class="muted">${model.refs(c).map(name).join(", ")}</span>` : f ? FNAME[f.type] ?? f.type : "";
    const dim = c && DIMENSIONS.has(c.type) ? `<div class="form">` +
      `<label><span>Name</span><input data-dname="${c.id}" ${TEXT_INPUT} value="${escape(String(c.name))}"></label>` +
      `<label><span>Value</span>${c.reference ? `<input readonly value="${fmtNum(dimValue(c)!)}">` : `<input data-dexpr="${c.id}" ${TEXT_INPUT} value="${escape(dimText(c))}">`}<em>${unitOf(dimKind(c))}</em></label>` +
      `${c.expr ? `<div class="muted fx">= ${fmtKind(c.type === "Angle" ? (c.angle as number) : dimValue(c)!, dimKind(c))}</div>` : ""}</div>` +
      `<label class="switch"><input type="checkbox" data-dref="${c.id}" ${c.reference ? "checked" : ""}><span>Measure only</span></label>` +
      `<p class="muted">Use the name in other dimensions. Drag the dimension to move it.</p>` : "";
    const fields = f ? FEATURE_FIELDS[f.type] ?? [] : [];
    const fexpr = (f?.expr ?? {}) as Record<string, string>;
    const fv = (field: string, kind: Kind) => fexpr[field] ?? (kind === "angle" ? fmtNum(deg(f![field] as number)) : fmtNum(f![field] as number));
    const feat = fields.length ? `<div class="form">${fields.map(([field, lab, kind]) =>
      `<label><span>${lab}</span><input data-fval="${f!.id}" data-field="${field}" ${TEXT_INPUT} value="${escape(fv(field, kind))}"><em>${unitOf(kind)}</em></label>` +
      (fexpr[field] ? `<div class="muted fx">= ${kind === "count" ? f![field] : fmtKind(f![field] as number, kind)}</div>` : "")).join("")}</div>` +
      `<p class="muted">It follows the original. Values can use parameters.</p>` : "";
    sel = `<p>${label}</p>${dim}${feat}<div class="row">${c?.place ? `<button data-act="resetplace">Reset position</button>` : ""}<button data-act="delete">${icon("trash", 16)} Remove</button></div>`;
  } else sel = `<p class="muted">Tap geometry to select it. Tap again to deselect.</p>`;
  let ga = `<p class="muted">Select one item to see it in geometric algebra.</p>`;
  if (inspected && inspected.id === inspectTarget()) {
    const d = inspected.data;
    const MODEL: Record<string, string> = { PGA2D: "Projective (PGA)", CGA2D: "Conformal (CGA)", LSG2D: "Lie sphere (LSG)" };
    if (d.kind === "entity")
      ga = d.representations.map((r: any) => `<div class="rep"><div class="rname">${MODEL[r.model] ?? r.model} <span class="muted">${r.algebra}</span></div><code>${escape(r.multivector)}</code></div>`).join("");
    else if (d.kind === "constraint")
      ga = `<div class="rep"><div class="rname">Equation</div><code>${escape(d.formula)}</code><div class="muted">error ${d.residual.map((x: number) => x.toExponential(1)).join(", ")}</div></div>`;
    else ga = `<p class="muted">Built from ${d.sources.map(name).join(", ")}. It updates when they change.</p>`;
  }
  el.innerHTML = statusCard() +
    section("selection", "Selection", sel, selection.length || undefined) +
    section("display", "Display", toggle("grid", "Grid") + toggle("snap", "Snap to grid") + toggle("points", "Points") + toggle("dims", "Dimensions") + toggle("constraints", "Constraint icons")) +
    section("ga", "Geometric algebra", ga) +
    section("help", "Navigation", `<p>Drag empty space to pan. Pinch, scroll with ctrl or use the mouse wheel to zoom. Two-finger scroll on a trackpad pans.</p><p>Tap geometry to select it, then pick a tool. Or pick a tool first and follow the prompt.</p>`);
}

// Re-render a panel without losing what is being typed in it (e.g. when another tab edits).
function keepFocus(panel: string, render: () => void): void {
  const el = document.activeElement as HTMLInputElement | null;
  if (!el || el.tagName !== "INPUT" || !$(panel).contains(el)) return render();
  const key = el.id ? `#${CSS.escape(el.id)}` : Object.entries(el.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}="${CSS.escape(v ?? "")}"]`).join("");
  const typed = el.value !== el.defaultValue ? el.value : null;
  const [a, b] = [el.selectionStart, el.selectionEnd];
  render();
  const again = key ? ($(panel).querySelector(key.startsWith("#") ? key : `input${key}`) as HTMLInputElement | null) : null;
  if (!again) return;
  if (typed != null) again.value = typed;
  again.focus();
  if (a != null && b != null) again.setSelectionRange(a, b);
}

function renderPanels(): void {
  keepFocus("browser", renderBrowser);
  keepFocus("palette", renderPalette);
  renderRibbonState();
  renderPrompt();
}

for (const id of ["browser", "palette"]) {
  const el = $(id);
  el.addEventListener("toggle", (ev) => {
    const d = ev.target as HTMLDetailsElement;
    const k = d.dataset.key!;
    if (d.open) open.add(k);
    else open.delete(k);
    if (k === "ga" && d.open) refreshInspector();
  }, true);
  el.addEventListener("click", async (ev) => {
    const t = ev.target as HTMLElement;
    const b = t.closest("button") as HTMLButtonElement | null;
    if (b?.dataset.del) return void (await run({ op: model.constraints.has(+b.dataset.del) ? "delete_constraint" : "delete_feature", id: +b.dataset.del }));
    if (b?.dataset.pdel) return void (await run({ op: "delete_parameter", name: b.dataset.pdel }));
    if (b?.dataset.act === "addparam") return addParameter();
    if (b?.dataset.cdel) return void (await run({ op: "delete_configuration", name: b.dataset.cdel }));
    if (b?.dataset.act === "savecfg") return saveConfiguration();
    const cfg = (t.closest("li.config") as HTMLElement | null)?.dataset.config;
    if (cfg) return void (await run({ op: "apply_configuration", name: cfg }));
    if (b?.dataset.act === "delete") return deleteSelection();
    if (b?.dataset.act === "clear") return void ((selection = []), changed());
    if (b?.dataset.act === "resetplace" && selectedItem != null) return void (await run({ op: "place", id: selectedItem, place: {} }));
    if (b?.dataset.act === "edit" && selectedItem != null) return editDimension(selectedItem, [vp.width / 2, vp.height / 3]);
    if (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "OPTION") return;
    const li = t.closest("li") as HTMLElement | null;
    if (!li || li.classList.contains("param")) return;
    if (li.dataset.entity) {
      const id = +li.dataset.entity;
      if (mode.kind === "cmd") return pickFor(id);
      selectedItem = null;
      selection = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
    } else if (li.dataset.constraint || li.dataset.feature) {
      selection = [];
      selectedItem = +(li.dataset.constraint ?? li.dataset.feature)!;
    }
    changed();
  });
  el.addEventListener("change", async (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.opt) {
      (opts as any)[t.dataset.opt] = t.checked;
      renderNavbar();
      return redraw();
    }
    if (t.dataset.cons != null) {
      for (const id of selection) if (model.entities.get(id)?.construction !== t.checked) await run({ op: "construction", id, value: t.checked });
      return;
    }
    // what was typed is committed now: redraws show the result rather than keeping the text
    if (t.tagName === "INPUT" && t.type === "text") t.defaultValue = t.value;
    // if it failed, show the value as it was again
    const ok = (a: Answer | null) => a ?? ((document.activeElement as HTMLElement | null)?.blur(), renderPanels());
    const id = +(t.dataset.dim ?? t.dataset.dexpr ?? t.dataset.dname ?? t.dataset.dref ?? NaN);
    const c = model.constraints.get(id);
    const text = t.value.trim();
    if ((t.dataset.dim || t.dataset.dexpr) && c) {
      const e = entry(text);
      return void (e.value && (e.value !== dimText(c) || e.name) ? ok(await run({ op: "set_value", id, value: e.value, name: e.name })) : renderPanels());
    }
    if (t.dataset.dname && c) return void ok(await run({ op: "rename", old: c.name, new: text }));
    if (t.dataset.dref && c) return void ok(await run({ op: "reference", id, value: t.checked }));
    if (t.dataset.fval) {
      const e = entry(t.value);
      const f = model.features.get(+t.dataset.fval);
      const kind = FEATURE_FIELDS[f?.type ?? ""]?.find(([k]) => k === t.dataset.field)?.[2];
      if (!f || !kind || !e.value) return renderPanels();
      const v = await named(e, kind);
      return void ok(v == null ? null : await run({ op: "set_value", id: f.id, field: t.dataset.field, value: v }));
    }
    const p = model.parameters.find((q) => q.name === (t.dataset.pname ?? t.dataset.pexpr ?? t.dataset.pkind));
    if (!p) return;
    if (t.dataset.pname) return void (text !== p.name ? ok(await run({ op: "rename", old: p.name, new: text })) : undefined);
    if (t.dataset.pexpr) return void (text && text !== p.expr ? ok(await run({ op: "parameter", name: p.name, expr: text })) : renderPanels());
    if (t.dataset.pkind) return void ok(await run({ op: "parameter", name: p.name, expr: p.expr, kind: t.value }));
  });
  el.addEventListener("mouseover", (ev) => {
    const li = (ev.target as HTMLElement).closest("li") as HTMLElement | null;
    const ent = li?.dataset.entity ? +li.dataset.entity : null;
    const item = li?.dataset.constraint ? +li.dataset.constraint : li?.dataset.feature ? +li.dataset.feature : null;
    if (ent !== hover || item !== hoverItem) {
      hover = ent;
      hoverItem = item;
      redraw();
    }
  });
}

// --- ribbon, menu, prompt and navigation ---------------------------------------------------------

function tool(id: string, ic: string, label: string, tip: string, key?: string, small = false): string {
  return `<button class="tool ${small ? "small" : ""}" data-tool="${id}" title="${escape(tip)}${key ? ` (${key.toUpperCase()})` : ""}">${icon(ic, small ? 20 : 22)}${small ? "" : `<span>${label}</span>`}</button>`;
}

interface ToolDef {
  id: string;
  icon: string;
  label: string;
  tip: string;
  key?: string;
}
const fromDraw = (d: DrawDef): ToolDef => ({ id: d.id, icon: d.icon, label: d.label, tip: d.tip, key: d.key });
const SELECT_TOOL: ToolDef = { id: "select", icon: "select", label: "Select", tip: "Select and drag", key: "s" };
const GROUPS: Record<string, ToolDef[]> = {
  Create: [...DRAW.slice(0, 5).map(fromDraw), ...CREATE_PICK],
  Modify: [...DRAW.slice(5).map(fromDraw), ...MODIFY],
  Constrain: CONSTRAIN,
};

function renderRibbon(): void {
  const group = (title: string, body: string) => `<div class="group"><div class="tools">${body}</div><div class="gtitle">${title}</div></div>`;
  const byId = (id: string) => [SELECT_TOOL, ...Object.values(GROUPS).flat(), DIMENSION].find((t) => t.id === id)!;
  const compact = ["select", "line", "circle", "arc", "trim", "dimension"].map((id) => {
    const t = byId(id);
    return tool(t.id, t.icon, t.label, t.tip, t.key);
  }).join("") + Object.keys(GROUPS).map((g) => `<button class="tool drop" data-menu="${g}" title="More ${g.toLowerCase()} tools">${icon(GROUPS[g][0].icon, 22)}<span>${g} ▾</span></button>`).join("");
  $("ribbon").innerHTML =
    `<div class="quick"><button class="qbtn" data-menu="file" title="File">${icon("menu")}<span>File</span></button>` +
    `<button class="qbtn" data-act="undo" title="Undo (Ctrl+Z)">${icon("undo")}</button><button class="qbtn" data-act="redo" title="Redo (Ctrl+Shift+Z)">${icon("redo")}</button></div>` +
    group("Create", [tool("select", "select", "Select", "Select and drag", "s"), ...DRAW.slice(0, 5).map((d) => tool(d.id, d.icon, d.label, d.tip, d.key)), ...CREATE_PICK.map((c) => tool(c.id, c.icon, c.label, c.tip))].join("")) +
    group("Modify", [...DRAW.slice(5).map((d) => tool(d.id, d.icon, d.label, d.tip, d.key)), ...MODIFY.map((c) => tool(c.id, c.icon, c.label, c.tip, c.key))].join("")) +
    group("Constrain", `<div class="grid2">${CONSTRAIN.map((c) => tool(c.id, c.icon, c.label, `${c.label}: ${c.tip}`, c.key, true)).join("")}</div>`) +
    group("Dimension", tool(DIMENSION.id, DIMENSION.icon, DIMENSION.label, DIMENSION.tip, DIMENSION.key)) +
    `<div class="compact">${compact}</div>` +
    `<div class="spacer"></div><div class="quick"><button class="qbtn" data-act="browser" title="Show or hide the browser">${icon("left")}</button><button class="qbtn" data-act="palette" title="Show or hide the sketch palette">${icon("right")}</button></div>`;
  renderNavbar();
}

function renderNavbar(): void {
  $("navbar").innerHTML = `<button data-act="fit" title="Fit to view (F)">${icon("fit")}</button><button data-act="zoomout" title="Zoom out">${icon("zoomout")}</button><button data-act="zoomin" title="Zoom in">${icon("zoomin")}</button>` +
    `<span class="sep"></span>` +
    `<button data-act="togdims" class="toggle ${opts.dims ? "on" : ""}" title="${opts.dims ? "Hide" : "Show"} dimensions (V)">${icon("dimension")}</button>` +
    `<button data-act="togcons" class="toggle ${opts.constraints ? "on" : ""}" title="${opts.constraints ? "Hide" : "Show"} constraint icons (B)">${icon("parallel")}</button>`;
}

function activeTool(): string {
  return mode.kind === "select" ? "select" : mode.kind === "draw" ? mode.tool : mode.cmd.id;
}
function renderRibbonState(): void {
  const t = activeTool();
  document.querySelectorAll<HTMLButtonElement>("#ribbon .tool").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
  ($("ribbon").querySelector('[data-act="undo"]') as HTMLButtonElement).disabled = model.undo === 0;
  ($("ribbon").querySelector('[data-act="redo"]') as HTMLButtonElement).disabled = model.redo === 0;
  ($("ribbon").querySelector('[data-act="browser"]') as HTMLElement).classList.toggle("on", opts.browser);
  ($("ribbon").querySelector('[data-act="palette"]') as HTMLElement).classList.toggle("on", opts.palette);
}

function renderPrompt(): void {
  const el = $("prompt");
  let title = "";
  let text = "";
  let canDone = false;
  if (mode.kind === "draw") {
    const t = mode.tool;
    const d = DRAW.find((x) => x.id === t)!;
    title = d.label;
    text = d.prompts[Math.min(draft.length, d.prompts.length - 1)];
    canDone = t === "line" && draft.length > 0;
  } else if (mode.kind === "cmd") {
    const s = step();
    title = mode.cmd.label;
    text = s ? s.prompt : "";
    canDone = !!s && ((!!s.many && mode.collecting.length > 0) || !!s.optional);
    if (s?.many) text += mode.collecting.length ? ` (${mode.collecting.length} picked)` : "";
  }
  el.hidden = !title;
  if (!title) return;
  const chip = mode.kind === "draw" && ["line", "circle", "arc", "point"].includes(mode.tool)
    ? `<button class="chip ${opts.cons ? "on" : ""}" data-act="consmode" title="Draw construction geometry: dashed helpers that don't count as the outline (X)">${icon("construction", 16)} Construction</button>` : "";
  el.innerHTML = `<b>${escape(title)}</b><span>${escape(text)}</span>${chip}${canDone ? `<button data-act="done">Done</button>` : ""}<button class="x" data-act="cancel" title="Close (Esc)">${icon("close", 16)}</button>`;
}

async function action(a: string): Promise<void> {
  switch (a) {
    case "undo": case "redo": await run({ op: a }); break;
    case "fit": fit(); break;
    case "zoomin": vp.zoomAt([vp.width / 2, vp.height / 2], 1.4); redraw(); break;
    case "zoomout": vp.zoomAt([vp.width / 2, vp.height / 2], 1 / 1.4); redraw(); break;
    case "browser": opts.browser = !opts.browser; renderPanels(); break;
    case "palette": opts.palette = !opts.palette; renderPanels(); break;
    case "done": doneStep(); break;
    case "consmode": opts.cons = !opts.cons; renderPrompt(); redraw(); break;
    case "togdims": opts.dims = !opts.dims; renderNavbar(); redraw(); renderPalette(); break;
    case "togcons": opts.constraints = !opts.constraints; renderNavbar(); redraw(); renderPalette(); break;
    case "cancel": toSelect(); break;
  }
}

document.body.addEventListener("click", async (ev) => {
  const b = (ev.target as HTMLElement).closest("button") as HTMLButtonElement | null;
  if (!b || b.closest("#browser, #palette, #float, #toast")) return;
  if (b.dataset.menu) return showMenu(b);
  if (b.closest("#menu") && b.dataset.tool) hideMenu();
  if (b.dataset.tool) {
    const t = b.dataset.tool;
    hideMenu();
    if (t === "select") return toSelect();
    const d = DRAW.find((x) => x.id === t);
    if (d) return setMode({ kind: "draw", tool: d.id });
    const c = ALL_CMDS.find((x) => x.id === t);
    if (c) return startCmd(c);
  }
  if (b.dataset.act) return action(b.dataset.act);
  if (b.dataset.file) return fileAction(b.dataset.file);
});

let menuFor = "";
function showMenu(anchor: HTMLElement): void {
  const el = $("menu");
  const which = anchor.dataset.menu!;
  if (!el.hidden && menuFor === which) return hideMenu();
  menuFor = which;
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.min(r.left, window.innerWidth - 230)}px`;
  el.style.top = `${r.bottom + 4}px`;
  el.hidden = false;
  if (which !== "file") {
    el.innerHTML = GROUPS[which].map((t) => `<button class="mtool" data-tool="${t.id}">${icon(t.icon, 18)}<span>${t.label}</span>${t.key ? `<kbd>${t.key.toUpperCase()}</kbd>` : ""}</button>`).join("");
    return;
  }
  el.innerHTML = `<button data-file="new">New sketch</button><button data-file="open">Open…</button><button data-file="save">Save</button>` +
    `<hr><button data-file="svg">Export as SVG</button><button data-file="dxf">Export as DXF</button><hr><div class="mtitle">Examples</div>` +
    examples.map((e) => `<button data-file="ex:${e.name}">${escape(e.title)}</button>`).join("");
  el.hidden = false;
}
function hideMenu(): void {
  $("menu").hidden = true;
}
document.addEventListener("pointerdown", (ev) => {
  if (!(ev.target as HTMLElement).closest("#menu, [data-menu]")) hideMenu();
});

let examples: { name: string; title: string }[] = [];
async function loadExamples(): Promise<void> {
  const a = await conn.request({ op: "examples" });
  if (a.ok) examples = a.result;
}

function download(file: string, text: string, type: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function fileAction(f: string): Promise<void> {
  hideMenu();
  if (f === "new") {
    toSelect();
    await run({ op: "new", unit: model.unit });
    return fit();
  }
  if (f === "open") return ($("file") as HTMLInputElement).click();
  if (f.startsWith("ex:")) {
    toSelect();
    selection = [];
    if (await run({ op: "example", name: f.slice(3) })) fit();
    return;
  }
  const format = f === "save" ? "json" : f;
  const a = await conn.request({ op: "export", format });
  if (!a.ok) return toast(humanize(a.error ?? "Export failed."), "error");
  download(`sketch.${format}`, a.result, { json: "application/json", svg: "image/svg+xml", dxf: "application/dxf" }[format]!);
}

$("file").addEventListener("change", async (ev) => {
  const t = ev.target as HTMLInputElement;
  const file = t.files?.[0];
  t.value = "";
  if (!file) return;
  try {
    const doc = JSON.parse(await file.text());
    selection = [];
    if (await run({ op: "load", document: doc })) fit();
  } catch {
    toast("That file isn't a sketch.", "error");
  }
});

function fit(): void {
  vp.fit(extentPoints(model));
  fitted = model.entities.size > 0 || fitted;
  redraw();
}

// --- drawing ---------------------------------------------------------------------------------------

function redraw(): void {
  const highlight = new Set<number>();
  for (const id of [selectedItem, hoverItem]) {
    const c = id != null ? model.constraints.get(id) : undefined;
    if (c) model.refs(c).forEach((r) => highlight.add(r));
  }
  render(svg, vp, model, {
    selection: activeIds(), hover, selectedItem, hoverItem, highlight, preview: previewSvg(),
    showConstraints: opts.constraints, showDimensions: opts.dims, showPoints: opts.points, showGrid: opts.grid,
  });
  renderStatus();
}

function renderStatus(): void {
  const w = vp.toWorld(mouse);
  $("statusbar").innerHTML = `<span class="${conn.connected ? "on" : "off"}">${conn.connected ? "Connected" : "Connecting…"}</span>` +
    `<span class="coords">x ${fmtNum(w[0])}  y ${fmtNum(w[1])} ${model.unit}</span><span class="muted">grid ${fmtNum(vp.gridStep())} ${model.unit}</span>`;
}

// --- pointer, touch and wheel --------------------------------------------------------------------

const screenPos = (ev: { clientX: number; clientY: number }): XY => {
  const r = svg.getBoundingClientRect();
  return [ev.clientX - r.left, ev.clientY - r.top];
};

const pointers = new Map<number, XY>();
type Gesture = { kind: "tap" | "pan" | "drag" | "dim"; start: XY; touch: boolean; target: Element | null; ox: number; oy: number; id?: number; before?: Place };
let gesture: Gesture | null = null;
let pinch: { d0: number; w0: XY; s0: number } | null = null;
let dragInFlight = false;
let dragTarget: XY | null = null;

async function sendDrag(id: number): Promise<void> {
  if (dragInFlight || !dragTarget) return;
  dragInFlight = true;
  const t = dragTarget;
  dragTarget = null;
  const a = await conn.request({ op: "drag", id, x: t[0], y: t[1] });
  dragInFlight = false;
  if (a.ok) {
    model.apply(a);
    redraw();
  }
  if (dragTarget) sendDrag(id);
}

function startPinch(): void {
  const [a, b] = [...pointers.values()];
  const mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  pinch = { d0: Math.max(dist(a, b), 1), w0: vp.toWorld(mid), s0: vp.scale };
}

svg.addEventListener("pointerdown", (ev) => {
  svg.focus();
  const s = screenPos(ev);
  mouse = s;
  try {
    svg.setPointerCapture(ev.pointerId);
  } catch {
    // synthetic pointers cannot be captured
  }
  if (ev.isPrimary) {
    // a new first finger or button press: nothing else can still be down
    pointers.clear();
    pinch = null;
  }
  pointers.set(ev.pointerId, s);
  if (pointers.size === 2) {
    if (gesture?.kind === "drag") void endDrag();
    gesture = null;
    return startPinch();
  }
  if (pointers.size > 2) return;
  const touch = ev.pointerType !== "mouse";
  const panOnly = ev.pointerType === "mouse" && ev.button !== 0;
  gesture = { kind: panOnly ? "pan" : "tap", start: s, touch, target: ev.target as Element, ox: vp.ox, oy: vp.oy };
});

svg.addEventListener("pointermove", (ev) => {
  const s = screenPos(ev);
  mouse = s;
  if (!pointers.has(ev.pointerId)) {
    // hovering with a mouse
    const h = pick(vp, model, s, 9);
    const item = ((ev.target as Element).closest?.("[data-constraint]") as HTMLElement | null)?.dataset.constraint;
    hover = h;
    hoverItem = item ? +item : null;
    return redraw();
  }
  pointers.set(ev.pointerId, s);
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    vp.scale = Math.min(1e5, Math.max(1e-3, (pinch.s0 * dist(a, b)) / pinch.d0));
    vp.ox = mid[0] - pinch.w0[0] * vp.scale;
    vp.oy = mid[1] + pinch.w0[1] * vp.scale;
    return redraw();
  }
  const g = gesture;
  if (!g) return;
  if (g.kind === "tap") {
    if (dist(s, g.start) < (g.touch ? 10 : 4)) return;
    const dim = mode.kind === "select" ? (g.target?.closest?.(".dim[data-constraint]") as HTMLElement | null) : null;
    const p = mode.kind === "select" && !dim ? pick(vp, model, g.start, g.touch ? 18 : 9, (e) => e.type === "point") : null;
    if (dim) {
      g.kind = "dim";
      g.id = +dim.dataset.constraint!;
      g.before = model.constraints.get(g.id)?.place as Place | undefined;
      selection = [];
      selectedItem = g.id;
    } else if (p != null) {
      g.kind = "drag";
      g.id = p;
    } else g.kind = "pan";
  }
  if (g.kind === "dim") {
    const c = model.constraints.get(g.id!);
    const f = c ? dimFrame(model, c) : null;
    if (c && f) {
      c.place = placementAt(f, vp.toWorld(s));
      redraw();
    }
    return;
  }
  if (g.kind === "pan") {
    vp.ox = g.ox + s[0] - g.start[0];
    vp.oy = g.oy + s[1] - g.start[1];
    redraw();
  } else if (g.kind === "drag") {
    dragTarget = vp.toWorld(s);
    sendDrag(g.id!);
  }
});

async function endDimDrag(id: number, before: Place | undefined): Promise<void> {
  const c = model.constraints.get(id);
  if (!c?.place) return;
  if (!(await run({ op: "place", id, place: c.place }))) {
    c.place = before;
    redraw();
  }
}

async function endDrag(): Promise<void> {
  while (dragInFlight) await new Promise((r) => setTimeout(r, 5));
  await run({ op: "drag_end" });
}

function pointerEnd(ev: PointerEvent, cancelled: boolean): void {
  pointers.delete(ev.pointerId);
  if (pinch) {
    if (pointers.size < 2) pinch = null;
    gesture = null;
    return;
  }
  const g = gesture;
  gesture = null;
  if (!g) return;
  if (g.kind === "drag") void endDrag();
  else if (g.kind === "dim") void endDimDrag(g.id!, g.before);
  else if (g.kind === "tap" && !cancelled) void onTap(g.start, g.target, g.touch);
}
svg.addEventListener("pointerup", (ev) => pointerEnd(ev, false));
svg.addEventListener("pointercancel", (ev) => pointerEnd(ev, true));
svg.addEventListener("pointerleave", () => {
  if (pointers.size === 0 && (hover != null || hoverItem != null)) {
    hover = hoverItem = null;
    redraw();
  }
});
svg.addEventListener("contextmenu", (ev) => ev.preventDefault());
svg.addEventListener("dblclick", (ev) => {
  if (mode.kind === "draw" && mode.tool === "line") {
    ev.preventDefault();
    doneStep();
  }
});

svg.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const s = screenPos(ev);
  // pinch on a trackpad arrives with ctrlKey; a mouse wheel moves in coarse integer steps
  const mouseWheel = ev.deltaMode !== 0 || (ev.deltaX === 0 && Number.isInteger(ev.deltaY) && Math.abs(ev.deltaY) >= 40);
  if (ev.ctrlKey || ev.metaKey) vp.zoomAt(s, Math.exp(-ev.deltaY * 0.01));
  else if (mouseWheel) vp.zoomAt(s, Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0015)));
  else {
    vp.ox -= ev.deltaX;
    vp.oy -= ev.deltaY;
  }
  redraw();
}, { passive: false });

// keep the browser from zooming the page on pinch (Safari)
for (const t of ["gesturestart", "gesturechange"]) document.addEventListener(t, (e) => e.preventDefault());

window.addEventListener("keydown", async (ev) => {
  const t = ev.target as HTMLElement;
  if (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA") return;
  const mod = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  if (mod && k === "z") {
    ev.preventDefault();
    return void (await run({ op: ev.shiftKey ? "redo" : "undo" }));
  }
  if (mod && k === "y") return void (ev.preventDefault(), await run({ op: "redo" }));
  if (mod && k === "a") {
    ev.preventDefault();
    toSelect();
    selection = [...model.entities.values()].filter((e) => !isHelperPoint(e)).map((e) => e.id);
    return changed();
  }
  if (mod) return;
  if (ev.key === "Escape") {
    hideMenu();
    if (mode.kind === "draw" && draft.length) {
      draft = [];
      return changed();
    }
    if (mode.kind === "cmd" && (mode.done.length || mode.collecting.length)) return setMode({ kind: "cmd", cmd: mode.cmd, done: [], collecting: [] });
    if (mode.kind !== "select") return toSelect();
    selection = [];
    selectedItem = null;
    return changed();
  }
  if (ev.key === "Enter") return doneStep();
  if (ev.key === "Delete" || ev.key === "Backspace") return void (ev.preventDefault(), await deleteSelection());
  if (k === "f") return fit();
  if (k === "v") return action("togdims");
  if (k === "b") return action("togcons");
  if (k === "x" && mode.kind === "draw") return action("consmode");
  if (k === "s") return toSelect();
  const d = DRAW.find((x) => x.key === k);
  if (d) return setMode({ kind: "draw", tool: d.id });
  const c = ALL_CMDS.find((x) => x.key === k);
  if (c) startCmd(c);
});

new ResizeObserver(() => {
  const r = wrap.getBoundingClientRect();
  const first = vp.width === 800 && vp.height === 600;
  vp.width = r.width;
  vp.height = r.height;
  svg.setAttribute("width", String(r.width));
  svg.setAttribute("height", String(r.height));
  if (first) vp.fit([]);
  redraw();
}).observe(wrap);

// --- start -------------------------------------------------------------------------------------------

conn.onOpen = () => {
  loadState();
  loadExamples();
};
conn.onClose = () => renderStatus();
conn.onBroadcast = (a) => {
  model.apply(a);
  changed();
};
renderRibbon();
renderPanels();
conn.connect();
