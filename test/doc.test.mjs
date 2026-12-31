import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { clipLines, parseDocOutline, pickDocSections, readDoc } from "../src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "ax.mjs");

function runCli(cwd, args) {
  return spawnSync(process.execPath, [BIN, "--root", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, AX_MISS_LOG: "off" },
  });
}

test("parseDocOutline ignores YAML frontmatter comments and fenced code block headings", () => {
  const sample = [
    "---",
    "# frontmatter comment must not become a heading",
    "title: Sample",
    "---",
    "",
    "# Title",
    "",
    "Intro text.",
    "",
    "## Setup",
    "",
    "```bash",
    "# not a heading",
    "## also not a heading",
    "echo hi",
    "```",
    "",
    "### Substep",
    "Do step one.",
    "",
    "## Operations",
    "Run checks.",
  ].join("\n");

  const { lines, sections } = parseDocOutline(sample);
  assert.equal(lines.length, sample.split("\n").length);
  assert.deepEqual(sections.map((s) => `${s.no}:${s.level}:${s.title}:${s.start}-${s.end}`), [
    "1:1:Title:6-22",
    "2:2:Setup:10-20",
    "3:3:Substep:18-20",
    "4:2:Operations:21-22",
  ]);
  assert.ok(sections[1].chars > sections[2].chars);

  const picked = pickDocSections(sections, ["#2", "Substep"]);
  assert.deepEqual(picked.hits.map((s) => s.no), [2]);
  assert.deepEqual(picked.missing, []);

  const clipped = clipLines(lines, 1, 5, 10);
  assert.equal(clipped.text, "---");
  assert.equal(clipped.next, 2);
});

