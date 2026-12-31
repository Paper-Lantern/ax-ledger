import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MCP_TOOLS, handleMcpMessage } from "../src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "ax.mjs");
const HUB = path.join(ROOT, "examples", "acme-workspace", "platform-hub");

test("MCP handler implements initialize, tools/list, and all 6 read-only pull tools", () => {
  const init = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  assert.equal(init.result.serverInfo.name, "ax-ledger");

  const list = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.result.tools.length, MCP_TOOLS.length);
  assert.equal(list.result.tools.length, 7);

  const lookup = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "Session Cookie Store" } } });
  assert.equal(lookup.result.isError, false);
  assert.match(lookup.result.content[0].text, /Deprecated/i);

  const search = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ax_search", arguments: { query: "idempotency_key", with_peers: true } } });
  assert.match(search.result.content[0].text, /core-engine/);

  const brief = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "ax_brief", arguments: { task: "webhook delivery", with_peers: true } } });
  assert.match(brief.result.content[0].text, /AX Brief/);

  const graph = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "ax_graph", arguments: { format: "mermaid" } } });
  assert.match(graph.result.content[0].text, /flowchart LR/);

  const lst = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ax_list" } });
  assert.match(lst.result.content[0].text, /Stateless JWT Auth/);

  const chk = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ax_check" } });
  assert.equal(chk.result.isError, false);
  assert.match(chk.result.content[0].text, /AX_CHECK_OK/);
});

