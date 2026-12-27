# Architectural Comparison & Honest Trade-Offs

Most agent context tools fall into one of four buckets: local hybrid doc search, hosted/local memory layers, code structure graphs, or static Markdown instruction files. `ax-ledger` (`ax`) focuses specifically on **decision lifecycle, anti-resurrection, and multi-repo federation** in plain Git files.

## Where `ax` Wins

1. **Zero infrastructure, Git-reviewed truth.** Every concept card, ADR status, and cross-repo link lives inside the repository as plain JSON/Markdown. Changes go through normal PR review and `git blame`. No vector DB, Docker container, GGUF download, or external API key is needed.
2. **Zero-JSON decision lifecycle & anti-resurrection.** General search retrieves retired docs with the same confidence as active ones. With zero config, `ax` parses MADR/Nygard ADR supersede links (including multi-line `## Status` sections) and frontmatter `status: Deprecated`, hides retired designs from normal `search`, auto-forwards replacement pointers, and tracks `traps` inside `ax eval`.
3. **Multi-repo federation with owner-side boundaries.** Each repo owns its own ledger. Adding a peer is one line (`{ "name": "core-engine", "path": "../core-engine" }`). Hub peers allow cycle-safe 2-hop routing, owner-side `private_kinds` / `export_kinds` keep internal notes local even when a caller omits `kinds`, and every result includes a caller-relative verified `openPath`.
4. **Honest local benchmarking.** `ax eval` scores your real repository queries against a deduplicated word-boundary `grep` baseline and gates CI on regression (`--fail-on-regression`).

## Where Other Tools Win (Honest Trade-Offs)

- **Local hybrid semantic search (`qmd`):** Tools like `qmd` combine SQLite FTS5, local GGUF vector embeddings, and a reranker over MCP. If you need strong paraphrase recall over large piles of uncurated notes and do not mind downloading local models, `qmd` is stronger on pure semantic recall. `ax` uses zero-dependency BM25 + identifier splitting + explicit aliases instead.
- **Bi-temporal & conversational memory (Mem0, Zep/Graphiti, Letta, Cognee):** Mem0, Zep/Graphiti (with bi-temporal `valid_at` / `invalid_at` edge tracking), Letta, and Cognee handle continuous extraction from live conversations and offer local/self-hosted stores as well as hosted options. `ax` intentionally does not run an LLM writer over chats; it indexes Git-reviewed repository truth.
- **Live AST call-graph navigation (GitNexus, Sourcegraph, LSP graphs):** Code-graph tools like GitNexus index function-level call sites, imports, and symbol blast radius directly from source ASTs. `ax` focuses on concepts, architectural decisions, policies, and cross-repo contracts — complementary to AST tools, not a replacement.

## Pairing with `harness-maze`

- **`harness-maze`** answers: *"What is actually inside my always-on instruction files, where do rules contradict or loop, and how many tokens do agents pay before doing work?"*
- **`ax-ledger`** answers: *"Where should domain concepts, active/superseded ADRs, and cross-repo pointers live so agents pull only what a task needs without resurrecting retired designs?"*

## Note on Web-Surface AX Auditors

Several packages use "AX" to audit how well live websites or REST APIs serve browsing agents (for example `@netlify/axis` or website AX scanners). `ax-ledger` addresses a different layer: multi-repo codebase concepts, architectural decisions, anti-resurrection lifecycles, and local retrieval quality inside Git repositories.
