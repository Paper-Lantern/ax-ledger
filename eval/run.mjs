#!/usr/bin/env node
// Reproducible ablation & federated benchmark runner over examples/acme-workspace/.
// Usage: node eval/run.mjs [--write]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBrief } from "../src/core/brief.mjs";
import { fileLevel, formatEvalTable, grepSearcher, runEval } from "../src/core/eval.mjs";
import { expandPeersForHub, mergeWithPeers, searchPeers } from "../src/core/federation.mjs";
import { alwaysOnTokenTax, autoDiscoverSources, collectFiles, loadCards, loadManifest, loadOrBuildIndex, repoSynonymMap } from "../src/core/manifest.mjs";
import { estimateTokens } from "../src/core/markdown.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems } from "../src/core/search.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.join(ROOT, "examples", "acme-workspace");
const SUITE = JSON.parse(readFileSync(path.join(ROOT, "eval", "suite.json"), "utf8"));

const repos = ["platform-hub", "core-engine", "web-app"];
const cache = new Map();
for (const r of repos) {
  const dir = path.join(WS, r);
  const { manifest } = loadManifest(dir);
  const { cards } = loadCards(dir, manifest);
  const items = loadOrBuildIndex(dir, { manifest, cards, useCache: false });
  // True zero-config index: ignore ontology/ax.json and concept cards entirely.
  const disc = autoDiscoverSources(dir);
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
  const zeroConfigItems = loadOrBuildIndex(dir, { manifest: zeroManifest, cards: [], useCache: false });
  const flatItems = zeroConfigItems.map((it) => ({ ...it, authority: 1.0 }));
  cache.set(r, {
    dir,
    manifest,
    cards,
    items,
    zeroConfigItems,
    flatItems,
    synUni: repoSynonymMap(cards, { mode: "unidirectional" }),
    synClique: repoSynonymMap(cards, { mode: "clique" }),
  });
}

const localCases = SUITE.cases.filter((c) => c.category !== "federated");
const fedCases = SUITE.cases.filter((c) => c.category === "federated");

function evalConfig(cases, fn, { fileOnly = false } = {}) {
  return runEval(cases, fn, { k: 10, fileOnly });
}

function searchWithFwd(pool, q, syn, opts = {}) {
  const raw = scoreItems(pool, q, { synonymMap: syn, limit: 10, ...opts });
  if (opts.includeSuperseded || opts.useSupersedeDecay === false) return raw;
  const { forwarded } = findSuppressedAndForward(pool, q, { synonymMap: syn, limit: 3 });
  return mergeForwarded(raw, forwarded, { limit: 10 });
}

const grepRes = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  return grepSearcher(cache.get(c.repo).items)(q);
}, { fileOnly: true });

const bm25Only = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return scoreItems(entry.flatItems, q, { synonymMap: new Map(), limit: 10, useCoverageWeight: false, useSupersedeDecay: false, includeSuperseded: true })
    .map((r) => ({ file: r.item.file, title: r.item.title }));
});

const zeroConfigLifecycle = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return searchWithFwd(entry.zeroConfigItems, q, new Map(), { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
    .map((r) => ({ file: r.item.file, title: r.item.title }));
});

const cardsNoSyn = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return searchWithFwd(entry.items, q, new Map(), { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
    .map((r) => ({ file: r.item.file, title: r.item.title }));
});

const cardsClique = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return searchWithFwd(entry.items, q, entry.synClique, { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
    .map((r) => ({ file: r.item.file, title: r.item.title }));
});

const axFull = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return searchWithFwd(entry.items, q, entry.synUni, { useCoverageWeight: true, useSupersedeDecay: true, includeSuperseded: false })
    .map((r) => ({ file: r.item.file, title: r.item.title }));
});

const axFullFile = evalConfig(localCases, (q) => {
  const c = localCases.find((x) => x.q === q);
  const entry = cache.get(c.repo);
  return fileLevel(searchWithFwd(entry.items, q, entry.synUni).map((r) => ({ file: r.item.file, title: r.item.title })));
}, { fileOnly: true });

