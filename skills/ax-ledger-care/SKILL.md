---
name: ax-ledger-care
description: On-demand repository ledger hygiene workflow for maintaining ax-ledger concept cards, ADR supersede chains, frontmatter lifecycle markers, and search aliases. Trigger when retired docs resurface in ax search/brief, STALE_DOC_CITES_RETIRED_DECISION or UNLINKED_DECISION_RANGE warnings appear, recurring terms show up in ax misses, or after recording a superseding ADR/decision. Not mandatory on unrelated coding tasks.
---

# ax-ledger-care

Use this optional workflow to keep a repository's own concept cards, ADR supersede links, and Markdown lifecycle metadata accurate as decisions evolve.

## 0. Separate Tool Bugs from Repo Hygiene First

Before editing anything, check which layer actually caused the symptom:

| Symptom | Likely Layer | Where to Fix |
|---|---|---|
| Retired doc has `status: living` (or no `replaced_by`) and still ranks in `ax search` | **Repo hygiene** | Mark the doc archived/deprecated per the repo's allowed `status` values and add `replaced_by` / `superseded_by` |
| Active canonical doc misses broad queries because it lacks common phrasing | **Repo hygiene** | Add `aliases` / `keywords` in that doc's frontmatter (or `aka` on an existing concept card) |
| Superseding decision says `g10~g15` / `ADR-001..ADR-005` instead of explicit IDs | **Repo hygiene** | List explicit IDs in the supersede clause so the graph links every retired record |
| Valid `status: deprecated` / `replaced_by` frontmatter or explicit IDs are still parsed wrong | **Tool bug** | Fix in `ax-ledger` (or consumer adapter), not by distorting repo docs |

## 1. Scope Drift First

Run diff-scoped validation when working on a branch or PR, or full checks during a focused cleanup:

```bash
ax check --changed origin/main
ax misses
```

`--changed <ref>` includes findings on modified files plus downstream active docs citing any decision whose file changed or was superseded in the branch, keeping unrelated legacy debt out of view.

## 2. Stop Retired Designs from Resurfacing

- Respect the repository's allowed frontmatter `status` enum (for example, `status: archive` + `replaced_by: <active-path>` if a repo forbids `status: superseded`).
- When an active doc carries a `STALE_DOC_CITES_RETIRED_DECISION` warning:
  - If the doc itself is obsolete, mark it archived/deprecated and point `replaced_by` to the current doc.
  - If the doc is the active replacement or intentionally discusses history, use clear supersession phrasing (`Supersedes ADR-001`, `Replaces ...`) or update the outdated reference.
- When `UNLINKED_DECISION_RANGE` appears, replace range shorthand with explicit IDs.

## 3. Close Discovery Gaps Lightly

- Prefer adding `aliases` / `keywords` in an active canonical doc's YAML frontmatter before creating a new JSON concept card.
- If a recurring term triggers an `ax lookup` fallback hint or appears repeatedly in `ax misses`, add it to `aka` on the matching existing concept card.

## 4. Verify Before Finishing

1. Run `ax check --changed origin/main` (or `ax check`) and confirm `problems=0` and intended warnings are resolved.
2. Re-run the exact `ax search`, `ax brief`, or `ax lookup` query that exposed the issue and confirm retired docs stay hidden and active replacements rank cleanly.
