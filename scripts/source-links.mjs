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

// Words too generic to identify a story on their own. generate.mjs's keyWords
// skips them; here they are the source of "topical" evidence for a number match.
export const GENERIC_WORDS = new Set(
  ('공개 출시 발표 신형 신제품 차세대 국내 한국 세계 최초 최대 최고 최악 역대 올해 내년 오늘 어제 내일 이번 ' +
   '감독 선수 경기 시즌 승리 우승 결승 전망 이유 시장 가격 판매 예약 시작 공식 정식 기술 제품 ' +
   '서비스 투자 개최 성공 주가 하락 상승 급등 급락 반등 확대 강화 가속 본격 추진 연속 만에 나는 있는 없는 ' +
   '하는 위한 대한 통해 관련 이후 앞둔 앞두고 직후 개막 프로야구 프로축구 프로농구 프로배구 1위 드라마 영화 예능 ' +
   '음악 앨범 콘서트 공연 시청률 예매율 흥행 스마트폰 노트북 자동차 전기차 신차 코스피 금리 물가 주식 증시 경제 ai pc').split(' '),
);

// Of those, the ones that still say WHAT a card is about (물가 inside
// 소비자물가, 금리, 코스피, 영화 …) — not time words, verbs of change or words
// so common they sit in a dozen stories (시장, 경기, 서비스).
const NOT_TOPICAL = new Set(
  ('공개 출시 발표 신형 신제품 차세대 국내 한국 세계 최초 최대 최고 최악 역대 올해 내년 오늘 어제 내일 이번 ' +
   '감독 선수 경기 시즌 전망 이유 시장 가격 판매 예약 시작 공식 정식 기술 제품 서비스 투자 개최 성공 ' +
   '하락 상승 급등 급락 반등 확대 강화 가속 본격 추진 연속 만에 나는 있는 없는 하는 위한 대한 통해 관련 ' +
   '이후 앞둔 앞두고 직후 개막 1위 경제 ai pc').split(' '),
);
// Occasions everything is "about" on the day (new year's, Christmas): no topic.
const OCCASION = new Set('성탄절 크리스마스 새해 연말 연초 연휴 명절 설연휴 추석 설날 주말 휴일 올겨울 겨울철 한파 폭설 강추위 날씨'.split(' '));
const TOPICAL_GENERIC = [...GENERIC_WORDS].filter((w) => !NOT_TOPICAL.has(w));

const PARTICLE = /(에서|에게|으로|부터|까지|에도|에선|이라|라는|은|는|이|가|을|를|의|에|도|와|과|로|만)$/;

// Distinctive numbers of a text, each WITH its unit, normalised (spaces,
// thousands commas, ㎞→km, 퍼센트→%, trailing zeros; ↑ ↓ are not part of them).
// Strong: a percentage, a magnitude (조 억 만), a measure (km kg 원 달러 도 …),
// or "N년/개월/주/일 만에" (도 = temperature is kept only to catch conflicts). Weak and ignored: dates, ages, plain counts (1위,
// 2027년, 20대, 3명, 5개) — they repeat across unrelated stories.
// → Map(key → unit), e.g. { '2.7%' → '%', '3년만에' → '년만에' }.
const MANEUN = /(\d+)(년|개월|주|일|시간)만에/g;
const STRONG = /(\d[\d,]*(?:\.\d+)?)(퍼센트포인트|%p|퍼센트|%|조|억|만(?!에)|km|㎞|kg|㎏|톤|cm|㎝|mm|㎜|㎡|℃|°c|도(?!움)|원(?![칙래인장조료내서])|달러|gb|tb|mb|kwh|mah|인치)(?![a-z])/g;
const UNIT_ALIAS = { '㎞': 'km', '㎏': 'kg', '㎝': 'cm', '㎜': 'mm', '퍼센트': '%', '퍼센트포인트': '%p', '℃': '도', '°c': '도' };
export function numberFacts(...texts) {
  const out = new Map();
  for (const raw of texts.flat()) {
    const t = String(raw ?? '').toLowerCase().replace(/\s+/g, '');
    for (const m of t.matchAll(MANEUN)) out.set(`${Number(m[1])}${m[2]}만에`, `${m[2]}만에`);
    // a number glued to a longer one ("12.7", "1,2") is not ours: check the char before
    for (const m of t.matchAll(STRONG)) {
      if (/\d[.,]?$/.test(t.slice(Math.max(0, m.index - 2), m.index))) continue;
      const unit = UNIT_ALIAS[m[2]] ?? m[2];
      const n = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(n)) out.set(`${n}${unit}`, unit);
    }
  }
  return out;
}

// Which way a text says something moved. A headline "2.7%↑" and a card that
// says it fell are about different facts, whatever numbers they share.
const UP = /↑|▲|올랐|오른다|오르|올라|올려|상승|증가|늘었|늘어|급등|뛰었|치솟|인상|웃돌/;
const DOWN = /↓|▼|내렸|내린다|내려|하락|감소|줄었|줄어|급락|떨어|인하|낮아|밑돌/;
export function directionOf(text) {
  const t = String(text ?? '');
  return { up: UP.test(t), down: DOWN.test(t) };
}

