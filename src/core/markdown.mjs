// Fence-aware Markdown section parser, strict YAML-subset frontmatter parser, MADR/Nygard ADR parser,
// decision-table parser, supersede graph, and token estimator.
// Zero dependencies (Node 18+ standard library only).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ID_TOKEN_RE = /\b(?:ADR|RFC|DEC|DR|DESIGN|PROP)[-_]?\d{1,5}\b/gi;
const MD_LINK_RE = /\[[^\]]*\]\(([^)#\s]+\.md)(?:#[^)\s]*)?\)/gi;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

export function estimateTokens(text) {
  const s = String(text ?? "");
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x3000) cjk++;
  }
  const rest = s.length - cjk;
  return Math.max(1, Math.ceil(rest / 4 + cjk * 0.9));
}

export function asList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x ?? "").trim()).filter(Boolean);
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      return trimmed.slice(1, -1).split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
    return trimmed.split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  }
  return [];
}

function unquote(s) {
  return String(s ?? "").trim().replace(/^["']|["']$/g, "");
}

/**
 * Strict, minimal YAML-subset frontmatter parser.
 * Strips UTF-8 BOM, supports inline arrays ([a, b]) and block lists (key:\n  - a),
 * and ignores unclosed opening "---" fences that hit headings or non-YAML prose before closing.
 */
export function parseFrontMatter(raw) {
  const src = String(raw ?? "").replace(/^\uFEFF/, "");
  const lines = src.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { meta: {}, body: src, bodyStartLine: 1 };
  }

  let endIdx = -1;
  let sawKv = false;
  let sawHeading = false;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "---" || t === "...") {
      endIdx = i;
      break;
    }
    if (!t) continue;
    if (t.startsWith("#")) {
      if (/^#{1,6}\s/.test(lines[i])) sawHeading = true;
      continue;
    }
    const isKv = /^[A-Za-z0-9_-]+\s*:/.test(lines[i]);
    const isListItem = /^\s+-\s+/.test(lines[i]) || /^-\s+/.test(lines[i]);
    const isIndented = /^\s+/.test(lines[i]);
    if (!isKv && !isListItem && !isIndented) {
      return { meta: {}, body: src, bodyStartLine: 1 };
    }
    if (isKv) sawKv = true;
  }
  if (endIdx < 1 || (sawHeading && !sawKv)) {
    return { meta: {}, body: src, bodyStartLine: 1 };
  }

  const meta = {};
  let currentListKey = null;
  for (let i = 1; i < endIdx; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentListKey) {
      if (!Array.isArray(meta[currentListKey])) meta[currentListKey] = [];
      const item = unquote(listMatch[1]);
      if (item) meta[currentListKey].push(item);
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      currentListKey = null;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rawVal = kv[2].trim();
    if (!rawVal) {
      meta[key] = [];
      currentListKey = key;
    } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      meta[key] = rawVal.slice(1, -1).split(",").map(unquote).filter(Boolean);
      currentListKey = null;
    } else {
      meta[key] = unquote(rawVal);
      currentListKey = null;
    }
  }

  const bodyLines = lines.slice(endIdx + 1);
  return { meta, body: bodyLines.join("\n"), bodyStartLine: endIdx + 2 };
}

