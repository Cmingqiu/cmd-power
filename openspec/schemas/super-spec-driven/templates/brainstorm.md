## Overview

<!-- A concise summary: what problem this solves, the primary goal, and the high-level approach (2-4 sentences). -->

## Context & Constraints

<!-- 
- Existing system: relevant codebase parts, patterns, conventions to follow.
- Constraints: technical, timeline, resource, or organizational limits.
- Assumptions: explicit assumptions made during design.
-->

## Goals / Non-Goals

**Goals:**
<!-- What this design explicitly delivers -->

**Non-Goals:**
<!-- What is explicitly out of scope (YAGNI) -->

## Alternatives Considered

<!-- 
Briefly describe 2-3 approaches evaluated and why each was rejected or deferred.

| Approach | Summary | Why Rejected / Deferred |
|----------|---------|-------------------------|
| A | ... | ... |
| B (chosen) | ... | — |
-->

## Architecture

<!-- 
High-level structure: how new pieces fit into the existing system.
Cover component boundaries, layer placement, and key interaction patterns.
-->

## Components

<!-- 
For each new or modified component:

| Component | Responsibility | Depends On | Exposes |
|-----------|---------------|------------|---------|
| ... | What does it do? | What does it need? | What interface does it provide? |

Each component should be independently understandable and testable.
-->

## Data Flow

<!-- 
How data moves through the system for primary use cases:
- Entry point(s)
- Transformation steps
- External service calls
- Persistence points
- Error paths

A sequence diagram or numbered flow is preferred.
-->

## Data Model

<!-- 
New or modified tables, collections, fields (if applicable).
Include DDL sketches where relevant.
-->

## API / Interface Changes

<!-- 
New endpoints, modified signatures, message format changes (if applicable).
Include request/response sketches.
-->

## Error Handling

<!-- 
- Expected failures: what can go wrong in normal operation? How is each handled?
- Degradation: what happens when a dependency is unavailable?
- Recovery: retry, idempotency, or compensation mechanisms.
-->

## Testing Strategy

<!-- 
- Unit tests: what logic must be covered and at what level?
- Integration tests: which external interactions need verification?
- Edge cases: specific boundary conditions to test.
-->

## Risks / Trade-offs

<!-- Known risks and trade-offs of the chosen approach -->

## Migration & Rollout

<!-- 
Steps to deploy safely (if applicable):
- Feature flags
- Data migration
- Backward compatibility
- Rollback plan
-->

## Open Questions

<!-- 
Items not yet resolved. Each must be resolved before implementation begins.
Leave empty if design is complete.
-->
