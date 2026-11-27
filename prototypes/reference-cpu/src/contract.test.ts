import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exampleById } from "./examples.ts";
import { execute, maxAbs } from "./run.ts";
import { LOST_ACK, RELAXED, SCALAR, place } from "./contract.ts";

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
});
