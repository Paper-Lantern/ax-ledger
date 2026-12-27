// Deterministic, zero-network 4-repo distributed platform fixture (~189 Markdown files, 47 concept cards)
// used by eval/scale-bench.mjs and test/scale-bench.test.mjs to stress-test retrieval, multi-hop ADR chains,
// noisy distractors, federation, privacy boundaries, and cold/warm latency.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const SUBSYSTEMS = [
  // forgemesh-platform (hub)
  {
    id: "mtls-spiffe-auth",
    repo: "forgemesh-platform",
    name: "SPIFFE mTLS Workload Identity",
    symbol: "spiffe_mtls_rotator",
    altSymbol: "WorkloadCertManager",
    ko: "워크로드 상호 인증",
    koSearch: "인증서 자동 교체",
    activeAdr: "ADR-0101",
    midAdr: "ADR-0051",
    oldAdr: "ADR-0001",
    legacyName: "Static API Key Auth",
    legacyTerm: "static bearer API keys",
    legacySymbol: "static_api_key_filter",
    summary: "Issues short-lived X.509 SVID certificates per workload identity and rotates mTLS material automatically every 4 hours without shared static secrets.",
    legacySummary: "Earlier deployments distributed long-lived shared bearer API keys in environment variables across services.",
    midSummary: "Intermediate release layered manual client TLS certificate bundles rotated quarterly via deployment tickets.",
    params: "svid_ttl=4h, grace_window=45m, trust_domain=mesh.internal, cipher=TLS_AES_256_GCM_SHA384",
    externalRef: { peer: "forgemesh-gateway", id: "sharded-rate-limit", path: "docs/specs/sharded-rate-limit.md" },
    keywords: ["mtls", "spiffe", "svid", "certificate rotation", "workload identity", "zero trust"],
    legacyKeywords: ["api key", "static bearer", "shared secret env"],
    paraphraseQ: "how do services prove identity during rotation without long-lived env secrets",
    antiQ: "static bearer API key environment variable authentication",
    multiHopQ: "current workload transport identity ADR after manual TLS bundles",
    noisyQ: "spiffe_mtls_rotator grace window certificate rotation spec",
    koQ: "워크로드 상호 인증서 자동 교체 방식",
  },
  {
    id: "raft-consensus",
    repo: "forgemesh-platform",
    name: "Pre-Vote Raft Leader Election",
    symbol: "raftPreVote",
    altSymbol: "lease_read_coordinator",
    ko: "래프트 리더 선출",
    koSearch: "합의 쿼럼 장애 조치",
    activeAdr: "ADR-0102",
    midAdr: "ADR-0052",
    oldAdr: "ADR-0002",
    legacyName: "Gossip Leader Ring",
    legacyTerm: "optimistic gossip ring election",
    legacySymbol: "gossip_ring_elect",
    summary: "Uses two-phase Pre-Vote checks and monotonic leader leases so partitioned followers never disrupt healthy quorum leaders with spurious term bumps.",
    legacySummary: "Legacy clusters relied on an eventually consistent gossip ring that produced split-brain writers during brief packet loss.",
    midSummary: "Intermediate consensus adopted vanilla Raft without Pre-Vote, causing election storms whenever isolated replicas reconnected.",
    params: "heartbeat_ms=150, election_timeout_ms=900..1500, lease_guard_ms=250, min_quorum=3",
    externalRef: { peer: "forgemesh-storage", id: "wal-compaction", path: "docs/specs/wal-compaction.md" },
    keywords: ["raft", "pre-vote", "leader lease", "split brain", "quorum election", "term storm"],
    legacyKeywords: ["gossip ring", "optimistic election", "vanilla raft"],
    paraphraseQ: "stop isolated replicas from triggering term storms and replacing healthy leaders",
    antiQ: "optimistic gossip ring leader election design",
    multiHopQ: "final consensus election ADR replacing vanilla Raft",
    noisyQ: "raftPreVote lease_guard_ms leader election specification",
    koQ: "래프트 리더 선출 합의 쿼럼",
  },
  {
    id: "multi-region-failover",
    repo: "forgemesh-platform",
    name: "Fenced Multi-Region Failover",
    symbol: "region_fence_token",
    altSymbol: "RegionalTrafficController",
    ko: "리전 장애 조치",
    koSearch: "다중 리전 전환",
    activeAdr: "ADR-0103",
    midAdr: null,
    oldAdr: "ADR-0003",
    legacyName: "Active-ActiveDNS Failover",
    legacyTerm: "uncoordinated DNS TTL failover",
    legacySymbol: "dns_ttl_switch",
    summary: "Promotes standby regions using monotonically increasing fencing tokens verified at storage writers before shifting BGP/anycast health weights.",
    legacySummary: "Previous runbooks flipped DNS records with low TTLs without storage write fencing, risking concurrent dual-region writes.",
    params: "fence_epoch_header=X-Mesh-Fence, probe_quorum=4, drain_window_s=30, max_rpo_s=5",
    externalRef: { peer: "forgemesh-storage", id: "snapshot-isolation", path: "docs/specs/snapshot-isolation.md" },
    keywords: ["failover", "fencing token", "multi-region", "anycast", "dual write", "dr"],
    legacyKeywords: ["dns failover", "low ttl switch", "active-active dns"],
    paraphraseQ: "prevent old primary region from accepting writes during regional switchover",
    antiQ: "uncoordinated DNS TTL regional failover playbook",
    multiHopQ: null,
    noisyQ: "region_fence_token drain_window_s failover contract",
    koQ: "다중 리전 장애 조치 펜싱 토큰",
  },
  {
    id: "schema-registry",
    repo: "forgemesh-platform",
    name: "Backward-Compatible Schema Gate",
    symbol: "schema_compat_gate",
    altSymbol: "ProtobufEvolutionChecker",
    ko: "스키마 호환성 검증",
    koSearch: "프로토버프 변경 검사",
    activeAdr: "ADR-0104",
    midAdr: null,
    oldAdr: "ADR-0004",
    legacyName: "Untyped JSON Envelope",
    legacyTerm: "unvalidated freeform JSON payload",
    legacySymbol: "freeform_json_codec",
    summary: "Validates every protobuf event contract in CI for backward and transitive compatibility, rejecting removed tags or narrowed integer widths.",
    legacySummary: "Earlier producers emitted schemaless JSON maps and relied on runtime defensive defaults inside consumers.",
    params: "mode=BACKWARD_TRANSITIVE, reserved_tag_check=true, max_nested_depth=8",
    externalRef: { peer: "forgemesh-sdk", id: "wasm-plugin-sandbox", path: "docs/specs/wasm-plugin-sandbox.md" },
    keywords: ["schema registry", "protobuf", "compatibility gate", "wire evolution", "reserved tags"],
    legacyKeywords: ["freeform json", "untyped payload", "schemaless envelope"],
    paraphraseQ: "catch breaking wire field removals before deploying event producers",
    antiQ: "unvalidated freeform JSON payload envelope",
    multiHopQ: null,
    noisyQ: "schema_compat_gate BACKWARD_TRANSITIVE policy spec",
    koQ: "스키마 호환성 검증 프로토버프 검사",
  },

  // forgemesh-storage
  {
    id: "wal-compaction",
    repo: "forgemesh-storage",
    name: "Tiered WAL Compaction",
    symbol: "compaction_watermark",
    altSymbol: "WriteAheadLog",
    ko: "로그 압축 워터마크",
    koSearch: "쓰기 전 로그 정리",
    activeAdr: "ADR-0105",
    midAdr: "ADR-0055",
    oldAdr: "ADR-0005",
    legacyName: "Blocking Full Checkpoint",
    legacyTerm: "stop-the-world nightly checkpoint",
    legacySymbol: "full_checkpoint_lock",
    summary: "Reclaims write-ahead log segments incrementally once replication and compaction watermarks confirm durability, capping disk amplification under steady write bursts.",
    legacySummary: "Legacy engines acquired a global mutex nightly to rewrite the entire state file in place, causing 20-minute stalls.",
    midSummary: "Intermediate compaction triggered aggressive background rewrites without I/O pacing, saturating NVMe queues during peak load.",
    params: "segment_mb=64, max_uncompacted_segments=24, io_budget_mbps=180, retention_hours=12",
    externalRef: { peer: "forgemesh-platform", id: "raft-consensus", path: "docs/specs/raft-consensus.md" },
    keywords: ["wal", "compaction", "watermark", "segment reclaim", "disk amplification", "nvme pacing"],
    legacyKeywords: ["full checkpoint", "stop-the-world lock", "nightly rewrite"],
    paraphraseQ: "reclaim disk segments safely without freezing incoming writes",
    antiQ: "stop-the-world nightly full checkpoint compaction",
    multiHopQ: "current WAL compaction ADR replacing unpaced background rewrites",
    noisyQ: "WriteAheadLog compaction_watermark io_budget spec",
    koQ: "로그 압축 워터마크 쓰기 전 로그",
  },
  {
    id: "cdc-outbox",
    repo: "forgemesh-storage",
    name: "Logical CDC Outbox Relay",
    symbol: "cdc_slot_lag",
    altSymbol: "OutboxRelayDaemon",
    ko: "변경 데이터 캡처 릴레이",
    koSearch: "아웃박스 이벤트 전송",
    activeAdr: "ADR-0106",
    midAdr: "ADR-0056",
    oldAdr: "ADR-0006",
    legacyName: "Dual-Write Trigger Queue",
    legacyTerm: "table polling cron dispatcher",
    legacySymbol: "poll_outbox_cron",
    summary: "Streams committed outbox mutations through logical replication slots with bounded slot lag alerts and idempotent consumer offsets.",
    legacySummary: "Previous workers ran SELECT ... FOR UPDATE polling loops every 500ms, adding hot-index bloat and lock contention.",
    midSummary: "Intermediate design dual-wrote to the broker inside database triggers, leaving orphan events after rolled-back transactions.",
    params: "slot_lag_warn_mb=512, slot_lag_drop_mb=4096, batch_rows=500, flush_ms=100",
    externalRef: { peer: "forgemesh-gateway", id: "webhook-delivery", path: "docs/specs/webhook-delivery.md" },
    keywords: ["cdc", "logical replication", "outbox relay", "slot lag", "mutation stream"],
    legacyKeywords: ["polling cron", "for update loop", "trigger dual write"],
    paraphraseQ: "emit committed table mutations downstream without hot SELECT polling",
    antiQ: "table polling cron dispatcher outbox worker",
    multiHopQ: "latest CDC outbox ADR superseding broker trigger dual writes",
    noisyQ: "cdc_slot_lag OutboxRelayDaemon replication slot spec",
    koQ: "변경 데이터 캡처 아웃박스 릴레이",
  },
  {
    id: "query-cost-planner",
    repo: "forgemesh-storage",
    name: "Adaptive Histogram Cost Planner",
    symbol: "cost_plan_cache",
    altSymbol: "CardinalityEstimator",
    ko: "실행 계획 비용 추정기",
    koSearch: "쿼리 최적화 캐시",
    activeAdr: "ADR-0107",
    midAdr: null,
    oldAdr: "ADR-0007",
    legacyName: "Static Rule-Only Planner",
    legacyTerm: "hardcoded join-order rule planner",
    legacySymbol: "static_rule_planner",
    summary: "Combines multi-column selectivity histograms with adaptive runtime feedback to prevent catastrophic nested-loop join regressions on skewed tenants.",
    legacySummary: "Older releases applied fixed join reordering heuristics oblivious to skewed tenant cardinalities.",
    params: "histogram_buckets=128, feedback_decay=0.85, plan_cache_entries=4096",
    externalRef: null,
    keywords: ["query planner", "histogram", "cardinality", "join order", "skewed tenant"],
    legacyKeywords: ["static rule planner", "hardcoded join order"],
    paraphraseQ: "why do skewed customer datasets avoid bad join orders now",
    antiQ: "hardcoded join-order static rule planner",
    multiHopQ: null,
    noisyQ: "cost_plan_cache histogram_buckets planner architecture",
    koQ: null,
  },
  {
    id: "snapshot-isolation",
    repo: "forgemesh-storage",
    name: "MVCC Read-View Snapshot Isolation",
    symbol: "mvcc_read_view",
    altSymbol: "WriteSkewDetector",
    ko: "스냅샷 격리 읽기 뷰",
    koSearch: "동시성 쓰기 왜곡 방지",
    activeAdr: "ADR-0108",
    midAdr: null,
    oldAdr: "ADR-0008",
    legacyName: "Coarse Table Read Lock",
    legacyTerm: "shared table lock isolation",
    legacySymbol: "table_read_lock",
    summary: "Assigns monotonic commit timestamps for lock-free snapshot reads and validates predicate conflict sets at commit to guard against write skew.",
    legacySummary: "Initial storage versions held shared table locks for analytical reads, blocking concurrent writers.",
    params: "gc_watermark_delay_s=60, conflict_window_s=300, max_tx_duration_s=45",
    externalRef: { peer: "forgemesh-platform", id: "multi-region-failover", path: "docs/specs/multi-region-failover.md" },
    keywords: ["mvcc", "snapshot isolation", "write skew", "read view", "commit timestamp"],
    legacyKeywords: ["table read lock", "shared lock isolation"],
    paraphraseQ: "keep analytical scans non-blocking while catching conflicting concurrent commits",
    antiQ: "shared table lock read isolation design",
    multiHopQ: null,
    noisyQ: "mvcc_read_view conflict_window_s snapshot spec",
    koQ: null,
  },

  // forgemesh-gateway
  {
    id: "sharded-rate-limit",
    repo: "forgemesh-gateway",
    name: "Sharded Token-Bucket Rate Limiter",
    symbol: "token_bucket_sharded",
    altSymbol: "AdaptiveQuotaGuard",
    ko: "샤딩 토큰 버킷 제한기",
    koSearch: "테넌트 요청량 제어",
    activeAdr: "ADR-0109",
    midAdr: null,
    oldAdr: "ADR-0009",
    legacyName: "Global Counter Fixed Window",
    legacyTerm: "single-node fixed-window counter",
    legacySymbol: "global_fixed_counter",
    summary: "Maintains local shard allowances reconciled via delta sync every 250ms, returning Retry-After headers without making a central counter a single bottleneck.",
    legacySummary: "Legacy gateways incremented one central key per request on a fixed 1-minute window, creating boundary spikes and Redis tail latency.",
    params: "shards=16, sync_interval_ms=250, burst_factor=1.5, fail_mode=soft_allow",
    externalRef: { peer: "forgemesh-platform", id: "mtls-spiffe-auth", path: "docs/specs/mtls-spiffe-auth.md" },
    keywords: ["rate limit", "token bucket", "sharded quota", "retry-after", "burst traffic"],
    legacyKeywords: ["fixed window counter", "global redis counter"],
    paraphraseQ: "enforce tenant traffic limits without hitting a single central counter on every call",
    antiQ: "single-node fixed-window global counter rate limiter",
    multiHopQ: null,
    noisyQ: "token_bucket_sharded sync_interval_ms quota spec",
    koQ: null,
  },
  {
    id: "webhook-delivery",
    repo: "forgemesh-gateway",
    name: "Signed Async Webhook Dispatcher",
    symbol: "grpc-keepalive",
    altSymbol: "WebhookSignerQueue",
    ko: "서명 비동기 웹훅 전송기",
    koSearch: "지터 재시도 데드레터",
    activeAdr: "ADR-0110",
    midAdr: null,
    oldAdr: "ADR-0010",
    legacyName: "Inline Blocking Callback",
    legacyTerm: "inline synchronous callback sender",
    legacySymbol: "inline_callback_post",
    summary: "Delivers HMAC-SHA256 signed webhooks asynchronously over pooled HTTP/2 and grpc-keepalive internal streams with capped jittered backoff and DLQ routing.",
    legacySummary: "Earlier API handlers posted webhooks inline before sending HTTP responses, exhausting worker pools when partner endpoints hung.",
    params: "max_attempts=8, base_backoff_ms=500, max_backoff_s=900, sig_header=X-Forge-Sig",
    externalRef: { peer: "forgemesh-storage", id: "cdc-outbox", path: "docs/specs/cdc-outbox.md" },
    keywords: ["webhook", "hmac", "dead letter queue", "jitter backoff", "grpc-keepalive"],
    legacyKeywords: ["inline callback", "synchronous webhook post"],
    paraphraseQ: "protect API latency when partner callback URLs stall or return 5xx",
    antiQ: "inline synchronous webhook callback sender",
    multiHopQ: null,
    noisyQ: "grpc-keepalive max_attempts webhook dispatcher spec",
    koQ: null,
  },
  {
    id: "otlp-telemetry",
    repo: "forgemesh-gateway",
    name: "Tail-Sampled OTLP Telemetry Pipeline",
    symbol: "otlp_batch_exporter",
    altSymbol: "TraceSamplingRouter",
    ko: "OTLP 텔레메트리 수집기",
    koSearch: "테일 샘플링 추적",
    activeAdr: "ADR-0111",
    midAdr: null,
    oldAdr: "ADR-0011",
    legacyName: "Unbounded Debug Trace Dump",
    legacyTerm: "100-percent synchronous span logging",
    legacySymbol: "sync_span_logger",
    summary: "Exports spans asynchronously via batched OTLP gRPC exporters and retains 100% of error or slow traces via tail sampling while dropping routine 200 noise.",
    legacySummary: "Legacy services flushed full debug span JSON synchronously to stdout, inflating disk I/O and starving collectors.",
    params: "batch_size=512, queue_limit=8192, slow_trace_ms=400, normal_sample_pct=2",
    externalRef: null,
    keywords: ["otlp", "telemetry", "tail sampling", "tracing", "span exporter"],
    legacyKeywords: ["sync span logging", "debug trace dump"],
    paraphraseQ: "keep all failing and high-latency request traces without flooding collectors",
    antiQ: "100-percent synchronous debug span logging",
    multiHopQ: null,
    noisyQ: "otlp_batch_exporter slow_trace_ms telemetry spec",
    koQ: null,
  },

  // forgemesh-sdk
  {
    id: "wasm-plugin-sandbox",
    repo: "forgemesh-sdk",
    name: "Fuel-Metered WASM Plugin Sandbox",
    symbol: "wasm_fuel_limit",
    altSymbol: "PluginHostRuntime",
    ko: "웹어셈블리 플러그인 샌드박스",
    koSearch: "연료 제한 격리 실행",
    activeAdr: "ADR-0112",
    midAdr: null,
    oldAdr: "ADR-0012",
    legacyName: "In-Process Native Dylib Loader",
    legacyTerm: "unsandboxed dlopen native plugins",
    legacySymbol: "native_dylib_loader",
    summary: "Runs customer extension hooks inside isolated WebAssembly instances capped by deterministic fuel metering, linear memory limits, and capability-gated host imports.",
    legacySummary: "Legacy SDKs called dlopen on tenant-compiled shared libraries inside the main process, letting runaway loops or panics crash hosts.",
    params: "fuel_budget=2500000, max_memory_mb=32, epoch_deadline_ms=15, net_access=deny",
    externalRef: { peer: "forgemesh-platform", id: "schema-registry", path: "docs/specs/schema-registry.md" },
    keywords: ["wasm", "sandbox", "fuel limit", "plugin isolation", "memory cap"],
    legacyKeywords: ["dlopen", "native dylib", "in-process plugin"],
    paraphraseQ: "execute third-party extension code safely so infinite loops cannot crash hosts",
    antiQ: "unsandboxed dlopen native dylib plugin loader",
    multiHopQ: null,
    noisyQ: "wasm_fuel_limit max_memory_mb sandbox specification",
    koQ: null,
  },
];

