# Examples

The `.metis` files in this directory are executable by the [reference-CPU prototype](../prototypes/reference-cpu/README.md). They illustrate that prototype. They are not examples of a reviewed specification.

| File | Kind | What it is for |
|------|------|----------------|
| `gemm.metis` | validated against a serial matmul | Staged GEMM. Tile memory, two barriers, one owner per output. |
| `saxpy.metis` | validated against a serial SAXPY | One element per lane. `inout` publishes at the kernel edge. |
| `reduce.metis` | validated against a serial sum | Partials publish, then a second kernel reads them. |
| `exchange.metis` | validated | A barrier is what makes another lane’s write readable. |
| `race.metis` | negative | Four lanes, one tile cell, no barrier. Must not pass. |
| `clash.metis` | negative | Two tiles write one device address. Must not publish. |

Oracles and input fills live in `prototypes/reference-cpu/src/examples.ts`. “Validated” here means the prototype tests match those oracles at f32. It does not mean conformance to the Metis Abstract Machine.
