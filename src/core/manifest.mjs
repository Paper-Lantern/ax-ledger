// Manifest loader (zero-config fallback), safe path containment, owner-side privacy fields,
// status normalizer, card loader, and atomic repo index cache (externalized in zero-config mode).
// Zero dependencies (Node 18+ standard library only).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applySupersedeGraph, estimateTokens, findStaleDecisionRefs, isArchivePath, parseAdrFile, parseDecisionTable, parseMarkdownSections } from "./markdown.mjs";
import { buildSynonymMap } from "./search.mjs";
import { normName } from "./tokenize.mjs";

export const DEFAULT_PATH_FIELDS = ["where", "docs", "code", "data"];
export const DEFAULT_EDGE_FIELDS = ["related", "guards", "part_of"];
export const NON_CARD_FILES = new Set(["ax.json", "evals.json", "search_evals.json", "peers.json"]);
export const INDEX_VERSION = 7;

const ROOT_DOC_CANDIDATES = ["README.md", "AGENTS.md", "CLAUDE.md", "ARCHITECTURE.md", "CONTRIBUTING.md", "DESIGN.md"];
const CHANGELOG_CANDIDATES = ["CHANGELOG.md"];
const DOC_DIR_CANDIDATES = ["docs", "doc", "adr", "adrs", "rfcs", "decisions", "architecture", "design"];
const ADR_DIR_CANDIDATES = ["docs/adr", "docs/adrs", "docs/decisions", "adr", "adrs", "decisions"];
const ALWAYS_ON_FILES = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"];

export const toPosix = (p) => String(p ?? "").replace(/\\/g, "/");