function extractIds(val) {
  const out = [];
  const seen = new Set();
  const str = Array.isArray(val) ? val.join(" ") : String(val ?? "");
  ID_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = ID_TOKEN_RE.exec(str)) !== null) {
    const norm = m[0].toUpperCase().replace(/_/g, "-");
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function extractMdLinks(val) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(val) ? val : [String(val ?? "")];
  for (const item of list) {
    const s = String(item ?? "");
    MD_LINK_RE.lastIndex = 0;
    let m;
    while ((m = MD_LINK_RE.exec(s)) !== null) {
      const p = m[1].replace(/\\/g, "/").replace(/^\.\//, "");
      if (!seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
    const trimmed = s.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (/\.md$/i.test(trimmed) && !/\s/.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function stripHtmlComments(text) {
  return String(text ?? "").replace(/<!--[\s\S]*?-->/g, "");
}

function isPlainSetextLine(line) {
  const t = line.trim();
  if (!t) return false;
  if (/^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>|\||`{3,}|~{3,})/.test(t)) return false;
  return true;
}

function cleanSectionText(lines) {
  const withoutComments = stripHtmlComments(lines.join("\n"));
  // Check whether any real text exists outside fence markers
  const stripped = withoutComments
    .split(/\r?\n/)
    .filter((l) => !FENCE_OPEN_RE.test(l))
    .join("\n")
    .trim();
  if (!stripped) return "";
  return withoutComments.trim();
}

export function parseMarkdownSections(file, relPath, kind, authority = 1.0, opts = {}) {
  if (!file || !existsSync(file)) return [];
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { return []; }
  if (!raw) return [];

  const tableRows = Boolean(opts.tableRows);
  const rowWeight = Number.isFinite(opts.rowWeight) ? opts.rowWeight : Number(process.env.AX_ROW_WEIGHT || 0.6);
  const partLabel = opts.partLabel ?? "part";
  const maxChars = Number.isFinite(opts.maxChars) && opts.maxChars > 200 ? opts.maxChars : 0;
  const repoRoot = opts.repoRoot ?? null;
  const { meta, body, bodyStartLine } = parseFrontMatter(raw);

  const fmStatusRaw = Array.isArray(meta.status) ? meta.status.join(" ") : String(meta.status ?? "");
  const fmStatus = fmStatusRaw.toLowerCase();
  const fmSupField = meta["superseded-by"] ?? meta.superseded_by ?? "";
  const fmReplField = meta["replaced-by"] ?? meta.replaced_by ?? "";
  const fmSupersededBy = [...new Set([...extractIds(fmSupField), ...extractIds(fmReplField)])];
  const fmReplacedFiles = [...new Set([...extractMdLinks(fmSupField), ...extractMdLinks(fmReplField)])];
  const fmAliases = asList(meta.aliases);
  const fmKeywords = asList(meta.keywords);
  const fmInstead = Array.isArray(meta.instead) ? meta.instead.join(" ") : String(meta.instead ?? "").trim();

  const fmStatusCanonical = (fmSupersededBy.length || fmReplacedFiles.length || /\b(?:superseded|replaced)\b|대체됨/.test(fmStatus))
    ? (/\b(?:deprecated|obsolete|retired|abolished|rejected)\b|폐지|폐기/.test(fmStatus) ? "deprecated" : "superseded")
    : /\b(?:deprecated|obsolete|retired|abolished|rejected)\b|폐지|폐기/.test(fmStatus)
      ? "deprecated"
      : null;

  const lines = body.split(/\r?\n/);
  const base = path.basename(relPath);
  const sections = [];
  let curTitle = base;
  let curStart = bodyStartLine;
  let buf = [];
  let fenceChar = null;
  let fenceLen = 0;

  const flush = () => {
    const cleaned = cleanSectionText(buf);
    if (cleaned) sections.push({ title: curTitle, start: curStart, lines: buf.slice() });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = line.match(FENCE_OPEN_RE);
    if (fm) {
      const marker = fm[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = null;
        fenceLen = 0;
      }
      buf.push(line);
      continue;
    }

    if (!fenceChar) {
      const hm = line.match(/^ {0,3}(#{1,3})\s+(.+?)\s*#*\s*$/);
      if (hm) {
        flush();
        curTitle = `${base} · ${hm[2].trim()}`;
        curStart = bodyStartLine + i;
        buf = [];
        continue;
      }
      // Setext headings (Title\n=== or Title\n---)
      const next = lines[i + 1];
      if (next && /^ {0,3}(?:={2,}|-{2,})\s*$/.test(next) && isPlainSetextLine(line) && buf.length > 0 && buf[buf.length - 1].trim() === "") {
        flush();
        curTitle = `${base} · ${line.trim()}`;
        curStart = bodyStartLine + i;
        buf = [];
        i++; // skip underline
        continue;
      }
      if (next && /^ {0,3}(?:={2,}|-{2,})\s*$/.test(next) && isPlainSetextLine(line) && sections.length === 0 && buf.length === 0) {
        curTitle = `${base} · ${line.trim()}`;
        curStart = bodyStartLine + i;
        buf = [];
        i++;
        continue;
      }
    }

    buf.push(line);
  }
  flush();

  const make = (sec, idx, { text, line, title, part }) => ({
    ...(part === "row" ? { parentUid: `${kind}:${relPath}:${sec.start}` } : {}),
    uid: `${kind}:${relPath}:${line}${part ? `:${part}` : ""}`,
    kind,
    id: `${relPath}#L${line}`,
    ...(repoRoot ? { repoRoot, relFile: relPath } : {}),
    file: relPath,
    line,
    title,
    ...(fmAliases.length || fmKeywords.length ? { aliases: [...new Set([...fmAliases, ...fmKeywords])] } : {}),
    text: stripHtmlComments(text).trim().slice(0, 3500),
    tags: [kind, path.basename(relPath, ".md")],
    authority: part === "row" ? Number((authority * rowWeight).toFixed(3)) : authority,
    supersededBy: fmSupersededBy.slice(),
    ...(fmReplacedFiles.length ? { replacedByFiles: fmReplacedFiles.slice() } : {}),
    ...(fmInstead ? { instead: fmInstead } : {}),
    ...(fmSupersededBy.length || fmReplacedFiles.length ? { supersedeMode: "full" } : {}),
    ...(fmStatusCanonical ? { statusCanonical: fmStatusCanonical } : {}),
    prevTitle: idx > 0 ? sections[idx - 1].title : null,
    nextTitle: idx < sections.length - 1 ? sections[idx + 1].title : null,
  });

  const chunks = [];
  sections.forEach((sec, idx) => {
    const text = stripHtmlComments(sec.lines.join("\n")).trim();
    if (!text) return;
    if (maxChars && text.length > maxChars) {
      const paras = [];
      let pbuf = [];
      let pstart = sec.start + 1;
      sec.lines.forEach((l, j) => {
        if (!l.trim()) {
          if (pbuf.length) paras.push({ text: pbuf.join("\n"), line: pstart });
          pbuf = [];
          pstart = sec.start + j + 2;
        } else {
          if (!pbuf.length) pstart = sec.start + j + 1;
          pbuf.push(l);
        }
      });
      if (pbuf.length) paras.push({ text: pbuf.join("\n"), line: pstart });
      const groups = [];
      for (const p of paras) {
        const last = groups[groups.length - 1];
        if (last && last.text.length + p.text.length + 2 <= maxChars) last.text += `\n\n${p.text}`;
        else groups.push({ text: p.text, line: p.line });
      }
      groups.forEach((g, gi) => chunks.push(make(sec, idx, {
        text: g.text,
        line: gi === 0 ? sec.start : g.line,
        title: gi === 0 ? sec.title : `${sec.title} (${partLabel} ${gi + 1})`,
      })));
    } else {
      chunks.push(make(sec, idx, { text, line: sec.start, title: sec.title }));
    }

    if (tableRows) {
      let header = null;
      sec.lines.forEach((l, j) => {
        const t = l.trim();
        if (!/^\|.*\|$/.test(t)) { header = null; return; }
        const cells = t.slice(1, -1).split("|").map((c) => c.trim());
        if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) return;
        if (!header) { header = cells; return; }
        const rowText = cells.map((c, k) => (header[k] && header[k] !== c ? `${header[k]}: ${c}` : c)).filter(Boolean).join(" · ");
        const line = sec.start + j + 1;
        const head = cells.find((c) => c.replace(/[*`]/g, "").trim()) ?? "";
        chunks.push(make(sec, idx, {
          text: rowText,
          line,
          title: `${sec.title} › ${head.replace(/[*`]/g, "").slice(0, 40)}`,
          part: "row",
        }));
      });
    }
  });
  return chunks;
}

function extractStatusSection(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  let capturing = false;
  let fenceChar = null;
  let fenceLen = 0;
  const out = [];
  for (const line of lines) {
    const fm = line.match(FENCE_OPEN_RE);
    if (fm) {
      const marker = fm[1];
      if (!fenceChar) { fenceChar = marker[0]; fenceLen = marker.length; }
      else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) { fenceChar = null; fenceLen = 0; }
      if (capturing) out.push(line);
      continue;
    }
    if (!fenceChar) {
      if (!capturing && /^ {0,3}##\s+(?:Status|Decision Status|상태)\s*#*\s*$/i.test(line)) {
        capturing = true;
        continue;
      }
      if (capturing && /^ {0,3}##\s+/.test(line)) break;
    }
    if (capturing) out.push(line);
  }
  return out.join("\n").trim();
}

/**
 * Parse a MADR / Nygard ADR Markdown file into a decision record with supersede links.
 */
export function parseAdrFile(file, relPath, { repoRoot = null } = {}) {
  if (!file || !existsSync(file)) return null;
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { return null; }
  const { meta, body } = parseFrontMatter(raw);
  const base = path.basename(relPath, ".md");
  const titleMatch = body.match(/^#\s+(.+?)\s*#*\s*$/m);
  const title = titleMatch ? titleMatch[1].trim() : base;

  const idMatch = `${Array.isArray(meta.id) ? meta.id[0] ?? "" : meta.id ?? ""} ${base} ${title}`.match(/\b((?:ADR|RFC|DEC|DR|DESIGN|PROP)[-_]?\d{1,5})\b/i);
  const id = idMatch ? idMatch[1].toUpperCase().replace(/_/g, "-") : base.toUpperCase();

  const metaStatusStr = Array.isArray(meta.status) ? meta.status.join(" ") : String(meta.status ?? "");
  let statusText = metaStatusStr;
  const statusSec = extractStatusSection(body);
  if (statusSec) statusText = `${statusText}\n${statusSec}`.trim();
  const statusLine = body.match(/^(?:>\s*)?\*\*(?:Status|상태)\*\*:\s*(.+)$/im);
  if (statusLine) statusText = `${statusText}\n${statusLine[1].trim()}`.trim();

  const metaSupByField = meta["superseded-by"] ?? meta.superseded_by ?? meta["replaced-by"] ?? meta.replaced_by ?? "";
  const metaSupersedesField = meta.supersedes ?? meta.replaces ?? "";
  const supersededBy = new Set(extractIds(metaSupByField));
  const supersedes = new Set(extractIds(metaSupersedesField));
  const replacedByFiles = new Set(extractMdLinks(metaSupByField));
  const aliases = [...new Set([...asList(meta.aliases), ...asList(meta.keywords)])];

  for (const m of statusText.matchAll(/(?:superseded|replaced)\s+by\s+([^\n.;]+)/gi)) {
    for (const ref of extractIds(m[1])) supersededBy.add(ref);
    for (const fref of extractMdLinks(m[1])) replacedByFiles.add(fref);
  }
  for (const m of statusText.matchAll(/(?:대체됨|폐기됨|대체)\s*[→:]\s*([^\n.;]+)/gi)) {
    for (const ref of extractIds(m[1])) supersededBy.add(ref);
    for (const fref of extractMdLinks(m[1])) replacedByFiles.add(fref);
  }
  for (const m of statusText.matchAll(/(?:supersedes|replaces)\s+([^\n.;]+)/gi)) {
    for (const ref of extractIds(m[1])) supersedes.add(ref);
  }
  for (const m of body.matchAll(/(?:^|\n)(?:Supersedes|Replaces):\s*([^\n]+)/gi)) {
    for (const ref of extractIds(m[1])) supersedes.add(ref);
  }
  const selfSupersede = supersededBy.has(id) || supersedes.has(id);
  supersededBy.delete(id);
  supersedes.delete(id);

  let statusCanonical = "active";
  if (supersededBy.size || replacedByFiles.size || /\b(?:superseded|replaced)\b|대체됨/i.test(statusText)) {
    statusCanonical = "superseded";
  } else if (/\b(?:deprecated|rejected|obsolete|retired|abolished)\b|폐지|폐기/i.test(statusText)) {
    statusCanonical = "deprecated";
  } else if (/\b(?:proposed|draft)\b|초안/i.test(statusText)) {
    statusCanonical = "proposed";
  }

  return {
    uid: `decision:${relPath}:${id}`,
    kind: "decision",
    id,
    title: `${id}: ${title.replace(new RegExp(`^${id}[:\\s.-]*`, "i"), "").trim() || title}`,
    ...(repoRoot ? { repoRoot, relFile: relPath } : {}),
    file: relPath,
    line: 1,
    ...(aliases.length ? { aliases } : {}),
    text: stripHtmlComments(body).replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim().slice(0, 3200),
    status: statusText.split(/\r?\n/)[0]?.trim() || statusCanonical,
    statusCanonical,
    supersedes: [...supersedes],
    supersededBy: [...supersededBy],
    ...(selfSupersede ? { selfSupersede: true } : {}),
    ...(replacedByFiles.size ? { replacedByFiles: [...replacedByFiles] } : {}),
    supersedeMode: supersededBy.size || replacedByFiles.size ? "full" : null,
    tags: ["decision", "adr", id, statusCanonical, path.basename(relPath, ".md")],
    authority: statusCanonical === "deprecated" ? 0.3 : statusCanonical === "superseded" ? 0.35 : 1.5,
  };
}

/**
 * Parse a Markdown decision table (`| ID | Decision | Status | ...`).
 */
export function parseDecisionTable(file, relPath, { repoRoot = null } = {}) {
  if (!file || !existsSync(file)) return [];
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!/^\|.*\|$/.test(line)) continue;
    const cells = line.slice(1, -1).split("|").map((c) => c.trim());
    if (cells.length < 2 || cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) continue;
    const idMatch = cells[0].replace(/[*`]/g, "").match(/^((?:ADR|RFC|DEC|DR|DESIGN|PROP)-?\d+|[D]-\d+)$/i);
    if (!idMatch) continue;
    const id = idMatch[1].toUpperCase();
    const rest = cells.slice(1).join(" · ");
    const supersededBy = new Set();
    const supersedes = new Set();
    for (const m of rest.matchAll(/(?:superseded\s+by|replaced\s+by|대체됨\s*→|→)\s*([^\n|;,]+)/gi)) {
      for (const ref of extractIds(m[1])) if (ref !== id) supersededBy.add(ref);
      for (const dm of m[1].matchAll(/\bD-\d+\b/gi)) if (dm[0].toUpperCase() !== id) supersededBy.add(dm[0].toUpperCase());
    }
    for (const m of rest.matchAll(/(?:supersedes|replaces|대체:)\s*([^\n|;,]+)/gi)) {
      for (const ref of extractIds(m[1])) if (ref !== id) supersedes.add(ref);
      for (const dm of m[1].matchAll(/\bD-\d+\b/gi)) if (dm[0].toUpperCase() !== id) supersedes.add(dm[0].toUpperCase());
    }
    const isDep = /\b(?:deprecated|abolished)\b|폐지/i.test(rest);
    const statusCanonical = supersededBy.size ? "superseded" : isDep ? "deprecated" : "active";
    out.push({
      uid: `decision:${relPath}:${id}`,
      kind: "decision",
      id,
      fromTable: true,
      title: `${id}: ${cells[1].replace(/[*`]/g, "").slice(0, 90)}`,
      ...(repoRoot ? { repoRoot, relFile: relPath } : {}),
      file: relPath,
      line: i + 1,
      text: rest.slice(0, 2000),
      status: statusCanonical,
      statusCanonical,
      supersedes: [...supersedes],
      supersededBy: [...supersededBy],
      supersedeMode: supersededBy.size ? "full" : null,
      tags: ["decision", id, statusCanonical],
      authority: statusCanonical === "deprecated" ? 0.3 : statusCanonical === "superseded" ? 0.35 : 1.45,
    });
  }
  return out;
}

/**
 * Resolve bidirectional supersedes <-> supersededBy edges across decision items.
 * Returns { decisions, dangling, cycles }.
 */
export function applySupersedeGraph(decisions) {
  const byId = new Map();
  const byBaseFile = new Map();
  for (const d of decisions) {
    if (!d?.id) continue;
    const key = String(d.id).toUpperCase();
    d.supersedes = [...new Set((d.supersedes ?? []).map((x) => String(x).toUpperCase()))];
    d.supersededBy = [...new Set((d.supersededBy ?? []).map((x) => String(x).toUpperCase()))];
    byId.set(key, d);
    if (d.file) byBaseFile.set(path.basename(d.file).toLowerCase(), key);
  }

  for (const d of decisions) {
    const selfId = String(d.id).toUpperCase();
    for (const fref of d.replacedByFiles ?? []) {
      const targetId = byBaseFile.get(path.basename(fref).toLowerCase());
      if (targetId && targetId !== selfId && !d.supersededBy.includes(targetId)) {
        d.supersededBy.push(targetId);
      }
    }
    for (const target of d.supersedes) {
      const t = byId.get(target);
      if (t && !t.supersededBy.includes(selfId)) t.supersededBy.push(selfId);
    }
    for (const repl of d.supersededBy) {
      const r = byId.get(repl);
      if (r && !r.supersedes.includes(selfId)) r.supersedes.push(selfId);
    }
  }

  const dangling = [];
  for (const d of decisions) {
    if (d.supersededBy.length) {
      d.supersedeMode = "full";
      d.statusCanonical = "superseded";
      d.authority = Math.min(d.authority ?? 1.0, 0.35);
    }
    for (const ref of d.supersededBy) {
      if (!byId.has(ref)) dangling.push({ from: d.id, target: ref, kind: "superseded_by", file: d.file });
    }
    for (const ref of d.supersedes) {
      if (!byId.has(ref)) dangling.push({ from: d.id, target: ref, kind: "supersedes", file: d.file });
    }
  }

  const cycles = [];
  for (const d of decisions) {
    if (d.selfSupersede) {
      const sid = String(d.id).toUpperCase();
      cycles.push([sid, sid]);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const dfs = (id, stack) => {
    visiting.add(id);
    const node = byId.get(id);
    for (const nxt of node?.supersededBy ?? []) {
      if (!byId.has(nxt)) continue;
      if (visiting.has(nxt)) {
        const at = stack.indexOf(nxt);
        cycles.push([...stack.slice(at), nxt]);
      } else if (!visited.has(nxt)) {
        dfs(nxt, [...stack, nxt]);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of byId.keys()) {
    if (!visited.has(id)) dfs(id, [id]);
  }

  return { decisions, dangling, cycles };
}

const HISTORICAL_PREFIX_RE = /(?:\b(?:supersedes?|replaces?|replaced|deprecated|obsoletes?|obsoleted|migrating\s+from|migrated\s+from|formerly|previously|instead\s+of|overturns?|abolishes?|retires?|retired|archived|legacy)\b|뒤집음|대체|폐지|폐기|이전|보류|기존)/i;
const DECISION_RANGE_RE = /\b((?:ADR|RFC|DEC|DR|DESIGN|PROP)[-_]?\d+|[dg]\d+|D-\d+)\s*(?:\.\.|~|–|—)\s*((?:ADR|RFC|DEC|DR|DESIGN|PROP)[-_]?\d+|[dg]\d+|D-\d+)\b/gi;
const INACTIVE_DOC_STATUS_RE = /\b(?:archive|archived|deprecated|obsolete|retired|abolished|rejected|superseded|replaced)\b|보관|폐지|폐기|대체됨/i;
const ARCHIVE_PATH_RE = /(?:^|\/)(?:_archive|archive|archived)\//i;

export function isArchivePath(relPath) {
  if (!relPath) return false;
  const norm = String(relPath).replace(/\\/g, "/").replace(/^\.\//, "");
  return ARCHIVE_PATH_RE.test(norm);
}

function stripFencedBlocks(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of lines) {
    const fm = line.match(FENCE_OPEN_RE);
    if (fm) {
      const marker = fm[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (!fenceChar) out.push(line);
  }
  return out.join("\n");
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isFullyRetiredDecision(d) {
  if (!d || d.supersedeMode === "partial") return false;
  return Boolean(
    (d.supersededBy?.length && (d.supersedeMode === "full" || !d.supersedeMode))
    || d.statusCanonical === "deprecated"
    || d.statusCanonical === "superseded",
  );
}

function isInactiveDocFrontMatter(meta = {}) {
  const st = Array.isArray(meta.status) ? meta.status.join(" ") : String(meta.status ?? "");
  if (INACTIVE_DOC_STATUS_RE.test(st)) return true;
  if (extractIds(meta["replaced-by"] ?? meta.replaced_by ?? "").length) return true;
  if (extractIds(meta["superseded-by"] ?? meta.superseded_by ?? "").length) return true;
  if (extractMdLinks(meta["replaced-by"] ?? meta.replaced_by ?? "").length) return true;
  if (extractMdLinks(meta["superseded-by"] ?? meta.superseded_by ?? "").length) return true;
  return false;
}

/**
 * Scan the header zone (frontmatter metadata + leading body) of an active Markdown doc
 * for references to fully retired decisions. Returns deduped matches with replacement pointers.
 */
export function findStaleDecisionRefs(rawText, retiredDecisions, { maxChars = 2200, relPath = null } = {}) {
  if (!rawText || !retiredDecisions) return [];
  if (relPath && isArchivePath(relPath)) return [];
  const { meta, body } = parseFrontMatter(rawText);
  if (isInactiveDocFrontMatter(meta)) return [];

  const list = retiredDecisions instanceof Map ? [...retiredDecisions.values()] : [...retiredDecisions];
  const retired = list.filter(isFullyRetiredDecision);
  if (!retired.length) return [];

  const normRel = relPath ? String(relPath).replace(/\\/g, "/").replace(/^\.\//, "") : null;
  const relBase = normRel ? path.posix.basename(normRel).toLowerCase() : null;

  const fmParts = [];
  for (const [k, v] of Object.entries(meta)) {
    if (["status", "replaced_by", "replaced-by", "superseded_by", "superseded-by"].includes(k)) continue;
    fmParts.push(Array.isArray(v) ? v.join(" ") : String(v ?? ""));
  }
  const cleanBody = stripFencedBlocks(stripHtmlComments(body)).slice(0, Math.max(0, maxChars));
  const scanZone = [fmParts.join("\n"), cleanBody].filter(Boolean).join("\n");
  if (!scanZone) return [];

  const out = [];
  const seen = new Set();
  for (const d of retired) {
    const id = String(d.id ?? "").trim();
    if (!id) continue;
    const upper = id.toUpperCase();
    if (seen.has(upper)) continue;

    if (normRel && d.file && String(d.file).replace(/\\/g, "/").replace(/^\.\//, "") === normRel) continue;
    const replFiles = (d.replacedByFiles ?? []).map((f) => String(f).replace(/\\/g, "/").replace(/^\.\//, ""));
    if (normRel && replFiles.some((f) => f === normRel || (!f.includes("/") && f.toLowerCase() === relBase))) continue;

    const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(id)}(?![A-Za-z0-9_-])`, "gi");
    let match;
    let flagged = false;
    while ((match = re.exec(scanZone)) !== null) {
      const lineStart = scanZone.lastIndexOf("\n", Math.max(0, match.index - 1)) + 1;
      const linePrefix = scanZone.slice(Math.max(lineStart, match.index - 64), match.index);
      const clausePrefix = linePrefix.split(/[.。!?]\s+/).pop() ?? linePrefix;
      if (HISTORICAL_PREFIX_RE.test(clausePrefix)) continue;
      flagged = true;
      break;
    }
    if (flagged) {
      seen.add(upper);
      const replacements = [...new Set([...(d.supersededBy ?? []).map(String), ...replFiles])];
      out.push({ id, status: d.statusCanonical ?? "superseded", replacements });
    }
  }
  return out;
}

/**
 * Detect unexpanded decision ID ranges (e.g., "ADR-001..ADR-005", "g20~g25").
 */
export function findDecisionRanges(text) {
  const src = String(text ?? "");
  if (!src) return [];
  const seen = new Set();
  const out = [];
  DECISION_RANGE_RE.lastIndex = 0;
  let m;
  while ((m = DECISION_RANGE_RE.exec(src)) !== null) {
    const raw = m[0];
    if (!seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
  }
  return out;
}

