// Hybrid BM25 + unidirectional synonym expansion + Unicode 2-gram + coverage, lifecycle & auto-forwarding.
// Zero dependencies (Node 18+ standard library only).
import { isFiller, isSingleAscii, ngrams, normName, tokenize } from "./tokenize.mjs";

/**
 * Build a synonym map from concept groups.
 * - mode: "unidirectional" (default): aliases <-> aliases, keywords -> aliases (no keyword cliques).
 * - mode: "clique": full bidirectional clique over aliases + keywords (provided for eval ablations).
 */
export function buildSynonymMap(groups = [], { mode = "unidirectional" } = {}) {
  const syn = new Map();
  const addEdges = (from, tos) => {
    const cleanFrom = String(from ?? "").toLowerCase().trim();
    if (!cleanFrom || isSingleAscii(cleanFrom)) return;
    const keys = [cleanFrom];
    const compact = cleanFrom.replace(/[_\s-]+/g, "");
    if (compact !== cleanFrom && !isSingleAscii(compact)) keys.push(compact);
    for (const k of keys) {
      const cur = syn.get(k) ?? new Set();
      for (const to of tos) {
        const cleanTo = String(to ?? "").toLowerCase().trim();
        if (!cleanTo || isSingleAscii(cleanTo) || cleanTo === cleanFrom) continue;
        cur.add(cleanTo);
      }
      if (cur.size) syn.set(k, cur);
    }
  };

  for (const grp of groups) {
    if (Array.isArray(grp)) {
      const norms = grp.map((w) => String(w ?? "").toLowerCase().trim()).filter((w) => w && !isSingleAscii(w));
      for (const w of norms) addEdges(w, norms);
    } else if (grp && typeof grp === "object") {
      const aliases = (grp.aliases ?? []).map((w) => String(w ?? "").toLowerCase().trim()).filter((w) => w && !isSingleAscii(w));
      const keywords = (grp.keywords ?? []).map((w) => String(w ?? "").toLowerCase().trim()).filter((w) => w && !isSingleAscii(w));
      if (mode === "clique") {
        const all = [...new Set([...aliases, ...keywords])];
        for (const w of all) addEdges(w, all);
      } else {
        for (const a of aliases) addEdges(a, aliases);
        for (const kw of keywords) addEdges(kw, aliases);
      }
    }
  }
  return syn;
}

function isCompoundIdentifier(rawWord) {
  return /[a-z][A-Z]/.test(rawWord) || /[A-Z]{2,}[a-z]/.test(rawWord) || /[_-]/.test(rawWord);
}

