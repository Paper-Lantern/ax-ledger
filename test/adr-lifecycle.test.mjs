import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applySupersedeGraph, buildRepoIndex, checkRepo, findStaleDecisionRefs, findSuppressedAndForward, formatEvalTable, isArchivePath, KO_SUFFIX_RE, loadManifest, loadOrBuildIndex, parseAdrFile, parseDecisionTable, parseFrontMatter, parseMarkdownSections } from "../src/index.mjs";

function makeTemp(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ax-adr-"));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

test("parseAdrFile and applySupersedeGraph link bidirectional supersede edges and detect cycles", () => {
  const root = makeTemp({
    "docs/adr/ADR-0001.md": "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old\n",
    "docs/adr/ADR-0002.md": "# ADR-0002: New\n\n## Status\n\nAccepted. Supersedes ADR-0001.\n",
    "docs/adr/ADR-0003.md": "---\nstatus: Deprecated\n---\n# ADR-0003: Retired\n",
  });
  try {
    const d1 = parseAdrFile(path.join(root, "docs/adr/ADR-0001.md"), "docs/adr/ADR-0001.md");
    const d2 = parseAdrFile(path.join(root, "docs/adr/ADR-0002.md"), "docs/adr/ADR-0002.md");
    const d3 = parseAdrFile(path.join(root, "docs/adr/ADR-0003.md"), "docs/adr/ADR-0003.md");
    const g = applySupersedeGraph([d1, d2, d3]);
    assert.deepEqual(d1.supersededBy, ["ADR-0002"]);
    assert.equal(d1.statusCanonical, "superseded");
    assert.deepEqual(d2.supersedes, ["ADR-0001"]);
    assert.equal(d3.statusCanonical, "deprecated");
    assert.equal(g.dangling.length, 0);
    assert.equal(g.cycles.length, 0);

    // Cycle detection
    const cyc = applySupersedeGraph([
      { id: "ADR-0010", file: "a.md", supersedes: [], supersededBy: ["ADR-0011"] },
      { id: "ADR-0011", file: "b.md", supersedes: [], supersededBy: ["ADR-0010"] },
    ]);
    assert.equal(cyc.cycles.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parseMarkdownSections propagates frontmatter deprecated status", () => {
  const root = makeTemp({
    "docs/old.md": "---\nstatus: Deprecated\n---\n# Old\n\n## Notes\n\nDo not use.\n",
  });
  try {
    const secs = parseMarkdownSections(path.join(root, "docs/old.md"), "docs/old.md", "doc");
    assert.ok(secs.length > 0);
    assert.ok(secs.every((s) => s.statusCanonical === "deprecated"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parseDecisionTable parses active and superseded decision rows", () => {
  const root = makeTemp({
    "decisions.md": "| ID | Decision | Status |\n|---|---|---|\n| D-1 | Use cookies | Superseded by D-2 |\n| D-2 | Use JWT | Accepted |\n",
  });
  try {
    const rows = parseDecisionTable(path.join(root, "decisions.md"), "decisions.md");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].statusCanonical, "superseded");
    assert.deepEqual(rows[0].supersededBy, ["D-2"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("checkRepo rejects deprecated concepts without replacement, deprecated chains, and active under deprecated parent", () => {
  const root = makeTemp({
    "docs/a.md": "# A\n",
    "ontology/ax.json": JSON.stringify({ name: "t", concepts_dir: "ontology/concepts", path_fields: ["where"], require_path: true }),
    "ontology/concepts/c.json": JSON.stringify([
      { id: "old-no-repl", name: "Old No Repl", meaning: "m", status: "deprecated", where: ["docs/a.md"] },
      { id: "old-chain", name: "Old Chain", meaning: "m", status: { value: "deprecated", replaced_by: ["old-no-repl"] }, where: ["docs/a.md"] },
      { id: "child-active", name: "Child Active", meaning: "m", status: "active", part_of: "old-no-repl", where: ["docs/a.md"] },
    ]),
  });
  try {
    const res = checkRepo(root);
    assert.equal(res.ok, false);
    const codes = new Set(res.problems.map((p) => p.code));
    assert.ok(codes.has("MISSING_REPLACEMENT"), [...codes].join(","));
    assert.ok(codes.has("DEPRECATED_CHAIN"), [...codes].join(","));
    assert.ok(codes.has("ACTIVE_UNDER_DEPRECATED"), [...codes].join(","));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("upstream compatibility: partLabel, formatEvalTable labels, and KO_SUFFIX_RE export", () => {
  const root = makeTemp({
    "docs/long.md": `# Doc\n\n## Section\n\n${"가".repeat(300)}\n\n${"나".repeat(300)}\n`,
  });
  try {
    const defaultSplit = parseMarkdownSections(path.join(root, "docs/long.md"), "docs/long.md", "doc", 1.0, { maxChars: 400 });
    assert.ok(defaultSplit.some((c) => c.title.includes("(part 2)")));
    const koSplit = parseMarkdownSections(path.join(root, "docs/long.md"), "docs/long.md", "doc", 1.0, { maxChars: 400, partLabel: "이어서" });
    assert.ok(koSplit.some((c) => c.title.includes("(이어서 2)")));

    const tbl = formatEvalTable({ ax: { "recall@1": 1, "recall@3": 1, "recall@5": 1, mrr: 1, traps: 0 } }, { labels: { method: "방식", traps: "함정" } });
    assert.match(tbl, /^\| 방식 \| R@1 \| R@3 \| R@5 \| MRR \| 함정 \|/);
    assert.ok(KO_SUFFIX_RE instanceof RegExp);
    assert.equal("저장소에서".replace(KO_SUFFIX_RE, ""), "저장소");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parser hardening: multi-line Status, YAML block lists, code fences, unclosed frontmatter, Setext, trailing ATX #", () => {
  const unclosed = parseFrontMatter("---\nstatus: deprecated\n# Missing closer\nBody text");
  assert.deepEqual(unclosed.meta, {});
  assert.match(unclosed.body, /status: deprecated/);

  const root = makeTemp({
    "docs/adr/ADR-0010-old.md": "---\nstatus: deprecated\naliases:\n  - legacy-sig\n  - old-hmac\nreplaced_by:\n  - ADR-0011-new.md\n---\n# ADR-0010: Legacy Header ###\n\nSigns requests with X-Chronicle-Sig.\n",
    "docs/adr/ADR-0011-new.md": "ADR-0011: New Signature\n=======================\n\nIntro summary.\n\n## Status\n\nAccepted.\nSupersedes ADR-0010.\n\n```bash\n# This is a comment, not a heading\necho ok\n```\n\nUse X-Signature-V2.\n",
  });
  try {
    const oldAdr = parseAdrFile(path.join(root, "docs/adr/ADR-0010-old.md"), "docs/adr/ADR-0010-old.md");
    assert.equal(oldAdr.statusCanonical, "superseded");
    assert.deepEqual(oldAdr.supersededBy, ["ADR-0011"]);

    const newAdr = parseAdrFile(path.join(root, "docs/adr/ADR-0011-new.md"), "docs/adr/ADR-0011-new.md");
    assert.deepEqual(newAdr.supersedes, ["ADR-0010"]);

    const secs = parseMarkdownSections(path.join(root, "docs/adr/ADR-0011-new.md"), "docs/adr/ADR-0011-new.md", "doc");
    assert.equal(secs.some((s) => s.title.includes("This is a comment")), false);
    assert.ok(secs.some((s) => s.title.includes("ADR-0011: New Signature")));

    const oldSecs = parseMarkdownSections(path.join(root, "docs/adr/ADR-0010-old.md"), "docs/adr/ADR-0010-old.md", "doc");
    assert.ok(oldSecs[0].title.endsWith("ADR-0010: Legacy Header"), oldSecs[0].title);
    assert.ok(oldSecs[0].aliases.includes("legacy-sig"));

    // 0-card replacement auto-forwarding
    const { manifest } = loadManifest(root);
    const items = loadOrBuildIndex(root, { manifest, cards: [], useCache: false });
    const sf = findSuppressedAndForward(items, "X-Chronicle-Sig");
    assert.ok(sf.warnings.length >= 1);
    assert.ok(sf.forwarded.some((r) => String(r.item.file).includes("ADR-0011-new.md")), JSON.stringify(sf.forwarded.map((x) => x.item.file)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("checkRepo flags ACTIVE_CARD_ON_RETIRED_DOC and allows instead-only deprecated card", () => {
  const root = makeTemp({
    "docs/retired.md": "---\nstatus: deprecated\n---\n# Retired Doc\n",
    "docs/active.md": "# Active Doc\n",
    "ontology/ax.json": JSON.stringify({ name: "t", concepts_dir: "ontology/concepts", path_fields: ["where"], require_path: true }),
    "ontology/concepts/c.json": JSON.stringify([
      { id: "bad-active", name: "Bad Active", meaning: "m", status: "active", where: ["docs/retired.md"] },
      { id: "ok-instead", name: "OK Instead", meaning: "m", status: { value: "deprecated", instead: "No longer needed." }, where: ["docs/active.md"] },
    ]),
  });
  try {
    const res = checkRepo(root);
    const codes = res.problems.map((p) => p.code);
    assert.ok(codes.includes("ACTIVE_CARD_ON_RETIRED_DOC"), codes.join(","));
    assert.equal(codes.includes("MISSING_REPLACEMENT"), false, codes.join(","));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Round 4 search/lifecycle: polling stemming, hyphenated filler queries, multi-hop ADR forwarding, grepSearcher decision docs", async () => {
  const { tokenize, scoreItems, mergeForwarded, grepSearcher } = await import("../src/index.mjs");
  assert.ok(tokenize("polling").includes("poll"));
  assert.equal(tokenize("polling").includes("pol"), false);
  assert.ok(tokenize("missing").includes("miss"));
  assert.ok(tokenize("stopped").includes("stop"));

  const root = makeTemp({
    "docs/policy.md": "# Security Policy\n\nFollow the company policy.\n",
    "docs/adr/ADR-0001-v1.md": "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Legacy Polling Token\n\nUses legacy-poll-token.\n",
    "docs/adr/ADR-0002-v2.md": "---\nid: ADR-0002\nstatus: Superseded by ADR-0003\n---\n# ADR-0002: Intermediate Token\n\nSupersedes ADR-0001.\n",
    "docs/adr/ADR-0003-v3.md": "---\nid: ADR-0003\nstatus: Accepted\n---\n# ADR-0003: Final Push Channel\n\nSupersedes ADR-0002. Replaces prior schemes with SSE push.\n",
  });
  try {
    const { manifest } = loadManifest(root);
    const items = loadOrBuildIndex(root, { manifest, cards: [], useCache: false });

    // Hyphenated filler queries do not match unrelated docs
    assert.equal(scoreItems(items, "with-banana").length, 0);
    assert.equal(scoreItems(items, "no-cache").length, 0);
    assert.equal(scoreItems(items, "polling").some((r) => r.item.file.includes("policy.md")), false);

    // Multi-hop ADR-0001 -> ADR-0002 -> ADR-0003 forwards to terminal active ADR-0003 with 1 warning per superseded file
    const sf = findSuppressedAndForward(items, "legacy-poll-token");
    assert.equal(sf.warnings.length, 1, JSON.stringify(sf.warnings));
    assert.ok(sf.forwarded.some((f) => f.item.id === "ADR-0003" || String(f.item.file).includes("ADR-0003")));
    const merged = mergeForwarded([], sf.forwarded, { limit: 5 });
    assert.ok(merged.some((m) => String(m.item.file).includes("ADR-0003")));

    // Partial hyphenated query X-Request-Nonce should not falsely trigger deprecation warning on ADR-0001
    assert.equal(findSuppressedAndForward(items, "X-Polling-Nonce").warnings.length, 0);

    // grepSearcher indexes decision-only Markdown files not already in nonDecisionFiles
    const gs = grepSearcher([
      { uid: "d1", kind: "decision", file: "decisions/release.md", title: "d1", text: "canary gate enabled" },
      { uid: "doc1", kind: "doc", file: "docs/other.md", title: "Other", text: "unrelated" },
    ]);
    const gHits = gs("canary gate");
    assert.equal(gHits.length, 1);
    assert.equal(gHits[0].file, "decisions/release.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Round 5 regressions: hyphenated filler isolation, polling vs Policy Engine, jwt ranking, canonical ADR warnings", async () => {
  const { scoreItems } = await import("../src/index.mjs");
  const root = makeTemp({
    "docs/cache.md": "# In-Memory Store\n\nFast in-memory key value store.\n\n## No-Cache Headers\n\nReturn Cache-Control: no-cache on private endpoints.\n\n## Unrelated Fruit\n\nWe serve apples in bowls with no sugar.\n\n## Policy Engine\n\nPolicy evaluation runs in strict mode.\n",
    "docs/distractors.md": "# Memory Profiling\n\nProfile memory usage in production containers.\n\n## Banana Stand\n\nAlways money in the banana stand with fresh fruit.\n",
    "docs/adr/ADR-0001-jwt.md": "---\nid: ADR-0001\nstatus: Accepted\n---\n# ADR-0001: Use JWT\n\n## Status\n\nAccepted.\n\n## Decision\n\nUse stateless JWT tokens for API requests.\n",
    "docs/adr/ADR-0011-xml.md": "---\nid: ADR-0011\nstatus: Superseded by ADR-0012\n---\n# ADR-0011: XML RPC\n\n## Decision\n\nUse XML for internal service communication.\n",
    "docs/adr/ADR-0012-rest.md": "---\nid: ADR-0012\nstatus: Superseded by ADR-0013\n---\n# ADR-0012: REST JSON\n\nSupersedes ADR-0011.\n\n## Decision\n\nUse REST JSON for internal service communication.\n",
    "docs/adr/ADR-0013-grpc.md": "---\nid: ADR-0013\nstatus: Accepted\n---\n# ADR-0013: gRPC\n\nSupersedes ADR-0012.\n\n## Decision\n\nUse gRPC for internal service communication.\n",
  });
  try {
    const { manifest } = loadManifest(root);
    const items = loadOrBuildIndex(root, { manifest, cards: [], useCache: false });

    const nc = scoreItems(items, "no-cache", { limit: 10 });
    assert.equal(nc.length, 1, JSON.stringify(nc.map((r) => r.item.title)));
    assert.match(nc[0].item.title, /No-Cache Headers/);
    assert.equal(nc[0].weak, false);

    const im = scoreItems(items, "in-memory", { limit: 10 });
    assert.match(im[0].item.title, /In-Memory Store/);
    assert.equal(im[0].weak, false);
    assert.equal(im.some((r) => /Policy Engine|Unrelated Fruit/.test(r.item.title)), false);
    const memProf = im.find((r) => r.item.title.includes("Memory Profiling"));
    assert.ok(memProf);
    assert.equal(memProf.weak, true);

    const wb = scoreItems(items, "with-banana", { limit: 10 });
    assert.equal(wb.some((r) => r.item.title.includes("Unrelated Fruit")), false);
    const banana = wb.find((r) => r.item.title.includes("Banana Stand"));
    assert.ok(banana);
    assert.equal(banana.weak, true);

    const poll = scoreItems(items, "polling", { limit: 10 });
    assert.equal(poll.some((r) => r.item.title.includes("Policy Engine")), false);

    const jwt = scoreItems(items, "jwt", { limit: 5 });
    assert.equal(jwt[0].item.kind, "decision");
    assert.equal(jwt[0].item.id, "ADR-0001");
    const statusIdx = jwt.findIndex((r) => r.item.title.includes("· Status"));
    const decIdx = jwt.findIndex((r) => r.item.title.includes("· Decision"));
    assert.ok(decIdx >= 0 && (statusIdx === -1 || decIdx < statusIdx), JSON.stringify(jwt.map((r) => r.item.title)));

    const sf = findSuppressedAndForward(items, "internal service communication");
    assert.equal(sf.warnings.length, 2, JSON.stringify(sf.warnings));
    for (const w of sf.warnings) {
      assert.equal(w.text.includes("· Decision"), false, w.text);
      assert.match(w.text, /^ADR-001[12]: .+ → superseded by ADR-0013$/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Round 6 regressions: filename-tag isolation on non-compound queries, jwt ADR ranking without H1 token, self-supersede cycle", async () => {
  const { scoreItems } = await import("../src/index.mjs");
  const root = makeTemp({
    "docs/cache.md": "# In-Memory Store\n\nFast in-memory key value store.\n\n## No-Cache Headers\n\nReturn Cache-Control: no-cache on private endpoints.\n\n## Unrelated Fruit\n\nWe serve apples in bowls with no sugar.\n\n## Policy Engine\n\nPolicy evaluation runs in strict mode.\n",
    "docs/adr/ADR-0001-jwt.md": "---\nid: ADR-0001\nstatus: Accepted\n---\n# ADR-0001: Stateless Auth Tokens\n\n## Status\n\nAccepted.\n\n## Decision\n\nUse stateless JWT signed with EdDSA for API requests.\n",
    "docs/adr/ADR-0099-self.md": "---\nid: ADR-0099\nstatus: Superseded by ADR-0099\n---\n# ADR-0099: Self Loop\n\n## Decision\n\nPoints to itself.\n",
  });
  try {
    const { manifest } = loadManifest(root);
    const items = loadOrBuildIndex(root, { manifest, cards: [], useCache: false });

    for (const q of ["cache", "-cache"]) {
      const res = scoreItems(items, q, { limit: 10 });
      assert.equal(res.some((r) => /Unrelated Fruit|Policy Engine/.test(r.item.title)), false, `${q}: ${JSON.stringify(res.map((r) => r.item.title))}`);
    }

    const jwt = scoreItems(items, "jwt", { limit: 5 });
    assert.equal(jwt[0].item.kind, "decision", JSON.stringify(jwt.map((r) => `${r.item.kind}:${r.item.title}:${r.score}`)));
    assert.equal(jwt[0].item.id, "ADR-0001");
    assert.equal(jwt.some((r) => r.item.title.includes("· Status")), false, JSON.stringify(jwt.map((r) => r.item.title)));

    const chk = checkRepo(root);
    assert.equal(chk.ok, false);
    assert.ok(chk.problems.some((p) => p.code === "SUPERSEDE_CYCLE" && p.message.includes("ADR-0099")), JSON.stringify(chk.problems));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Round 7 regressions: querying active replacement directly emits zero spurious warnings and no forwardedFrom", async () => {
  const { scoreItems, mergeForwarded, loadCards } = await import("../src/index.mjs");
  const root = makeTemp({
    "docs/adr/ADR-0001-legacy.md": "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Legacy Cron\n\n## Decision\n\nRun nightly cron polling.\n",
    "docs/adr/ADR-0002-mid.md": "---\nid: ADR-0002\nstatus: Superseded by ADR-0003\n---\n# ADR-0002: Batch Queue\n\n## Decision\n\nUse batch queue workers.\n",
    "docs/adr/ADR-0003-outbox.md": "---\nid: ADR-0003\nstatus: Accepted\n---\n# ADR-0003: Async Outbox\n\n## Decision\n\nPublish webhook events via transactional outbox.\n",
    "ontology/concepts/core.json": JSON.stringify([
      {
        id: "legacy-cron",
        name: "Legacy Cron Polling",
        status: { value: "deprecated", replaced_by: ["payment-webhooks"], instead: "Use payment-webhooks (ADR-0003)." },
        meaning: "Old cron polling settlement.",
        where: ["docs/adr/ADR-0001-legacy.md"],
      },
      {
        id: "payment-webhooks",
        name: "Payment Webhooks",
        meaning: "Active transactional outbox webhooks.",
        where: ["docs/adr/ADR-0003-outbox.md"],
      },
    ]),
    "ax.json": JSON.stringify({
      name: "dedup-repo",
      concepts_dir: "ontology/concepts",
      adr_dirs: ["docs/adr"],
      search_sources: [{ kind: "adr", dir: "docs/adr" }],
    }),
  });
  try {
    const { manifest } = loadManifest(root);
    const { cards } = loadCards(root, manifest);
    const items = loadOrBuildIndex(root, { manifest, cards, useCache: false });

    for (const q of ["ADR-0003", "payment-webhooks"]) {
      const own = scoreItems(items, q, { limit: 5 });
      const { warnings, forwarded } = findSuppressedAndForward(items, q, { limit: 3 });
      assert.equal(warnings.length, 0, `${q}: unexpected warnings ${JSON.stringify(warnings)}`);
      assert.equal(forwarded.length, 0, `${q}: unexpected forwarded ${JSON.stringify(forwarded)}`);
      const merged = mergeForwarded(own, forwarded, { limit: 5 });
      assert.equal(merged.some((r) => Boolean(r.forwardedFrom)), false, `${q}: unexpected forwardedFrom`);
    }

    // Historical query MUST still warn and forward transitively to ADR-0003
    const hist = findSuppressedAndForward(items, "nightly cron polling", { limit: 3 });
    assert.ok(hist.warnings.length >= 1);
    assert.ok(hist.forwarded.some((f) => f.item.id === "ADR-0003" || f.item.id === "payment-webhooks"), JSON.stringify(hist));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.2.0 stale-decision detection, range warnings, and false-positive guards", async () => {
  const { findStaleDecisionRefs, findDecisionRanges } = await import("../src/index.mjs");
  const retired = [
    { id: "ADR-0001", statusCanonical: "superseded", supersededBy: ["ADR-0002"], replacedByFiles: ["docs/adr/ADR-0002.md"], file: "docs/adr/ADR-0001.md" },
    { id: "ADR-0003", statusCanonical: "superseded", supersedeMode: "partial", supersededBy: ["ADR-0004"], file: "docs/adr/ADR-0003.md" },
    { id: "g18", statusCanonical: "deprecated", supersededBy: ["g27"], file: "docs/decisions.md" },
  ];

  // Active doc citing ADR-0001 is flagged
  const hit = findStaleDecisionRefs("---\ntitle: Legacy Guide\nstatus: living\n---\n# Guide\nBased on ADR-0001.\n", retired, { relPath: "docs/legacy.md" });
  assert.deepEqual(hit.map((h) => h.id), ["ADR-0001"]);
  assert.deepEqual(hit[0].replacements, ["ADR-0002", "docs/adr/ADR-0002.md"]);

  // Supersession phrasing (EN + KO) is skipped
  assert.deepEqual(findStaleDecisionRefs("# New Guide\nSupersedes ADR-0001. 이전 g18 방식.\n", retired, { relPath: "docs/new.md" }), []);
  assert.deepEqual(findStaleDecisionRefs("# 새 문서\n뒤집음: g18.\n", retired, { relPath: "docs/new2.md" }), []);

  // Replacement file listed in replacedByFiles is skipped
  assert.deepEqual(findStaleDecisionRefs("# Active Spec\nMentions ADR-0001 for context.\n", retired, { relPath: "docs/adr/ADR-0002.md" }), []);

  // Archived doc and partial supersession are skipped
  assert.deepEqual(findStaleDecisionRefs("---\nstatus: archive\n---\n# Old\nBased on ADR-0001.\n", retired, { relPath: "docs/old.md" }), []);
  assert.deepEqual(findStaleDecisionRefs("# Partial\nUses ADR-0003.\n", retired, { relPath: "docs/part.md" }), []);

  // Range detection
  assert.deepEqual(findDecisionRanges("Replaces ADR-001..ADR-005 and g20~g25"), ["ADR-001..ADR-005", "g20~g25"]);

  // checkRepo emits non-blocking STALE_DOC_CITES_RETIRED_DECISION and UNLINKED_DECISION_RANGE
  const root = makeTemp({
    "docs/adr/ADR-0001.md": "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old\n",
    "docs/adr/ADR-0002.md": "---\nid: ADR-0002\nstatus: Accepted\n---\n# ADR-0002: New\nSupersedes ADR-0001. Also replaces ADR-0010..ADR-0012.\n",
    "docs/stale-guide.md": "---\ntitle: Stale Guide\nstatus: living\n---\n# Stale Guide\n\nFollows ADR-0001 strictly.\n",
    "ax.json": JSON.stringify({
      name: "drift-test",
      adr_dirs: ["docs/adr"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }),
  });
  try {
    const res = checkRepo(root);
    assert.equal(res.ok, true, JSON.stringify(res.problems));
    const warnCodes = res.warnings.map((w) => w.code);
    assert.ok(warnCodes.includes("STALE_DOC_CITES_RETIRED_DECISION"), warnCodes.join(","));
    assert.ok(warnCodes.includes("UNLINKED_DECISION_RANGE"), warnCodes.join(","));
    const staleWarn = res.warnings.find((w) => w.code === "STALE_DOC_CITES_RETIRED_DECISION");
    assert.equal(staleWarn.file, "docs/stale-guide.md");
    assert.equal(staleWarn.decision, "ADR-0001");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.2.0 checkRepo changedBase scopes downstream stale docs and rejects unsafe refs", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = makeTemp({
    "docs/adr/ADR-0001.md": "---\nid: ADR-0001\nstatus: Accepted\n---\n# ADR-0001: Cookies\n",
    "docs/guide.md": "---\ntitle: Auth Guide\nstatus: living\n---\n# Auth Guide\nFollows ADR-0001.\n",
    "docs/unrelated.md": "# Unrelated\n",
    "ontology/concepts/c.json": JSON.stringify([{ id: "broken-untouched", name: "Broken Untouched", meaning: "m", where: ["docs/missing.md"] }]),
    "ax.json": JSON.stringify({
      name: "diff-repo",
      concepts_dir: "ontology/concepts",
      adr_dirs: ["docs/adr"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }),
  });
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Tester");
    git("add", ".");
    git("commit", "-qm", "base");

    // Add superseding ADR without touching docs/guide.md or broken-untouched card
    fs.writeFileSync(path.join(root, "docs/adr/ADR-0002.md"), "---\nid: ADR-0002\nstatus: Accepted\n---\n# ADR-0002: JWT\n\n## Status\nAccepted. Supersedes ADR-0001.\n");
    git("add", ".");
    git("commit", "-qm", "supersede");

    // Full check sees pre-existing broken card + downstream stale doc warning
    const full = checkRepo(root);
    assert.equal(full.ok, false);
    assert.ok(full.problems.some((p) => p.code === "BROKEN_PATH"));
    assert.ok(full.warnings.some((w) => w.code === "STALE_DOC_CITES_RETIRED_DECISION" && w.file === "docs/guide.md"));

    // Diff-scoped check sees ONLY downstream stale doc warning, NOT untouched broken card
    const scoped = checkRepo(root, { changedBase: "HEAD~1" });
    assert.equal(scoped.ok, true, JSON.stringify(scoped.problems));
    assert.equal(scoped.problems.length, 0);
    assert.ok(scoped.warnings.some((w) => w.code === "STALE_DOC_CITES_RETIRED_DECISION" && w.file === "docs/guide.md"));
    assert.equal(scoped.changed.totalProblems, 1);

    // Unsafe flag-like changedBase rejected
    const bad = checkRepo(root, { changedBase: "--exec=id" });
    assert.equal(bad.ok, false);
    assert.equal(bad.problems[0].code, "INVALID_CHANGED_BASE");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.3.0 archive folders suppress stale-decision warnings without frontmatter", () => {
  assert.equal(isArchivePath("docs/_archive/old.md"), true);
  assert.equal(isArchivePath("docs/archive/legacy.md"), true);
  assert.equal(isArchivePath("archived/notes.md"), true);
  assert.equal(isArchivePath("docs/guide.md"), false);
  assert.equal(isArchivePath("docs/archiving-plan.md"), false);

  const root = makeTemp({
    "docs/adr/ADR-0001.md": "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old\n",
    "docs/adr/ADR-0002.md": "---\nid: ADR-0002\nstatus: Accepted\n---\n# ADR-0002: New\nSupersedes ADR-0001.\n",
    "docs/guide.md": "# Active Guide\n\nFollows ADR-0001 strictly.\n",
    "docs/_archive/old.md": "# Old Draft\n\nFollows ADR-0001.\n",
    "docs/archive/legacy.md": "# Legacy Spec\n\nFollows ADR-0001.\n",
    "archived/notes.md": "# Archived Notes\n\nFollows ADR-0001.\n",
    "ax.json": JSON.stringify({
      name: "archive-test",
      adr_dirs: ["docs/adr"],
      search_sources: [
        { kind: "doc", dir: "docs" },
        { kind: "doc", dir: "archived" },
      ],
    }),
  });
  try {
    const retired = [{ id: "ADR-0001", statusCanonical: "superseded", supersededBy: ["ADR-0002"], file: "docs/adr/ADR-0001.md" }];
    assert.equal(findStaleDecisionRefs("Follows ADR-0001.\n", retired, { relPath: "docs/guide.md" }).length, 1);
    assert.deepEqual(findStaleDecisionRefs("Follows ADR-0001.\n", retired, { relPath: "docs/_archive/old.md" }), []);
    assert.deepEqual(findStaleDecisionRefs("Follows ADR-0001.\n", retired, { relPath: "docs/archive/legacy.md" }), []);
    assert.deepEqual(findStaleDecisionRefs("Follows ADR-0001.\n", retired, { relPath: "archived/notes.md" }), []);

    const idx = buildRepoIndex(root);
    const activeItems = idx.filter((it) => it.file === "docs/guide.md");
    assert.ok(activeItems.some((it) => (it.staleDecisionRefs ?? []).some((r) => r.id === "ADR-0001")));
    for (const archFile of ["docs/_archive/old.md", "docs/archive/legacy.md", "archived/notes.md"]) {
      const archItems = idx.filter((it) => it.file === archFile);
      assert.ok(archItems.length > 0, `expected indexed items for ${archFile}`);
      assert.ok(archItems.every((it) => !(it.staleDecisionRefs?.length)), `unexpected stale warning for ${archFile}`);
    }

    const chk = checkRepo(root);
    const staleFiles = chk.warnings.filter((w) => w.code === "STALE_DOC_CITES_RETIRED_DECISION").map((w) => w.file);
    assert.deepEqual(staleFiles, ["docs/guide.md"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});