const EXTRA_CONCEPTS = [
  // 5 per repo = 20 supporting active concepts (total concepts = 12 active + 12 deprecated + 20 + 3 sdk = 47)
  { repo: "forgemesh-platform", id: "error-budget-policy", name: "SLO Error Budget Policy", meaning: "Freezes non-critical rollouts when 30-day availability burn exceeds 2% across core mesh routes.", where: ["docs/runbooks/mtls-spiffe-auth.md"] },
  { repo: "forgemesh-platform", id: "quorum-lease-guard", name: "Monotonic Quorum Lease", meaning: "Bounds follower clock skew assumptions so linearizable reads stay safe during transient partitions.", where: ["docs/runbooks/raft-consensus.md"] },
  { repo: "forgemesh-platform", id: "control-plane-cache", name: "Control Plane Snapshot Cache", meaning: "Caches signed routing tables in memory so gateways survive control-plane restarts.", where: ["docs/specs/multi-region-failover.md"] },
  { repo: "forgemesh-platform", id: "wire-tag-reservation", name: "Wire Tag Reservation Rule", meaning: "Requires tombstoned protobuf field numbers to stay in reserved blocks forever.", where: ["docs/runbooks/schema-registry.md"] },
  { repo: "forgemesh-platform", id: "audit-envelope-format", name: "Security Audit Envelope", meaning: "Standard JSON envelope attached to identity rotations, failovers, and policy overrides.", where: ["README.md"] },

  { repo: "forgemesh-storage", id: "buffer-pool-pinning", name: "Buffer Pool Page Pinning", meaning: "Tracks dirty page reference counts so checkpoints never evict pages mid-flush.", where: ["docs/runbooks/wal-compaction.md"] },
  { repo: "forgemesh-storage", id: "shard-rebalance-throttle", name: "Shard Rebalance Throttle", meaning: "Caps background tablet migration throughput to preserve foreground p99 latency.", where: ["docs/specs/wal-compaction.md"] },
  { repo: "forgemesh-storage", id: "replication-slot-alerting", name: "Replication Slot Lag Alert", meaning: "Pages on-call before retained WAL pushes primary volumes past 75% capacity.", where: ["docs/runbooks/cdc-outbox.md"] },
  { repo: "forgemesh-storage", id: "skew-feedback-loop", name: "Runtime Cardinality Feedback", meaning: "Feeds actual row counts back into the planner cache after severe misestimates.", where: ["docs/specs/query-cost-planner.md"] },
  { repo: "forgemesh-storage", id: "tx-gc-horizon", name: "MVCC GC Horizon", meaning: "Holds back obsolete row version cleanup until the oldest active snapshot closes.", where: ["docs/runbooks/snapshot-isolation.md"] },

  { repo: "forgemesh-gateway", id: "circuit-breaker-policy", name: "Downstream Circuit Breaker", meaning: "Trips half-open recovery probes after consecutive backend timeouts exceed threshold.", where: ["docs/runbooks/webhook-delivery.md"] },
  { repo: "forgemesh-gateway", id: "replay-nonce-window", name: "Webhook Replay Nonce Window", meaning: "Rejects signed webhook retries whose timestamp falls outside the 5-minute clock skew window.", where: ["docs/specs/webhook-delivery.md"] },
  { repo: "forgemesh-gateway", id: "adaptive-concurrency-cap", name: "Adaptive Concurrency Cap", meaning: "Adjusts inflight request queues dynamically using Little's Law latency gradients.", where: ["docs/runbooks/sharded-rate-limit.md"] },
  { repo: "forgemesh-gateway", id: "cardinality-tag-scrubber", name: "Metric Tag Cardinality Scrubber", meaning: "Drops unbounded user IDs and UUID path segments before OTLP metrics export.", where: ["docs/runbooks/otlp-telemetry.md"] },
  { repo: "forgemesh-gateway", id: "ingress-keepalive-tuning", name: "Ingress Keepalive Tuning", meaning: "Aligns HTTP/2 ping intervals with upstream load-balancer idle connection timeouts.", where: ["docs/guides/webhook-delivery-guide.md"] },

  { repo: "forgemesh-sdk", id: "sdk-retry-jitter", name: "Client Retry Jitter Helper", meaning: "Wraps idempotent RPC calls with capped full-jitter retry and Retry-After handling.", where: ["docs/guides/client-retries.md"] },
  { repo: "forgemesh-sdk", id: "sdk-capability-manifest", name: "Plugin Capability Manifest", meaning: "Declares allowed host callbacks and read-only storage scopes for WASM extensions.", where: ["docs/specs/wasm-plugin-sandbox.md"] },
  { repo: "forgemesh-sdk", id: "sdk-credential-hook", name: "SDK Workload Credential Hook", meaning: "Streams short-lived rotated client certificates into language-specific gRPC channels.", where: ["docs/guides/client-auth.md"] },
  { repo: "forgemesh-sdk", id: "sdk-trace-propagator", name: "W3C Trace Context Propagator", meaning: "Injects traceparent headers across HTTP, gRPC, and queued event boundaries.", where: ["docs/guides/client-telemetry.md"] },
  { repo: "forgemesh-sdk", id: "sdk-memory-pool", name: "Linear Memory Arena Pool", meaning: "Reuses pre-allocated WASM linear memory arenas to minimize cold-start overhead.", where: ["docs/runbooks/wasm-plugin-sandbox.md"] },
  { repo: "forgemesh-sdk", id: "sdk-codec-shim", name: "SDK Protobuf Evolution Shim", meaning: "Validates unknown enum values gracefully during rolling server upgrades.", where: ["docs/guides/client-auth.md"] },
  { repo: "forgemesh-sdk", id: "sdk-webhook-verifier", name: "SDK Webhook HMAC Verifier", meaning: "Verifies constant-time HMAC-SHA256 signatures and enforces replay window checks.", where: ["docs/guides/client-retries.md"] },
  { repo: "forgemesh-sdk", id: "sdk-telemetry-buffer", name: "SDK Telemetry Ring Buffer", meaning: "Bounds client-side span buffering so stalled exporters drop samples instead of OOMing apps.", where: ["docs/guides/client-telemetry.md"] },
];

