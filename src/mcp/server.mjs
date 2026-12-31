// Zero-dependency JSON-RPC 2.0 stdio MCP server exposing read-only pull tools.
// Supports both Content-Length framed messages (CRLF or LF, any header order) and newline-delimited JSON-RPC.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBrief } from "../core/brief.mjs";
import { checkRepo, formatCheckText } from "../core/check.mjs";
import { DEFAULT_DOC_MAX, readDoc } from "../core/doc.mjs";
import { formatExternalRefLines, mergeWithPeers, readExternalRef, searchPeers } from "../core/federation.mjs";
import { buildGraph, filterSubgraph, formatGraphMermaid, formatGraphText, lookupCards, lookupDecisions } from "../core/graph.mjs";
import { cardPaths, loadCards, loadDecisions, loadManifest, loadOrBuildIndex, normalizeStatus, realPathSafe, repoSynonymMap } from "../core/manifest.mjs";
import { findSuppressedAndForward, mergeForwarded, scoreItems } from "../core/search.mjs";

const PKG_VERSION = JSON.parse(
  readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf8"),
).version;

const MAX_FRAME_BYTES = 10 * 1024 * 1024;
const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const MCP_TOOLS = [
  {
    name: "ax_lookup",
    description: "Look up a concept card or ADR decision (including deprecated/superseded replacement tombstones and external_refs).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        term: { type: "string", description: "Concept name, id, alias, or ADR ID" },
        with_peers: { type: "boolean", description: "Also search configured peer repositories" },
      },
      required: ["term"],
    },
  },
  {
    name: "ax_search",
    description: "Search concepts, decisions/ADRs, and docs with BM25, lifecycle filtering, and replacement forwarding.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        kind: { type: "string", description: "Optional item kind filter (all, concept, decision, adr, doc)" },
        limit: { type: "integer", description: "Maximum number of results (default 10)" },
        with_peers: { type: "boolean", description: "Federate across configured peer repositories" },
        include_superseded: { type: "boolean", description: "Include superseded decisions and deprecated concepts" },
      },
      required: ["query"],
    },
  },
  {
    name: "ax_brief",
    description: "Build a character-budgeted pull briefing with warnings, concepts, decisions, 1-hop neighbors, and relevant docs.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task or topic to brief" },
        budget: { type: "integer", description: "Character budget (default 2800)" },
        with_peers: { type: "boolean", description: "Include strong matches from peer repositories" },
      },
      required: ["task"],
    },
  },
  {
    name: "ax_doc",
    description: "Read a Markdown outline TOC, selected sections, line-paginated slice, or in-file matches within a character budget (supports optional privacy-enforced peer reads).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "Repository-relative Markdown file path" },
        sections: { type: "array", items: { type: "string" }, description: "Optional section selectors (#N index or heading text)" },
        find: { type: "string", description: "Optional case-insensitive in-file search string (cannot combine with sections or from_line)" },
        from_line: { type: "integer", description: "Optional 1-based starting line number" },
        max_chars: { type: "integer", description: `Character budget (default ${DEFAULT_DOC_MAX})` },
        peer: { type: "string", description: "Optional configured peer repository name" },
      },
      required: ["file"],
    },
  },
  {
    name: "ax_graph",
    description: "Inspect the concept, decision, deprecation, and external_refs graph in text, JSON, or Mermaid format.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        term: { type: "string", description: "Optional term to focus the graph" },
        format: { type: "string", enum: ["text", "json", "mermaid"], description: "Output format (default text)" },
      },
    },
  },
  {
    name: "ax_list",
    description: "List concept cards and their lifecycle statuses (active, deprecated, superseded, revised, archived).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ax_check",
    description: "Run integrity, path containment, anti-resurrection, ADR supersede chain, peer, and coverage checks.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        changed_base: { type: "string", description: "Optional git base ref to scope findings to changed files and impacted decisions/cards" },
      },
    },
  },
];

