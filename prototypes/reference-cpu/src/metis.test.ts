import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXAMPLES } from "./examples.ts";
import { execute, maxAbs } from "./run.ts";

describe("metis reference cpu", () => {
  for (const example of EXAMPLES) {
    it(example.title, () => {
      const result = execute(example.source, { fill: example.fill, lower: true });
      if (example.intent === "check") {
        assert.equal(result.diagnostics.map((d) => d.message).join("\n"), "");
        assert.equal(result.ok, true);
        assert.equal(result.lowered?.maxAbs, 0);
        const got = result.regions.find((r) => r.name === example.primary);
        assert.ok(got);
        const expect = example.textbook?.(result.inputs, result.dims, result.params);
        assert.ok(expect);
        assert.equal(maxAbs(got.data, expect), 0);
      } else if (example.intent === "tile-race") {
        assert.equal(result.ok, false);
        assert.equal(result.diagnostics[0]?.kind, "race");
      } else {
        assert.equal(result.ok, false);
        assert.match(result.diagnostics[0]?.message ?? "", /conflict/i);
      }
    });
  }

  it("gemm agrees when the shape is not a multiple of the tile", () => {
    const gemm = EXAMPLES[0]!;
    const result = execute(gemm.source, {
      fill: gemm.fill,
      overrides: { M: 20, K: 10, N: 12 },
    });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
    const got = result.regions.find((r) => r.name === "C")!;
    const expect = gemm.textbook!(result.inputs, result.dims, result.params);
    assert.equal(maxAbs(got.data, expect), 0);
  });

  it("a missing barrier between producers is a race", () => {
    const source = `
      region Out : f32[2] dev out
      kernel bad tiles [1] lanes 2 {
        tile S : f32[2]
        for round in 0 .. 2 {
          store tile S[lane.id] = lane.id + round
          barrier
          let other = 1 - lane.id
          let v = load tile S[other]
          store dev Out[lane.id] = v
        }
      }
    `;
    const result = execute(source);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0]?.kind, "race");
  });

  it("rejects a barrier only one lane reaches", () => {
    const source = `
      region C : f32[1] dev out
      kernel bad tiles [1] lanes 4 {
        if lane.id == 0 {
          barrier
        }
        store dev C[0] = 1
      }
    `;
    const result = execute(source);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]?.message ?? "", /divergent/i);
  });

  it("rejects an out-of-bounds device load", () => {
    const source = `
      param N : i32 = 4
      region A : f32[N] dev in
      region C : f32[1] dev out
      kernel bad tiles [1] lanes 1 {
        let x = load dev A[5]
        store dev C[0] = x
      }
    `;
    const result = execute(source);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]?.message ?? "", /outside/i);
  });

  it("parse errors name a line", () => {
    const result = execute("kernel {\n");
    assert.equal(result.diagnostics[0]?.kind, "parse");
    assert.ok(result.diagnostics[0]?.line);
  });

  it("maxAbs does not treat non-finite values as a zero error", () => {
    const n = (xs: number[]) => Float32Array.from(xs);
    assert.equal(maxAbs(n([1, -2, 0.5]), n([1, -2, 0.5])), 0);
    assert.equal(maxAbs(n([1, -4]), n([1, 1])), 5);
    assert.ok(Number.isNaN(maxAbs(n([Number.NaN]), n([0]))));
    assert.ok(Number.isNaN(maxAbs(n([0]), n([Number.NaN]))));
    assert.ok(Number.isNaN(maxAbs(n([Number.NaN]), n([Number.NaN]))));
    assert.equal(maxAbs(n([Number.POSITIVE_INFINITY]), n([Number.POSITIVE_INFINITY])), 0);
    assert.equal(maxAbs(n([Number.NEGATIVE_INFINITY]), n([Number.NEGATIVE_INFINITY])), 0);
    assert.equal(maxAbs(n([Number.POSITIVE_INFINITY]), n([Number.NEGATIVE_INFINITY])), Number.POSITIVE_INFINITY);
    assert.equal(maxAbs(n([Number.POSITIVE_INFINITY]), n([1])), Number.POSITIVE_INFINITY);
    assert.equal(maxAbs(n([1]), n([1, 2])), Number.POSITIVE_INFINITY);
  });
});
