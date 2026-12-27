#!/usr/bin/env node
// Reproducible open-source-scale benchmark (4 repos, ~189 Markdown files, 60 queries across 7 categories).
// Usage: node eval/scale-bench.mjs [--write]
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { buildBrief } from "../src/core/brief.mjs";
import { checkRepo } from "../src/core/check.mjs";
import { fileLevel, formatEvalTable, grepSearcher, runEval } from "../src/core/eval.mjs";
import { expandPeersForHub, mergeWithPeers, searchPeers } from "../src/core/federation.mjs";
import { alwaysOnTokenTax, autoDiscoverSources, collectFiles, loadCards, loadManifest, loadOrBuildIndex, repoSynonymMap } from "../src/core/manifest.mjs";
import { estimateTokens } from "../src/core/markdown.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems } from "../src/core/search.mjs";
import { materializeScaleWorkspace } from "./scale-corpus.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number(sorted[idx].toFixed(2));
}

function searchWithFwd(pool, q, syn, opts = {}) {
  const raw = scoreItems(pool, q, { synonymMap: syn, limit: 10, ...opts });
  if (opts.includeSuperseded || opts.useSupersedeDecay === false) return raw;
  const { forwarded } = findSuppressedAndForward(pool, q, { synonymMap: syn, limit: 3 });
  return mergeForwarded(raw, forwarded, { limit: 10 });
}

