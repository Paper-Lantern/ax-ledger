# Idempotency Keys (`idempotency_key`)

## Replay Protection

Mutating calls and outbound event consumers attach an `idempotency_key` header. The engine hashes `(tenant_id, idempotency_key, payload_sha256)` and caches the completed response record for 24 hours.

- Exact replay with identical body returns the cached response verbatim with `X-Idempotent-Replay: true`.
- Reusing the same key with a mismatched body hash fails with HTTP `409 Conflict`.

This pairs directly with `platform-hub` ADR-0005 at-least-once event outbox delivery.
