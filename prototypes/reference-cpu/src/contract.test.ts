import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exampleById } from "./examples.ts";
import { lowerC } from "./lower-c.ts";
import { tryParse } from "./parse.ts";
import { bindEnv, execute, maxAbs } from "./run.ts";
import { FAST_MATH, runC } from "./c-run.ts";
import { LOST_ACK, RELAXED, REORDERED, SCALAR, SERIAL_C, place } from "./contract.ts";

describe("contract placement", () => {
  it("accepts the scalar schedule only because the exact witness holds", () => {
    let ran = 0;
    const placement = place(SCALAR, () => {
      ran += 1;
      const gemm = exampleById("gemm");
      const result = execute(gemm.source, { fill: gemm.fill, lower: true });
      const got = result.regions.find((r) => r.name === "C");
      const expect = gemm.textbook!(result.inputs, result.dims, result.params);
      assert.equal(result.ok, true);
      assert.equal(maxAbs(got!.data, expect), 0);
      return { maxAbs: result.lowered?.maxAbs ?? null };
    });
    assert.equal(ran, 1);
    assert.equal(placement.kind, "fulfilled");
    assert.equal(placement.ran, true);
    assert.equal(placement.maxAbs, 0);
  });

  it("refuses a resource that cannot guarantee the floating-point contract, and does not run it", () => {
    const placement = place(RELAXED, () => {
      throw new Error("refused resource must not run");
    });
    assert.equal(placement.kind, "refused");
    assert.equal(placement.ran, false);
    assert.equal(placement.maxAbs, null);
  });

  it("does not retry an irreversible effect whose confirmation was lost", () => {
    let ran = 0;
    const placement = place(LOST_ACK, () => {
      ran += 1;
      return { maxAbs: 0 };
    });
    assert.equal(ran, 0);
    assert.equal(placement.kind, "indeterminate");
    assert.equal(placement.effectsIssued, 1);
    assert.equal(placement.effectsConfirmed, 0);
    assert.equal(placement.ran, false);
  });

  it("a zero from NaN is not fulfilment", () => {
    const placement = place(SCALAR, () => ({ maxAbs: Number.NaN }));
    assert.equal(placement.kind, "failed");
    assert.equal(placement.ran, true);
  });

  it("admits a different schedule only when the compiled witness still matches", () => {
    const { result, inputs, primary } = hostileGemm();
    const staged = place(SCALAR, () => ({ maxAbs: diff(runC(stagedUnit(), inputs, 1), result, primary) }));
    const serial = place(SERIAL_C, () => ({ maxAbs: diff(runC(serialUnit(result, false), inputs, 1), result, primary) }));
    assert.equal(staged.kind, "fulfilled");
    assert.equal(serial.kind, "fulfilled");
    assert.equal(staged.maxAbs, 0);
    assert.equal(serial.maxAbs, 0);
  });

  it("a reversed sum that claims the reference order is a failed attempt", () => {
    const { result, inputs, primary } = hostileGemm();
    const placement = place(REORDERED, () => ({ maxAbs: diff(runC(serialUnit(result, true), inputs, 1), result, primary) }));
    assert.equal(placement.kind, "failed");
    assert.equal(placement.ran, true);
    assert.ok(placement.maxAbs !== null && placement.maxAbs > 0);
  });

  it("does not start a resource that admits it will reassociate", () => {
    let ran = 0;
    const placement = place(RELAXED, () => {
      ran += 1;
      const { result, inputs, primary } = hostileGemm();
      return { maxAbs: diff(runC(serialUnit(result, true), inputs, 1), result, primary) };
    });
    assert.equal(ran, 0);
    assert.equal(placement.kind, "refused");
    assert.equal(placement.ran, false);
  });

  it("a fast-math flag is not proof, and on this schedule it is not a failure either", () => {
    const { result, inputs, primary } = hostileGemm();
    const placement = place(SCALAR, () => ({
      maxAbs: diff(runC(stagedUnit(), inputs, 1, FAST_MATH), result, primary),
    }));
    assert.equal(placement.kind, "fulfilled");
    assert.equal(placement.maxAbs, 0);
  });
});

function hostileGemm() {
  const gemm = exampleById("gemm");
  const result = execute(gemm.source, { fill: hostileFill, lower: false });
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
  const primary = result.regions.findIndex((r) => r.name === "C");
  const inputs = result.regions.map((r) => result.inputs[r.name]!);
  return { result, inputs, primary };
}

function hostileFill(name: string, data: Float32Array, dims: number[]) {
  if (name === "A") {
    const [m, k] = dims;
    for (let i = 0; i < m; i++) {
      for (let kk = 0; kk < k; kk++) data[i * k + kk] = (i + 1) * 0.1 + kk * 0.03;
    }
  } else if (name === "B") {
    const [k, n] = dims;
    for (let kk = 0; kk < k; kk++) {
      for (let j = 0; j < n; j++) data[kk * n + j] = (j + 1) * 0.07 - kk * 0.01;
    }
  }
}

function stagedUnit(): string {
  const gemm = exampleById("gemm");
  const parsed = tryParse(gemm.source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return lowerC(parsed.program, bindEnv(parsed.program, {}));
}

function serialUnit(result: ReturnType<typeof execute>, reverse: boolean): string {
  const m = result.dims.A![0]!;
  const k = result.dims.A![1]!;
  const n = result.dims.B![1]!;
  const loop = reverse
    ? `for (int kk = ${k} - 1; kk >= 0; kk--)`
    : `for (int kk = 0; kk < ${k}; kk++)`;
  return `static int metis_ok = 1;
void metis_run(float *A, float *B, float *C) {
  for (int i = 0; i < ${m}; i++) {
    for (int j = 0; j < ${n}; j++) {
      float acc = 0.0f;
      ${loop} acc = acc + (A[i * ${k} + kk] * B[kk * ${n} + j]);
      C[i * ${n} + j] = acc;
    }
  }
}
`;
}

function diff(got: { outputs: Float32Array[] }, result: ReturnType<typeof execute>, primary: number): number {
  return maxAbs(got.outputs[primary]!, result.regions[primary]!.data);
}