const REPOS = [
  "forgemesh-platform",
  "forgemesh-storage",
  "forgemesh-gateway",
  "forgemesh-sdk",
];

function writeDoc(repoDir, rel, content) {
  const full = path.join(repoDir, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function fillerParagraph(seed, topic, symbol) {
  return [
    `Operational trace note ${seed}: telemetry dashboards for ${topic} observe steady-state p50, p95, and p99 latency envelopes across staging, canary, and production regions.`,
    `Engineers reviewing ${symbol} check queue depth, bounded memory allocations, backpressure signals, socket reuse, and structured error counters before promoting rollout waves.`,
    `Runbook rehearsals confirm that health probes remain deterministic when downstream clusters experience packet reordering, slow disks, or temporary control-plane unavailability.`,
    `Capacity models budget headroom for 2.5x diurnal spikes, graceful drain cycles, and rolling restarts while keeping cold-start initialization bounded and observable.`,
  ].join(" ");
}

function buildActiveAdr(s) {
  const supersededList = s.midAdr ? [s.midAdr, s.oldAdr] : [s.oldAdr];
  return `---
id: ${s.activeAdr}
status: Accepted
supersedes: ${supersededList.join(", ")}
date: 2026-09-14
---
# ${s.activeAdr}: ${s.name}

## Status

Accepted. Supersedes ${supersededList.join(" and ")}.

## Context

Production traffic exposed recurring reliability regressions under the earlier ${s.legacyTerm} approach (${s.legacySymbol}). Teams needed deterministic behavior around ${s.keywords.join(", ")} using the canonical contract centered on \`${s.symbol}\` and \`${s.altSymbol}\`.

## Decision

Adopt **${s.name}** (\`${s.symbol}\`) as the sole supported implementation across \`${s.repo}\`.

- Core mechanism: ${s.summary}
- Runtime parameters: \`${s.params}\`
- Canonical implementation symbol: \`${s.symbol}\` (\`${s.altSymbol}\`)

${fillerParagraph(s.activeAdr, s.name, s.symbol)}

## Consequences

- Eliminates the failure modes recorded in ${supersededList.join(", ")}.
- Requires automated alert coverage and staging soak tests whenever \`${s.params.split(",")[0]}\` changes.
- Legacy references to \`${s.legacySymbol}\` remain strictly historical and are not resurrected in new PRs.
`;
}

function buildMidAdr(s) {
  return `---
id: ${s.midAdr}
status: Superseded by ${s.activeAdr}
supersedes: ${s.oldAdr}
date: 2025-11-02
---
# ${s.midAdr}: Intermediate ${s.name} (Superseded)

## Status

Superseded by ${s.activeAdr}. Originally superseded ${s.oldAdr}.

## Context

An intermediate step replaced ${s.legacyTerm} (\`${s.legacySymbol}\`) while still sharing ${s.keywords.slice(0, 3).join(", ")} terminology with ${s.activeAdr}.

## Historical Decision

${s.midSummary}

${fillerParagraph(s.midAdr, s.name, s.symbol)}

## Why It Was Superseded

Replaced by ${s.activeAdr} (${s.name}) to eliminate operational fragility during peak traffic and rolling maintenance.
`;
}

function buildOldAdr(s) {
  const nextAdr = s.midAdr ?? s.activeAdr;
  return `---
id: ${s.oldAdr}
status: Superseded by ${nextAdr}
date: 2024-06-18
---
# ${s.oldAdr}: ${s.legacyName} (Superseded)

## Status

Superseded by ${nextAdr}. Final replacement is ${s.activeAdr}.

## Context

Early prototype for ${s.keywords.join(", ")} using ${s.legacyTerm} (\`${s.legacySymbol}\`).

## Historical Decision

${s.legacySummary}

${fillerParagraph(s.oldAdr, s.legacyName, s.legacySymbol)}

## Replacement

Do not use \`${s.legacySymbol}\` in new code. Follow ${s.activeAdr} (${s.name}, \`${s.symbol}\`).
`;
}

function buildSpec(s) {
  return `# ${s.name} — Specification

## Overview

${s.summary}

Canonical code entry points: \`${s.symbol}\`, \`${s.altSymbol}\`.
Decision record: \`${s.activeAdr}\`.
Localized keywords: ${s.ko}, ${s.koSearch}.

## Configuration Contract

| Parameter | Default / Value | Notes |
|---|---|---|
${s.params.split(",").map((kv) => {
    const [k, v] = kv.trim().split("=");
    return `| \`${k}\` | \`${v}\` | Validated on startup and hot reload |`;
  }).join("\n")}

