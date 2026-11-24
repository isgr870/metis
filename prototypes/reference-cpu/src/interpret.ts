import { walkExprs, walkStmts, containsSync } from "./analyze.ts";
import type { Expr, KernelDecl, Loc, Stmt } from "./ast.ts";
import { evalConst, evalShape, formatIndex, linearIndex, product } from "./const.ts";
import { MetisError } from "./error.ts";

export type TraceStep = {
  title: string;
  phase: "private" | "visible" | "registers" | "publish";
  epoch: number;
  where: string;
  tileMem: { name: string; dims: number[]; values: number[]; writers: number[] }[];
  lanes: { id: number; locals: Record<string, number> }[];
  device?: { name: string; dims: number[]; values: number[] }[];
};

export type RegionRT = {
  name: string;
  dims: number[];
  access: "in" | "out" | "inout";
  data: Float32Array;
};

type Priv = { data: Float32Array; dims: number[] };
type Lane = { id: number; active: boolean; env: Map<string, number | Priv> };

type TileBuf = {
  name: string;
  dims: number[];
  data: Float32Array;
  writer: Int16Array;
  multiW: Uint8Array;
  reader: Int16Array;
  multiR: Uint8Array;
};

type Pub = { tile: string; lane: number; value: number };

type Ctx = {
  env: Map<string, number>;
  regions: Map<string, RegionRT>;
  snaps: Map<string, Float32Array>;
  pending: Map<string, Map<number, Pub>>;
  tiles: Map<string, TileBuf>;
  tx: number;
  ty: number;
  tz: number;
  gx: number;
  gy: number;
  gz: number;
  laneCount: number;
  epoch: number;
  barriers: number;
  deviceWrites: number;
  trace: boolean;
  steps: TraceStep[];
  kernelName: string;
};

function f32(n: number): number {
  return Math.fround(n);
}

function asInt(n: number, loc: Loc, what: string): number {
  if (!Number.isInteger(n)) throw new MetisError(`${what} must be an integer, got ${n}`, loc);
  return n;
}

function nonNegInt(n: number, loc: Loc, what: string): number {
  if (!Number.isInteger(n) || n < 0) {
    throw new MetisError(`${what} must be a non-negative integer, got ${n}`, loc);
  }
  return n;
}

