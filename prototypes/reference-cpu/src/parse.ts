import type {
  Access,
  BinOp,
  ConstDecl,
  Expr,
  KernelDecl,
  Loc,
  ParamDecl,
  Program,
  RegionDecl,
  Stmt,
  Ty,
} from "./ast.ts";
import { SPECIALS } from "./ast.ts";
import { MetisError } from "./error.ts";

type Tok =
  | { k: "num"; v: number; loc: Loc }
  | { k: "id"; v: string; loc: Loc }
  | { k: "sym"; v: string; loc: Loc }
  | { k: "eof"; loc: Loc };

const KEYWORDS = new Set([
  "region",
  "param",
  "const",
  "kernel",
  "tiles",
  "lanes",
  "tile",
  "store",
  "dev",
  "load",
  "barrier",
  "if",
  "else",
  "for",
  "in",
  "let",
  "reduce",
  "out",
  "inout",
  "f32",
  "i32",
  "add",
]);

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = src.length;

  const loc = (): Loc => ({ line, col });
  const bump = (ch: string) => {
    if (ch === "\n") {
      line++;
      col = 1;
    } else col++;
  };

  while (i < n) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      bump(c);
      i++;
      continue;
    }
    if (c === ";" || (c === "/" && src[i + 1] === "/")) {
      while (i < n && src[i] !== "\n") {
        bump(src[i]!);
        i++;
      }
      continue;
    }
    const start = loc();
    if (c >= "0" && c <= "9") {
      let j = i;
      while (j < n && src[j]! >= "0" && src[j]! <= "9") j++;
      if (src[j] === "." && src[j + 1] !== "." && src[j + 1]! >= "0" && src[j + 1]! <= "9") {
        j++;
        while (j < n && src[j]! >= "0" && src[j]! <= "9") j++;
      }
      const text = src.slice(i, j);
      for (const ch of text) bump(ch);
      i = j;
      toks.push({ k: "num", v: Number(text), loc: start });
      continue;
    }
    if ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || c === "_") {
      let j = i + 1;
      while (j < n) {
        const d = src[j]!;
        if ((d >= "A" && d <= "Z") || (d >= "a" && d <= "z") || (d >= "0" && d <= "9") || d === "_") j++;
        else break;
      }
      const text = src.slice(i, j);
      for (const ch of text) bump(ch);
      i = j;
      toks.push({ k: "id", v: text, loc: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", ".."].includes(two)) {
      bump(two[0]!);
      bump(two[1]!);
      i += 2;
      toks.push({ k: "sym", v: two, loc: start });
      continue;
    }
    if ("()[]{}:,=+-*/%<>.".includes(c)) {
      bump(c);
      i++;
      toks.push({ k: "sym", v: c, loc: start });
      continue;
    }
    throw new MetisError(`Unexpected character '${c}'`, start);
  }
  toks.push({ k: "eof", loc: loc() });
  return toks;
}

class Parser {
  private i = 0;
  private toks: Tok[];

  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peekSym(): string | null {
    const t = this.cur();
    return t.k === "sym" ? t.v : null;
  }

  private cur(): Tok {
    return this.toks[this.i]!;
  }

  private eat(v: string): boolean {
    const t = this.cur();
    if ((t.k === "id" || t.k === "sym") && t.v === v) {
      this.i++;
      return true;
    }
    return false;
  }

  private expect(v: string): Loc {
    const t = this.cur();
    if (!this.eat(v)) {
      throw new MetisError(`Expected '${v}'`, t.loc);
    }
    return t.loc;
  }

  private ident(): { name: string; loc: Loc } {
    const t = this.cur();
    if (t.k !== "id" || KEYWORDS.has(t.v)) {
      throw new MetisError("Expected a name", t.loc);
    }
    this.i++;
    return { name: t.v, loc: t.loc };
  }

  private qualified(): { name: string; loc: Loc } {
    const t = this.cur();
    if (t.k !== "id") throw new MetisError("Expected a name", t.loc);
    if (t.v === "lane" || t.v === "tile" || t.v === "grid") {
      this.i++;
      this.expect(".");
      const field = this.cur();
      if (field.k !== "id") throw new MetisError("Expected a field name", field.loc);
      this.i++;
      const name = `${t.v}.${field.v}`;
      if (!SPECIALS.has(name)) throw new MetisError(`Unknown name '${name}'`, t.loc);
      return { name, loc: t.loc };
    }
    if (KEYWORDS.has(t.v)) throw new MetisError("Expected a name", t.loc);
    this.i++;
    return { name: t.v, loc: t.loc };
  }

