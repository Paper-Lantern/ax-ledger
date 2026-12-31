#!/usr/bin/env node
// ax-ledger (ax) — Git-native, zero-dependency decision lifecycle ledger for AI coding agents.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBrief } from "../src/core/brief.mjs";
import { checkRepo, formatCheckMarkdown, formatCheckSarif, formatCheckText } from "../src/core/check.mjs";
import { DEFAULT_DOC_MAX, readDoc } from "../src/core/doc.mjs";
import { compareBaseline, fileLevel, formatEvalTable, grepSearcher, loadEvalSet, runEval } from "../src/core/eval.mjs";
import { formatExternalRefLines, mergeWithPeers, readExternalRef, searchPeers } from "../src/core/federation.mjs";
import { buildGraph, filterSubgraph, formatGraphMermaid, formatGraphText, lookupCards, lookupDecisions } from "../src/core/graph.mjs";
import { initRepo } from "../src/core/init.mjs";
import { cardNames, cardPaths, loadCards, loadDecisions, loadManifest, loadOrBuildIndex, normalizeStatus, realPathSafe, repoSynonymMap, safeResolveInside } from "../src/core/manifest.mjs";
import { logMiss, readMisses } from "../src/core/misses.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems, suggestRetry } from "../src/core/search.mjs";
import { buildMapPayload, renderHtmlMap } from "../src/map/render-html.mjs";
import { startMcpServer } from "../src/mcp/server.mjs";

const PKG_VERSION = JSON.parse(
  readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
).version;

const HELP = `ax-ledger (ax) — Git-native decision lifecycle ledger for AI coding agents

Usage:
  ax [--root <dir>] <command> [args] [options]

Commands (English / Korean aliases):
  init | 시작 [--name <n>] [--meaning "<m>"] [--hub <path>] [--force]
      Seed ontology/ax.json, empty concept dir, eval suite, and run a lifecycle audit.
  lookup | 개념 <term> [--with-peers | --함께] [--json]
      Inspect a concept card or ADR decision (including supersede/deprecation tombstones).
  search | 찾기 "<query>" [--kind <k>] [--limit N] [--with-peers | --함께] [--include-superseded] [--json]
      Hybrid BM25 + lifecycle filtering + automatic replacement forwarding. Use -- before flag-like queries.
  brief | 브리핑 "<task>" [--budget N] [--compact] [--with-peers | --함께] [--json]
      Build a character-budgeted pull briefing with deprecation/supersede warnings.
  doc | 문서 <file> [sections...] [--find | --찾기 <word>] [--max N] [--from <line>] [--peer <name>] [--json]
      Read a Markdown outline TOC, selected sections, paginated slice, or in-file matches within a char budget.
  graph | 그래프 [term] [--format text|json|mermaid] [--json]
      Show the concept, decision/ADR, deprecation, and external_refs graph.
  map | 지도 [--out <file>] [--with-eval]
      Generate a self-contained, zero-CDN interactive HTML map.
  check | 점검 [--changed <ref>] [--format text|json|markdown|sarif] [--json]
      Validate schema, path containment, anti-resurrection rules, ADR chains, peers, and coverage.
  eval | 시험 [--file <search_evals.json>] [--baseline <base.json>] [--fail-on-regression] [--json]
      Score ax side-by-side against a raw-doc word-boundary grep baseline (R@1, R@3, R@5, MRR, Traps).
  list | 목록 [--json]
      List concept cards and lifecycle statuses.
  misses | 못찾은말 [--since <iso>] [--json]
      Show logged missed queries.
  mcp
      Start zero-dependency JSON-RPC 2.0 stdio MCP server.

Common options:
  --root <dir>     Target repository root (default: current directory)
  --json           JSON output where supported
  --version, -v    Show version and exit 0
  --help, -h       Show this help and exit 0`;

const COMMAND_ALIAS = Object.assign(Object.create(null), {
  init: "init", "시작": "init",
  lookup: "lookup", "개념": "lookup",
  search: "search", "찾기": "search",
  brief: "brief", "브리핑": "brief",
  doc: "doc", "문서": "doc",
  graph: "graph", "그래프": "graph",
  map: "map", "지도": "map",
  check: "check", "점검": "check",
  eval: "eval", "시험": "eval",
  list: "list", "목록": "list",
  misses: "misses", "못찾은말": "misses",
  mcp: "mcp",
});

