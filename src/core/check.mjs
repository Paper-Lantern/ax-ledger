// Ledger integrity, path containment, security, anti-resurrection, ADR chain, peer, and coverage checker
// with text/JSON/Markdown/SARIF 2.1.0 output.
// Zero dependencies (Node 18+ standard library only).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { peerRootOf, validatePeerPath } from "./federation.mjs";
import { cardPaths, cardWords, collectFiles, loadCards, loadDecisions, loadManifest, normalizeStatus, realPathSafe, safeResolveInside, toPosix } from "./manifest.mjs";
import { findDecisionRanges, findStaleDecisionRefs, isArchivePath, parseFrontMatter } from "./markdown.mjs";
import { normName } from "./tokenize.mjs";

const CHANGED_BASE_RE = /^[A-Za-z0-9._/@^~-]+$/;
const SUPERSEDE_CUE_RE = /\b(?:supersedes?|replaces?|superseded|replaced|deprecated|overturns?|abolishes?|retires?)\b|뒤집음|대체|폐지|폐기|보류/i;

const TOP_DOC_IGNORE = new Set([".git", "node_modules", ".ax-cache", ".github", "src", "lib", "bin", "test", "tests", "examples", "dist", "build", "coverage", ".claude-plugin", "scripts"]);

function matchSegment(pattern, text) {
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === text[ti])) {
      pi++;
      ti++;
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starIdx = pi++;
      matchIdx = ti;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      ti = ++matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") pi++;
  return pi === pattern.length;
}

function matchGlob(glob, target) {
  const collapsed = String(glob ?? "").replace(/\*{3,}/g, "**");
  const normalized = collapsed.endsWith("/") ? `${collapsed}**` : collapsed;
  const pSegs = normalized.split("/");
  const tSegs = String(target ?? "").split("/");
  const pLen = pSegs.length;
  const tLen = tSegs.length;
  const memo = new Uint8Array((pLen + 1) * (tLen + 1)); // 0=unvisited, 1=false, 2=true
  const dp = (pi, ti) => {
    const key = pi * (tLen + 1) + ti;
    if (memo[key] !== 0) return memo[key] === 2;
    let ok = false;
    if (pi === pLen) {
      ok = ti === tLen;
    } else if (pSegs[pi] === "**") {
      ok = dp(pi + 1, ti) || (ti < tLen && dp(pi, ti + 1));
    } else if (ti < tLen) {
      if (pSegs[pi].includes("**")) {
        // Inline ** within a segment (e.g. docs/a**b.md): collapse repeats and match linearly.
        const segPat = pSegs[pi].replace(/\*{2,}/g, "*");
        ok = matchSegment(segPat, tSegs[ti]) && dp(pi + 1, ti + 1);
      } else {
        ok = matchSegment(pSegs[pi], tSegs[ti]) && dp(pi + 1, ti + 1);
      }
    }
    memo[key] = ok ? 2 : 1;
    return ok;
  };
  return dp(0, 0);
}

function pathExists(absRoot, p, cachedRelFiles) {
  const ref = p.replace(/^optional:/, "").split("#")[0];
  if (!ref) return { ok: false, escaped: false };
  if (/[*?]/.test(ref)) {
    const normRef = toPosix(ref);
    if (normRef.startsWith("/") || normRef.split("/").includes("..")) {
      return { ok: false, escaped: true };
    }
    return { ok: cachedRelFiles.some((f) => matchGlob(normRef, f) && Boolean(safeResolveInside(absRoot, f))), escaped: false };
  }
  const safe = safeResolveInside(absRoot, ref);
  if (!safe) return { ok: false, escaped: true };
  return { ok: existsSync(safe), escaped: false };
}

function isRetiredDocFile(absRoot, rel, retiredAdrFiles) {
  const clean = toPosix(rel).split("#")[0];
  if (retiredAdrFiles.has(clean)) return true;
  const full = safeResolveInside(absRoot, clean);
  if (!full || !existsSync(full) || !clean.endsWith(".md")) return false;
  try {
    const { meta } = parseFrontMatter(readFileSync(full, "utf8"));
    const st = String(Array.isArray(meta.status) ? meta.status.join(" ") : (meta.status ?? "")).toLowerCase();
    return /\b(?:deprecated|superseded|obsolete|retired|replaced|rejected)\b|폐지|폐기|대체됨/.test(st);
  } catch {
    return false;
  }
}

