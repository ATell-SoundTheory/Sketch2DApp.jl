// Client-side copy of the sketch, kept in sync from the server's change sets.

import type { Answer, Changes, Config, Constraint, Entity, Feature, Param, SolveInfo, XY } from "./protocol";

// fields of constraint specifications that hold entity ids
const REF_KEYS = ["a", "b", "c", "e", "p", "q", "l", "v", "axis", "at"];

export class Model {
  entities = new Map<number, Entity>();
  constraints = new Map<number, Constraint>();
  features = new Map<number, Feature>();
  parameters: Param[] = [];
  configurations: Config[] = [];
  unit = "mm";
  solve: SolveInfo | null = null;
  dof: number | null = null;
  undo = 0;
  redo = 0;

  reset(state: any): void {
    this.entities.clear();
    this.constraints.clear();
    this.features.clear();
    this.unit = state.unit;
    this.parameters = state.parameters ?? [];
    this.configurations = state.configurations ?? [];
    for (const e of Object.values(state.entities)) this.entities.set((e as Entity).id, e as Entity);
    for (const c of Object.values(state.constraints)) this.constraints.set((c as Constraint).id, c as Constraint);
    for (const f of Object.values(state.features)) this.features.set((f as Feature).id, f as Feature);
  }

  apply(a: Answer): void {
    if (a.changes) this.applyChanges(a.changes);
    if (a.solve) {
      this.solve = a.solve;
      if (a.solve.dof != null) this.dof = a.solve.dof;
    }
    if (a.dof != null) this.dof = a.dof;
    if (a.undo != null) this.undo = a.undo;
    if (a.redo != null) this.redo = a.redo;
  }

  private applyChanges(c: Changes): void {
    const sync = <T extends { id: number }>(map: Map<number, T>, d: { updated: T[]; removed: number[] }) => {
      for (const id of d.removed) map.delete(id);
      for (const x of d.updated) map.set(x.id, x);
    };
    sync(this.entities, c.entities);
    sync(this.constraints, c.constraints);
    sync(this.features, c.features);
    if (c.parameters) this.parameters = c.parameters;
    if (c.configurations) this.configurations = c.configurations;
    if (c.unit) this.unit = c.unit;
  }

  xy(id: number | undefined): XY | undefined {
    return id == null ? undefined : this.entities.get(id)?.xy;
  }

  isLinear(id: number): boolean {
    const t = this.entities.get(id)?.type;
    return t === "segment" || t === "line";
  }
  isRound(id: number): boolean {
    const t = this.entities.get(id)?.type;
    return t === "circle" || t === "arc";
  }
  isPoint(id: number): boolean {
    return this.entities.get(id)?.type === "point";
  }
  isCurve(id: number): boolean {
    return this.isLinear(id) || this.isRound(id);
  }
  type(id: number): string | undefined {
    return this.entities.get(id)?.type;
  }

  /** Entity ids a constraint refers to. */
  refs(c: Constraint): number[] {
    return REF_KEYS.map((k) => c[k]).filter((v): v is number => typeof v === "number" && this.entities.has(v));
  }

  constraintsOn(ids: number[]): Constraint[] {
    const set = new Set(ids);
    return [...this.constraints.values()].filter((c) => this.refs(c).some((r) => set.has(r)));
  }
}