const QUERY_CMDS = new Set(["search", "brief", "lookup", "graph"]);

const KNOWN_FLAGS = Object.assign(Object.create(null), {
  "--root": "value",
  "--json": "flag",
  "--with-peers": "flag",
  "--함께": "flag",
  "--include-superseded": "flag",
  "--compact": "flag",
  "--force": "flag",
  "--with-eval": "flag",
  "--fail-on-regression": "flag",
  "--changed": "value",
  "--diff": "value",
  "--kind": "value",
  "--limit": "int",
  "--budget": "int",
  "--format": "value",
  "--out": "value",
  "--file": "value",
  "--baseline": "value",
  "--name": "value",
  "--meaning": "value",
  "--hub": "value",
  "--since": "value",
  "--find": "value",
  "--찾기": "value",
  "--max": "int",
  "--from": "int",
  "--peer": "value",
});

function die(msg, code = 2) {
  console.error(`ax: ${msg}\nRun "ax --help" for usage.`);
  process.exit(code);
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function closestFlag(flag) {
  let best = null;
  let bestDist = 3;
  for (const k of Object.keys(KNOWN_FLAGS)) {
    const d = editDistance(flag, k);
    if (d < bestDist) { bestDist = d; best = k; }
  }
  return best;
}

function applyFlag(opts, flag, spec, inlineVal, argv, idxRef) {
  if (spec === "flag") {
    if (inlineVal !== undefined) die(`Option ${flag} does not accept a value`, 2);
    opts[flag] = true;
    return;
  }
  const v = inlineVal !== undefined ? inlineVal : argv[++idxRef.i];
  if (v === undefined) die(`Missing value for option: ${flag}`, 2);
  if (spec === "int") {
    if (!/^\d+$/.test(v) || Number(v) < 1) die(`${flag} expects a positive integer: "${v}"`, 2);
    opts[flag] = Number(v);
  } else {
    if (!v.trim()) die(`Empty value for option: ${flag}`, 2);
    opts[flag] = v;
  }
}

function parseCli(argv) {
  const opts = {};
  const rest = [];
  let afterDoubleDash = false;
  let activeQueryCmd = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (afterDoubleDash) {
      rest.push(a);
      continue;
    }
    if (a === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (a === "--help" || a === "-h") {
      console.log(HELP);
      process.exit(0);
    }
    if (a === "--version" || a === "-v") {
      console.log(`ax-ledger v${PKG_VERSION}`);
      process.exit(0);
    }
    let flagName = a;
    let inlineVal;
    if (a.startsWith("--") && a.includes("=")) {
      const eq = a.indexOf("=");
      flagName = a.slice(0, eq);
      inlineVal = a.slice(eq + 1);
    }
    const spec = KNOWN_FLAGS[flagName];
    if (spec) {
      const idxRef = { i };
      applyFlag(opts, flagName, spec, inlineVal, argv, idxRef);
      i = idxRef.i;
      continue;
    }
    if (a.startsWith("-") && a !== "-") {
      if (inlineVal !== undefined) {
        const hint = closestFlag(flagName);
        die(`Unknown option: ${flagName}${hint ? ` (did you mean ${hint}?)` : ""}`, 2);
      }
      const hint = a.startsWith("--") ? closestFlag(a) : null;
      if (hint) die(`Unknown option: ${a} (did you mean ${hint}?)`, 2);
      // Allow a single bare flag-like query string (e.g. "ax search --dry-run") when no query words precede it.
      if (activeQueryCmd && rest.length === 1) {
        rest.push(a);
        continue;
      }
      die(`Unknown option: ${a}${activeQueryCmd ? ' (use -- before flag-like query terms)' : ""}`, 2);
    }
    rest.push(a);
    if (rest.length === 1 && COMMAND_ALIAS[a] && QUERY_CMDS.has(COMMAND_ALIAS[a])) {
      activeQueryCmd = true;
    }
  }
  return { opts, rest };
}

function formatCardText(c, manifest, graph, { root = null, callerRoot = root } = {}) {
  const st = normalizeStatus(c.status);
  const paths = cardPaths(c, manifest.path_fields);
  const lines = [`=== Concept: ${c.name}${Array.isArray(c.aka) && c.aka.length ? ` (aka: ${c.aka.join(", ")})` : ""} ===`];
  lines.push(`id: ${c.id} · status: ${st.raw}${st.canonical !== st.raw ? ` (${st.canonical})` : ""} · file: ${c._file}`);
  if (st.canonical === "deprecated" || st.canonical === "superseded") {
    const repl = [...(st.replaced_by ?? []), st.instead].filter(Boolean).join(" · ");
    lines.push(`⚠ ${st.canonical.toUpperCase()} — replacement: ${repl || "none specified"}`);
  }
  if (c.meaning) lines.push(`meaning: ${c.meaning}`);
  if (paths.length) lines.push(`sources: ${paths.join(", ")}`);
  const out = (graph.out.get(c.id) ?? []).map((e) => `${graph.nodes.get(e.to)?.name ?? e.to} (${e.to}, ${e.field})`);
  const inc = (graph.incoming.get(c.id) ?? []).map((e) => `${graph.nodes.get(e.from)?.name ?? e.from} (${e.from}, ${e.field})`);
  if (out.length) lines.push(`outgoing: ${out.join(", ")}`);
  if (inc.length) lines.push(`incoming: ${inc.join(", ")}`);
  if (Array.isArray(c.external_refs) && c.external_refs.length) {
    lines.push("external_refs:");
    for (const r of c.external_refs) {
      const preview = r.show === true && root ? readExternalRef(r, { root, callerRoot, manifest }) : null;
      lines.push(...formatExternalRefLines(r, preview));
    }
  }
  return lines.join("\n");
}

function terminalActiveDecisionIds(d, decisions = []) {
  const byId = new Map();
  for (const x of decisions) {
    if (x?.id) byId.set(String(x.id).toUpperCase(), x);
  }
  const seen = new Set([String(d.id ?? "").toUpperCase()]);
  const queue = (d.supersededBy ?? []).map((x) => String(x).toUpperCase());
  const terminals = [];
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (node && (node.supersededBy?.length || node.statusCanonical === "superseded" || node.statusCanonical === "deprecated")) {
      for (const nxt of node.supersededBy ?? []) queue.push(String(nxt).toUpperCase());
    } else if (node) {
      terminals.push(node.id);
    }
  }
  return [...new Set(terminals)];
}

