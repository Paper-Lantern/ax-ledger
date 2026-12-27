// Unified concept, decision/ADR, deprecation, and external_refs graph builder + text/JSON/Mermaid formatters.
// Zero dependencies (Node 18+ standard library only).
import { DEFAULT_EDGE_FIELDS, DEFAULT_PATH_FIELDS, cardPaths, cardWords, normalizeStatus, toPosix } from "./manifest.mjs";
import { normName } from "./tokenize.mjs";

export function buildGraph(cards = [], { decisions = [], edgeFields = DEFAULT_EDGE_FIELDS, pathFields = DEFAULT_PATH_FIELDS } = {}) {
  const nodes = new Map();
  const edges = [];
  const out = new Map();
  const incoming = new Map();

  const ensureNode = (node) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
    if (!out.has(node.id)) out.set(node.id, []);
    if (!incoming.has(node.id)) incoming.set(node.id, []);
  };

  const adrByFile = new Map();
  const adrIds = new Set();

  for (const c of cards) {
    if (!c.id) continue;
    const st = normalizeStatus(c.status);
    ensureNode({
      id: c.id,
      name: c.name ?? c.id,
      type: "concept",
      kind: c.kind ?? "concept",
      status: st.canonical,
      statusRaw: st.raw,
      file: c._file ?? "",
      meaning: c.meaning ?? "",
      aka: Array.isArray(c.aka) ? c.aka : [],
      replacedBy: Array.isArray(st.replaced_by) ? st.replaced_by : [],
      instead: st.instead ?? null,
    });
  }

  for (const d of decisions) {
    if (!d.id) continue;
    const key = String(d.id).toUpperCase();
    adrIds.add(key);
    if (d.file) adrByFile.set(toPosix(d.file), d.id);
    ensureNode({
      id: d.id,
      name: d.title ?? d.id,
      type: "decision",
      kind: "decision",
      status: d.statusCanonical ?? "active",
      statusRaw: d.status ?? d.statusCanonical ?? "active",
      file: d.file ?? "",
      meaning: (d.text ?? "").slice(0, 200),
      aka: [],
      replacedBy: d.supersededBy ?? [],
      instead: null,
    });
  }

  const edgeKeys = new Set();
  const addEdge = (from, to, field, { external = false, peer = null, path: extPath = null } = {}) => {
    const key = `${from}->${to}:${field}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, field, external, peer, path: extPath });
    if (!out.has(from)) out.set(from, []);
    out.get(from).push({ to, field, external, peer, path: extPath });
    if (incoming.has(to)) incoming.get(to).push({ from, field, external, peer });
  };

  for (const c of cards) {
    if (!c.id) continue;
    for (const field of edgeFields) {
      const val = c[field];
      const targets = Array.isArray(val) ? val : typeof val === "string" && val ? [val] : [];
      for (const to of targets) addEdge(c.id, to, field);
    }
    const st = normalizeStatus(c.status);
    for (const repl of st.replaced_by ?? []) addEdge(c.id, repl, "replaced_by");
    for (const con of st.consider ?? []) addEdge(c.id, con, "consider");

    // Auto-link concepts to ADR nodes when `where` references an ADR file or `status.from` names an ADR ID.
    for (const p of cardPaths(c, pathFields)) {
      const adrId = adrByFile.get(toPosix(p).split("#")[0]);
      if (adrId && adrId !== c.id) addEdge(c.id, adrId, "documents");
    }
    if (st.from && typeof st.from === "string") {
      const fromUpper = st.from.trim().toUpperCase().replace(/_/g, "-");
      if (adrIds.has(fromUpper) && fromUpper !== c.id) addEdge(c.id, fromUpper, "from_decision");
    }

    for (const ref of Array.isArray(c.external_refs) ? c.external_refs : []) {
      if (!ref?.peer || !ref?.id) continue;
      const extId = `ext:${ref.peer}:${ref.id}`;
      ensureNode({
        id: extId,
        name: `[${ref.peer}] ${ref.id}`,
        type: "external",
        kind: "external",
        status: "external",
        statusRaw: "external",
        file: ref.path ?? "",
        peer: ref.peer,
        meaning: `External reference in ${ref.peer}${ref.path ? ` (${ref.path})` : ""}`,
        aka: [],
        replacedBy: [],
        instead: null,
      });
      addEdge(c.id, extId, "external_ref", { external: true, peer: ref.peer, path: ref.path ?? null });
    }
  }

  for (const d of decisions) {
    if (!d.id) continue;
    for (const target of d.supersededBy ?? []) addEdge(d.id, target, "superseded_by");
  }

  return { nodes, edges, out, incoming };
}

export function lookupCards(cards, q) {
  const n = normName(q);
  if (!n) return { match: "none", cards: [] };
  const exact = cards.filter((c) => cardWords(c).some((w) => normName(w) === n));
  if (exact.length) return { match: "exact", cards: exact };
  const partial = cards.filter((c) => cardWords(c, { includeSearch: true }).some((w) => {
    const nw = normName(w);
    if (!nw) return false;
    if (nw.includes(n)) return true;
    // Prevent short generic concept names from falsely matching unrelated longer identifiers (e.g. "Chronicle" inside "X-Chronicle-Sig").
    if (n.length >= 2 && nw.length >= 2 && n.includes(nw)) {
      return nw.length >= Math.ceil(n.length * 0.5);
    }
    return false;
  }));
  return { match: partial.length ? "partial" : "none", cards: partial };
}

export function lookupDecisions(decisions, q) {
  const n = normName(q);
  if (!n) return [];
  const exact = decisions.filter((d) => normName(d.id) === n);
  if (exact.length) return exact;
  return decisions.filter((d) => normName(d.title).includes(n));
}

export function filterSubgraph(graph, term, { cards = [], decisions = [] } = {}) {
  if (!term) return { nodes: [...graph.nodes.values()], edges: graph.edges };
  const n = normName(term);
  const seedIds = new Set();
  for (const c of cards) {
    if (cardWords(c, { includeSearch: true }).some((w) => normName(w) === n || normName(w).includes(n))) seedIds.add(c.id);
  }
  for (const d of decisions) {
    if (normName(d.id) === n || normName(d.title).includes(n)) seedIds.add(d.id);
  }
  const keepIds = new Set(seedIds);
  const keepEdges = [];
  for (const e of graph.edges) {
    if (seedIds.has(e.from) || seedIds.has(e.to)) {
      keepEdges.push(e);
      keepIds.add(e.from);
      keepIds.add(e.to);
    }
  }
  const keepNodes = [...keepIds].map((id) => graph.nodes.get(id)).filter(Boolean);
  return { nodes: keepNodes, edges: keepEdges };
}

export function formatGraphText(repoName, graph, { term = null, cards = [], decisions = [] } = {}) {
  if (term) {
    const n = normName(term);
    const matchedIds = new Set();
    for (const c of cards) if (cardWords(c, { includeSearch: true }).some((w) => normName(w) === n || normName(w).includes(n))) matchedIds.add(c.id);
    for (const d of decisions) if (normName(d.id) === n || normName(d.title).includes(n)) matchedIds.add(d.id);
    if (!matchedIds.size) return `No graph node matching "${term}".`;
    const lines = [];
    for (const id of matchedIds) {
      const node = graph.nodes.get(id);
      if (!node) continue;
      const inList = (graph.incoming.get(id) ?? []).map((e) => `${graph.nodes.get(e.from)?.name ?? e.from} (${e.from}, ${e.field})`);
      const outList = (graph.out.get(id) ?? []).map((e) => `${graph.nodes.get(e.to)?.name ?? e.to} (${e.to}, ${e.field})`);
      lines.push(`=== ${node.name} (${id}, ${node.status}) ===`);
      if (inList.length) lines.push(`← incoming: ${inList.join(", ")}`);
      if (outList.length) lines.push(`→ outgoing: ${outList.join(", ")}`);
      if (!inList.length && !outList.length) lines.push("(no edges)");
    }
    return lines.join("\n");
  }

  const allNodes = [...graph.nodes.values()];
  const internalNodes = allNodes.filter((n) => n.type !== "external");
  const deg = (id) => (graph.out.get(id)?.length ?? 0) + (graph.incoming.get(id)?.length ?? 0);
  const hubs = internalNodes
    .filter((n) => deg(n.id) > 0)
    .sort((a, b) => deg(b.id) - deg(a.id))
    .slice(0, 8);
  const orphans = internalNodes.filter((n) => deg(n.id) === 0);
  const extCount = allNodes.filter((n) => n.type === "external").length;

  const lines = [`Graph [${repoName}]: ${internalNodes.length} nodes (${allNodes.filter((n) => n.type === "concept").length} concepts, ${allNodes.filter((n) => n.type === "decision").length} decisions, ${extCount} external refs) · ${graph.edges.length} edges`];
  if (hubs.length) {
    lines.push("", "Central nodes:");
    for (const h of hubs) {
      lines.push(`- ${h.name} (${h.id}, ${h.status}): out ${graph.out.get(h.id)?.length ?? 0} · in ${graph.incoming.get(h.id)?.length ?? 0}`);
    }
  }
  if (orphans.length) {
    lines.push("", `Isolated nodes (${orphans.length}): ${orphans.map((o) => o.name).join(", ")}`);
  }
  return lines.join("\n");
}

function mermaidId(id) {
  return String(id).replace(/[^A-Za-z0-9_]/g, "_");
}

function mermaidLabel(s) {
  return String(s ?? "").replace(/"/g, "'").replace(/\r?\n/g, " ").slice(0, 48);
}

export function formatGraphMermaid(graph, { term = null, cards = [], decisions = [] } = {}) {
  const { nodes, edges } = filterSubgraph(graph, term, { cards, decisions });
  const lines = ["flowchart LR"];
  for (const node of nodes) {
    const mid = mermaidId(node.id);
    const label = mermaidLabel(node.name);
    if (node.type === "external") lines.push(`  ${mid}[["${label}"]]`);
    else if (node.status === "deprecated" || node.status === "superseded") lines.push(`  ${mid}["⚠ ${label}"]:::deprecated`);
    else lines.push(`  ${mid}["${label}"]`);
  }
  for (const e of edges) {
    lines.push(`  ${mermaidId(e.from)} -->|${e.field}| ${mermaidId(e.to)}`);
  }
  if (nodes.some((n) => n.status === "deprecated" || n.status === "superseded")) {
    lines.push("  classDef deprecated stroke-dasharray: 5 5,opacity:0.7;");
  }
  return lines.join("\n");
}