function formatCard(c, manifest, graph, root = null) {
  const st = normalizeStatus(c.status);
  const paths = cardPaths(c, manifest.path_fields);
  const lines = [`=== Concept: ${c.name} (${c.id}) ===`];
  lines.push(`Status: ${st.raw}${st.canonical !== st.raw ? ` (${st.canonical})` : ""} · File: ${c._file}`);
  if (st.canonical === "deprecated" || st.canonical === "superseded") {
    const repl = [...(st.replaced_by ?? []), st.instead].filter(Boolean).join(" · ");
    lines.push(`⚠ ${st.canonical.toUpperCase()} — replacement: ${repl || "none specified"}`);
  }
  if (c.meaning) lines.push(`Meaning: ${c.meaning}`);
  if (paths.length) lines.push(`Sources: ${paths.join(", ")}`);
  const out = (graph.out.get(c.id) ?? []).map((e) => `${e.to} (${e.field})`);
  const inc = (graph.incoming.get(c.id) ?? []).map((e) => `${e.from} (${e.field})`);
  if (out.length) lines.push(`Outgoing: ${out.join(", ")}`);
  if (inc.length) lines.push(`Incoming: ${inc.join(", ")}`);
  if (Array.isArray(c.external_refs) && c.external_refs.length) {
    lines.push("External refs:");
    for (const r of c.external_refs) {
      const preview = r.show === true && root ? readExternalRef(r, { root, callerRoot: root, manifest }) : null;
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

function formatDecision(d, decisions = []) {
  const lines = [`=== Decision: ${d.title} ===`];
  lines.push(`Status: ${d.statusCanonical} · File: ${d.file}`);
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
  if (d.text) lines.push(`Summary: ${d.text.slice(0, 220)}${d.text.length > 220 ? "…" : ""}`);
  return lines.join("\n");
}

function requireStringArg(args, key) {
  if (!args || typeof args[key] !== "string" || !args[key].trim()) {
    return { error: `Invalid params: "${key}" must be a non-empty string` };
  }
  return { value: args[key].trim() };
}

function optionalPositiveInt(args, key, fallback) {
  if (args?.[key] === undefined) return { value: fallback };
  if (!Number.isInteger(args[key]) || args[key] < 1) {
    return { error: `Invalid params: "${key}" must be a positive integer` };
  }
  return { value: args[key] };
}

function optionalBoolean(args, key) {
  if (args?.[key] === undefined) return { value: false };
  if (typeof args[key] !== "boolean") {
    return { error: `Invalid params: "${key}" must be a boolean` };
  }
  return { value: args[key] };
}

function optionalString(args, key, fallback) {
  if (args?.[key] === undefined) return { value: fallback };
  if (typeof args[key] !== "string" || !args[key].trim()) {
    return { error: `Invalid params: "${key}" must be a non-empty string` };
  }
  return { value: args[key].trim() };
}

function callTool(root, name, args = {}) {
  if (!MCP_TOOLS.some((t) => t.name === name)) {
    return { text: `Unknown tool: ${name}`, isError: true };
  }
  const absRoot = realPathSafe(root);
  if (!existsSync(absRoot) || !statSync(absRoot).isDirectory()) {
    return { text: `Target repository directory does not exist: ${absRoot}`, isError: true };
  }

  if (name === "ax_check") {
    const baseArg = optionalString(args, "changed_base", null);
    if (baseArg.error) return { invalidParams: baseArg.error };
    const res = checkRepo(absRoot, { changedBase: baseArg.value });
    return { text: formatCheckText(res), isError: !res.ok };
  }

  if (name === "ax_doc") {
    const fileArg = requireStringArg(args, "file");
    if (fileArg.error) return { invalidParams: fileArg.error };
    if (args.sections !== undefined && (!Array.isArray(args.sections) || args.sections.some((s) => typeof s !== "string" || !s.trim()))) {
      return { invalidParams: 'Invalid params: "sections" must be an array of non-empty strings' };
    }
    const sectionsVal = args.sections ? args.sections.map((s) => s.trim()) : [];
    const findArg = optionalString(args, "find", null);
    if (findArg.error) return { invalidParams: findArg.error };
    const fromArg = optionalPositiveInt(args, "from_line", null);
    if (fromArg.error) return { invalidParams: fromArg.error };
    const maxArg = optionalPositiveInt(args, "max_chars", DEFAULT_DOC_MAX);
    if (maxArg.error) return { invalidParams: maxArg.error };
    const peerArg = optionalString(args, "peer", null);
    if (peerArg.error) return { invalidParams: peerArg.error };
    const res = readDoc(absRoot, fileArg.value, {
      sections: sectionsVal,
      find: findArg.value,
      fromLine: fromArg.value,
      maxChars: maxArg.value,
      peer: peerArg.value,
      cmdLabel: "ax",
    });
    if (res.code === "INVALID_PARAMS") return { invalidParams: res.error };
    return { text: res.text || res.error || "", isError: !res.ok };
  }

  const { manifest } = loadManifest(absRoot);
  const { cards } = loadCards(absRoot, manifest);
  const { decisions } = loadDecisions(absRoot, manifest);
  const graph = buildGraph(cards, { decisions, edgeFields: manifest.edge_fields, pathFields: manifest.path_fields });

  if (name === "ax_lookup") {
    const termArg = requireStringArg(args, "term");
    if (termArg.error) return { invalidParams: termArg.error };
    const withPeersArg = optionalBoolean(args, "with_peers");
    if (withPeersArg.error) return { invalidParams: withPeersArg.error };
    const term = termArg.value;
    const cardRes = lookupCards(cards, term);
    const decHits = lookupDecisions(decisions, term);
    const out = [
      ...cardRes.cards.map((c) => formatCard(c, manifest, graph, absRoot)),
      ...decHits.map((d) => formatDecision(d, decisions)),
    ];
    if (cardRes.cards.length || decHits.length) {
      if (withPeersArg.value && manifest.peers?.length) {
        const runs = searchPeers(absRoot, manifest.peers, term, { limit: 5, callerRoot: absRoot });
        const peerWarnings = runs.flatMap((r) => r.warnings ?? []);
        for (const w of peerWarnings) out.push(`⚠ ${w.text}`);
        const hits = runs.flatMap((r) => r.results.filter((x) => !x.weak)).slice(0, 5);
        if (hits.length) {
          out.push("", "Peer matches:");
          for (const h of hits) out.push(`- [${h.source}] ${h.item?.title ?? ""} (${h.openPath})`);
        }
      }
      return { text: out.join("\n"), isError: false };
    }
    const items = loadOrBuildIndex(absRoot, { manifest, cards, writeCache: false });
    const syn = repoSynonymMap(cards);
    const ownRaw = scoreItems(items, term, { synonymMap: syn, limit: 5 });
    const { warnings: ownWarnings, forwarded } = findSuppressedAndForward(items, term, { synonymMap: syn, limit: 3 });
    const own = mergeForwarded(ownRaw, forwarded, { limit: 5 })
      .map((r) => ({ ...r, source: manifest.name, repoRoot: absRoot, relFile: r.item.relFile ?? r.item.file, openPath: r.item.relFile ?? r.item.file }));
    let results = own;
    let allWarnings = ownWarnings;
    let usedPeers = false;
    if (withPeersArg.value && manifest.peers?.length) {
      const runs = searchPeers(absRoot, manifest.peers, term, { limit: 5, callerRoot: absRoot });
      allWarnings = [...ownWarnings, ...runs.flatMap((r) => r.warnings ?? [])];
      results = mergeWithPeers(manifest.name, own, runs, { limit: 5 });
      usedPeers = true;
    }
    const fallbackOut = allWarnings.map((w) => `⚠ ${w.text}`);
    if (!results.length) {
      fallbackOut.push(`No concept or decision matching "${term}".`);
    } else {
      fallbackOut.push(`No exact concept or decision for "${term}".${usedPeers ? " Closest matches across connected repos:" : " Closest local matches:"}`);
      results.forEach((r, i) => {
        const it = r.item ?? {};
        fallbackOut.push(`${i + 1}. [${r.source}] [${it.kind}] ${it.title} (${it.line ? `${r.openPath}:${it.line}` : r.openPath})`);
      });
      if (results.some((r) => !r.weak)) {
        fallbackOut.push(`Hint: if "${term}" is a recurring term, add it to aliases/aka (see skills/ax-ledger-care/SKILL.md).`);
      }
    }
    return { text: fallbackOut.join("\n"), isError: false };
  }

  if (name === "ax_search") {
    const queryArg = requireStringArg(args, "query");
    if (queryArg.error) return { invalidParams: queryArg.error };
    const limitArg = optionalPositiveInt(args, "limit", 10);
    if (limitArg.error) return { invalidParams: limitArg.error };
    const kindArg = optionalString(args, "kind", "all");
    if (kindArg.error) return { invalidParams: kindArg.error };
    const withPeersArg = optionalBoolean(args, "with_peers");
    if (withPeersArg.error) return { invalidParams: withPeersArg.error };
    const includeSupArg = optionalBoolean(args, "include_superseded");
    if (includeSupArg.error) return { invalidParams: includeSupArg.error };
    const query = queryArg.value;
    const limit = limitArg.value;
    const kind = kindArg.value;
    const includeSuperseded = includeSupArg.value;
    const items = loadOrBuildIndex(absRoot, { manifest, cards, writeCache: false });
    const syn = repoSynonymMap(cards);

    const ownRaw = scoreItems(items, query, { synonymMap: syn, kind, limit, includeSuperseded });
    const { warnings: ownWarnings, forwarded } = includeSuperseded
      ? { warnings: [], forwarded: [] }
      : findSuppressedAndForward(items, query, { synonymMap: syn, limit: 3 });
    const combined = mergeForwarded(ownRaw, forwarded, { kind, limit });
    const own = combined.map((r) => ({ ...r, source: manifest.name, repoRoot: absRoot, relFile: r.item.relFile ?? r.item.file, openPath: r.item.relFile ?? r.item.file }));
    const peerRuns = withPeersArg.value && manifest.peers?.length
      ? searchPeers(absRoot, manifest.peers, query, { limit, kind, includeSuperseded, callerRoot: absRoot })
      : [];
    const warnings = [...ownWarnings, ...peerRuns.flatMap((r) => r.warnings ?? [])];
    const merged = peerRuns.length
      ? mergeWithPeers(manifest.name, own, peerRuns, { limit })
      : own;

    const lines = [];
    for (const w of warnings) lines.push(`⚠ ${w.text}`);
    merged.forEach((r, i) => {
      const it = r.item ?? {};
      const loc = it.line ? `${r.openPath}:${it.line}` : r.openPath;
      const tLow = String(it.title ?? "").toLowerCase();
      const warn = it.statusCanonical === "deprecated" && !tLow.includes("(deprecated)")
        ? " [DEPRECATED]"
        : (it.statusCanonical === "superseded" || it.supersededBy?.length) && !tLow.includes("(superseded)")
          ? " [SUPERSEDED]"
          : "";
      const weakTag = r.weak ? " [weak]" : "";
      const snippet = String(it.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
      const staleLines = (it.staleDecisionRefs ?? []).map((ref) => {
        const repl = ref.replacements?.length ? ` (→ ${ref.replacements.join(", ")})` : "";
        return `\n   ⚠ cites retired decision ${ref.id}${repl} — may need archive/replaced_by`;
      }).join("");
      lines.push(`${i + 1}. [${r.source}] [${it.kind}] ${it.title}${warn}${weakTag} (score=${r.score}, ${loc})${snippet ? `\n   ${snippet}${snippet.length >= 140 ? "…" : ""}` : ""}${staleLines}`);
    });
    return { text: lines.length ? lines.join("\n") : `No matches for "${query}".`, isError: false };
  }

  if (name === "ax_brief") {
    const taskArg = requireStringArg(args, "task");
    if (taskArg.error) return { invalidParams: taskArg.error };
    const budgetArg = optionalPositiveInt(args, "budget", 2800);
    if (budgetArg.error) return { invalidParams: budgetArg.error };
    const withPeersArg = optionalBoolean(args, "with_peers");
    if (withPeersArg.error) return { invalidParams: withPeersArg.error };
    const compactArg = optionalBoolean(args, "compact");
    if (compactArg.error) return { invalidParams: compactArg.error };
    const br = buildBrief(absRoot, taskArg.value, {
      compact: compactArg.value,
      budget: budgetArg.value,
      withPeers: withPeersArg.value,
      callerRoot: absRoot,
      writeCache: false,
      manifest,
      cards,
    });
    return { text: br.text, isError: false };
  }

  if (name === "ax_graph") {
    const fmtArg = optionalString(args, "format", "text");
    if (fmtArg.error) return { invalidParams: fmtArg.error };
    const fmt = fmtArg.value;
    if (!["text", "json", "mermaid"].includes(fmt)) return { invalidParams: `Invalid format: ${fmt}` };
    if (args.term !== undefined && typeof args.term !== "string") {
      return { invalidParams: "term must be a string" };
    }
    const term = typeof args.term === "string" && args.term.trim() ? args.term.trim() : null;
    if (fmt === "mermaid") return { text: formatGraphMermaid(graph, { term, cards, decisions }), isError: false };
    if (fmt === "json") return { text: JSON.stringify(filterSubgraph(graph, term, { cards, decisions }), null, 2), isError: false };
    return { text: formatGraphText(manifest.name, graph, { term, cards, decisions }), isError: false };
  }

  // ax_list
  const lines = cards.map((c) => {
    const st = normalizeStatus(c.status);
    return `- [${c.kind ?? "concept"}] ${c.name} (${c.id}, ${st.raw}) — ${c._file}`;
  });
  return { text: lines.length ? lines.join("\n") : "No concept cards found.", isError: false };
}

export function handleMcpMessage(root, msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: (msg && !Array.isArray(msg) && msg.id !== undefined) ? msg.id : null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }
  const { id, method, params } = msg;
  if (method === "notifications/initialized" || id === undefined) return null;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "ax-ledger", version: PKG_VERSION },
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  if (method === "tools/call") {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: "params must be an object" } };
    }
    if (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: "arguments must be an object" } };
    }
    try {
      const out = callTool(root, params.name, params.arguments ?? {});
      if (out.invalidParams) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: out.invalidParams } };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: out.text }],
          isError: out.isError,
        },
      };
    } catch (e) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: String(e.message) }], isError: true },
      };
    }
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

