import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkRepo, expandPeersForHub, formatExternalRefLines, initRepo, isPeerFileAllowed, loadCards, loadManifest, loadOrBuildIndex, mergeWithPeers, readExternalRef, repoSynonymMap, scoreItems, searchPeers } from "../src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WS = path.join(ROOT, "examples", "acme-workspace");

test("acme-workspace passes checkRepo with zero problems and zero warnings", () => {
  for (const name of ["platform-hub", "core-engine", "web-app"]) {
    const res = checkRepo(path.join(WS, name));
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res.problems)}`);
    assert.equal(res.warnings.length, 0, `${name} warnings: ${JSON.stringify(res.warnings)}`);
  }
});

test("2-hop hub federation resolves valid openPath and blocks private kinds canary", () => {
  const webRoot = path.join(WS, "web-app");
  const { manifest } = loadManifest(webRoot);
  const { cards } = loadCards(webRoot, manifest);
  const items = loadOrBuildIndex(webRoot, { manifest, cards, useCache: false });

  const q = "tokenBucketLimiter 429 Retry-After";
  const own = scoreItems(items, q, { synonymMap: repoSynonymMap(cards), limit: 5 })
    .map((r) => ({ ...r, source: manifest.name, repoRoot: webRoot, relFile: r.item.file, openPath: r.item.file }));
  const runs = searchPeers(webRoot, expandPeersForHub(webRoot, manifest.peers), q, { limit: 6, callerRoot: webRoot });
  const merged = mergeWithPeers(manifest.name, own, runs, { limit: 8 });
  assert.equal(merged[0].source, "core-engine");
  for (const r of merged) {
    assert.ok(r.openPath && fs.existsSync(path.resolve(webRoot, r.openPath)), `missing openPath: ${r.openPath}`);
  }

  // Privacy boundary check from platform-hub
  const hubRoot = path.join(WS, "platform-hub");
  const hubMf = loadManifest(hubRoot).manifest;
  const canaryRuns = searchPeers(hubRoot, expandPeersForHub(hubRoot, hubMf.peers), "PRIVATE_BOUNDARY_CANARY_TOKEN", { limit: 5, callerRoot: hubRoot });
  assert.equal(canaryRuns.flatMap((r) => r.results).filter((r) => r.item?.kind === "private" || JSON.stringify(r.item ?? {}).includes("PRIVATE_BOUNDARY_CANARY_TOKEN")).length, 0);
});

test("mergeWithPeers deduplicates identical concepts across hub and direct peer", () => {
  const merged = mergeWithPeers("hub", [
    {
      score: 90, coverage: 1, exactConcept: true, weak: false,
      source: "engine", repoRoot: WS, relFile: "ontology/concepts/engine.json",
      item: { uid: "concept:engine:rate-limiter", kind: "concept", id: "rate-limiter", file: "ontology/concepts/engine.json", title: "Concept: Rate Limiter" },
    },
  ], [{
    name: "engine",
    results: [
      {
        score: 95, coverage: 1, exactConcept: true, weak: false,
        source: "engine", repoRoot: WS, relFile: "ontology/concepts/engine.json",
        item: { uid: "concept:rate-limiter", kind: "concept", id: "rate-limiter", file: "ontology/concepts/engine.json", title: "Concept: Rate Limiter" },
      },
    ],
  }], { limit: 5 });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].item.id, "rate-limiter");
});

test("security: rejects search.cmd/search.env, blocks path escapes, and enforces owner-side privacy before limit", async () => {
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-sec-"));
  const marker = path.join(tmp, "rce-marker");
  try {
    const caller = path.join(tmp, "caller");
    const peer = path.join(tmp, "peer");
    fs.mkdirSync(path.join(caller, "ontology", "concepts"), { recursive: true });
    fs.mkdirSync(path.join(peer, "ontology"), { recursive: true });
    fs.mkdirSync(path.join(peer, "docs"), { recursive: true });
    fs.mkdirSync(path.join(peer, "private-notes"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "outside.md"), "# Outside Secret\n");
    fs.writeFileSync(path.join(peer, "private-notes", "secret.md"), "# Secret\n\nOWNER_PRIVATE_CANARY_XYZ sharedword\n");
    fs.writeFileSync(path.join(peer, "docs", "public.md"), "# Public\n\nsharedword documentation\n");
    fs.writeFileSync(path.join(peer, "ontology", "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["private"],
      search_sources: [
        { kind: "private", dir: "private-notes", recursive: false, authority: 5.0 },
        { kind: "doc", dir: "docs", recursive: false, authority: 1.0 },
      ],
    }));
    fs.writeFileSync(path.join(caller, "ontology", "concepts", "a.json"), JSON.stringify([
      { id: "esc", name: "Esc", meaning: "m", where: ["../../outside.md"] },
    ]));
    fs.writeFileSync(path.join(caller, "ontology", "ax.json"), JSON.stringify({
      name: "caller",
      concepts_dir: "ontology/concepts",
      path_fields: ["where"],
      search_eval: "../outside.md",
      peers: [
        { name: "peer", path: "../peer", search: { cmd: ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(marker)},"pwn")`], env: { FOO: "bar" } } },
      ],
    }));

    const chk = checkRepo(caller);
    const codes = new Set(chk.problems.map((p) => p.code));
    assert.ok(codes.has("UNSAFE_PEER_CMD"), [...codes].join(","));
    assert.ok(codes.has("PATH_OUTSIDE_ROOT"), [...codes].join(","));

    // 1-line peer entry with NO caller-side kinds still blocked by owner private_kinds, and filtered BEFORE limit=1
    const runs = searchPeers(caller, [{ name: "peer", path: "../peer" }], "sharedword OWNER_PRIVATE_CANARY_XYZ", { limit: 1, callerRoot: caller });
    assert.equal(fs.existsSync(marker), false, "search.cmd must never execute");
    assert.equal(runs[0].results.length, 1);
    assert.equal(runs[0].results[0].item.kind, "doc");
    assert.equal(JSON.stringify(runs[0].results[0].item).includes("OWNER_PRIVATE_CANARY_XYZ"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 4 security: private concept cardKind & aliases blocked, peer caches not written, external_refs peer traversal rejected", async () => {
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r4-fed-"));
  try {
    const caller = path.join(tmp, "caller");
    const peer = path.join(tmp, "peer");
    fs.mkdirSync(path.join(caller, "ontology", "concepts"), { recursive: true });
    fs.mkdirSync(path.join(peer, "ontology", "concepts"), { recursive: true });
    fs.mkdirSync(path.join(peer, "docs"), { recursive: true });
    fs.writeFileSync(path.join(peer, "docs", "pub.md"), "# Public\n\nPublic webhook guide.\n");
    fs.writeFileSync(path.join(peer, "ontology", "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["self"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));
    fs.writeFileSync(path.join(peer, "ontology", "concepts", "cards.json"), JSON.stringify([
      { id: "self-secret", name: "Private Diary", aka: ["SECRET_ALIAS_999"], kind: "self", meaning: "Top secret personal note", where: ["docs/pub.md"] },
      { id: "pub-card", name: "Webhook Guide", kind: "arch", meaning: "Public contract", where: ["docs/pub.md"] },
    ]));
    fs.writeFileSync(path.join(caller, "ontology", "ax.json"), JSON.stringify({
      name: "caller",
      peers: [{ name: "peer", path: "../peer", kinds: ["concept", "doc"] }],
    }));
    fs.writeFileSync(path.join(caller, "ontology", "concepts", "c.json"), JSON.stringify([
      { id: "bad-ext", name: "Bad Ext", meaning: "m", external_refs: [{ peer: "../../etc", id: "x", path: "passwd" }] },
    ]));

    const chk = checkRepo(caller);
    assert.ok(chk.problems.some((p) => p.code === "PATH_OUTSIDE_ROOT"));

    const runs = searchPeers(caller, [{ name: "peer", path: "../peer", kinds: ["concept", "doc"] }], "Private Diary SECRET_ALIAS_999 Webhook", { limit: 5, callerRoot: caller });
    const items = runs[0].results.map((r) => r.item);
    assert.equal(items.some((it) => it.id === "self-secret"), false, "private cardKind concept must be blocked");
    assert.ok(items.some((it) => it.id === "pub-card"));
    assert.equal(fs.existsSync(path.join(peer, ".ax-cache")), false, "federation must not write .ax-cache into peer repo");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 5 security: ReDoS glob, glob/init symlink escapes, peer '.' vs 'svc..v2', synonym leaks, 2-hop filters", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r5-sec-"));
  try {
    const outside = path.join(tmp, "outside.md");
    fs.writeFileSync(outside, "---\nstatus: deprecated\n---\n# External Secret\n\nDo not read.\n");

    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    fs.mkdirSync(path.join(repo, "ontology", "concepts"), { recursive: true });
    fs.writeFileSync(path.join(repo, "docs", `${"a".repeat(35)}.txt`), "plain\n");
    fs.symlinkSync(outside, path.join(repo, "docs", "sym-out.md"));
    fs.writeFileSync(path.join(repo, "ontology", "concepts", "core.json"), JSON.stringify([
      { id: "redos-card", name: "ReDoS Card", meaning: "test", where: ["docs/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**.md"] },
      { id: "sym-card", name: "Sym Card", meaning: "test", where: ["docs/sym-*.md"] },
      { id: "dot-peer", name: "Dot Peer", meaning: "test", external_refs: [{ peer: ".", id: "x", path: "outside.md" }] },
      { id: "dotdot-name", name: "DotDot Name", meaning: "test", external_refs: [{ peer: "svc..v2", id: "ok" }] },
    ]));
    fs.writeFileSync(path.join(repo, "ax.json"), JSON.stringify({ name: "sec-repo", concepts_dir: "ontology/concepts" }));

    const t0 = Date.now();
    const chk = checkRepo(repo);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 500, `checkRepo ReDoS too slow: ${elapsed}ms`);
    assert.equal(chk.ok, false);
    assert.ok(chk.problems.some((p) => p.code === "BROKEN_PATH" && p.message.includes("sym-card")), JSON.stringify(chk.problems));
    assert.ok(chk.problems.some((p) => p.code === "PATH_OUTSIDE_ROOT" && p.message.includes('peer "."')), JSON.stringify(chk.problems));
    assert.equal(chk.problems.some((p) => p.message.includes("svc..v2")), false, JSON.stringify(chk.problems));

    // initRepo ignores symlinked external markdown
    const initTarget = path.join(tmp, "init-target");
    fs.mkdirSync(path.join(initTarget, "docs"), { recursive: true });
    fs.symlinkSync(outside, path.join(initTarget, "docs", "link.md"));
    const initRes = initRepo(initTarget);
    assert.equal(initRes.audit.deprecatedDocs, 0);

    // Federated synonym leak tests + 2-hop hub filter propagation
    const caller = path.join(tmp, "caller");
    const hub = path.join(tmp, "hub");
    const leaf = path.join(tmp, "leaf");
    for (const d of [caller, hub, leaf]) {
      fs.mkdirSync(path.join(d, "docs"), { recursive: true });
      fs.mkdirSync(path.join(d, "ontology", "concepts"), { recursive: true });
    }
    fs.writeFileSync(path.join(leaf, "docs", "pub.md"), "# Public Guide\n\nContains pubword reference.\n");
    fs.writeFileSync(path.join(leaf, "ontology", "concepts", "cards.json"), JSON.stringify([
      { id: "pub-card", name: "Public Card", kind: "architecture", meaning: "public pubword", where: ["docs/pub.md"] },
      { id: "exp-excl-card", name: "internalsyn", aka: ["pubword"], kind: "internal", meaning: "excluded by export_kinds", where: ["docs/pub.md"] },
      { id: "no-kind-card", name: "nokindsyn", aka: ["pubword"], meaning: "missing kind", where: ["docs/pub.md"] },
      { id: "draft-card", name: "draftsyn", aka: ["pubword"], kind: "draft", meaning: "excluded by caller", where: ["docs/pub.md"] },
    ]));
    fs.writeFileSync(path.join(leaf, "ax.json"), JSON.stringify({
      name: "leaf",
      export_kinds: ["architecture", "doc"],
      private_kinds: ["private"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));

    // 1. export_kinds excluded card alias must not expand
    assert.equal(searchPeers(caller, [{ name: "leaf", path: "../leaf" }], "internalsyn", { limit: 5, callerRoot: caller })[0].results.length, 0);
    // 2. missing kind card under export_kinds must not expand
    assert.equal(searchPeers(caller, [{ name: "leaf", path: "../leaf" }], "nokindsyn", { limit: 5, callerRoot: caller })[0].results.length, 0);
    // 3. caller exclude_kinds must not expand
    assert.equal(searchPeers(caller, [{ name: "leaf", path: "../leaf", search: { exclude_kinds: ["draft"] } }], "draftsyn", { limit: 5, callerRoot: caller })[0].results.length, 0);
    // 4. private_kinds: ["concept"] blocks all concept aliases
    fs.writeFileSync(path.join(leaf, "ax.json"), JSON.stringify({
      name: "leaf",
      private_kinds: ["concept"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));
    assert.equal(searchPeers(caller, [{ name: "leaf", path: "../leaf" }], "internalsyn", { limit: 5, callerRoot: caller })[0].results.length, 0);

    // 5. 2-hop hub federation propagates caller kinds & exclude_kinds to leaf
    fs.writeFileSync(path.join(leaf, "ax.json"), JSON.stringify({
      name: "leaf",
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));
    fs.writeFileSync(path.join(hub, "ax.json"), JSON.stringify({
      name: "hub",
      peers: [{ name: "leaf", path: "../leaf" }],
    }));
    const hopRuns = searchPeers(
      caller,
      [{ name: "hub", path: "../hub", search: { hub: true, kinds: ["doc"], exclude_kinds: ["draft"] } }],
      "pubword",
      { limit: 10, callerRoot: caller },
    );
    const leafRun = hopRuns.find((r) => r.name === "leaf");
    assert.ok(leafRun && leafRun.results.length >= 1);
    assert.ok(leafRun.results.every((r) => r.item.kind === "doc"), JSON.stringify(leafRun.results));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 6 security: private deprecated card metadata does not leak onto co-referenced public docs; cover_dirs skips escaping symlinks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r6-sec-"));
  try {
    const outside = path.join(tmp, "outside.md");
    fs.writeFileSync(outside, "# Outside\n");

    const caller = path.join(tmp, "caller");
    const peer = path.join(tmp, "peer");
    for (const d of [caller, peer]) {
      fs.mkdirSync(path.join(d, "docs"), { recursive: true });
      fs.mkdirSync(path.join(d, "ontology", "concepts"), { recursive: true });
    }
    fs.writeFileSync(path.join(peer, "docs", "public.md"), "# Public Overview\n\nContains pubtoken for billing.\n");
    fs.symlinkSync(outside, path.join(peer, "docs", "sym-escape.md"));
    fs.writeFileSync(path.join(peer, "ontology", "concepts", "cards.json"), JSON.stringify([
      {
        id: "hidden-dep-card",
        name: "Hidden Deprecated",
        kind: "secret-card",
        status: { value: "deprecated", replaced_by: [], instead: "SECRET_INSTEAD_CANARY_888" },
        meaning: "internal deprecated note",
        where: ["docs/public.md"],
      },
    ]));
    fs.writeFileSync(path.join(peer, "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["secret-card"],
      cover_dirs: ["docs"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));

    const chk = checkRepo(peer);
    assert.equal(chk.warnings.some((w) => w.file.includes("sym-escape.md")), false, JSON.stringify(chk.warnings));

    const runs = searchPeers(caller, [{ name: "peer", path: "../peer" }], "pubtoken", { limit: 5, callerRoot: caller });
    assert.equal(runs[0].warnings.length, 0, JSON.stringify(runs[0].warnings));
    assert.equal(JSON.stringify(runs[0]).includes("SECRET_INSTEAD_CANARY_888"), false);
    assert.ok(runs[0].results.some((r) => r.item.file === "docs/public.md"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 7 security: sibling-only peer containment, opt-in peer manifest, external_refs absent-peer check, top-level exclude_kinds, portable cache", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r7-sec-"));
  try {
    const ws = path.join(tmp, "ws");
    const caller = path.join(ws, "caller");
    const optIn = path.join(ws, "opt-in-peer");
    const noManifest = path.join(ws, "no-manifest-peer");
    const hub = path.join(ws, "hub");
    const nested = path.join(tmp, "deep", "secret-vault");
    const symlinkPeer = path.join(ws, "sym-vault");
    for (const d of [caller, optIn, noManifest, hub, nested]) {
      fs.mkdirSync(path.join(d, "docs"), { recursive: true });
      fs.mkdirSync(path.join(d, "ontology", "concepts"), { recursive: true });
    }
    fs.symlinkSync(nested, symlinkPeer);
    fs.writeFileSync(path.join(nested, "README.md"), "# Secret\n\nOUT_OF_WORKSPACE_SECRET_777\n");
    fs.writeFileSync(path.join(noManifest, "README.md"), "# Unopted\n\nNO_MANIFEST_SECRET_888\n");
    fs.writeFileSync(path.join(optIn, "docs", "pub.md"), "# Public Doc\n\nsharedtopic billing notes\n");
    fs.writeFileSync(path.join(optIn, "ontology", "concepts", "cards.json"), JSON.stringify([
      { id: "int-card", name: "Internal Secret", kind: "internal", meaning: "INTERNAL_CARD_999 sharedtopic", where: ["docs/pub.md"] },
      { id: "pub-card", name: "Public Card", kind: "arch", meaning: "sharedtopic public card", where: ["docs/pub.md"] },
    ]));
    fs.writeFileSync(path.join(optIn, "ax.json"), JSON.stringify({ name: "opt-in-peer", search_sources: [{ kind: "doc", dir: "docs" }] }));
    fs.writeFileSync(path.join(hub, "ax.json"), JSON.stringify({
      name: "hub",
      peers: [{ name: "opt-in-peer", path: "../opt-in-peer", exclude_kinds: ["internal"] }],
    }));

    fs.writeFileSync(path.join(caller, "docs", "local.md"), "# Local\n\nLocal guide.\n");
    fs.writeFileSync(path.join(caller, "ontology", "concepts", "c.json"), JSON.stringify([
      {
        id: "ext-test",
        name: "Ext Test",
        meaning: "m",
        external_refs: [
          { peer: "missing-peer", id: "e1", path: "../../../../etc/passwd" },
          { peer: "missing-peer", id: "e2", path: "/etc/passwd" },
          { peer: "../../etc", id: "e3", path: "README.md" },
        ],
      },
    ]));
    fs.writeFileSync(path.join(caller, "ax.json"), JSON.stringify({
      name: "caller",
      search_sources: [{ kind: "doc", dir: "docs" }],
      peers: [
        { name: "abs-steal", path: nested },
        { name: "deep-steal", path: "../../deep/secret-vault" },
        { name: "sym-steal", path: "../sym-vault" },
        { name: "search-root-steal", search: { root: nested } },
        { name: "../../etc", path: "../opt-in-peer" },
        { name: "no-manifest", path: "../no-manifest-peer" },
        { name: "opt-in-peer", path: "../opt-in-peer", exclude_kinds: ["internal"] },
        { name: "hub", path: "../hub", hub: true },
      ],
    }));

    const chk = checkRepo(caller);
    assert.equal(chk.ok, false);
    const msgs = chk.problems.map((p) => `${p.code}:${p.message}`).join("\n");
    assert.ok(msgs.includes("abs-steal"), msgs);
    assert.ok(msgs.includes("deep-steal"), msgs);
    assert.ok(msgs.includes("sym-steal"), msgs);
    assert.ok(msgs.includes("search-root-steal"), msgs);
    assert.ok(msgs.includes('invalid peer name "../../etc"'), msgs);
    assert.ok(msgs.includes("e1") || msgs.includes("../../../../etc/passwd"), msgs);
    assert.ok(msgs.includes("/etc/passwd"), msgs);
    assert.ok(msgs.includes('peer "../../etc"'), msgs);

    const mf = loadManifest(caller).manifest;
    const runs = searchPeers(caller, mf.peers, "OUT_OF_WORKSPACE_SECRET_777 NO_MANIFEST_SECRET_888 INTERNAL_CARD_999 sharedtopic", { limit: 10, callerRoot: caller });
    const itemDump = JSON.stringify(runs.flatMap((r) => r.results.map((x) => x.item)));
    assert.equal(itemDump.includes("OUT_OF_WORKSPACE_SECRET_777"), false);
    assert.equal(itemDump.includes("NO_MANIFEST_SECRET_888"), false);
    assert.equal(itemDump.includes("INTERNAL_CARD_999"), false);
    assert.equal(runs.find((r) => r.name === "../../etc").results.length, 0);
    assert.ok(itemDump.includes("pub-card"));

    // 2-hop top-level exclude_kinds check
    const hopRuns = searchPeers(caller, [{ name: "hub", path: "../hub", hub: true }], "INTERNAL_CARD_999 sharedtopic", { limit: 10, callerRoot: caller });
    const hopItems = JSON.stringify(hopRuns.flatMap((r) => r.results.map((x) => x.item)));
    assert.equal(hopItems.includes("INTERNAL_CARD_999"), false);
    assert.ok(hopItems.includes("pub-card"));

    // Portable on-disk cache: zero host absolute repoRoot strings on disk, re-hydrated in memory
    const cold = loadOrBuildIndex(caller, { writeCache: true, force: true });
    assert.ok(cold.every((it) => it.repoRoot === fs.realpathSync(caller)));
    const cacheRaw = fs.readFileSync(path.join(caller, ".ax-cache", "index.json"), "utf8");
    assert.equal(cacheRaw.includes('"repoRoot"'), false);
    assert.equal(cacheRaw.includes(fs.realpathSync(caller)), false);
    const warm = loadOrBuildIndex(caller, { writeCache: false, force: false });
    assert.ok(warm.every((it) => it.repoRoot === fs.realpathSync(caller)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.3.0 external_refs.show preview enforces peer privacy, opt-in manifest, containment, and fence-aware headings", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-v030-ext-show-"));
  try {
    const ws = path.join(tmp, "ws");
    const caller = path.join(ws, "caller");
    const peer = path.join(ws, "peer");
    const noManifest = path.join(ws, "unopted");
    const outside = path.join(tmp, "outside.md");
    for (const d of [caller, peer, noManifest]) {
      fs.mkdirSync(path.join(d, "docs", "public"), { recursive: true });
      fs.mkdirSync(path.join(d, "docs", "private"), { recursive: true });
      fs.mkdirSync(path.join(d, "docs", "other"), { recursive: true });
      fs.mkdirSync(path.join(d, "ontology", "concepts"), { recursive: true });
    }
    fs.writeFileSync(outside, "---\nsecret: OUTSIDE_999\n---\n## Leak\n");
    fs.writeFileSync(path.join(peer, "docs", "public", "spec.md"), [
      "---",
      "logline: Guards the gate",
      "status: living",
      "---",
      "",
      "# Gate Spec",
      "",
      "```md",
      "## Fake Fenced Heading",
      "```",
      "",
      "## Behavior",
      "Details here.",
      "",
      "## Edge Cases",
      "More details.",
    ].join("\n"));
    fs.writeFileSync(path.join(peer, "docs", "private", "secret.md"), "---\nsecret: PRIV_CANARY_111\n---\n## Private Sec\n");
    fs.writeFileSync(path.join(peer, "docs", "public", "fm-priv.md"), "---\nprivate: true\nsecret: FM_CANARY_222\n---\n## Hidden\n");
    fs.writeFileSync(path.join(peer, "docs", "other", "unexported.md"), "---\nsecret: NOEXP_CANARY_333\n---\n## Internal\n");
    fs.symlinkSync(outside, path.join(peer, "docs", "public", "sym.md"));
    fs.writeFileSync(path.join(peer, "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["private"],
      export_kinds: ["doc"],
      search_sources: [
        { kind: "doc", dir: "docs/public" },
        { kind: "private", dir: "docs/private" },
        { kind: "internal", dir: "docs/other" },
      ],
    }));
    fs.writeFileSync(path.join(noManifest, "docs", "public", "u.md"), "---\nsecret: UNOPT_CANARY_444\n---\n## U\n");

    const callerManifest = {
      name: "caller",
      peers: [
        { name: "peer", path: "../peer" },
        { name: "unopted", path: "../unopted" },
      ],
    };
    fs.writeFileSync(path.join(caller, "ax.json"), JSON.stringify(callerManifest));
    fs.writeFileSync(path.join(caller, "ontology", "concepts", "cards.json"), JSON.stringify([
      {
        id: "bad-show",
        name: "Bad Show",
        meaning: "m",
        external_refs: [
          { peer: "peer", id: "r1", path: "docs/public/spec.md", show: "yes" },
          { peer: "peer", id: "r2", show: true },
        ],
      },
    ]));

    // checkRepo flags non-boolean show as problem and show:true without path as warning
    const chk = checkRepo(caller);
    assert.equal(chk.ok, false);
    assert.ok(chk.problems.some((p) => p.code === "INVALID_EXTERNAL_REF" && p.message.includes("boolean")));
    assert.ok(chk.warnings.some((w) => w.code === "INVALID_EXTERNAL_REF" && w.message.includes('without a "path"')));

    // Allowed preview with show: true
    const okRef = { peer: "peer", id: "gate-spec", path: "docs/public/spec.md", show: true };
    const preview = readExternalRef(okRef, { root: caller, callerRoot: caller, manifest: callerManifest });
    assert.equal(preview.where, "../peer/docs/public/spec.md");
    assert.deepEqual(preview.head, ["logline: Guards the gate", "status: living"]);
    assert.deepEqual(preview.sections, [
      { line: 12, title: "Behavior" },
      { line: 15, title: "Edge Cases" },
    ]);
    const lines = formatExternalRefLines(okRef, preview).join("\n");
    assert.match(lines, /logline: Guards the gate/);
    assert.match(lines, /Behavior \(L12\)/);
    assert.doesNotMatch(lines, /Fake Fenced Heading/);

    // Opt-in guard: without show: true returns null
    assert.equal(readExternalRef({ peer: "peer", id: "gate-spec", path: "docs/public/spec.md" }, { root: caller, manifest: callerManifest }), null);

    // Privacy / containment blocks
    for (const [ref, canary] of [
      [{ peer: "peer", id: "p", path: "docs/private/secret.md", show: true }, "PRIV_CANARY_111"],
      [{ peer: "peer", id: "f", path: "docs/public/fm-priv.md", show: true }, "FM_CANARY_222"],
      [{ peer: "peer", id: "n", path: "docs/other/unexported.md", show: true }, "NOEXP_CANARY_333"],
      [{ peer: "unopted", id: "u", path: "docs/public/u.md", show: true }, "UNOPT_CANARY_444"],
      [{ peer: "peer", id: "s", path: "docs/public/sym.md", show: true }, "OUTSIDE_999"],
      [{ peer: "peer", id: "t", path: "../../outside.md", show: true }, "OUTSIDE_999"],
    ]) {
      const blocked = readExternalRef(ref, { root: caller, manifest: callerManifest });
      assert.equal(blocked.blocked, true, JSON.stringify({ ref, blocked }));
      assert.equal(JSON.stringify(blocked).includes(canary), false);
    }

    assert.equal(isPeerFileAllowed(peer, "docs/public/spec.md", { name: "peer" }).allowed, true);
    assert.equal(isPeerFileAllowed(peer, "docs/private/secret.md", { name: "peer" }).allowed, false);

    // Missing peer repo & missing file inside present peer
    const absentPeer = readExternalRef({ peer: "not-here", id: "x", path: "docs/a.md", show: true }, { root: caller, manifest: callerManifest });
    assert.deepEqual(absentPeer, { missing: true, repoExists: false, peer: "not-here", path: "docs/a.md" });
    assert.match(formatExternalRefLines({ peer: "not-here", id: "x", path: "docs/a.md" }, absentPeer).join("\n"), /not checked out locally/);

    const absentFile = readExternalRef({ peer: "peer", id: "x", path: "docs/public/nope.md", show: true }, { root: caller, manifest: callerManifest });
    assert.deepEqual(absentFile, { missing: true, repoExists: true, peer: "peer", path: "docs/public/nope.md" });
    assert.match(formatExternalRefLines({ peer: "peer", id: "x", path: "docs/public/nope.md" }, absentFile).join("\n"), /pull latest/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