  private ty(): Ty {
    if (this.eat("f32")) return "f32";
    if (this.eat("i32")) return "i32";
    throw new MetisError("Expected f32 or i32", this.cur().loc);
  }

  parse(): Program {
    const params: ParamDecl[] = [];
    const consts: ConstDecl[] = [];
    const regions: RegionDecl[] = [];
    const kernels: KernelDecl[] = [];
    while (this.cur().k !== "eof") {
      if (this.eat("param")) params.push(this.param());
      else if (this.eat("const")) consts.push(this.constDecl());
      else if (this.eat("region")) regions.push(this.region());
      else if (this.eat("kernel")) kernels.push(this.kernel());
      else throw new MetisError("Expected param, const, region, or kernel", this.cur().loc);
    }
    return { params, consts, regions, kernels };
  }

  private param(): ParamDecl {
    const { name, loc } = this.ident();
    this.expect(":");
    const ty = this.ty();
    this.expect("=");
    const init = this.expr();
    return { name, ty, init, loc };
  }

  private constDecl(): ConstDecl {
    const { name, loc } = this.ident();
    this.expect("=");
    const init = this.expr();
    return { name, init, loc };
  }

  private region(): RegionDecl {
    const { name, loc } = this.ident();
    this.expect(":");
    const ty = this.ty();
    const dims = this.shape();
    this.expect("dev");
    const access = this.access();
    return { name, ty, dims, access, loc };
  }

  private access(): Access {
    if (this.eat("inout")) return "inout";
    if (this.eat("out")) return "out";
    if (this.eat("in")) return "in";
    throw new MetisError("Expected in, out, or inout", this.cur().loc);
  }

  private shape(): Expr[] {
    this.expect("[");
    const dims = [this.expr()];
    while (this.eat(",")) dims.push(this.expr());
    this.expect("]");
    return dims;
  }

  private kernel(): KernelDecl {
    const { name, loc } = this.ident();
    this.expect("tiles");
    this.expect("[");
    const grid = [this.expr()];
    while (this.eat(",")) grid.push(this.expr());
    this.expect("]");
    if (grid.length > 3) throw new MetisError("A launch has at most 3 tile axes", loc);
    this.expect("lanes");
    const lanes = this.expr();
    this.expect("{");
    const body = this.body();
    return { name, grid, lanes, body, loc };
  }

  private body(): Stmt[] {
    const stmts: Stmt[] = [];
    while (!this.eat("}")) {
      if (this.cur().k === "eof") throw new MetisError("Unclosed block", this.cur().loc);
      stmts.push(this.stmt());
    }
    return stmts;
  }

  private stmt(): Stmt {
    const t = this.cur();
    if (this.eat("let")) return this.letStmt();
    if (this.eat("tile")) return this.tileStmt();
    if (this.eat("store")) return this.storeStmt();
    if (this.eat("barrier")) return { k: "barrier", loc: t.loc };
    if (this.eat("if")) return this.ifStmt(t.loc);
    if (this.eat("for")) return this.forStmt(t.loc);
    return this.assignStmt();
  }

  private letStmt(): Stmt {
    const { name, loc } = this.ident();
    let ty: Ty | undefined;
    let dims: Expr[] | undefined;
    if (this.eat(":")) {
      ty = this.ty();
      if (this.peekSym() === "[") dims = this.shape();
    }
    this.expect("=");
    if (this.eat("reduce")) {
      if (ty || dims) throw new MetisError("A reduction binds a scalar", loc);
      if (!this.eat("add")) throw new MetisError("Only 'reduce add' is defined", this.cur().loc);
      const expr = this.expr();
      return { k: "reduce", name, op: "add", expr, loc };
    }
    const init = this.expr();
    return { k: "let", name, ty, dims, init, loc };
  }

  private tileStmt(): Stmt {
    const { name, loc } = this.ident();
    this.expect(":");
    const ty = this.ty();
    const dims = this.shape();
    return { k: "tile", name, ty, dims, loc };
  }

  private storeStmt(): Stmt {
    const loc = this.cur().loc;
    const space = this.space();
    const { name } = this.ident();
    this.expect("[");
    const index = this.argList();
    this.expect("]");
    this.expect("=");
    const expr = this.expr();
    return { k: "store", space, name, index, expr, loc };
  }

  private space(): "dev" | "tile" {
    if (this.eat("dev")) return "dev";
    if (this.eat("tile")) return "tile";
    throw new MetisError("Expected dev or tile", this.cur().loc);
  }