function findHeaderSep(buf) {
  const crlf = buf.indexOf("\r\n\r\n");
  const lf = buf.indexOf("\n\n");
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { idx: crlf, len: 4 };
  if (lf >= 0) return { idx: lf, len: 2 };
  return null;
}

export function startMcpServer(root = process.cwd()) {
  let buf = Buffer.alloc(0);
  const send = (res, framed) => {
    const body = Buffer.from(JSON.stringify(res), "utf8");
    if (framed) {
      process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
      process.stdout.write(body);
    } else {
      process.stdout.write(`${body.toString("utf8")}\n`);
    }
  };

  const processBuffer = (flushEnd = false) => {
    if (buf.length > MAX_FRAME_BYTES) {
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Message too large" } }, false);
      buf = Buffer.alloc(0);
      return;
    }
    while (buf.length > 0) {
      let lead = 0;
      while (lead < buf.length && (buf[lead] === 0x0d || buf[lead] === 0x0a)) lead++;
      if (lead > 0) {
        buf = buf.subarray(lead);
        if (!buf.length) return;
      }
      const headPeek = buf.subarray(0, Math.min(buf.length, 4096)).toString("utf8");
      const looksFramed = /^(?:Content-Length|Content-Type):/i.test(headPeek)
        || (!/^\s*[\[{]/.test(headPeek) && /^[A-Za-z][A-Za-z0-9-]*:\s/.test(headPeek));
      if (looksFramed) {
        const sep = findHeaderSep(buf);
        if (!sep) {
          if (flushEnd) {
            buf = Buffer.alloc(0);
            send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Missing or invalid Content-Length header" } }, true);
          }
          return;
        }
        const header = buf.subarray(0, sep.idx).toString("utf8");
        const m = header.match(/^Content-Length:\s*(\d+)\s*$/im);
        if (!m) {
          buf = buf.subarray(sep.idx + sep.len);
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Missing or invalid Content-Length header" } }, true);
          continue;
        }
        const len = Number(m[1]);
        if (!Number.isSafeInteger(len) || len < 0 || len > MAX_FRAME_BYTES) {
          buf = Buffer.alloc(0);
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Frame exceeds size limit" } }, true);
          return;
        }
        if (buf.length < sep.idx + sep.len + len) return;
        const body = buf.subarray(sep.idx + sep.len, sep.idx + sep.len + len).toString("utf8");
        buf = buf.subarray(sep.idx + sep.len + len);
        try {
          const reply = handleMcpMessage(root, JSON.parse(body));
          if (reply) send(reply, true);
        } catch (e) {
          send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e.message } }, true);
        }
      } else {
        const nl = buf.indexOf("\n");
        if (nl < 0) {
          if (!flushEnd) return;
          const tail = buf.toString("utf8").trim();
          buf = Buffer.alloc(0);
          if (!tail) return;
          try {
            const reply = handleMcpMessage(root, JSON.parse(tail));
            if (reply) send(reply, false);
          } catch (e) {
            send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e.message } }, false);
          }
          return;
        }
        const line = buf.subarray(0, nl).toString("utf8").trim();
        buf = buf.subarray(nl + 1);
        if (!line) continue;
        try {
          const reply = handleMcpMessage(root, JSON.parse(line));
          if (reply) send(reply, false);
        } catch (e) {
          send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e.message } }, false);
        }
      }
    }
  };

  process.stdin.on("data", (chunk) => {
    if (buf.length + chunk.length > MAX_FRAME_BYTES) {
      buf = Buffer.alloc(0);
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Message too large" } }, false);
      return;
    }
    buf = Buffer.concat([buf, chunk]);
    processBuffer(false);
  });
  process.stdin.on("end", () => {
    processBuffer(true);
  });
}
