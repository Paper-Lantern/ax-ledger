# Changelog

All notable changes to `ax-ledger` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-27

### Added

- Zero-dependency Node 18+ concept and decision ledger (`ax-ledger` / `ax`) with English default commands and Korean aliases.
- Zero-config cold start (`README.md`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`, `docs/`, ADR directories) with external cache in `$XDG_CACHE_HOME/ax-ledger-cache/` or `0700` `os.tmpdir()/ax-ledger-cache-<uid>/` and non-resurrecting `ax init` (lifecycle audit + empty starter card array).
- Lifecycle and anti-resurrection engine: multi-line Nygard/MADR ADR `## Status` and YAML block-list frontmatter parsing, replacement auto-forwarding in `search` and `brief`, `ACTIVE_CARD_ON_RETIRED_DOC`, `replaced_by` / `instead` checks, cycle and dangling-ref detection, and deprecated-concept filtering in normal search.
- Security hardening: strictly in-process multi-repo federation (`peers[].search.cmd` / `search.env` rejected), `safeResolveInside` path containment (`PATH_OUTSIDE_ROOT`), owner-side `export_kinds` / `private_kinds` filtering applied before `limit`, Action `env:` input binding (`CWE-78`), and XSS-safe HTML map rendering with standalone SVG export.
- Multilingual tokenizer supporting `camelCase` / `PascalCase` / `snake_case` / `kebab-case` splitting, lightweight English stemming, Korean postposition stripping, Unicode 2-grams, and unidirectional synonym expansion (`keywords -> aliases`).
- Built-in retrieval evaluation (`ax eval` vs deduplicated word-boundary `grep`, `--baseline`, `--fail-on-regression`) plus two reproducible ablation benchmark suites: `examples/acme-workspace` (32 queries, 3 repos) and the Forgemesh scale fixture (192 Markdown files, 60 queries, 4 repos).
- Offline single-file zero-CDN interactive HTML explorer (`ax map --with-eval`), zero-dependency JSON-RPC 2.0 stdio MCP server (`ax mcp`, CRLF/LF framing + strict validation + `readOnlyHint`), GitHub Action (`action.yml`) with SARIF 2.1.0 output, `.claude-plugin/plugin.json`, and descriptive `skills/ax-ledger/SKILL.md`.
- Tarball verification script (`scripts/verify-pack.mjs`) and release workflow (`.github/workflows/release.yml`, upgrading npm for OIDC Trusted Publishing).
- Library formatting and parser options: `parseMarkdownSections(..., { partLabel })`, `AX_ROW_WEIGHT` fallback, `formatEvalTable(..., { labels })`, `exemptLifecycleKinds`, `KO_SUFFIX_RE` re-export, and `--version` / `-v`.
