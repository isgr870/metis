# Audit scope

This file is a statement by the project. It is not a certification, an opinion from a lawyer, or a report from an independent auditor. No such review has been completed.

## What exists

| Item | Fact |
|---|---|
| Repository | https://github.com/isgr870/metis |
| License | Apache License, Version 2.0. The text is `LICENSE`. The notice is `NOTICE`. |
| Copyright holder | The authors of the contributions. There is no Metis legal entity to assign copyright to. |
| Inbound license | A contribution is accepted under Apache-2.0. See `CONTRIBUTING.md`. |
| Executable code | `prototypes/reference-cpu` only. Its tests can compile generated C with gcc. |
| Specification | A founding draft. Not normative. Not a conformance target. |
| Vendored dependencies | None. |
| External requirement | Node.js 22 or newer, to run the tests. It is not shipped in this repository. |
| Network use by the prototype | None. The interpreter does not open a connection. |
| Personal data | The prototype does not collect, store, or transmit it. |
| Cryptography | This repository does not implement a cryptographic algorithm. |
| Telemetry | None in this repository. |
| Security claim | None. See `SECURITY.md`. |
| Independent audit | None. |

## What was checked by the project

From `prototypes/reference-cpu`:

```sh
npm test
```

That command runs the interpreter tests and the contract-gate tests. A passing run shows that those tests matched their oracles on that Node.js process. It does not show that the Metis Abstract Machine is specified, implemented, or safe to deploy.

GitHub Actions runs the same command on Ubuntu when `.github/workflows/test.yml` is on the default branch. A green check is that run. It is not an attestation of the whole project.

## Out of scope

An audit of this repository does not cover:

- a production runtime, compiler, or hardware backend
- a phone, desktop, or store package
- performance on any device
- fitness for medical, financial, industrial, or safety-critical control
- export classification, a privacy regime, or a security certification

Those things are not in this repository. A package built elsewhere is a different work and is not covered by this statement.

## Warranty

Apache-2.0 sections 7, 8, and 9 apply. The software is provided as-is, without warranty.
