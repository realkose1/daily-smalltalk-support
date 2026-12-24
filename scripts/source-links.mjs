// Pure logic for the per-card "related article" source (generate.mjs has
// top-level side effects, so it is never imported by the tests).
//
// Contract with the app: an optional `source: { title, outlet, url }` on a
// topic, url always https. The field is left out entirely when there is no
// trustworthy source — a button that opens the WRONG article is worse than
// none. The model only says which numbered headline a card came from (`src`,
// 0 = none, stripped before writing); the code then checks that the card's
// own text really matches that headline before attaching its article.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// "&amp;" → "&", "&#38;" → "&", "&#x26;" → "&". One pass, so "&amp;lt;" → "&lt;".
export function decodeXmlEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// The text of an RSS <link> element (CDATA or plain), decoded, trimmed. Only a
// well-formed https URL is kept; anything else is '' (= no link).
export function cleanLink(raw) {
  const t = decodeXmlEntities(String(raw ?? '').replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')).trim();
  try {
    const u = new URL(t);
    return u.protocol === 'https:' && u.hostname ? u.href : '';
  } catch {
    return '';
  }
}

// A story's source: its own representative article (the first, best-covered
// item — the one whose headline the brief shows). null when it has no usable
// link, title or outlet.
export function storySource(story) {
  const url = cleanLink(story?.link);
  const title = String(story?.title ?? '').replace(/\s+/g, ' ').trim();
  const outlet = String(story?.source ?? '').replace(/\s+/g, ' ').trim();
  return url && title && outlet ? { title, outlet, url } : null;
}

// Does the card's text really carry the headline `n`? `score(n, text)` is
// generate.mjs's headlineScore (null = no match). Beyond matching at all, the
// claimed headline must not lose clearly to another one: a card about story B
// that the model numbered as story A would otherwise pass on a couple of
// shared words.
export function verifyPick(text, candidates, idx, score, { margin = 1.5 } = {}) {
  const n = candidates[idx - 1];
  if (!n) return { ok: false, why: `number ${idx} is not in the brief` };
  const mine = score(n, text);
  if (mine == null) return { ok: false, why: `card text does not carry headline #${idx} "${n.title}"` };
  let better = null;
  candidates.forEach((o, i) => {
    if (i === idx - 1) return;
    const s = score(o, text);
    if (s != null && s > mine * margin && (!better || s > better.s)) better = { i: i + 1, s, o };
  });
  if (better) return { ok: false, why: `card matches headline #${better.i} "${better.o.title}" (${better.s}) far better than #${idx} (${mine})` };
  return { ok: true, n };
}

// Market cards: numbers come from getMarkets, not from a headline, so they
// link to a stable page for that instrument. `name` is the label getMarkets
// prefixes its lines with.
export const MARKET_SOURCES = {
  '삼성전자': { re: /삼성전자/, title: '삼성전자 시세', outlet: '네이버 증권', url: 'https://m.stock.naver.com/domestic/stock/005930/total' },
  'SK하이닉스': { re: /SK\s?하이닉스|하이닉스/, title: 'SK하이닉스 시세', outlet: '네이버 증권', url: 'https://m.stock.naver.com/domestic/stock/000660/total' },
  '코스피': { re: /코스피/, title: '코스피 지수', outlet: '네이버 증권', url: 'https://m.stock.naver.com/domestic/index/KOSPI/total' },
  '원/달러 환율': { re: /환율|원\s?\/\s?달러/, title: '원/달러 환율', outlet: '네이버 증권', url: 'https://m.stock.naver.com/marketindex/exchange/FX_USDKRW' },
  '비트코인': { re: /비트코인/, title: '비트코인 시세 (BTC-USD)', outlet: 'Yahoo Finance', url: 'https://finance.yahoo.com/quote/BTC-USD/' },
};

// Names of the instruments the brief actually carried (lines look like
// "삼성전자: 21만 원 — …"); a card can only be a market card for those.
export function marketNamesIn(lines) {
  return (lines || []).map((l) => String(l).split(':')[0].trim()).filter((n) => MARKET_SOURCES[n]);
}

// A 경제 card without a headline: its TITLE must name an instrument that was
// in the brief; when it names several, the one mentioned first.
export function marketSource(card, available) {
  if (card?.cat !== '경제') return { why: 'not a 경제 card' };
  const title = String(card.title ?? '');
  const hits = (available || [])
    .map((name) => ({ name, at: title.search(MARKET_SOURCES[name].re) }))
    .filter((h) => h.at >= 0)
    .sort((a, b) => a.at - b.at);
  if (!hits.length) return { why: 'title names no market instrument from the brief' };
  const { title: t, outlet, url } = MARKET_SOURCES[hits[0].name];
  return { source: { title: t, outlet, url }, name: hits[0].name };
}

// Decide one card's source. `card.src` is the model's number (0/absent = none).
// Returns { source?, why }; `why` is the log line's reason or description.
export function resolveSource(card, { candidates, score, text, marketNames }) {
  const idx = Number.isInteger(card?.src) ? card.src : 0;
  if (idx > 0) {
    const v = verifyPick(text, candidates, idx, score);
    if (!v.ok) return { why: `no source — ${v.why}` };
    const source = storySource(v.n);
    return source ? { source, why: `${source.outlet} ${source.title}` } : { why: `no source — headline #${idx} has no usable link/outlet` };
  }
  const m = marketSource(card, marketNames);
  if (m.source) return { source: m.source, why: `${m.source.outlet} ${m.source.title} (market)` };
  return { why: `no source — no headline used${card?.cat === '경제' ? `; ${m.why}` : ''}` };
}

// Final guard before writing: exactly {title, outlet, url}, all non-empty
// strings, https. Anything else → undefined (the field is omitted).
export function sanitizeSource(s) {
  if (!s || typeof s !== 'object') return undefined;
  const { title, outlet, url } = s;
  if (![title, outlet, url].every((v) => typeof v === 'string' && v.trim())) return undefined;
  return cleanLink(url) ? { title: title.trim(), outlet: outlet.trim(), url: cleanLink(url) } : undefined;
}