export function interpretKernel(
  kernel: KernelDecl,
  regions: RegionRT[],
  env: Map<string, number>,
  trace: boolean,
): { grid: number[]; lanes: number; barriers: number; deviceWrites: number; steps: TraceStep[] } {
  const raw = kernel.grid.map((e) => nonNegInt(evalConst(e, env), e.loc, "Grid extent"));
  const gx = raw[0] ?? 1;
  const gy = raw[1] ?? 1;
  const gz = raw[2] ?? 1;
  const tileCount = gx * gy * gz;
  if (tileCount > 512) {
    throw new MetisError(
      `Launch has ${tileCount} tiles; this reference CPU caps a launch at 512`,
      kernel.loc,
    );
  }
  const laneCount = nonNegInt(evalConst(kernel.lanes, env), kernel.lanes.loc, "Lane count");
  if (laneCount < 1 || laneCount > 256) {
    throw new MetisError(`Lane count must be from 1 to 256, got ${laneCount}`, kernel.loc);
  }

  const regionMap = new Map(regions.map((r) => [r.name, r]));
  const loads = new Set<string>();
  const stores = new Set<string>();
  collectIo(kernel.body, loads, stores);
  const snaps = new Map<string, Float32Array>();
  for (const r of regions) {
    snaps.set(r.name, loads.has(r.name) && stores.has(r.name) ? r.data.slice() : r.data);
  }

  const ctx: Ctx = {
    env,
    regions: regionMap,
    snaps,
    pending: new Map(),
    tiles: new Map(),
    tx: 0,
    ty: 0,
    tz: 0,
    gx,
    gy,
    gz,
    laneCount,
    epoch: 0,
    barriers: 0,
    deviceWrites: 0,
    trace,
    steps: [],
    kernelName: kernel.name,
  };

  for (let tz = 0; tz < gz; tz++) {
    for (let ty = 0; ty < gy; ty++) {
      for (let tx = 0; tx < gx; tx++) {
        ctx.tx = tx;
        ctx.ty = ty;
        ctx.tz = tz;
        ctx.epoch = 0;
        ctx.tiles = allocTiles(kernel, env);
        const lanes: Lane[] = [];
        for (let id = 0; id < laneCount; id++) lanes.push({ id, active: true, env: new Map() });
        execBlock(kernel.body, lanes, ctx);
        closeEpoch(ctx, kernel.loc);
        if (trace && tx === 0 && ty === 0 && tz === 0) {
          snap(ctx, lanes, "Tile finished: lane registers hold what each lane computed", "registers");
        }
      }
    }
  }

  for (const [name, writes] of ctx.pending) {
    const region = regionMap.get(name);
    if (!region) throw new MetisError(`Unknown region '${name}'`, kernel.loc);
    for (const [lin, ent] of writes) region.data[lin] = ent.value;
  }

  if (trace && ctx.steps.length < 48) {
    ctx.steps.push({
      title: `Superstep publish of ${kernel.name}: device memory is visible to the next kernel`,
      phase: "publish",
      epoch: 0,
      where: kernel.name,
      tileMem: [],
      lanes: [],
      device: regions
        .filter((r) => r.data.length <= 4096)
        .map((r) => ({ name: r.name, dims: [...r.dims], values: Array.from(r.data) })),
    });
  }

  const grid = raw.length === 1 ? [gx] : raw.length === 2 ? [gx, gy] : [gx, gy, gz];
  return {
    grid,
    lanes: laneCount,
    barriers: ctx.barriers,
    deviceWrites: ctx.deviceWrites,
    steps: ctx.steps,
  };
}

function allocTiles(kernel: KernelDecl, env: Map<string, number>): Map<string, TileBuf> {
  const tiles = new Map<string, TileBuf>();
  for (const s of kernel.body) {
    if (s.k !== "tile") continue;
    const dims = evalShape(s.dims, env, s.loc);
    const n = product(dims);
    if (n > 16384) {
      throw new MetisError(`Tile memory ${s.name} has ${n} elements; cap is 16384`, s.loc);
    }
    tiles.set(s.name, {
      name: s.name,
      dims,
      data: new Float32Array(n),
      writer: new Int16Array(n).fill(-1),
      multiW: new Uint8Array(n),
      reader: new Int16Array(n).fill(-1),
      multiR: new Uint8Array(n),
    });
  }
  return tiles;
}

function collectIo(stmts: Stmt[], loads: Set<string>, stores: Set<string>) {
  walkStmts(stmts, (s) => {
    if (s.k === "store" && s.space === "dev") stores.add(s.name);
    const exprs: Expr[] = [];
    if (s.k === "let") exprs.push(s.init);
    else if (s.k === "reduce") exprs.push(s.expr);
    else if (s.k === "assign" || s.k === "store") {
      exprs.push(s.expr);
      for (const i of s.index) exprs.push(i);
    } else if (s.k === "if") exprs.push(s.cond);
    else if (s.k === "for") {
      exprs.push(s.lo);
      exprs.push(s.hi);
    }
    for (const e of exprs) {
      walkExprs(e, (x) => {
        if (x.k === "load" && x.space === "dev") loads.add(x.name);
      });
    }
  });
}

function execBlock(stmts: Stmt[], lanes: Lane[], ctx: Ctx) {
  for (const s of stmts) execStmt(s, lanes, ctx);
}

