---
name: ax-ledger
description: Pull-based concept, ADR lifecycle, and cross-repo context lookup via the zero-dependency `ax` CLI or MCP server.
---

# ax-ledger (`ax`)

This repository exposes a Git-native concept and decision ledger through the `ax` CLI (`bin/ax.mjs`) and a read-only stdio MCP server (`ax mcp`).

## Available Pull Operations

- **Lookup a term or check deprecation tombstones:** `ax lookup "<term>" [--with-peers]`
- **Search concepts, ADRs, and docs:** `ax search "<query>" [--with-peers] [--include-superseded]`
- **Build a token-budgeted briefing:** `ax brief "<task>" [--budget 2800] [--with-peers]`
- **Read a large Markdown doc by outline or section:** `ax doc <file> [sections...] [--find <word>] [--max 12000] [--from <line>] [--peer <name>]`
- **Inspect concept/ADR relationships:** `ax graph [term] [--format text|json|mermaid]`
- **Generate an offline interactive HTML explorer:** `ax map --with-eval --out ax-map.html`
- **Validate ledger integrity and supersede chains:** `ax check [--changed <base>] [--format text|json|markdown|sarif]`
- **Benchmark retrieval against word-boundary grep:** `ax eval [--baseline <file>] [--fail-on-regression]`

## Notes on Behavior

- Normal `search` hides `deprecated` entries and fully `superseded` ADRs so retired designs do not surface alongside active decisions, and flags active docs whose headers cite fully retired decisions (`STALE_DOC_CITES_RETIRED_DECISION`, skipping `_archive/`, `archive/`, and `archived/` directories). Passing `--include-superseded` reveals historical records; exact `lookup` always displays replacement pointers (`replaced_by` / `instead`) and previews `external_refs` entries that opt in with `show: true`.
- For optional, on-demand ledger hygiene (archiving stale docs, linking ranges, and turning recurring `misses` or fallback hints into aliases/aka), see [`skills/ax-ledger-care/SKILL.md`](../ax-ledger-care/SKILL.md).
- When `ontology/ax.json` configures `peers`, `--with-peers` searches connected sibling repositories strictly in-process and returns caller-relative `openPath` locations filtered before `limit` by owner-side `private_kinds` / `export_kinds` as well as any peer `kinds` allowlist.
- Korean command aliases (`개념`, `찾기`, `브리핑`, `문서`, `그래프`, `지도`, `점검`, `시험`, `시작`, `목록`, `못찾은말`) map to the same handlers.
