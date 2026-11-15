# ADR-0001: Computation and Information Movement Are Co-Equal

- **Status:** Accepted as a founding architectural commitment
- **Date:** 2026-11-15

## Context
Many computing abstractions emphasize operations performed by processing units while treating data access, transfer, and communication as secondary implementation concerns. This can obscure locality, bandwidth, latency, visibility, synchronization, and distributed-state constraints.

## Decision
Metis treats computation and information movement as co-equal architectural concerns. The abstract machine must define both how information is transformed and how it is accessed, transferred, communicated, synchronized, stored, and made available. Information identity must be distinguished from physical placement. No single memory architecture is assumed.

## Consequences
Benefits include explicit locality and communication reasoning, support for heterogeneous and distributed systems, and a basis for joint optimization.

Costs include greater semantic complexity, the need to distinguish abstract meaning from physical cost, and the risk of overgeneralization across domains.

## Alternatives
1. Treat movement as an implementation detail.
2. Define a universal shared-memory model.
3. Treat computation and movement as co-equal.

Option 3 is adopted. Other models may still be useful implementation mappings.

## Open questions
- What is the minimal semantic model for information identity and placement?
- Which movement operations are observable?
- How should ownership, coherence, and visibility be represented?
- How should quantum state and measurement be modeled without classical-memory assumptions?
