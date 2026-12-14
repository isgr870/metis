# Changelog

## Unreleased
- Establish initial repository documentation structure.
- Record founding thesis and co-equal status of computation and information movement.
- Begin Metis Abstract Machine research.
- Add `prototypes/reference-cpu`: an experimental IR, interpreter, and scalar lowering, with kernel examples. Not a release, and not the abstract machine.
- Add a contract gate in the reference CPU: admit a resource before it runs, refuse a weaker float contract, and stop when an irreversible effect was not acknowledged.
- Record the Apache-2.0 notice, the contribution terms, and an audit scope. No certification is claimed.
- Add a C compilation of the reference schedule. It matches the interpreter at f32. On this CPU it is slower than ordinary serial C. That is a baseline, not a performance claim.
- Place that compiler under the contract. A same-order serial schedule is accepted. A reversed sum is a failed attempt. A resource that says it will reassociate is not started.

No software releases exist yet.
