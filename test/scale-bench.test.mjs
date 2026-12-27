import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { materializeScaleWorkspace } from "../eval/scale-corpus.mjs";
import { checkRepo, expandPeersForHub, loadCards, loadManifest, loadOrBuildIndex, repoSynonymMap, runEval, scoreItems, searchPeers } from "../src/index.mjs";

test("scale fixture materializes 160+ docs, passes checkRepo on all 4 repos, blocks privacy canary, and has 0 lifecycle traps", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ax-scale-test-"));
  try {
    const { rootDir, repos, stats, suite } = materializeScaleWorkspace(dir);
    assert.ok(stats.markdownFiles >= 160, `expected >=160 markdown files, got ${stats.markdownFiles}`);
    assert.equal(repos.length, 4);

    let totalSections = 0;
    const cache = new Map();
    for (const r of repos) {
      const repoDir = path.join(rootDir, r);
      const chk = checkRepo(repoDir);
      assert.equal(chk.problems.length, 0, `${r}: ${chk.problems.map((p) => p.message).join("; ")}`);
      const { manifest } = loadManifest(repoDir);
      const { cards } = loadCards(repoDir, manifest);
      const items = loadOrBuildIndex(repoDir, { manifest, cards, useCache: false });
      totalSections += items.length;
      cache.set(r, { dir: repoDir, manifest, items, syn: repoSynonymMap(cards) });
    }
    assert.ok(totalSections >= 500, `expected >=500 indexed items, got ${totalSections}`);

    const lifecycleCases = suite.cases.filter((c) => c.category === "anti-resurrection" || c.category === "multi-hop-adr");
    const res = runEval(lifecycleCases, (q) => {
      const c = lifecycleCases.find((x) => x.q === q);
      const entry = cache.get(c.repo);
      return scoreItems(entry.items, q, { synonymMap: entry.syn, limit: 10 }).map((r) => ({ file: r.item.file, title: r.item.title }));
    }, { k: 10 });
    assert.equal(res.traps, 0, `unexpected traps: ${JSON.stringify(res.rows.filter((r) => r.trap))}`);

    const hub = cache.get("forgemesh-platform");
    const leaks = searchPeers(hub.dir, expandPeersForHub(hub.dir, hub.manifest.peers), "SCALE_PRIVACY_CANARY_TOKEN", { limit: 5, callerRoot: hub.dir })
      .flatMap((r) => r.results)
      .filter((r) => r.item?.kind === "private" || JSON.stringify(r.item ?? {}).includes("SCALE_PRIVACY_CANARY_TOKEN"));
    assert.equal(leaks.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
