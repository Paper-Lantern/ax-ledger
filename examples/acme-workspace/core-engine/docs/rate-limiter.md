# Rate Limiter (`tokenBucketLimiter`)

## Algorithm

Incoming requests consume capacity from a per-tenant `tokenBucketLimiter` backed by monotonic timestamps inside the worker process and periodic shard sync.

- Default burst: 120 requests
- Sustained refill: 40 requests / second
- Excess traffic receives HTTP `429 Too Many Requests` with a `Retry-After` header calculated from remaining deficit.

## Why Not Fixed Windows

Fixed 1-minute counters allowed 2× boundary bursts at minute transitions. Token buckets smooth traffic without denying legitimate short spikes.