// Evidence that `text` (lowercase, no spaces) is about headline `n` although
// headlineScore found too few key words — a generic subject like 물가 leaves
// none ("지난해 물가가 2.7% 올랐대요" under "올해 소비자물가 2.7%↑…3년 만에 최대 폭").
// Accepted only when distinctive numbers carry it: two distinct strong numbers,
// or one (not a round figure like 1000만) plus a shared topical word (a non-generic headline term of 3+ characters, or a
// generic subject word such as 물가 found in both). Never when the card gives a
// different number for a unit the headline also counts in (2.9% vs 2.7%), or
// the opposite direction. The headline's '같은 소식' details may supply numbers.
// → { ok, shared: [numbers], topics: [words], points, conflict? }
const ROUND = /^[1-9]0+(?=\D)/; // 10 20 100 1000 … followed by its unit
export function numberSupport(n, text) {
  const t = String(text ?? '').toLowerCase().replace(/\s+/g, '');
  const head = numberFacts(n?.title);
  const allowed = new Map([...head, ...numberFacts(n?.details || [])]);
  const card = numberFacts(t);
  // Temperatures ("영하 20도") repeat across every cold-weather story: they
  // never count as support, only as a conflict when they differ.
  const shared = [...card].filter(([k, u]) => allowed.has(k) && u !== '도').map(([k]) => k);
  const res = { ok: false, shared, topics: [], points: 0 };
  for (const unit of new Set(card.values())) {
    const a = [...allowed].filter(([, u]) => u === unit).map(([k]) => k);
    const c = [...card].filter(([, u]) => u === unit).map(([k]) => k);
    if (a.length && !c.some((k) => allowed.has(k))) return { ...res, conflict: `card says ${c.join('/')}, headline ${a.join('/')}` };
  }
  const hd = directionOf(n?.title);
  const cd = directionOf(t);
  if ((hd.up && !hd.down && cd.down) || (hd.down && !hd.up && cd.up)) return { ...res, conflict: 'opposite direction' };
  const title = String(n?.title ?? '').toLowerCase().replace(/\[[^\]]*\]/g, ' ');
  const topics = new Set();
  for (let w of title.match(/[가-힣a-z0-9]+/g) || []) {
    if (w.length > 2) w = w.replace(PARTICLE, '');
    // 2-character words (영하, 전국, 서울, 한파) sit in a dozen stories a day
    if (w.length < 3 || /^\d+/.test(w) || GENERIC_WORDS.has(w) || OCCASION.has(w)) continue;
    if (t.includes(w)) topics.add(w);
  }
  const tight = title.replace(/\s+/g, '');
  for (const w of TOPICAL_GENERIC) if (w.length >= 2 && tight.includes(w) && t.includes(w)) topics.add(w);
  res.topics = [...topics];
  // A round figure (10%, 100억, 1000만 원) recurs in unrelated stories of the
  // same company or sector: it counts half.
  const weight = shared.reduce((sum, k) => sum + (ROUND.test(k) ? 0.5 : 1), 0);
  res.points = weight + res.topics.length;
  res.ok = weight >= 2 || (weight >= 1 && res.topics.length >= 1);
  return res;
}

// Does the card's text really carry the headline `n`? `score(n, text)` is
// generate.mjs's headlineScore (null = no match). Beyond matching at all, the
// claimed headline must not lose clearly to another one: a card about story B
// that the model numbered as story A would otherwise pass on a couple of
// shared words. When the words do not match (null) the headline the model
// itself picked may still pass on distinctive shared numbers (numberSupport) —
// but then no other headline may match at all or be supported as well.
export function verifyPick(text, candidates, idx, score, { margin = 1.5 } = {}) {
  const n = candidates[idx - 1];
  if (!n) return { ok: false, why: `number ${idx} is not in the brief` };
  const mine = score(n, text);
  if (mine == null) {
    const sup = numberSupport(n, text);
    const fail = (extra) => ({ ok: false, why: `card text does not carry headline #${idx} "${n.title}"${extra ? ` (${extra})` : ''}` });
    if (!sup.ok) return fail(sup.conflict);
    for (let i = 0; i < candidates.length; i++) {
      if (i === idx - 1) continue;
      const o = candidates[i];
      const s = score(o, text);
      if (s != null) return { ok: false, why: `card matches headline #${i + 1} "${o.title}" (${s}); #${idx} only by numbers` };
      const os = numberSupport(o, text);
      if (os.ok && os.points >= sup.points) return { ok: false, why: `numbers fit headline #${i + 1} "${o.title}" as well as #${idx}` };
    }
    return { ok: true, n, via: `numbers ${[...sup.shared, ...sup.topics].join(', ')}` };
  }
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
    return source ? { source, why: `${source.outlet} ${source.title}${v.via ? ` (${v.via})` : ''}` } : { why: `no source — headline #${idx} has no usable link/outlet` };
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