test("MCP stdio server handles both newline-delimited and Content-Length framed JSON-RPC", () => {
  const nlInput = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`;
  const r1 = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: nlInput, encoding: "utf8" });
  assert.equal(r1.status, 0, r1.stderr);
  assert.deepEqual(JSON.parse(r1.stdout.trim()), { jsonrpc: "2.0", id: 1, result: {} });

  const body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const framed = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
  const r2 = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: framed, encoding: "utf8" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /^Content-Length: \d+\r\n\r\n/);
  const jsonPart = r2.stdout.slice(r2.stdout.indexOf("\r\n\r\n") + 4);
  assert.equal(JSON.parse(jsonPart).result.tools.length, 7);

  // LF-only Content-Length with Content-Type before Content-Length
  const lfBody = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" });
  const lfFramed = `Content-Type: application/vscode-jsonrpc; charset=utf-8\nContent-Length: ${Buffer.byteLength(lfBody, "utf8")}\n\n${lfBody}`;
  const r3 = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: lfFramed, encoding: "utf8" });
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(JSON.parse(r3.stdout.slice(r3.stdout.indexOf("\r\n\r\n") + 4)).result && true, true);

  // EOF flush for NDJSON without trailing newline
  const r4 = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }), encoding: "utf8" });
  assert.equal(r4.status, 0, r4.stderr);
  assert.equal(JSON.parse(r4.stdout.trim()).id, 4);

  // Strict JSON-RPC errors and complete read-only MCP tool annotations
  const list = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 5, method: "tools/list" });
  assert.ok(
    list.result.tools.every(
      (t) =>
        t.annotations?.readOnlyHint === true &&
        t.annotations?.destructiveHint === false &&
        t.annotations?.idempotentHint === true &&
        t.annotations?.openWorldHint === false,
    ),
  );
  assert.equal(handleMcpMessage(HUB, [{ jsonrpc: "2.0", id: 6, method: "ping" }]).error.code, -32600);
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ax_search", arguments: {} } }).error.code, -32602);
  assert.equal(handleMcpMessage("/no/such/ax-root-xyz", { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "ax_list" } }).result.isError, true);

  const adrLookup = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "ADR-0001" } } });
  assert.equal(adrLookup.result.isError, false);
  assert.match(adrLookup.result.content[0].text, /ADR-0001/);

  const gJson = JSON.parse(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "ax_graph", arguments: { term: "Stateless JWT Auth", format: "json" } } }).result.content[0].text);
  assert.ok(gJson.nodes.length >= 1 && gJson.nodes.length < 20);

  // Param type validation returns -32602
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "ax_search", arguments: { query: "jwt", with_peers: "yes" } } }).error.code, -32602);
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "ax_search", arguments: { query: "jwt", kind: 123 } } }).error.code, -32602);

  // kind filter applies to forwarded items too (only [doc] entries returned when kind="doc")
  const docOnly = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "ax_search", arguments: { query: "Session Cookie Store", kind: "doc" } } });
  const lines = docOnly.result.content[0].text.split("\n").filter((l) => /^\d+\./.test(l));
  assert.ok(lines.every((l) => l.includes("[doc]")), lines.join("\n"));
});

test("Round 5 MCP regressions: ax_lookup hybrid fallback, ax_graph validation, non-object arguments, leading X-Trace header", () => {
  // ax_lookup local hybrid fallback + superseded warning when exact card/decision misses
  const fb = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "synchronous webhook POST inside request handlers" } } });
  assert.equal(fb.result.isError, false);
  assert.match(fb.result.content[0].text, /⚠/);
  assert.match(fb.result.content[0].text, /Closest/);
  assert.match(fb.result.content[0].text, /ADR-0005/);

  // ax_graph rejects empty format and non-string term with -32602
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "ax_graph", arguments: { format: "" } } }).error.code, -32602);
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "ax_graph", arguments: { term: 123 } } }).error.code, -32602);

  // tools/call rejects non-object arguments with -32602
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 23, method: "tools/call", params: { name: "ax_list", arguments: "oops" } }).error.code, -32602);
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 24, method: "tools/call", params: { name: "ax_list", arguments: [] } }).error.code, -32602);

  // Framed stdio message with unrecognized header before Content-Length succeeds cleanly
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 25, method: "ping" });
  const framed = `X-Trace: 1\r\nContent-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`;
  const proc = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: framed, encoding: "utf8" });
  assert.equal(proc.status, 0, proc.stderr);
  const sep = proc.stdout.indexOf("\r\n\r\n");
  assert.ok(sep > 0, proc.stdout);
  const res = JSON.parse(proc.stdout.slice(sep + 4));
  assert.equal(res.id, 25);
  assert.deepEqual(res.result, {});

  // Non-object params returns -32602
  assert.equal(handleMcpMessage(HUB, { jsonrpc: "2.0", id: 26, method: "tools/call", params: "oops" }).error.code, -32602);

  // >300-byte header before Content-Length succeeds cleanly
  const longPayload = JSON.stringify({ jsonrpc: "2.0", id: 27, method: "ping" });
  const longFramed = `X-Trace: ${"a".repeat(320)}\r\nContent-Length: ${Buffer.byteLength(longPayload, "utf8")}\r\n\r\n${longPayload}`;
  const longProc = spawnSync(process.execPath, [BIN, "--root", HUB, "mcp"], { input: longFramed, encoding: "utf8" });
  assert.equal(longProc.status, 0, longProc.stderr);
  const longSep = longProc.stdout.indexOf("\r\n\r\n");
  assert.ok(longSep > 0, longProc.stdout);
  const longRes = JSON.parse(longProc.stdout.slice(longSep + 4));
  assert.equal(longRes.id, 27);
  assert.deepEqual(longRes.result, {});
});

test("Round 7 MCP regressions: explicit with_peers=false, split non-standard header, prototype kind, multi-hop ADR terminal", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { spawn } = await import("node:child_process");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-r7-mcp-"));
  try {
    const caller = path.join(tmp, "caller");
    const peer = path.join(tmp, "peer");
    fs.mkdirSync(path.join(caller, "docs", "adr"), { recursive: true });
    fs.mkdirSync(path.join(peer, "docs"), { recursive: true });
    fs.writeFileSync(path.join(peer, "docs", "secret.md"), "# Peer Note\n\nPEER_ONLY_MARKER_555\n");
    fs.writeFileSync(path.join(peer, "ax.json"), JSON.stringify({ name: "peer", search_sources: [{ kind: "doc", dir: "docs" }] }));
    fs.writeFileSync(path.join(caller, "docs", "adr", "ADR-001.md"), "---\nid: ADR-001\nstatus: Superseded by ADR-002\n---\n# ADR-001: First\n");
    fs.writeFileSync(path.join(caller, "docs", "adr", "ADR-002.md"), "---\nid: ADR-002\nstatus: Superseded by ADR-003\n---\n# ADR-002: Second\n");
    fs.writeFileSync(path.join(caller, "docs", "adr", "ADR-003.md"), "---\nid: ADR-003\nstatus: Accepted\n---\n# ADR-003: Third\n");
    fs.writeFileSync(path.join(caller, "ax.json"), JSON.stringify({
      name: "caller",
      adr_dirs: ["docs/adr"],
      peers: [{ name: "peer", path: "../peer" }],
    }));

    // with_peers: false MUST NOT auto-query peer even when local match misses
    const noPeer = handleMcpMessage(caller, { jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "PEER_ONLY_MARKER_555", with_peers: false } } });
    assert.equal(noPeer.result.content[0].text.includes("Peer Note"), false, noPeer.result.content[0].text);
    assert.equal(noPeer.result.content[0].text.includes("secret.md"), false, noPeer.result.content[0].text);
    const yesPeer = handleMcpMessage(caller, { jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "PEER_ONLY_MARKER_555", with_peers: true } } });
    assert.ok(yesPeer.result.content[0].text.includes("peer"), yesPeer.result.content[0].text);

    // Multi-hop ADR lookup displays active terminal ADR-003
    const mh = handleMcpMessage(caller, { jsonrpc: "2.0", id: 32, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "ADR-001" } } });
    assert.match(mh.result.content[0].text, /active terminal: ADR-003/);

    // Prototype key kind does not resolve to Object.prototype.toString
    const proto = handleMcpMessage(caller, { jsonrpc: "2.0", id: 33, method: "tools/call", params: { name: "ax_search", arguments: { query: "ADR-003", kind: "toString" } } });
    assert.equal(proto.result.isError, false);
    assert.match(proto.result.content[0].text, /No matches/);

    // Non-standard header split across two chunks emits zero spurious -32700 errors
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [BIN, "--root", caller, "mcp"]);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
      const payload = JSON.stringify({ jsonrpc: "2.0", id: 34, method: "ping" });
      child.stdin.write("X-Custom: foo\r\n");
      setTimeout(() => {
        child.stdin.write(`Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`);
        child.stdin.end();
      }, 30);
    });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.stdout.includes("-32700"), false, out.stdout);
    const sep = out.stdout.indexOf("\r\n\r\n");
    assert.ok(sep > 0, out.stdout);
    assert.equal(JSON.parse(out.stdout.slice(sep + 4)).id, 34);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.2.0 MCP: ax_check changed_base, ax_search stale-doc warning, ax_lookup fallback hint", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-v020-mcp-"));
  try {
    fs.mkdirSync(path.join(tmp, "docs", "adr"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "docs", "adr", "ADR-0001.md"), "---\nid: ADR-0001\nstatus: Superseded by ADR-0002\n---\n# ADR-0001: Old\n");
    fs.writeFileSync(path.join(tmp, "docs", "adr", "ADR-0002.md"), "---\nid: ADR-0002\nstatus: Accepted\n---\n# ADR-0002: New\nSupersedes ADR-0001.\n");
    fs.writeFileSync(path.join(tmp, "docs", "handbook.md"), "---\nstatus: living\n---\n# Token Handbook\n\nFollows ADR-0001 for token minting.\n");
    fs.writeFileSync(path.join(tmp, "ax.json"), JSON.stringify({
      name: "v020-mcp",
      adr_dirs: ["docs/adr"],
      search_sources: [{ kind: "doc", dir: "docs" }],
    }));

    const s = handleMcpMessage(tmp, { jsonrpc: "2.0", id: 40, method: "tools/call", params: { name: "ax_search", arguments: { query: "token minting" } } });
    assert.match(s.result.content[0].text, /⚠ cites retired decision ADR-0001/);

    const l = handleMcpMessage(tmp, { jsonrpc: "2.0", id: 41, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "token minting" } } });
    assert.match(l.result.content[0].text, /Hint: if "token minting" is a recurring term/);

    const badChk = handleMcpMessage(tmp, { jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "ax_check", arguments: { changed_base: "--bad" } } });
    assert.equal(badChk.result.isError, true);
    assert.match(badChk.result.content[0].text, /INVALID_CHANGED_BASE/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.3.0 MCP: ax_doc TOC/sections/find/peer/validation and ax_lookup external_refs.show preview", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax-v030-mcp-"));
  try {
    const ws = path.join(tmp, "ws");
    const caller = path.join(ws, "caller");
    const peer = path.join(ws, "peer");
    fs.mkdirSync(path.join(caller, "docs"), { recursive: true });
    fs.mkdirSync(path.join(caller, "ontology", "concepts"), { recursive: true });
    fs.mkdirSync(path.join(peer, "docs", "public"), { recursive: true });
    fs.mkdirSync(path.join(peer, "docs", "private"), { recursive: true });

    fs.writeFileSync(path.join(caller, "docs", "guide.md"), "# Guide\n\n## One\nFirst line\nSecond line\n\n## Two\nTarget keyword_alpha here\n");
    fs.writeFileSync(path.join(peer, "docs", "public", "api.md"), "---\nowner: platform\n---\n# API\n\n## Endpoints\nPOST /events\n");
    fs.writeFileSync(path.join(peer, "docs", "private", "secret.md"), "---\nsecret: PEER_SECRET_888\n---\n# Secret\nPEER_SECRET_888\n");
    fs.writeFileSync(path.join(peer, "ax.json"), JSON.stringify({
      name: "peer",
      private_kinds: ["private"],
      export_kinds: ["doc"],
      search_sources: [
        { kind: "doc", dir: "docs/public" },
        { kind: "private", dir: "docs/private" },
      ],
    }));
    fs.writeFileSync(path.join(caller, "ontology", "concepts", "cards.json"), JSON.stringify([
      {
        id: "webhook-link",
        name: "Webhook Link",
        meaning: "Links to peer API spec",
        external_refs: [
          { peer: "peer", id: "api-spec", path: "docs/public/api.md", show: true },
          { peer: "peer", id: "priv-spec", path: "docs/private/secret.md", show: true },
        ],
      },
    ]));
    fs.writeFileSync(path.join(caller, "ax.json"), JSON.stringify({
      name: "caller",
      concepts_dir: "ontology/concepts",
      search_sources: [{ kind: "doc", dir: "docs" }],
      peers: [{ name: "peer", path: "../peer" }],
    }));

    // ax_doc TOC
    const toc = handleMcpMessage(caller, { jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md" } } });
    assert.equal(toc.result.isError, false);
    assert.match(toc.result.content[0].text, /#2 One/);

    // ax_doc section + max_chars pagination
    const sec = handleMcpMessage(caller, { jsonrpc: "2.0", id: 51, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md", sections: ["#2"], max_chars: 16 } } });
    assert.equal(sec.result.isError, false);
    assert.match(sec.result.content[0].text, /## One/);
    assert.match(sec.result.content[0].text, /--from/);

    // ax_doc find
    const found = handleMcpMessage(caller, { jsonrpc: "2.0", id: 52, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md", find: "KEYWORD_ALPHA" } } });
    assert.equal(found.result.isError, false);
    assert.match(found.result.content[0].text, /#3 Two/);

    // ax_doc peer allowed & blocked
    const peerOk = handleMcpMessage(caller, { jsonrpc: "2.0", id: 53, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/public/api.md", peer: "peer", sections: ["#2"] } } });
    assert.equal(peerOk.result.isError, false);
    assert.match(peerOk.result.content[0].text, /POST \/events/);
    const peerBlock = handleMcpMessage(caller, { jsonrpc: "2.0", id: 54, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/private/secret.md", peer: "peer" } } });
    assert.equal(peerBlock.result.isError, true);
    assert.equal(peerBlock.result.content[0].text.includes("PEER_SECRET_888"), false);

    // ax_doc traversal rejected
    const trav = handleMcpMessage(caller, { jsonrpc: "2.0", id: 55, method: "tools/call", params: { name: "ax_doc", arguments: { file: "../peer/docs/private/secret.md" } } });
    assert.equal(trav.result.isError, true);
    assert.equal(trav.result.content[0].text.includes("PEER_SECRET_888"), false);

    // ax_doc invalid params -> -32602
    assert.equal(handleMcpMessage(caller, { jsonrpc: "2.0", id: 56, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md", find: "x", sections: ["#2"] } } }).error.code, -32602);
    assert.equal(handleMcpMessage(caller, { jsonrpc: "2.0", id: 57, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md", sections: "bad" } } }).error.code, -32602);
    assert.equal(handleMcpMessage(caller, { jsonrpc: "2.0", id: 58, method: "tools/call", params: { name: "ax_doc", arguments: { file: "docs/guide.md", max_chars: 0 } } }).error.code, -32602);

    // ax_lookup shows external_refs.show preview and blocks private peer ref
    const lk = handleMcpMessage(caller, { jsonrpc: "2.0", id: 59, method: "tools/call", params: { name: "ax_lookup", arguments: { term: "Webhook Link" } } });
    assert.equal(lk.result.isError, false);
    assert.match(lk.result.content[0].text, /owner: platform/);
    assert.match(lk.result.content[0].text, /Endpoints \(L6\)/);
    assert.match(lk.result.content[0].text, /preview blocked/);
    assert.equal(lk.result.content[0].text.includes("PEER_SECRET_888"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});



