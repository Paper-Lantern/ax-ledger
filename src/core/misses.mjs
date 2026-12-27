// Miss logger so teams can turn missed queries into aliases or eval cases.
// Disabled in zero-config mode unless AX_MISS_LOG specifies a path; opt out with AX_MISS_LOG=off.
// Zero dependencies (Node 18+ standard library only).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

function hasManifest(absRoot) {
  return ["ax.json", ".ax/ax.json", "ontology/ax.json"].some((c) => existsSync(path.join(absRoot, c)));
}

function missFile(root) {
  if (process.env.AX_MISS_LOG === "off") return null;
  if (process.env.AX_MISS_LOG) return path.resolve(process.env.AX_MISS_LOG);
  const absRoot = path.resolve(root);
  if (!hasManifest(absRoot)) return null;
  return path.join(absRoot, ".ax-cache", "misses.jsonl");
}

export function logMiss(root, { q, tool = "ax search", kind = "none" }) {
  const file = missFile(root);
  if (!file || !q) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), q, tool, kind })}\n`);
  } catch { /* read-only fallback */ }
}

export function readMisses(root, { since = null } = {}) {
  const file = missFile(root);
  if (!file || !existsSync(file)) return [];
  const counts = new Map();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (since && row.ts <= since) continue;
      const prev = counts.get(row.q) ?? { q: row.q, count: 0, last: row.ts, kinds: new Set() };
      prev.count++;
      if (row.ts > prev.last) prev.last = row.ts;
      prev.kinds.add(row.kind);
      counts.set(row.q, prev);
    } catch { /* skip malformed line */ }
  }
  return [...counts.values()]
    .map((x) => ({ q: x.q, count: x.count, last: x.last, kinds: [...x.kinds] }))
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}