## Invariants & Failure Handling

1. All transitions emit structured metrics tagged by subsystem (\`${s.id}\`) and repository (\`${s.repo}\`).
2. Error paths fail deterministically rather than falling back to retired \`${s.legacySymbol}\` behavior.
3. Cross-service callers rely on the bounded parameters documented above.

${fillerParagraph(`${s.id}-spec-1`, s.name, s.symbol)}

${fillerParagraph(`${s.id}-spec-2`, s.name, s.altSymbol)}
`;
}

function buildRunbook(s) {
  return `# Runbook — ${s.name}

## Pre-Flight Checks

- Confirm \`${s.activeAdr}\` configuration flags match the production manifest.
- Inspect dashboards for \`${s.symbol}\` saturation, error ratio, and tail latency.
- Verify recent deployments did not reintroduce \`${s.legacySymbol}\`.

## Incident Triage

1. Capture current parameter snapshot: \`${s.params}\`.
2. Compare canary versus baseline metrics across all active availability zones.
3. Escalate immediately if error budget burn exceeds threshold for 10 consecutive minutes.

${fillerParagraph(`${s.id}-rb-1`, s.name, s.symbol)}

${fillerParagraph(`${s.id}-rb-2`, s.name, s.altSymbol)}
`;
}

function buildGuide(s) {
  return `# Integration Guide — ${s.name}

## Quick Integration

Consumers interacting with \`${s.id}\` bind against \`${s.symbol}\` and follow \`${s.activeAdr}\`.

## Checklist

- Read \`docs/specs/${s.id}.md\` for parameter bounds.
- Exercise timeout, cancellation, and restart recovery tests in CI.
- Keep metrics aligned with ${s.keywords.slice(0, 4).join(", ")}.

${fillerParagraph(`${s.id}-guide-1`, s.name, s.symbol)}
`;
}

