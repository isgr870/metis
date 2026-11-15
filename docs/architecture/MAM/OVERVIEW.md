# Metis Abstract Machine (MAM) — Overview

**Status:** Research target; not yet a normative specification.

## Purpose
The MAM is the conceptual machine defining Metis computation independently of physical implementation. It must describe information transformation and information movement, remain hardware-independent, and represent resource constraints and capabilities.

## Candidate entities (provisional)
- **Operation:** a semantically defined action or transformation.
- **Computational unit:** an abstract locus capable of performing operations.
- **Task:** a candidate schedulable unit of work with inputs, dependencies, effects, and completion conditions.
- **Dependency:** a relation constraining when work may proceed.
- **Resource:** a capability or capacity required or used by computation or movement.
- **Information:** values, state, or structured data observed or transformed.
- **Memory region:** an abstract location or storage resource with defined access properties.
- **Movement:** a semantically visible transfer or change in information availability/location.
- **Communication:** exchange of information or events between computational entities.
- **Event:** an observable occurrence used to express ordering, completion, or coordination.
- **Execution context:** state and constraints under which work is performed.

## Required questions
1. What is the minimal semantic unit of computation?
2. Are tasks and operations distinct?
3. How are dependencies represented and composed?
4. How is information identity distinguished from physical placement?
5. Which memory properties are semantic versus implementation hints?
6. How are movement, communication, and synchronization ordered?
7. How are time, deadlines, and temporal guarantees represented?
8. How are partial completion, cancellation, and failure modeled?
9. How can domain-specific semantics extend the core?

No candidate entity is settled until its definition, alternatives, consequences, and testable properties have been reviewed.
