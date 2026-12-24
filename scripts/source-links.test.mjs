import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeXmlEntities, cleanLink, storySource, verifyPick, marketNamesIn, marketSource,
  resolveSource, sanitizeSource, MARKET_SOURCES,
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
