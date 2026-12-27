// Multilingual tokenization, identifier splitting, lightweight EN/KO stemming, and Unicode n-grams.
// Zero dependencies (Node 18+ standard library only).

export const KO_SUFFIX_RE = /(?:으로부터|로부터|에서는|에서의|에서도|으로는|으로의|으로서|으로써|에게서|에서|에게|으로|부터|까지|처럼|보다|만큼|이다|입니다|하는|하고|한다|하며|해서|되어|되는|된다|에는|에도|와는|과는|은|는|이|가|을|를|의|에|로|와|과|도|만)$/;

export const normName = (s) => String(s ?? "").toLowerCase().replace(/[\s_·?!/-]+/g, "");

export const isSingleAscii = (s) => /^[a-z0-9]$/i.test(String(s ?? "").trim());

const EN_FILLER = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "do", "does", "did", "done", "can", "could", "should", "would", "will", "may", "might", "must",
  "what", "where", "when", "why", "who", "which", "how", "many", "much",
  "we", "our", "us", "i", "my", "me", "you", "your", "it", "its", "they", "their", "them",
  "this", "that", "these", "those", "here", "there",
  "for", "about", "with", "from", "into", "onto", "over", "under", "of", "to", "in", "on", "at", "by", "as", "or", "and", "not", "no",
  "use", "used", "using", "make", "find", "show", "tell", "list", "get", "see", "know", "handle", "work", "works",
]);

const KO_FILLER = new Set((
  "지금 오늘 이제 다음 먼저 그냥 다시 좀 더 안 못 잘 또 꼭 이 그 저 이거 그거 저거 이게 그게 이걸 그걸 거 게 것 수 때 하나 둘 중에 있어 없어 있는 없는 "
  + "뭐 뭘 뭐가 뭐였지 무엇 무엇을 무슨 어떤 어떻게 왜 어디 어디에 언제 누가 얼마나 해 해야 해줘 하자 하고 한 할 하는 했어 했지 되나 돼 된 될 됐어 "
  + "줘 주고 주세요 줄래 봐 보자 보여 알려 그려 만들어 고쳐 찍어 싶어 시작하자"
).split(" "));

export function isFiller(word) {
  const w = String(word ?? "").toLowerCase().trim();
  return !w || EN_FILLER.has(w) || KO_FILLER.has(w);
}

function stemEnglish(tok) {
  if (!/^[a-z]{4,}$/.test(tok)) return null;
  if (tok.endsWith("ies") && tok.length >= 5) return `${tok.slice(0, -3)}y`;
  if (tok.endsWith("ing") && tok.length >= 6) {
    const base = tok.slice(0, -3);
    if (/([^lsfz])\1$/.test(base)) return base.slice(0, -1);
    return base;
  }
  if (tok.endsWith("ed") && tok.length >= 5) {
    const base = tok.slice(0, -2);
    if (base.endsWith("i")) return `${base.slice(0, -1)}y`;
    if (/([^lsfz])\1$/.test(base)) return base.slice(0, -1);
    return base;
  }
  if (tok.endsWith("es") && tok.length >= 5 && /(?:sh|ch|ss|x|z)es$/.test(tok)) {
    return tok.endsWith("ches") ? [tok.slice(0, -1), tok.slice(0, -2)] : tok.slice(0, -2);
  }
  if (tok.endsWith("s") && !tok.endsWith("ss") && !tok.endsWith("us") && !tok.endsWith("is") && tok.length >= 4) {
    return tok.slice(0, -1);
  }
  return null;
}

function splitCamel(raw) {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  if (spaced === raw) return [];
  return spaced.toLowerCase().split(/\s+/).filter((p) => p.length >= 2);
}

export function tokenize(text) {
  const rawStr = String(text ?? "");
  const clean = rawStr.replace(/[`'"()\[\]{}<>,.:;!?|/\\·…~「」『』@#%^&*+=]/g, " ");
  const rawTokens = clean.split(/\s+/).filter((t) => t.length >= 1);
  const out = [];
  for (const rawTok of rawTokens) {
    const tok = rawTok.toLowerCase();
    out.push(tok);

    const pushStem = (val) => {
      const st = stemEnglish(val);
      if (!st) return;
      for (const s of Array.isArray(st) ? st : [st]) {
        if (s && s !== val) out.push(s);
      }
    };

    // Split camelCase / PascalCase identifiers while keeping the full token.
    if (/[a-z][A-Z]/.test(rawTok) || /[A-Z]{2,}[a-z]/.test(rawTok)) {
      for (const sub of splitCamel(rawTok)) {
        out.push(sub);
        pushStem(sub);
      }
    }

    // Split snake_case / kebab-case identifiers while keeping the full token.
    if (tok.includes("_") || tok.includes("-")) {
      for (const sub of tok.split(/[_-]+/)) {
        if (sub.length >= 2) {
          out.push(sub);
          pushStem(sub);
        }
      }
    }

    // Strip Korean postpositions / endings.
    if (/[가-힣]/.test(tok) && tok.length >= 3) {
      const stem = tok.replace(KO_SUFFIX_RE, "");
      if (stem && stem !== tok && stem.length >= 1) out.push(stem);
    } else {
      pushStem(tok);
    }
  }
  return out;
}

export function ngrams(text, n = 2) {
  const s = String(text ?? "").toLowerCase().replace(/[^a-z0-9가-힣\u4e00-\u9fff\u3040-\u30ff]/g, "");
  const set = new Set();
  for (let i = 0; i <= s.length - n; i++) set.add(s.slice(i, i + n));
  return set;
}
