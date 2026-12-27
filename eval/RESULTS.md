# Benchmark Results — `examples/acme-workspace`

Re-run: `node eval/run.mjs` (zero network calls, deterministic, Node 18+ stdlib only).

## Local Retrieval & Anti-Resurrection Ablation (28 queries)

| Method | R@1 | R@3 | R@5 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| grep baseline (docs, word-boundary) | 0.607 | 0.714 | 0.714 | 0.661 | 10 |
| BM25 only (0 cards, no lifecycle) | 0.5 | 0.714 | 0.714 | 0.605 | 8 |
| ax zero-config (0 cards, lifecycle ON) | 0.786 | 0.786 | 0.786 | 0.786 | 0 |
| ax + cards (no syn, lifecycle ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| ax + cards + clique syn (lifecycle ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| ax (full, section) | 0.964 | 1 | 1 | 0.982 | 0 |
| ax (full, file) | 0.964 | 1 | 1 | 0.982 | 0 |

### Per-Category Breakdown — `ax (full, section)`

| Category | Cases | R@1 | R@3 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| direct | 7 | 1.000 | 1.000 | 1.000 | 0 |
| paraphrase | 6 | 1.000 | 1.000 | 1.000 | 0 |
| anti-resurrection | 5 | 0.800 | 1.000 | 0.900 | 0 |
| adr-chain | 4 | 1.000 | 1.000 | 1.000 | 0 |
| multilingual | 6 | 1.000 | 1.000 | 1.000 | 0 |

## Cross-Repo Federation (4 queries, 1-hop & 2-hop via hub)

| Metric | Value |
|---|---|
| Federated R@1 | 1 |
| Federated R@3 | 1 |
| Federated MRR | 1 |
| Verified `openPath` on disk | 33 / 33 (0 missing) |
| Privacy canary leaks (owner `private_kinds` + peer `kinds`) | 0 |

## Context Footprint

| Measurement | Estimated Tokens |
|---|---:|
| Always-on instruction files (`AGENTS.md` / `CLAUDE.md`) across 3 repos | 143 tok |
| Single `ax brief --with-peers` (budget 2800 chars, before opening files) | 451 tok |
| Total workspace Markdown corpus (reference only — not loaded always-on) | 1660 tok |

*Note:* Agents typically open 1–2 files referenced by `openPath` after pulling a brief, so real task token cost is brief + opened sections rather than the brief alone.

## Cases Outside Top 3 or Triggering a Trap

- None (all local cases ranked in top 3 with 0 traps).

## What This Does and Does Not Show

- **Does show:** Separating lifecycle parsing (0-card zero-config) from concept curation and synonym expansion lets you measure what each layer actually contributes. Lifecycle filtering removes retired-design traps against deduplicated word-boundary `grep` and plain BM25; owner-side `private_kinds` keeps internal drafts out of federated results; every returned `openPath` resolves on disk.
- **Does not show:** `examples/acme-workspace` is a compact 3-repository fixture designed to test specific failure modes (superseded ADRs, deprecated docs, camelCase/snake_case symbols, bilingual queries, and cross-repo hops). On small clean repos, 0-card zero-config may already match or trail curated cards by a tiny margin — cards primarily pay off when cross-file aliases, deprecated plain Markdown docs, or `external_refs` matter.
- **Where `ax` trades off against other tools:** Unlike Mem0, Zep/Graphiti, or Letta, `ax` does not extract memory from chat transcripts in the background. Unlike `qmd` or vector-first RAG, `ax` ships zero neural/GGUF embeddings and trades pure paraphrase recall for zero dependencies, Git-reviewed truth, and deterministic CI checks.