function buildLegacyDoc(s) {
  return `---
status: Deprecated
superseded-by: ${s.activeAdr}
---
# Legacy Design — ${s.legacyName}

> Deprecated. Replaced by ${s.activeAdr} (${s.name}).

## Former Architecture

${s.legacySummary}

Keywords historically associated with this document: ${s.legacyKeywords.join(", ")}, ${s.keywords.slice(0, 3).join(", ")}, \`${s.legacySymbol}\`.

${fillerParagraph(`${s.id}-legacy-1`, s.legacyName, s.legacySymbol)}
`;
}

function buildDistractors(repo, repoSubs) {
  const files = {};
  // 7 release changelogs mentioning subsystem names repeatedly
  for (let i = 1; i <= 7; i++) {
    const mentions = repoSubs.map((s) =>
      `- Patch 2.${i}.${(i % 4) + 1}: refined ${s.symbol} logging, ${s.keywords[0]} metrics, and ${s.legacySymbol} removal audit notes for ${s.name} (${s.activeAdr}).`
    ).join("\n");
    files[`docs/changelogs/v2.${i}.md`] = `# Release Notes v2.${i} — ${repo}

## Summary

Routine maintenance release touching instrumentation, dependency hygiene, and alert thresholds across ${repo}.

## Highlights

${mentions}
${repoSubs.map((s) => fillerParagraph(`cl-${repo}-${i}-${s.id}`, s.keywords[0], s.symbol)).join("\n\n")}
`;
  }
  // 7 incident postmortems referencing noisy terms heavily
  for (let i = 1; i <= 7; i++) {
    const s = repoSubs[(i - 1) % repoSubs.length];
    files[`docs/incidents/INC-2026-${String(i).padStart(2, "0")}.md`] = `# Incident Postmortem INC-2026-${String(i).padStart(2, "0")}

## Impact

Brief elevated latency alert in staging cluster referencing ${s.symbol}, ${s.altSymbol}, ${s.keywords.join(", ")}, and ${s.ko}.

## Root Cause

Synthetic load generator misconfigured retry concurrency against a canary shard. No production design change to ${s.activeAdr} was required.

## Follow-Up Actions

- Tune load test profiles for ${s.keywords.slice(0, 3).join(", ")}.
- Add panel comparing ${s.symbol} queue depth against canary baseline.
- Review historical alert annotations referencing ${s.legacyName}.

${fillerParagraph(`inc-${repo}-${i}-a`, s.keywords[0], s.symbol)}

${fillerParagraph(`inc-${repo}-${i}-b`, s.keywords[1] ?? s.name, s.altSymbol)}
`;
  }
  // 6 migration notes
  for (let i = 1; i <= 6; i++) {
    const s = repoSubs[(i - 1) % repoSubs.length];
    files[`docs/migrations/mig-${String(i).padStart(2, "0")}.md`] = `# Migration Note ${i} — ${repo} (${s.id})

## Scope

Tracks cleanup ticket ${100 + i} for removing old dashboards and staging flags left behind after adopting ${s.activeAdr}.

## Steps Completed

- Archived Grafana rows querying \`${s.legacySymbol}\`.
- Updated smoke tests to validate \`${s.symbol}\` metrics only.
- Left ${s.params.split(",")[0]} unchanged for compatibility.

${fillerParagraph(`mig-${repo}-${i}`, s.keywords[0], s.symbol)}
`;
  }
  // 6 troubleshooting FAQs
  for (let i = 1; i <= 6; i++) {
    const s = repoSubs[(i - 1) % repoSubs.length];
    files[`docs/faq/faq-${String(i).padStart(2, "0")}.md`] = `# Troubleshooting FAQ ${i} — ${repo}

## Why does ${s.symbol} emit debug counters during staging soak?

Staging enables verbose histogram buckets for ${s.keywords.slice(0, 3).join(", ")} checks. Production uses sampled dashboards while honoring \`${s.params.split(",")[0]}\`.

## Where should new contributors start?

Review the canonical spec in \`docs/specs/${s.id}.md\` and decision \`${s.activeAdr}\` rather than archived tickets discussing ${s.legacyTerm}.

${fillerParagraph(`faq-${repo}-${i}`, s.name, s.symbol)}
`;
  }
  return files;
}

