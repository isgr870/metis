import { containsSync, walkExprs, walkStmts } from "./analyze.ts";
import type { Expr, KernelDecl, Program, Stmt } from "./ast.ts";
import { evalConst, evalShape, product } from "./const.ts";
import { MetisError } from "./error.ts";

type Binding = { kind: "scalar" } | { kind: "array"; dims: number[]; len: number };

class Code {
  private lines: string[] = [];
  private indent = 0;

  push(line: string) {
    this.lines.push(`${"  ".repeat(this.indent)}${line}`);
  }

  text(): string {
    return this.lines.join("\n");
  }

  nest(fn: () => void) {
    this.indent++;
    fn();
    this.indent--;
  }
}

type Ctx = {
  code: Code;
  mask: string;
  bindings: Map<string, Binding>;
  paramNames: Set<string>;
  constNames: Set<string>;
  regions: Map<string, number[]>;
  tiles: Map<string, number[]>;
  freshId: number;
};

function fresh(ctx: Ctx, prefix: string): string {
  ctx.freshId++;
  return `${prefix}${ctx.freshId}`;
}

/** Scalar C for the same schedule as the JavaScript lowering. Not a GPU and not a race checker. */
export function lowerC(prog: Program, env: Map<string, number>): string {
  const code = new Code();
  const args = prog.regions.map((r) => `float *r_${r.name}`).join(", ");
  code.push(`void metis_run(${args}) {`);
  code.nest(() => {
    code.push(`metis_ok = 1;`);
    code.push(`metis_hp = 0;`);
    for (const c of prog.consts) code.push(`const float c_${c.name} = ${num(env.get(c.name)!)};`);
    for (const p of prog.params) code.push(`const float p_${p.name} = ${num(env.get(p.name)!)};`);
    const paramNames = new Set(prog.params.map((p) => p.name));
    const constNames = new Set(prog.consts.map((c) => c.name));
    const regions = new Map(prog.regions.map((r) => [r.name, evalShape(r.dims, env, r.loc)]));
    for (const kernel of prog.kernels) {
      emitKernel(kernel, env, code, paramNames, constNames, regions);
    }
  });
  code.push(`}`);
  return `${PRELUDE}\n${code.text()}\n`;
}

const PRELUDE = `/* Metis reference lowering — scalar C schedule.
   Same association and visibility staging as the interpreter's JavaScript lowering.
   Compile with -fno-fast-math -ffp-contract=off. This file does not detect races. */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static int metis_ok = 1;
static unsigned char metis_heap[8 << 20];
static size_t metis_hp;

static void metis_fail(const char *msg) {
  if (metis_ok) fprintf(stderr, "%s\\n", msg);
  metis_ok = 0;
}

static void *metis_bump(size_t n) {
  size_t aligned = (n + 15u) & ~(size_t)15u;
  if (metis_hp + aligned > sizeof metis_heap) {
    metis_fail("scratch exhausted");
    return metis_heap;
  }
  void *p = metis_heap + metis_hp;
  metis_hp += aligned;
  memset(p, 0, aligned);
  return p;
}

static inline float fadd(float l, float r) { return l + r; }
static inline float fsub(float l, float r) { return l - r; }
static inline float fmul(float l, float r) { return l * r; }
static inline float fdiv2(float l, float r) {
  if (r == 0.0f) { metis_fail("Division by zero"); return 0.0f; }
  return l / r;
}
static inline float fmod2(float l, float r) {
  if (r == 0.0f) { metis_fail("Modulo by zero"); return 0.0f; }
  return fmodf(l, r);
}
static inline float fmin2(float l, float r) { return l < r ? l : r; }
static inline float fmax2(float l, float r) { return l > r ? l : r; }
static inline float mceil2(float a, float d) {
  if (d == 0.0f) { metis_fail("ceil divisor is zero"); return 0.0f; }
  return ceilf(a / d);
}
`;

