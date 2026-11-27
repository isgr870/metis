# Reference CPU

**Status:** Experimental. Not normative. Not the Metis Abstract Machine.

## Hypothesis

A small explicit parallel IR — lane-private state, tile memory, and device regions that publish only at a kernel boundary — can express a staged matrix multiply, reject data races, and lower to a scalar schedule that matches an interpreter at f32.

## Scope

- A surface syntax for parameters, device regions, kernels, lanes, tile memory, `barrier`, and `reduce add`.
- An interpreter that enforces the visibility rules in [MODEL.md](MODEL.md).
- A lowering to scalar JavaScript with the same f32 rounding. The lowering does not check races; the interpreter does. The two must agree when the interpreter accepts the program.
- A contract gate. It admits a resource only when the resource claims the reference association order, and it does not retry an irreversible effect whose acknowledgement was lost.
- Kernels in [`examples/`](../../examples): staged GEMM, SAXPY, a two-kernel sum, a lane exchange, and two programs that must be rejected.

## Reproduce

Node.js 22 or newer. No packages to install.

```sh
cd prototypes/reference-cpu
npm test
```

`npm test` runs `node --experimental-strip-types --test src/metis.test.ts`.

## Observed result

The staged GEMM, including a shape that is not a multiple of the tile, matches a serial matmul at f32, including association order. The interpreter and the lowered schedule match each other. A tile race and a same-address publish are rejected. A barrier reached by only some lanes is rejected.

## Limitations

- This is one concrete answer to questions the MAM still treats as open. It does not define the abstract machine.
- Lowering targets scalar JavaScript, not a CPU ISA and not a GPU. Timings of that schedule are not device peaks.
- The only collective operation is `reduce add`. There is no grid barrier, atomic, or mid-kernel device flag.
- Tiles in one launch do not communicate. Kernel source order is the only cross-tile schedule.
- A passing test shows agreement with the oracle in `src/examples.ts`. It is not conformance to a reviewed specification.

## Layout

| Path | Role |
|------|------|
| `src/parse.ts` | Lexer and parser |
| `src/check.ts` | Static checks |
| `src/interpret.ts` | Reference CPU and race detection |
| `src/lower.ts` | Scalar schedule |
| `src/run.ts` | Bind, execute, compare |
| `src/examples.ts` | Fills and textbook oracles |
| `src/metis.test.ts` | The checks named above |
