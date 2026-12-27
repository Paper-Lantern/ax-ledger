# Platform Architecture

## Overview

The Acme platform separates identity, rate control, and presentation across three repositories:

1. `platform-hub` — owns cross-service contracts, authentication policy, and outbound event guarantees.
2. `core-engine` — owns token-bucket throttling, replay-safe idempotency keys, and execution queues.
3. `web-app` — owns browser session handling, silent refresh UX, and design system tokens.

## Identity & Token Model

All external API calls present short-lived signed access tokens issued by the auth gateway. Rotating refresh tokens are stored in `HttpOnly; Secure; SameSite=Lax` cookies and exchanged via `/auth/refresh`. No server-side sticky session store is maintained in production.

## Outbound Event Delivery

Domain mutations write an event record inside the same database transaction as the state change (transactional outbox). A background dispatcher reads committed rows and delivers signed HTTP callbacks with exponential backoff and dead-letter inspection.