function formatDecisionText(d, graph, decisions = []) {
  const lines = [`=== Decision: ${d.title} ===`];
  lines.push(`id: ${d.id} · status: ${d.statusCanonical}${d.status && d.status !== d.statusCanonical ? ` (${d.status})` : ""} · file: ${d.file}`);
  if (d.supersededBy?.length || d.statusCanonical === "superseded") {
    const directIds = (d.supersededBy ?? []).map((x) => String(x));
    const repl = [...directIds, ...(d.replacedByFiles ?? [])].join(", ") || "none specified";
    const terminals = terminalActiveDecisionIds(d, decisions);
    const extra = terminals.length && terminals.some((t) => !directIds.map((x) => x.toUpperCase()).includes(String(t).toUpperCase()))
      ? ` (active terminal: ${terminals.join(", ")})`
      : "";
    lines.push(`⚠ SUPERSEDED — replacement: ${repl}${extra}`);
  } else if (d.statusCanonical === "deprecated") {
    lines.push("⚠ DEPRECATED — do not resurrect this decision");
  }
  if (d.supersedes?.length) lines.push(`supersedes: ${d.supersedes.join(", ")}`);
  const out = (graph.out.get(d.id) ?? []).map((e) => `${graph.nodes.get(e.to)?.name ?? e.to} (${e.to}, ${e.field})`);
  const inc = (graph.incoming.get(d.id) ?? []).map((e) => `${graph.nodes.get(e.from)?.name ?? e.from} (${e.from}, ${e.field})`);
  if (out.length) lines.push(`outgoing: ${out.join(", ")}`);
  if (inc.length) lines.push(`incoming: ${inc.join(", ")}`);
  if (d.text) lines.push(`summary: ${d.text.slice(0, 280)}${d.text.length > 280 ? "…" : ""}`);
  return lines.join("\n");
}

function statusBadge(it) {
  const t = String(it.title ?? "").toLowerCase();
  if (it.statusCanonical === "deprecated" && !t.includes("(deprecated)") && !t.includes("(폐지)") && !t.includes("(폐기)")) {
    return " [DEPRECATED]";
  }
  if ((it.statusCanonical === "superseded" || it.supersededBy?.length) && !t.includes("(superseded)") && !t.includes("(대체됨)")) {
    return " [SUPERSEDED]";
  }
  return "";
}

