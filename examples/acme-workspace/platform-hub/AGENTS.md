# AGENTS.md — platform-hub

This repository coordinates API contracts, authentication decisions, and cross-service event delivery across the Acme workspace.

## Workspace Layout

- Platform hub (architecture & ADRs): `.`
- Rate limiting & idempotency engine: `../core-engine`
- Web frontend & design tokens: `../web-app`

## Context Lookup

Concept cards, active/superseded ADRs, and cross-repo links live in `ontology/ax.json` and `docs/decisions/`.
Available pull commands: `ax search "<query>" --with-peers`, `ax brief "<task>" --with-peers`, `ax graph`, `ax check`.
