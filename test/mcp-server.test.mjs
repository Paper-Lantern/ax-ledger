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
  assert.equal(list.result.tools.length, 6);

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
  assert.equal(JSON.parse(jsonPart).result.tools.length, 6);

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

  // Strict JSON-RPC errors and readOnlyHint annotations
  const list = handleMcpMessage(HUB, { jsonrpc: "2.0", id: 5, method: "tools/list" });
  assert.ok(list.result.tools.every((t) => t.annotations?.readOnlyHint === true));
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

