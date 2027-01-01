import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeXmlEntities, cleanLink, storySource, verifyPick, marketNamesIn, marketSource,
  resolveSource, sanitizeSource, MARKET_SOURCES, numberFacts, numberSupport, directionOf,
} from './source-links.mjs';

// A stand-in for headlineScore: words of the headline found in the text.
const score = (n, text) => {
  const hit = n.words.filter((w) => text.includes(w));
  return hit.length >= 2 ? hit.reduce((a, w) => a + w.length, 0) : null;
};
const A = { title: '태풍 하이선 북상', source: '연합뉴스', link: 'https://news.google.com/rss/articles/AAA?oc=5', words: ['태풍', '하이선', '북상'] };
const B = { title: '신형 로드스터 공개', source: '한겨레', link: 'https://news.google.com/rss/articles/BBB?oc=5', words: ['로드스터', '공개', '테슬라'] };

test('decodeXmlEntities handles named, decimal and hex, once', () => {
  assert.equal(decodeXmlEntities('a&amp;b&lt;c&#38;d&#x26;e'), 'a&b<c&d&e');
  assert.equal(decodeXmlEntities('&amp;lt;'), '&lt;');
  assert.equal(decodeXmlEntities('&bogus;'), '&bogus;');
});

test('cleanLink: decodes, keeps https only', () => {
  assert.equal(cleanLink('<![CDATA[https://news.google.com/rss/articles/X?oc=5&amp;hl=ko]]>'), 'https://news.google.com/rss/articles/X?oc=5&hl=ko');
  assert.equal(cleanLink('http://example.com/a'), '');
  assert.equal(cleanLink('javascript:alert(1)'), '');
  assert.equal(cleanLink(''), '');
  assert.equal(cleanLink(undefined), '');
});

test('storySource needs link, title and outlet', () => {
  assert.deepEqual(storySource(A), { title: A.title, outlet: '연합뉴스', url: A.link });
  assert.equal(storySource({ ...A, link: '' }), null);
  assert.equal(storySource({ ...A, source: '' }), null);
});

test('verifyPick: right headline passes, wrong or missing fails', () => {
  const c = [A, B];
  assert.equal(verifyPick('태풍 하이선이 북상 중이래요', c, 1, score).ok, true);
  assert.equal(verifyPick('태풍 하이선이 북상 중이래요', c, 2, score).ok, false); // card is not about B
  assert.equal(verifyPick('아무 얘기', c, 1, score).ok, false);
  assert.equal(verifyPick('태풍 하이선 북상', c, 3, score).ok, false);
  assert.equal(verifyPick('태풍 하이선 북상', c, 0, score).ok, false);
});