export function materializeScaleWorkspace(baseDir) {
  const rootDir = path.resolve(baseDir);
  let totalFiles = 0;
  let totalCards = 0;

  for (const repo of REPOS) {
    const repoDir = path.join(rootDir, repo);
    const repoSubs = SUBSYSTEMS.filter((s) => s.repo === repo);

    // Top-level README & AGENTS
    writeDoc(repoDir, "README.md", `# ${repo}\n\nComponent of the Forgemesh distributed platform fixture. Owns ${repoSubs.map((s) => s.name).join(", ")}.\n\n${fillerParagraph(`${repo}-readme`, repo, repo.replace(/-/g, "_"))}\n`);
    writeDoc(repoDir, "AGENTS.md", `# ${repo} Notes\n\nPrimary specs live in \`docs/specs/\`, ADRs in \`docs/decisions/\`, runbooks in \`docs/runbooks/\`, and concept cards in \`ontology/concepts/\`.\n`);
    totalFiles += 2;

    if (repo === "forgemesh-sdk") {
      for (const guide of [
        ["docs/guides/client-retries.md", "# SDK Client Retries\n\nUses `sdk-retry-jitter` and `sdk-webhook-verifier` to honor `Retry-After` headers and verify HMAC-SHA256 webhook signatures.\n"],
        ["docs/guides/client-auth.md", "# SDK Client Auth\n\nIntegrates with rotated mTLS certificates via `sdk-credential-hook` and protobuf compatibility via `sdk-codec-shim`.\n"],
        ["docs/guides/client-telemetry.md", "# SDK Client Telemetry\n\nPropagates W3C `traceparent` headers and buffers spans inside a bounded ring buffer before OTLP export.\n"],
      ]) {
        writeDoc(repoDir, guide[0], `${guide[1]}\n${fillerParagraph(guide[0], repo, "forgemesh_sdk")}\n`);
        totalFiles++;
      }
    }

    if (repo === "forgemesh-gateway") {
      writeDoc(repoDir, "internal-notes/canary.md", "# Internal Launch Draft\n\nConfidential canary marker: SCALE_PRIVACY_CANARY_TOKEN. Do not expose across peer federation boundaries.\n");
      totalFiles++;
    }

    const cards = [];
    for (const s of repoSubs) {
      writeDoc(repoDir, `docs/decisions/${s.activeAdr}-${s.id}.md`, buildActiveAdr(s));
      totalFiles++;
      if (s.midAdr) {
        writeDoc(repoDir, `docs/decisions/${s.midAdr}-${s.id}-mid.md`, buildMidAdr(s));
        totalFiles++;
      }
      writeDoc(repoDir, `docs/decisions/${s.oldAdr}-${s.id}-legacy.md`, buildOldAdr(s));
      totalFiles++;
      writeDoc(repoDir, `docs/specs/${s.id}.md`, buildSpec(s));
      writeDoc(repoDir, `docs/runbooks/${s.id}.md`, buildRunbook(s));
      writeDoc(repoDir, `docs/guides/${s.id}-guide.md`, buildGuide(s));
      writeDoc(repoDir, `docs/legacy/${s.id}-legacy.md`, buildLegacyDoc(s));
      totalFiles += 4;

      cards.push({
        id: s.id,
        name: s.name,
        aka: [s.symbol, s.altSymbol, s.ko, s.koSearch],
        search: [...s.keywords, s.activeAdr],
        kind: "architecture",
        status: "active",
        meaning: s.summary,
        where: [`docs/decisions/${s.activeAdr}-${s.id}.md`, `docs/specs/${s.id}.md`, `docs/runbooks/${s.id}.md`],
        related: [],
        ...(s.externalRef ? { external_refs: [s.externalRef] } : {}),
      });
      cards.push({
        id: `legacy-${s.id}`,
        name: s.legacyName,
        aka: [s.legacySymbol],
        search: [...s.legacyKeywords, s.oldAdr, ...(s.midAdr ? [s.midAdr] : [])],
        kind: "architecture",
        status: {
          value: "deprecated",
          from: s.activeAdr,
          replaced_by: [s.id],
          instead: `Replaced by ${s.name} (${s.activeAdr}).`,
        },
        meaning: s.legacySummary,
        where: [`docs/decisions/${s.oldAdr}-${s.id}-legacy.md`, `docs/legacy/${s.id}-legacy.md`],
        related: [],
      });
    }

    for (const ex of EXTRA_CONCEPTS.filter((c) => c.repo === repo)) {
      cards.push({
        id: ex.id,
        name: ex.name,
        kind: "policy",
        status: "active",
        meaning: ex.meaning,
        where: ex.where,
        related: [],
      });
    }

    // Write distractors
    const distractors = buildDistractors(repo, repoSubs);
    for (const [rel, body] of Object.entries(distractors)) {
      writeDoc(repoDir, rel, body);
      totalFiles++;
    }

    // Write ontology cards
    writeDoc(repoDir, "ontology/concepts/core.json", JSON.stringify(cards, null, 2));
    totalCards += cards.length;

    // Peer wiring: forgemesh-platform is the hub
    const peers = repo === "forgemesh-platform"
      ? [
          { name: "forgemesh-storage", path: "../forgemesh-storage", kinds: ["concept", "doc"] },
          { name: "forgemesh-gateway", path: "../forgemesh-gateway", kinds: ["concept", "doc"], note: "Excludes internal-notes (kind: private)" },
          { name: "forgemesh-sdk", path: "../forgemesh-sdk", kinds: ["concept", "doc"] },
        ]
      : [
          { name: "forgemesh-platform", path: "../forgemesh-platform", hub: true, kinds: ["concept", "doc"] },
        ];

    const searchSources = [
      { kind: "doc", paths: ["README.md", "AGENTS.md"], authority: 1.05 },
      { kind: "doc", dir: "docs/specs", recursive: true, authority: 1.25 },
      { kind: "doc", dir: "docs/runbooks", recursive: true, authority: 1.1 },
      { kind: "doc", dir: "docs/guides", recursive: true, authority: 1.05 },
      { kind: "doc", dir: "docs/decisions", recursive: true, authority: 1.2 },
      { kind: "doc", dir: "docs/legacy", recursive: true, authority: 0.7 },
      { kind: "doc", dir: "docs/changelogs", recursive: true, authority: 0.8 },
      { kind: "doc", dir: "docs/incidents", recursive: true, authority: 0.8 },
      { kind: "doc", dir: "docs/migrations", recursive: true, authority: 0.8 },
      { kind: "doc", dir: "docs/faq", recursive: true, authority: 0.8 },
    ];
    if (repo === "forgemesh-gateway") {
      searchSources.push({ kind: "private", dir: "internal-notes", recursive: true, authority: 0.9 });
    }

    const manifest = {
      name: repo,
      meaning: `Forgemesh scale benchmark repository (${repo}).`,
      concepts_dir: "ontology/concepts",
      required_fields: ["id", "name", "meaning"],
      path_fields: ["where"],
      edge_fields: ["related", "part_of", "guards"],
      require_path: true,
      ...(repo === "forgemesh-gateway" ? { private_kinds: ["private"] } : {}),
      search_sources: searchSources,
      adr_dirs: ["docs/decisions"],
      outside_search: [{ dir: "ontology", why: "Concept cards are indexed directly" }],
      peers,
    };
    writeDoc(repoDir, "ontology/ax.json", JSON.stringify(manifest, null, 2));
  }

  // 60 benchmark queries across 7 categories
  const expectOf = (s) => [
    `ontology/concepts/core.json#${s.name}`,
    `docs/decisions/${s.activeAdr}-${s.id}.md`,
    `docs/specs/${s.id}.md`,
  ];
  const avoidOf = (s) => [
    `docs/decisions/${s.oldAdr}-${s.id}-legacy.md`,
    ...(s.midAdr ? [`docs/decisions/${s.midAdr}-${s.id}-mid.md`] : []),
    `docs/legacy/${s.id}-legacy.md`,
    `ontology/concepts/core.json#${s.legacyName}`,
  ];

  const cases = [];
  // 1. direct (10)
  SUBSYSTEMS.slice(0, 10).forEach((s, i) => {
    cases.push({ id: `sd${String(i + 1).padStart(2, "0")}`, category: "direct", repo: s.repo, q: i % 2 === 0 ? s.symbol : s.altSymbol, expect: expectOf(s) });
  });
  // 2. paraphrase (10) — includes 2 intentionally hard lexical-gap queries for honest reporting
  SUBSYSTEMS.slice(0, 8).forEach((s, i) => {
    cases.push({ id: `sp${String(i + 1).padStart(2, "0")}`, category: "paraphrase", repo: s.repo, q: s.paraphraseQ, expect: expectOf(s), avoid: avoidOf(s) });
  });
  // 2 genuinely hard paraphrase queries (low keyword overlap with curated aliases)
  cases.push({ id: "sp09", category: "paraphrase", repo: "forgemesh-gateway", q: "mitigate thundering herd bursts across edge clusters cleanly", expect: expectOf(SUBSYSTEMS[8]) });
  cases.push({ id: "sp10", category: "paraphrase", repo: "forgemesh-sdk", q: "stop runaway customer scripts from exhausting heap memory", expect: expectOf(SUBSYSTEMS[11]) });

  // 3. anti-resurrection (10)
  SUBSYSTEMS.slice(0, 10).forEach((s, i) => {
    cases.push({ id: `sa${String(i + 1).padStart(2, "0")}`, category: "anti-resurrection", repo: s.repo, q: s.antiQ, expect: expectOf(s), avoid: avoidOf(s) });
  });

  // 4. multi-hop-adr (8) — 4 subsystems have 2-hop chains ADR-000x -> ADR-005x -> ADR-010x (2 queries each)
  SUBSYSTEMS.filter((s) => s.midAdr).forEach((s, i) => {
    cases.push({ id: `sm${String(i * 2 + 1).padStart(2, "0")}`, category: "multi-hop-adr", repo: s.repo, q: s.multiHopQ, expect: expectOf(s), avoid: avoidOf(s) });
    cases.push({ id: `sm${String(i * 2 + 2).padStart(2, "0")}`, category: "multi-hop-adr", repo: s.repo, q: `${s.activeAdr} ${s.keywords[0]} ${s.keywords[1]}`, expect: [`docs/decisions/${s.activeAdr}-${s.id}.md`], avoid: avoidOf(s) });
  });

  // 5. noisy-distractor (10) — terms heavily repeated in changelogs, postmortems, migrations, FAQs
  SUBSYSTEMS.slice(0, 10).forEach((s, i) => {
    cases.push({ id: `sn${String(i + 1).padStart(2, "0")}`, category: "noisy-distractor", repo: s.repo, q: s.noisyQ, expect: expectOf(s), avoid: avoidOf(s) });
  });

  // 6. multilingual (6)
  SUBSYSTEMS.filter((s) => s.koQ).forEach((s, i) => {
    cases.push({ id: `sk${String(i + 1).padStart(2, "0")}`, category: "multilingual", repo: s.repo, q: s.koQ, expect: expectOf(s) });
  });

  // 7. federated (6) — 1-hop and 2-hop via hub forgemesh-platform
  const fedDefs = [
    ["forgemesh-sdk", "spiffe_mtls_rotator SVID rotation", SUBSYSTEMS[0]],
    ["forgemesh-sdk", "token_bucket_sharded Retry-After", SUBSYSTEMS[8]],
    ["forgemesh-sdk", "cdc_slot_lag OutboxRelayDaemon", SUBSYSTEMS[5]],
    ["forgemesh-storage", "grpc-keepalive webhook dispatcher", SUBSYSTEMS[9]],
    ["forgemesh-storage", "wasm_fuel_limit plugin sandbox", SUBSYSTEMS[11]],
    ["forgemesh-gateway", "compaction_watermark WriteAheadLog", SUBSYSTEMS[4]],
  ];
  fedDefs.forEach(([repo, q, target], i) => {
    cases.push({ id: `sf${String(i + 1).padStart(2, "0")}`, category: "federated", repo, q, expect: expectOf(target) });
  });

  return {
    rootDir,
    repos: REPOS,
    stats: { repos: REPOS.length, markdownFiles: totalFiles, concepts: totalCards, subsystems: SUBSYSTEMS.length },
    suite: { name: "forgemesh 4-repo scale benchmark", version: 1, cases },
  };
}
