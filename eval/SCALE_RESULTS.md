# Scale Benchmark Results — Forgemesh 4-Repo Fixture

Re-run: `node eval/scale-bench.mjs` (zero network calls, deterministic, Node 18+ stdlib only).

## Corpus Profile

| Metric | Value |
|---|---:|
| Repositories | 4 (1 hub + 3 satellites) |
| Markdown files | 192 |
| Concept cards | 47 |
| Indexed items (cards + sections) | 543 (~136 per repo) |
| Always-on instruction files (`AGENTS.md` / `CLAUDE.md`) | 164 tok |
| Estimated total Markdown corpus (reference only) | 82,195 tok |
| `checkRepo` integrity | 0 problems, 0 warnings |

## Local Retrieval & Anti-Resurrection Ablation (54 queries)

| Method | R@1 | R@3 | R@5 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| grep baseline (docs, word-boundary) | 0.667 | 0.889 | 0.944 | 0.773 | 26 |
| BM25 only (0 cards, no lifecycle) | 0.481 | 0.852 | 0.944 | 0.657 | 23 |
| ax zero-config (0 cards, lifecycle ON) | 1 | 1 | 1 | 1 | 0 |
| ax + cards (no syn, lifecycle ON) | 0.981 | 1 | 1 | 0.991 | 0 |
| ax + cards + clique syn (lifecycle ON) | 0.907 | 1 | 1 | 0.954 | 0 |
| ax (full, section) | 0.944 | 1 | 1 | 0.972 | 0 |
| ax (full, file) | 0.944 | 1 | 1 | 0.972 | 0 |

### Per-Category Breakdown — `ax (full, section)`

| Category | Cases | R@1 | R@3 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| direct | 10 | 1.000 | 1.000 | 1.000 | 0 |
| paraphrase | 10 | 0.900 | 1.000 | 0.950 | 0 |
| anti-resurrection | 10 | 1.000 | 1.000 | 1.000 | 0 |
| multi-hop-adr | 8 | 0.750 | 1.000 | 0.875 | 0 |
| noisy-distractor | 10 | 1.000 | 1.000 | 1.000 | 0 |
| multilingual | 6 | 1.000 | 1.000 | 1.000 | 0 |

## Cross-Repo Federation (6 queries, 1-hop & 2-hop via hub)

| Metric | Value |
|---|---|
| Federated R@1 | 1 |
| Federated R@3 | 1 |
| Federated MRR | 1 |
| Verified `openPath` on disk | 59 / 59 (0 missing) |
| Privacy canary leaks (owner `private_kinds` + peer `kinds`) | 0 |

## Latency & Context Footprint

| Metric | Value |
|---|---:|
| Cold index build (all 4 repos, writes cache) | 103 ms |
| Warm cached index load (all 4 repos) | 14.5 ms |
| Per-repo local query latency (p50 / p95 over ~136 items/repo) | 29.08 ms / 37.47 ms |
| `ax brief --with-peers` latency (budget 2800 chars) | 223 ms |
| Single `ax brief --with-peers` output (before opening files) | 135 tok (vs 164 always-on tok) |

*Note:* Agents typically open 1–2 files referenced by `openPath` after pulling a brief, so real task token cost is brief + opened sections rather than the brief alone.

## Cases Outside Top 3 or Triggering a Trap

- None (all local cases ranked in top 3 with 0 traps).

## Actual R@1 Misses (Ranked > 1) — `ax (full, section)`

- sp04 (paraphrase) "catch breaking wire field removals before deploying event producers": rank=2 · top=ontology/concepts/core.json · Concept: Wire Tag Reservation Rule
- sm04 (multi-hop-adr) "ADR-0102 raft pre-vote": rank=2 · top=ontology/concepts/core.json · Concept: Pre-Vote Raft Leader Election
- sm08 (multi-hop-adr) "ADR-0106 cdc logical replication": rank=2 · top=ontology/concepts/core.json · Concept: Logical CDC Outbox Relay

## What This Does and Does Not Show

- **Does show:** Even across 192 Markdown files (543 indexed items across 4 repos) saturated with changelogs, incident postmortems, migration notes, FAQs, and 2-hop ADR supersede chains, zero-config lifecycle filtering alone removes anti-resurrection traps with 14.5 ms warm loads and 29.08 ms / 37.47 ms (p50 / p95) per-repo query latency. Isolating 0-card, no-synonym, clique-synonym, and full modes makes each layer's marginal lift explicit rather than hiding whether cards or synonyms helped.
- **Does not show:** The Forgemesh workspace is deterministically generated to stress-test scale, noisy distractors, multi-hop supersede chains, and cross-repo privacy filters. Unstructured real-world prose with zero shared vocabulary or aliases is not solved by lexical BM25; for pure semantic recall over messy docs, local hybrid tools such as `qmd` (SQLite FTS5 + local GGUF embeddings + reranker) are a better fit.
- **Latency scope:** Local queries run against each query's owning repo (~136 items on average, not the full 4-repo sum). `ax brief --with-peers` queries all reachable peers in-process.
