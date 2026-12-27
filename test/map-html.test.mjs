import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildMapPayload, renderHtmlMap } from "../src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HUB = path.join(ROOT, "examples", "acme-workspace", "platform-hub");

test("renderHtmlMap generates self-contained zero-CDN HTML with embedded JSON and eval stats", () => {
  const payload = buildMapPayload(HUB, { withEval: true });
  assert.ok(payload.stats.concepts >= 5);
  assert.ok(payload.stats.decisions >= 4);
  assert.ok(payload.stats.externalRefs >= 2);
  assert.ok(payload.eval && payload.eval.n === 3);

  const html = renderHtmlMap(payload);
  assert.match(html, /<!doctype html>/i);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i, "must not load external scripts");
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i, "must not load external stylesheets");
  assert.match(html, /platform-hub/);
  assert.match(html, /id="ax-data"/);
  assert.match(html, /Retrieval Eval/);

  // Escapes </script> sequences safely and avoids unsafe DOM HTML concatenation
  const safe = renderHtmlMap({ ...payload, meaning: "</script><img src=x>" });
  assert.doesNotMatch(safe, /<\/script><img/);
  assert.match(safe, /\\u003c\/script>/);
  assert.doesNotMatch(safe, /c\.innerHTML\s*=\s*"<h2>/);
  assert.match(safe, /grep:\s*"\s*\+\s*DATA\.eval\.grep\.traps/);
  assert.match(safe, /http:\/\/www\.w3\.org\/2000\/svg/);
  assert.match(safe, /URL\.revokeObjectURL/);
  assert.match(safe, /svg\.clientWidth\s*\|\|\s*1/);
});