export function realPathSafe(p) {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

export function realPathWithAncestor(p) {
  const resolved = path.resolve(p);
  if (existsSync(resolved)) return realPathSafe(resolved);
  const parts = [];
  let cur = resolved;
  while (!existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(realPathSafe(cur), ...parts);
}

/**
 * Resolve relPath strictly inside absRoot (using realpath when present).
 * Returns absolute path or null if path traversal escapes absRoot.
 */
export function safeResolveInside(absRoot, relPath) {
  if (!relPath || typeof relPath !== "string") return null;
  const cleanRoot = realPathSafe(absRoot);
  const candidate = path.resolve(cleanRoot, relPath);
  const realCandidate = realPathWithAncestor(candidate);
  const rel = path.relative(cleanRoot, realCandidate);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return realCandidate;
}

export function normalizeStatus(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { canonical: "active", raw: "active", from: "default", replaced_by: undefined, instead: undefined, consider: undefined };
  }
  const value = typeof raw === "object" ? String(raw.value ?? "active").trim() : String(raw).trim();
  const from = typeof raw === "object" ? raw.from ?? "ledger" : "ledger";
  const replaced_by = typeof raw === "object" ? raw.replaced_by : undefined;
  const instead = typeof raw === "object" ? raw.instead : undefined;
  const consider = typeof raw === "object" ? raw.consider : undefined;

  const lower = value.toLowerCase();
  let canonical = "active";
  if (/^(?:deprecated|abolished|retired|obsolete|폐지|폐기)$/.test(lower)) canonical = "deprecated";
  else if (/^(?:revised|amended|corrected|정정됨)$/.test(lower)) canonical = "revised";
  else if (/^(?:archived|archive|candidate|보관 후보|보관)$/.test(lower)) canonical = "archived";
  else if (/^(?:superseded|replaced|대체됨)$/.test(lower)) canonical = "superseded";

  return { canonical, raw: value || canonical, from, replaced_by, instead, consider };
}

export function cardWords(c, { includeSearch = false } = {}) {
  return [
    c.id,
    c.name,
    ...(Array.isArray(c.aka) ? c.aka : []),
    ...(includeSearch && Array.isArray(c.search) ? c.search : []),
  ].filter(Boolean);
}

export function cardPaths(c, pathFields = DEFAULT_PATH_FIELDS) {
  const out = [];
  for (const k of pathFields) {
    const v = c?.[k];
    if (Array.isArray(v)) for (const p of v) if (typeof p === "string" && p.trim()) out.push(p.trim());
    else if (typeof v === "string" && v.trim()) out.push(v.trim());
  }
  return out;
}

export function autoDiscoverSources(root) {
  const absRoot = realPathSafe(root);
  const rootDocs = ROOT_DOC_CANDIDATES.filter((f) => existsSync(path.join(absRoot, f)));
  const changelogs = CHANGELOG_CANDIDATES.filter((f) => existsSync(path.join(absRoot, f)));
  const searchSources = [];
  if (rootDocs.length) searchSources.push({ kind: "doc", paths: rootDocs, authority: 1.25 });
  if (changelogs.length) searchSources.push({ kind: "doc", paths: changelogs, authority: 0.85 });
  for (const d of DOC_DIR_CANDIDATES) {
    const full = path.join(absRoot, d);
    if (existsSync(full) && statSync(full).isDirectory()) {
      const isAdr = ADR_DIR_CANDIDATES.includes(d);
      searchSources.push({ kind: isAdr ? "adr" : "doc", dir: d, recursive: true, authority: isAdr ? 1.2 : 1.1 });
    }
  }
  const adrDirs = ADR_DIR_CANDIDATES.filter((d) => {
    const full = path.join(absRoot, d);
    return existsSync(full) && statSync(full).isDirectory();
  });
  return { searchSources, adrDirs };
}

export function loadManifest(root) {
  const absRoot = realPathSafe(root);
  const candidates = ["ax.json", ".ax/ax.json", "ontology/ax.json"];
  const rel = candidates.find((c) => Boolean(safeResolveInside(absRoot, c)) && existsSync(path.join(absRoot, c)));
  const file = rel ? safeResolveInside(absRoot, rel) : null;
  const discovered = autoDiscoverSources(absRoot);

  const defaults = {
    name: path.basename(absRoot),
    meaning: "",
    concepts_dir: "ontology/concepts",
    kinds: null,
    export_kinds: null,
    private_kinds: ["private"],
    statuses: null,
    required_fields: ["id", "name", "meaning"],
    path_fields: DEFAULT_PATH_FIELDS,
    edge_fields: DEFAULT_EDGE_FIELDS,
    require_path: false,
    cover_dirs: [],
    search_sources: discovered.searchSources,
    adr_dirs: discovered.adrDirs,
    decision_tables: [],
    brief: { always_include: [], sections: [] },
    peers: [],
    outside_search: [],
    search_eval: "ontology/search_evals.json",
    zeroConfig: !file,
    hasExplicitConceptsDir: false,
  };

  if (!file) return { manifest: defaults, exists: false, file: null, error: null };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return {
      manifest: {
        ...defaults,
        ...raw,
        path_fields: Array.isArray(raw.path_fields) && raw.path_fields.length ? raw.path_fields : defaults.path_fields,
        edge_fields: Array.isArray(raw.edge_fields) && raw.edge_fields.length ? raw.edge_fields : defaults.edge_fields,
        cover_dirs: Array.isArray(raw.cover_dirs) ? raw.cover_dirs : [],
        search_sources: Array.isArray(raw.search_sources) ? raw.search_sources : defaults.search_sources,
        adr_dirs: Array.isArray(raw.adr_dirs) ? raw.adr_dirs : defaults.adr_dirs,
        decision_tables: Array.isArray(raw.decision_tables) ? raw.decision_tables : [],
        export_kinds: Array.isArray(raw.export_kinds) ? raw.export_kinds : null,
        private_kinds: Array.isArray(raw.private_kinds) ? raw.private_kinds : defaults.private_kinds,
        brief: { ...defaults.brief, ...(raw.brief ?? {}) },
        peers: Array.isArray(raw.peers) ? raw.peers : [],
        outside_search: Array.isArray(raw.outside_search) ? raw.outside_search : [],
        zeroConfig: false,
        hasExplicitConceptsDir: Object.prototype.hasOwnProperty.call(raw, "concepts_dir"),
      },
      exists: true,
      file: toPosix(rel),
      error: null,
    };
  } catch (e) {
    return { manifest: defaults, exists: true, file: toPosix(rel), error: `Invalid JSON in ${toPosix(rel)}: ${e.message}` };
  }
}