function execStmt(stmt: Stmt, lanes: Lane[], ctx: Ctx) {
  switch (stmt.k) {
    case "tile":
      return;
    case "barrier":
      syncPoint(lanes, ctx, stmt.loc, false);
      return;
    case "reduce":
      reduceAdd(stmt, lanes, ctx);
      return;
    case "if":
      execIf(stmt, lanes, ctx);
      return;
    case "for":
      execFor(stmt, lanes, ctx);
      return;
    case "let":
      for (const lane of lanes) {
        if (!lane.active) continue;
        if (stmt.dims) {
          const dims = evalShape(stmt.dims, ctx.env, stmt.loc);
          const data = new Float32Array(product(dims));
          data.fill(f32(evalExpr(stmt.init, lane, ctx)));
          lane.env.set(stmt.name, { data, dims });
        } else {
          lane.env.set(stmt.name, f32(evalExpr(stmt.init, lane, ctx)));
        }
      }
      return;
    case "assign":
      for (const lane of lanes) {
        if (!lane.active) continue;
        assign(stmt, lane, ctx);
      }
      return;
    case "store":
      for (const lane of lanes) {
        if (!lane.active) continue;
        store(stmt, lane, ctx);
      }
      return;
    default:
      return;
  }
}

function execIf(stmt: Extract<Stmt, { k: "if" }>, lanes: Lane[], ctx: Ctx) {
  const saved = lanes.map((l) => l.active);
  const conds = lanes.map((l) => (l.active ? evalExpr(stmt.cond, l, ctx) !== 0 : false));
  for (let i = 0; i < lanes.length; i++) lanes[i]!.active = saved[i]! && conds[i]!;
  execBlock(stmt.then, lanes, ctx);
  for (let i = 0; i < lanes.length; i++) lanes[i]!.active = saved[i]! && !conds[i]!;
  if (stmt.else.length) execBlock(stmt.else, lanes, ctx);
  for (let i = 0; i < lanes.length; i++) lanes[i]!.active = saved[i]!;
}

function execFor(stmt: Extract<Stmt, { k: "for" }>, lanes: Lane[], ctx: Ctx) {
  if (!containsSync(stmt.body)) {
    for (const lane of lanes) {
      if (!lane.active) continue;
      const lo = asInt(evalExpr(stmt.lo, lane, ctx), stmt.lo.loc, "Loop start");
      const hi = asInt(evalExpr(stmt.hi, lane, ctx), stmt.hi.loc, "Loop end");
      const prev = saveBind(lane, stmt.name);
      const saved = lanes.map((l) => l.active);
      for (const other of lanes) other.active = false;
      lane.active = true;
      for (let i = lo; i < hi; i++) {
        lane.env.set(stmt.name, i);
        execBlock(stmt.body, lanes, ctx);
      }
      for (let k = 0; k < lanes.length; k++) lanes[k]!.active = saved[k]!;
      restoreBind(lane, stmt.name, prev);
    }
    return;
  }

  const active = lanes.filter((l) => l.active);
  if (active.length === 0) return;
  const lo0 = asInt(evalExpr(stmt.lo, active[0]!, ctx), stmt.lo.loc, "Loop start");
  const hi0 = asInt(evalExpr(stmt.hi, active[0]!, ctx), stmt.hi.loc, "Loop end");
  for (const lane of active) {
    const lo = asInt(evalExpr(stmt.lo, lane, ctx), stmt.lo.loc, "Loop start");
    const hi = asInt(evalExpr(stmt.hi, lane, ctx), stmt.hi.loc, "Loop end");
    if (lo !== lo0 || hi !== hi0) {
      throw new MetisError(
        "Loop bounds differ across lanes, but the body contains a barrier or reduce",
        stmt.loc,
      );
    }
  }
  const prevs = lanes.map((l) => saveBind(l, stmt.name));
  for (let i = lo0; i < hi0; i++) {
    for (const lane of lanes) if (lane.active) lane.env.set(stmt.name, i);
    execBlock(stmt.body, lanes, ctx);
  }
  for (let k = 0; k < lanes.length; k++) restoreBind(lanes[k]!, stmt.name, prevs[k]!);
}

