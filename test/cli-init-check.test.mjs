import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "ax.mjs");
const run = (cwd, args) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, AX_MISS_LOG: "off" } });

test("CLI conventions: --help and --version exit 0 and unknown flag exits 2", () => {
  assert.equal(run(ROOT, ["--help"]).status, 0);
  const ver = run(ROOT, ["--version"]);
  assert.equal(ver.status, 0, ver.stderr);
  assert.match(ver.stdout, /^ax-ledger v\d+\.\d+\.\d+/);
  assert.equal(run(ROOT, ["-v"]).status, 0);
  assert.equal(run(ROOT, ["--unknown-flag"]).status, 2);
});

test("Zero-config cold start works without ax.json and init is idempotent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ax-zero-"));
  try {
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), "# Sample Service\n\nHandles invoice reconciliation.\n");
    fs.writeFileSync(path.join(dir, "docs", "billing.md"), "# Billing Pipeline\n\n## Retries\n\nExponential backoff retries failed invoices.\n");

    const s = run(dir, ["search", "invoice reconciliation"]);
    assert.equal(s.status, 0, s.stderr);
    assert.match(s.stdout, /README\.md/);

    const b = run(dir, ["brief", "billing retries"]);
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /AX Brief/);

    const init1 = run(dir, ["init", "--name", "sample-svc"]);
    assert.equal(init1.status, 0, init1.stderr);
    assert.match(init1.stdout, /AX_INIT_OK/);
    assert.equal(run(dir, ["check"]).status, 0);
    assert.equal(run(dir, ["eval"]).status, 0);
    assert.match(run(dir, ["init"]).stdout, /AX_INIT_SKIP/);
    assert.match(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), /\.ax-cache\//);

    const mf = JSON.parse(fs.readFileSync(path.join(dir, "ontology", "ax.json"), "utf8"));
    assert.deepEqual(mf.peers, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("check supports SARIF 2.1.0 and markdown; Korean aliases work; eval gates regression", () => {
  const hub = path.join(ROOT, "examples", "acme-workspace", "platform-hub");
  const sarif = JSON.parse(run(hub, ["check", "--format", "sarif"]).stdout);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].results.length, 0);
  assert.match(run(hub, ["점검", "--format", "markdown"]).stdout, /\*\*PASS\*\*/);
  assert.match(run(hub, ["찾기", "무상태 인증"]).stdout, /Stateless JWT Auth/);
  assert.match(run(hub, ["그래프", "--format", "mermaid"]).stdout, /flowchart LR/);

  // Regression gate fails when baseline is unrealistically higher
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-base-"));
  try {
    const fakeBase = path.join(tmp, "base.json");
    fs.writeFileSync(fakeBase, JSON.stringify({ "recall@1": 1.0, "recall@3": 1.0, "recall@5": 1.0, mrr: 1.0, traps: 0 }));
    const pass = run(hub, ["eval", "--baseline", fakeBase, "--fail-on-regression"]);
    assert.equal(pass.status, 0, pass.stdout + pass.stderr);

    const badBase = path.join(tmp, "bad.json");
    fs.writeFileSync(badBase, JSON.stringify({ "recall@1": 1.0, "recall@3": 1.0, "recall@5": 1.0, mrr: 1.0, traps: -1 }));
    const fail = run(hub, ["eval", "--baseline", badBase, "--fail-on-regression"]);
    assert.equal(fail.status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI edge cases: flag-like queries, missing --root exit 2, unknown cmd exit 2, zero-config cache outside repo, non-resurrecting init, lookup ADR, graph JSON filter", () => {
  assert.equal(run(ROOT, ["--root", path.join(os.tmpdir(), "does-not-exist-ax-xyz"), "search", "foo"]).status, 2);
  assert.equal(run(ROOT, ["unknown-cmd"]).status, 2);

  const hub = path.join(ROOT, "examples", "acme-workspace", "platform-hub");
  assert.equal(run(hub, ["lookup", "ADR-0001"]).status, 0);
  const gJson = JSON.parse(run(hub, ["graph", "Stateless JWT Auth", "--format", "json"]).stdout);
  assert.ok(gJson.nodes.length >= 1 && gJson.nodes.length < 20, `expected filtered subgraph, got ${gJson.nodes.length}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-cli-edge-"));
  try {
    fs.mkdirSync(path.join(tmp, "docs", "decisions"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "docs", "tokens.md"), "# Design Tokens\n\nUse `--color-surface` and `--dry-run` safely.\n");
    fs.writeFileSync(path.join(tmp, "docs", "decisions", "ADR-0001-old.md"), "---\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old\n");
    fs.writeFileSync(path.join(tmp, "docs", "decisions", "ADR-0002-new.md"), "# ADR-0002: New\n\n## Status\n\nAccepted.\nSupersedes ADR-0001.\n\nUse active event queue.\n");

    // Flag-like queries do not fail as unknown flags
    const s1 = run(tmp, ["search", "--color-surface"]);
    assert.equal(s1.status, 0, s1.stderr);
    assert.match(s1.stdout, /tokens\.md/);
    const s2 = run(tmp, ["search", "--dry-run"]);
    assert.equal(s2.status, 0, s2.stderr);

    // Zero-config never writes .ax-cache/ inside unconfigured repo
    assert.equal(fs.existsSync(path.join(tmp, ".ax-cache")), false);

    // Non-resurrecting init writes empty core.json and prints Lifecycle Audit
    const init = run(tmp, ["init", "--name", "edge-svc"]);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /Lifecycle Audit|superseded/i);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "ontology", "concepts", "core.json"), "utf8")), []);

    // Explicit --baseline resolves against process.cwd(), not --root
    const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), "ax-cwd-"));
    try {
      fs.writeFileSync(path.join(cwdDir, "base.json"), JSON.stringify({ "recall@1": 0, "recall@3": 0, "recall@5": 0, mrr: 0, traps: 99 }));
      const ev = run(cwdDir, ["--root", tmp, "eval", "--baseline", "base.json", "--fail-on-regression"]);
      assert.equal(ev.status, 0, ev.stdout + ev.stderr);
    } finally {
      fs.rmSync(cwdDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 4 regressions: minimal ax.json, symlinked root, --flag=value, typo rejection, search JSON warnings, SARIF rules/region", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r4-cli-"));
  const linkRoot = path.join(tmp, "link-repo");
  const realRoot = path.join(tmp, "real-repo");
  try {
    fs.mkdirSync(path.join(realRoot, "docs"), { recursive: true });
    fs.writeFileSync(path.join(realRoot, "ax.json"), JSON.stringify({ name: "minimal-ok", brief: { always_include: [{ title: "Esc", file: "../outside.md" }] } }));
    fs.writeFileSync(path.join(realRoot, "docs", "guide.md"), "# Guide\n\nPolling worker queue.\n");
    fs.writeFileSync(path.join(realRoot, "docs", "..leading-dots.md"), "# Dots\n\nLeading dots filename inside root.\n");
    fs.symlinkSync(realRoot, linkRoot);

    // Check catches always_include traversal and emits SARIF driver.rules + region
    const chk = run(linkRoot, ["check", "--format=sarif"]);
    assert.equal(chk.status, 1);
    const sarif = JSON.parse(chk.stdout);
    assert.ok(sarif.runs[0].tool.driver.rules.some((r) => r.id === "ax/PATH_OUTSIDE_ROOT"));
    assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine, 1);

    // Minimal ax.json without ontology/concepts passes cleanly once always_include is clean
    fs.writeFileSync(path.join(realRoot, "ax.json"), JSON.stringify({ name: "minimal-ok" }));
    const okChk = run(linkRoot, ["check"]);
    assert.equal(okChk.status, 0, okChk.stdout + okChk.stderr);

    // --flag=value works and search --json returns object with warnings + results
    const sj = run(linkRoot, ["search", "polling", "--limit=2", "--json"]);
    assert.equal(sj.status, 0, sj.stderr);
    const parsed = JSON.parse(sj.stdout);
    assert.ok(Array.isArray(parsed.warnings));
    assert.ok(Array.isArray(parsed.results) && parsed.results.length >= 1);
    assert.equal(parsed.results[0].item.file, "docs/guide.md");

    // Typoed flag rejected cleanly
    const typo = run(linkRoot, ["search", "polling", "--with-peer"]);
    assert.equal(typo.status, 2);
    assert.match(typo.stderr, /--with-peers/);

    // Korean phrase briefing works on acme-workspace
    const hub = path.join(ROOT, "examples", "acme-workspace", "platform-hub");
    const kr = run(hub, ["브리핑", "이벤트 아웃박스", "--함께"]);
    assert.equal(kr.status, 0, kr.stderr);
    assert.match(kr.stdout, /event-outbox|ADR-0005/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Round 5 CLI & map regressions: empty --root=/--out= exit 2, map --with-eval forwards replacements, SVG backdrop after style copy", async () => {
  const { buildMapPayload, renderHtmlMap } = await import("../src/index.mjs");
  assert.equal(run(ROOT, ["--root=", "check"]).status, 2);
  assert.equal(run(ROOT, ["--root", ROOT, "map", "--out="]).status, 2);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r5-map-"));
  try {
    fs.mkdirSync(path.join(tmp, "docs", "adr"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "ontology", "concepts"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "docs", "adr", "ADR-0001-old.md"), "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old Widget\n\nUses legacywidget.\n");
    fs.writeFileSync(path.join(tmp, "docs", "adr", "ADR-0002-new.md"), "---\nid: ADR-0002\nstatus: Accepted\n---\n# ADR-0002: New Widget\n\nSupersedes ADR-0001. Uses modern widget.\n");
    fs.writeFileSync(path.join(tmp, "ontology", "concepts", "core.json"), "[]\n");
    fs.writeFileSync(path.join(tmp, "ontology", "search_evals.json"), JSON.stringify({
      name: "fwd-eval",
      version: 1,
      cases: [{ id: "e1", q: "legacywidget", expect: ["docs/adr/ADR-0002-new.md"], avoid: ["docs/adr/ADR-0001-old.md"] }],
    }));
    fs.writeFileSync(path.join(tmp, "ax.json"), JSON.stringify({
      name: "map-fwd",
      adr_dirs: ["docs/adr"],
      search_sources: [{ kind: "doc", dir: "docs", recursive: true }],
      search_eval: "ontology/search_evals.json",
    }));

    const payload = buildMapPayload(tmp, { withEval: true });
    assert.equal(payload.eval.axSection["recall@1"], 1, JSON.stringify(payload.eval));
    assert.equal(payload.eval.axSection.traps, 0);

    const html = renderHtmlMap(payload);
    const dstIdx = html.indexOf("const dstEls = [clone,");
    const insertIdx = html.indexOf("clone.insertBefore(backdrop, clone.firstChild);");
    assert.ok(dstIdx > 0 && insertIdx > dstIdx, "backdrop must be inserted after computed-style copy loop");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

