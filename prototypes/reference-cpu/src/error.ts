import type { Loc } from "./ast.ts";

export class MetisError extends Error {
  readonly loc?: Loc;

  constructor(message: string, loc?: Loc) {
    super(loc ? `${message} (line ${loc.line})` : message);
    this.name = "MetisError";
    this.loc = loc;
  }
}
