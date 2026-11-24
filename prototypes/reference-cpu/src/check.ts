import { walkExprs, walkStmts } from "./analyze.ts";
import type { Expr, Program, Stmt } from "./ast.ts";
import { evalShape, product } from "./const.ts";
import { MetisError } from "./error.ts";

export function checkProgram(prog: Program, env: Map<string, number>): void {
  const seen = new Set<string>();
  for (const name of [
    ...prog.consts.map((c) => c.name),
    ...prog.params.map((p) => p.name),
    ...prog.regions.map((r) => r.name),
  ]) {
    if (seen.has(name)) throw new MetisError(`Duplicate name '${name}'`);
    seen.add(name);
  }
  const kernels = new Set<string>();
  for (const k of prog.kernels) {
    if (kernels.has(k.name)) throw new MetisError(`Duplicate kernel '${k.name}'`, k.loc);
    kernels.add(k.name);
  }
  const regions = new Map(prog.regions.map((r) => [r.name, r]));
  for (const r of prog.regions) {
    const dims = evalShape(r.dims, env, r.loc);
    const n = product(dims);
    if (n > 65536) {
      throw new MetisError(`Region ${r.name} has ${n} elements; the reference CPU caps a region at 65536`, r.loc);
    }
  }
  for (const kernel of prog.kernels) checkKernel(kernel, regions, env);
}

function checkKernel(
  kernel: Program["kernels"][number],
  regions: Map<string, Program["regions"][number]>,
  env: Map<string, number>,
) {
  const tiles = new Map<string, number>();
  for (const s of kernel.body) {
    if (s.k !== "tile") continue;
    if (tiles.has(s.name)) throw new MetisError(`Duplicate tile memory '${s.name}'`, s.loc);
    const dims = evalShape(s.dims, env, s.loc);
    tiles.set(s.name, dims.length);
    if (product(dims) > 16384) {
      throw new MetisError(`Tile memory ${s.name} is too large`, s.loc);
    }
  }

  const visitExpr = (e: Expr) => {
    walkExprs(e, (x) => {
      if (x.k !== "load") return;
      if (x.space === "dev") {
        const r = regions.get(x.name);
        if (!r) throw new MetisError(`Unknown region '${x.name}'`, x.loc);
        if (x.index.length !== r.dims.length) {
          throw new MetisError(`${x.name} expects ${r.dims.length} indices`, x.loc);
        }
      } else {
        const rank = tiles.get(x.name);
        if (rank === undefined) throw new MetisError(`Unknown tile memory '${x.name}'`, x.loc);
        if (x.index.length !== rank) throw new MetisError(`${x.name} expects ${rank} indices`, x.loc);
      }
    });
  };

  const visit = (stmts: Stmt[], nested: boolean) => {
    for (const s of stmts) {
      if (s.k === "tile") {
        if (nested) {
          throw new MetisError("Declare tile memory at the top of the kernel, for the whole tile", s.loc);
        }
      } else if (s.k === "store") {
        if (s.space === "dev") {
          const r = regions.get(s.name);
          if (!r) throw new MetisError(`Unknown region '${s.name}'`, s.loc);
          if (r.access === "in") throw new MetisError(`Region ${s.name} is in; a kernel cannot write it`, s.loc);
          if (s.index.length !== r.dims.length) {
            throw new MetisError(`${s.name} expects ${r.dims.length} indices`, s.loc);
          }
        } else {
          const rank = tiles.get(s.name);
          if (rank === undefined) throw new MetisError(`Unknown tile memory '${s.name}'`, s.loc);
          if (s.index.length !== rank) throw new MetisError(`${s.name} expects ${rank} indices`, s.loc);
        }
        visitExpr(s.expr);
        for (const i of s.index) visitExpr(i);
      } else if (s.k === "let") {
        visitExpr(s.init);
      } else if (s.k === "reduce") {
        visitExpr(s.expr);
      } else if (s.k === "assign") {
        visitExpr(s.expr);
        for (const i of s.index) visitExpr(i);
      } else if (s.k === "if") {
        visitExpr(s.cond);
        visit(s.then, true);
        visit(s.else, true);
      } else if (s.k === "for") {
        visitExpr(s.lo);
        visitExpr(s.hi);
        visit(s.body, true);
      }
    }
  };
  visit(kernel.body, false);
}
