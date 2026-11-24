export type Loc = { line: number; col: number };

export type Ty = "f32" | "i32";

export type BinOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "<"
  | "<="
  | ">"
  | ">="
  | "=="
  | "!="
  | "&&"
  | "||";

export type Expr =
  | { k: "num"; v: number; loc: Loc }
  | { k: "name"; name: string; loc: Loc }
  | { k: "unary"; op: "-"; expr: Expr; loc: Loc }
  | { k: "bin"; op: BinOp; left: Expr; right: Expr; loc: Loc }
  | { k: "index"; name: string; index: Expr[]; loc: Loc }
  | { k: "load"; space: "dev" | "tile"; name: string; index: Expr[]; loc: Loc }
  | { k: "call"; name: "ceil" | "min" | "max"; args: Expr[]; loc: Loc };

export type Stmt =
  | { k: "let"; name: string; ty?: Ty; dims?: Expr[]; init: Expr; loc: Loc }
  | { k: "reduce"; name: string; op: "add"; expr: Expr; loc: Loc }
  | { k: "assign"; name: string; index: Expr[]; expr: Expr; loc: Loc }
  | { k: "store"; space: "dev" | "tile"; name: string; index: Expr[]; expr: Expr; loc: Loc }
  | { k: "tile"; name: string; ty: Ty; dims: Expr[]; loc: Loc }
  | { k: "barrier"; loc: Loc }
  | { k: "if"; cond: Expr; then: Stmt[]; else: Stmt[]; loc: Loc }
  | { k: "for"; name: string; lo: Expr; hi: Expr; body: Stmt[]; loc: Loc };

export type Access = "in" | "out" | "inout";

export type RegionDecl = {
  name: string;
  ty: Ty;
  dims: Expr[];
  access: Access;
  loc: Loc;
};

export type ParamDecl = { name: string; ty: Ty; init: Expr; loc: Loc };
export type ConstDecl = { name: string; init: Expr; loc: Loc };

export type KernelDecl = {
  name: string;
  grid: Expr[];
  lanes: Expr;
  body: Stmt[];
  loc: Loc;
};

export type Program = {
  params: ParamDecl[];
  consts: ConstDecl[];
  regions: RegionDecl[];
  kernels: KernelDecl[];
};

export const SPECIALS = new Set([
  "lane.id",
  "lane.count",
  "tile.x",
  "tile.y",
  "tile.z",
  "grid.x",
  "grid.y",
  "grid.z",
]);
