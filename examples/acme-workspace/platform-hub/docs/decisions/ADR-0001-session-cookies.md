---
id: ADR-0001
status: Superseded by ADR-0004
---
# ADR-0001: Server-Side Session Cookies

## Status

Superseded by ADR-0004.

## Context

Early prototypes stored user login state in a central Redis hash keyed by an opaque `sid` cookie. Every API request queried Redis before routing.

## Consequences

This session cookie design coupled regional deployments to a single Redis cluster and caused authentication outages during failover. It was replaced by stateless signed JWT access tokens in ADR-0004.