const tmpBase = mkdtempSync(path.join(os.tmpdir(), "ax-scale-"));
try {
  const { rootDir, repos, stats, suite } = materializeScaleWorkspace(tmpBase);

  // Check integrity across all 4 repos
  let checkProblems = 0;
  let checkWarnings = 0;
  for (const r of repos) {
    const res = checkRepo(path.join(rootDir, r));
    checkProblems += res.problems.length;
    checkWarnings += res.warnings.length;
  }

  // Cold index build across all 4 repos (writes .ax-cache)
  const coldStart = performance.now();
  const cache = new Map();
  let totalSections = 0;
  let totalCorpusTokens = 0;
  let alwaysOnTokens = 0;
  for (const r of repos) {
    const dir = path.join(rootDir, r);
    const { manifest } = loadManifest(dir);
    const { cards } = loadCards(dir, manifest);
    const items = loadOrBuildIndex(dir, { manifest, cards, useCache: true });
    totalSections += items.length;
    alwaysOnTokens += alwaysOnTokenTax(dir).totalTokens;
    for (const f of collectFiles(dir, { recursive: true, maxDepth: 5, ext: ".md" })) {
      totalCorpusTokens += estimateTokens(readFileSync(f, "utf8"));
    }
    cache.set(r, {
      dir,
      manifest,
      cards,
      items,
      zeroConfigItems: null,
      flatItems: null,
      synUni: repoSynonymMap(cards, { mode: "unidirectional" }),
      synClique: repoSynonymMap(cards, { mode: "clique" }),
    });
  }
  const coldMs = Number((performance.now() - coldStart).toFixed(1));
  for (const r of repos) {
    const entry = cache.get(r);
    // True zero-config index: ignore ontology/ax.json and concept cards entirely.
    const disc = autoDiscoverSources(entry.dir);
    const zeroManifest = {
      name: r,
      concepts_dir: "ontology/concepts",
      path_fields: ["where", "docs", "code", "data"],
      edge_fields: ["related", "guards", "part_of"],
      search_sources: disc.searchSources,
      adr_dirs: disc.adrDirs,
      decision_tables: [],
      private_kinds: ["private"],
      zeroConfig: true,
    };
    entry.zeroConfigItems = loadOrBuildIndex(entry.dir, { manifest: zeroManifest, cards: [], useCache: false });
    entry.flatItems = entry.zeroConfigItems.map((it) => ({ ...it, authority: 1.0 }));
  }

  // Warm cached index load across all 4 repos
  const warmStart = performance.now();
  for (const r of repos) {
    const entry = cache.get(r);
    loadOrBuildIndex(entry.dir, { manifest: entry.manifest, cards: entry.cards, useCache: true });
  }
  const warmMs = Number((performance.now() - warmStart).toFixed(1));

  const localCases = suite.cases.filter((c) => c.category !== "federated");
  const fedCases = suite.cases.filter((c) => c.category === "federated");

  // Pre-build grep searchers once (deduplicated doc/ADR files, word-boundary)
  const grepByRepo = new Map();
  for (const r of repos) grepByRepo.set(r, grepSearcher(cache.get(r).items));

  const grepRes = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    return grepByRepo.get(c.repo)(q);
  }, { k: 10, fileOnly: true });

  const bm25Only = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    return scoreItems(entry.flatItems, q, { synonymMap: new Map(), limit: 10, useCoverageWeight: false, useSupersedeDecay: false, includeSuperseded: true })
      .map((r) => ({ file: r.item.file, title: r.item.title }));
  }, { k: 10 });

  const zeroConfigLifecycle = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    return searchWithFwd(entry.zeroConfigItems, q, new Map(), { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
      .map((r) => ({ file: r.item.file, title: r.item.title }));
  }, { k: 10 });

  const cardsNoSyn = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    return searchWithFwd(entry.items, q, new Map(), { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
      .map((r) => ({ file: r.item.file, title: r.item.title }));
  }, { k: 10 });

  const cardsClique = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    return searchWithFwd(entry.items, q, entry.synClique, { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
      .map((r) => ({ file: r.item.file, title: r.item.title }));
  }, { k: 10 });

  const queryLatencies = [];
  const axFull = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    const t0 = performance.now();
    const hits = searchWithFwd(entry.items, q, entry.synUni, { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false });
    queryLatencies.push(performance.now() - t0);
    return hits.map((r) => ({ file: r.item.file, title: r.item.title }));
  }, { k: 10 });

  const axFullFile = runEval(localCases, (q) => {
    const c = localCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    return fileLevel(searchWithFwd(entry.items, q, entry.synUni).map((r) => ({ file: r.item.file, title: r.item.title })));
  }, { k: 10, fileOnly: true });

  queryLatencies.sort((a, b) => a - b);
  const p50Ms = percentile(queryLatencies, 0.5);
  const p95Ms = percentile(queryLatencies, 0.95);

  // Federated 1-hop & 2-hop evaluation + openPath check
  let openTotal = 0;
  let openMissing = 0;
  const fedRes = runEval(fedCases, (q) => {
    const c = fedCases.find((x) => x.q === q);
    const entry = cache.get(c.repo);
    const own = scoreItems(entry.items, q, { synonymMap: entry.synUni, limit: 10 })
      .map((r) => ({ ...r, source: entry.manifest.name, repoRoot: entry.dir, relFile: r.item.relFile ?? r.item.file, openPath: r.item.relFile ?? r.item.file }));
    const runs = searchPeers(entry.dir, expandPeersForHub(entry.dir, entry.manifest.peers), q, { limit: 8, callerRoot: entry.dir });
    const merged = mergeWithPeers(entry.manifest.name, own, runs, { limit: 10 });
    for (const r of merged) {
      openTotal++;
      if (!r.openPath || !existsSync(path.resolve(entry.dir, r.openPath))) openMissing++;
    }
    return merged.map((r) => ({ file: r.relFile ?? r.item.file, title: r.item.title }));
  }, { k: 10 });

  // Privacy canary check from platform-hub & sdk
  const hubEntry = cache.get("forgemesh-platform");
  const sdkEntry = cache.get("forgemesh-sdk");
  const canaryLeaks = [hubEntry, sdkEntry].flatMap((entry) =>
    searchPeers(entry.dir, expandPeersForHub(entry.dir, entry.manifest.peers), "SCALE_PRIVACY_CANARY_TOKEN", { limit: 5, callerRoot: entry.dir })
      .flatMap((r) => r.results)
  ).filter((r) => r.item?.kind === "private" || JSON.stringify(r.item ?? {}).includes("SCALE_PRIVACY_CANARY_TOKEN")).length;

  // Brief token footprint (compared against actual always-on instruction files, not the full corpus)
  const briefStart = performance.now();
  const sampleBrief = buildBrief(hubEntry.dir, "prevent isolated replicas from replacing healthy quorum leaders", { withPeers: true, budget: 2800 });
  const briefMs = Number((performance.now() - briefStart).toFixed(1));

  // Per-category breakdown
  const categories = [...new Set(localCases.map((c) => c.category))];
  const catRows = categories.map((cat) => {
    const subset = axFull.rows.filter((r) => r.category === cat);
    const n = subset.length;
    const r1 = (subset.filter((x) => x.rank === 1).length / n).toFixed(3);
    const r3 = (subset.filter((x) => x.rank && x.rank <= 3).length / n).toFixed(3);
    const mrr = (subset.reduce((s, x) => s + (x.rank ? 1 / x.rank : 0), 0) / n).toFixed(3);
    const traps = subset.filter((x) => x.trap).length;
    return `| ${cat} | ${n} | ${r1} | ${r3} | ${mrr} | ${traps} |`;
  });

  const table = formatEvalTable({
    "grep baseline (docs, word-boundary)": grepRes,
    "BM25 only (0 cards, no lifecycle)": bm25Only,
    "ax zero-config (0 cards, lifecycle ON)": zeroConfigLifecycle,
    "ax + cards (no syn, lifecycle ON)": cardsNoSyn,
    "ax + cards + clique syn (lifecycle ON)": cardsClique,
    "ax (full, section)": axFull,
    "ax (full, file)": axFullFile,
  });

  const misses = axFull.rows.filter((r) => !r.rank || r.rank > 3 || r.trap);
  const rankGt1 = axFull.rows.filter((r) => r.rank !== 1);
  const avgItemsPerRepo = Math.round(totalSections / repos.length);

  const md = `# Scale Benchmark Results — Forgemesh 4-Repo Fixture

Re-run: \`node eval/scale-bench.mjs\` (zero network calls, deterministic, Node 18+ stdlib only).

## Corpus Profile

| Metric | Value |
|---|---:|
| Repositories | ${stats.repos} (1 hub + 3 satellites) |
| Markdown files | ${stats.markdownFiles} |
| Concept cards | ${stats.concepts} |
| Indexed items (cards + sections) | ${totalSections} (~${avgItemsPerRepo} per repo) |
| Always-on instruction files (\`AGENTS.md\` / \`CLAUDE.md\`) | ${alwaysOnTokens.toLocaleString("en-US")} tok |
| Estimated total Markdown corpus (reference only) | ${totalCorpusTokens.toLocaleString("en-US")} tok |
| \`checkRepo\` integrity | ${checkProblems} problems, ${checkWarnings} warnings |

## Local Retrieval & Anti-Resurrection Ablation (${localCases.length} queries)

${table}

### Per-Category Breakdown — \`ax (full, section)\`

| Category | Cases | R@1 | R@3 | MRR | Traps |
|---|---:|---:|---:|---:|---:|
${catRows.join("\n")}

## Cross-Repo Federation (${fedCases.length} queries, 1-hop & 2-hop via hub)

| Metric | Value |
|---|---|
| Federated R@1 | ${fedRes["recall@1"]} |
| Federated R@3 | ${fedRes["recall@3"]} |
| Federated MRR | ${fedRes.mrr} |
| Verified \`openPath\` on disk | ${openTotal - openMissing} / ${openTotal} (${openMissing} missing) |
| Privacy canary leaks (owner \`private_kinds\` + peer \`kinds\`) | ${canaryLeaks} |

## Latency & Context Footprint

| Metric | Value |
|---|---:|
| Cold index build (all 4 repos, writes cache) | ${coldMs} ms |
| Warm cached index load (all 4 repos) | ${warmMs} ms |
| Per-repo local query latency (p50 / p95 over ~${avgItemsPerRepo} items/repo) | ${p50Ms} ms / ${p95Ms} ms |
| \`ax brief --with-peers\` latency (budget 2800 chars) | ${briefMs} ms |
| Single \`ax brief --with-peers\` output (before opening files) | ${sampleBrief.estTokens} tok (vs ${alwaysOnTokens.toLocaleString("en-US")} always-on tok) |

*Note:* Agents typically open 1–2 files referenced by \`openPath\` after pulling a brief, so real task token cost is brief + opened sections rather than the brief alone.

## Cases Outside Top 3 or Triggering a Trap

${misses.length ? misses.map((m) => `- ${m.id} (${m.category}) "${m.q}": rank=${m.rank ?? ">10"}${m.trap ? " TRAP" : ""} · top=${m.top ?? "none"}`).join("\n") : "- None (all local cases ranked in top 3 with 0 traps)."}

## Actual R@1 Misses (Ranked > 1) — \`ax (full, section)\`

${rankGt1.length ? rankGt1.map((m) => `- ${m.id} (${m.category}) "${m.q}": rank=${m.rank ?? ">10"} · top=${m.top ?? "none"}`).join("\n") : "- None (all local cases ranked #1)."}

## What This Does and Does Not Show

- **Does show:** Even across ${stats.markdownFiles} Markdown files (${totalSections} indexed items across 4 repos) saturated with changelogs, incident postmortems, migration notes, FAQs, and 2-hop ADR supersede chains, zero-config lifecycle filtering alone removes anti-resurrection traps with ${warmMs} ms warm loads and ${p50Ms} ms / ${p95Ms} ms (p50 / p95) per-repo query latency. Isolating 0-card, no-synonym, clique-synonym, and full modes makes each layer's marginal lift explicit rather than hiding whether cards or synonyms helped.
- **Does not show:** The Forgemesh workspace is deterministically generated to stress-test scale, noisy distractors, multi-hop supersede chains, and cross-repo privacy filters. Unstructured real-world prose with zero shared vocabulary or aliases is not solved by lexical BM25; for pure semantic recall over messy docs, local hybrid tools such as \`qmd\` (SQLite FTS5 + local GGUF embeddings + reranker) are a better fit.
- **Latency scope:** Local queries run against each query's owning repo (~${avgItemsPerRepo} items on average, not the full 4-repo sum). \`ax brief --with-peers\` queries all reachable peers in-process.
`;

  console.log(md);
  if (process.argv.includes("--write")) {
    writeFileSync(path.join(ROOT, "eval", "SCALE_RESULTS.md"), md);
  }
  if (checkProblems > 0 || axFull.traps > 0 || openMissing > 0 || canaryLeaks > 0) {
    process.exit(1);
  }
} finally {
  rmSync(tmpBase, { recursive: true, force: true });
}
