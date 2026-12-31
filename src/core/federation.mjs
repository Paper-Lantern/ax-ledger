// In-process multi-repo federation without monorepo, central DB, or subprocess execution.
// Supports 1-hop & 2-hop hub peers, owner-side + caller-side privacy filters applied before limit,
// caller-relative verified openPath, concept deduplication, and bucketed RRF merging.
// Zero dependencies (Node 18+ standard library only).
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { cardPaths, loadCards, loadManifest, loadOrBuildIndex, realPathSafe, realPathWithAncestor, repoSynonymMap, safeResolveInside, toPosix } from "./manifest.mjs";
import { parseFrontMatter } from "./markdown.mjs";
import { findSuppressedAndForward, fuseRrf, mergeForwarded, scoreItems } from "./search.mjs";

const BRIEF_KIND_ORDER = new Map([["concept", 0], ["decision", 1], ["adr", 2], ["doc", 3]]);

export function validatePeerPath(root, rel) {
  if (typeof rel !== "string" || !rel.trim()) {
    return { ok: false, reason: "Empty peer path" };
  }
  if (path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel)) {
    return { ok: false, reason: `Absolute peer paths are disallowed (${rel})` };
  }
  const absRoot = realPathSafe(root);
  const parentDir = realPathSafe(path.dirname(absRoot));
  const candidate = path.resolve(absRoot, rel);
  const realCandidate = realPathWithAncestor(candidate);
  if (realCandidate === absRoot || path.dirname(realCandidate) !== parentDir) {
    return { ok: false, reason: `Peer path escapes sibling workspace (${rel})` };
  }
  return { ok: true, absDir: realCandidate };
}

export function peerRootOf(root, peer) {
  const rel = peer?.search?.root ?? peer?.path ?? null;
  const v = validatePeerPath(root, rel);
  return v.ok ? v.absDir : null;
}

export function expandPeersForHub(_root, manifestPeers = []) {
  // Kept for API compatibility; 2-hop routing is now handled directly in-process via visited Set.
  return manifestPeers ?? [];
}

function peerItemKey(r, fallbackSource = "") {
  const rr = r.repoRoot ? realPathSafe(r.repoRoot) : (r.source ?? fallbackSource);
  const rf = toPosix(r.relFile ?? r.item?.file ?? "");
  const idKey = r.item?.kind === "concept" ? `concept:${r.item?.id ?? ""}` : (r.item?.uid ?? r.item?.id ?? "");
  return `${rr}::${rf}::${idKey}`;
}

function peerBucketOf(r) {
  if (r.weak) return 0;
  if (r.exactConcept) return 3;
  if (typeof r.coverage === "number" && r.coverage >= 0.999) return 2;
  return 1;
}

export function resolvePeerOpenPath(callerRoot, ownerRoot, relFile) {
  if (!relFile) return "";
  const abs = path.resolve(ownerRoot, relFile);
  return toPosix(path.relative(callerRoot, abs));
}

function isCardAllowedByPrivacy(cardKind, ownerManifest, excludeCards) {
  const ownerExport = Array.isArray(ownerManifest.export_kinds) ? new Set(ownerManifest.export_kinds) : null;
  const ownerPrivate = new Set(Array.isArray(ownerManifest.private_kinds) ? ownerManifest.private_kinds : ["private"]);
  if (ownerPrivate.has("concept")) return false;
  if (cardKind && ownerPrivate.has(cardKind)) return false;
  if (excludeCards && cardKind && excludeCards.has(cardKind)) return false;
  if (ownerExport && !ownerExport.has("concept") && !(cardKind && ownerExport.has(cardKind))) return false;
  return true;
}

