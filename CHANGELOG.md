# Changelog

All notable changes to `ax-ledger` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-31

### Added

- **Budgeted Markdown section reader (`src/core/doc.mjs`, CLI `ax doc` / `ax 문서`, MCP `ax_doc`, export `ax-ledger/core/doc`):** inspect outline TOCs with automatic deep-heading collapse, extract sections by `#N` index or heading text within a strict character budget (`--max`, default `12000`), paginate with `--from`, search in-file matches grouped by heading (`--find` / `--찾기`), and read allowed peer docs via `--peer <name>` under owner-side privacy and path-containment rules.
- **Opt-in `external_refs[].show: true` preview (`readExternalRef` / `isPeerFileAllowed` / `formatExternalRefLines`):** previews referenced peer documents' YAML frontmatter and fence-aware `##` section headings (with 1-based line numbers) in CLI `lookup` (text & `--json`) and MCP `ax_lookup`, gated by opt-in `ax.json` manifests, sibling containment, `private_kinds` / `export_kinds`, and frontmatter `private: true` checks. `ax check` validates `show` is boolean and warns when `show: true` omits `path`.

### Fixed

- **Archive directory stale-decision suppression (`isArchivePath`):** skips `STALE_DOC_CITES_RETIRED_DECISION` drift warnings for files under `_archive/`, `archive/`, or `archived/` directories even without frontmatter `status: archive` (bumping `INDEX_VERSION` to `7`).
- **Complete MCP read-only annotations:** all 7 read-only MCP tools now explicitly expose `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`.

## [0.2.0] - 2026-12-27

### Added

- **Ambient stale-decision reference detection (`findStaleDecisionRefs` / `findDecisionRanges`):** scans the header zone of active non-ADR, non-decision-table Markdown docs for citations to fully retired decisions (skipping supersession phrasing, active replacement files, archived docs, and partial supersessions), bumping `INDEX_VERSION` to `6`.
- **Diff-scoped ledger checks (`ax check --changed <ref>` / `--diff <ref>`, MCP `changed_base`, Action `changed-base`):** scopes findings to changed files plus downstream active docs/cards impacted by modified or superseded decisions, validating `changedBase` against git option injection.
- **Non-blocking drift warnings in `ax check`:** emits `STALE_DOC_CITES_RETIRED_DECISION` and `UNLINKED_DECISION_RANGE` warnings (`ok: true`).
- **Inline pull-time hints:** `ax search`, `ax brief`, and MCP equivalents surface stale-decision warnings directly alongside matching docs; `ax lookup` / `ax_lookup` fallback prints a 1-line non-coercive alias hint on strong matches.
- **On-demand maintenance skill (`skills/ax-ledger-care/SKILL.md`):** guides agents through separating tool bugs from repo hygiene, scoping drift with `--changed`, archiving retired docs, expanding decision ranges, and promoting recurring misses into aliases/aka.

## [0.1.1] - 2026-12-27

### Security

- Enforce direct-sibling containment on `peers[].path` and `peers[].search.root` (rejecting absolute paths, multi-level upward traversal, and escaping symlinks) and require an explicit opt-in `ax.json` manifest before federating a peer directory (`validatePeerPath`).
- Reject invalid traversing peer names (`.`, `..`, `/`, `\`, absolute) unconditionally in both `checkRepo` and `searchPeers`.
- Require explicit `--with-peers` (CLI `lookup`) or `with_peers: true` (MCP `ax_lookup`) before querying connected peers — removing silent cross-repo auto-fallback when local results miss or are weak.
- Lexically validate `external_refs[].path` in `checkRepo` even when the referenced peer directory is absent (catching `../` and absolute paths in single-repo CI).
- Strip host absolute `repoRoot` paths when persisting `.ax-cache/index.json` (bumping `INDEX_VERSION` to `5`) and re-hydrate `repoRoot` in memory on cache load.
- Use null-prototype lookup maps for CLI commands/flags and search `kindAlias` to prevent prototype key collisions (e.g., `toString`).

### Fixed

- Eliminate false-positive deprecation warnings and `forwardedFrom` tags when querying an active replacement directly (e.g., `ADR-0003` or active concept IDs) by removing `Replaced by:` text from deprecated concept searchable bodies, stripping replacement-reference lines when scoring retired items, and skipping warnings whose terminal active target matches the query directly.
- Honor top-level `peers[].exclude_kinds` alongside `peers[].search.exclude_kinds` in both 1-hop and 2-hop federation, and validate peer filter array types in `checkRepo`.
- Include `peerMatches` in `ax lookup <term> --with-peers --json` for parity with text output.
- Show `(active terminal: ...)` when looking up multi-hop superseded ADRs via CLI or MCP.
- Point SARIF `ax/SUPERSEDE_CYCLE` findings to the participating ADR file instead of the ADR directory.
- Fix MCP stdio framing detection when a non-standard leading header arrives split across chunks before `Content-Length`.

### Changed

- Updated READMEs, publishing guide, and install snippets to reference `v0.1.1` with directly executable npm 12+ `--allow-remote=root` / `--allow-git=root` flags, a universal `curl` local tarball fallback, and machine-dependent latency notes.
- Updated `package.json` `homepage` to `https://paper-lantern.github.io/ax-ledger/` and fixed `eval/scale-bench.mjs` header file count (`192`).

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
