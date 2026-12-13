import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runC } from "./c-run.ts";
import { EXAMPLES } from "./examples.ts";
import { lowerC } from "./lower-c.ts";
import { tryParse } from "./parse.ts";
import { bindEnv, execute, maxAbs } from "./run.ts";

const REPS = 40;

describe("c backend", () => {
  for (const example of EXAMPLES) {
    if (example.intent !== "check") continue;
    it(`${example.title} matches the interpreter bit for bit`, () => {
      const result = execute(example.source, { fill: example.fill, lower: true });
      assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
      const parsed = tryParse(example.source);
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      const env = bindEnv(parsed.program, {});
      const compiled = runC(lowerC(parsed.program, env), inputsOf(result), 1);
      for (let i = 0; i < result.regions.length; i++) {
        const got = compiled.outputs[i]!;
        const expect = result.regions[i]!.data;
        assert.equal(maxAbs(got, expect), 0, result.regions[i]!.name);
      }
    });
  }

  it("staged GEMM still matches when the shape is not a multiple of the tile", () => {
    const gemm = EXAMPLES[0]!;
    const overrides = { M: 20, K: 10, N: 12 };
    const result = execute(gemm.source, { fill: gemm.fill, overrides });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
    const parsed = tryParse(gemm.source);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const compiled = runC(lowerC(parsed.program, bindEnv(parsed.program, overrides)), inputsOf(result), 1);
    for (let i = 0; i < result.regions.length; i++) {
      assert.equal(maxAbs(compiled.outputs[i]!, result.regions[i]!.data), 0, result.regions[i]!.name);
    }
  });

  it("times the compiled schedule against ordinary serial C", () => {
    const rows: string[] = [];
    for (const example of EXAMPLES) {
      if (example.intent !== "check" || example.id === "exchange") continue;
      const result = execute(example.source, { fill: example.fill, lower: false });
      assert.equal(result.ok, true);
      const parsed = tryParse(example.source);
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      const inputs = inputsOf(result);
      const lowered = runC(lowerC(parsed.program, bindEnv(parsed.program, {})), inputs, REPS);
      const serial = runC(serialC(example.id, result), inputs, REPS);
      const primary = result.regions.findIndex((r) => r.name === example.primary);
      assert.equal(maxAbs(lowered.outputs[primary]!, result.regions[primary]!.data), 0);
      assert.equal(maxAbs(serial.outputs[primary]!, example.textbook!(result.inputs, result.dims, result.params)), 0);
      assert.ok(Number.isFinite(lowered.ms) && lowered.ms >= 0);
      assert.ok(Number.isFinite(serial.ms) && serial.ms >= 0);
      rows.push(
        `${example.id}: compiled schedule ${lowered.ms.toFixed(3)} ms, ordinary C ${serial.ms.toFixed(3)} ms, ${REPS} runs, maxAbs 0`,
      );
    }
    console.log(rows.join("\n"));
  });
});

function inputsOf(result: ReturnType<typeof execute>): Float32Array[] {
  return result.regions.map((r) => result.inputs[r.name]!);
}

function serialC(id: string, result: ReturnType<typeof execute>): string {
  const head = `static int metis_ok = 1;\n`;
  if (id === "gemm") {
    const m = result.dims.A![0]!;
    const k = result.dims.A![1]!;
    const n = result.dims.B![1]!;
    return `${head}
void metis_run(float *A, float *B, float *C) {
  for (int i = 0; i < ${m}; i++) {
    for (int j = 0; j < ${n}; j++) {
      float acc = 0.0f;
      for (int kk = 0; kk < ${k}; kk++) acc = acc + (A[i * ${k} + kk] * B[kk * ${n} + j]);
      C[i * ${n} + j] = acc;
    }
  }
}
`;
  }
  if (id === "saxpy") {
    const n = result.dims.X![0]!;
    const alpha = result.params.alpha!;
    return `${head}
void metis_run(float *X, float *Y) {
  const float alpha = ${alpha}f;
  for (int i = 0; i < ${n}; i++) Y[i] = (alpha * X[i]) + Y[i];
}
`;
  }
  if (id === "reduce") {
    const n = result.dims.X![0]!;
    const parts = result.dims.Part![0]!;
    return `${head}
void metis_run(float *X, float *Part, float *Total) {
  float s = 0.0f;
  for (int i = 0; i < ${n}; i++) s = s + X[i];
  Total[0] = s;
  for (int i = 0; i < ${parts}; i++) Part[i] = 0.0f;
}
`;
  }
  throw new Error(`no serial baseline for ${id}`);
}