function filterPeerPool(items, ownerManifest, callerKindsAllow, callerExcludeCardKinds) {
  const ownerExport = Array.isArray(ownerManifest.export_kinds) ? new Set(ownerManifest.export_kinds) : null;
  const ownerPrivate = new Set(Array.isArray(ownerManifest.private_kinds) ? ownerManifest.private_kinds : ["private"]);
  const callerAllow = Array.isArray(callerKindsAllow) ? new Set(callerKindsAllow) : null;
  const excludeCards = Array.isArray(callerExcludeCardKinds) ? new Set(callerExcludeCardKinds) : null;
  const out = [];
  for (const it of items) {
    const k = it.kind ?? "";
    const ck = it.cardKind ?? "";
    if (ownerPrivate.has(k)) continue;
    if (ck && ownerPrivate.has(ck)) continue;
    if (excludeCards && ck && excludeCards.has(ck)) continue;
    if (ownerExport) {
      if (k === "concept") {
        if (!ownerExport.has("concept") && !(ck && ownerExport.has(ck))) continue;
      } else if (!ownerExport.has(k)) {
        continue;
      }
    }
    if (callerAllow && !callerAllow.has(k)) continue;
    if (it.propagatedFromCard && !isCardAllowedByPrivacy(it.propagatedFromCard.kind, ownerManifest, excludeCards)) {
      const { statusCanonical: _sc, replacedBy: _rb, instead: _in, propagatedFromCard: _pf, ...clean } = it;
      out.push(clean);
    } else {
      out.push(it);
    }
  }
  return out;
}

function queryPeerInProcess(peerDir, peerConfig, query, { limit, kind = "all", includeSuperseded = false, absCaller, visited, depth = 0, maxDepth = 1 }) {
  const realPeer = realPathSafe(peerDir);
  if (visited.has(realPeer)) return [];
  if (!existsSync(realPeer) || !statSync(realPeer).isDirectory()) {
    return [{ name: peerConfig.name, results: [], warnings: [], why: `Repository not found (${peerConfig.search?.root ?? peerConfig.path})` }];
  }
  visited.add(realPeer);

  const { manifest: ownerManifest, exists: hasManifest } = loadManifest(realPeer);
  if (!hasManifest) {
    return [{ name: peerConfig.name, results: [], warnings: [], why: "Peer has no ax.json manifest (opt-in required for federation)" }];
  }
  const { cards: ownerCards } = loadCards(realPeer, ownerManifest);
  const ownerItems = loadOrBuildIndex(realPeer, { manifest: ownerManifest, cards: ownerCards, writeCache: false });
  const callerKinds = Array.isArray(peerConfig.search?.kinds)
    ? peerConfig.search.kinds
    : (Array.isArray(peerConfig.kinds) ? peerConfig.kinds : null);
  const callerExcludeCards = Array.isArray(peerConfig.search?.exclude_kinds)
    ? peerConfig.search.exclude_kinds
    : (Array.isArray(peerConfig.exclude_kinds) ? peerConfig.exclude_kinds : null);

  // Enforce BOTH owner-side privacy (export_kinds / private_kinds) and caller-side filters BEFORE limit and synonym map.
  const allowedPool = filterPeerPool(ownerItems, ownerManifest, callerKinds, callerExcludeCards);
  const allowedCardIds = new Set(allowedPool.filter((it) => it.kind === "concept" && it.id).map((it) => it.id));
  const allowedCards = ownerCards.filter((c) => c.id && allowedCardIds.has(c.id));
  const syn = repoSynonymMap(allowedCards);
  const rawHits = scoreItems(allowedPool, query, { synonymMap: syn, kind, limit, includeSuperseded });
  const { warnings: rawWarnings, forwarded } = includeSuperseded
    ? { warnings: [], forwarded: [] }
    : findSuppressedAndForward(allowedPool, query, { synonymMap: syn, limit: 3 });
  const combined = mergeForwarded(rawHits, forwarded, { kind, limit });
  const ownResults = combined.map((x) => {
    const relFile = toPosix(x.item?.relFile ?? x.item?.file ?? "");
    const openPath = resolvePeerOpenPath(absCaller, realPeer, relFile);
    return { ...x, source: peerConfig.name, repoRoot: realPeer, relFile, openPath };
  });
  const warnings = rawWarnings.map((w) => ({ ...w, source: peerConfig.name, text: `[${peerConfig.name}] ${w.text}` }));

  const out = [{
    name: peerConfig.name,
    results: ownResults,
    warnings,
    note: peerConfig.search?.note ?? peerConfig.note ?? ownerManifest.note ?? null,
    why: ownResults.length ? null : "No matches",
  }];

  const isHub = Boolean(peerConfig.search?.hub ?? peerConfig.hub);
  if (isHub && depth < maxDepth && Array.isArray(ownerManifest.peers)) {
    for (const subPeer of ownerManifest.peers) {
      const subDir = peerRootOf(realPeer, subPeer);
      if (!subDir) continue;
      if (visited.has(realPathSafe(subDir))) continue;
      const subKinds = Array.isArray(subPeer.search?.kinds)
        ? subPeer.search.kinds
        : (Array.isArray(subPeer.kinds) ? subPeer.kinds : null);
      let mergedKinds = null;
      if (callerKinds && subKinds) {
        const subSet = new Set(subKinds);
        mergedKinds = callerKinds.filter((k) => subSet.has(k));
        if (!mergedKinds.length) continue;
      } else {
        mergedKinds = callerKinds ?? subKinds;
      }
      const subExclude = Array.isArray(subPeer.search?.exclude_kinds)
        ? subPeer.search.exclude_kinds
        : (Array.isArray(subPeer.exclude_kinds) ? subPeer.exclude_kinds : []);
      const mergedExclude = [...new Set([...(callerExcludeCards ?? []), ...subExclude])];
      const effectiveSub = {
        ...subPeer,
        search: {
          ...(subPeer.search ?? {}),
          ...(mergedKinds !== null ? { kinds: mergedKinds } : {}),
          ...(mergedExclude.length ? { exclude_kinds: mergedExclude } : {}),
        },
      };
      out.push(...queryPeerInProcess(subDir, effectiveSub, query, { limit, kind, includeSuperseded, absCaller, visited, depth: depth + 1, maxDepth }));
    }
  }

  return out;
}