function emitKernel(
  kernel: KernelDecl,
  env: Map<string, number>,
  code: Code,
  paramNames: Set<string>,
  constNames: Set<string>,
  regions: Map<string, number[]>,
) {
  const grid = kernel.grid.map((e) => evalConst(e, env));
  const gx = grid[0] ?? 1;
  const gy = grid[1] ?? 1;
  const gz = grid[2] ?? 1;
  const lanes = evalConst(kernel.lanes, env);
  const loads = new Set<string>();
  const stores = new Set<string>();
  walkStmts(kernel.body, (s) => {
    if (s.k === "store" && s.space === "dev") stores.add(s.name);
    const exprs: Expr[] = [];
    if (s.k === "let") exprs.push(s.init);
    if (s.k === "reduce") exprs.push(s.expr);
    if (s.k === "assign" || s.k === "store") {
      exprs.push(s.expr);
      exprs.push(...s.index);
    }
    if (s.k === "if") exprs.push(s.cond);
    if (s.k === "for") {
      exprs.push(s.lo);
      exprs.push(s.hi);
    }
    for (const e of exprs) {
      walkExprs(e, (x) => {
        if (x.k === "load" && x.space === "dev") loads.add(x.name);
      });
    }
  });

  const tiles = new Map<string, number[]>();
  for (const s of kernel.body) {
    if (s.k === "tile") tiles.set(s.name, evalShape(s.dims, env, s.loc));
  }
  const bindings = new Map<string, Binding>();
  collectBindings(kernel.body, env, bindings);

  code.push(`{`);
  code.nest(() => {
    code.push(`const int laneCount = ${lanes};`);
    code.push(`const int gx = ${gx};`);
    code.push(`const int gy = ${gy};`);
    code.push(`const int gz = ${gz};`);
    for (const name of loads) {
      const dims = regions.get(name);
      if (!dims) throw new MetisError(`Unknown region '${name}'`, kernel.loc);
      const n = product(dims);
      if (stores.has(name)) {
        code.push(`float *s_${name} = metis_bump(${n} * sizeof(float));`);
        code.push(`memcpy(s_${name}, r_${name}, ${n} * sizeof(float));`);
      } else {
        code.push(`float *s_${name} = r_${name};`);
      }
    }
    for (const name of stores) code.push(`float *u_${name} = r_${name};`);
    code.push(`for (int tz = 0; tz < gz; tz++) {`);
    code.nest(() => {
      code.push(`for (int ty = 0; ty < gy; ty++) {`);
      code.nest(() => {
        code.push(`for (int tx = 0; tx < gx; tx++) {`);
        code.nest(() => {
          code.push(`size_t metis_mark = metis_hp;`);
          for (const [name, dims] of tiles) {
            code.push(`float *t_${name} = metis_bump(${product(dims)} * sizeof(float));`);
          }
          for (const [name, b] of bindings) {
            if (b.kind === "scalar") code.push(`float *v_${name} = metis_bump(laneCount * sizeof(float));`);
            else code.push(`float *a_${name} = metis_bump(laneCount * ${b.len} * sizeof(float));`);
          }
          code.push(`uint8_t *mask = metis_bump(laneCount);`);
          code.push(`memset(mask, 1, (size_t)laneCount);`);
          const ctx: Ctx = { code, mask: "mask", bindings, paramNames, constNames, regions, tiles, freshId: 0 };
          for (const s of kernel.body) emitStmt(s, ctx, "gang");
          code.push(`metis_hp = metis_mark;`);
        });
        code.push(`}`);
      });
      code.push(`}`);
    });
    code.push(`}`);
  });
  code.push(`}`);
}

function collectBindings(stmts: Stmt[], env: Map<string, number>, found: Map<string, Binding>) {
  walkStmts(stmts, (s) => {
    if (s.k === "let") {
      if (s.dims) {
        const dims = evalShape(s.dims, env, s.loc);
        const next: Binding = { kind: "array", dims, len: product(dims) };
        const prev = found.get(s.name);
        if (prev && (prev.kind !== "array" || prev.len !== next.len)) {
          throw new MetisError(`${s.name} is bound both as a scalar and as an array`, s.loc);
        }
        found.set(s.name, next);
      } else if (!found.has(s.name)) found.set(s.name, { kind: "scalar" });
    } else if ((s.k === "reduce" || s.k === "for") && !found.has(s.name)) {
      found.set(s.name, { kind: "scalar" });
    }
  });
}

