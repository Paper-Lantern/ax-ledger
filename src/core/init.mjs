// Lifecycle-safe, idempotent repository initializer.
// Never resurrects ADRs or deprecated docs as active concept cards; seeds evals from real active ADRs/docs.
// Zero dependencies (Node 18+ standard library only).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { alwaysOnTokenTax, autoDiscoverSources, collectFiles, loadDecisions, realPathSafe, safeResolveInside, toPosix } from "./manifest.mjs";
import { parseFrontMatter } from "./markdown.mjs";

export function initRepo(root, { name, meaning, hub = null, force = false } = {}) {
  const absRoot = realPathSafe(root);
  const existing = ["ax.json", ".ax/ax.json", "ontology/ax.json"].find((c) => Boolean(safeResolveInside(absRoot, c)) && existsSync(path.join(absRoot, c)));
  if (existing && !force) {
    return { status: "skip", message: `AX_INIT_SKIP ${existing} already exists (pass --force to overwrite)` };
  }
  const manifestPath = path.join(absRoot, "ontology", "ax.json");

  const repoName = name || path.basename(absRoot);
  const { searchSources, adrDirs } = autoDiscoverSources(absRoot);
  const peers = hub ? [{ name: path.basename(path.resolve(absRoot, hub)), path: hub, hub: true }] : [];

  const manifest = {
    name: repoName,
    meaning: meaning || `Decision lifecycle ledger for ${repoName}.`,
    concepts_dir: "ontology/concepts",
    required_fields: ["id", "name", "meaning"],
    path_fields: ["where"],
    edge_fields: ["related", "part_of", "guards"],
    require_path: false,
    export_kinds: null,
    private_kinds: ["private"],
    search_sources: searchSources.length ? searchSources : [{ kind: "doc", paths: ["README.md"], authority: 1.2 }],
    adr_dirs: adrDirs,
    outside_search: [{ dir: "ontology", why: "Concept cards are indexed directly as concept items" }],
    peers,
    search_eval: "ontology/search_evals.json",
  };

  // Run a lifecycle audit instead of generating boilerplate active concept cards over ADRs/docs.
  const { decisions } = loadDecisions(absRoot, manifest);
  const activeAdrs = decisions.filter((d) => !d.supersededBy?.length && d.statusCanonical !== "deprecated" && d.statusCanonical !== "superseded");
  const supersededAdrs = decisions.filter((d) => d.supersededBy?.length || d.statusCanonical === "superseded");
  const deprecatedDocs = [];
  for (const s of searchSources) {
    if (!s.dir) continue;
    const dirFull = safeResolveInside(absRoot, s.dir);
    if (!dirFull) continue;
    for (const f of collectFiles(dirFull, { recursive: true, maxDepth: 3, ext: ".md" })) {
      const safeF = safeResolveInside(absRoot, path.relative(absRoot, f));
      if (!safeF) continue;
      const rel = toPosix(path.relative(absRoot, safeF));
      if (adrDirs.some((ad) => rel.startsWith(`${ad}/`))) continue;
      try {
        const { meta } = parseFrontMatter(readFileSync(safeF, "utf8"));
        const st = String(Array.isArray(meta.status) ? meta.status.join(" ") : (meta.status ?? "")).toLowerCase();
        if (/\b(?:deprecated|superseded|obsolete|retired|replaced|rejected)\b|폐지|폐기|대체됨/.test(st)) {
          deprecatedDocs.push(rel);
        }
      } catch { /* ignore unreadable file */ }
    }
  }
  const tax = alwaysOnTokenTax(absRoot);

  // Seed ontology/search_evals.json from real active ADRs (with superseded ADRs as avoid traps) — never tautological card names.
  const evalCases = [];
  for (const adr of activeAdrs.slice(0, 3)) {
    const cleanTitle = adr.title.replace(/^[^:]+:\s*/, "").trim();
    const avoidFiles = (adr.supersedes ?? [])
      .map((oldId) => decisions.find((d) => d.id === oldId)?.file)
      .filter(Boolean);
    evalCases.push({
      id: `e${evalCases.length + 1}`,
      q: `${adr.id} ${cleanTitle}`.slice(0, 80),
      expect: [adr.file],
      ...(avoidFiles.length ? { avoid: avoidFiles } : {}),
    });
  }
  if (!evalCases.length) {
    const fallbackFiles = [];
    for (const s of searchSources) {
      for (const p of s.paths ?? []) if (!p.toLowerCase().startsWith("claude") && !p.toLowerCase().startsWith("changelog")) fallbackFiles.push(p);
      if (s.dir && !adrDirs.includes(s.dir)) {
        const dirFull = safeResolveInside(absRoot, s.dir);
        if (!dirFull) continue;
        for (const f of collectFiles(dirFull, { recursive: true, maxDepth: 2, ext: ".md" }).slice(0, 3)) {
          const safeF = safeResolveInside(absRoot, path.relative(absRoot, f));
          if (safeF) fallbackFiles.push(toPosix(path.relative(absRoot, safeF)));
        }
      }
    }
    for (const rel of [...new Set(fallbackFiles)].filter((p) => !deprecatedDocs.includes(p)).slice(0, 3)) {
      const safeRel = safeResolveInside(absRoot, rel);
      if (!safeRel) continue;
      try {
        const { body } = parseFrontMatter(readFileSync(safeRel, "utf8"));
        const h = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(rel, ".md");
        evalCases.push({ id: `e${evalCases.length + 1}`, q: h.slice(0, 60), expect: [rel] });
      } catch { /* ignore */ }
    }
  }

  mkdirSync(path.join(absRoot, "ontology", "concepts"), { recursive: true });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(absRoot, "ontology", "concepts", "core.json"), "[]\n");
  writeFileSync(path.join(absRoot, "ontology", "search_evals.json"), `${JSON.stringify({ name: `${repoName} search eval`, version: 1, cases: evalCases }, null, 2)}\n`);

  const giPath = path.join(absRoot, ".gitignore");
  if (existsSync(giPath)) {
    const cur = readFileSync(giPath, "utf8");
    if (!/^\s*\.ax-cache\/?\s*$/m.test(cur)) writeFileSync(giPath, `${cur.trimEnd()}\n.ax-cache/\n`);
  } else {
    writeFileSync(giPath, ".ax-cache/\n");
  }

  const audit = {
    activeAdrs: activeAdrs.length,
    supersededAdrs: supersededAdrs.length,
    deprecatedDocs: deprecatedDocs.length,
    alwaysOnTokens: tax.totalTokens,
  };

  return {
    status: "ok",
    files: ["ontology/ax.json", "ontology/concepts/core.json", "ontology/search_evals.json"],
    cards: 0,
    audit,
    message: [
      `AX_INIT_OK repo=${repoName} cards=0 sources=${manifest.search_sources.length} adr_dirs=${adrDirs.length}`,
      `Audit: active_adrs=${audit.activeAdrs} superseded_adrs=${audit.supersededAdrs} deprecated_docs=${audit.deprecatedDocs} always_on_tokens=${audit.alwaysOnTokens}`,
      "Zero-JSON lifecycle is active immediately; add concept cards in ontology/concepts/ only for tombstones, cross-repo links, or recurring misses.",
    ].join("\n"),
  };
}
