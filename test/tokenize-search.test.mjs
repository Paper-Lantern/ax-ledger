import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSynonymMap, expandQueryWithMap, scoreItems, suggestRetry, tokenize, ngrams } from "../src/index.mjs";

test("tokenize splits camelCase, snake_case, kebab-case and strips EN/KO affixes", () => {
  const toks = tokenize("tokenBucketLimiter idempotency_key security-gate caches 속도제한을");
  for (const expected of ["token", "bucket", "limiter", "idempotency", "key", "security", "gate", "cache", "속도제한"]) {
    assert.ok(toks.includes(expected), `missing token "${expected}" in ${toks.join(", ")}`);
  }
  assert.ok(ngrams("무상태 인증").has("무상"));
});

test("buildSynonymMap expands aliases<->aliases and keywords->aliases only (blocks cliques & 1-char ASCII)", () => {
  const syn = buildSynonymMap([
    { aliases: ["Public Publishing", "External Release"], keywords: ["security-gate", "X", "blog"] },
  ]);
  const kwExp = expandQueryWithMap("security-gate", syn);
  assert.ok(kwExp.expanded.has("public") && kwExp.expanded.has("release"), "keyword -> alias works");
  assert.ok(!kwExp.expanded.has("blog"), "keyword <-> keyword clique is blocked");
  assert.ok(!kwExp.expanded.has("x"), "1-char ASCII token is blocked");

  const aliasExp = expandQueryWithMap("Public Publishing", syn);
  assert.ok(aliasExp.expanded.has("external") && aliasExp.expanded.has("release"), "alias <-> alias works");
  assert.ok(!aliasExp.expanded.has("security-gate"), "alias -> keyword reverse expansion is disabled");
});

test("soft coverage multiplier prefers matching more query topic words", () => {
  const res = scoreItems([
    { uid: "c1", kind: "concept", id: "c1", title: "Concept: Atlas", names: ["Atlas"], aliases: ["atlas"], text: "project overview", authority: 2.0 },
    { uid: "c2", kind: "concept", id: "c2", title: "Concept: File Places", names: ["File Places"], aliases: ["build", "file", "location"], text: "build file location guide", authority: 2.0 },
  ], "atlas build file location", { synonymMap: new Map(), limit: 5 });
  assert.equal(res[0].item.id, "c2");
});

test("deprecated and superseded items are hidden in normal search but retained on exact lookup and --include-superseded", () => {
  const items = [
    { uid: "old-adr", kind: "decision", id: "ADR-0001", file: "ADR-0001.md", title: "ADR-0001: Session Cookies", text: "redis session cookie auth", supersededBy: ["ADR-0004"], supersedeMode: "full", authority: 0.35 },
    { uid: "new-adr", kind: "decision", id: "ADR-0004", file: "ADR-0004.md", title: "ADR-0004: Stateless JWT", text: "stateless JWT auth replacing session cookies", supersededBy: [], authority: 1.5 },
    { uid: "old-doc", kind: "doc", id: "legacy.md#L1", file: "legacy.md", title: "legacy.md · Polling", text: "polling loop outbound notifications", statusCanonical: "deprecated", supersededBy: [], authority: 1.0 },
    { uid: "old-c", kind: "concept", id: "legacy-auth", file: "c.json", title: "Concept: Session Cookies (deprecated)", names: ["Session Cookies"], aliases: ["session cookies"], text: "replaced by Stateless JWT", statusCanonical: "deprecated", replacedBy: ["jwt-auth"], authority: 0.5 },
  ];

  const normal = scoreItems(items, "session cookies auth", { limit: 10 });
  assert.ok(!normal.some((r) => r.item.id === "ADR-0001"), "superseded ADR hidden");
  assert.ok(!normal.some((r) => r.item.id === "legacy-auth"), "non-exact deprecated concept hidden");
  assert.equal(normal[0].item.id, "ADR-0004");

  const exact = scoreItems(items, "Session Cookies", { limit: 10 });
  assert.equal(exact[0].item.id, "legacy-auth", "exact lookup retains deprecated tombstone");

  const polling = scoreItems(items, "polling loop outbound", { limit: 10 });
  assert.ok(!polling.some((r) => r.item.file === "legacy.md"), "deprecated doc hidden");

  const hist = scoreItems(items, "session cookies auth", { limit: 10, includeSuperseded: true });
  assert.ok(hist.some((r) => r.item.id === "ADR-0001"), "--include-superseded exposes history");
});

test("suggestRetry finds close concept names", () => {
  const out = suggestRetry("Event Outbx", [{ id: "eo", name: "Event Outbox" }, { id: "rl", name: "Rate Limiter" }]);
  assert.equal(out[0], "Event Outbox");
});

test("expandQueryWithMap discounts multi-token compound aliases relative to single-token aliases", () => {
  const syn = buildSynonymMap([
    { aliases: ["gateway", "zero trust workload edge"], keywords: ["atlas"] },
  ]);
  const exp = expandQueryWithMap("atlas lookup", syn);
  assert.equal(exp.expanded.get("gateway"), 0.62);
  assert.ok(exp.expanded.get("workload") < 0.62, `expected discounted weight < 0.62, got ${exp.expanded.get("workload")}`);
  assert.equal(Number(exp.expanded.get("workload").toFixed(4)), Number((0.62 / Math.sqrt(4)).toFixed(4)));
});