export function loadCards(root, manifest = loadManifest(root).manifest) {
  const absRoot = realPathSafe(root);
  const relDir = manifest.concepts_dir || "ontology/concepts";
  const dir = safeResolveInside(absRoot, relDir);
  if (!dir) return { cards: [], errors: [`Concepts directory escapes repo root: ${toPosix(relDir)}`] };
  const cards = [];
  const errors = [];
  if (!existsSync(dir)) {
    const optional = manifest.zeroConfig || !manifest.hasExplicitConceptsDir;
    return { cards, errors: optional ? [] : [`Concepts directory not found: ${toPosix(relDir)}`] };
  }
  const files = readdirSync(dir)
    .filter((n) => n.endsWith(".json") && !n.startsWith("_") && !NON_CARD_FILES.has(n))
    .sort();
  for (const f of files) {
    const rel = path.posix.join(toPosix(relDir), f);
    const full = safeResolveInside(absRoot, rel);
    if (!full) {
      errors.push(`Card file escapes repo root: ${rel}`);
      continue;
    }
    try {
      const raw = JSON.parse(readFileSync(full, "utf8"));
      for (const c of Array.isArray(raw) ? raw : [raw]) {
        cards.push({ ...c, _file: rel, _root: absRoot });
      }
    } catch (e) {
      errors.push(`Invalid JSON in ${rel}: ${e.message}`);
    }
  }
  return { cards, errors };
}

export function collectFiles(dir, { recursive = false, maxDepth = 4, ext = ".md", ignore = [], ignoreDirs = [] } = {}, depth = 0, baseDir = dir) {
  if (!existsSync(dir)) return [];
  const skipDir = new Set([".git", "node_modules", ".ax-cache", ...ignoreDirs]);
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    const relFromBase = toPosix(path.relative(baseDir, full));
    if (entry.isDirectory()) {
      if (recursive && depth < maxDepth && !skipDir.has(entry.name) && !ignore.includes(entry.name) && !ignore.includes(relFromBase)) {
        out.push(...collectFiles(full, { recursive, maxDepth, ext, ignore, ignoreDirs }, depth + 1, baseDir));
      }
      continue;
    }
    if (ext && !entry.name.endsWith(ext)) continue;
    if (ignore.includes(entry.name) || ignore.includes(relFromBase)) continue;
    out.push(full);
  }
  return out;
}

export function loadDecisions(root, manifest = loadManifest(root).manifest) {
  const absRoot = realPathSafe(root);
  const rawDecisions = [];
  const seenFiles = new Set();

  for (const d of manifest.adr_dirs ?? []) {
    const dirFull = safeResolveInside(absRoot, d);
    if (!dirFull || !existsSync(dirFull)) continue;
    for (const f of collectFiles(dirFull, { recursive: true, maxDepth: 3, ext: ".md" })) {
      const safeF = safeResolveInside(absRoot, path.relative(absRoot, f));
      if (!safeF) continue;
      const rel = toPosix(path.relative(absRoot, safeF));
      if (seenFiles.has(rel) || path.basename(rel).toLowerCase() === "readme.md") continue;
      seenFiles.add(rel);
      const parsed = parseAdrFile(safeF, rel, { repoRoot: absRoot });
      if (parsed) rawDecisions.push(parsed);
    }
  }

  for (const tbl of manifest.decision_tables ?? []) {
    const full = safeResolveInside(absRoot, tbl);
    if (!full || !existsSync(full)) continue;
    const rel = toPosix(path.relative(absRoot, full));
    rawDecisions.push(...parseDecisionTable(full, rel, { repoRoot: absRoot }));
  }

  return applySupersedeGraph(rawDecisions);
}