  private ifStmt(loc: Loc): Stmt {
    const cond = this.expr();
    this.expect("{");
    const then = this.body();
    let elseBody: Stmt[] = [];
    if (this.eat("else")) {
      this.expect("{");
      elseBody = this.body();
    }
    return { k: "if", cond, then, else: elseBody, loc };
  }

  private forStmt(loc: Loc): Stmt {
    const { name } = this.ident();
    this.expect("in");
    const lo = this.expr();
    this.expect("..");
    const hi = this.expr();
    this.expect("{");
    const body = this.body();
    return { k: "for", name, lo, hi, body, loc };
  }

  private assignStmt(): Stmt {
    const { name, loc } = this.qualified();
    if (name.includes(".")) throw new MetisError(`Cannot assign to '${name}'`, loc);
    let index: Expr[] = [];
    if (this.eat("[")) {
      index = this.argList();
      this.expect("]");
    }
    this.expect("=");
    const expr = this.expr();
    return { k: "assign", name, index, expr, loc };
  }

  private argList(): Expr[] {
    const args = [this.expr()];
    while (this.eat(",")) args.push(this.expr());
    return args;
  }

  private expr(): Expr {
    return this.or();
  }

  private or(): Expr {
    let left = this.and();
    while (this.peekSym() === "||") {
      const loc = this.cur().loc;
      this.i++;
      const right = this.and();
      left = { k: "bin", op: "||", left, right, loc };
    }
    return left;
  }

  private and(): Expr {
    let left = this.cmp();
    while (this.peekSym() === "&&") {
      const loc = this.cur().loc;
      this.i++;
      const right = this.cmp();
      left = { k: "bin", op: "&&", left, right, loc };
    }
    return left;
  }

  private cmp(): Expr {
    let left = this.sum();
    const ops = new Set(["<", "<=", ">", ">=", "==", "!="]);
    const cmp = this.peekSym();
    if (cmp && ops.has(cmp)) {
      const op = cmp as BinOp;
      const loc = this.cur().loc;
      this.i++;
      const right = this.sum();
      left = { k: "bin", op, left, right, loc };
    }
    return left;
  }

  private sum(): Expr {
    let left = this.mul();
    while (this.peekSym() === "+" || this.peekSym() === "-") {
      const op = this.peekSym() as BinOp;
      const loc = this.cur().loc;
      this.i++;
      const right = this.mul();
      left = { k: "bin", op, left, right, loc };
    }
    return left;
  }

  private mul(): Expr {
    let left = this.unary();
    while (this.peekSym() === "*" || this.peekSym() === "/" || this.peekSym() === "%") {
      const op = this.peekSym() as BinOp;
      const loc = this.cur().loc;
      this.i++;
      const right = this.unary();
      left = { k: "bin", op, left, right, loc };
    }
    return left;
  }

  private unary(): Expr {
    if (this.peekSym() === "-") {
      const loc = this.cur().loc;
      this.i++;
      return { k: "unary", op: "-", expr: this.unary(), loc };
    }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.cur();
    if (t.k === "num") {
      this.i++;
      return { k: "num", v: t.v, loc: t.loc };
    }
    if (t.k === "id" && t.v === "load") {
      this.i++;
      const space = this.space();
      const { name, loc } = this.ident();
      this.expect("[");
      const index = this.argList();
      this.expect("]");
      return { k: "load", space, name, index, loc };
    }
    if (t.k === "sym" && t.v === "(") {
      this.i++;
      const e = this.expr();
      this.expect(")");
      return e;
    }
    if (t.k === "id") {
      const { name, loc } = this.qualified();
      if (this.eat("(")) {
        if (name !== "ceil" && name !== "min" && name !== "max") {
          throw new MetisError(`Unknown call '${name}'`, loc);
        }
        const args = this.argList();
        this.expect(")");
        if (args.length !== 2) throw new MetisError(`${name} expects 2 arguments`, loc);
        return { k: "call", name, args, loc };
      }
      if (this.eat("[")) {
        if (name.includes(".")) throw new MetisError(`Cannot index '${name}'`, loc);
        const index = this.argList();
        this.expect("]");
        return { k: "index", name, index, loc };
      }
      return { k: "name", name, loc };
    }
    throw new MetisError("Expected an expression", t.loc);
  }
}

export function parse(source: string): Program {
  return new Parser(lex(source)).parse();
}

export function tryParse(
  source: string,
): { ok: true; program: Program } | { ok: false; error: MetisError } {
  try {
    return { ok: true, program: parse(source) };
  } catch (err) {
    if (err instanceof MetisError) return { ok: false, error: err };
    throw err;
  }
}
