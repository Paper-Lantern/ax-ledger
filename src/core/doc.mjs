// Budgeted Markdown section reader (outline TOC, section extraction, --from pagination,
// in-file --find search, and privacy-enforced --peer cross-repo reads).
// Zero dependencies (Node 18+ standard library only).
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isPeerFileAllowed, peerRootOf } from "./federation.mjs";
import { loadManifest, realPathSafe, safeResolveInside, toPosix } from "./manifest.mjs";
import { parseFrontMatter } from "./markdown.mjs";

export const DEFAULT_DOC_MAX = 12000;

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Parse ATX headings (H1-H6) outside YAML frontmatter and fenced code blocks.
 * Each section ends on the line before the next heading of equal or higher level.
 */
export function parseDocOutline(rawText) {
  const src = String(rawText ?? "").replace(/^\uFEFF/, "");
  const lines = src.split(/\r?\n/);
  const { bodyStartLine } = parseFrontMatter(src);
  const sections = [];
  let fenceChar = null;
  let fenceLen = 0;

  for (let i = Math.max(0, bodyStartLine - 1); i < lines.length; i++) {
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
      continue;
    }
    if (!fenceChar) {
      const m = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (m) {
        sections.push({
          no: sections.length + 1,
          level: m[1].length,
          title: m[2].trim(),
          start: i + 1,
          end: lines.length,
          chars: 0,
        });
      }
    }
  }

  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const next = sections.slice(i + 1).find((n) => n.level <= s.level);
    if (next) s.end = next.start - 1;
    s.chars = lines.slice(s.start - 1, s.end).join("\n").length;
  }

  return { lines, sections };
}

/**
 * Slice 1-based inclusive line range [start, end] within maxChars.
 * Always emits at least line `start` when start <= end so pagination never stalls.
 */
export function clipLines(lines, start, end, maxChars) {
  const got = [];
  let total = 0;
  let i = start;
  for (; i <= end && i <= lines.length; i++) {
    const l = lines[i - 1];
    if (got.length && total + l.length + 1 > maxChars) {
      return { text: got.join("\n"), next: i };
    }
    got.push(l);
    total += l.length + 1;
  }
  return { text: got.join("\n"), next: null };
}

/**
 * Select sections by `#N` index, exact normalized heading, or substring match.
 * Preserves document order and drops sections strictly nested inside another selected section.
 */
