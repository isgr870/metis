# Metis

**An open computational foundation for heterogeneous and evolving architectures.**

> Define computation and information movement before defining the machine that executes them.

**Status:** Foundational research. The Metis Abstract Machine is a founding draft and is not a normative specification. An experimental reference CPU in [`prototypes/reference-cpu`](prototypes/reference-cpu/README.md) runs one concrete parallel IR. It is not the abstract machine, not a hardware backend, and not a performance result.

What an auditor can check today is written in [`docs/legal/AUDIT.md`](docs/legal/AUDIT.md). That file is a project statement. It is not a certification.

## Founding thesis

Metis treats **computation and information movement as co-equal architectural concerns**. A computational system must define how information is transformed, accessed, transferred, communicated, synchronized, stored, and made available.

## Mission

Develop an open computational foundation for expressing, coordinating, transforming, and executing computation across heterogeneous and evolving physical architectures.

## Research domains

- Classical parallel and distributed computation
- AI training and inference
- Robotics and real-time systems
- Scientific and numerical computing
- Neuromorphic and event-driven computation
- Photonic and other emerging computational substrates
- Quantum-classical hybrid computation

Each domain retains its appropriate mathematical and physical semantics.

## First target: Metis Abstract Machine (MAM)

The MAM is a conceptual machine defining Metis computation independently of physical implementation. Research topics include operations, tasks, dependencies, resources, information and state, memory and locality, movement, communication, synchronization, time, events, completion, and failure.

## Principles

1. Define semantics before syntax.
2. Separate program meaning from hardware realization.
3. Remain hardware-aware without being hardware-bound.
4. Treat computation and information movement together.
5. Preserve domain-specific semantics.
6. Require evidence for architectural and performance claims.
7. Version specifications independently of implementations.
8. Develop openly and preserve decision history.

## Repository map

- `docs/doctrine/` — mission, principles, scope, non-goals
- `docs/architecture/` — abstract machine and subsystem specifications
- `docs/research/` — prior art and technical investigations
- `docs/decisions/` — Architecture Decision Records
- `docs/specifications/` — versioned normative specifications
- `docs/glossary/` — controlled terminology
- `proposals/` — designs awaiting review
- `prototypes/` — experimental implementations, including a [reference CPU](prototypes/reference-cpu/README.md)
- `tests/` — conformance and correctness tests
- `benchmarks/` — reproducible experiments
- `examples/` — developer examples
- `tools/` — development utilities

## Current milestone

**M0 — Foundational doctrine and research.** The abstract machine is still open. A reference-CPU prototype exists so one memory model can be executed and rejected; it does not close M0 or M1.

See [ROADMAP.md](ROADMAP.md), [MAM overview](docs/architecture/MAM/OVERVIEW.md), and [ADR-0001](docs/decisions/ADR-0001-computation-and-information-movement.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).

## Status notice

This repository describes research intent, not completed technology. No compatibility or performance claims are made.
