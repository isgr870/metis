# Metis Roadmap

Milestones advance only when their exit criteria are met; dates are intentionally omitted.

## M0 — Foundational doctrine and research (in progress)
- [x] Establish mission and founding thesis
- [x] Establish computation and information movement as co-equal concerns
- [ ] Define scope and non-goals
- [ ] Establish research register and source-quality rules
- [ ] Map prior art and competing abstractions
- [ ] Define initial glossary

**Exit:** reviewed doctrine, traceable research baseline, explicit unresolved questions.

## M1 — Metis Abstract Machine (not started)
- [ ] Define entities and relationships
- [ ] Define operations, tasks, and dependencies
- [ ] Define resources and capabilities
- [ ] Define information, state, memory, and locality
- [ ] Define movement and communication
- [ ] Define synchronization, time, events, completion, and failure

**Exit:** coherent abstract-machine specification with examples, invariants, open questions, and candidate conformance properties.

## M2 — Semantic model and executable experiments
- [ ] Translate normative rules into testable properties
- [ ] Develop small semantic models and counterexamples
- [ ] Evaluate determinism and nondeterminism boundaries

An experiment, not this milestone: [`prototypes/reference-cpu`](prototypes/reference-cpu/README.md) executes one visibility model and rejects races and publish conflicts. The rules are not yet normative.

## M3 — Intermediate representation
- [ ] Compare existing IR approaches
- [ ] Define representation requirements, types/effects if justified, serialization, and versioning
- [ ] Prototype verification and transformation rules

The reference CPU has a small surface syntax and a parse tree. That is a prototype, not the representation this milestone asks for.

## M4 — Reference implementation
- [ ] Select implementation language based on evidence
- [ ] Implement minimal reference executor and conformance tests

The prototype is a TypeScript interpreter and a scalar JavaScript lowering. The language was chosen so the experiment could run, not because an implementation language has been selected. Its tests are not conformance tests.


## M5 — Developer platform
- [ ] Compiler, runtime, libraries, documentation, examples, and first measured backend

## M6 — Heterogeneous and future architecture research
- [ ] Evaluate accelerator mappings
- [ ] Evaluate distributed and real-time workloads
- [ ] Study AI, robotics, neuromorphic, photonic, and quantum-classical domains
- [ ] Publish reproducible results