export function pickDocSections(sections, selectors = []) {
  const norm = (t) => String(t ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const chosen = new Set();
  const missing = [];
  for (const raw of selectors ?? []) {
    const w = String(raw ?? "").trim();
    if (!w) continue;
    const num = w.match(/^#(\d+)$/);
    let hit = [];
    if (num) {
      hit = sections.filter((s) => s.no === Number(num[1]));
    } else {
      const target = norm(w);
      const exact = sections.filter((s) => norm(s.title) === target);
      hit = exact.length ? exact : sections.filter((s) => norm(s.title).includes(target));
    }
    if (!hit.length) missing.push(w);
    else for (const s of hit) chosen.add(s);
  }
  const ordered = sections.filter((s) => chosen.has(s));
  const hits = ordered.filter((s) => !ordered.some((o) => o !== s && o.start < s.start && o.end >= s.end));
  return { hits, missing };
}

function fail(code, error, exitCode = 2, extra = {}) {
  return { ok: false, code, error, text: error, exitCode, ...extra };
}

/**
 * Read a Markdown document's outline TOC, selected sections, line-paginated slice,
 * or in-file substring matches within a strict character budget.
 */
export function readDoc(root, relFile, opts = {}) {
  const {
    sections = [],
    find = null,
    fromLine = null,
    maxChars = DEFAULT_DOC_MAX,
    peer = null,
    cmdLabel = "ax",
  } = opts;

  if (typeof relFile !== "string" || !relFile.trim() || relFile.includes("\0")) {
    return fail("INVALID_PARAMS", "File path is required", 2);
  }
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    return fail("INVALID_PARAMS", "maxChars must be a positive integer", 2);
  }
  if (fromLine !== null && fromLine !== undefined && (!Number.isInteger(fromLine) || fromLine < 1)) {
    return fail("INVALID_PARAMS", "fromLine must be a positive integer", 2);
  }
  const wantedSections = Array.isArray(sections)
    ? sections.map((s) => String(s ?? "").trim()).filter(Boolean)
    : [];
  const hasFind = find !== null && find !== undefined;
  if (hasFind) {
    if (typeof find !== "string" || !find.trim()) {
      return fail("INVALID_PARAMS", "find query must be a non-empty string", 2);
    }
    if (wantedSections.length > 0 || (fromLine !== null && fromLine !== undefined)) {
      return fail("INVALID_PARAMS", "find cannot be combined with sections or fromLine", 2);
    }
  }
  if (peer !== null && peer !== undefined && (typeof peer !== "string" || !peer.trim())) {
    return fail("INVALID_PARAMS", "peer must be a non-empty string", 2);
  }

  const absRoot = realPathSafe(root);
  const cleanRel = relFile.trim();
  const peerName = peer ? peer.trim() : null;
  let fullPath = null;
  let displayFile = null;

  if (peerName) {
    const { manifest } = loadManifest(absRoot);
    const peerCfg = (manifest.peers ?? []).find((p) => p?.name === peerName);
    if (!peerCfg) {
      return fail("UNKNOWN_PEER", `Unknown peer "${peerName}" (configure it under peers in ax.json)`, 2);
    }
    const peerDir = peerRootOf(absRoot, peerCfg);
    if (!peerDir) {
      return fail("PATH_OUTSIDE_ROOT", `Peer path escapes sibling workspace: ${peerName}`, 2);
    }
    if (!existsSync(peerDir) || !statSync(peerDir).isDirectory()) {
      return fail("PEER_NOT_FOUND", `Peer directory not found: ${peerName}`, 1);
    }
    if (path.isAbsolute(cleanRel) || /^[A-Za-z]:[\\/]/.test(cleanRel)) {
      return fail("PATH_OUTSIDE_ROOT", `File path escapes peer root: ${cleanRel}`, 2);
    }
    fullPath = safeResolveInside(peerDir, cleanRel);
    if (!fullPath) {
      return fail("PATH_OUTSIDE_ROOT", `File path escapes peer root: ${cleanRel}`, 2);
    }
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      return fail("FILE_NOT_FOUND", `File not found in peer "${peerName}": ${cleanRel}`, 1);
    }
    const perm = isPeerFileAllowed(peerDir, cleanRel, peerCfg);
    if (!perm.allowed) {
      return fail("PRIVACY_BLOCKED", `Access blocked by peer privacy policy: ${perm.reason}`, 2);
    }
    displayFile = perm.normRel;
  } else {
    if (path.isAbsolute(cleanRel) || /^[A-Za-z]:[\\/]/.test(cleanRel)) {
      return fail("PATH_OUTSIDE_ROOT", `File path escapes repository root: ${cleanRel}`, 2);
    }
    fullPath = safeResolveInside(absRoot, cleanRel);
    if (!fullPath) {
      return fail("PATH_OUTSIDE_ROOT", `File path escapes repository root: ${cleanRel}`, 2);
    }
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      return fail("FILE_NOT_FOUND", `File not found: ${cleanRel}`, 1);
    }
    displayFile = toPosix(path.relative(absRoot, fullPath));
  }

  let raw = "";
  try {
    raw = readFileSync(fullPath, "utf8");
  } catch (e) {
    return fail("READ_ERROR", `Failed to read ${displayFile}: ${e.message}`, 1);
  }

  const { lines, sections: outline } = parseDocOutline(raw);
  const cmd = `${cmdLabel} doc ${peerName ? `--peer ${peerName} ` : ""}${displayFile}`;

  // Mode 1: in-file substring search grouped by enclosing heading
  if (hasFind) {
    const q = find.trim();
    const lowerQ = q.toLowerCase();
    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const at = line.toLowerCase().indexOf(lowerQ);
      if (at < 0) continue;
      const from = Math.max(0, at - 60);
      const snippet = `${from ? "…" : ""}${line.slice(from, from + 160).trim()}${from + 160 < line.length ? "…" : ""}`;
      const sec = outline.filter((s) => s.start <= i + 1).at(-1) ?? null;
      hits.push({
        line: i + 1,
        section: sec ? sec.no : null,
        sectionTitle: sec ? sec.title : null,
        text: snippet,
      });
    }
    if (!hits.length) {
      return {
        ok: true,
        mode: "find",
        file: displayFile,
        peer: peerName,
        query: q,
        hits: [],
        truncated: false,
        totalHits: 0,
        text: `No lines matching "${q}" in ${displayFile}.`,
        exitCode: 1,
      };
    }
    const outLines = [];
    let lastSec = undefined;
    let used = 0;
    let truncated = false;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const head = h.section !== lastSec && h.section !== null
        ? `#${h.section} ${String(h.sectionTitle ?? "").slice(0, 100)}\n`
        : "";
      lastSec = h.section;
      const row = `${head}  ${h.line}: ${h.text}`;
      if (used && used + row.length + 1 > maxChars) {
        outLines.push(`… ${hits.length - i} more matches. Narrow the query or increase --max.`);
        truncated = true;
        break;
      }
      outLines.push(row);
      used += row.length + 1;
    }
    return {
      ok: true,
      mode: "find",
      file: displayFile,
      peer: peerName,
      query: q,
      hits,
      truncated,
      totalHits: hits.length,
      text: outLines.join("\n"),
      exitCode: 0,
    };
  }

  // Mode 2: TOC outline with automatic deep-heading collapse
  if (!wantedSections.length && (fromLine === null || fromLine === undefined)) {
    const totalChars = lines.join("\n").length;
    if (!outline.length) {
      return {
        ok: true,
        mode: "toc",
        file: displayFile,
        peer: peerName,
        totalChars,
        totalLines: lines.length,
        sectionCount: 0,
        sections: [],
        collapsedCount: 0,
        text: `${displayFile}: ${lines.length} lines, 0 headings. Use ${cmd} --find "<word>" or ${cmd} --from 1`,
        exitCode: 0,
      };
    }
    const header = `${displayFile}: ${totalChars} chars · ${outline.length} sections. Read with: ${cmd} "#<no>"`;
    const formatRow = (s) => `${"  ".repeat(Math.max(0, s.level - 1))}#${s.no} ${s.title.slice(0, 100)} (L${s.start}, ${s.chars} chars)`;
    let depth = 6;
    while (depth > 2 && outline.filter((s) => s.level <= depth).map(formatRow).join("\n").length > maxChars) {
      depth--;
    }
    const shown = outline.filter((s) => s.level <= depth);
    const bodyBudget = Math.max(1, maxChars - header.length - 1);
    const body = clipLines(shown.map(formatRow), 1, shown.length, bodyBudget);
    const printed = body.next ? body.next - 1 : shown.length;
    const collapsedCount = Math.max(0, outline.length - printed);
    const out = [header, body.text];
    if (collapsedCount > 0) {
      out.push(`… ${collapsedCount} deeper/trailing headings collapsed. Open a parent section or use --find.`);
    }
    return {
      ok: true,
      mode: "toc",
      file: displayFile,
      peer: peerName,
      totalChars,
      totalLines: lines.length,
      sectionCount: outline.length,
      sections: outline,
      collapsedCount,
      text: out.join("\n"),
      exitCode: 0,
    };
  }

  // Mode 3: budgeted section extraction and/or --from pagination
  const { hits, missing } = pickDocSections(outline, wantedSections);
  const missingLines = missing.map((m) => `Section not found: "${m}". View outline with: ${cmd}`);
  if (wantedSections.length && !hits.length) {
    return {
      ok: false,
      mode: "sections",
      file: displayFile,
      peer: peerName,
      chunks: [],
      missing,
      remaining: [],
      text: missingLines.join("\n"),
      exitCode: 1,
    };
  }

  const startFrom = fromLine ?? 1;
  const parts = wantedSections.length
    ? hits
    : [{ no: null, title: displayFile, start: startFrom, end: lines.length }];

  const chunks = [];
  const remaining = [];
  let left = maxChars;
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    const start = Math.max(s.start, startFrom);
    if (start > s.end || start > lines.length) continue;
    if (left <= 0) {
      remaining.push(...parts.slice(i).map((x) => `#${x.no}`));
      break;
    }
    const c = clipLines(lines, start, s.end, left);
    left -= c.text.length;
    chunks.push({ no: s.no, title: s.title, start, end: s.end, text: c.text, next: c.next });
    if (c.next) {
      if (i + 1 < parts.length) {
        remaining.push(...parts.slice(i + 1).map((x) => `#${x.no}`));
      }
      break;
    }
  }

  if (!chunks.length) {
    return {
      ok: false,
      mode: "sections",
      file: displayFile,
      peer: peerName,
      chunks: [],
      missing,
      remaining: [],
      text: [...missingLines, `--from ${startFrom} is outside the selected range`].join("\n"),
      exitCode: 1,
    };
  }

  const out = [...missingLines];
  for (const ch of chunks) {
    out.push(ch.text);
    if (ch.next) {
      out.push(`… shown through line ${ch.next - 1} of ${ch.end}. Continue: ${cmd} ${ch.no ? `"#${ch.no}" ` : ""}--from ${ch.next}`);
    }
  }
  if (remaining.length) {
    out.push(`… remaining sections: ${cmd} ${remaining.map((r) => `"${r}"`).join(" ")}`);
  }

  return {
    ok: missing.length === 0,
    mode: "sections",
    file: displayFile,
    peer: peerName,
    chunks,
    missing,
    remaining,
    text: out.join("\n"),
    exitCode: missing.length ? 1 : 0,
  };
}