function stripGitQuotedPath(raw) {
  const s = String(raw ?? "").trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return s;
}

function collectChangedFiles(absRoot, changedBase) {
  if (typeof changedBase !== "string" || !changedBase.trim() || changedBase.startsWith("-") || !CHANGED_BASE_RE.test(changedBase)) {
    return {
      ok: false,
      code: "INVALID_CHANGED_BASE",
      message: `Invalid --changed base ref: "${changedBase}" (must match ${CHANGED_BASE_RE.source} and not start with "-")`,
    };
  }
  const files = new Set();
  try {
    const diffOut = execFileSync("git", ["diff", "--name-only", `${changedBase}...HEAD`], {
      cwd: absRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const line of diffOut.split(/\r?\n/)) {
      const clean = toPosix(stripGitQuotedPath(line));
      if (clean) files.add(clean);
    }
  } catch (e) {
    const detail = String(e.stderr || e.message || "").trim().split(/\r?\n/)[0];
    return {
      ok: false,
      code: "GIT_DIFF_UNAVAILABLE",
      message: `git diff failed for base "${changedBase}": ${detail || "unavailable"}`,
    };
  }
  try {
    const stOut = execFileSync("git", ["status", "--porcelain=v1", "-uall"], {
      cwd: absRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const line of stOut.split(/\r?\n/)) {
      if (!line || line.length < 4) continue;
      let filePart = line.slice(3);
      if (filePart.includes(" -> ")) filePart = filePart.split(" -> ").pop();
      const clean = toPosix(stripGitQuotedPath(filePart));
      if (clean) files.add(clean);
    }
  } catch { /* ignore status failure if diff succeeded */ }
  return { ok: true, files };
}

export function checkRepo(root, { changedBase = null } = {}) {
  const absRoot = realPathSafe(root);
  if (!existsSync(absRoot) || !statSync(absRoot).isDirectory()) {
    return {
      ok: false,
      repo: path.basename(absRoot),
      zeroConfig: true,
      cards: 0,
      decisions: 0,
      problems: [{ code: "ROOT_NOT_FOUND", file: absRoot, message: `Target repository directory does not exist: ${absRoot}` }],
      warnings: [],
      skipped: [],
    };
  }

  let changedSet = null;
  if (changedBase !== null && changedBase !== undefined && changedBase !== "") {
    const diffRes = collectChangedFiles(absRoot, String(changedBase));
    if (!diffRes.ok) {
      return {
        ok: false,
        repo: path.basename(absRoot),
        zeroConfig: true,
        cards: 0,
        decisions: 0,
        problems: [{ code: diffRes.code, file: "ax.json", message: diffRes.message }],
        warnings: [],
        skipped: [],
      };
    }
    changedSet = diffRes.files;
  }

  const { manifest, file: manifestFile, error: manifestError } = loadManifest(absRoot);
  const { cards, errors: cardErrors } = loadCards(absRoot, manifest);
  const { decisions, dangling, cycles } = loadDecisions(absRoot, manifest);

  const problems = [];
  const warnings = [];
  const skipped = [];

  if (manifestError) problems.push({ code: "MANIFEST_JSON", file: manifestFile ?? "ax.json", message: manifestError });
  for (const err of cardErrors) problems.push({ code: "CARD_JSON", file: manifest.concepts_dir, message: err });

  // Validate manifest-local paths stay strictly inside absRoot.
  for (const [i, s] of (manifest.search_sources ?? []).entries()) {
    for (const p of s.paths ?? []) {
      if (!safeResolveInside(absRoot, p)) {
        problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `search_sources[${i}].paths entry escapes repo root: ${p}` });
      }
    }
    if (s.dir && !safeResolveInside(absRoot, s.dir)) {
      problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `search_sources[${i}].dir escapes repo root: ${s.dir}` });
    }
  }
  for (const d of manifest.adr_dirs ?? []) {
    if (!safeResolveInside(absRoot, d)) {
      problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `adr_dirs entry escapes repo root: ${d}` });
    }
  }
  for (const t of manifest.decision_tables ?? []) {
    if (!safeResolveInside(absRoot, t)) {
      problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `decision_tables entry escapes repo root: ${t}` });
    }
  }
  if (manifest.concepts_dir && !safeResolveInside(absRoot, manifest.concepts_dir)) {
    problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `concepts_dir escapes repo root: ${manifest.concepts_dir}` });
  }
  if (manifest.search_eval && !safeResolveInside(absRoot, manifest.search_eval)) {
    problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `search_eval escapes repo root: ${manifest.search_eval}` });
  }
  for (const [i, a] of (manifest.brief?.always_include ?? []).entries()) {
    if (a?.file && !safeResolveInside(absRoot, a.file)) {
      problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `brief.always_include[${i}].file escapes repo root: ${a.file}` });
    }
  }

  const cachedRelFiles = collectFiles(absRoot, { recursive: true, maxDepth: 6, ext: "" }).map((f) => toPosix(path.relative(absRoot, f)));
  const retiredAdrFiles = new Set(
    decisions
      .filter((d) => !d.fromTable && (d.supersededBy?.length || d.statusCanonical === "superseded" || d.statusCanonical === "deprecated"))
      .map((d) => toPosix(d.file)),
  );

  const ids = new Map();
  const names = new Map();
  const byId = new Map();
  for (const c of cards) if (c.id) byId.set(c.id, c);

  const required = Array.isArray(manifest.required_fields) ? manifest.required_fields : ["id", "name", "meaning"];
  for (const c of cards) {
    const at = `${c._file} ${c.id ?? "(no id)"}`;
    const cardId = c.id ? { cardId: c.id } : {};
    for (const field of required) {
      const val = c[field];
      if (val === undefined || val === null || val === "" || (Array.isArray(val) && !val.length)) {
        problems.push({ code: "MISSING_FIELD", file: c._file, ...cardId, message: `${at}: required field "${field}" is empty` });
      }
    }
    if (manifest.kinds && c.kind && !manifest.kinds.includes(c.kind)) {
      problems.push({ code: "INVALID_KIND", file: c._file, ...cardId, message: `${at}: kind "${c.kind}" is not in allowed kinds (${manifest.kinds.join(", ")})` });
    }
    const st = normalizeStatus(c.status);
    if (manifest.statuses && c.status && !manifest.statuses.includes(st.raw)) {
      problems.push({ code: "INVALID_STATUS", file: c._file, ...cardId, message: `${at}: status "${st.raw}" is not in allowed statuses (${manifest.statuses.join(", ")})` });
    }
    if (c.id) {
      if (ids.has(c.id)) problems.push({ code: "DUPLICATE_ID", file: c._file, ...cardId, message: `${at}: duplicate id (also in ${ids.get(c.id)})` });
      else ids.set(c.id, c._file);
    }
    for (const w of cardWords(c)) {
      if (w === c.id) continue;
      const nw = normName(w);
      if (!nw) continue;
      if (names.has(nw) && names.get(nw) !== c.id) {
        problems.push({ code: "DUPLICATE_NAME", file: c._file, ...cardId, message: `${at}: name/alias "${w}" collides with "${names.get(nw)}"` });
      } else {
        names.set(nw, c.id);
      }
    }

    const paths = cardPaths(c, manifest.path_fields);
    if (manifest.require_path && !paths.length) {
      problems.push({ code: "MISSING_PATH", file: c._file, ...cardId, message: `${at}: at least one source path (${manifest.path_fields.join("/")}) is required` });
    }
    const nonOptionalPaths = [];
    for (const p of paths) {
      const check = pathExists(absRoot, p, cachedRelFiles);
      if (check.escaped) {
        problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, ...cardId, message: `${at}: path escapes repo root (${p})` });
        continue;
      }
      if (p.startsWith("optional:")) {
        if (!check.ok) skipped.push({ code: "OPTIONAL_PATH", file: c._file, message: `${at}: optional path skipped (${p})` });
        continue;
      }
      nonOptionalPaths.push(p);
      if (!check.ok) {
        problems.push({ code: "BROKEN_PATH", file: c._file, ...cardId, message: `${at}: path not found (${p})` });
      }
    }

    // Active concept card pointing exclusively to superseded ADRs or deprecated docs resurrects retired designs.
    if (st.canonical === "active" && nonOptionalPaths.length > 0 && nonOptionalPaths.every((p) => !/[*?]/.test(p) && isRetiredDocFile(absRoot, p, retiredAdrFiles))) {
      problems.push({
        code: "ACTIVE_CARD_ON_RETIRED_DOC",
        file: c._file,
        ...cardId,
        message: `${at}: active concept points exclusively to deprecated/superseded doc(s): ${nonOptionalPaths.join(", ")}`,
      });
    }

    // Anti-resurrection checks for deprecated concepts (accept either non-empty replaced_by OR instead string).
    if (st.canonical === "deprecated") {
      const hasRepl = Array.isArray(st.replaced_by) && st.replaced_by.length > 0;
      const hasInstead = typeof st.instead === "string" && st.instead.trim().length > 0;
      if (!hasRepl && !hasInstead) {
        problems.push({
          code: "MISSING_REPLACEMENT",
          file: c._file,
          ...cardId,
          message: `${at}: deprecated concept needs status.replaced_by (list of active IDs) or status.instead (one-line explanation)`,
        });
      }
    }
    for (const key of ["replaced_by", "consider"]) {
      const list = st[key];
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        problems.push({ code: "INVALID_REPLACEMENT", file: c._file, ...cardId, message: `${at}: status.${key} must be an array of concept IDs` });
        continue;
      }
      for (const target of list) {
        const t = byId.get(target);
        if (!t) {
          problems.push({ code: "BROKEN_REPLACEMENT", file: c._file, ...cardId, message: `${at}: status.${key} target "${target}" not found` });
        } else if (key === "replaced_by") {
          const tCanon = normalizeStatus(t.status).canonical;
          if (tCanon === "deprecated" || tCanon === "superseded") {
            problems.push({ code: "DEPRECATED_CHAIN", file: c._file, ...cardId, message: `${at}: status.replaced_by target "${target}" is also ${tCanon}` });
          }
        }
      }
    }
    if (c.part_of && st.canonical === "active") {
      const parent = byId.get(c.part_of);
      if (parent && normalizeStatus(parent.status).canonical === "deprecated") {
        problems.push({ code: "ACTIVE_UNDER_DEPRECATED", file: c._file, ...cardId, message: `${at}: active concept has part_of "${c.part_of}" which is deprecated` });
      }
    }

    // Intra-repo edge checks
    for (const field of manifest.edge_fields) {
      const val = c[field];
      const targets = Array.isArray(val) ? val : typeof val === "string" && val ? [val] : [];
      for (const target of targets) {
        if (!byId.has(target)) {
          problems.push({ code: "BROKEN_EDGE", file: c._file, ...cardId, message: `${at}: ${field} target "${target}" not found` });
        }
      }
    }

    // External ref checks
    if (c.external_refs !== undefined) {
      if (!Array.isArray(c.external_refs)) {
        problems.push({ code: "INVALID_EXTERNAL_REFS", file: c._file, ...cardId, message: `${at}: external_refs must be an array` });
      } else {
        const peerDirs = new Map();
        for (const p of manifest.peers ?? []) {
          const pd = peerRootOf(absRoot, p);
          if (pd) {
            peerDirs.set(p.name, pd);
            peerDirs.set(path.basename(pd), pd);
          }
        }
        for (const [i, ref] of c.external_refs.entries()) {
          if (!ref || typeof ref !== "object" || !String(ref.peer ?? "").trim() || !String(ref.id ?? "").trim()) {
            problems.push({ code: "INVALID_EXTERNAL_REF", file: c._file, ...cardId, message: `${at}: external_refs[${i}] needs "peer" and "id"` });
            continue;
          }
          const peerName = String(ref.peer).trim();
          const mappedPeerDir = peerDirs.get(peerName);
          const badPeerName = peerName === "." || peerName === ".." || peerName.includes("/") || peerName.includes("\\") || path.isAbsolute(peerName);
          if (badPeerName) {
            problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, ...cardId, message: `${at}: external_refs[${i}] peer "${peerName}" is invalid or escapes sibling workspace` });
            continue;
          }
          if (ref.show !== undefined && typeof ref.show !== "boolean") {
            problems.push({ code: "INVALID_EXTERNAL_REF", file: c._file, ...cardId, message: `${at}: external_refs[${i}].show must be a boolean` });
          } else if (ref.show === true && !ref.path) {
            warnings.push({ code: "INVALID_EXTERNAL_REF", file: c._file, ...cardId, message: `${at}: external_refs[${i}] sets show: true without a "path"` });
          }
          if (ref.path) {
            const rawRef = String(ref.path);
            const normRef = path.posix.normalize(toPosix(rawRef));
            if (path.isAbsolute(rawRef) || /^[A-Za-z]:[\\/]/.test(rawRef) || normRef === ".." || normRef.startsWith("../")) {
              problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, ...cardId, message: `${at}: external_refs[${i}] path escapes peer root (${ref.path})` });
              continue;
            }
            const pd = mappedPeerDir ?? path.resolve(absRoot, "..", peerName);
            if (existsSync(pd)) {
              const safeRef = safeResolveInside(pd, ref.path);
              if (!safeRef) {
                problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, ...cardId, message: `${at}: external_refs[${i}] path escapes peer root (${ref.path})` });
              } else if (!existsSync(safeRef)) {
                warnings.push({ code: "BROKEN_EXTERNAL_REF", file: c._file, ...cardId, message: `${at}: external_refs[${i}] (${peerName}) path not found: ${ref.path}` });
              }
            }
          }
        }
      }
    }
  }

  // Decision / ADR supersede chain checks
  for (const d of dangling) {
    if (d.kind === "superseded_by") {
      problems.push({ code: "DANGLING_SUPERSEDED_BY", file: d.file, decision: d.from, message: `${d.from}: superseded_by target "${d.target}" not found` });
    } else {
      warnings.push({ code: "DANGLING_SUPERSEDES", file: d.file, decision: d.from, message: `${d.from}: supersedes target "${d.target}" not found` });
    }
  }
  for (const cyc of cycles) {
    const firstDec = decisions.find((d) => String(d.id).toUpperCase() === String(cyc[0]).toUpperCase());
    problems.push({ code: "SUPERSEDE_CYCLE", file: firstDec?.file ?? manifest.adr_dirs?.[0] ?? "docs", decision: cyc[0], message: `Decision supersede cycle: ${cyc.join(" -> ")}` });
  }
  for (const d of decisions) {
    if (!SUPERSEDE_CUE_RE.test(d.text ?? "")) continue;
    const ranges = findDecisionRanges(d.text ?? "");
    for (const r of ranges) {
      warnings.push({
        code: "UNLINKED_DECISION_RANGE",
        file: d.file,
        decision: d.id,
        message: `${d.id}: decision range "${r}" is not auto-expanded — list explicit decision IDs to link supersession`,
      });
    }
  }

  // Active Markdown docs citing fully retired decisions (non-blocking drift warnings)
  const retiredDecisions = decisions.filter(
    (d) => (d.supersededBy?.length && (d.supersedeMode === "full" || !d.supersedeMode))
      || d.statusCanonical === "deprecated"
      || d.statusCanonical === "superseded",
  );
  if (retiredDecisions.length) {
    const decisionFiles = new Set(decisions.filter((d) => !d.fromTable && d.file).map((d) => toPosix(d.file).replace(/^\.\//, "")));
    const tableFiles = new Set((manifest.decision_tables ?? []).map((t) => toPosix(t).replace(/^\.\//, "")));
    const scannedDocs = new Set();
    for (const src of manifest.search_sources ?? []) {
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
        if (!rel.endsWith(".md") || scannedDocs.has(rel) || decisionFiles.has(rel) || tableFiles.has(rel) || isArchivePath(rel)) continue;
        scannedDocs.add(rel);
        try {
          const raw = readFileSync(f, "utf8");
          for (const ref of findStaleDecisionRefs(raw, retiredDecisions, { relPath: rel })) {
            const repl = ref.replacements.length ? ` (→ ${ref.replacements.join(", ")})` : "";
            warnings.push({
              code: "STALE_DOC_CITES_RETIRED_DECISION",
              file: rel,
              decision: ref.id,
              replacements: ref.replacements,
              message: `Active doc "${rel}" cites retired decision ${ref.id}${repl}; consider archiving or adding replaced_by`,
            });
          }
        } catch { /* unreadable fallback */ }
      }
    }
  }

  // Peer config validation (reject arbitrary command/env execution and out-of-workspace paths)
  for (const [i, p] of (manifest.peers ?? []).entries()) {
    if (!p || typeof p !== "object" || !String(p.name ?? "").trim()) {
      problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}]: "name" is required` });
      continue;
    }
    const pName = String(p.name).trim();
    if (pName === "." || pName === ".." || pName.includes("/") || pName.includes("\\") || path.isAbsolute(pName)) {
      problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `peers[${i}]: invalid peer name "${pName}"` });
    }
    if (p.kinds !== undefined && !Array.isArray(p.kinds)) {
      problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): kinds must be an array` });
    }
    if (p.exclude_kinds !== undefined && !Array.isArray(p.exclude_kinds)) {
      problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): exclude_kinds must be an array` });
    }
    if (p.search !== undefined) {
      if (!p.search || typeof p.search !== "object") {
        problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): search must be an object` });
        continue;
      }
      if (p.search.cmd !== undefined || p.search.env !== undefined) {
        problems.push({
          code: "UNSAFE_PEER_CMD",
          file: manifestFile ?? "ax.json",
          message: `peers[${i}] (${p.name}): search.cmd and search.env are disallowed (federation runs strictly in-process)`,
        });
      }
      if (p.search.kinds !== undefined && !Array.isArray(p.search.kinds)) {
        problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): search.kinds must be an array` });
      }
      if (p.search.exclude_kinds !== undefined && !Array.isArray(p.search.exclude_kinds)) {
        problems.push({ code: "INVALID_PEER", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): search.exclude_kinds must be an array` });
      }
    }
    const rawPeerPath = p.search?.root ?? p.path;
    if (rawPeerPath !== undefined && rawPeerPath !== null) {
      const v = validatePeerPath(absRoot, rawPeerPath);
      if (!v.ok) {
        problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): ${v.reason}` });
      } else if (!existsSync(v.absDir)) {
        skipped.push({ code: "MISSING_PEER_DIR", file: manifestFile ?? "ax.json", message: `peers[${i}] (${p.name}): directory not present (${rawPeerPath})` });
      }
    }
  }

  // Coverage checks (only when explicit manifest is configured)
  if (!manifest.zeroConfig) {
    const indexedDirs = new Set();
    for (const s of manifest.search_sources ?? []) {
      if (s.dir) indexedDirs.add(toPosix(s.dir).split("/")[0]);
      for (const p of s.paths ?? []) indexedDirs.add(toPosix(p).split("/")[0]);
    }
    const outsideDirs = new Set((manifest.outside_search ?? []).map((o) => toPosix(typeof o === "string" ? o : o.dir).split("/")[0]));
    for (const entry of readdirSync(absRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || TOP_DOC_IGNORE.has(entry.name)) continue;
      if (indexedDirs.has(entry.name) || outsideDirs.has(entry.name)) continue;
      const hasMd = collectFiles(path.join(absRoot, entry.name), { recursive: true, maxDepth: 2, ext: ".md" }).length > 0;
      if (hasMd) {
        warnings.push({
          code: "UNINDEXED_DIR",
          file: manifestFile ?? "ax.json",
          message: `Directory "${entry.name}" contains Markdown files not listed in search_sources or outside_search`,
        });
      }
    }
    const coveredPaths = new Set(cards.flatMap((c) => cardPaths(c, manifest.path_fields)).map(toPosix));
    for (const dir of manifest.cover_dirs ?? []) {
      const safeDir = safeResolveInside(absRoot, dir);
      if (!safeDir) {
        problems.push({ code: "PATH_OUTSIDE_ROOT", file: manifestFile ?? "ax.json", message: `cover_dirs entry escapes repo root: ${dir}` });
        continue;
      }
      for (const f of collectFiles(safeDir, { recursive: true, maxDepth: 3, ext: ".md" })) {
        const relRaw = path.relative(absRoot, f);
        if (!safeResolveInside(absRoot, relRaw)) continue;
        const rel = toPosix(relRaw);
        if (!coveredPaths.has(rel)) {
          warnings.push({ code: "UNCOVERED_FILE", file: rel, message: `File "${rel}" is inside cover_dirs but not referenced by any concept card` });
        }
      }
    }
  }

  let outProblems = problems;
  let outWarnings = warnings;
  let changed = null;
  if (changedSet !== null) {
    const impactedDecisions = new Set();
    for (const d of decisions) {
      if (!d.file || !changedSet.has(toPosix(d.file).replace(/^\.\//, ""))) continue;
      if (d.id) impactedDecisions.add(String(d.id).toUpperCase());
      for (const ref of d.supersedes ?? []) impactedDecisions.add(String(ref).toUpperCase());
      for (const ref of d.supersededBy ?? []) impactedDecisions.add(String(ref).toUpperCase());
    }
    const impactedCards = new Set();
    for (const c of cards) {
      const fileHit = c._file && changedSet.has(toPosix(c._file).replace(/^\.\//, ""));
      const pathHit = cardPaths(c, manifest.path_fields).some((p) => changedSet.has(toPosix(p).replace(/^optional:/, "").split("#")[0].replace(/^\.\//, "")));
      if ((fileHit || pathHit) && c.id) impactedCards.add(c.id);
    }
    const inScope = (entry) => {
      const normFile = toPosix(entry.file ?? "").replace(/^\.\//, "");
      if (changedSet.has(normFile)) return true;
      if (entry.decision && impactedDecisions.has(String(entry.decision).toUpperCase())) return true;
      if (entry.cardId && impactedCards.has(entry.cardId)) return true;
      return false;
    };
    outProblems = problems.filter(inScope);
    outWarnings = warnings.filter(inScope);
    changed = {
      base: String(changedBase),
      files: [...changedSet].sort(),
      totalProblems: problems.length,
      totalWarnings: warnings.length,
    };
  }

  return {
    ok: outProblems.length === 0,
    repo: manifest.name,
    zeroConfig: manifest.zeroConfig,
    cards: cards.length,
    decisions: decisions.length,
    problems: outProblems,
    warnings: outWarnings,
    skipped,
    ...(changed ? { changed } : {}),
  };
}

export function formatCheckText(res) {
  const lines = [];
  if (res.changed) {
    lines.push(`Scope: changed vs ${res.changed.base} (${res.changed.files.length} file${res.changed.files.length === 1 ? "" : "s"}; repo totals problems=${res.changed.totalProblems} warnings=${res.changed.totalWarnings})`);
  }
  for (const p of res.problems) lines.push(`ERROR [${p.code}] ${p.file}: ${p.message}`);
  for (const w of res.warnings) lines.push(`WARN  [${w.code}] ${w.file}: ${w.message}`);
  for (const s of res.skipped) lines.push(`SKIP  [${s.code}] ${s.file}: ${s.message}`);
  lines.push(`${res.ok ? "AX_CHECK_OK" : "AX_CHECK_FAIL"} repo=${res.repo} cards=${res.cards} decisions=${res.decisions} problems=${res.problems.length} warnings=${res.warnings.length} skipped=${res.skipped.length}`);
  return lines.join("\n");
}

export function formatCheckMarkdown(res) {
  const badge = res.ok ? "**PASS**" : "**FAIL**";
  const lines = [
    `### ax-ledger check — ${badge} (\`${res.repo}\`)`,
    "",
    ...(res.changed ? [`- Scope: changed vs \`${res.changed.base}\` (${res.changed.files.length} files; repo totals: ${res.changed.totalProblems} problems, ${res.changed.totalWarnings} warnings)`] : []),
    `- Cards: ${res.cards} · Decisions: ${res.decisions} · Problems: ${res.problems.length} · Warnings: ${res.warnings.length} · Skipped: ${res.skipped.length}`,
  ];
  if (res.problems.length) {
    lines.push("", "#### Problems");
    for (const p of res.problems) lines.push(`- \`${p.code}\` (\`${p.file}\`): ${p.message}`);
  }
  if (res.warnings.length) {
    lines.push("", "#### Warnings");
    for (const w of res.warnings) lines.push(`- \`${w.code}\` (\`${w.file}\`): ${w.message}`);
  }
  return lines.join("\n");
}

export function formatCheckSarif(res) {
  const ruleMap = new Map();
  const registerRule = (code, level) => {
    const id = `ax/${code}`;
    if (!ruleMap.has(id)) {
      ruleMap.set(id, {
        id,
        shortDescription: { text: `ax-ledger ${code}` },
        defaultConfiguration: { level },
      });
    }
    return id;
  };
  const cleanUri = (f) => toPosix(f).replace(/^\/+/, "") || "ax.json";
  const results = [
    ...res.problems.map((p) => ({
      ruleId: registerRule(p.code, "error"),
      level: "error",
      message: { text: p.message },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: cleanUri(p.file) },
          region: { startLine: 1 },
        },
      }],
    })),
    ...res.warnings.map((w) => ({
      ruleId: registerRule(w.code, "warning"),
      level: "warning",
      message: { text: w.message },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: cleanUri(w.file) },
          region: { startLine: 1 },
        },
      }],
    })),
  ];
  return JSON.stringify({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "ax-ledger",
          informationUri: "https://github.com/Paper-Lantern/ax-ledger",
          rules: [...ruleMap.values()],
        },
      },
      results,
    }],
  }, null, 2);
}
