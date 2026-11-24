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

export function lower(prog: Program, env: Map<string, number>): string {
  const code = new Code();
  code.push("// Metis reference lowering — scalar JavaScript schedule.");
  code.push("// Device loads read the pre-launch snapshot. f32 ops are rounded with Math.fround.");
  code.push("// This is not a SIMD backend and it does not check races; the interpreter does.");
  code.push("function fadd(l, r) { return Math.fround(l + r); }");
  code.push("function fsub(l, r) { return Math.fround(l - r); }");
  code.push("function fmul(l, r) { return Math.fround(l * r); }");
  code.push("function fdiv(l, r) { if (r === 0) throw new Error('Division by zero'); return Math.fround(l / r); }");
  code.push("function fmod(l, r) { if (r === 0) throw new Error('Modulo by zero'); return Math.fround(l % r); }");
  code.push("function fmin(l, r) { return Math.fround(Math.min(l, r)); }");
  code.push("function fmax(l, r) { return Math.fround(Math.max(l, r)); }");

  for (const c of prog.consts) {
    code.push(`const c_${c.name} = ${num(env.get(c.name)!)};`);
  }
  for (const p of prog.params) {
    code.push(`const p_${p.name} = params.${p.name};`);
  }

  const paramNames = new Set(prog.params.map((p) => p.name));
  const constNames = new Set(prog.consts.map((c) => c.name));
  const regions = new Map(prog.regions.map((r) => [r.name, evalShape(r.dims, env, r.loc)]));

  for (const kernel of prog.kernels) {
    emitKernel(kernel, env, code, paramNames, constNames, regions);
  }
  return code.text();
}