export function searchPeers(root, peers, query, { limit = 10, kind = "all", includeSuperseded = false, callerRoot = root, maxDepth = 1 } = {}) {
  const absCaller = realPathSafe(callerRoot);
  const absRoot = realPathSafe(root);
  const visited = new Set([absRoot]);
  const out = [];

  for (const p of peers ?? []) {
    const pName = String(p?.name ?? "").trim();
    if (pName === "." || pName === ".." || pName.includes("/") || pName.includes("\\") || path.isAbsolute(pName)) {
      out.push({ name: pName || "(invalid)", results: [], warnings: [], why: `Invalid peer name (${pName})` });
      continue;
    }
    const rawRel = p?.search?.root ?? p?.path;
    if (rawRel === undefined || rawRel === null || rawRel === "") continue;
    const v = validatePeerPath(absRoot, rawRel);
    if (!v.ok) {
      out.push({ name: p?.name ?? String(rawRel), results: [], warnings: [], why: v.reason });
      continue;
    }
    const peerDir = v.absDir;
    // Never execute arbitrary repo-defined search.cmd/search.env — federation runs strictly in-process.
    if (!existsSync(peerDir)) {
      out.push({ name: p.name, results: [], warnings: [], why: `Repository not found (${rawRel})` });
      continue;
    }
    const runs = queryPeerInProcess(peerDir, p, query, { limit, kind, includeSuperseded, absCaller, visited, maxDepth });
    out.push(...runs);
  }
  return out;
}

export function mergeWithPeers(selfName, selfResults, peerRuns, { limit = 10 } = {}) {
  const byList = new Map();
  const pushTo = (listName, entry) => {
    if (!byList.has(listName)) byList.set(listName, []);
    byList.get(listName).push(entry);
  };
  for (const r of selfResults) {
    const src = r.source ?? selfName;
    pushTo(src, { key: peerItemKey(r, src), r: { ...r, source: src } });
  }
  for (const p of peerRuns ?? []) {
    for (const r of p.results ?? []) {
      const src = r.source ?? p.name;
      pushTo(p.name, { key: peerItemKey(r, src), r: { ...r, source: src } });
    }
  }
  const lists = [...byList.entries()].map(([name, items]) => ({ name, items }));
  const maxBucket = new Map();
  for (const l of lists) {
    for (const it of l.items) {
      const b = peerBucketOf(it.r);
      if ((maxBucket.get(it.key) ?? -1) < b) maxBucket.set(it.key, b);
    }
  }
  return fuseRrf(lists, { k: 60 })
    .map((f, i) => ({ f, i, bucket: maxBucket.get(f.key) ?? peerBucketOf(f.item.r) }))
    .sort((a, b) => (b.bucket - a.bucket)
      || (b.f.score - a.f.score)
      || ((b.f.item.r.matched?.length ?? 0) - (a.f.item.r.matched?.length ?? 0))
      || ((b.f.item.r.score ?? 0) - (a.f.item.r.score ?? 0))
      || (a.i - b.i))
    .map(({ f }) => f.item.r)
    .slice(0, limit);
}

