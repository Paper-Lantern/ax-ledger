// Retrieval evaluation suite runner vs fair raw-doc grep baseline, with trap checks and regression gating.
// Zero dependencies (Node 18+ standard library only).
import { readFileSync } from "node:fs";
import { isFiller } from "./tokenize.mjs";

const norm = (s) => String(s ?? "").replace(/\\/g, "/").replace(/^\.\//, "");

export function loadEvalSet(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const errs = [];
  const ids = new Set();
  for (const c of data.cases ?? []) {
    if (!c.id || !c.q || !Array.isArray(c.expect) || !c.expect.length) {
      errs.push(`${c.id ?? "?"}: id, q, and non-empty expect are required`);
    }
    if (ids.has(c.id)) errs.push(`${c.id}: duplicate case id`);
    ids.add(c.id);
  }
  return { data, errs };
}

function matchEntry(entry, file, title, fileOnly = false, sectionFallback = null) {
  const [ef, es] = String(entry).split("#");
  const target = norm(ef);
  const f = norm(file);
  if (!(f === target || f.endsWith(`/${target}`))) return false;
  if (fileOnly) {
    // Keep concept card fragment identity distinct when a JSON file holds multiple cards.
    if (es && target.endsWith(".json") && title) {
      return String(title).toLowerCase().includes(String(es).toLowerCase());
    }
    return true;
  }
  const sec = es ?? sectionFallback;
  return !sec || String(title ?? "").toLowerCase().includes(String(sec).toLowerCase());
}

function hitOf(c, file, title, fileOnly = false) {
  return c.expect.some((e) => matchEntry(e, file, title, fileOnly, c.section));
}

function avoidOf(c, file, title, fileOnly = false) {
  const expectFiles = new Set(c.expect.map((e) => norm(String(e).split("#")[0])));
  return (c.avoid ?? []).some((a) => {
    const [af, as] = String(a).split("#");
    const target = norm(af);
    // Skip file-level avoid on a shared JSON file when another entry in that exact file is expected.
    if (fileOnly && (!title || !as) && expectFiles.has(target)) return false;
    return matchEntry(a, file, title, fileOnly, null);
  });
}

export function runEval(cases, search, { k = 10, fileOnly = false } = {}) {
  const rows = [];
  for (const c of cases) {
    const list = search(c.q).slice(0, k);
    const idx = list.findIndex((r) => hitOf(c, r.file, r.title, fileOnly));
    const trap = list.slice(0, 3).some((r) => avoidOf(c, r.file, r.title, fileOnly));
    rows.push({
      id: c.id,
      q: c.q,
      category: c.category ?? "general",
      rank: idx >= 0 ? idx + 1 : null,
      trap,
      top: list[0] ? `${list[0].file}${list[0].title ? ` · ${list[0].title}` : ""}` : null,
    });
  }
  const n = Math.max(1, rows.length);
  const at = (m) => Number((rows.filter((r) => r.rank && r.rank <= m).length / n).toFixed(3));
  return {
    n: rows.length,
    "recall@1": at(1),
    "recall@3": at(3),
    "recall@5": at(5),
    mrr: Number((rows.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n).toFixed(3)),
    traps: rows.filter((r) => r.trap).length,
    rows,
  };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Fair grep/ripgrep baseline:
 * - Indexes deduplicated document/ADR files only (excludes synthetic concept cards and duplicate ADR decision records).
 * - Filters common stopwords before matching.
 * - Uses word boundaries for ASCII terms (avoiding "do" matching inside "domain").
 */
export function grepSearcher(items) {
  const files = new Map();
  const seenUid = new Set();
  const nonDecisionFiles = new Set();
  for (const it of items) {
    if (it.kind === "concept" || it.kind === "decision" || it.kind === "abolished") continue;
    if (it.uid && seenUid.has(it.uid)) continue;
    if (it.uid) seenUid.add(it.uid);
    const key = it.file;
    nonDecisionFiles.add(key);
    const cur = files.get(key) ?? "";
    files.set(key, `${cur}\n${it.title ?? ""}\n${it.text ?? ""}`.toLowerCase());
  }
  for (const it of items) {
    if (it.kind !== "decision" && it.kind !== "abolished") continue;
    if (nonDecisionFiles.has(it.file)) continue;
    if (it.uid && seenUid.has(it.uid)) continue;
    if (it.uid) seenUid.add(it.uid);
    const key = it.file;
    const cur = files.get(key) ?? "";
    files.set(key, `${cur}\n${it.title ?? ""}\n${it.text ?? ""}`.toLowerCase());
  }
  return (q) => {
    const rawWords = [...new Set(String(q).toLowerCase().replace(/[`'"()\[\]{}<>,.:;!?|/\\·…~]/g, " ").split(/\s+/).filter(Boolean))];
    const meaningful = rawWords.filter((w) => w.length >= 2 && !isFiller(w));
    const words = meaningful.length ? meaningful : rawWords;
    const regexes = words.map((w) => {
      const isAscii = /^[\x00-\x7F]+$/.test(w);
      return isAscii
        ? new RegExp(`(?<![a-z0-9_])${escapeRe(w)}(?![a-z0-9_])`, "g")
        : new RegExp(escapeRe(w), "g");
    });
    const scored = [];
    for (const [file, text] of files) {
      let distinct = 0;
      let total = 0;
      for (const re of regexes) {
        re.lastIndex = 0;
        const m = text.match(re);
        if (m?.length) { distinct++; total += m.length; }
      }
      if (distinct) scored.push({ file, title: null, distinct, total });
    }
    scored.sort((a, b) => b.distinct - a.distinct || b.total - a.total);
    return scored;
  };
}

export function fileLevel(list) {
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const isJsonCard = String(r.file ?? "").endsWith(".json") && r.title;
    const key = isJsonCard ? `${r.file}#${r.title}` : r.file;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: r.file, title: isJsonCard ? r.title : null });
  }
  return out;
}

export function formatEvalTable(rowsByName, { labels = {} } = {}) {
  const methodLabel = labels.method ?? "Method";
  const trapsLabel = labels.traps ?? "Traps";
  const lines = [
    `| ${methodLabel} | R@1 | R@3 | R@5 | MRR | ${trapsLabel} |`,
    "|---|---:|---:|---:|---:|---:|",
  ];
  for (const [name, r] of Object.entries(rowsByName)) {
    lines.push(`| ${name} | ${r["recall@1"]} | ${r["recall@3"]} | ${r["recall@5"]} | ${r.mrr} | ${r.traps} |`);
  }
  return lines.join("\n");
}

export function compareBaseline(current, baseline, { tolerance = 0.005 } = {}) {
  const regressions = [];
  const deltas = {};
  for (const metric of ["recall@1", "recall@3", "recall@5", "mrr"]) {
    const cur = current[metric] ?? 0;
    const base = baseline[metric] ?? 0;
    deltas[metric] = Number((cur - base).toFixed(3));
    if (cur + tolerance < base) {
      regressions.push(`${metric}: ${base} -> ${cur} (${deltas[metric]})`);
    }
  }
  const curTraps = current.traps ?? 0;
  const baseTraps = baseline.traps ?? 0;
  deltas.traps = curTraps - baseTraps;
  if (curTraps > baseTraps) {
    regressions.push(`traps: ${baseTraps} -> ${curTraps} (+${deltas.traps})`);
  }
  return { ok: regressions.length === 0, deltas, regressions };
}