test("readDoc & CLI `ax doc` / `문서`: TOC auto-collapse, section picking, --from pagination, --find, and JSON output", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-doc-cli-"));
  try {
    const docLines = [
      "# Guide",
      "",
      "## Alpha",
      "Line alpha 1",
      "Line alpha 2",
      "Line alpha 3",
      "",
      "### Deep One",
      "Deep detail token_needle_1",
      "",
      "#### Too Deep",
      "Nested very deep",
      "",
      "## Beta",
      "Beta line 1 with token_needle_2",
      "Beta line 2",
      "",
      "## Gamma",
      "Gamma final line",
    ];
    fs.mkdirSync(path.join(tmp, "docs"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "docs", "guide.md"), docLines.join("\n"));
    fs.writeFileSync(path.join(tmp, "docs", "plain.md"), "Line one\nLine two\nNo headings here.\n");

    // Headingless file
    const plain = readDoc(tmp, "docs/plain.md");
    assert.equal(plain.ok, true);
    assert.equal(plain.sectionCount, 0);
    assert.match(plain.text, /0 headings/);

    // TOC mode via Korean alias
    const toc = runCli(tmp, ["문서", "docs/guide.md"]);
    assert.equal(toc.status, 0, toc.stderr);
    assert.match(toc.stdout, /#1 Guide/);
    assert.match(toc.stdout, /#2 Alpha/);
    assert.match(toc.stdout, /#5 Beta/);

    // Auto-collapse when max is tight
    const tightToc = readDoc(tmp, "docs/guide.md", { maxChars: 180 });
    assert.equal(tightToc.ok, true);
    assert.ok(tightToc.collapsedCount > 0, tightToc.text);
    assert.match(tightToc.text, /collapsed/);

    // Section selection by heading text + --max clipping + continuation hint
    const sec = runCli(tmp, ["doc", "docs/guide.md", "Alpha", "--max", "45"]);
    assert.equal(sec.status, 0, sec.stderr);
    assert.match(sec.stdout, /## Alpha/);
    assert.match(sec.stdout, /Continue: ax doc docs\/guide\.md "#2" --from \d+/);

    // Continuation via --from
    const cont = readDoc(tmp, "docs/guide.md", { fromLine: 18, maxChars: 500 });
    assert.equal(cont.ok, true);
    assert.match(cont.text, /## Gamma/);
    assert.match(cont.text, /Gamma final line/);

    // --find / --찾기 grouped by enclosing section
    const found = runCli(tmp, ["doc", "docs/guide.md", "--찾기", "TOKEN_NEEDLE"]);
    assert.equal(found.status, 0, found.stderr);
    assert.match(found.stdout, /#3 Deep One/);
    assert.match(found.stdout, /#5 Beta/);

    // --find with no match exits 1
    const miss = runCli(tmp, ["doc", "docs/guide.md", "--find", "no_such_xyz"]);
    assert.equal(miss.status, 1);

    // --find combined with section selector exits 2
    const badCombo = runCli(tmp, ["doc", "docs/guide.md", "#2", "--find", "alpha"]);
    assert.equal(badCombo.status, 2);

    // Missing section exits 1
    const badSec = runCli(tmp, ["doc", "docs/guide.md", "#99"]);
    assert.equal(badSec.status, 1);
    assert.match(badSec.stdout, /Section not found/);

    // --json output works for TOC, sections, and find
    const tocJson = JSON.parse(runCli(tmp, ["doc", "docs/guide.md", "--json"]).stdout);
    assert.equal(tocJson.mode, "toc");
    assert.equal(tocJson.sectionCount, 6);
    const secJson = JSON.parse(runCli(tmp, ["doc", "docs/guide.md", "#6", "--json"]).stdout);
    assert.equal(secJson.mode, "sections");
    assert.match(secJson.chunks[0].text, /Gamma final line/);
    const findJson = JSON.parse(runCli(tmp, ["doc", "docs/guide.md", "--find", "needle_2", "--json"]).stdout);
    assert.equal(findJson.mode, "find");
    assert.equal(findJson.totalHits, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("readDoc enforces local path containment and peer privacy boundaries", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-doc-sec-"));
  try {
    const ws = path.join(tmp, "ws");
    const caller = path.join(ws, "caller");
    const peer = path.join(ws, "peer");
    const noManifest = path.join(ws, "no-manifest");
    const outside = path.join(tmp, "outside.md");
    for (const d of [caller, peer, noManifest]) {
      fs.mkdirSync(path.join(d, "docs", "private"), { recursive: true });
      fs.mkdirSync(path.join(d, "docs", "public"), { recursive: true });
    }
    fs.writeFileSync(outside, "# Outside\nSECRET_OUTSIDE\n");
    fs.symlinkSync(outside, path.join(caller, "docs", "escape.md"));
    fs.writeFileSync(path.join(peer, "docs", "public", "api.md"), "# Public API\n\n## Endpoints\nGET /health\n");
    fs.writeFileSync(path.join(peer, "docs", "private", "secret.md"), "# Secret\n\nPRIVATE_CANARY_42\n");
    fs.writeFileSync(path.join(peer, "docs", "public", "fm-private.md"), "---\nprivate: true\n---\n# Secret FM\nFM_PRIVATE_99\n");
    fs.writeFileSync(path.join(peer, "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["private"],
      export_kinds: ["doc"],
      search_sources: [
        { kind: "doc", dir: "docs/public" },
        { kind: "private", dir: "docs/private" },
      ],
    }));
    fs.writeFileSync(path.join(noManifest, "docs", "public", "unopted.md"), "# Unopted\nUNOPTED_CANARY\n");
    fs.writeFileSync(path.join(caller, "ax.json"), JSON.stringify({
      name: "caller",
      peers: [
        { name: "peer", path: "../peer" },
        { name: "no-manifest", path: "../no-manifest" },
      ],
    }));

    // Local traversal, absolute path, symlink escape rejected with exit 2
    assert.equal(runCli(caller, ["doc", "../outside.md"]).status, 2);
    assert.equal(runCli(caller, ["doc", outside]).status, 2);
    assert.equal(runCli(caller, ["doc", "docs/escape.md"]).status, 2);

    // Public peer read succeeds
    const pub = runCli(caller, ["doc", "docs/public/api.md", "--peer", "peer", "#2"]);
    assert.equal(pub.status, 0, pub.stderr);
    assert.match(pub.stdout, /GET \/health/);

    // Private peer docs, frontmatter private, unopted peer, unknown peer all blocked without leaking text
    for (const [args, canary] of [
      [["doc", "docs/private/secret.md", "--peer", "peer"], "PRIVATE_CANARY_42"],
      [["doc", "docs/public/fm-private.md", "--peer", "peer"], "FM_PRIVATE_99"],
      [["doc", "docs/public/unopted.md", "--peer", "no-manifest"], "UNOPTED_CANARY"],
      [["doc", "docs/public/api.md", "--peer", "unknown"], "GET /health"],
    ]) {
      const r = runCli(caller, args);
      assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout} ${r.stderr}`);
      assert.equal(`${r.stdout}\n${r.stderr}`.includes(canary), false, canary);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
