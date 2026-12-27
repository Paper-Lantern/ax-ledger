// Self-contained, zero-CDN interactive HTML explorer for concept cards, decisions/ADRs,
// deprecation tombstones, cross-repo external_refs, evals vs grep, and health checks.
// Zero dependencies (Node 18+ standard library only).
import { existsSync } from "node:fs";
import path from "node:path";
import { checkRepo } from "../core/check.mjs";
import { fileLevel, grepSearcher, loadEvalSet, runEval } from "../core/eval.mjs";
import { buildGraph } from "../core/graph.mjs";
import { alwaysOnTokenTax, cardPaths, loadCards, loadDecisions, loadManifest, loadOrBuildIndex, normalizeStatus, realPathSafe, repoSynonymMap, safeResolveInside } from "../core/manifest.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems } from "../core/search.mjs";

function escapeScriptJson(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function buildMapPayload(root, { withEval = false } = {}) {
  const absRoot = realPathSafe(root);
  const { manifest } = loadManifest(absRoot);
  const { cards } = loadCards(absRoot, manifest);
  const { decisions } = loadDecisions(absRoot, manifest);
  const graph = buildGraph(cards, { decisions, edgeFields: manifest.edge_fields, pathFields: manifest.path_fields });
  const tax = alwaysOnTokenTax(absRoot);
  const health = checkRepo(absRoot);

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const nodes = [...graph.nodes.values()].map((n) => {
    const c = cardById.get(n.id);
    return {
      ...n,
      paths: c ? cardPaths(c, manifest.path_fields) : (n.file ? [n.file] : []),
      external_refs: Array.isArray(c?.external_refs) ? c.external_refs : [],
      outDeg: graph.out.get(n.id)?.length ?? 0,
      inDeg: graph.incoming.get(n.id)?.length ?? 0,
    };
  });

  let evalData = null;
  if (withEval && manifest.search_eval) {
    const evalPath = safeResolveInside(absRoot, manifest.search_eval);
    if (evalPath && existsSync(evalPath)) {
      const { data, errs } = loadEvalSet(evalPath);
      if (!errs.length && data.cases?.length) {
        const items = loadOrBuildIndex(absRoot, { manifest, cards });
        const syn = repoSynonymMap(cards);
        const searchFn = (q) => {
          const ownRaw = scoreItems(items, q, { synonymMap: syn, limit: 10 });
          const { forwarded } = findSuppressedAndForward(items, q, { synonymMap: syn, limit: 3 });
          return mergeForwarded(ownRaw, forwarded, { limit: 10 }).map((r) => ({ file: r.item.file, title: r.item.title }));
        };
        const axRes = runEval(data.cases, searchFn);
        const axFile = runEval(data.cases, (q) => fileLevel(searchFn(q)), { fileOnly: true });
        const grepRes = runEval(data.cases, grepSearcher(items), { fileOnly: true });
        evalData = { set: manifest.search_eval, n: data.cases.length, axSection: axRes, axFile, grep: grepRes };
      }
    }
  }

  return {
    repo: manifest.name,
    meaning: manifest.meaning || "",
    generatedAt: new Date().toISOString().slice(0, 10),
    zeroConfig: manifest.zeroConfig,
    nodes,
    edges: graph.edges,
    peers: manifest.peers ?? [],
    tokenTax: tax,
    stats: {
      concepts: nodes.filter((n) => n.type === "concept").length,
      activeConcepts: nodes.filter((n) => n.type === "concept" && n.status === "active").length,
      deprecatedConcepts: nodes.filter((n) => n.type === "concept" && n.status === "deprecated").length,
      decisions: nodes.filter((n) => n.type === "decision").length,
      supersededDecisions: nodes.filter((n) => n.type === "decision" && (n.status === "superseded" || n.status === "deprecated")).length,
      externalRefs: nodes.filter((n) => n.type === "external").length,
      edges: graph.edges.length,
      orphans: nodes.filter((n) => n.type !== "external" && n.outDeg === 0 && n.inDeg === 0).length,
      problems: health.problems.length,
      warnings: health.warnings.length,
      skipped: health.skipped.length,
    },
    health: {
      ok: health.ok,
      problems: health.problems,
      warnings: health.warnings,
      skipped: health.skipped,
    },
    eval: evalData,
  };
}

export function renderHtmlMap(payload) {
  const json = escapeScriptJson(payload);
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>ax map — ${String(payload.repo).replace(/</g, "&lt;")}</title>
<style>
  :root {
    --bg: #f6f5f1;
    --surface: #ffffff;
    --surface-2: #efede7;
    --border: #d9d6cd;
    --ink: #1d1d1b;
    --muted: #66635b;
    --accent: #246353;
    --accent-bg: #e8f3ef;
    --dep: #b34234;
    --dep-bg: #fdedea;
    --dec: #30558b;
    --dec-bg: #eaf0fa;
    --ext: #7c6737;
    --ext-bg: #f7f1e1;
    --edge: #aaa69c;
    --shadow: 0 2px 12px rgba(20, 20, 18, 0.06);
  }
  [data-theme="dark"] {
    --bg: #151614;
    --surface: #1d1f1c;
    --surface-2: #262924;
    --border: #353832;
    --ink: #ecebe4;
    --muted: #9f9b90;
    --accent: #5bb89f;
    --accent-bg: #19312a;
    --dep: #e07667;
    --dep-bg: #361e1b;
    --dec: #7ca7e6;
    --dec-bg: #1c293c;
    --ext: #d6bc78;
    --ext-bg: #30291a;
    --edge: #5f635a;
    --shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
    background: var(--bg); color: var(--ink); font-size: 14px; line-height: 1.45;
  }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 14px 20px; background: var(--surface); border-bottom: 1px solid var(--border);
  }
  header h1 { margin: 0; font-size: 17px; letter-spacing: -0.02em; }
  header .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
  button {
    border: 1px solid var(--border); background: var(--surface); color: var(--ink);
    padding: 6px 10px; border-radius: 6px; font-size: 12px; cursor: pointer;
  }
  button:hover { background: var(--surface-2); }
  button.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .kpis {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px;
    padding: 12px 20px; border-bottom: 1px solid var(--border); background: var(--surface-2);
  }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
  .kpi .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi .val { font-size: 20px; font-weight: 700; margin-top: 2px; }
  .kpi .note { font-size: 11px; color: var(--muted); }
  .toolbar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 10px 20px; border-bottom: 1px solid var(--border); background: var(--surface);
  }
  input[type="search"] {
    padding: 6px 10px; border: 1px solid var(--border); border-radius: 6px;
    background: var(--bg); color: var(--ink); min-width: 220px; font-size: 13px;
  }
  main { display: grid; grid-template-columns: 1fr 340px; min-height: 540px; height: calc(100vh - 210px); }
  @media (max-width: 900px) { main { grid-template-columns: 1fr; height: auto; } }
  .canvas-wrap { position: relative; overflow: hidden; background: var(--bg); }
  svg { width: 100%; height: 100%; cursor: grab; display: block; }
  svg:active { cursor: grabbing; }
  .legend {
    position: absolute; left: 12px; bottom: 12px; display: flex; gap: 12px; flex-wrap: wrap;
    background: var(--surface); border: 1px solid var(--border); border-radius: 6px;
    padding: 6px 10px; font-size: 11px; color: var(--muted); box-shadow: var(--shadow);
  }
  .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
  aside {
    border-left: 1px solid var(--border); background: var(--surface); padding: 14px 16px;
    overflow-y: auto;
  }
  .badge {
    display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 99px; font-weight: 600;
  }
  .b-active { background: var(--accent-bg); color: var(--accent); }
  .b-deprecated, .b-superseded { background: var(--dep-bg); color: var(--dep); }
  .b-decision { background: var(--dec-bg); color: var(--dec); }
  .b-external { background: var(--ext-bg); color: var(--ext); }
  .panel-sec { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); }
  .panel-sec h3 { margin: 0 0 6px; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  ul.clean { list-style: none; padding: 0; margin: 0; }
  ul.clean li { padding: 3px 0; font-size: 12px; word-break: break-word; }
  .edge-link { color: var(--accent); cursor: pointer; text-decoration: underline; }
  .warn-box { background: var(--dep-bg); color: var(--dep); padding: 8px 10px; border-radius: 6px; font-size: 12px; margin-top: 8px; }
  .below { padding: 16px 20px 32px; display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; box-shadow: var(--shadow); }
  .card h2 { margin: 0 0 10px; font-size: 14px; }
  .bar-row { display: grid; grid-template-columns: 110px 1fr 48px; align-items: center; gap: 8px; margin: 6px 0; font-size: 12px; }
  .bar-track { background: var(--surface-2); border-radius: 4px; height: 10px; overflow: hidden; }
  .bar-fill { height: 100%; background: var(--accent); }
  .bar-fill.grep { background: var(--muted); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; border-bottom: 1px solid var(--border); padding: 4px 6px; }
  th { color: var(--muted); font-weight: 600; }
</style>
</head>
<body>
<header>
  <div>
    <h1 id="repo-title">ax map</h1>
    <div class="sub" id="repo-sub"></div>
  </div>
  <div class="btn-row">
    <button id="btn-theme">Toggle theme</button>
    <button id="btn-reset">Reset view</button>
    <button id="btn-svg">Export SVG</button>
    <button id="btn-json">Export JSON</button>
  </div>
</header>
<section class="kpis" id="kpis"></section>
<section class="toolbar">
  <input id="search" type="search" placeholder="Search concepts, decisions, aliases…" />
  <button class="filter active" data-filter="all">All</button>
  <button class="filter" data-filter="active">Active</button>
  <button class="filter" data-filter="deprecated">Deprecated / Superseded</button>
  <button class="filter" data-filter="decision">Decisions</button>
  <button class="filter" data-filter="external">External Refs</button>
  <button class="filter" data-filter="orphan">Isolated</button>
</section>
<main>
  <div class="canvas-wrap">
    <svg id="graph" viewBox="0 0 1100 680" aria-label="Concept and decision graph"></svg>
    <div class="legend">
      <span><i class="dot" style="background:var(--accent)"></i>Active concept</span>
      <span><i class="dot" style="background:var(--dec)"></i>Decision / ADR</span>
      <span><i class="dot" style="background:var(--dep)"></i>Deprecated / Superseded</span>
      <span><i class="dot" style="background:var(--ext)"></i>External peer ref</span>
    </div>
  </div>
  <aside id="inspector">
    <div style="color:var(--muted)">Select a node to inspect meaning, status, replacements, source paths, and edges.</div>
  </aside>
</main>
<section class="below" id="below"></section>
<script id="ax-data" type="application/json">${json}</script>
<script>
const DATA = JSON.parse(document.getElementById("ax-data").textContent);
const svg = document.getElementById("graph");
const inspector = document.getElementById("inspector");
const NS = "http://www.w3.org/2000/svg";

document.getElementById("repo-title").textContent = "ax map — " + DATA.repo;
document.getElementById("repo-sub").textContent = (DATA.meaning || "Git-native concept & decision ledger") + " · Generated " + DATA.generatedAt + (DATA.zeroConfig ? " (zero-config)" : "");

const kpiItems = [
  { label: "Concepts", val: DATA.stats.concepts, note: DATA.stats.activeConcepts + " active · " + DATA.stats.deprecatedConcepts + " deprecated" },
  { label: "Decisions / ADRs", val: DATA.stats.decisions, note: DATA.stats.supersededDecisions + " superseded/deprecated" },
  { label: "Cross-Repo Links", val: DATA.stats.externalRefs, note: DATA.peers.length + " configured peers" },
  { label: "Always-On Tax", val: "~" + DATA.tokenTax.totalTokens + " tok", note: DATA.tokenTax.files.map((f) => f.file).join(", ") || "No instruction files" },
  { label: "Health", val: DATA.stats.problems === 0 ? "OK" : DATA.stats.problems + " err", note: DATA.stats.warnings + " warn · " + DATA.stats.skipped + " skip" },
];
if (DATA.eval) {
  kpiItems.push({ label: "Eval (MRR vs grep)", val: DATA.eval.axSection.mrr + " / " + DATA.eval.grep.mrr, note: DATA.eval.n + " queries · " + DATA.eval.axSection.traps + " traps" });
}
const kpisEl = document.getElementById("kpis");
for (const k of kpiItems) {
  const div = document.createElement("div");
  div.className = "kpi";
  div.innerHTML = "<div class='label'></div><div class='val'></div><div class='note'></div>";
  div.children[0].textContent = k.label;
  div.children[1].textContent = k.val;
  div.children[2].textContent = k.note;
  kpisEl.appendChild(div);
}

// Deterministic layered layout (decisions | active concepts | deprecated | external refs)
const columns = [[], [], [], []];
for (const n of DATA.nodes) {
  if (n.type === "decision") columns[0].push(n);
  else if (n.type === "external") columns[3].push(n);
  else if (n.status === "deprecated" || n.status === "superseded") columns[2].push(n);
  else columns[1].push(n);
}
const pos = new Map();
const colX = [170, 470, 740, 960];
const width = 1100;
const height = Math.max(680, Math.max(...columns.map((c) => c.length)) * 74 + 90);
svg.setAttribute("viewBox", "0 0 " + width + " " + height);

columns.forEach((col, ci) => {
  const gap = col.length ? (height - 100) / Math.max(1, col.length) : 80;
  col.forEach((n, ri) => {
    const jitter = (ri % 2) * 18 - 9;
    pos.set(n.id, { x: colX[ci] + jitter, y: 60 + gap * ri + gap / 2 });
  });
});

let view = { x: 0, y: 0, w: width, h: height };
let activeFilter = "all";
let query = "";
let selectedId = null;

function applyView() {
  svg.setAttribute("viewBox", view.x + " " + view.y + " " + view.w + " " + view.h);
}

function matchesFilter(n) {
  if (query) {
    const hay = (n.id + " " + n.name + " " + (n.aka || []).join(" ") + " " + (n.meaning || "")).toLowerCase();
    if (!hay.includes(query)) return false;
  }
  if (activeFilter === "active") return (n.type === "concept" || n.type === "decision") && n.status === "active";
  if (activeFilter === "deprecated") return n.status === "deprecated" || n.status === "superseded";
  if (activeFilter === "decision") return n.type === "decision";
  if (activeFilter === "external") return n.type === "external";
  if (activeFilter === "orphan") return n.type !== "external" && n.outDeg === 0 && n.inDeg === 0;
  return true;
}

function el(tag, attrs = {}) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function nodeColors(n) {
  if (n.type === "external") return { fill: "var(--ext-bg)", stroke: "var(--ext)", text: "var(--ext)" };
  if (n.status === "deprecated" || n.status === "superseded") return { fill: "var(--dep-bg)", stroke: "var(--dep)", text: "var(--dep)" };
  if (n.type === "decision") return { fill: "var(--dec-bg)", stroke: "var(--dec)", text: "var(--dec)" };
  return { fill: "var(--accent-bg)", stroke: "var(--accent)", text: "var(--accent)" };
}

function renderGraph() {
  svg.innerHTML = "";
  const defs = el("defs");
  const marker = el("marker", { id: "arrow", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" });
  marker.appendChild(el("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: "var(--edge)" }));
  defs.appendChild(marker);
  svg.appendChild(defs);

  const visible = new Set(DATA.nodes.filter(matchesFilter).map((n) => n.id));
  const labels = ["Decisions / ADRs", "Active Concepts", "Deprecated / Superseded", "External Peers"];
  labels.forEach((lbl, ci) => {
    if (!columns[ci].length) return;
    const t = el("text", { x: colX[ci], y: 26, "text-anchor": "middle", fill: "var(--muted)", "font-size": 11, "font-weight": 700 });
    t.textContent = lbl;
    svg.appendChild(t);
  });

  for (const e of DATA.edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) continue;
    const show = visible.has(e.from) || visible.has(e.to);
    const isHit = selectedId && (e.from === selectedId || e.to === selectedId);
    const isDep = e.field === "replaced_by" || e.field === "superseded_by";
    const line = el("line", {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: isHit ? (isDep ? "var(--dep)" : "var(--accent)") : (isDep ? "var(--dep)" : "var(--edge)"),
      "stroke-width": isHit ? 2.4 : 1.25,
      "stroke-opacity": isHit ? 1 : (show ? 0.55 : 0.1),
      "stroke-dasharray": isDep ? "5 4" : (e.external ? "2 3" : "none"),
      "marker-end": "url(#arrow)",
    });
    svg.appendChild(line);
  }

  for (const n of DATA.nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    const show = visible.has(n.id);
    const col = nodeColors(n);
    const g = el("g", { transform: "translate(" + p.x + "," + p.y + ")", opacity: show ? 1 : 0.18, style: "cursor:pointer" });
    const text = n.name.length > 26 ? n.name.slice(0, 25) + "…" : n.name;
    const w = Math.max(120, Math.min(200, text.length * 7.2 + 24));
    const rect = el("rect", {
      x: -w / 2, y: -18, width: w, height: 36, rx: n.type === "decision" ? 6 : 18,
      fill: col.fill, stroke: selectedId === n.id ? "var(--ink)" : col.stroke,
      "stroke-width": selectedId === n.id ? 2.5 : 1.4,
      "stroke-dasharray": (n.status === "deprecated" || n.status === "superseded") ? "4 3" : (n.type === "external" ? "2 2" : "none"),
    });
    const label = el("text", { x: 0, y: 4, "text-anchor": "middle", fill: "var(--ink)", "font-size": 11.5, "font-weight": 600 });
    label.textContent = text;
    g.appendChild(rect);
    g.appendChild(label);
    g.addEventListener("click", () => selectNode(n.id));
    svg.appendChild(g);
  }
}

function badgeClass(n) {
  if (n.type === "external") return "b-external";
  if (n.status === "deprecated" || n.status === "superseded") return "b-deprecated";
  if (n.type === "decision") return "b-decision";
  return "b-active";
}

function selectNode(id) {
  selectedId = id;
  const n = DATA.nodes.find((x) => x.id === id);
  if (!n) return;
  inspector.innerHTML = "";

  const h = document.createElement("h2");
  h.style.margin = "0 0 6px";
  h.style.fontSize = "16px";
  h.textContent = n.name;
  inspector.appendChild(h);

  const badge = document.createElement("span");
  badge.className = "badge " + badgeClass(n);
  badge.textContent = n.type + " · " + n.statusRaw;
  inspector.appendChild(badge);

  const idLine = document.createElement("div");
  idLine.style.cssText = "font-size:11px;color:var(--muted);margin-top:6px";
  idLine.textContent = "id: " + n.id + (n.file ? " · " + n.file : "");
  inspector.appendChild(idLine);

  if (n.replacedBy?.length || n.instead) {
    const wb = document.createElement("div");
    wb.className = "warn-box";
    wb.textContent = "Replacement: " + [...(n.replacedBy || []), n.instead].filter(Boolean).join(" · ");
    inspector.appendChild(wb);
  }

  const m = document.createElement("p");
  m.style.fontSize = "13px";
  m.textContent = n.meaning || "";
  inspector.appendChild(m);

  const addSection = (title, items, clickFn) => {
    if (!items.length) return;
    const sec = document.createElement("div");
    sec.className = "panel-sec";
    const h3 = document.createElement("h3");
    h3.textContent = title;
    sec.appendChild(h3);
    const ul = document.createElement("ul");
    ul.className = "clean";
    for (const item of items) {
      const li = document.createElement("li");
      if (clickFn && item.id) {
        const sp = document.createElement("span");
        sp.className = "edge-link";
        sp.textContent = item.label;
        sp.addEventListener("click", () => clickFn(item.id));
        li.appendChild(sp);
      } else {
        li.textContent = item.label;
      }
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    inspector.appendChild(sec);
  };

  addSection("Source Paths", (n.paths || []).map((p) => ({ label: p })));
  const outEdges = DATA.edges.filter((e) => e.from === id).map((e) => ({
    id: DATA.nodes.some((x) => x.id === e.to) ? e.to : null,
    label: "→ " + e.to + " (" + e.field + ")",
  }));
  const inEdges = DATA.edges.filter((e) => e.to === id).map((e) => ({
    id: DATA.nodes.some((x) => x.id === e.from) ? e.from : null,
    label: "← " + e.from + " (" + e.field + ")",
  }));
  addSection("Outgoing Edges", outEdges, selectNode);
  addSection("Incoming Edges", inEdges, selectNode);
  addSection("External Refs", (n.external_refs || []).map((r) => ({ label: "[" + r.peer + "] " + r.id + (r.path ? " (" + r.path + ")" : "") })));
  renderGraph();
}

// Below panels: Eval & Health
const below = document.getElementById("below");
if (DATA.eval) {
  const c = document.createElement("div");
  c.className = "card";
  const h2 = document.createElement("h2");
  h2.textContent = "Retrieval Eval — ax vs grep (" + DATA.eval.n + " queries)";
  c.appendChild(h2);
  for (const [label, key, isGrep] of [
    ["ax R@1 (sec)", DATA.eval.axSection["recall@1"], false],
    ["ax R@1 (file)", DATA.eval.axFile["recall@1"], false],
    ["grep R@1 (file)", DATA.eval.grep["recall@1"], true],
    ["ax MRR (sec)", DATA.eval.axSection.mrr, false],
    ["ax MRR (file)", DATA.eval.axFile.mrr, false],
    ["grep MRR (file)", DATA.eval.grep.mrr, true],
  ]) {
    const r = document.createElement("div");
    r.className = "bar-row";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    const track = document.createElement("div");
    track.className = "bar-track";
    const fill = document.createElement("div");
    fill.className = "bar-fill" + (isGrep ? " grep" : "");
    fill.style.width = Math.round(key * 100) + "%";
    track.appendChild(fill);
    const val = document.createElement("strong");
    val.textContent = key;
    r.appendChild(lbl);
    r.appendChild(track);
    r.appendChild(val);
    c.appendChild(r);
  }
  const trapNote = document.createElement("div");
  trapNote.style.cssText = "font-size:12px;color:var(--muted);margin-top:8px";
  trapNote.textContent = "Anti-resurrection traps in top 3 — ax: " + DATA.eval.axSection.traps + " · grep: " + DATA.eval.grep.traps;
  c.appendChild(trapNote);
  below.appendChild(c);
}

const hCard = document.createElement("div");
hCard.className = "card";
const healthH2 = document.createElement("h2");
healthH2.textContent = "Ledger Health";
hCard.appendChild(healthH2);
if (!DATA.health.problems.length && !DATA.health.warnings.length) {
  const ok = document.createElement("div");
  ok.style.color = "var(--accent)";
  ok.textContent = "No problems or warnings. (" + DATA.health.skipped.length + " skipped)";
  hCard.appendChild(ok);
} else {
  const ul = document.createElement("ul");
  ul.className = "clean";
  for (const p of DATA.health.problems) {
    const li = document.createElement("li");
    li.style.color = "var(--dep)";
    li.textContent = "ERROR [" + p.code + "] " + p.message;
    ul.appendChild(li);
  }
  for (const w of DATA.health.warnings) {
    const li = document.createElement("li");
    li.style.color = "var(--ext)";
    li.textContent = "WARN [" + w.code + "] " + w.message;
    ul.appendChild(li);
  }
  hCard.appendChild(ul);
}
below.appendChild(hCard);

// Controls
document.getElementById("search").addEventListener("input", (e) => { query = e.target.value.trim().toLowerCase(); renderGraph(); });
document.querySelectorAll(".filter").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeFilter = btn.dataset.filter;
    renderGraph();
  });
});
document.getElementById("btn-theme").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  document.documentElement.setAttribute("data-theme", cur === "dark" ? "light" : "dark");
});
document.getElementById("btn-reset").addEventListener("click", () => { view = { x: 0, y: 0, w: width, h: height }; applyView(); });
const download = (name, type, data) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const serializeStandaloneSvg = () => {
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#f6f5f1";
  clone.style.background = bg;
  const srcEls = [svg, ...svg.querySelectorAll("*")];
  const dstEls = [clone, ...clone.querySelectorAll("*")];
  for (let i = 0; i < srcEls.length && i < dstEls.length; i++) {
    const cs = getComputedStyle(srcEls[i]);
    for (const prop of ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "font-family", "font-size", "font-weight"]) {
      const v = cs.getPropertyValue(prop);
      if (v) dstEls[i].style.setProperty(prop, v);
    }
  }
  const backdrop = document.createElementNS(NS, "rect");
  backdrop.setAttribute("x", "0");
  backdrop.setAttribute("y", "0");
  backdrop.setAttribute("width", String(width));
  backdrop.setAttribute("height", String(height));
  backdrop.setAttribute("fill", bg);
  clone.insertBefore(backdrop, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
};
document.getElementById("btn-svg").addEventListener("click", () => download(DATA.repo + "-ax-map.svg", "image/svg+xml", serializeStandaloneSvg()));
document.getElementById("btn-json").addEventListener("click", () => download(DATA.repo + "-ax-map.json", "application/json", JSON.stringify(DATA, null, 2)));

// Pan & zoom
let dragging = null;
svg.addEventListener("mousedown", (e) => { dragging = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; });
window.addEventListener("mousemove", (e) => {
  if (!dragging) return;
  const scale = view.w / (svg.clientWidth || 1);
  view.x = dragging.vx - (e.clientX - dragging.x) * scale;
  view.y = dragging.vy - (e.clientY - dragging.y) * scale;
  applyView();
});
window.addEventListener("mouseup", () => { dragging = null; });
svg.addEventListener("wheel", (e) => {
  e.preventDefault();
  const factor = e.deltaY > 0 ? 1.12 : 0.89;
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  view.w = Math.max(320, Math.min(width * 3, view.w * factor));
  view.h = Math.max(220, Math.min(height * 3, view.h * factor));
  view.x = cx - view.w / 2;
  view.y = cy - view.h / 2;
  applyView();
}, { passive: false });

renderGraph();
</script>
</body>
</html>
`;
}
