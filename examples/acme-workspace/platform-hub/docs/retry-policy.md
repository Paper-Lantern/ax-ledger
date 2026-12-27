# Retry & Backoff Policy

## Jittered Exponential Backoff

Background dispatchers retry transient 5xx and timeout failures using capped exponential backoff with full jitter:

- Base delay: 500 ms
- Cap: 60 s
- Max attempts: 8 before moving the payload to the dead-letter queue (`dlq_events`).

Permanent 4xx errors (except 408 and 429) stop retrying immediately to avoid wasting delivery quota.
