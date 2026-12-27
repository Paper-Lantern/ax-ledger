// Character-budgeted pull briefing builder with un-decayed deprecation/supersede warnings,
// automatic active-replacement forwarding, per-file diversity caps, and optional in-process peer hits.
// Zero dependencies (Node 18+ standard library only).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { searchPeers, selectBriefPeerHits } from "./federation.mjs";
import { buildGraph } from "./graph.mjs";
import { cardPaths, loadCards, loadDecisions, loadManifest, loadOrBuildIndex, normalizeStatus, realPathSafe, repoSynonymMap, safeResolveInside, toPosix } from "./manifest.mjs";
import { estimateTokens } from "./markdown.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems } from "./search.mjs";

export function clip(text, n) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function clipPreservingTrailingBracket(row, room) {
  if (row.length <= room) return row;
  const bracketIdx = row.lastIndexOf(" [");
  const endIdx = row.lastIndexOf("]");
  if (bracketIdx > 0 && endIdx === row.length - 1) {
    const suffix = row.slice(bracketIdx);
    if (suffix.length + 12 < room) {
      const prefixRoom = room - suffix.length - 1;
      return `${row.slice(0, prefixRoom).trimEnd()}…${suffix}`;
    }
  }
  return clip(row, room);
}

function readExcerpt(root, fileRel, maxLines = 6, maxChars = 420) {
  const full = safeResolveInside(root, fileRel);
  if (!full || !existsSync(full)) return "";
  try {
    const lines = readFileSync(full, "utf8").replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").split(/\r?\n/);
    const kept = [];
    for (const l of lines) {
      if (l.trim()) kept.push(l.trim());
      if (kept.length >= maxLines) break;
    }
    return clip(kept.join("\n"), maxChars);
  } catch { return ""; }
}

function capPerFile(hits, maxPerFile = 2) {
  const counts = new Map();
  const out = [];
  for (const h of hits) {
    const f = h.item?.file ?? "";
    const n = counts.get(f) ?? 0;
    if (f && n >= maxPerFile) continue;
    counts.set(f, n + 1);
    out.push(h);
  }
  return out;
}

