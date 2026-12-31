# Declarative Ledger Schema (`ax.json` & Concept Cards)

`ax-ledger` keeps repository metadata declarative so tools remain replaceable and diffs stay readable in pull requests.

## Manifest Discovery Order

1. `ax.json`
2. `.ax/ax.json`
3. `ontology/ax.json`

When no manifest exists, `ax` runs in **zero-config mode**: it discovers root docs (`README.md`, `AGENTS.md`, `CLAUDE.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `DESIGN.md`, `CHANGELOG.md`), common doc directories (`docs`, `adr`, `rfcs`, `decisions`, `architecture`, `design`), and ADR folders automatically, storing its disposable index cache outside the repository under `$XDG_CACHE_HOME/ax-ledger-cache/` or `0700` `os.tmpdir()/ax-ledger-cache-<uid>/` (and never writing `.ax-cache/` inside an unconfigured repo).

## `ax.json` Fields

| Field | Type | Default | Description |
|---|---|---|---|
| `name` | string | folder basename | Display name used as `source` label in federated results |
| `meaning` | string | `""` | Short summary shown in `ax map` |
| `concepts_dir` | string | `ontology/concepts` | Directory of JSON concept card files (files starting with `_` and config JSONs are skipped) |
| `required_fields` | string[] | `["id","name","meaning"]` | Required fields validated by `ax check` |
| `path_fields` | string[] | `["where","docs","code","data"]` | Card fields checked for file existence (globs and `optional:` prefix supported) |
| `edge_fields` | string[] | `["related","guards","part_of"]` | Intra-repo concept edge fields |
| `require_path` | boolean | `false` | Require at least one path field per card |
| `kinds` / `statuses` | string[] \| null | `null` | Optional allowed enumerations |
| `export_kinds` | string[] \| null | `null` | Owner-side allowlist of item kinds exposed to federated peer queries |
| `private_kinds` | string[] | `["private"]` | Owner-side denylist of item kinds never exposed to federated peer queries |
| `search_sources` | object[] | auto-discovered | `{ kind, paths?, dir?, recursive?, max_depth?, authority?, table_rows?, max_chars?, ignore?, ignore_dirs? }` |
| `adr_dirs` | string[] | auto-discovered | Folders scanned for MADR/Nygard ADR Markdown files |
| `decision_tables` | string[] | `[]` | Markdown decision tables parsed for `ID` and supersede links |
| `cover_dirs` | string[] | `[]` | Directories whose Markdown files should be referenced by at least one card |
| `outside_search` | object[] | `[]` | `{ dir, why }` exclusions acknowledged by `ax check` |
| `peers` | object[] | `[]` | Connected repositories: `{ name, path, hub?, kinds?, hint?, note? }` (strictly in-process; `search.cmd` and `search.env` are rejected) |
| `search_eval` | string | `ontology/search_evals.json` | Eval suite path for `ax eval` |

All manifest-local paths are validated to stay inside the repository root (`PATH_OUTSIDE_ROOT`).

## Markdown Frontmatter Lifecycle & Aliases

Works with zero JSON concept cards:

```yaml
---
status: deprecated
replaced_by: [ADR-0005-event-outbox.md]
aliases: [legacy webhook, old-hook]
keywords: [callback retry, delivery failure]
---
```

Supported frontmatter fields:
- `status`: `active`, `accepted`, `deprecated`, `superseded`, `retired`, `obsolete`, `rejected` (also supports multi-line Nygard `## Status` sections in ADR files).
- `replaced_by` / `replaced-by` / `superseded_by` / `superseded-by`: target ADR IDs or Markdown file paths used for automatic replacement forwarding.
- `supersedes`: IDs or paths superseded by this document.
- `instead`: concise one-line replacement summary shown in `search` and `brief` warnings.
- `aliases` / `keywords`: inline arrays (`[a, b]`) or YAML block lists (`- a`).

## Concept Card Fields (Optional)

```json
{
  "id": "event-outbox",
  "name": "Transactional Event Outbox",
  "aka": ["outbox", "outbox_events"],
  "search": ["webhook delivery", "at least once", "HMAC signature"],
  "kind": "architecture",
  "status": "active",
  "meaning": "Persists outbound domain events in the same ACID transaction as state changes.",
  "where": ["docs/decisions/ADR-0005-event-outbox.md"],
  "related": ["retry-policy"],
  "external_refs": [
    { "peer": "core-engine", "id": "idempotency-keys", "path": "docs/idempotency.md", "show": true }
  ]
}
```

- Setting `"show": true` on an `external_refs` entry enables opt-in preview of the referenced peer document's YAML frontmatter and fence-aware `##` section headings (with 1-based line numbers) in `ax lookup` and MCP `ax_lookup`. Previews strictly enforce opt-in peer `ax.json` manifests, sibling path containment, `private_kinds` / `export_kinds`, and frontmatter `private: true` / private `kind` checks. Non-boolean `show` values fail `ax check` (`INVALID_EXTERNAL_REF`).

### Synonym Expansion Semantics

- `name` and `aka` form an alias set (`aliases <-> aliases`).
- `search` entries expand **unidirectionally** (`keywords -> aliases`), never into a bidirectional keyword clique. Single-character ASCII tokens are blocked from expansion.

### Deprecated Concept Tombstones

Deprecated concepts (`status.value: "deprecated"`, `"retired"`, `"obsolete"`, `"abolished"`, or `"폐지"`) declare either `replaced_by` (array of non-deprecated concept IDs) or a one-line `instead` explanation:

```json
"status": {
  "value": "deprecated",
  "from": "ADR-0004",
  "replaced_by": ["stateless-auth"],
  "instead": "Replaced by edge-verified signed JWTs (ADR-0004)."
}
```

`ax check` rejects deprecated concepts without a replacement, dangling `replaced_by` targets, deprecated-to-deprecated chains, active concepts nested under a deprecated `part_of` parent, and active cards pointing exclusively at retired documents (`ACTIVE_CARD_ON_RETIRED_DOC`).

Files located inside `_archive/`, `archive/`, or `archived/` directories are automatically skipped when scanning for `STALE_DOC_CITES_RETIRED_DECISION` drift warnings even when no frontmatter `status: archive` header is present.
