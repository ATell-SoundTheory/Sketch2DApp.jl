// WebSocket connection to the Julia server: requests carry a request id "rid" (commands use
// "id" for entities) and are answered with {"reply": rid, ...}; changes made from other
// tabs arrive as {"broadcast": true, ...}.

export type XY = [number, number];

export interface Shape {
  type: "segment" | "arc" | "circle";
  a?: XY;
  b?: XY;
  center?: XY;
  radius?: number;
  start?: number;
  sweep?: number;
}

export type Status = "full" | "under" | "over";

export interface Entity {
  id: number;
  type: "point" | "line" | "segment" | "circle" | "arc";
  construction: boolean;
  status?: Status;
  xy?: XY;
  angle?: number;
  point?: number;
  start?: number;
  end?: number;
  center?: number;
  ccw?: boolean;
  shape?: Shape;
}

export interface Constraint {
  id: number;
  type: string;
  [field: string]: unknown;
}

export interface Feature {
  id: number;
  type: string;
  shapes: Shape[] | null;
  [field: string]: unknown;
}

export interface Delta<T> {
  updated: T[];
  removed: number[];
}

export interface Param {
  name: string;
  kind: "length" | "angle" | "number";
  expr: string;
  value?: number; // sketch unit, radians or plain
  error?: string;
}

export interface Config {
  name: string;
  values: Record<string, string>;
  active: boolean; // the parameters have these values now
}

export interface Changes {
  entities: Delta<Entity>;
  constraints: Delta<Constraint>;
  features: Delta<Feature>;
  parameters?: Param[];
  configurations?: Config[];
  unit?: string;
}

export interface SolveInfo {
  status: string;
  dof: number | null;
  residual: number;
  redundant: number[];
  conflicting: number[];
}

export interface Answer {
  ok: boolean;
  error?: string;
  result?: any;
  changes?: Changes;
  solve?: SolveInfo;
  undo?: number;
  redo?: number;
  dof?: number;
  broadcast?: boolean;
  reply?: number;
}

export class Connection {
  private ws: WebSocket | null = null;
  private next = 1;
  private pending = new Map<number, (a: Answer) => void>();
  onBroadcast: (a: Answer) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  connect(): void {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => this.onOpen();
    ws.onclose = () => {
      for (const resolve of this.pending.values()) resolve({ ok: false, error: "connection lost" });
      this.pending.clear();
      this.onClose();
      setTimeout(() => this.connect(), 1500);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data) as Answer;
      if (msg.broadcast) return this.onBroadcast(msg);
      const resolve = msg.reply != null ? this.pending.get(msg.reply) : undefined;
      if (resolve) {
        this.pending.delete(msg.reply!);
        resolve(msg);
      }
    };
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  request(cmd: Record<string, unknown>): Promise<Answer> {
    if (!this.connected) return Promise.resolve({ ok: false, error: "not connected" });
    const rid = this.next++;
    return new Promise((resolve) => {
      this.pending.set(rid, resolve);
      this.ws!.send(JSON.stringify({ ...cmd, rid }));
    });
  }
}
