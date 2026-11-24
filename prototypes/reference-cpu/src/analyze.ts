import type { Expr, Stmt } from "./ast.ts";

export function containsSync(stmts: Stmt[]): boolean {
  for (const s of stmts) {
    if (s.k === "barrier" || s.k === "reduce") return true;
    if (s.k === "if" && (containsSync(s.then) || containsSync(s.else))) return true;
    if (s.k === "for" && containsSync(s.body)) return true;
  }
  return false;
}

export function walkExprs(expr: Expr, fn: (e: Expr) => void): void {
  fn(expr);
  switch (expr.k) {
    case "unary":
      walkExprs(expr.expr, fn);
      break;
    case "bin":
      walkExprs(expr.left, fn);
      walkExprs(expr.right, fn);
      break;
    case "index":
    case "load":
      for (const i of expr.index) walkExprs(i, fn);
      break;
    case "call":
      for (const a of expr.args) walkExprs(a, fn);
      break;
    default:
      break;
  }
}

export function walkStmts(stmts: Stmt[], fn: (s: Stmt) => void): void {
  for (const s of stmts) {
    fn(s);
    if (s.k === "if") {
      walkStmts(s.then, fn);
      walkStmts(s.else, fn);
    } else if (s.k === "for") {
      walkStmts(s.body, fn);
    }
  }
}