// Cross-repo federated check + openPath existence + privacy canary check
let openTotal = 0;
let openMissing = 0;
const fedRes = evalConfig(fedCases, (q) => {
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
});

// Privacy boundary canary: querying from platform-hub for private-notes canary must return 0 private items / canary content.
const hubEntry = cache.get("platform-hub");
const canaryRuns = searchPeers(hubEntry.dir, expandPeersForHub(hubEntry.dir, hubEntry.manifest.peers), "PRIVATE_BOUNDARY_CANARY_TOKEN", { limit: 5, callerRoot: hubEntry.dir });
const canaryLeaks = canaryRuns.flatMap((r) => r.results).filter((r) => r.item?.kind === "private" || JSON.stringify(r.item ?? {}).includes("PRIVATE_BOUNDARY_CANARY_TOKEN")).length;

// Honest token measurements: actual always-on instruction files (AGENTS.md/CLAUDE.md), total corpus, and a single pull brief.
let totalCorpusTokens = 0;
let alwaysOnTokens = 0;
for (const r of repos) {
  const dir = cache.get(r).dir;
  alwaysOnTokens += alwaysOnTokenTax(dir).totalTokens;
  for (const f of collectFiles(dir, { recursive: true, maxDepth: 4, ext: ".md" })) {
    totalCorpusTokens += estimateTokens(readFileSync(f, "utf8"));
  }
}
const sampleBrief = buildBrief(hubEntry.dir, "prevent dropped webhook notifications on restart", { withPeers: true, budget: 2800, writeCache: false });

// Per-category breakdown for ax (full)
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

const md = `# Benchmark Results — \`examples/acme-workspace\`

Re-run: \`node eval/run.mjs\` (zero network calls, deterministic, Node 18+ stdlib only).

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

## Context Footprint

| Measurement | Estimated Tokens |
|---|---:|
| Always-on instruction files (\`AGENTS.md\` / \`CLAUDE.md\`) across 3 repos | ${alwaysOnTokens} tok |
| Single \`ax brief --with-peers\` (budget 2800 chars, before opening files) | ${sampleBrief.estTokens} tok |
| Total workspace Markdown corpus (reference only — not loaded always-on) | ${totalCorpusTokens} tok |

*Note:* Agents typically open 1–2 files referenced by \`openPath\` after pulling a brief, so real task token cost is brief + opened sections rather than the brief alone.

## Cases Outside Top 3 or Triggering a Trap

${misses.length ? misses.map((m) => `- ${m.id} (${m.category}) "${m.q}": rank=${m.rank ?? ">10"}${m.trap ? " TRAP" : ""} · top=${m.top ?? "none"}`).join("\n") : "- None (all local cases ranked in top 3 with 0 traps)."}

## What This Does and Does Not Show

- **Does show:** Separating lifecycle parsing (0-card zero-config) from concept curation and synonym expansion lets you measure what each layer actually contributes. Lifecycle filtering removes retired-design traps against deduplicated word-boundary \`grep\` and plain BM25; owner-side \`private_kinds\` keeps internal drafts out of federated results; every returned \`openPath\` resolves on disk.
- **Does not show:** \`examples/acme-workspace\` is a compact 3-repository fixture designed to test specific failure modes (superseded ADRs, deprecated docs, camelCase/snake_case symbols, bilingual queries, and cross-repo hops). On small clean repos, 0-card zero-config may already match or trail curated cards by a tiny margin — cards primarily pay off when cross-file aliases, deprecated plain Markdown docs, or \`external_refs\` matter.
- **Where \`ax\` trades off against other tools:** Unlike Mem0, Zep/Graphiti, or Letta, \`ax\` does not extract memory from chat transcripts in the background. Unlike \`qmd\` or vector-first RAG, \`ax\` ships zero neural/GGUF embeddings and trades pure paraphrase recall for zero dependencies, Git-reviewed truth, and deterministic CI checks.
`;

console.log(md);
if (process.argv.includes("--write")) {
  writeFileSync(path.join(ROOT, "eval", "RESULTS.md"), md);
}
if (axFull.traps > 0 || openMissing > 0 || canaryLeaks > 0) {
  process.exit(1);
}
