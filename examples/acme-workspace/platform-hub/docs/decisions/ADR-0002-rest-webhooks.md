---
id: ADR-0002
status: Superseded by ADR-0005
---
# ADR-0002: Direct REST Webhooks on Mutation

## Status

Superseded by ADR-0005.

## Context

Previously, request handlers fired synchronous REST webhook POST requests directly to subscriber endpoints immediately after writing state.

## Consequences

Slow subscribers stalled API latency and partial network failures silently dropped webhook events. Replaced by the transactional event outbox pattern in ADR-0005.
