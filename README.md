# ax-ledger (`ax`)

**Give coding agents zero-config decision lifecycle, anti-resurrection guardrails, and Git-native multi-repo federation — with built-in retrieval evals against `grep`.**

![Node 18+ Zero Dependencies](https://img.shields.io/badge/node-18%2B%20·%20zero%20deps-246353)
[![License: MIT](https://img.shields.io/badge/license-MIT-6b6a64)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/paper-lantern-ax-ledger-utgcd2?v=0c9493dd2be1af714a2f5548934d98c1)](https://m8ven.ai/mcp/paper-lantern-ax-ledger-utgcd2?s=readme)

**Live interactive map:** [paper-lantern.github.io/ax-ledger](https://paper-lantern.github.io/ax-ledger/) · **Launch write-up:** [EN](https://paper-lantern.github.io/posts/ax-ledger-zero-json-decision-lifecycle/) / [KO](https://paper-lantern.github.io/posts/ax-ledger-zero-json-ko/)

`ax-ledger` (`ax`) is a zero-dependency Node.js 18+ context ledger for AI coding agents. It works on existing Markdown docs and MADR/Nygard ADRs immediately — **zero JSON concept cards required** — and lets you layer optional concept cards and cross-repo links when you need them:

- **Zero-JSON decision lifecycle & anti-resurrection:** parses MADR/Nygard multi-line `## Status` sections and YAML frontmatter (`status: deprecated`, `replaced_by`, `aliases`, `keywords`) straight from Markdown. Normal `search` hides retired designs and auto-forwards active replacements; direct `lookup` and `brief` surface tombstone warnings.
- **Multi-repo federation with owner-side boundaries:** connect sibling repos with a 1-line entry in `ontology/ax.json`. Hub peers (`"hub": true`) enable cycle-safe 2-hop routing, owner-side `private_kinds` / `export_kinds` protect internal drafts even if callers omit `kinds`, and every cross-repo hit carries a caller-relative verified `openPath`.
- **Built-in `eval` vs word-boundary `grep`:** measures `R@1`, `R@3`, `R@5`, `MRR`, and `Traps` on real queries with `--baseline` and `--fail-on-regression` CI gating.
- **Zero-dependency surfaces:** CLI (`ax-ledger` / `ax`, English + Korean aliases), stdio MCP server (`ax mcp`), GitHub Action with SARIF 2.1.0, and an offline single-file zero-CDN HTML explorer (`ax map`).

> Pairs naturally with [`harness-maze`](https://github.com/Paper-Lantern/harness-maze): `harness-maze` audits how bloated and contradictory your always-on instruction files are; `ax` indexes active decisions and retired tombstones for pull-based retrieval and measures the gain.

---

## Try It in 10 Seconds (Zero Config)

Works on any repository immediately — no `ax.json` required, and stores its disposable cache outside the repo under `$XDG_CACHE_HOME/ax-ledger-cache/` (or `os.tmpdir()/ax-ledger-cache-<uid>/` with `0700` permissions):

```bash
# Universal install from the GitHub Release tarball (no npm registry required; works on npm 10/11/12+)
curl -fsSLO https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.3.0/ax-ledger-0.3.0.tgz && npm i -g ./ax-ledger-0.3.0.tgz

ax-ledger --root /path/to/repo search "authentication"
ax-ledger --root /path/to/repo brief "webhook retries"
ax-ledger --root /path/to/repo map --out ax-map.html
```

Or run one-shot without installing globally (flags below target npm 12+ defaults; npm 10/11 users can omit `--allow-remote=root` / `--allow-git=root`):

```bash
npx --yes --allow-remote=root https://github.com/Paper-Lantern/ax-ledger/releases/download/v0.3.0/ax-ledger-0.3.0.tgz --root /path/to/repo search "authentication"

# Or via Git specifier
npx --yes --allow-git=root github:Paper-Lantern/ax-ledger#v0.3.0 --root /path/to/repo search "authentication"
```

Or run from a local checkout on the included 3-repo federated showcase:

```bash
node bin/ax.mjs --root examples/acme-workspace/platform-hub brief "webhook delivery" --with-peers
node bin/ax.mjs --root examples/acme-workspace/platform-hub map --with-eval --out ax-map.html
node bin/ax.mjs --root examples/acme-workspace/platform-hub check
```

To initialize an optional ledger (prints a Decision Lifecycle Audit without resurrecting retired ADRs into active cards):

```bash
ax-ledger --root /path/to/repo init
```

---

## How `ax` Compares

| Capability | `grep` / `ripgrep` | `qmd` (local hybrid) | Memory Layers (Mem0, Zep/Graphiti, Letta, Cognee) | AST Graphs (GitNexus) | **`ax-ledger` (`ax`)** |
|---|---|---|---|---|---|
| Runtime infrastructure | None | SQLite FTS5 + local GGUF + reranker | Local or hosted DB / LLM extraction | AST indexer / graph | **None (Node 18+ stdlib)** |
| Git-reviewed plain-file truth | Yes | Indexes Markdown | Extracted store | Generated | **Yes (Markdown + optional JSON)** |
| Lifecycle / anti-resurrection | No | No | Bi-temporal (`valid_at`/`invalid_at` in Graphiti) | No (call graph) | **Zero-config ADR/frontmatter `replaced_by` + `traps`** |
| Multi-repo privacy federation | Single dir | Per-collection | Shared store | Usually single repo | **1-hop / hub 2-hop + owner `private_kinds` + `openPath`** |
| Built-in retrieval eval vs `grep` | N/A | Manual / external | Public memory benchmarks | N/A | **Built-in (`ax eval --fail-on-regression`)** |
| Offline interactive HTML map | No | No | Dashboard / SaaS | Sometimes | **Single-file, zero-CDN (`ax map`)** |

See [`docs/comparison.md`](docs/comparison.md) for honest trade-offs — including where `qmd`, Zep/Graphiti, or GitNexus are better fits than `ax`.

---

## Reproducible Benchmarks (Isolated Ablations)

All benchmarks run deterministically with zero network calls. Zero-config and flat-authority (`authority = 1.0`) BM25 baselines bypass `ontology/ax.json` completely so hand-tuned config never contaminates the baseline.

### Compact Fixture — `examples/acme-workspace` (3 repos, 28 local + 4 federated queries)

Re-run: `node eval/run.mjs`. Full breakdown & caveats: [`eval/RESULTS.md`](eval/RESULTS.md).

| Method | R@1 | R@3 | R@5 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| `grep` baseline (docs, word-boundary) | 0.607 | 0.714 | 0.714 | 0.661 | 10 |
| BM25 only (0 cards, no lifecycle) | 0.5 | 0.714 | 0.714 | 0.605 | 8 |
| `ax` zero-config (0 cards, lifecycle ON) | 0.786 | 0.786 | 0.786 | 0.786 | 0 |
| `ax` + cards (no syn, lifecycle ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| `ax` + cards + clique syn (lifecycle ON) | 0.964 | 1 | 1 | 0.982 | 0 |
| **`ax` (full, section)** | **0.964** | **1** | **1** | **0.982** | **0** |
| **`ax` (full, file)** | **0.964** | **1** | **1** | **0.982** | **0** |

- **Federation (4 cross-repo queries via hub):** `R@1 = 1`, `R@3 = 1`, `MRR = 1`, verified `openPath` `33 / 33` (`0` missing), privacy canary leaks `0`
- **Context footprint:** always-on `AGENTS.md`/`CLAUDE.md` = `143 tok` · single `ax brief --with-peers` (budget 2800 chars, before opening files) = `451 tok` (corpus reference total: `1660 tok`)

### Scale Fixture — Forgemesh (4 repos, 192 Markdown files, 54 local + 6 federated queries)

Re-run: `npm run eval:scale`. Full breakdown & actual R@1 misses: [`eval/SCALE_RESULTS.md`](eval/SCALE_RESULTS.md).

- Corpus: `4` repos (1 hub + 3 satellites), `192` Markdown files, `47` concept cards, `543` indexed items (`~136` per repo), `0` check problems, `0` warnings

| Method | R@1 | R@3 | R@5 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
| `grep` baseline (docs, word-boundary) | 0.667 | 0.889 | 0.944 | 0.773 | 26 |
| BM25 only (0 cards, no lifecycle) | 0.481 | 0.852 | 0.944 | 0.657 | 23 |
| **`ax` zero-config (0 cards, lifecycle ON)** | **1** | **1** | **1** | **1** | **0** |
| `ax` + cards (no syn, lifecycle ON) | 0.981 | 1 | 1 | 0.991 | 0 |
| `ax` + cards + clique syn (lifecycle ON) | 0.907 | 1 | 1 | 0.954 | 0 |
| `ax` (full, section) | 0.944 | 1 | 1 | 0.972 | 0 |
| `ax` (full, file) | 0.944 | 1 | 1 | 0.972 | 0 |

- **Takeaway:** True zero-config lifecycle parsing alone eliminated all `26` grep traps and hit `R@1 = 1` (`R@3 = 1`) on the synthetic Forgemesh fixture. Concept cards helped most on `acme-workspace`'s bilingual/alias queries (`0.786 -> 0.964`), whereas on Forgemesh 3 cards outranked their target ADRs (`sp04`, `sm04`, `sm08`), and unidirectional synonyms (`0.944`) beat clique expansion (`0.907`).
- **Federation (6 cross-repo queries):** `R@1 = 1`, `R@3 = 1`, `MRR = 1`, `openPath` `59 / 59` (`0` missing), privacy canary leaks `0`
- **Latency & footprint (machine-dependent wall-clock timing):** cold index build (4 repos) `103 ms` · warm cache load `14.5 ms` · per-repo local query p50/p95 `29.08 ms / 37.47 ms` (~136 items/repo) · `ax brief --with-peers` `223 ms` (`135 tok`, vs `164` always-on `AGENTS.md`/`CLAUDE.md` tokens; agents still open 1–2 files after pulling a brief)

---

## Why 5 Design Choices Matter

1. **Zero-JSON lifecycle first.** Start with existing ADRs and Markdown frontmatter (`status`, `replaced_by`, `aliases`, `keywords`). Add JSON concept cards only where cross-file aliases, deprecated plain docs, or `external_refs` earn their maintenance cost.
2. **Unidirectional synonyms (`keywords -> aliases`), not cliques.** Clique expansion lets noisy terms drag unrelated concepts upward (`0.907` vs `0.944` on Forgemesh). `ax` expands `aliases <-> aliases` and `keywords -> aliases` only and applies soft multi-word coverage weighting.
3. **Strictly in-process multi-repo federation.** Peer manifests never execute arbitrary shell commands (`search.cmd` / `search.env` are rejected). Owner-side `private_kinds` / `export_kinds` filter results **before** `limit`, hub peers enable cycle-safe 2-hop routing, and every hit carries a verified caller-relative `openPath`.
4. **Honest multilingual tokenization.** Splits `camelCase`, `PascalCase`, `snake_case`, and `kebab-case`, applies lightweight English stemming, Korean postposition stripping, and Unicode 2-grams.
5. **Descriptive, non-coercive integration.** The CLI, MCP tools (`readOnlyHint: true`), and bundled `SKILL.md` describe what exists and where it lives rather than injecting imperative rules into every prompt.

---

## CLI Commands

| Command | Korean alias | Purpose |
|---|---|---|
| `ax-ledger init` | `시작` | Write `ontology/ax.json`, empty `concepts/core.json`, seeded `search_evals.json`, and print Lifecycle Audit |
| `ax-ledger lookup <term>` | `개념` | Inspect a concept card or ADR decision, tombstones, edges, and `external_refs` (`show: true` previews) |
| `ax-ledger search "<query>"` | `찾기` | Hybrid search with replacement auto-forwarding (`--with-peers`, `--include-superseded`, `--kind`, `--limit`, `--json`) |
| `ax-ledger brief "<task>"` | `브리핑` | Strictly budgeted pull briefing (`--budget N`, `--compact`, `--with-peers`, `--json`) |
| `ax-ledger doc <file> [sections...]` | `문서` | Budgeted Markdown outline TOC, section reader, `--from` pagination, `--find` / `--찾기`, and `--peer <name>` |
| `ax-ledger graph [term]` | `그래프` | Concept/ADR/external-ref graph or filtered subgraph (`--format text\|json\|mermaid`) |
| `ax-ledger map` | `지도` | Offline single-file interactive HTML explorer (`--with-eval`, `--out <file>`) |
| `ax-ledger check` | `점검` | Schema, path containment, `UNSAFE_PEER_CMD`, anti-resurrection, ADR chain, stale-doc drift & coverage checks (`--changed <ref>`, `--format text\|json\|markdown\|sarif`) |
| `ax-ledger eval` | `시험` | Compare `ax` vs word-boundary `grep` (`--baseline`, `--fail-on-regression`, `--json`) |
| `ax-ledger list` | `목록` | List concept cards and lifecycle statuses |
| `ax-ledger misses` | `못찾은말` | Review logged missed queries (disabled automatically in zero-config mode or via `AX_MISS_LOG=off`) |
| `ax-ledger mcp` | — | Start zero-dependency JSON-RPC 2.0 stdio MCP server (CRLF & LF framing) |

## CLI Bin Aliases

Because an unrelated website-auditing package owns the bare `ax` binary on npm, `package.json` exposes `ax-ledger` (primary unambiguous name) and `ax` (short local alias). Releases are currently distributed via GitHub Release tarballs and `github:Paper-Lantern/ax-ledger#v0.3.0`; `npx ax-ledger` via npmjs.com will follow once npm registry publishing is enabled.

## MCP Server (Claude Code / Cursor / Codex)

Exposes 7 read-only pull tools (`ax_lookup`, `ax_search`, `ax_brief`, `ax_doc`, `ax_graph`, `ax_list`, `ax_check`) with explicit `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`:

```json
{
  "mcpServers": {
    "ax": {
      "command": "node",
      "args": ["/path/to/ax-ledger/bin/ax.mjs", "--root", ".", "mcp"]
    }
  }
}
```

## GitHub Actions / CI

```yaml
- uses: Paper-Lantern/ax-ledger@v0.3.0
  with:
    changed-base: origin/main
    sarif-file: ax-check.sarif
    eval-file: ontology/search_evals.json
    baseline: .ax-baseline.json
    fail-on-regression: "true"
```

---

## Docs

- Korean README: [`README.ko.md`](README.ko.md)
- Declarative Schema: [`docs/schema.md`](docs/schema.md)
- Architecture & Trade-Offs (`qmd`, Zep/Graphiti, Letta, Cognee, GitNexus): [`docs/comparison.md`](docs/comparison.md)
- Changelog: [`CHANGELOG.md`](CHANGELOG.md)
- Compact Benchmark (`acme-workspace`): [`eval/RESULTS.md`](eval/RESULTS.md)
- Scale Benchmark (Forgemesh, 192 files / 4 repos): [`eval/SCALE_RESULTS.md`](eval/SCALE_RESULTS.md)
- Agent Skills: [`skills/ax-ledger/SKILL.md`](skills/ax-ledger/SKILL.md) · [`skills/ax-ledger-care/SKILL.md`](skills/ax-ledger-care/SKILL.md)

## Verification

```bash
npm test                 # unit, security, ADR lifecycle, federation, HTML map, CLI, MCP, and scale fixture tests
npm run check            # validate this repository's own ledger
npm run eval             # reproduce the 32-case acme-workspace ablation & federation benchmark
npm run eval:scale       # reproduce the 192-file / 60-query Forgemesh scale benchmark
npm run pack:check       # verify npm tarball contents, subpath exports, and unpacked CLI
```

## License

MIT