const { opts, rest } = parseCli(process.argv.slice(2));
const root = realPathSafe(opts["--root"] || process.cwd());
const callerRoot = process.env.AX_CALLER_ROOT ? realPathSafe(process.env.AX_CALLER_ROOT) : root;
const cmdLabel = process.env.AX_CMD || "ax";
const asJson = Boolean(opts["--json"]);
const withPeers = Boolean(opts["--with-peers"] || opts["--함께"]);

const first = rest[0];
if (!first) {
  console.log(HELP);
  process.exit(0);
}
const cmd = COMMAND_ALIAS[first];
if (!cmd) die(`Unknown command: ${first}`, 2);
const args = rest.slice(1);

// Validate --root exists for all commands (never emit AX_CHECK_OK or mkdir on a typoed path).
if (!existsSync(root) || !statSync(root).isDirectory()) {
  die(`Target repository directory does not exist: ${root}`, 2);
}

if (cmd === "mcp") {
  startMcpServer(root);
} else if (cmd === "init") {
  const res = initRepo(root, { name: opts["--name"], meaning: opts["--meaning"], hub: opts["--hub"] ?? null, force: Boolean(opts["--force"]) });
  console.log(asJson ? JSON.stringify(res, null, 2) : res.message);
} else if (cmd === "check") {
  const changedBase = opts["--changed"] ?? opts["--diff"] ?? null;
  const res = checkRepo(root, { changedBase });
  const fmt = asJson ? "json" : (opts["--format"] || "text");
  if (fmt === "json") console.log(JSON.stringify(res, null, 2));
  else if (fmt === "markdown") console.log(formatCheckMarkdown(res));
  else if (fmt === "sarif") console.log(formatCheckSarif(res));
  else if (fmt === "text") console.log(formatCheckText(res));
  else die(`Invalid --format: ${fmt} (expected text|json|markdown|sarif)`, 2);
  process.exit(res.ok ? 0 : 1);
} else if (cmd === "list") {
  const { manifest } = loadManifest(root);
  const { cards } = loadCards(root, manifest);
  if (asJson) {
    console.log(JSON.stringify(cards.map((c) => ({ id: c.id, name: c.name, kind: c.kind ?? null, status: normalizeStatus(c.status), file: c._file })), null, 2));
  } else if (!cards.length) {
    console.log(`No concept cards found in ${manifest.name}. (Zero-JSON ADR/Markdown lifecycle is active.)`);
  } else {
    for (const c of cards) {
      const st = normalizeStatus(c.status);
      console.log(`- [${c.kind ?? "concept"}] ${c.name} (${c.id}, ${st.raw}) — ${c._file}`);
    }
  }
} else if (cmd === "graph") {
  const { manifest } = loadManifest(root);
  const { cards } = loadCards(root, manifest);
  const { decisions } = loadDecisions(root, manifest);
  const graph = buildGraph(cards, { decisions, edgeFields: manifest.edge_fields, pathFields: manifest.path_fields });
  const term = args.join(" ").trim() || null;
  const fmt = asJson ? "json" : (opts["--format"] || "text");
  if (fmt === "json") {
    const sub = filterSubgraph(graph, term, { cards, decisions });
    console.log(JSON.stringify(sub, null, 2));
  } else if (fmt === "mermaid") {
    console.log(formatGraphMermaid(graph, { term, cards, decisions }));
  } else if (fmt === "text") {
    console.log(formatGraphText(manifest.name, graph, { term, cards, decisions }));
  } else {
    die(`Invalid --format: ${fmt} (expected text|json|mermaid)`, 2);
  }
} else if (cmd === "map") {
  const outPath = path.resolve(process.cwd(), opts["--out"] || "ax-map.html");
  mkdirSync(path.dirname(outPath), { recursive: true });
  const payload = buildMapPayload(root, { withEval: Boolean(opts["--with-eval"]) });
  writeFileSync(outPath, renderHtmlMap(payload));
  console.log(`AX_MAP_OK out=${outPath} nodes=${payload.nodes.length} edges=${payload.edges.length}`);
} else if (cmd === "misses") {
  const rows = readMisses(root, { since: opts["--since"] || null });
  if (asJson) console.log(JSON.stringify(rows, null, 2));
  else if (!rows.length) console.log("No logged misses.");
  else for (const r of rows) console.log(`- "${r.q}" (${r.count}x, last=${r.last}, ${r.kinds.join("/")})`);
} else if (cmd === "brief") {
  const query = args.join(" ").trim();
  if (!query) die("brief requires a task or topic query", 2);
  const br = buildBrief(root, query, {
    compact: Boolean(opts["--compact"]),
    budget: opts["--budget"] ?? (opts["--compact"] ? 1800 : 2800),
    withPeers,
    callerRoot,
  });
  console.log(asJson ? JSON.stringify(br, null, 2) : br.text);
} else if (cmd === "doc") {
  const [fileArg, ...sectionArgs] = args;
  if (!fileArg) die("doc requires a file path", 2);
  const res = readDoc(root, fileArg, {
    sections: sectionArgs,
    find: opts["--find"] ?? opts["--찾기"] ?? null,
    fromLine: opts["--from"] ?? null,
    maxChars: opts["--max"] ?? DEFAULT_DOC_MAX,
    peer: opts["--peer"] ?? null,
    cmdLabel,
  });
  if (res.exitCode === 2 && !asJson) die(res.error || res.text, 2);
  console.log(asJson ? JSON.stringify(res, null, 2) : res.text);
  process.exit(res.exitCode ?? (res.ok ? 0 : 1));
} else if (cmd === "eval") {
  const { manifest } = loadManifest(root);
  let evalFile;
  if (opts["--file"]) {
    evalFile = path.resolve(process.cwd(), opts["--file"]);
  } else {
    evalFile = safeResolveInside(root, manifest.search_eval);
    if (!evalFile) die(`Eval path in manifest escapes repository root: ${manifest.search_eval}`, 2);
  }
  if (!existsSync(evalFile)) die(`Eval file not found: ${opts["--file"] || path.relative(root, evalFile)}`, 1);
  const { data, errs } = loadEvalSet(evalFile);
  if (errs.length) die(`Eval file invalid:\n${errs.join("\n")}`, 1);

  const { cards } = loadCards(root, manifest);
  const items = loadOrBuildIndex(root, { manifest, cards });
  const syn = repoSynonymMap(cards);
  const axSearch = (q) => {
    const raw = scoreItems(items, q, { synonymMap: syn, limit: 10 });
    const { forwarded } = findSuppressedAndForward(items, q, { synonymMap: syn, limit: 3 });
    return mergeForwarded(raw, forwarded, { limit: 10 }).map((r) => ({ file: r.item.file, title: r.item.title }));
  };
  const axSection = runEval(data.cases, axSearch);
  const axFile = runEval(data.cases, (q) => fileLevel(axSearch(q)), { fileOnly: true });
  const grepRes = runEval(data.cases, grepSearcher(items), { fileOnly: true });
  const report = { "ax (section)": axSection, "ax (file)": axFile, "grep baseline (file)": grepRes };

  let baselineCheck = null;
  if (opts["--baseline"]) {
    const baseFile = path.resolve(process.cwd(), opts["--baseline"]);
    if (!existsSync(baseFile)) die(`Baseline file not found: ${opts["--baseline"]}`, 2);
    const baseJson = JSON.parse(readFileSync(baseFile, "utf8"));
    const baseMetrics = baseJson.report?.["ax (section)"] ?? baseJson["ax (section)"] ?? baseJson;
    baselineCheck = compareBaseline(axSection, baseMetrics);
  }

  const displaySet = path.relative(root, evalFile).replace(/\\/g, "/");
  if (asJson) {
    console.log(JSON.stringify({ set: displaySet, n: data.cases.length, report, baselineCheck }, null, 2));
  } else {
    console.log(`Eval [${manifest.name}] ${displaySet} · ${data.cases.length} cases\n`);
    console.log(formatEvalTable(report));
    const misses = axSection.rows.filter((r) => !r.rank || r.rank > 3 || r.trap);
    if (misses.length) {
      console.log("\nCases outside top 3 or triggering a trap:");
      for (const m of misses) console.log(`- ${m.id} "${m.q}": rank=${m.rank ?? ">10"}${m.trap ? " TRAP" : ""} · top=${m.top ?? "none"}`);
    }
    if (baselineCheck) {
      console.log(`\nBaseline comparison: ${baselineCheck.ok ? "OK" : "REGRESSION"} (${JSON.stringify(baselineCheck.deltas)})`);
      for (const reg of baselineCheck.regressions) console.error(`REGRESSION ${reg}`);
    }
  }
  if (opts["--fail-on-regression"] && baselineCheck && !baselineCheck.ok) process.exit(1);
} else if (cmd === "search") {
  const query = args.join(" ").trim();
  if (!query) die("search requires a query", 2);
  const { manifest } = loadManifest(root);
  const { cards } = loadCards(root, manifest);
  const items = loadOrBuildIndex(root, { manifest, cards });
  const syn = repoSynonymMap(cards);
  const limit = opts["--limit"] ?? 10;
  const kind = opts["--kind"] || "all";
  const includeSuperseded = Boolean(opts["--include-superseded"]);

  const ownRaw = scoreItems(items, query, {
    synonymMap: syn,
    kind,
    limit,
    includeSuperseded,
  });
  const { warnings: ownWarnings, forwarded } = includeSuperseded
    ? { warnings: [], forwarded: [] }
    : findSuppressedAndForward(items, query, { synonymMap: syn, limit: 3 });

  const own = mergeForwarded(ownRaw, forwarded, { kind, limit });
  const ownMapped = own.map((r) => ({
    ...r,
    source: manifest.name,
    repoRoot: root,
    relFile: r.item.relFile ?? r.item.file,
    openPath: r.item.relFile ?? r.item.file,
  }));

  const shouldPeers = withPeers && manifest.peers?.length;
  const peerRuns = shouldPeers
    ? searchPeers(root, manifest.peers, query, { limit, kind, includeSuperseded, callerRoot })
    : [];
  const allWarnings = [...ownWarnings, ...peerRuns.flatMap((r) => r.warnings ?? [])];
  const results = shouldPeers ? mergeWithPeers(manifest.name, ownMapped, peerRuns, { limit }) : ownMapped;

  if (!results.length || results.every((r) => r.weak)) {
    logMiss(root, { q: query, tool: "ax search", kind: results.length ? "weak" : "none" });
  }

  if (asJson) {
    console.log(JSON.stringify({ query, repo: manifest.name, warnings: allWarnings, results }, null, 2));
  } else {
    if (allWarnings.length) {
      for (const w of allWarnings) console.log(`⚠ ${w.text}`);
    }
    if (!results.length) {
      const retry = suggestRetry(query, cardNames(cards));
      console.log(`No results for "${query}".${retry.length ? ` Retry suggestions: ${retry.join(", ")}` : ""}`);
      if (allWarnings.length) console.log("Pass --include-superseded to inspect retired records.");
    } else {
      const allWeak = results.every((r) => r.weak);
      if (allWeak) console.log(`No strong matches for "${query}" (showing weak matches only).`);
      results.forEach((r, i) => {
        const it = r.item ?? {};
        const loc = it.line ? `${r.openPath}:${it.line}` : r.openPath;
        const src = shouldPeers ? `[${r.source}] ` : "";
        const warn = statusBadge(it);
        const snippet = String(it.text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
        const staleLines = (it.staleDecisionRefs ?? []).map((ref) => {
          const repl = ref.replacements?.length ? ` (→ ${ref.replacements.join(", ")})` : "";
          return `\n   ⚠ cites retired decision ${ref.id}${repl} — may need archive/replaced_by`;
        }).join("");
        console.log(`${i + 1}. ${src}[${it.kind}] ${it.title}${warn} (score=${r.score}, ${r.weak ? "weak" : `matched: ${(r.matched ?? []).join(", ") || "name"}`}, ${loc})\n   ${snippet}${snippet.length >= 200 ? "…" : ""}${staleLines}`);
      });
      if (allWarnings.length) console.log(`(${allWarnings.length} deprecated/superseded match${allWarnings.length > 1 ? "es" : ""} hidden — pass --include-superseded to show)`);
      if (manifest.peers?.length && !shouldPeers) {
        console.log(`Peers: ${manifest.peers.map((p) => `${p.name}${p.hint ? ` (${p.hint})` : ""}`).join(" · ")} — pass --with-peers to include`);
      }
    }
  }
} else {
  // lookup (supports both concept cards and ADR/decision IDs)
  const term = args.join(" ").trim();
  if (!term) die("lookup requires a concept or decision term", 2);
  const { manifest } = loadManifest(root);
  const { cards } = loadCards(root, manifest);
  const { decisions } = loadDecisions(root, manifest);
  const graph = buildGraph(cards, { decisions, edgeFields: manifest.edge_fields, pathFields: manifest.path_fields });
  const cardRes = lookupCards(cards, term);
  const decHits = lookupDecisions(decisions, term);

  if (cardRes.cards.length || decHits.length) {
    let peerHits = [];
    if (withPeers && manifest.peers?.length) {
      const runs = searchPeers(root, manifest.peers, term, { limit: 4, callerRoot });
      peerHits = runs.flatMap((r) => r.results.filter((x) => !x.weak)).slice(0, 4);
    }
    if (asJson) {
      console.log(JSON.stringify({
        match: cardRes.cards.length ? cardRes.match : "decision",
        cards: cardRes.cards.map(({ _root, ...c }) => ({
          ...c,
          ...(Array.isArray(c.external_refs)
            ? {
              external_refs: c.external_refs.map((r) => (
                r?.show === true
                  ? { ...r, preview: readExternalRef(r, { root, callerRoot, manifest }) }
                  : r
              )),
            }
            : {}),
        })),
        decisions: decHits,
        ...(withPeers ? { peerMatches: peerHits } : {}),
      }, null, 2));
    } else {
      const blocks = [
        ...cardRes.cards.map((c) => formatCardText(c, manifest, graph, { root, callerRoot })),
        ...decHits.map((d) => formatDecisionText(d, graph, decisions)),
      ];
      console.log(blocks.join("\n\n"));
      if (peerHits.length) {
        console.log("\nRelated peer matches:");
        for (const h of peerHits) console.log(`- [${h.source}] ${h.item?.title ?? ""} (${h.openPath})`);
      }
    }
  } else {
    const items = loadOrBuildIndex(root, { manifest, cards });
    const syn = repoSynonymMap(cards);
    const ownRaw = scoreItems(items, term, { synonymMap: syn, limit: 5 });
    const { warnings: ownWarnings, forwarded } = findSuppressedAndForward(items, term, { synonymMap: syn, limit: 3 });
    const own = mergeForwarded(ownRaw, forwarded, { limit: 5 })
      .map((r) => ({ ...r, source: manifest.name, repoRoot: root, relFile: r.item.relFile ?? r.item.file, openPath: r.item.relFile ?? r.item.file }));
    const ownWeak = !own.length || own.every((r) => r.weak);
    let results = own;
    let allWarnings = ownWarnings;
    let usedPeers = false;
    if (withPeers && manifest.peers?.length) {
      const runs = searchPeers(root, manifest.peers, term, { limit: 5, callerRoot });
      allWarnings = [...ownWarnings, ...runs.flatMap((r) => r.warnings ?? [])];
      results = mergeWithPeers(manifest.name, own, runs, { limit: 5 });
      usedPeers = true;
    }
    const allWeak = !results.length || results.every((r) => r.weak);
    if (allWeak) logMiss(root, { q: term, tool: "ax lookup", kind: results.length ? "weak" : "none" });
    const hint = !allWeak
      ? `Hint: if "${term}" is a recurring term, add it to aliases/aka (see skills/ax-ledger-care/SKILL.md).`
      : null;
    if (asJson) {
      console.log(JSON.stringify({ match: "none", warnings: allWarnings, fallback: results, ...(hint ? { hint } : {}) }, null, 2));
    } else if (!results.length) {
      for (const w of allWarnings) console.log(`⚠ ${w.text}`);
      console.log(`No concept card or decision matching "${term}".`);
      if (!withPeers && ownWeak && manifest.peers?.length) {
        console.log(`Peers available: ${manifest.peers.map((p) => p.name).join(" · ")} — pass --with-peers to include`);
      }
      process.exit(1);
    } else {
      for (const w of allWarnings) console.log(`⚠ ${w.text}`);
      console.log(`No exact concept card or decision for "${term}".${usedPeers ? " Closest matches across connected repos:" : " Closest local matches:"}`);
      results.forEach((r, i) => {
        const it = r.item ?? {};
        console.log(`${i + 1}. [${r.source}] [${it.kind}] ${it.title} (${it.line ? `${r.openPath}:${it.line}` : r.openPath})`);
      });
      if (hint) console.log(hint);
      if (!withPeers && ownWeak && manifest.peers?.length) {
        console.log(`Peers available: ${manifest.peers.map((p) => p.name).join(" · ")} — pass --with-peers to include`);
      }
    }
  }
}
