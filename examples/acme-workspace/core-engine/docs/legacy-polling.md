---
status: Deprecated
---
# Legacy Polling Worker (`legacyPoller`)

## Status

Deprecated. Replaced by transactional event outbox dispatching (`platform-hub` ADR-0005).

## Historical Notes

Early builds ran a busy-wait loop scanning job tables every 200 ms. Keep this document only for incident postmortem reference; do not reintroduce polling loops for outbound notifications.
