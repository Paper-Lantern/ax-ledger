# AGENTS.md — ax-ledger

This repository implements `ax-ledger` (`ax`), a zero-dependency (Node 18+ stdlib) concept and decision ledger for AI coding agents.

## Layout

- `bin/ax.mjs` — unified CLI entrypoint (English commands + Korean aliases)
- `src/core/` — tokenization, hybrid search, Markdown/ADR parser, manifest loader, graph, federation, pull briefing, check (text/JSON/Markdown/SARIF), eval lab, init, miss log
- `src/map/render-html.mjs` — self-contained zero-CDN HTML explorer
- `src/mcp/server.mjs` — zero-dependency JSON-RPC 2.0 stdio MCP server
- `examples/acme-workspace/` — 3-repo federated showcase (`platform-hub`, `core-engine`, `web-app`)
- `eval/` — reproducible ablation suites (`suite.json`, `run.mjs`, `RESULTS.md`, `scale-corpus.mjs`, `scale-bench.mjs`, `SCALE_RESULTS.md`)
- `ontology/` — this repository's own concept ledger (`ax.json`, `concepts/core.json`, `search_evals.json`)

## Verification Commands

- `npm test` — unit, ADR lifecycle, security, federation, HTML map, CLI, MCP, and scale fixture tests
- `node bin/ax.mjs check` — validates this repository's own ledger
- `node bin/ax.mjs eval` — runs this repository's own search eval vs word-boundary `grep`
- `npm run eval` — runs the 32-case ablation and cross-repo benchmark
- `npm run eval:scale` — runs the 192-file / 60-query Forgemesh scale benchmark
- `npm run pack:check` — verifies npm tarball contents, subpath exports, and unpacked CLI
