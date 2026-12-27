---
id: ADR-0005
status: Accepted
supersedes: ADR-0002
---
# ADR-0005: Transactional Event Outbox

## Status

Accepted. Supersedes ADR-0002.

## Decision

Persist outbound events in an `outbox_events` table within the same ACID transaction as the primary domain mutation. An asynchronous dispatcher polls uncommitted entries, delivers HMAC-signed payloads at least once, and moves repeated failures to the dead-letter queue for replay.

## Consequences

API latency is decoupled from slow subscribers, and events are never silently dropped on crashes or restarts. Downstream consumers handle duplicate deliveries using idempotency keys from `core-engine`.
