import type { Program } from "./ast.ts";
import { checkProgram } from "./check.ts";
import { evalConst, evalShape } from "./const.ts";
import { MetisError } from "./error.ts";
import { interpretKernel, type RegionRT, type TraceStep } from "./interpret.ts";
import { compileLowered, lower } from "./lower.ts";
import { tryParse } from "./parse.ts";

export type { TraceStep };

export type Diagnostic = {
  message: string;
  line?: number;
  kind: "parse" | "race" | "model" | "runtime";
};

export type Profile = {
  kernel: string;
  grid: number[];
  lanes: number;
  barriers: number;
  deviceWrites: number;
  ms: number;
};

export type ExecResult = {
  ok: boolean;
  diagnostics: Diagnostic[];
  params: Record<string, number>;
  regions: { name: string; dims: number[]; access: RegionRT["access"]; data: Float32Array }[];
  inputs: Record<string, Float32Array>;
  dims: Record<string, number[]>;
  profile: Profile[];
  lowered: { source: string; ms: number | null; maxAbs: number | null } | null;
  trace: TraceStep[];
};

export type ExecOpts = {
  overrides?: Record<string, number>;
  fill?: (
    name: string,
    data: Float32Array,
    dims: number[],
    params: Record<string, number>,
  ) => void;
  trace?: boolean;
  lower?: boolean;
};

export function bindEnv(prog: Program, overrides: Record<string, number>): Map<string, number> {
  const env = new Map<string, number>();
  const names = new Set<string>();
  for (const c of prog.consts) {
    if (names.has(c.name)) throw new MetisError(`Duplicate name '${c.name}'`, c.loc);
    names.add(c.name);
    env.set(c.name, evalConst(c.init, env));
  }
  for (const p of prog.params) {
    if (names.has(p.name)) throw new MetisError(`Duplicate name '${p.name}'`, p.loc);
    names.add(p.name);
    env.set(p.name, evalConst(p.init, env));
  }
  for (const [key, value] of Object.entries(overrides)) {
    const decl = prog.params.find((p) => p.name === key);
    if (!decl) throw new MetisError(`Unknown param '${key}'`);
    if (!Number.isFinite(value)) throw new MetisError(`Override for ${key} is not a finite number`);
    if (decl.ty === "i32" && !Number.isInteger(value)) {
      throw new MetisError(`Param ${key} is i32; got ${value}`);
    }
    env.set(key, value);
  }
  return env;
}

export function execute(source: string, opts: ExecOpts = {}): ExecResult {
  const parsed = tryParse(source);
  if (!parsed.ok) {
    return empty(parsed.error.message, parsed.error.loc?.line, "parse");
  }
  const prog = parsed.program;
  try {
    const env = bindEnv(prog, opts.overrides ?? {});
    checkProgram(prog, env);
    const params: Record<string, number> = {};
    for (const p of prog.params) params[p.name] = env.get(p.name)!;

    const regions: RegionRT[] = prog.regions.map((r) => {
      const dims = evalShape(r.dims, env, r.loc);
      return {
        name: r.name,
        dims,
        access: r.access,
        data: new Float32Array(dims.reduce((a, b) => a * b, 1)),
      };
    });
    for (const r of regions) opts.fill?.(r.name, r.data, r.dims, params);

    const inputs: Record<string, Float32Array> = {};
    const dims: Record<string, number[]> = {};
    for (const r of regions) {
      inputs[r.name] = r.data.slice();
      dims[r.name] = [...r.dims];
    }

    let loweredSource: string | null = null;
    if (opts.lower !== false) {
      try {
        loweredSource = lower(prog, env);
      } catch (err) {
        if (!(err instanceof MetisError)) throw err;
        loweredSource = null;
      }
    }

    const profile: Profile[] = [];
    const trace: TraceStep[] = [];
    try {
      for (const kernel of prog.kernels) {
        const t0 = now();
        const ran = interpretKernel(kernel, regions, env, opts.trace === true);
        profile.push({
          kernel: kernel.name,
          grid: ran.grid,
          lanes: ran.lanes,
          barriers: ran.barriers,
          deviceWrites: ran.deviceWrites,
          ms: now() - t0,
        });
        trace.push(...ran.steps);
      }
    } catch (err) {
      if (!(err instanceof MetisError)) throw err;
      return {
        ok: false,
        diagnostics: [diag(err)],
        params,
        regions: view(regions),
        inputs,
        dims,
        profile,
        lowered: loweredSource ? { source: loweredSource, ms: null, maxAbs: null } : null,
        trace,
      };
    }

    let lowered: ExecResult["lowered"] = null;
    if (loweredSource) {
      const copy: Record<string, Float32Array> = {};
      for (const r of regions) copy[r.name] = inputs[r.name]!.slice();
      try {
        const fn = compileLowered(loweredSource);
        const t0 = now();
        fn(params, copy);
        const ms = now() - t0;
        let diff = 0;
        for (const r of regions) {
          const d = maxAbs(r.data, copy[r.name]!);
          if (Number.isNaN(d) || d === Number.POSITIVE_INFINITY) {
            diff = d;
            break;
          }
          if (d > diff) diff = d;
        }
        lowered = { source: loweredSource, ms, maxAbs: diff };
        if (diff !== 0) {
          return {
            ok: false,
            diagnostics: [
              {
                kind: "runtime",
                message: `Lowered CPU disagreed with the interpreter (max abs ${diff})`,
              },
            ],
            params,
            regions: view(regions),
            inputs,
            dims,
            profile,
            lowered,
            trace,
          };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          diagnostics: [{ kind: "runtime", message: `Lowered CPU failed: ${message}` }],
          params,
          regions: view(regions),
          inputs,
          dims,
          profile,
          lowered: { source: loweredSource, ms: null, maxAbs: null },
          trace,
        };
      }
    }

    return {
      ok: true,
      diagnostics: [],
      params,
      regions: view(regions),
      inputs,
      dims,
      profile,
      lowered,
      trace,
    };
  } catch (err) {
    if (err instanceof MetisError) return empty(err.message, err.loc?.line, kindOf(err.message));
    throw err;
  }
}

function view(regions: RegionRT[]): ExecResult["regions"] {
  return regions.map((r) => ({ name: r.name, dims: r.dims, access: r.access, data: r.data }));
}

function empty(message: string, line: number | undefined, kind: Diagnostic["kind"]): ExecResult {
  return {
    ok: false,
    diagnostics: [{ message, line, kind }],
    params: {},
    regions: [],
    inputs: {},
    dims: {},
    profile: [],
    lowered: null,
    trace: [],
  };
}

function diag(err: MetisError): Diagnostic {
  return { message: err.message, line: err.loc?.line, kind: kindOf(err.message) };
}

function kindOf(message: string): Diagnostic["kind"] {
  if (/race/i.test(message)) return "race";
  if (/conflict|divergent|cannot write|caps a launch|cap is|too large/i.test(message)) return "model";
  return "runtime";
}

function now(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

export function maxAbs(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    const xFinite = Number.isFinite(x);
    const yFinite = Number.isFinite(y);
    if (!xFinite || !yFinite) {
      if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
      if (x !== y) return Number.POSITIVE_INFINITY;
      continue;
    }
    const d = Math.abs(x - y);
    if (d > m) m = d;
  }
  return m;
}
