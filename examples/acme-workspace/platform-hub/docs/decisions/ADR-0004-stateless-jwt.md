---
id: ADR-0004
status: Accepted
supersedes: ADR-0001
---
# ADR-0004: Stateless Signed JWT Access Tokens

## Status

Accepted. Supersedes ADR-0001.

## Decision

Authenticate API requests using short-lived EdDSA-signed JWT access tokens (15-minute TTL) verified locally at edge nodes without querying a central session store. Rotate refresh tokens per use and revoke compromised families via a lightweight revocation bloom filter.

## Consequences

Horizontal scaling across regions no longer depends on Redis availability. Any new endpoint verifies identity strictly from signed claims and scopes.