function reduceAdd(stmt: Extract<Stmt, { k: "reduce" }>, lanes: Lane[], ctx: Ctx) {
  if (lanes.some((l) => !l.active)) {
    throw new MetisError("Divergent reduce: every lane in the tile must reach it together", stmt.loc);
  }
  const vals = lanes.map((lane) => evalExpr(stmt.expr, lane, ctx));
  syncPoint(lanes, ctx, stmt.loc, true);
  let sum = 0;
  for (const v of vals) sum = f32(sum + v);
  for (const lane of lanes) lane.env.set(stmt.name, sum);
}

function syncPoint(lanes: Lane[], ctx: Ctx, loc: Loc, fromReduce: boolean) {
  const active = lanes.filter((l) => l.active).length;
  if (active !== 0 && active !== lanes.length) {
    const what = fromReduce ? "reduce" : "barrier";
    throw new MetisError(
      `Divergent ${what}: every lane in the tile must reach it together`,
      loc,
    );
  }
  if (active === 0) return;
  const n = ctx.barriers + 1;
  const traced = ctx.trace && ctx.tx === 0 && ctx.ty === 0 && ctx.tz === 0;
  if (traced) {
    snap(
      ctx,
      lanes,
      fromReduce
        ? `Reduce ${n}: values are in, tile writes are still private`
        : `Before barrier ${n}: tile writes are still private to the lane that wrote them`,
      "private",
    );
  }
  closeEpoch(ctx, loc);
  ctx.epoch++;
  ctx.barriers++;
  if (traced) {
    snap(
      ctx,
      lanes,
      fromReduce
        ? `Reduce ${n}: implicit barrier, then a lane-ordered sum`
        : `Barrier ${n}: every lane in the tile can read tile memory`,
      "visible",
    );
  }
}

function closeEpoch(ctx: Ctx, loc: Loc) {
  for (const tile of ctx.tiles.values()) {
    const n = tile.data.length;
    for (let i = 0; i < n; i++) {
      const w = tile.writer[i]!;
      const r = tile.reader[i]!;
      const bad =
        tile.multiW[i] === 1 || (w !== -1 && r !== -1 && (tile.multiR[i] === 1 || r !== w));
      if (bad) {
        throw new MetisError(
          `Tile (${ctx.tx}, ${ctx.ty}) race on tile memory ${tile.name}[${formatIndex(tile.dims, i)}]: lanes must not share a cell until a barrier`,
          loc,
        );
      }
    }
    tile.writer.fill(-1);
    tile.multiW.fill(0);
    tile.reader.fill(-1);
    tile.multiR.fill(0);
  }
}

function snap(ctx: Ctx, lanes: Lane[], title: string, phase: TraceStep["phase"]) {
  if (ctx.steps.length >= 48) return;
  ctx.steps.push({
    title,
    phase,
    epoch: ctx.epoch,
    where: `tile (${ctx.tx}, ${ctx.ty})`,
    tileMem: [...ctx.tiles.values()].map((tile) => ({
      name: tile.name,
      dims: [...tile.dims],
      values: Array.from(tile.data),
      writers: Array.from(tile.writer),
    })),
    lanes: lanes.map((lane) => {
      const locals: Record<string, number> = {};
      for (const [k, v] of lane.env) if (typeof v === "number") locals[k] = v;
      return { id: lane.id, locals };
    }),
  });
}

function noteWrite(tile: TileBuf, lin: number, lane: number) {
  if (tile.writer[lin] === -1) tile.writer[lin] = lane;
  else if (tile.writer[lin] !== lane) tile.multiW[lin] = 1;
}