export function selectBriefPeerHits(peerRuns, { limit = 4, excerptLen = 120 } = {}) {
  const seen = new Set();
  const cands = [];
  for (const p of peerRuns ?? []) {
    for (const r of p.results ?? []) {
      if (r.weak) continue;
      const src = r.source ?? p.name;
      const key = peerItemKey(r, src);
      if (seen.has(key)) continue;
      seen.add(key);
      cands.push({ r, src });
    }
  }
  cands.sort((a, b) => (peerBucketOf(b.r) - peerBucketOf(a.r))
    || ((BRIEF_KIND_ORDER.get(a.r.item?.kind) ?? 9) - (BRIEF_KIND_ORDER.get(b.r.item?.kind) ?? 9))
    || ((b.r.score ?? 0) - (a.r.score ?? 0)));
  return cands.slice(0, limit).map(({ r, src }) => {
    const it = r.item ?? {};
    const baseLoc = r.openPath || it.file || "";
    const openPath = it.line ? `${baseLoc}:${it.line}` : baseLoc;
    const raw = String(it.text ?? "").replace(/\s+/g, " ").trim();
    return {
      source: src,
      kind: it.kind ?? "",
      title: it.title ?? "",
      openPath,
      excerpt: raw.length > excerptLen ? `${raw.slice(0, excerptLen)}…` : raw,
    };
  });
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

function cleanRefPath(rawPath) {
  return String(rawPath ?? "").replace(/^optional:/, "").split("#")[0].trim();
}

function normRelPosix(p) {
  return toPosix(path.posix.normalize(toPosix(cleanRefPath(p)))).replace(/^\.\//, "");
}

function matchesSearchSource(src, normRel) {
  for (const p of src.paths ?? []) {
    if (normRelPosix(p) === normRel) return true;
  }
  if (src.dir) {
    const dirNorm = normRelPosix(src.dir).replace(/\/$/, "");
    if (!dirNorm) return false;
    const prefix = dirNorm === "." ? "" : `${dirNorm}/`;
    if (prefix && !normRel.startsWith(prefix)) return false;
    const inner = prefix ? normRel.slice(prefix.length) : normRel;
    if (!inner) return false;
    const segs = inner.split("/");
    const recursive = src.recursive !== false;
    if (!recursive && segs.length > 1) return false;
    const maxDepth = src.max_depth ?? 4;
    if (segs.length - 1 > maxDepth) return false;
    const ext = src.ext ?? ".md";
    if (ext && !normRel.endsWith(ext)) return false;
    const ignore = Array.isArray(src.ignore) ? src.ignore : [];
    const baseName = segs[segs.length - 1];
    if (ignore.includes(baseName) || ignore.includes(inner) || ignore.includes(normRel)) return false;
    const ignoreDirs = new Set([".git", "node_modules", ".ax-cache", ...(Array.isArray(src.ignore_dirs) ? src.ignore_dirs : [])]);
    for (const dirSeg of segs.slice(0, -1)) {
      if (ignoreDirs.has(dirSeg) || ignore.includes(dirSeg)) return false;
    }
    return true;
  }
  return false;
}

function isInsideDir(normDir, normRel, ext = ".md") {
  const cleanDir = normRelPosix(normDir).replace(/\/$/, "");
  if (!cleanDir) return false;
  const prefix = cleanDir === "." ? "" : `${cleanDir}/`;
  if (prefix && !normRel.startsWith(prefix)) return false;
  if (ext && !normRel.endsWith(ext)) return false;
  return true;
}

export function isPeerFileAllowed(peerDir, relFile, peerConfig = null) {
  const realPeer = realPathSafe(peerDir);
  const { manifest: ownerManifest, exists: hasManifest } = loadManifest(realPeer);
  if (!hasManifest) {
    return { allowed: false, reason: "Peer has no ax.json manifest (opt-in required for cross-repo reads)" };
  }
  const cleanPath = cleanRefPath(relFile);
  if (!cleanPath || cleanPath.includes("\0")) {
    return { allowed: false, reason: "Invalid relative path" };
  }
  if (path.isAbsolute(cleanPath) || /^[A-Za-z]:[\\/]/.test(cleanPath)) {
    return { allowed: false, reason: "Path escapes peer root" };
  }
  const fullPath = safeResolveInside(realPeer, cleanPath);
  if (!fullPath) {
    return { allowed: false, reason: "Path escapes peer root" };
  }
  const normRel = toPosix(path.relative(realPeer, fullPath));
  const ownerPrivate = new Set(Array.isArray(ownerManifest.private_kinds) ? ownerManifest.private_kinds : ["private"]);
  const ownerExport = Array.isArray(ownerManifest.export_kinds) ? new Set(ownerManifest.export_kinds) : null;
  const callerKinds = Array.isArray(peerConfig?.search?.kinds)
    ? peerConfig.search.kinds
    : (Array.isArray(peerConfig?.kinds) ? peerConfig.kinds : null);
  const callerExcludeCards = Array.isArray(peerConfig?.search?.exclude_kinds)
    ? peerConfig.search.exclude_kinds
    : (Array.isArray(peerConfig?.exclude_kinds) ? peerConfig.exclude_kinds : null);
  const excludeCardsSet = callerExcludeCards ? new Set(callerExcludeCards) : null;

  // Frontmatter privacy check (only when file is present and readable)
  if (existsSync(fullPath) && statSync(fullPath).isFile()) {
    try {
      const raw = readFileSync(fullPath, "utf8");
      const { meta } = parseFrontMatter(raw);
      if (String(meta.private ?? "").toLowerCase() === "true") {
        return { allowed: false, reason: "Document is marked private in frontmatter" };
      }
      if (meta.kind !== undefined) {
        const fmKinds = Array.isArray(meta.kind) ? meta.kind : [meta.kind];
        if (fmKinds.some((k) => ownerPrivate.has(String(k ?? "").trim()))) {
          return { allowed: false, reason: "Document frontmatter kind is private" };
        }
      }
    } catch { /* unreadable handled by caller */ }
  }

  // Source ownership check
  const matchedKinds = new Set();
  for (const src of ownerManifest.search_sources ?? []) {
    if (matchesSearchSource(src, normRel)) {
      matchedKinds.add(src.kind || "doc");
    }
  }
  for (const d of ownerManifest.adr_dirs ?? []) {
    if (isInsideDir(d, normRel, ".md")) matchedKinds.add("decision");
  }
  for (const t of ownerManifest.decision_tables ?? []) {
    if (normRelPosix(t) === normRel) matchedKinds.add("decision");
  }
  if (ownerManifest.concepts_dir && isInsideDir(ownerManifest.concepts_dir, normRel, ".json")) {
    matchedKinds.add("concept");
  }
  for (const k of matchedKinds) {
    if (ownerPrivate.has(k)) {
      return { allowed: false, reason: "Blocked by peer private_kinds policy" };
    }
  }

  // Concept card ownership check
  const { cards: ownerCards } = loadCards(realPeer, ownerManifest);
  const matchingCards = ownerCards.filter((c) =>
    cardPaths(c, ownerManifest.path_fields).some((p) => normRelPosix(p) === normRel),
  );
  let ownedByAllowedCard = false;
  let blockedByCard = false;
  for (const c of matchingCards) {
    const ck = c.kind ?? null;
    if (isCardAllowedByPrivacy(ck, ownerManifest, excludeCardsSet)) {
      ownedByAllowedCard = true;
    } else if (ck && (ownerPrivate.has(ck) || excludeCardsSet?.has(ck))) {
      blockedByCard = true;
    }
  }
  if (blockedByCard && !ownedByAllowedCard) {
    return { allowed: false, reason: "Blocked by peer private concept card" };
  }

  // Owner export_kinds allowlist
  if (ownerExport !== null) {
    const okByKind = [...matchedKinds].some((k) => ownerExport.has(k));
    const okByCard = ownedByAllowedCard && ownerExport.has("concept");
    if (!okByKind && !okByCard) {
      return { allowed: false, reason: "Not in peer export_kinds allowlist" };
    }
  }

  // Caller kinds allowlist
  if (callerKinds !== null && matchedKinds.size > 0) {
    const okByKind = [...matchedKinds].some((k) => callerKinds.includes(k));
    const okByCard = ownedByAllowedCard && callerKinds.includes("concept");
    if (!okByKind && !okByCard) {
      return { allowed: false, reason: "Excluded by peer kinds filter" };
    }
  }

  return { allowed: true, fullPath, normRel, peerDir: realPeer, ownerManifest };
}

export function readExternalRef(ref, { root, callerRoot = root, manifest = null, maxHeadLines = 16, maxSections = 20 } = {}) {
  if (!ref || ref.show !== true || !ref.peer || !ref.path) return null;
  const peerName = String(ref.peer).trim();
  if (!peerName || peerName === "." || peerName === ".." || peerName.includes("/") || peerName.includes("\\") || path.isAbsolute(peerName)) {
    return { blocked: true, reason: "Invalid peer name" };
  }
  const cleanPath = cleanRefPath(ref.path);
  const normLex = path.posix.normalize(toPosix(cleanPath));
  if (!cleanPath || cleanPath.includes("\0") || path.isAbsolute(cleanPath) || /^[A-Za-z]:[\\/]/.test(cleanPath) || normLex === ".." || normLex.startsWith("../")) {
    return { blocked: true, reason: "External ref path escapes peer root" };
  }

  const absRoot = realPathSafe(root);
  const absCaller = realPathSafe(callerRoot ?? root);
  let peerCfg = null;
  let peerDir = null;
  for (const p of manifest?.peers ?? []) {
    const pd = peerRootOf(absRoot, p);
    if (p?.name === peerName || (pd && path.basename(pd) === peerName)) {
      peerCfg = p;
      peerDir = pd;
      break;
    }
  }
  if (!peerCfg) {
    const v = validatePeerPath(absRoot, `../${peerName}`);
    if (!v.ok) return { blocked: true, reason: "Peer path escapes sibling workspace" };
    peerDir = v.absDir;
  } else if (!peerDir) {
    return { blocked: true, reason: "Peer path escapes sibling workspace" };
  }

  if (!existsSync(peerDir) || !statSync(peerDir).isDirectory()) {
    return { missing: true, repoExists: false, peer: peerName, path: cleanPath };
  }
  const fullPath = safeResolveInside(peerDir, cleanPath);
  if (!fullPath) {
    return { blocked: true, reason: "External ref path escapes peer root" };
  }
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    return { missing: true, repoExists: true, peer: peerName, path: cleanPath };
  }

  const perm = isPeerFileAllowed(peerDir, cleanPath, peerCfg);
  if (!perm.allowed) {
    return { blocked: true, reason: perm.reason };
  }

  let raw = "";
  try {
    raw = readFileSync(fullPath, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return { missing: true, repoExists: true, peer: peerName, path: cleanPath };
  }
  const lines = raw.split(/\r?\n/);
  const { bodyStartLine } = parseFrontMatter(raw);

  const allHead = bodyStartLine > 1
    ? lines.slice(1, bodyStartLine - 2).filter((l) => {
      const t = l.trim();
      return t && !t.startsWith("#");
    })
    : [];
  const head = allHead.slice(0, maxHeadLines);
  const truncatedHead = Math.max(0, allHead.length - head.length);

  const allSections = [];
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
      const hm = line.match(/^ {0,3}##\s+(.+?)\s*#*\s*$/);
      if (hm) {
        allSections.push({ line: i + 1, title: hm[1].trim() });
      }
    }
  }
  const sections = allSections.slice(0, maxSections);
  const truncatedSections = Math.max(0, allSections.length - sections.length);

  return {
    where: resolvePeerOpenPath(absCaller, perm.peerDir, perm.normRel),
    head,
    ...(truncatedHead > 0 ? { truncatedHead } : {}),
    sections,
    ...(truncatedSections > 0 ? { truncatedSections } : {}),
  };
}

export function formatExternalRefLines(ref, preview) {
  const out = [`- [${ref.peer}] ${ref.id}${ref.path ? ` (${preview?.where ?? ref.path})` : ""}`];
  if (!preview) return out;
  if (preview.blocked) {
    out.push(`  (preview blocked: ${preview.reason})`);
  } else if (preview.missing) {
    out.push(preview.repoExists
      ? "  (file not found in peer — pull latest)"
      : `  (peer "${ref.peer}" not checked out locally — open ${ref.path} in ${ref.peer})`);
  } else {
    for (const l of preview.head ?? []) out.push(`  ${l}`);
    if (preview.truncatedHead) out.push(`  … (+${preview.truncatedHead} more frontmatter lines)`);
    if (preview.sections?.length) {
      const secText = preview.sections.map((s) => `${s.title} (L${s.line})`).join(" · ");
      out.push(`  sections: ${secText}${preview.truncatedSections ? ` · … (+${preview.truncatedSections} more)` : ""}`);
    }
  }
  return out;
}