test('verifyPick: claimed headline loses clearly to another one', () => {
  const weak = { title: 'x', words: ['태풍', '출근'] };
  const strong = { title: 'y', words: ['태풍', '하이선', '북상'] };
  const r = verifyPick('태풍 하이선 북상 출근', [weak, strong], 1, score);
  assert.equal(r.ok, false);
  assert.match(r.why, /#2/);
});

test('marketSource: only 경제 cards naming an instrument in the brief', () => {
  const names = marketNamesIn(['삼성전자: 21만 원 — x', 'SK하이닉스: 127만 원 — x', '코스피: 2,500 — x', '원/달러 환율: 1,325원', '비트코인: 80,276달러']);
  assert.deepEqual(names, ['삼성전자', 'SK하이닉스', '코스피', '원/달러 환율', '비트코인']);
  const m = marketSource({ cat: '경제', title: 'SK하이닉스가 어제 3% 올랐대요' }, names);
  assert.equal(m.source.title, 'SK하이닉스 시세');
  assert.match(m.source.url, /000660/);
  assert.equal(marketSource({ cat: '경제', title: '환율이 내렸대요' }, names).source.url, MARKET_SOURCES['원/달러 환율'].url);
  assert.equal(marketSource({ cat: '경제', title: '비트코인이 올랐대요' }, names).source.outlet, 'Yahoo Finance');
  assert.ok(!marketSource({ cat: '음식', title: '삼성전자 구내식당' }, names).source);
  assert.ok(!marketSource({ cat: '경제', title: '월급 관리 어떻게 하세요?' }, names).source);
  assert.ok(!marketSource({ cat: '경제', title: '삼성전자가 올랐대요' }, ['코스피']).source); // not in the brief
  assert.equal(marketSource({ cat: '경제', title: '코스피와 삼성전자가 올랐대요' }, names).name, '코스피');
});

test('resolveSource: article, market, none', () => {
  const ctx = { candidates: [A, B], score, marketNames: ['삼성전자'] };
  const ok = resolveSource({ src: 1, cat: '날씨', title: '태풍 하이선 북상' }, { ...ctx, text: '태풍 하이선 북상' });
  assert.equal(ok.source.url, A.link);
  const bad = resolveSource({ src: 2, cat: '날씨', title: '태풍 하이선 북상' }, { ...ctx, text: '태풍 하이선 북상' });
  assert.equal(bad.source, undefined);
  assert.match(bad.why, /^no source/);
  const mk = resolveSource({ src: 0, cat: '경제', title: '삼성전자가 올랐대요' }, { ...ctx, text: '' });
  assert.equal(mk.source.outlet, '네이버 증권');
  const none = resolveSource({ src: 0, cat: '음식', title: '냉면' }, { ...ctx, text: '냉면' });
  assert.equal(none.source, undefined);
  // a market name must not turn a failed headline claim into a market link
  const failed = resolveSource({ src: 2, cat: '경제', title: '삼성전자가 올랐대요' }, { ...ctx, text: '삼성전자가 올랐대요' });
  assert.equal(failed.source, undefined);
  // a link-less story gives nothing
  assert.equal(resolveSource({ src: 1 }, { ...ctx, candidates: [{ ...A, link: '' }], text: '태풍 하이선 북상' }).source, undefined);
});

test('sanitizeSource keeps exactly title/outlet/url over https', () => {
  assert.deepEqual(sanitizeSource({ title: ' a ', outlet: 'b', url: 'https://x.com/a', extra: 1 }), { title: 'a', outlet: 'b', url: 'https://x.com/a' });
  assert.equal(sanitizeSource({ title: 'a', outlet: 'b', url: 'http://x.com' }), undefined);
  assert.equal(sanitizeSource({ title: '', outlet: 'b', url: 'https://x.com' }), undefined);
  assert.equal(sanitizeSource(null), undefined);
});

// --- a picked headline may pass on distinctive shared numbers ---------------
const norm = (s) => s.toLowerCase().replace(/\s+/g, '');
const INFL = { title: '올해 소비자물가 2.7%↑…3년 만에 최대 폭', words: ['소비자물가'], source: '연합뉴스', link: 'https://n.example/infl' };
const CARD = norm('지난해 물가가 2.7% 올랐대요, 뭐가 체감돼요? 상승 폭으로는 3년 만에 가장 컸대요.');

test('numberFacts: numbers keep their unit, spacing/commas/arrows normalised; weak ones are ignored', () => {
  assert.deepEqual([...numberFacts('소비자물가 2.7%↑…3년 만에 최대 폭').keys()].sort(), ['2.7%', '3년만에']);
  assert.deepEqual([...numberFacts('1,130 ㎞ 떨어진 76 억 원, 2.70퍼센트').keys()].sort(), ['1130km', '2.7%', '76억']);
  assert.equal(numberFacts('2027년 1위 20대 3명 5개 8월 4일').size, 0, 'dates, ranks, ages and plain counts are weak');
  assert.equal(numberFacts('2026 MBC 연예대상').size, 0, '2026mb is not 2026 megabytes');
  assert.equal(numberFacts('12.7%').has('2.7%'), false, 'a number glued to a longer one is not ours');
});

test('directionOf', () => {
  assert.deepEqual(directionOf('2.7%↑'), { up: true, down: false });
  assert.deepEqual(directionOf('물가가 내렸대요'), { up: false, down: true });
  assert.deepEqual(directionOf('오른쪽 길'), { up: false, down: false });
});

test('the 2027-01-01 물가 card passes on 2.7% + 3년 만에 + 물가', () => {
  const v = verifyPick(CARD, [A, INFL, B], 2, score);
  assert.equal(v.ok, true);
  assert.match(v.via, /2\.7%/);
  const r = resolveSource({ src: 2 }, { candidates: [A, INFL, B], score, text: CARD, marketNames: [] });
  assert.equal(r.source.url, INFL.link);
  assert.match(r.why, /numbers/);
});

test('number support: one number alone is not enough', () => {
  assert.equal(verifyPick(norm('올해 2.7% 올랐대요'), [INFL], 1, score).ok, false, 'a lone number, no shared word');
  assert.equal(verifyPick(norm('이자가 2.7% 붙는 적금이래요'), [INFL], 1, score).ok, false, 'same figure, another subject');
  assert.equal(verifyPick(norm('물가가 올랐대요'), [INFL], 1, score).ok, false, 'topic word without a number');
  assert.equal(verifyPick(norm('물가가 2.7% 올랐대요'), [INFL], 1, score).ok, true, 'one number + 물가 (inside 소비자물가)');
});

test('number support: weak numbers never count (dates, ranks, ages, counts)', () => {
  const h = { title: '2027년 1위 20대 3명 5개 8월 4일 소비자물가', words: ['소비자물가'] };
  assert.equal(verifyPick(norm('2027년 1위 20대 3명 5개 8월 4일 이야기'), [h], 1, score).ok, false);
  assert.equal(verifyPick(norm('2027년 물가 1위 20대 3명'), [h], 1, score).ok, false, 'weak numbers + topic word is still nothing');
});

test('number support: a different number or the opposite direction for the same thing fails', () => {
  assert.equal(verifyPick(norm('지난해 물가가 2.9% 올랐대요, 3년 만에 가장 컸대요'), [INFL], 1, score).ok, false, '2.9% vs 2.7%');
  assert.match(verifyPick(norm('지난해 물가가 2.9% 올랐대요, 3년 만에 가장 컸대요'), [INFL], 1, score).why, /2\.9%/);
  assert.equal(verifyPick(norm('지난해 물가가 2.7% 내렸대요, 3년 만에 가장 컸대요'), [INFL], 1, score).ok, false, 'fell vs rose');
  assert.equal(verifyPick(norm('물가가 2.7% 올랐대요, 5년 만에 처음이래요'), [INFL], 1, score).ok, false, '5년 만에 vs 3년 만에');
  assert.equal(numberSupport(INFL, norm('물가 2.7% 올랐대요')).conflict, undefined);
});

test('number support: another headline that matches or fits as well rejects the pick', () => {
  const other = { title: '서울 물가 2.7% 올라 3년 만에 최대', words: ['서울', '물가'] };
  // the same two numbers and 물가 fit both → ambiguous, no link
  assert.equal(verifyPick(CARD, [INFL, other], 1, score).ok, false);
  // a headline the words clearly match beats the numbers
  const words = { title: '물가 체감 상승 폭', words: ['물가', '체감', '상승'] };
  const r = verifyPick(CARD, [INFL, words], 1, score);
  assert.equal(r.ok, false);
  assert.match(r.why, /#2/);
  // an unrelated headline elsewhere in the brief does not matter
  assert.equal(verifyPick(CARD, [INFL, A, B], 1, score).ok, true);
});

test('number support: only the headline the model picked is relaxed', () => {
  // the card is fine for #2, but the model said #1 (a different story): no
  assert.equal(verifyPick(CARD, [A, INFL], 1, score).ok, false);
});

test('number support: round figures count half, temperatures not at all; 2-char and occasion words are no topic', () => {
  const donate = { title: '고래사어묵 해운대구에 성금 1천만 원 기탁', details: ['고래사어묵 1000만 원 후원'], words: ['x1', 'x2'] };
  assert.equal(verifyPick(norm('고래사어묵 부산진구에 1000만 원 후원'), [donate], 1, score).ok, false, '1000만 + brand is not enough');
  const cold = { title: '올겨울 최강 한파…서울 영하 13도', words: ['x1', 'x2'] };
  assert.equal(verifyPick(norm('새해 첫날 한파에 체감 영하 13도래요'), [cold], 1, score).ok, false, 'temperature + 한파');
  const snow = { title: '성탄절 호남 30cm 폭설', words: ['x1', 'x2'] };
  assert.equal(verifyPick(norm('성탄절에 충청에도 30cm 눈이 온대요'), [snow], 1, score).ok, false);
  const big = { title: '삼성전자, 76억 원 규모 공급 계약', words: ['x1', 'x2'] };
  assert.equal(verifyPick(norm('삼성전자가 76억 원짜리 계약을 땄대요'), [big], 1, score).ok, true, 'a non-round figure + the company name');
});

test('number support: details may supply the number', () => {
  const h = { title: '강풍 예보 새해 첫날 눈보라', details: ['새해 첫날 시속 126㎞ 눈보라 예고'], words: ['x1', 'x2'] };
  assert.equal(verifyPick(norm('새해 첫날 눈보라가 시속 126km래요'), [h], 1, score).ok, true, '126km + 눈보라');
});