function noteRead(tile: TileBuf, lin: number, lane: number) {
  if (tile.reader[lin] === -1) tile.reader[lin] = lane;
  else if (tile.reader[lin] !== lane) tile.multiR[lin] = 1;
}

function assign(stmt: Extract<Stmt, { k: "assign" }>, lane: Lane, ctx: Ctx) {
  const val = f32(evalExpr(stmt.expr, lane, ctx));
  const cur = lane.env.get(stmt.name);
  if (stmt.index.length === 0) {
    if (cur && typeof cur !== "number") {
      throw new MetisError(`${stmt.name} is an array; assign an element`, stmt.loc);
    }
    if (cur === undefined && !ctx.env.has(stmt.name)) {
      throw new MetisError(`Unknown name '${stmt.name}'`, stmt.loc);
    }
    lane.env.set(stmt.name, val);
    return;
  }
  if (!cur || typeof cur === "number") {
    throw new MetisError(`${stmt.name} is not a private array`, stmt.loc);
  }
  const idx = stmt.index.map((e) => asInt(evalExpr(e, lane, ctx), e.loc, "Index"));
  const lin = linearIndex(cur.dims, idx, stmt.loc, stmt.name);
  cur.data[lin] = val;
}

function store(stmt: Extract<Stmt, { k: "store" }>, lane: Lane, ctx: Ctx) {
  const val = f32(evalExpr(stmt.expr, lane, ctx));
  const idx = stmt.index.map((e) => asInt(evalExpr(e, lane, ctx), e.loc, "Index"));
  if (stmt.space === "tile") {
    const tile = ctx.tiles.get(stmt.name);
    if (!tile) throw new MetisError(`Unknown tile memory '${stmt.name}'`, stmt.loc);
    const lin = linearIndex(tile.dims, idx, stmt.loc, stmt.name);
    noteWrite(tile, lin, lane.id);
    tile.data[lin] = val;
    return;
  }
  const region = ctx.regions.get(stmt.name);
  if (!region) throw new MetisError(`Unknown region '${stmt.name}'`, stmt.loc);
  if (region.access === "in") {
    throw new MetisError(`Region ${stmt.name} is in; a kernel cannot write it`, stmt.loc);
  }
  const lin = linearIndex(region.dims, idx, stmt.loc, stmt.name);
  const tileId = `${ctx.tx},${ctx.ty},${ctx.tz}`;
  let bucket = ctx.pending.get(stmt.name);
  if (!bucket) {
    bucket = new Map();
    ctx.pending.set(stmt.name, bucket);
  }
  const prev = bucket.get(lin);
  if (prev && (prev.tile !== tileId || prev.lane !== lane.id)) {
    const where =
      prev.tile !== tileId
        ? `tile (${prev.tile}) and tile (${tileId})`
        : `lane ${prev.lane} and lane ${lane.id} in tile (${tileId})`;
    throw new MetisError(
      `Publish conflict on ${stmt.name}[${formatIndex(region.dims, lin)}]: ${where} both write it in one kernel`,
      stmt.loc,
    );
  }
  bucket.set(lin, { tile: tileId, lane: lane.id, value: val });
  ctx.deviceWrites++;
}

