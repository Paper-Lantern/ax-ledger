#!/usr/bin/env node
// Verifies the npm tarball contents, subpath ESM imports, and unpacked CLI execution in an isolated temp dir.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(os.tmpdir(), "ax-pack-"));

try {
  const packRes = spawnSync("npm", ["pack", "--pack-destination", tmp, "--silent"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(packRes.status, 0, `npm pack failed: ${packRes.stderr}\n${packRes.stdout}`);
  const tgzName = packRes.stdout.trim().split(/\r?\n/).pop();
  assert.ok(tgzName && tgzName.endsWith(".tgz"), `unexpected tarball name: ${tgzName}`);
  const tgzPath = path.join(tmp, tgzName);
  const bytes = statSync(tgzPath).size;

  const tarList = spawnSync("tar", ["-tzf", tgzPath], { encoding: "utf8" });
  assert.equal(tarList.status, 0, tarList.stderr);
  const entries = tarList.stdout.trim().split(/\r?\n/).filter(Boolean);

  const required = [
    "package/bin/ax.mjs",
    "package/src/index.mjs",
    "package/action.yml",
    "package/skills/ax-ledger/SKILL.md",
    "package/skills/ax-ledger-care/SKILL.md",
    "package/.claude-plugin/plugin.json",
    "package/README.md",
    "package/LICENSE",
  ];
  for (const req of required) {
    assert.ok(entries.includes(req), `missing required tarball file: ${req}`);
  }

  const forbiddenPrefixes = ["package/eval/", "package/examples/", "package/test/", "package/scripts/", "package/.ax-cache/"];
  for (const pref of forbiddenPrefixes) {
    assert.ok(!entries.some((e) => e.startsWith(pref)), `forbidden path leaked into tarball: ${pref}`);
  }

  const unpackDir = path.join(tmp, "unpack");
  mkdirSync(unpackDir, { recursive: true });
  const untar = spawnSync("tar", ["-xzf", tgzPath, "-C", unpackDir], { encoding: "utf8" });
  assert.equal(untar.status, 0, untar.stderr);
  const pkgRoot = path.join(unpackDir, "package");

  // Verify ESM entry and all subpath exports load cleanly from the unpacked tarball.
  const subpaths = [
    "src/index.mjs",
    "src/core/tokenize.mjs",
    "src/core/search.mjs",
    "src/core/markdown.mjs",
    "src/core/eval.mjs",
    "src/core/federation.mjs",
    "src/core/manifest.mjs",
    "src/core/doc.mjs",
    "src/mcp/server.mjs",
    "src/map/render-html.mjs",
  ];
  for (const rel of subpaths) {
    const mod = await import(pathToFileURL(path.join(pkgRoot, rel)).href);
    assert.ok(Object.keys(mod).length > 0, `empty export from ${rel}`);
  }

  // Run unpacked CLI end-to-end against a fresh temp workspace repo.
  const bin = path.join(pkgRoot, "bin", "ax.mjs");
  const sampleRepo = path.join(tmp, "sample");
  mkdirSync(path.join(sampleRepo, "docs"), { recursive: true });
  writeFileSync(path.join(sampleRepo, "README.md"), "# Sample App\n\nHandles token bucket rate limiting.\n");
  writeFileSync(path.join(sampleRepo, "docs", "limits.md"), "# Limits\n\n## Rate Limiter\n\nReturns 429 with Retry-After.\n");

  const runCli = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: sampleRepo, encoding: "utf8", env: { ...process.env, AX_MISS_LOG: "off" } });

  const ver = runCli(["--version"]);
  assert.equal(ver.status, 0, ver.stderr);
  assert.match(ver.stdout, /^ax-ledger v\d+\.\d+\.\d+/);
  assert.equal(runCli(["--help"]).status, 0);
  assert.equal(runCli(["init", "--name", "sample"]).status, 0);
  assert.equal(runCli(["check"]).status, 0);
  const srch = runCli(["search", "rate limiter"]);
  assert.equal(srch.status, 0, srch.stderr);
  assert.match(srch.stdout, /limits\.md/);
  const brf = runCli(["brief", "Retry-After"]);
  assert.equal(brf.status, 0, brf.stderr);
  assert.match(brf.stdout, /AX Brief/);
  const docToc = runCli(["doc", "docs/limits.md"]);
  assert.equal(docToc.status, 0, docToc.stderr);
  assert.match(docToc.stdout, /#2 Rate Limiter/);
  const docSec = runCli(["doc", "docs/limits.md", "#2"]);
  assert.equal(docSec.status, 0, docSec.stderr);
  assert.match(docSec.stdout, /Returns 429/);
  const mapOut = path.join(tmp, "map.html");
  const mapRes = runCli(["map", "--out", mapOut]);
  assert.equal(mapRes.status, 0, mapRes.stderr);
  assert.ok(existsSync(mapOut));

  console.log(`AX_PACK_OK file=${tgzName} files=${entries.length} bytes=${bytes}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