export function compileLowered(
  source: string,
): (params: Record<string, number>, regions: Record<string, Float32Array>) => void {
  const fn = new Function("params", "regions", `"use strict";\n${source}`);
  return fn as (params: Record<string, number>, regions: Record<string, Float32Array>) => void;
}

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
    if (s.k === "let" && !s.dims) exprs.push(s.init);
    if (s.k === "let" && s.dims) exprs.push(s.init);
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

  code.push("");
  code.push(`// kernel ${kernel.name} — grid ${gx}×${gy}×${gz}, ${lanes} lanes`);
  code.push(`{`);
  code.nest(() => {
    code.push(`const laneCount = ${lanes};`);
    code.push(`const gx = ${gx};`);
    code.push(`const gy = ${gy};`);
    code.push(`const gz = ${gz};`);
    for (const name of loads) {
      const copy = stores.has(name) ? ".slice()" : "";
      code.push(`const s_${name} = regions.${name}${copy};`);
    }
    for (const name of stores) code.push(`const u_${name} = regions.${name};`);
    code.push(`for (let tz = 0; tz < gz; tz++) {`);
    code.nest(() => {
      code.push(`for (let ty = 0; ty < gy; ty++) {`);
      code.nest(() => {
        code.push(`for (let tx = 0; tx < gx; tx++) {`);
        code.nest(() => {
          for (const [name, dims] of tiles) {
            code.push(`const t_${name} = new Float32Array(${product(dims)});`);
          }
          for (const [name, b] of bindings) {
            if (b.kind === "scalar") code.push(`const v_${name} = new Float32Array(laneCount);`);
            else code.push(`const a_${name} = Array.from({ length: laneCount }, () => new Float32Array(${b.len}));`);
          }
          code.push(`const mask = new Uint8Array(laneCount);`);
          code.push(`mask.fill(1);`);
          const ctx: Ctx = {
            code,
            mask: "mask",
            bindings,
            paramNames,
            constNames,
            regions,
            tiles,
            freshId: 0,
          };
          for (const s of kernel.body) emitStmt(s, ctx, "gang");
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
    ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) {`);
    ctx.code.nest(() => {
      ctx.code.push(`if (!${ctx.mask}[lane]) throw new Error("Divergent barrier (line ${stmt.loc.line})");`);
    });
    ctx.code.push(`}`);
    return;
  }
  if (stmt.k === "reduce") {
    if (mode === "lane") throw new MetisError("Reduce in a divergent schedule", stmt.loc);
    const red = fresh(ctx, "red");
    ctx.code.push(`{`);
    ctx.code.nest(() => {
      ctx.code.push(`const ${red} = new Float32Array(laneCount);`);
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) {`);
      ctx.code.nest(() => {
        ctx.code.push(`if (!${ctx.mask}[lane]) throw new Error("Divergent reduce (line ${stmt.loc.line})");`);
        ctx.code.push(`${red}[lane] = ${emitExpr(stmt.expr, ctx)};`);
      });
      ctx.code.push(`}`);
      ctx.code.push(`let sum = 0;`);
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) sum = Math.fround(sum + ${red}[lane]);`);
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) v_${stmt.name}[lane] = sum;`);
    });
    ctx.code.push(`}`);
    return;
  }
  if (stmt.k === "if") {
    if (mode === "lane") {
      ctx.code.push(`if ((${emitExpr(stmt.cond, ctx)}) !== 0) {`);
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
    ctx.code.push(`const ${mThen} = new Uint8Array(laneCount);`);
    ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) {`);
    ctx.code.nest(() => {
      ctx.code.push(`${mThen}[lane] = (${ctx.mask}[lane] && (${emitExpr(stmt.cond, ctx)}) !== 0) ? 1 : 0;`);
    });
    ctx.code.push(`}`);
    const saved = ctx.mask;
    ctx.mask = mThen;
    for (const s of stmt.then) emitStmt(s, ctx, "gang");
    if (stmt.else.length) {
      const mElse = fresh(ctx, "mask");
      ctx.code.push(`const ${mElse} = new Uint8Array(laneCount);`);
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) {`);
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
        ctx.code.push(`const lo = ${emitExpr(stmt.lo, ctx)};`);
        ctx.code.push(`const hi = ${emitExpr(stmt.hi, ctx)};`);
        ctx.code.push(`for (let ${iv} = lo; ${iv} < hi; ${iv}++) {`);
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
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
      ctx.code.nest(() => {
        ctx.code.push(`const lo = ${emitExpr(stmt.lo, ctx)};`);
        ctx.code.push(`const hi = ${emitExpr(stmt.hi, ctx)};`);
        ctx.code.push(`for (let ${iv} = lo; ${iv} < hi; ${iv}++) {`);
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
      ctx.code.push(`let lo0 = 0, hi0 = 0, seen = 0;`);
      ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
      ctx.code.nest(() => {
        ctx.code.push(`const lo = ${emitExpr(stmt.lo, ctx)};`);
        ctx.code.push(`const hi = ${emitExpr(stmt.hi, ctx)};`);
        ctx.code.push(`if (!seen) { lo0 = lo; hi0 = hi; seen = 1; }`);
        ctx.code.push(
          `else if (lo !== lo0 || hi !== hi0) throw new Error("Divergent loop bound across a barrier (line ${stmt.loc.line})");`,
        );
      });
      ctx.code.push(`}`);
      ctx.code.push(`for (let ${iv} = lo0; ${iv} < hi0; ${iv}++) {`);
      ctx.code.nest(() => {
        ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) v_${stmt.name}[lane] = ${iv};`);
        for (const s of stmt.body) emitStmt(s, ctx, "gang");
      });
      ctx.code.push(`}`);
    });
    ctx.code.push(`}`);
    return;
  }

  const line = emitSimple(stmt, ctx);
  if (mode === "gang") {
    ctx.code.push(`for (let lane = 0; lane < laneCount; lane++) if (${ctx.mask}[lane]) {`);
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
    return `a_${stmt.name}[lane].fill(Math.fround(${emitExpr(stmt.init, ctx)}));`;
  }
  if (stmt.k === "let") {
    return `v_${stmt.name}[lane] = Math.fround(${emitExpr(stmt.init, ctx)});`;
  }
  if (stmt.k === "assign" && stmt.index.length === 0) {
    return `v_${stmt.name}[lane] = Math.fround(${emitExpr(stmt.expr, ctx)});`;
  }
  if (stmt.k === "assign") {
    const b = ctx.bindings.get(stmt.name);
    if (!b || b.kind !== "array") throw new MetisError(`${stmt.name} is not a private array`, stmt.loc);
    const lin = emitLin(
      b.dims,
      stmt.index.map((e) => emitExpr(e, ctx)),
      stmt.loc,
      stmt.name,
    );
    return `a_${stmt.name}[lane][${lin}] = Math.fround(${emitExpr(stmt.expr, ctx)});`;
  }
  if (stmt.k === "store") {
    const idx = stmt.index.map((e) => emitExpr(e, ctx));
    if (stmt.space === "tile") {
      const dims = ctx.tiles.get(stmt.name);
      if (!dims) throw new MetisError(`Unknown tile memory '${stmt.name}'`, stmt.loc);
      return `t_${stmt.name}[${emitLin(dims, idx, stmt.loc, stmt.name)}] = Math.fround(${emitExpr(stmt.expr, ctx)});`;
    }
    const dims = ctx.regions.get(stmt.name);
    if (!dims) throw new MetisError(`Unknown region '${stmt.name}'`, stmt.loc);
    return `u_${stmt.name}[${emitLin(dims, idx, stmt.loc, stmt.name)}] = Math.fround(${emitExpr(stmt.expr, ctx)});`;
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
      return `Math.fround(-(${emitExpr(expr.expr, ctx)}))`;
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
          return `fdiv(${l}, ${r})`;
        case "%":
          return `fmod(${l}, ${r})`;
        case "<":
          return `(${l} < ${r} ? 1 : 0)`;
        case "<=":
          return `(${l} <= ${r} ? 1 : 0)`;
        case ">":
          return `(${l} > ${r} ? 1 : 0)`;
        case ">=":
          return `(${l} >= ${r} ? 1 : 0)`;
        case "==":
          return `(${l} === ${r} ? 1 : 0)`;
        case "!=":
          return `(${l} !== ${r} ? 1 : 0)`;
        case "&&":
          return `((${l}) !== 0 && (${r}) !== 0 ? 1 : 0)`;
        case "||":
          return `((${l}) !== 0 || (${r}) !== 0 ? 1 : 0)`;
      }
    }
    case "index": {
      const b = ctx.bindings.get(expr.name);
      if (!b || b.kind !== "array") throw new MetisError(`${expr.name} is not a private array`, expr.loc);
      const lin = emitLin(
        b.dims,
        expr.index.map((e) => emitExpr(e, ctx)),
        expr.loc,
        expr.name,
      );
      return `a_${expr.name}[lane][${lin}]`;
    }
    case "load": {
      const idx = expr.index.map((e) => emitExpr(e, ctx));
      if (expr.space === "tile") {
        const dims = ctx.tiles.get(expr.name);
        if (!dims) throw new MetisError(`Unknown tile memory '${expr.name}'`, expr.loc);
        return `t_${expr.name}[${emitLin(dims, idx, expr.loc, expr.name)}]`;
      }
      const dims = ctx.regions.get(expr.name);
      if (!dims) throw new MetisError(`Unknown region '${expr.name}'`, expr.loc);
      return `s_${expr.name}[${emitLin(dims, idx, expr.loc, expr.name)}]`;
    }
    case "call": {
      if (expr.args.length !== 2) throw new MetisError(`${expr.name} expects 2 arguments`, expr.loc);
      const a = emitExpr(expr.args[0]!, ctx);
      const b = emitExpr(expr.args[1]!, ctx);
      if (expr.name === "ceil") {
        return `(() => { const d = ${b}; if (d === 0) throw new Error("ceil divisor is zero"); return Math.ceil((${a}) / d); })()`;
      }
      if (expr.name === "min") return `fmin(${a}, ${b})`;
      return `fmax(${a}, ${b})`;
    }
  }
}

function emitName(name: string, ctx: Ctx, loc: Expr["loc"]): string {
  switch (name) {
    case "lane.id":
      return "lane";
    case "lane.count":
      return "laneCount";
    case "tile.x":
      return "tx";
    case "tile.y":
      return "ty";
    case "tile.z":
      return "tz";
    case "grid.x":
      return "gx";
    case "grid.y":
      return "gy";
    case "grid.z":
      return "gz";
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
  if (idx.length !== dims.length) {
    throw new MetisError(`${what} expects ${dims.length} indices`, loc);
  }
  if (dims.length === 1) return `(${idx[0]})`;
  let s = `(${idx[0]})`;
  for (let d = 1; d < dims.length; d++) s = `(${s}*${dims[d]}+(${idx[d]}))`;
  return s;
}

function num(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(v);
}