export function buildBrief(root, query, {
  compact = false,
  budget = compact ? 1800 : 2800,
  withPeers = false,
  callerRoot = root,
  writeCache = true,
  manifest,
  cards,
  items,
} = {}) {
  const absRoot = realPathSafe(root);
  const mf = manifest ?? loadManifest(absRoot).manifest;
  const cd = cards ?? loadCards(absRoot, mf).cards;
  const { decisions } = loadDecisions(absRoot, mf);
  const pool = items ?? loadOrBuildIndex(absRoot, { manifest: mf, cards: cd, writeCache });
  const syn = repoSynonymMap(cd);
  const graph = buildGraph(cd, { decisions, edgeFields: mf.edge_fields, pathFields: mf.path_fields });

  const hits = scoreItems(pool, query, { synonymMap: syn, limit: 18, includeSuperseded: false });
  const strong = hits.filter((h) => !h.weak);
  const { warnings: ownWarnings, forwarded } = findSuppressedAndForward(pool, query, { synonymMap: syn, limit: 4 });

  // Merge active replacements forwarded from deprecated/superseded hits in score order, upgrading existing weak/low-ranked hits.
  const combined = mergeForwarded(strong, forwarded, { limit: 18 });
  const picked = combined.length ? combined : hits.slice(0, 6);

  const byId = new Map(cd.map((c) => [c.id, c]));
  const conceptHits = picked
    .filter((h) => h.item.kind === "concept")
    .slice(0, compact ? 3 : 4)
    .map((h) => {
      const c = byId.get(h.item.id);
      const st = normalizeStatus(c?.status);
      return {
        id: h.item.id,
        name: c?.name ?? h.item.title,
        status: st.canonical,
        statusRaw: st.raw,
        replacedBy: Array.isArray(st.replaced_by) ? st.replaced_by : [],
        instead: st.instead ?? null,
        meaning: clip(c?.meaning ?? h.item.text, compact ? 130 : 200),
        paths: c ? cardPaths(c, mf.path_fields) : [h.item.file],
        external_refs: Array.isArray(c?.external_refs) ? c.external_refs : [],
        edges: (graph.out.get(h.item.id) ?? []).map((e) => e.to),
      };
    });

  const decisionHits = picked
    .filter((h) => h.item.kind === "decision")
    .slice(0, compact ? 3 : 4)
    .map((h) => ({
      id: h.item.id,
      title: h.item.title,
      file: h.item.file,
      status: h.item.statusCanonical ?? "active",
      forwardedFrom: h.forwardedFrom ?? null,
      excerpt: clip(h.item.text, compact ? 110 : 160),
    }));

  const neighborIds = new Set();
  for (const ch of conceptHits) {
    for (const e of graph.out.get(ch.id) ?? []) if (!e.external && !conceptHits.some((x) => x.id === e.to)) neighborIds.add(e.to);
    for (const e of graph.incoming.get(ch.id) ?? []) if (!e.external && !conceptHits.some((x) => x.id === e.from)) neighborIds.add(e.from);
  }
  const neighbors = [...neighborIds]
    .map((id) => graph.nodes.get(id))
    .filter(Boolean)
    .slice(0, compact ? 4 : 6)
    .map((n) => ({ id: n.id, name: n.name, type: n.type, status: n.status, file: n.file }));

  const docPicked = capPerFile(
    picked.filter((h) => h.item.kind !== "concept" && h.item.kind !== "decision"),
    2,
  ).slice(0, compact ? 3 : 5);
  const docHits = docPicked.map((h) => ({
    kind: h.item.kind,
    title: h.item.title,
    file: h.item.line ? `${h.item.file}:${h.item.line}` : h.item.file,
    excerpt: clip(h.item.text, compact ? 110 : 160),
    ...(h.item.staleDecisionRefs?.length ? { staleDecisionRefs: h.item.staleDecisionRefs } : {}),
  }));

  const staleWarnings = [];
  const seenStaleWarn = new Set();
  for (const h of docPicked) {
    for (const ref of h.item.staleDecisionRefs ?? []) {
      const key = `${h.item.file}:${ref.id}`;
      if (seenStaleWarn.has(key)) continue;
      seenStaleWarn.add(key);
      const repl = ref.replacements?.length ? ` (→ ${ref.replacements.join(", ")})` : "";
      staleWarnings.push({
        kind: "stale_doc",
        file: h.item.file,
        decision: ref.id,
        text: `Doc "${h.item.file}" cites retired decision ${ref.id}${repl} — consider archiving or adding replaced_by`,
      });
    }
  }

  const alwaysInclude = (mf.brief?.always_include ?? [])
    .map((a) => ({ title: a.title, file: a.file, text: readExcerpt(absRoot, a.file, a.max_lines ?? 6, compact ? 220 : 380) }))
    .filter((a) => a.text);

  let peerHits = [];
  let peerNotes = [];
  let peerWarnings = [];
  if (withPeers && mf.peers?.length) {
    const runs = searchPeers(absRoot, mf.peers, query, { limit: 6, callerRoot });
    peerHits = selectBriefPeerHits(runs, { limit: 4, excerptLen: 120 });
    peerNotes = runs.filter((r) => r.note && r.results.length).map((r) => `${r.name}: ${r.note}`);
    peerWarnings = runs.flatMap((r) => r.warnings ?? []);
  }
  const warnings = [...ownWarnings, ...staleWarnings, ...peerWarnings].slice(0, 4);

  const lines = [`=== AX Brief [${mf.name}]: "${query}" ===`];
  const pushSection = (heading, bodyLines) => {
    if (!bodyLines.length) return;
    const header = `\n${heading}`;
    let curLen = lines.join("\n").length;
    if (curLen + header.length >= budget) return;
    const accepted = [];
    for (const row of bodyLines) {
      const nextLen = curLen + header.length + (accepted.length ? accepted.join("\n").length + 1 : 0) + 1 + row.length;
      if (nextLen <= budget) {
        accepted.push(row);
      } else if (!accepted.length && budget >= 80) {
        const room = Math.max(20, budget - curLen - header.length - 4);
        accepted.push(clipPreservingTrailingBracket(row, room));
        break;
      } else {
        break;
      }
    }
    if (accepted.length) lines.push([header, ...accepted].join("\n"));
  };

  pushSection("## Warnings (Deprecated / Superseded)", warnings.map((w) => `- ⚠ ${w.text}`));
  pushSection("## Always-On Context", alwaysInclude.map((a) => `- ${a.title} (${a.file}): ${a.text}`));
  pushSection("## Concepts", conceptHits.map((c) => {
    const badge = c.status === "deprecated"
      ? ` [DEPRECATED → ${[...c.replacedBy, c.instead].filter(Boolean).join(", ") || "retired"}]`
      : c.status === "superseded"
        ? ` [SUPERSEDED → ${[...c.replacedBy, c.instead].filter(Boolean).join(", ") || "replaced"}]`
        : c.status !== "active" ? ` [${c.statusRaw}]` : "";
    const ext = c.external_refs.length ? ` | external: ${c.external_refs.map((r) => `[${r.peer}] ${r.id}`).join(", ")}` : "";
    return `- ${c.name} (${c.id})${badge}: ${c.meaning} [${c.paths.join(", ")}]${ext}`;
  }));
  pushSection("## Decisions", decisionHits.map((d) => {
    const fwd = d.forwardedFrom ? ` [replacement for ${d.forwardedFrom}]` : "";
    return `- ${d.title} [${d.status}]${fwd} (${d.file}): ${d.excerpt}`;
  }));
  pushSection("## 1-Hop Neighbors", neighbors.map((n) => `- ${n.name} (${n.id}, ${n.status}) [${toPosix(n.file)}]`));
  pushSection("## Relevant Docs", docHits.map((d) => `- [${d.kind}] ${d.title} (${d.file}): ${d.excerpt}`));
  pushSection("## Related Repos", peerHits.map((p) => `- [${p.source}] ${p.title} (${p.openPath}): ${p.excerpt}`));
  if (mf.peers?.length && !withPeers) {
    pushSection("## Peers", mf.peers.map((p) => `- ${p.name}${p.hint ? `: ${p.hint}` : (p.path ? ` (${p.path})` : "")}`));
  }

  const text = lines.join("\n").slice(0, Math.max(0, budget));
  return {
    repo: mf.name,
    query,
    warnings,
    concepts: conceptHits,
    decisions: decisionHits,
    neighbors,
    docs: docHits,
    peerHits,
    peerNotes,
    chars: text.length,
    estTokens: estimateTokens(text),
    budget,
    text,
  };
}