function evalExpr(expr: Expr, lane: Lane, ctx: Ctx): number {
  switch (expr.k) {
    case "num":
      return expr.v;
    case "name":
      return lookup(expr.name, lane, ctx, expr.loc);
    case "unary":
      return f32(-evalExpr(expr.expr, lane, ctx));
    case "bin": {
      if (expr.op === "&&") {
        const l = evalExpr(expr.left, lane, ctx);
        if (l === 0) return 0;
        return evalExpr(expr.right, lane, ctx) !== 0 ? 1 : 0;
      }
      if (expr.op === "||") {
        const l = evalExpr(expr.left, lane, ctx);
        if (l !== 0) return 1;
        return evalExpr(expr.right, lane, ctx) !== 0 ? 1 : 0;
      }
      const l = evalExpr(expr.left, lane, ctx);
      const r = evalExpr(expr.right, lane, ctx);
      switch (expr.op) {
        case "+":
          return f32(l + r);
        case "-":
          return f32(l - r);
        case "*":
          return f32(l * r);
        case "/":
          if (r === 0) throw new MetisError("Division by zero", expr.loc);
          return f32(l / r);
        case "%":
          if (r === 0) throw new MetisError("Modulo by zero", expr.loc);
          return f32(l % r);
        case "<":
          return l < r ? 1 : 0;
        case "<=":
          return l <= r ? 1 : 0;
        case ">":
          return l > r ? 1 : 0;
        case ">=":
          return l >= r ? 1 : 0;
        case "==":
          return l === r ? 1 : 0;
        case "!=":
          return l !== r ? 1 : 0;
        default:
          throw new MetisError(`Bad operator`, expr.loc);
      }
    }
    case "index": {
      const cur = lane.env.get(expr.name);
      if (!cur || typeof cur === "number") {
        throw new MetisError(`${expr.name} is not a private array`, expr.loc);
      }
      const idx = expr.index.map((e) => asInt(evalExpr(e, lane, ctx), e.loc, "Index"));
      return cur.data[linearIndex(cur.dims, idx, expr.loc, expr.name)]!;
    }
    case "load": {
      const idx = expr.index.map((e) => asInt(evalExpr(e, lane, ctx), e.loc, "Index"));
      if (expr.space === "tile") {
        const tile = ctx.tiles.get(expr.name);
        if (!tile) throw new MetisError(`Unknown tile memory '${expr.name}'`, expr.loc);
        const lin = linearIndex(tile.dims, idx, expr.loc, expr.name);
        noteRead(tile, lin, lane.id);
        return tile.data[lin]!;
      }
      const snap = ctx.snaps.get(expr.name);
      const region = ctx.regions.get(expr.name);
      if (!snap || !region) throw new MetisError(`Unknown region '${expr.name}'`, expr.loc);
      const lin = linearIndex(region.dims, idx, expr.loc, expr.name);
      return snap[lin]!;
    }
    case "call": {
      if (expr.args.length !== 2) throw new MetisError(`${expr.name} expects 2 arguments`, expr.loc);
      const a = evalExpr(expr.args[0]!, lane, ctx);
      const b = evalExpr(expr.args[1]!, lane, ctx);
      if (expr.name === "ceil") {
        if (b === 0) throw new MetisError("ceil divisor is zero", expr.loc);
        return Math.ceil(a / b);
      }
      if (expr.name === "min") return f32(Math.min(a, b));
      return f32(Math.max(a, b));
    }
  }
}

function lookup(name: string, lane: Lane, ctx: Ctx, loc: Loc): number {
  switch (name) {
    case "lane.id":
      return lane.id;
    case "lane.count":
      return ctx.laneCount;
    case "tile.x":
      return ctx.tx;
    case "tile.y":
      return ctx.ty;
    case "tile.z":
      return ctx.tz;
    case "grid.x":
      return ctx.gx;
    case "grid.y":
      return ctx.gy;
    case "grid.z":
      return ctx.gz;
    default:
      break;
  }
  if (lane.env.has(name)) {
    const v = lane.env.get(name)!;
    if (typeof v !== "number") throw new MetisError(`${name} is an array`, loc);
    return v;
  }
  const c = ctx.env.get(name);
  if (c !== undefined) return c;
  throw new MetisError(`Unknown name '${name}'`, loc);
}

type Saved = { had: boolean; val?: number | Priv };

function saveBind(lane: Lane, name: string): Saved {
  if (!lane.env.has(name)) return { had: false };
  return { had: true, val: lane.env.get(name) };
}

function restoreBind(lane: Lane, name: string, saved: Saved) {
  if (!saved.had) lane.env.delete(name);
  else lane.env.set(name, saved.val!);
}