function emitStmt(stmt: Stmt, ctx: Ctx, mode: "gang" | "lane") {
  if (stmt.k === "tile") return;
  if (stmt.k === "barrier") {
    if (mode === "lane") throw new MetisError("Barrier in a divergent schedule", stmt.loc);
    ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) {`);
    ctx.code.nest(() => {
      ctx.code.push(`if (!${ctx.mask}[lane]) metis_fail("Divergent barrier (line ${stmt.loc.line})");`);
    });
    ctx.code.push(`}`);
    return;
  }
  if (stmt.k === "reduce") {
    if (mode === "lane") throw new MetisError("Reduce in a divergent schedule", stmt.loc);
    const red = fresh(ctx, "red");
    ctx.code.push(`{`);
    ctx.code.nest(() => {
      ctx.code.push(`float *${red} = metis_bump(laneCount * sizeof(float));`);
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) {`);
      ctx.code.nest(() => {
        ctx.code.push(`if (!${ctx.mask}[lane]) metis_fail("Divergent reduce (line ${stmt.loc.line})");`);
        ctx.code.push(`${red}[lane] = ${emitExpr(stmt.expr, ctx)};`);
      });
      ctx.code.push(`}`);
      ctx.code.push(`float sum = 0.0f;`);
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) sum = fadd(sum, ${red}[lane]);`);
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) v_${stmt.name}[lane] = sum;`);
    });
    ctx.code.push(`}`);
    return;
  }
  if (stmt.k === "if") {
    if (mode === "lane") {
      ctx.code.push(`if ((${emitExpr(stmt.cond, ctx)}) != 0.0f) {`);
      ctx.code.nest(() => {
        for (const s of stmt.then) emitStmt(s, ctx, "lane");
      });
      if (stmt.else.length) {
        ctx.code.push(`} else {`);
        ctx.code.nest(() => {
          for (const s of stmt.else) emitStmt(s, ctx, "lane");
        });
      }
      ctx.code.push(`}`);
      return;
    }
    const mThen = fresh(ctx, "mask");
    ctx.code.push(`uint8_t *${mThen} = metis_bump(laneCount);`);
    ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) {`);
    ctx.code.nest(() => {
      ctx.code.push(`${mThen}[lane] = (${ctx.mask}[lane] && (${emitExpr(stmt.cond, ctx)}) != 0.0f) ? 1 : 0;`);
    });
    ctx.code.push(`}`);
    const saved = ctx.mask;
    ctx.mask = mThen;
    for (const s of stmt.then) emitStmt(s, ctx, "gang");
    if (stmt.else.length) {
      const mElse = fresh(ctx, "mask");
      ctx.code.push(`uint8_t *${mElse} = metis_bump(laneCount);`);
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) {`);
      ctx.code.nest(() => {
        ctx.code.push(`${mElse}[lane] = (${saved}[lane] && !${mThen}[lane]) ? 1 : 0;`);
      });
      ctx.code.push(`}`);
      ctx.mask = mElse;
      for (const s of stmt.else) emitStmt(s, ctx, "gang");
    }
    ctx.mask = saved;
    return;
  }
  if (stmt.k === "for") {
    const sync = containsSync(stmt.body);
    if (mode === "lane") {
      if (sync) throw new MetisError("Barrier or reduce inside a divergent loop", stmt.loc);
      const iv = fresh(ctx, "iv");
      ctx.code.push(`{`);
      ctx.code.nest(() => {
        ctx.code.push(`float lo = ${asFloat(emitExpr(stmt.lo, ctx))};`);
        ctx.code.push(`float hi = ${asFloat(emitExpr(stmt.hi, ctx))};`);
        ctx.code.push(`for (float ${iv} = lo; ${iv} < hi; ${iv} += 1.0f) {`);
        ctx.code.nest(() => {
          ctx.code.push(`v_${stmt.name}[lane] = ${iv};`);
          for (const s of stmt.body) emitStmt(s, ctx, "lane");
        });
        ctx.code.push(`}`);
      });
      ctx.code.push(`}`);
      return;
    }
    if (!sync) {
      const iv = fresh(ctx, "iv");
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
      ctx.code.nest(() => {
        ctx.code.push(`float lo = ${asFloat(emitExpr(stmt.lo, ctx))};`);
        ctx.code.push(`float hi = ${asFloat(emitExpr(stmt.hi, ctx))};`);
        ctx.code.push(`for (float ${iv} = lo; ${iv} < hi; ${iv} += 1.0f) {`);
        ctx.code.nest(() => {
          ctx.code.push(`v_${stmt.name}[lane] = ${iv};`);
          for (const s of stmt.body) emitStmt(s, ctx, "lane");
        });
        ctx.code.push(`}`);
      });
      ctx.code.push(`}`);
      return;
    }
    const iv = fresh(ctx, "iv");
    ctx.code.push(`{`);
    ctx.code.nest(() => {
      ctx.code.push(`float lo0 = 0.0f, hi0 = 0.0f;`);
      ctx.code.push(`int seen = 0;`);
      ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
      ctx.code.nest(() => {
        ctx.code.push(`float lo = ${asFloat(emitExpr(stmt.lo, ctx))};`);
        ctx.code.push(`float hi = ${asFloat(emitExpr(stmt.hi, ctx))};`);
        ctx.code.push(`if (!seen) { lo0 = lo; hi0 = hi; seen = 1; }`);
        ctx.code.push(`else if (lo != lo0 || hi != hi0) metis_fail("Divergent loop bound across a barrier (line ${stmt.loc.line})");`);
      });
      ctx.code.push(`}`);
      ctx.code.push(`for (float ${iv} = lo0; ${iv} < hi0; ${iv} += 1.0f) {`);
      ctx.code.nest(() => {
        ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) v_${stmt.name}[lane] = ${iv};`);
        for (const s of stmt.body) emitStmt(s, ctx, "gang");
      });
      ctx.code.push(`}`);
    });
    ctx.code.push(`}`);
    return;
  }

  const line = emitSimple(stmt, ctx);
  if (mode === "gang") {
    ctx.code.push(`for (int lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
    ctx.code.nest(() => ctx.code.push(line));
    ctx.code.push(`}`);
  } else {
    ctx.code.push(line);
  }
}

function emitSimple(stmt: Stmt, ctx: Ctx): string {
  if (stmt.k === "let" && stmt.dims) {
    const b = ctx.bindings.get(stmt.name);
    if (!b || b.kind !== "array") throw new MetisError(`Missing array binding ${stmt.name}`, stmt.loc);
    return `{ float __init = ${asFloat(emitExpr(stmt.init, ctx))}; for (int __i = 0; __i < ${b.len}; __i++) a_${stmt.name}[lane * ${b.len} + __i] = __init; }`;
  }
  if (stmt.k === "let") return `v_${stmt.name}[lane] = ${asFloat(emitExpr(stmt.init, ctx))};`;
  if (stmt.k === "assign" && stmt.index.length === 0) {
    return `v_${stmt.name}[lane] = ${asFloat(emitExpr(stmt.expr, ctx))};`;
  }
  if (stmt.k === "assign") {
    const b = ctx.bindings.get(stmt.name);
    if (!b || b.kind !== "array") throw new MetisError(`${stmt.name} is not a private array`, stmt.loc);
    const lin = emitLin(b.dims, stmt.index.map((e) => emitExpr(e, ctx)), stmt.loc, stmt.name);
    return `a_${stmt.name}[lane * ${b.len} + (int)(${lin})] = ${asFloat(emitExpr(stmt.expr, ctx))};`;
  }
  if (stmt.k === "store") {
    const idx = stmt.index.map((e) => emitExpr(e, ctx));
    if (stmt.space === "tile") {
      const dims = ctx.tiles.get(stmt.name);
      if (!dims) throw new MetisError(`Unknown tile memory '${stmt.name}'`, stmt.loc);
      return `t_${stmt.name}[(int)(${emitLin(dims, idx, stmt.loc, stmt.name)})] = ${asFloat(emitExpr(stmt.expr, ctx))};`;
    }
    const dims = ctx.regions.get(stmt.name);
    if (!dims) throw new MetisError(`Unknown region '${stmt.name}'`, stmt.loc);
    return `u_${stmt.name}[(int)(${emitLin(dims, idx, stmt.loc, stmt.name)})] = ${asFloat(emitExpr(stmt.expr, ctx))};`;
  }
  throw new MetisError("Cannot lower statement", stmt.loc);
}

function emitExpr(expr: Expr, ctx: Ctx): string {
  switch (expr.k) {
    case "num":
      return num(expr.v);
    case "name":
      return emitName(expr.name, ctx, expr.loc);
    case "unary":
      return `(float)(-(${emitExpr(expr.expr, ctx)}))`;
    case "bin": {
      const l = emitExpr(expr.left, ctx);
      const r = emitExpr(expr.right, ctx);
      switch (expr.op) {
        case "+":
          return `fadd(${l}, ${r})`;
        case "-":
          return `fsub(${l}, ${r})`;
        case "*":
          return `fmul(${l}, ${r})`;
        case "/":
          return `fdiv2(${l}, ${r})`;
        case "%":
          return `fmod2(${l}, ${r})`;
        case "<":
          return `((${l}) < (${r}) ? 1.0f : 0.0f)`;
        case "<=":
          return `((${l}) <= (${r}) ? 1.0f : 0.0f)`;
        case ">":
          return `((${l}) > (${r}) ? 1.0f : 0.0f)`;
        case ">=":
          return `((${l}) >= (${r}) ? 1.0f : 0.0f)`;
        case "==":
          return `((${l}) == (${r}) ? 1.0f : 0.0f)`;
        case "!=":
          return `((${l}) != (${r}) ? 1.0f : 0.0f)`;
        case "&&":
          return `(((${l}) != 0.0f && (${r}) != 0.0f) ? 1.0f : 0.0f)`;
        case "||":
          return `(((${l}) != 0.0f || (${r}) != 0.0f) ? 1.0f : 0.0f)`;
      }
    }
    case "index": {
      const b = ctx.bindings.get(expr.name);
      if (!b || b.kind !== "array") throw new MetisError(`${expr.name} is not a private array`, expr.loc);
      const lin = emitLin(b.dims, expr.index.map((e) => emitExpr(e, ctx)), expr.loc, expr.name);
      return `a_${expr.name}[lane * ${b.len} + (int)(${lin})]`;
    }
    case "load": {
      const idx = expr.index.map((e) => emitExpr(e, ctx));
      if (expr.space === "tile") {
        const dims = ctx.tiles.get(expr.name);
        if (!dims) throw new MetisError(`Unknown tile memory '${expr.name}'`, expr.loc);
        return `t_${expr.name}[(int)(${emitLin(dims, idx, expr.loc, expr.name)})]`;
      }
      const dims = ctx.regions.get(expr.name);
      if (!dims) throw new MetisError(`Unknown region '${expr.name}'`, expr.loc);
      return `s_${expr.name}[(int)(${emitLin(dims, idx, expr.loc, expr.name)})]`;
    }
    case "call": {
      if (expr.args.length !== 2) throw new MetisError(`${expr.name} expects 2 arguments`, expr.loc);
      const a = emitExpr(expr.args[0]!, ctx);
      const b = emitExpr(expr.args[1]!, ctx);
      if (expr.name === "ceil") return `mceil2(${a}, ${b})`;
      if (expr.name === "min") return `fmin2(${a}, ${b})`;
      return `fmax2(${a}, ${b})`;
    }
  }
}

function emitName(name: string, ctx: Ctx, loc: Expr["loc"]): string {
  switch (name) {
    case "lane.id":
      return "(float)lane";
    case "lane.count":
      return "(float)laneCount";
    case "tile.x":
      return "(float)tx";
    case "tile.y":
      return "(float)ty";
    case "tile.z":
      return "(float)tz";
    case "grid.x":
      return "(float)gx";
    case "grid.y":
      return "(float)gy";
    case "grid.z":
      return "(float)gz";
    default:
      break;
  }
  const b = ctx.bindings.get(name);
  if (b) {
    if (b.kind !== "scalar") throw new MetisError(`${name} is an array`, loc);
    return `v_${name}[lane]`;
  }
  if (ctx.paramNames.has(name)) return `p_${name}`;
  if (ctx.constNames.has(name)) return `c_${name}`;
  throw new MetisError(`Unknown name '${name}'`, loc);
}

function emitLin(dims: number[], idx: string[], loc: Expr["loc"], what: string): string {
  if (idx.length !== dims.length) throw new MetisError(`${what} expects ${dims.length} indices`, loc);
  if (dims.length === 1) return `(${idx[0]})`;
  let s = `(${idx[0]})`;
  for (let d = 1; d < dims.length; d++) s = `(${s}*${dims[d]}.0f+(${idx[d]}))`;
  return s;
}

function asFloat(expr: string): string {
  return `(float)(${expr})`;
}

function num(v: number): string {
  if (!Number.isFinite(v)) throw new MetisError(`Cannot emit non-finite constant ${v}`);
  if (Number.isInteger(v)) return `${v}.0f`;
  return `${v}f`;
}
