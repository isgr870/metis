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

`npm test` runs the interpreter tests, the contract-gate tests, and the C backend tests. The C tests need `gcc`.

## Observed result

The staged GEMM, including a shape that is not a multiple of the tile, matches a serial matmul at f32, including association order. The interpreter, the JavaScript schedule, and a C compilation of that same schedule match each other. A tile race and a same-address publish are rejected by the interpreter. The C file does not reject them.

On this machine, 40 runs of the compiled schedule against ordinary serial C of the same f32 math:

| Kernel | Compiled schedule | Ordinary C |
|---|---|---|
| GEMM 32×32×32 | 3.041 ms | 0.519 ms |
| SAXPY, N = 1024 | 0.277 ms | 0.007 ms |
| Two-kernel sum, N = 32 | 0.014 ms | 0.002 ms |

Maximum absolute difference was 0. The explicit schedule is slower. That is a baseline, not a claim of speed, and not a comparison with a GPU. A serial C loop in the same association order also matches. Reversing that sum does not, and the contract records the miss as a failed attempt rather than a result. A resource that declares a weaker float contract is not started.

## Limitations

- This is one concrete answer to questions the MAM still treats as open. It does not define the abstract machine.
- Lowering targets a scalar schedule. One rendering is JavaScript. Another is C, compiled with `-fno-fast-math -ffp-contract=off`. Neither is a GPU, and neither checks races. The interpreter does.
- The only collective operation is `reduce add`. There is no grid barrier, atomic, or mid-kernel device flag.
- Tiles in one launch do not communicate. Kernel source order is the only cross-tile schedule.
- A passing test shows agreement with the oracle in `src/examples.ts`. It is not conformance to a reviewed specification.

## Layout

| Path | Role |
|------|------|
| `src/parse.ts` | Lexer and parser |
| `src/check.ts` | Static checks |
| `src/interpret.ts` | Reference CPU and race detection |
| `src/lower.ts` | Scalar schedule, JavaScript |
| `src/lower-c.ts` | The same schedule, C |
| `src/c-run.ts` | Compile and run that C |
| `src/run.ts` | Bind, execute, compare |
| `src/examples.ts` | Fills and textbook oracles |
| `src/metis.test.ts` | The checks named above |
