import type { Expr, Loc } from "./ast.ts";
import { MetisError } from "./error.ts";

export function evalConst(expr: Expr, env: Map<string, number>): number {
  switch (expr.k) {
    case "num":
      return expr.v;
    case "name": {
      const v = env.get(expr.name);
      if (v === undefined) throw new MetisError(`Unknown constant '${expr.name}'`, expr.loc);
      return v;
    }
    case "unary":
      return -evalConst(expr.expr, env);
    case "bin": {
      const l = evalConst(expr.left, env);
      const r = evalConst(expr.right, env);
      switch (expr.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          if (r === 0) throw new MetisError("Division by zero", expr.loc);
          return l / r;
        case "%":
          if (r === 0) throw new MetisError("Modulo by zero", expr.loc);
          return l % r;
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
        case "&&":
          return l !== 0 && r !== 0 ? 1 : 0;
        case "||":
          return l !== 0 || r !== 0 ? 1 : 0;
      }
    }
    case "call": {
      if (expr.args.length !== 2) {
        throw new MetisError(`${expr.name} expects 2 arguments`, expr.loc);
      }
      const a = evalConst(expr.args[0]!, env);
      const b = evalConst(expr.args[1]!, env);
      if (expr.name === "ceil") {
        if (b === 0) throw new MetisError("ceil divisor is zero", expr.loc);
        return Math.ceil(a / b);
      }
      if (expr.name === "min") return Math.min(a, b);
      return Math.max(a, b);
    }
    default:
      throw new MetisError("Not a constant expression", expr.loc);
  }
}

export function evalShape(dims: Expr[], env: Map<string, number>, loc: Loc): number[] {
  if (dims.length === 0) throw new MetisError("Missing shape", loc);
  return dims.map((d) => {
    const n = evalConst(d, env);
    if (!Number.isInteger(n) || n < 0) {
      throw new MetisError(`Shape dimension must be a non-negative integer, got ${n}`, d.loc);
    }
    return n;
  });
}

export function product(dims: number[]): number {
  return dims.reduce((a, b) => a * b, 1);
}

/** Row-major index. Throws if rank or bounds are wrong. */
export function linearIndex(dims: number[], idx: number[], loc: Loc, what: string): number {
  if (idx.length !== dims.length) {
    throw new MetisError(
      `${what} expects ${dims.length} index${dims.length === 1 ? "" : "es"}, got ${idx.length}`,
      loc,
    );
  }
  let lin = 0;
  for (let d = 0; d < dims.length; d++) {
    const i = idx[d]!;
    const n = dims[d]!;
    if (!Number.isInteger(i) || i < 0 || i >= n) {
      throw new MetisError(`${what} index ${i} is outside dimension ${d} (size ${n})`, loc);
    }
    lin = lin * n + i;
  }
  return lin;
}

export function formatIndex(dims: number[], lin: number): string {
  const parts: number[] = [];
  let x = lin;
  for (let d = 0; d < dims.length; d++) {
    let stride = 1;
    for (let e = d + 1; e < dims.length; e++) stride *= dims[e]!;
    parts.push(Math.floor(x / stride));
    x %= stride;
  }
  return parts.join(", ");
}