function rawPartsOf(rawWord) {
  return rawWord
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function subTokensOf(rawWord) {
  return [...new Set(rawPartsOf(rawWord).filter((t) => t.length >= 2 && !isFiller(t)))];
}

export function expandQueryWithMap(query, syn = new Map()) {
  const baseTokens = [...new Set(tokenize(query))];
  const expanded = new Map();
  for (const t of baseTokens) {
    expanded.set(t, Math.max(expanded.get(t) ?? 0, 1.0));
    const peers = isSingleAscii(t) ? null : syn.get(t);
    if (peers) {
      for (const p of peers) {
        const ptoks = [...new Set(tokenize(p).filter((pt) => !isSingleAscii(pt)))];
        const w = 0.62 / Math.sqrt(Math.max(1, ptoks.length));
        for (const pt of ptoks) {
          expanded.set(pt, Math.max(expanded.get(pt) ?? 0, pt === t ? 1.0 : w));
        }
      }
    }
  }
  const compactQ = String(query ?? "").toLowerCase().replace(/\s+/g, "");
  const compactPeers = isSingleAscii(compactQ) ? null : syn.get(compactQ);
  if (compactPeers) {
    for (const p of compactPeers) {
      const ptoks = [...new Set(tokenize(p).filter((pt) => !isSingleAscii(pt)))];
      const w = 0.7 / Math.sqrt(Math.max(1, ptoks.length));
      for (const pt of ptoks) {
        expanded.set(pt, Math.max(expanded.get(pt) ?? 0, w));
      }
    }
  }
  const words = String(query ?? "")
    .replace(/[`'"()\[\]{}<>,.:;!?|/\\·…~「」『』]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  // Collect multi-word phrase synonyms (full compact query) so cross-language phrases credit wordForms.
  const phraseExtras = words.map(() => new Set());
  const addPhraseTargets = (key, indices) => {
    if (!key || isSingleAscii(key)) return;
    const peers = syn.get(key);
    if (!peers) return;
    for (const p of peers) {
      const ptoks = [...new Set(tokenize(p).filter((pt) => !isSingleAscii(pt)))];
      const w = 0.7 / Math.sqrt(Math.max(1, ptoks.length));
      for (const pt of ptoks) {
        expanded.set(pt, Math.max(expanded.get(pt) ?? 0, w));
        for (const idx of indices) phraseExtras[idx].add(pt);
      }
    }
  };
  if (words.length >= 2) {
    addPhraseTargets(compactQ, words.map((_, idx) => idx));
  }

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordForms = words.map((raw, idx) => {
    const lower = raw.toLowerCase();
    const compound = isCompoundIdentifier(raw);
    const rawParts = compound ? rawPartsOf(raw) : [];
    const allSubTokens = compound ? [...new Set(rawParts.filter((t) => t.length >= 2))] : [];
    const subTokens = compound ? allSubTokens.filter((t) => !isFiller(t)) : [];
    const partCount = allSubTokens.length;
    const phraseRe = (compound && rawParts.length >= 2)
      ? new RegExp(`(?<![a-z0-9_])${rawParts.map(esc).join("[\\s_-]+")}(?![a-z0-9_])`)
      : null;
    let forms;
    if (compound) {
      forms = new Set([lower]);
      for (const st of subTokens) {
        forms.add(st);
        for (const tok of tokenize(st)) {
          if (!isSingleAscii(tok) && !isFiller(tok)) forms.add(tok);
        }
      }
    } else {
      forms = new Set(tokenize(raw));
    }
    for (const t of [...forms]) {
      if (isSingleAscii(t) || (compound && isFiller(t))) continue;
      for (const p of syn.get(t) ?? []) {
        for (const pt of tokenize(p)) {
          if (!isSingleAscii(pt)) forms.add(pt);
        }
      }
    }
    for (const pt of phraseExtras[idx]) forms.add(pt);
    return { word: lower, raw, forms, compound: compound && partCount >= 2 && subTokens.length >= 1, subTokens, partCount, phraseRe };
  });
  return { baseTokens, expanded, queryGrams: ngrams(query, 2), wordForms };
}

function isRetiredItem(it) {
  return Boolean(
    it?.supersededBy?.length
    || it?.statusCanonical === "deprecated"
    || it?.statusCanonical === "superseded",
  );
}

function titleIncludesTerm(titleStr, term) {
  if (!term) return false;
  const isAscii = /^[\x00-\x7F]+$/.test(term);
  if (!isAscii) return term.length >= 2 && titleStr.includes(term);
  if (term.length < 2) return false;
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_])${esc}(?![a-z0-9_])`).test(titleStr);
}

function bestTokenGramRatio(query, titleText) {
  const qWords = String(query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const tWords = String(titleText ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  if (!qWords.length || !tWords.length) return 0;
  let best = 0;
  for (const qw of qWords) {
    const qg = ngrams(qw, 2);
    if (qg.size < 2) continue;
    for (const tw of tWords) {
      const tg = ngrams(tw, 2);
      if (tg.size < 2) continue;
      let hits = 0;
      for (const g of qg) if (tg.has(g)) hits++;
      const denom = Math.max(qg.size, tg.size);
      const ratio = hits / denom;
      if (ratio > best) best = ratio;
    }
  }
  return best;
}

function headingTitleOf(it) {
  const title = typeof it?.title === "string" ? it.title : "";
  if (it?.kind !== "concept" && it?.kind !== "decision" && it?.file && title) {
    const base = String(it.file).replace(/\\/g, "/").split("/").pop();
    if (base && title.startsWith(`${base} · `)) return title.slice(base.length + 3);
  }
  return title;
}

export function scoreItems(items, query, {
  synonymMap = new Map(),
  kind = "all",
  limit = 10,
  includeSuperseded = false,
  kindAlias = {},
  exemptLifecycleKinds = ["deprecated"],
  useCoverageWeight = true,
  useSupersedeDecay = true,
} = {}) {
  const aliases = Object.assign(Object.create(null), { adr: "decision" }, kindAlias);
  const kindFilter = aliases[kind] ?? kind;
  const exemptKinds = new Set(exemptLifecycleKinds);
  const qNorm = normName(query);

  const pool = items.filter((it) => {
    if (kindFilter !== "all" && it.kind !== kindFilter) return false;
    const isExactConcept = it.kind === "concept" && (it.names ?? []).map(normName).includes(qNorm);
    if (!includeSuperseded && useSupersedeDecay && !isExactConcept && !exemptKinds.has(it.kind)) {
      if (it.supersededBy?.length && (it.supersedeMode === "full" || !it.supersedeMode)) return false;
      if (it.statusCanonical === "deprecated" || it.statusCanonical === "superseded") return false;
    }
    return true;
  });

  const { baseTokens, expanded, queryGrams, wordForms } = expandQueryWithMap(query, synonymMap);
  if (!expanded.size && !queryGrams.size) return [];

  const qTerms = [...expanded.keys()];
  const df = new Map(qTerms.map((t) => [t, 0]));
  const docTokens = new Array(pool.length);
  let totalLen = 0;

  for (let i = 0; i < pool.length; i++) {
    const it = pool[i];
    const headingTitle = headingTitleOf(it);
    const aliasesText = (it.aliases ?? []).join(" ");
    const headingToks = tokenize(`${headingTitle} ${aliasesText}`);
    const bodyToks = tokenize(it.text ?? "");
    const tagToks = [...new Set(tokenize((it.tags ?? []).join(" ")))];
    const tf = new Map();
    const contentTf = new Map();
    for (const t of headingToks) {
      tf.set(t, (tf.get(t) ?? 0) + 3.0);
      contentTf.set(t, (contentTf.get(t) ?? 0) + 3.0);
    }
    for (const t of bodyToks) {
      tf.set(t, (tf.get(t) ?? 0) + 1.0);
      contentTf.set(t, (contentTf.get(t) ?? 0) + 1.0);
    }
    for (const t of tagToks) tf.set(t, (tf.get(t) ?? 0) + 0.5);
    const len = headingToks.length * 2 + bodyToks.length + 1;
    totalLen += len;
    const headingTitleStr = `${headingTitle} ${aliasesText}`.toLowerCase();
    docTokens[i] = {
      tf,
      contentTf,
      len,
      headingTitleStr,
      contentStr: `${headingTitle} ${aliasesText} ${it.text ?? ""}`.toLowerCase(),
    };
    for (const qt of qTerms) {
      if (tf.has(qt)) df.set(qt, df.get(qt) + 1);
    }
  }

  const avgLen = totalLen / Math.max(1, pool.length);
  const N = Math.max(1, pool.length);
  const k1 = 1.4;
  const b = 0.65;
  const baseSet = new Set(baseTokens);

  const scored = [];
  for (let i = 0; i < pool.length; i++) {
    const it = pool[i];
    const { tf, contentTf, len, headingTitleStr, contentStr } = docTokens[i];
    let bm25 = 0;
    let exactBaseHits = 0;

    for (const [qt, qWeight] of expanded.entries()) {
      const f = tf.get(qt) ?? 0;
      if (f <= 0) continue;
      const nDf = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - nDf + 0.5) / (nDf + 0.5));
      const num = f * (k1 + 1);
      const den = f + k1 * (1 - b + (b * len) / avgLen);
      bm25 += qWeight * idf * (num / den);
      if (baseSet.has(qt)) exactBaseHits++;
    }

    let idBoost = 0;
    const itemIdLower = String(it.id ?? "").toLowerCase();
    for (const bt of baseTokens) {
      if (bt.length >= 2 && itemIdLower === bt) {
        idBoost += it.kind === "decision" ? 25.0 : 8.0;
      } else if (!isFiller(bt) && titleIncludesTerm(headingTitleStr, bt)) {
        idBoost += 1.5;
      }
    }

    let gramScore = 0;
    if (queryGrams.size >= 2) {
      const titleGrams = ngrams(headingTitleStr, 2);
      let hits = 0;
      for (const g of queryGrams) if (titleGrams.has(g)) hits++;
      gramScore = (hits / queryGrams.size) * 2.5;
    }

    const matched = [];
    let topicTotal = 0;
    let topicCredit = 0;
    let compoundPartialPenalty = 1.0;

    for (const w of wordForms) {
      const isStop = isFiller(w.word);
      if (w.compound) {
        const fullHit = contentTf.has(w.word)
          || contentStr.includes(w.word)
          || (w.phraseRe ? w.phraseRe.test(contentStr) : false);
        if (fullHit) {
          matched.push(w.word);
          if (!isStop) { topicTotal++; topicCredit += 1; }
          continue;
        }
        const subHits = w.subTokens.filter((st) => contentTf.has(st) || titleIncludesTerm(headingTitleStr, st));
        if (subHits.length > 0) {
          const denom = Math.max(w.subTokens.length, w.partCount ?? w.subTokens.length);
          const frac = subHits.length / denom;
          matched.push(`${subHits.join("+")} (${subHits.length}/${denom} of ${w.raw})`);
          if (!isStop) { topicTotal++; topicCredit += frac; }
          if (frac < 0.6) compoundPartialPenalty = Math.min(compoundPartialPenalty, 0.55);
        } else if (!isStop) {
          topicTotal++;
        }
      } else {
        const hit = [...w.forms].some((f) => contentTf.has(f) || titleIncludesTerm(headingTitleStr, f));
        if (hit) matched.push(w.word);
        if (!isStop) {
          topicTotal++;
          if (hit) topicCredit += 1;
        }
      }
    }

    const coverage = topicTotal ? topicCredit / topicTotal : 0;
    const isAsciiQ = /^[\x00-\x7F\s-]+$/.test(query);
    const fuzzyOk = queryGrams.size && (isAsciiQ ? bestTokenGramRatio(query, headingTitleStr) >= 0.75 : gramScore / 2.5 >= 0.5);
    if (!matched.length && !fuzzyOk) continue;

    const isExactConcept = it.kind === "concept" && (it.names ?? []).map(normName).includes(qNorm);
    const isExactDecision = it.kind === "decision" && qNorm && itemIdLower && normName(itemIdLower) === qNorm;
    let nameBoost = 0;
    let nameHit = isExactDecision;
    if (it.kind === "concept") {
      const names = (it.names ?? []).map(normName).filter(Boolean);
      if (isExactConcept) { nameBoost = 100; nameHit = true; }
      else if (names.some((n) => n.length >= 2 && qNorm.includes(n))) { nameBoost = 6; nameHit = true; }
    }

    let rawScore = (bm25 + idBoost + gramScore + exactBaseHits * 0.45 + nameBoost) * compoundPartialPenalty;
    if (useCoverageWeight && !isExactConcept && topicTotal >= 2) {
      rawScore *= (0.7 + 0.3 * coverage);
    }
    if (rawScore <= 0.2) continue;

    let mult = it.authority ?? 1.0;
    if (useSupersedeDecay && !isExactConcept && !exemptKinds.has(it.kind)) {
      if (it.supersededBy?.length) {
        mult *= it.supersedeMode === "partial" ? 0.55 : 0.25;
      } else if (it.statusCanonical === "deprecated" || it.statusCanonical === "superseded") {
        mult *= 0.25;
      } else if (it.statusCanonical === "archived") {
        mult *= 0.7;
      }
    }

    scored.push({
      score: Number((rawScore * mult).toFixed(3)),
      item: it,
      matched,
      topics: Number(topicCredit.toFixed(2)),
      coverage: Number(coverage.toFixed(3)),
      compoundPartialPenalty,
      exactConcept: isExactConcept,
      weak: !nameHit && (coverage < 0.5 || compoundPartialPenalty < 1),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const taken = new Set();
  const out = [];
  for (const r of scored) {
    const g = r.item.parentUid ?? r.item.uid;
    if (g && taken.has(g)) continue;
    if (g) taken.add(g);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Merge forwarded active replacements into scored results without reversing score order,
 * upgrading existing partial-overlap matches to non-weak with forwardedFrom attribution.
 */
export function mergeForwarded(ownHits, forwarded, { kind = "all", limit = 10, kindAlias = {} } = {}) {
  const aliases = Object.assign(Object.create(null), { adr: "decision" }, kindAlias);
  const kindFilter = aliases[kind] ?? kind;
  const byUid = new Map();
  for (const h of ownHits ?? []) {
    if (h?.item?.uid) byUid.set(h.item.uid, { ...h });
  }
  for (const f of forwarded ?? []) {
    if (!f?.item?.uid) continue;
    if (kindFilter !== "all" && f.item.kind !== kindFilter) continue;
    const prev = byUid.get(f.item.uid);
    if (prev) {
      prev.score = Math.max(prev.score ?? 0, f.score ?? 0);
      prev.weak = false;
      prev.forwardedFrom = prev.forwardedFrom ?? f.forwardedFrom;
    } else {
      byUid.set(f.item.uid, { ...f });
    }
  }
  return [...byUid.values()]
    .sort((a, b) => {
      const aw = a.weak ? 0 : 1;
      const bw = b.weak ? 0 : 1;
      if (bw !== aw) return bw - aw;
      if ((b.score ?? 0) !== (a.score ?? 0)) return (b.score ?? 0) - (a.score ?? 0);
      const af = a.forwardedFrom ? 1 : 0;
      const bf = b.forwardedFrom ? 1 : 0;
      return bf - af;
    })
    .slice(0, limit);
}

function stripReplacementLines(text) {
  if (!text) return "";
  return String(text)
    .replace(/^\s*(?:[-*]\s*)?(?:status:\s*)?(?:superseded\s+by|replaced\s+by|대체(?:됨)?\s*:).*$/gim, "")
    .replace(/\bReplaced by:\s*[^\n]+/gi, "")
    .trim();
}

/**
 * Evaluate retired (deprecated / superseded) items WITHOUT supersede decay so strong historical
 * queries still emit warnings AND automatically forward transitively to terminal active replacements
 * even across multi-hop ADR chains (ADR-0001 -> ADR-0002 -> ADR-0004).
 */
export function findSuppressedAndForward(items, query, { synonymMap = new Map(), limit = 4 } = {}) {
  const retired = items.filter(isRetiredItem);
  if (!retired.length) return { warnings: [], forwarded: [] };

  const allByIdLower = new Map();
  const allByFile = new Map();
  for (const it of items) {
    if (it.id) {
      const k = String(it.id).toLowerCase();
      if (it.kind === "decision" || !allByIdLower.has(k)) allByIdLower.set(k, it);
    }
    if (it.file) {
      const fk = String(it.file).replace(/\\/g, "/");
      if (it.kind === "decision" || !allByFile.has(fk)) allByFile.set(fk, it);
    }
  }

  const findByFileRef = (rf) => {
    const clean = String(rf ?? "").replace(/\\/g, "/");
    return allByFile.get(clean)
      ?? items.find((a) => a.file && (a.file.replace(/\\/g, "/").endsWith(`/${clean}`) || a.file.replace(/\\/g, "/").endsWith(pathBasename(clean))) && a.kind === "decision")
      ?? items.find((a) => a.file && (a.file.replace(/\\/g, "/").endsWith(`/${clean}`) || a.file.replace(/\\/g, "/").endsWith(pathBasename(clean))));
  };

  // Cycle-safe transitive walk from a retired item to terminal active replacement(s).
  const terminalActiveOf = (startItem) => {
    const terminals = [];
    const seenIds = new Set([startItem.uid]);
    const queue = [startItem];
    while (queue.length) {
      const cur = queue.shift();
      const nextTargets = [];
      for (const rid of [...(cur.supersededBy ?? []), ...(cur.replacedBy ?? [])]) {
        const t = allByIdLower.get(String(rid).toLowerCase());
        if (t) nextTargets.push(t);
      }
      for (const rf of cur.replacedByFiles ?? []) {
        const t = findByFileRef(rf);
        if (t) nextTargets.push(t);
      }
      for (const t of nextTargets) {
        if (seenIds.has(t.uid)) continue;
        seenIds.add(t.uid);
        if (isRetiredItem(t)) queue.push(t);
        else terminals.push(t);
      }
    }
    return terminals;
  };

  const origByUid = new Map(retired.map((it) => [it.uid, it]));
  const cleanedRetired = retired.map((it) => ({ ...it, text: stripReplacementLines(it.text) }));
  const hits = scoreItems(cleanedRetired, query, {
    synonymMap,
    limit: Math.max(limit * 3, 12),
    includeSuperseded: true,
    useSupersedeDecay: false,
  }).map((h) => ({ ...h, item: origByUid.get(h.item.uid) ?? h.item }));

  // Group hits per canonical file (or id) first so decision records win over doc sections without a non-transitive sort.
  const grouped = new Map();
  for (const h of hits) {
    const gKey = h.item.file ? String(h.item.file).replace(/\\/g, "/") : (h.item.id ?? h.item.uid);
    const prev = grouped.get(gKey);
    if (!prev) {
      grouped.set(gKey, { hit: h, maxScore: h.score ?? 0 });
    } else {
      const maxScore = Math.max(prev.maxScore, h.score ?? 0);
      const curIsDec = h.item.kind === "decision";
      const prevIsDec = prev.hit.item.kind === "decision";
      const better = (curIsDec && !prevIsDec) || (curIsDec === prevIsDec && (h.score ?? 0) > (prev.hit.score ?? 0));
      grouped.set(gKey, { hit: better ? h : prev.hit, maxScore });
    }
  }
  const orderedHits = [...grouped.values()]
    .sort((a, b) => b.maxScore - a.maxScore)
    .map((g) => ({ ...g.hit, score: g.maxScore }));

  const qNorm = normName(query);
  const qTokens = new Set(tokenize(query));
  const matchesTargetDirectly = (item) => {
    if (!item || !qNorm) return false;
    if (item.id && normName(item.id) === qNorm) return true;
    if ((item.names ?? []).some((n) => normName(n) === qNorm)) return true;
    if (item.id && qTokens.has(String(item.id).toLowerCase())) return true;
    if (item.file && normName(pathBasename(item.file).replace(/\.md$/i, "")) === qNorm) return true;
    return false;
  };

  const warnings = [];
  const forwarded = [];
  const seenWarn = new Set();
  const seenFwd = new Set();
  const singleCompoundQ = String(query ?? "").trim().split(/\s+/).filter(Boolean).length === 1 && isCompoundIdentifier(String(query ?? "").trim());

  for (const h of orderedHits) {
    // Avoid false-positive deprecation warnings on partial hyphenated/compound matches (e.g. X-Request-Nonce).
    if ((h.compoundPartialPenalty ?? 1) < 1) continue;
    if (singleCompoundQ && h.coverage <= 0.5) continue;
    const strongRetired = !h.weak || h.coverage >= 0.5;
    if (!strongRetired) continue;

    const it = h.item;
    const warnKey = it.file ? String(it.file).replace(/\\/g, "/") : (it.id ?? it.uid);
    if (seenWarn.has(warnKey)) continue;

    const directReplIds = [...new Set([...(it.supersededBy ?? []), ...(it.replacedBy ?? [])].map((x) => String(x)))];
    const directReplFiles = [...new Set(it.replacedByFiles ?? [])];
    const terminals = terminalActiveOf(it);
    // Do not emit tombstone warnings when the user directly queried the terminal active replacement itself.
    if (!matchesTargetDirectly(it) && terminals.some(matchesTargetDirectly)) continue;
    seenWarn.add(warnKey);

    const terminalIds = [...new Set(terminals.map((t) => t.id ?? t.file).filter(Boolean))];
    const labelParts = [...new Set([...(terminalIds.length ? terminalIds : [...directReplIds, ...directReplFiles]), it.instead].filter(Boolean))];
    const kindTag = it.kind === "concept"
      ? (it.statusCanonical === "superseded" ? "superseded_concept" : "deprecated_concept")
      : it.kind === "decision"
        ? "superseded_decision"
        : (it.statusCanonical === "superseded" ? "superseded_doc" : "deprecated_doc");

    warnings.push({
      id: it.id ?? it.file,
      kind: kindTag,
      file: it.file,
      replacements: labelParts,
      text: `${it.title} → ${it.statusCanonical === "superseded" ? "superseded by" : "deprecated; instead:"} ${labelParts.join(" · ") || "none specified"}`,
    });

    for (const target of terminals) {
      if (seenFwd.has(target.uid)) continue;
      seenFwd.add(target.uid);
      forwarded.push({
        score: h.score,
        item: target,
        matched: [`forwarded from ${it.id ?? it.file}`],
        topics: h.topics,
        coverage: 1,
        exactConcept: false,
        weak: false,
        forwardedFrom: it.id ?? it.file,
      });
    }
    if (warnings.length >= limit) break;
  }

  return { warnings, forwarded };
}

function pathBasename(p) {
  const parts = String(p ?? "").replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? p;
}

export function suggestRetry(query, names = [], { limit = 3 } = {}) {
  const q = ngrams(query, 2);
  const qToks = new Set(tokenize(query).filter((t) => t.length >= 2));
  if (!q.size && !qToks.size) return [];
  const best = new Map();
  for (const { name, id } of names) {
    if (!name) continue;
    const g = ngrams(name, 2);
    let hit = 0;
    for (const x of q) if (g.has(x)) hit++;
    const dice = g.size + q.size ? (2 * hit) / (g.size + q.size) : 0;
    const tokHit = tokenize(name).some((t) => qToks.has(t)) ? 0.3 : 0;
    const score = dice + tokHit;
    if (score < 0.2) continue;
    const key = id ?? name;
    const prev = best.get(key);
    if (!prev || prev.score < score) best.set(key, { name, id, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.name);
}

export function fuseRrf(lists, { k = 60 } = {}) {
  const acc = new Map();
  for (const { name, weight = 1, items } of lists) {
    (items ?? []).forEach((it, rank) => {
      const cur = acc.get(it.key) ?? { key: it.key, score: 0, from: {}, item: it };
      cur.score += weight / (k + rank + 1);
      cur.from[name] = rank + 1;
      acc.set(it.key, cur);
    });
  }
  return [...acc.values()].sort((a, b) => b.score - a.score);
}

export function fuseConvex(lists, { weights = {} } = {}) {
  const acc = new Map();
  for (const { name, items } of lists) {
    const w = weights[name] ?? 1;
    const max = Math.max(1e-9, ...(items ?? []).map((x) => x.score ?? 0));
    (items ?? []).forEach((it, rank) => {
      const cur = acc.get(it.key) ?? { key: it.key, score: 0, from: {}, item: it };
      cur.score += w * ((it.score ?? 0) / max);
      cur.from[name] = rank + 1;
      acc.set(it.key, cur);
    });
  }
  return [...acc.values()].sort((a, b) => b.score - a.score);
}