export function buildRepoIndex(root, manifest = loadManifest(root).manifest, cards = loadCards(root, manifest).cards) {
  const absRoot = realPathSafe(root);
  const items = [];
  const seenFiles = new Set();

  for (const c of cards) {
    const st = normalizeStatus(c.status);
    const paths = cardPaths(c, manifest.path_fields);
    const replacedBy = Array.isArray(st.replaced_by) ? st.replaced_by : [];
    const extRefs = Array.isArray(c.external_refs) ? c.external_refs : [];
    const auth = st.canonical === "deprecated" ? 0.5 : st.canonical === "superseded" ? 0.4 : 1.65;
    items.push({
      uid: `concept:${c.id}`,
      kind: "concept",
      cardKind: c.kind ?? null,
      id: c.id,
      repoRoot: absRoot,
      relFile: c._file,
      file: c._file,
      title: `Concept: ${c.name}${st.canonical !== "active" ? ` (${st.raw})` : ""}`,
      names: [c.name, ...(Array.isArray(c.aka) ? c.aka : [])].filter(Boolean),
      aliases: [...new Set([...(Array.isArray(c.aka) ? c.aka : []), ...(Array.isArray(c.search) ? c.search : [])])].filter(Boolean),
      text: [
        c.meaning,
        c.write ? `Notes: ${c.write}` : "",
        paths.length ? `Sources: ${paths.join(", ")}` : "",
        extRefs.length ? `External: ${extRefs.map((r) => `${r.peer}:${r.id}`).join(", ")}` : "",
      ].filter(Boolean).join("\n"),
      tags: ["concept", c.kind ?? "", st.canonical].filter(Boolean),
      status: st.raw,
      statusCanonical: st.canonical,
      replacedBy,
      instead: st.instead ?? null,
      authority: auth,
      supersededBy: [],
    });
  }

  const { decisions } = loadDecisions(absRoot, manifest);
  const decisionByFile = new Map();
  for (const d of decisions) {
    items.push(d);
    // Only stamp file-level status from standalone ADR files, never from a single row in a decision table.
    if (!d.fromTable && d.file) decisionByFile.set(d.file, d);
  }
  const decisionTableFiles = new Set((manifest.decision_tables ?? []).map((t) => toPosix(t).replace(/^\.\//, "")));
  const retiredDecisions = decisions.filter(
    (d) => (d.supersededBy?.length && (d.supersedeMode === "full" || !d.supersedeMode))
      || d.statusCanonical === "deprecated"
      || d.statusCanonical === "superseded",
  );

  for (const src of manifest.search_sources ?? []) {
    const kind = src.kind || "doc";
    const authority = typeof src.authority === "number" ? src.authority : 1.0;
    const files = [];
    for (const p of src.paths ?? []) {
      const full = safeResolveInside(absRoot, p);
      if (full && existsSync(full) && statSync(full).isFile()) files.push(full);
    }
    if (src.dir) {
      const dirFull = safeResolveInside(absRoot, src.dir);
      if (dirFull && existsSync(dirFull)) {
        for (const f of collectFiles(dirFull, {
          recursive: src.recursive !== false,
          maxDepth: src.max_depth ?? 4,
          ext: src.ext ?? ".md",
          ignore: src.ignore ?? [],
          ignoreDirs: src.ignore_dirs ?? [],
        })) {
          const safeF = safeResolveInside(absRoot, path.relative(absRoot, f));
          if (safeF) files.push(safeF);
        }
      }
    }
    for (const f of files) {
      const rel = toPosix(path.relative(absRoot, f));
      if (seenFiles.has(`${kind}:${rel}`)) continue;
      seenFiles.add(`${kind}:${rel}`);
      const adr = decisionByFile.get(rel);
      const sections = parseMarkdownSections(f, rel, kind, authority, {
        tableRows: Boolean(src.table_rows),
        maxChars: src.max_chars,
        repoRoot: absRoot,
      });
      if (adr) {
        for (const s of sections) {
          if (adr.supersededBy?.length) {
            s.supersededBy = adr.supersededBy;
            s.supersedeMode = "full";
          }
          if (adr.replacedByFiles?.length) s.replacedByFiles = adr.replacedByFiles;
          if (adr.statusCanonical) s.statusCanonical = adr.statusCanonical;
        }
      } else if (retiredDecisions.length && !decisionTableFiles.has(rel) && rel.endsWith(".md") && !isArchivePath(rel)) {
        try {
          const rawDoc = readFileSync(f, "utf8");
          const staleRefs = findStaleDecisionRefs(rawDoc, retiredDecisions, { relPath: rel });
          if (staleRefs.length) {
            for (const s of sections) {
              if (s.statusCanonical !== "deprecated" && s.statusCanonical !== "superseded") {
                s.staleDecisionRefs = staleRefs;
              }
            }
          }
        } catch { /* unreadable fallback */ }
      }
      items.push(...sections);
    }
  }

  // Propagate deprecated concept ownership to source files not owned by any active concept.
  const activeFiles = new Set();
  const depMetaByFile = new Map();
  for (const c of cards) {
    const st = normalizeStatus(c.status);
    for (const p of cardPaths(c, manifest.path_fields)) {
      const normP = toPosix(p);
      if (st.canonical === "deprecated" || st.canonical === "superseded") {
        depMetaByFile.set(normP, {
          canonical: st.canonical,
          replacedBy: Array.isArray(st.replaced_by) ? st.replaced_by : [],
          instead: st.instead ?? null,
          cardId: c.id ?? null,
          cardKind: c.kind ?? "",
        });
      } else {
        activeFiles.add(normP);
      }
    }
  }
  for (const it of items) {
    if (it.kind === "concept" || !it.file) continue;
    const f = toPosix(it.file);
    const meta = depMetaByFile.get(f);
    if (meta && !activeFiles.has(f) && !it.statusCanonical) {
      it.statusCanonical = meta.canonical;
      if (meta.replacedBy.length) it.replacedBy = meta.replacedBy;
      if (meta.instead) it.instead = meta.instead;
      it.propagatedFromCard = { id: meta.cardId, kind: meta.cardKind };
    }
  }

  return items;
}

export function repoSynonymMap(cards, { mode = "unidirectional", excludeKinds = [] } = {}) {
  const excluded = new Set(Array.isArray(excludeKinds) ? excludeKinds : []);
  const groups = (cards ?? [])
    .filter((c) => !excluded.size || !c.kind || !excluded.has(c.kind))
    .map((c) => ({
      aliases: [...new Set([c.name, ...(Array.isArray(c.aka) ? c.aka : [])].filter(Boolean))],
      keywords: [...new Set((Array.isArray(c.search) ? c.search : []).filter(Boolean))],
    }))
    .filter((g) => g.aliases.length > 0);
  return buildSynonymMap(groups, { mode });
}

export function cardNames(cards) {
  return (cards ?? [])
    .filter((c) => !["deprecated", "superseded"].includes(normalizeStatus(c.status).canonical))
    .flatMap((c) => [c.name, ...(Array.isArray(c.aka) ? c.aka : [])].filter(Boolean).map((name) => ({ name, id: c.id })));
}

export function alwaysOnTokenTax(root) {
  const absRoot = realPathSafe(root);
  const files = [];
  let totalTokens = 0;
  for (const rel of ALWAYS_ON_FILES) {
    const full = safeResolveInside(absRoot, rel);
    if (!full || !existsSync(full)) continue;
    const text = readFileSync(full, "utf8");
    const tokens = estimateTokens(text);
    files.push({ file: rel, bytes: Buffer.byteLength(text, "utf8"), tokens });
    totalTokens += tokens;
  }
  return { files, totalTokens };
}

function cachePath(root, manifest) {
  const absRoot = realPathSafe(root);
  if (manifest?.zeroConfig) {
    const hash = createHash("sha1").update(absRoot).digest("hex").slice(0, 12);
    const uid = typeof process.getuid === "function" ? process.getuid() : "u";
    const base = process.env.XDG_CACHE_HOME
      ? path.join(process.env.XDG_CACHE_HOME, "ax-ledger-cache")
      : path.join(os.tmpdir(), `ax-ledger-cache-${uid}`);
    return path.join(base, hash, "index.json");
  }
  return path.join(absRoot, ".ax-cache", "index.json");
}

function fingerprintRepo(root, manifest) {
  const absRoot = realPathSafe(root);
  const files = [];
  for (const c of ["ax.json", ".ax/ax.json", "ontology/ax.json"]) {
    const full = path.join(absRoot, c);
    if (existsSync(full)) files.push(full);
  }
  const cDir = safeResolveInside(absRoot, manifest.concepts_dir || "ontology/concepts");
  if (cDir && existsSync(cDir)) {
    for (const f of readdirSync(cDir).filter((n) => n.endsWith(".json"))) files.push(path.join(cDir, f));
  }
  for (const src of manifest.search_sources ?? []) {
    for (const p of src.paths ?? []) {
      const full = safeResolveInside(absRoot, p);
      if (full && existsSync(full)) files.push(full);
    }
    if (src.dir) {
      const dirFull = safeResolveInside(absRoot, src.dir);
      if (dirFull && existsSync(dirFull)) {
        files.push(...collectFiles(dirFull, { recursive: src.recursive !== false, maxDepth: src.max_depth ?? 4, ext: src.ext ?? ".md", ignore: src.ignore ?? [], ignoreDirs: src.ignore_dirs ?? [] }));
      }
    }
  }
  for (const d of manifest.adr_dirs ?? []) {
    const dirFull = safeResolveInside(absRoot, d);
    if (dirFull && existsSync(dirFull)) files.push(...collectFiles(dirFull, { recursive: true, maxDepth: 3, ext: ".md" }));
  }
  for (const t of manifest.decision_tables ?? []) {
    const full = safeResolveInside(absRoot, t);
    if (full && existsSync(full)) files.push(full);
  }
  const h = createHash("sha1");
  for (const f of [...new Set(files)].sort()) {
    try {
      const st = statSync(f);
      h.update(`${f}:${st.size}:${Math.floor(st.mtimeMs)}\n`);
    } catch { /* ignore */ }
  }
  return h.digest("hex");
}

export function loadOrBuildIndex(root, { manifest, cards, force = false, useCache = true, writeCache = true } = {}) {
  const absRoot = realPathSafe(root);
  if (!existsSync(absRoot) || !statSync(absRoot).isDirectory()) return [];
  const mf = manifest ?? loadManifest(absRoot).manifest;
  const cd = cards ?? loadCards(absRoot, mf).cards;
  if (!useCache) return buildRepoIndex(absRoot, mf, cd);

  const fp = fingerprintRepo(absRoot, mf);
  const file = cachePath(absRoot, mf);
  const baseDir = mf.zeroConfig ? path.dirname(path.dirname(file)) : null;
  const hashDir = mf.zeroConfig ? path.dirname(file) : null;
  const isSafeDir = (d, checkMode = false) => {
    if (!d || !existsSync(d)) return true;
    try {
      const st = lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
      if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
      if (checkMode && process.platform !== "win32" && (st.mode & 0o077) !== 0) return false;
      return true;
    } catch {
      return false;
    }
  };
  const isSafeZeroCacheBase = () => isSafeDir(baseDir, true) && isSafeDir(hashDir, false);
  if (mf.zeroConfig && !isSafeZeroCacheBase()) {
    return buildRepoIndex(absRoot, mf, cd);
  }
  if (!force && existsSync(file)) {
    try {
      const cached = JSON.parse(readFileSync(file, "utf8"));
      if (cached.version === INDEX_VERSION && cached.fingerprint === fp && Array.isArray(cached.items)) {
        return cached.items.map((it) => ({ ...it, repoRoot: absRoot }));
      }
    } catch { /* rebuild */ }
  }
  const items = buildRepoIndex(absRoot, mf, cd);
  if (writeCache) {
    try {
      if (mf.zeroConfig && !isSafeZeroCacheBase()) return items;
      const dir = path.dirname(file);
      mkdirSync(dir, { recursive: true, mode: mf.zeroConfig ? 0o700 : 0o755 });
      if (mf.zeroConfig && !isSafeZeroCacheBase()) return items;
      const serializable = items.map(({ repoRoot: _r, ...rest }) => rest);
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, fingerprint: fp, builtAt: new Date().toISOString(), items: serializable }), { mode: mf.zeroConfig ? 0o600 : 0o644 });
      renameSync(tmp, file);
    } catch { /* read-only workspace fallback */ }
  }
  return items;
}

export { normName };
