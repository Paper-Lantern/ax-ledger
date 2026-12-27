// Ledger integrity, path containment, security, anti-resurrection, ADR chain, peer, and coverage checker
// with text/JSON/Markdown/SARIF 2.1.0 output.
// Zero dependencies (Node 18+ standard library only).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { peerRootOf, validatePeerPath } from "./federation.mjs";
import { cardPaths, cardWords, collectFiles, loadCards, loadDecisions, loadManifest, normalizeStatus, realPathSafe, safeResolveInside, toPosix } from "./manifest.mjs";
import { parseFrontMatter } from "./markdown.mjs";
import { normName } from "./tokenize.mjs";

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

export function checkRepo(root) {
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
    for (const field of required) {
      const val = c[field];
      if (val === undefined || val === null || val === "" || (Array.isArray(val) && !val.length)) {
        problems.push({ code: "MISSING_FIELD", file: c._file, message: `${at}: required field "${field}" is empty` });
      }
    }
    if (manifest.kinds && c.kind && !manifest.kinds.includes(c.kind)) {
      problems.push({ code: "INVALID_KIND", file: c._file, message: `${at}: kind "${c.kind}" is not in allowed kinds (${manifest.kinds.join(", ")})` });
    }
    const st = normalizeStatus(c.status);
    if (manifest.statuses && c.status && !manifest.statuses.includes(st.raw)) {
      problems.push({ code: "INVALID_STATUS", file: c._file, message: `${at}: status "${st.raw}" is not in allowed statuses (${manifest.statuses.join(", ")})` });
    }
    if (c.id) {
      if (ids.has(c.id)) problems.push({ code: "DUPLICATE_ID", file: c._file, message: `${at}: duplicate id (also in ${ids.get(c.id)})` });
      else ids.set(c.id, c._file);
    }
    for (const w of cardWords(c)) {
      if (w === c.id) continue;
      const nw = normName(w);
      if (!nw) continue;
      if (names.has(nw) && names.get(nw) !== c.id) {
        problems.push({ code: "DUPLICATE_NAME", file: c._file, message: `${at}: name/alias "${w}" collides with "${names.get(nw)}"` });
      } else {
        names.set(nw, c.id);
      }
    }

    const paths = cardPaths(c, manifest.path_fields);
    if (manifest.require_path && !paths.length) {
      problems.push({ code: "MISSING_PATH", file: c._file, message: `${at}: at least one source path (${manifest.path_fields.join("/")}) is required` });
    }
    const nonOptionalPaths = [];
    for (const p of paths) {
      const check = pathExists(absRoot, p, cachedRelFiles);
      if (check.escaped) {
        problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, message: `${at}: path escapes repo root (${p})` });
        continue;
      }
      if (p.startsWith("optional:")) {
        if (!check.ok) skipped.push({ code: "OPTIONAL_PATH", file: c._file, message: `${at}: optional path skipped (${p})` });
        continue;
      }
      nonOptionalPaths.push(p);
      if (!check.ok) {
        problems.push({ code: "BROKEN_PATH", file: c._file, message: `${at}: path not found (${p})` });
      }
    }

    // Active concept card pointing exclusively to superseded ADRs or deprecated docs resurrects retired designs.
    if (st.canonical === "active" && nonOptionalPaths.length > 0 && nonOptionalPaths.every((p) => !/[*?]/.test(p) && isRetiredDocFile(absRoot, p, retiredAdrFiles))) {
      problems.push({
        code: "ACTIVE_CARD_ON_RETIRED_DOC",
        file: c._file,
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
          message: `${at}: deprecated concept needs status.replaced_by (list of active IDs) or status.instead (one-line explanation)`,
        });
      }
    }
    for (const key of ["replaced_by", "consider"]) {
      const list = st[key];
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        problems.push({ code: "INVALID_REPLACEMENT", file: c._file, message: `${at}: status.${key} must be an array of concept IDs` });
        continue;
      }
      for (const target of list) {
        const t = byId.get(target);
        if (!t) {
          problems.push({ code: "BROKEN_REPLACEMENT", file: c._file, message: `${at}: status.${key} target "${target}" not found` });
        } else if (key === "replaced_by") {
          const tCanon = normalizeStatus(t.status).canonical;
          if (tCanon === "deprecated" || tCanon === "superseded") {
            problems.push({ code: "DEPRECATED_CHAIN", file: c._file, message: `${at}: status.replaced_by target "${target}" is also ${tCanon}` });
          }
        }
      }
    }
    if (c.part_of && st.canonical === "active") {
      const parent = byId.get(c.part_of);
      if (parent && normalizeStatus(parent.status).canonical === "deprecated") {
        problems.push({ code: "ACTIVE_UNDER_DEPRECATED", file: c._file, message: `${at}: active concept has part_of "${c.part_of}" which is deprecated` });
      }
    }

    // Intra-repo edge checks
    for (const field of manifest.edge_fields) {
      const val = c[field];
      const targets = Array.isArray(val) ? val : typeof val === "string" && val ? [val] : [];
      for (const target of targets) {
        if (!byId.has(target)) {
          problems.push({ code: "BROKEN_EDGE", file: c._file, message: `${at}: ${field} target "${target}" not found` });
        }
      }
    }

    // External ref checks
    if (c.external_refs !== undefined) {
      if (!Array.isArray(c.external_refs)) {
        problems.push({ code: "INVALID_EXTERNAL_REFS", file: c._file, message: `${at}: external_refs must be an array` });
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
            problems.push({ code: "INVALID_EXTERNAL_REF", file: c._file, message: `${at}: external_refs[${i}] needs "peer" and "id"` });
            continue;
          }
          const peerName = String(ref.peer).trim();
          const mappedPeerDir = peerDirs.get(peerName);
          const badPeerName = peerName === "." || peerName === ".." || peerName.includes("/") || peerName.includes("\\") || path.isAbsolute(peerName);
          if (badPeerName) {
            problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, message: `${at}: external_refs[${i}] peer "${peerName}" is invalid or escapes sibling workspace` });
            continue;
          }
          if (ref.path) {
            const rawRef = String(ref.path);
            const normRef = path.posix.normalize(toPosix(rawRef));
            if (path.isAbsolute(rawRef) || /^[A-Za-z]:[\\/]/.test(rawRef) || normRef === ".." || normRef.startsWith("../")) {
              problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, message: `${at}: external_refs[${i}] path escapes peer root (${ref.path})` });
              continue;
            }
            const pd = mappedPeerDir ?? path.resolve(absRoot, "..", peerName);
            if (existsSync(pd)) {
              const safeRef = safeResolveInside(pd, ref.path);
              if (!safeRef) {
                problems.push({ code: "PATH_OUTSIDE_ROOT", file: c._file, message: `${at}: external_refs[${i}] path escapes peer root (${ref.path})` });
              } else if (!existsSync(safeRef)) {
                warnings.push({ code: "BROKEN_EXTERNAL_REF", file: c._file, message: `${at}: external_refs[${i}] (${peerName}) path not found: ${ref.path}` });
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
      problems.push({ code: "DANGLING_SUPERSEDED_BY", file: d.file, message: `${d.from}: superseded_by target "${d.target}" not found` });
    } else {
      warnings.push({ code: "DANGLING_SUPERSEDES", file: d.file, message: `${d.from}: supersedes target "${d.target}" not found` });
    }
  }
  for (const cyc of cycles) {
    const firstDec = decisions.find((d) => String(d.id).toUpperCase() === String(cyc[0]).toUpperCase());
    problems.push({ code: "SUPERSEDE_CYCLE", file: firstDec?.file ?? manifest.adr_dirs?.[0] ?? "docs", message: `Decision supersede cycle: ${cyc.join(" -> ")}` });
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

  return {
    ok: problems.length === 0,
    repo: manifest.name,
    zeroConfig: manifest.zeroConfig,
    cards: cards.length,
    decisions: decisions.length,
    problems,
    warnings,
    skipped,
  };
}

export function formatCheckText(res) {
  const lines = [];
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
