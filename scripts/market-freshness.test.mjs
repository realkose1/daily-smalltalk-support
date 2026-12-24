// node --test scripts/market-freshness.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  kstDate, isClosedDay, closedTradingDays, yahooMetaClose, yahooCandles, naverIndexCloses,
  naverDerivedPrevCloses, koreanCalendar, pickKoreanPair, finishedCandles,
} from './market-freshness.mjs';

const kst = (s) => Date.parse(`${s}+09:00`) / 1000; // 'YYYY-MM-DDTHH:MM' KST → epoch sec
const utc = (s) => Date.parse(`${s}Z`) / 1000;

// Real data of Thu 2026-12-24 (checked at 09:00 KST), trimmed.
const NAVER_KOSPI = [
  { localTradedAt: '2026-12-24', closePrice: '5,267.00', compareToPreviousClosePrice: '43.56' }, // open session
  { localTradedAt: '2026-12-23', closePrice: '5,223.44', compareToPreviousClosePrice: '50.03' },
  { localTradedAt: '2026-12-22', closePrice: '5,173.41', compareToPreviousClosePrice: '-116.93' },
  { localTradedAt: '2026-12-21', closePrice: '5,290.34', compareToPreviousClosePrice: '139.86' },
];
const NAVER_HYNIX = [
  { localTradedAt: '2026-12-24', closePrice: '1,190,000', compareToPreviousClosePrice: '13,000', compareToPreviousPrice: { code: '2' } },
  { localTradedAt: '2026-12-23', closePrice: '1,187,000', compareToPreviousClosePrice: '5,000', compareToPreviousPrice: { code: '2' } },
  { localTradedAt: '2026-12-22', closePrice: '1,170,000', compareToPreviousClosePrice: '-77,000', compareToPreviousPrice: { code: '5' } },
  { localTradedAt: '2026-12-21', closePrice: '1,247,000', compareToPreviousClosePrice: '22,000', compareToPreviousPrice: { code: '2' } },
];
const HYNIX_YAHOO = {
  timestamp: [utc('2026-12-18T00:00'), utc('2026-12-21T00:00'), utc('2026-12-22T00:00'), utc('2026-12-23T00:00'), utc('2026-12-24T00:00')],
  indicators: { quote: [{ close: [1225000, 1247000, 1182000, 1177000, null] }] },
};
// Nulls at the newest candles, as seen at 04:50 KST.
const KS11_YAHOO_NULLS = {
  timestamp: HYNIX_YAHOO.timestamp,
  indicators: { quote: [{ close: [5150.48, 5290.34, null, null, null] }] },
};

test('kstDate and isClosedDay: today only counts after 15:30 KST', () => {
  assert.equal(kstDate(kst('2026-12-24T04:50')), '2026-12-24');
  assert.equal(isClosedDay('2026-12-24', kst('2026-12-24T09:00')), false);
  assert.equal(isClosedDay('2026-12-24', kst('2026-12-24T15:29')), false);
  assert.equal(isClosedDay('2026-12-24', kst('2026-12-24T15:30')), true);
  assert.equal(isClosedDay('2026-12-23', kst('2026-12-24T04:50')), true);
  assert.equal(isClosedDay('2026-12-25', kst('2026-12-24T20:00')), false);
});

test('04:50 run with null candles: fills from Yahoo meta and Naver, quotes Wed vs Tue', () => {
  const now = kst('2026-12-24T04:50');
  const cal = koreanCalendar(now, NAVER_KOSPI.map((r) => r.localTradedAt), yahooCandles(HYNIX_YAHOO).map((c) => c.date));
  assert.deepEqual(cal, ['2026-12-21', '2026-12-22', '2026-12-23']);
  // Hynix candle for 12-23 present here, but test the null case: drop it, rely on meta + Naver.
  const candles = yahooCandles({ ...HYNIX_YAHOO, indicators: { quote: [{ close: [1225000, 1247000, null, null, null] }] } });
  const meta = yahooMetaClose({ regularMarketPrice: 1177000, regularMarketTime: kst('2026-12-23T15:30') });
  const cands = [
    ...candles.filter((c) => c.close != null),
    ...(meta ? [meta] : []),
    ...naverDerivedPrevCloses(NAVER_HYNIX.slice(1)), // newest finished row first
  ];
  const r = pickKoreanPair(now, cal, cands);
  assert.equal(r.last.date, '2026-12-23');
  assert.equal(r.last.close, 1177000);
  assert.equal(r.prev.date, '2026-12-22');
  assert.equal(r.prev.close, 1182000); // 1,187,000 - 5,000, NOT the after-hours 1,170,000
});

test('index: Naver rows give both closes while Yahoo is all null', () => {
  const now = kst('2026-12-24T04:50');
  const cal = koreanCalendar(now, NAVER_KOSPI.map((r) => r.localTradedAt), []);
  const r = pickKoreanPair(now, cal, [...naverIndexCloses(NAVER_KOSPI), ...yahooCandles(KS11_YAHOO_NULLS).filter((c) => c.close != null)]);
  assert.equal(r.last.close, 5223.44);
  assert.equal(r.prev.close, 5173.41);
  assert.equal(r.last.src, 'naver-index');
});

test('Yahoo-only calendar works when Naver is down; null candles still count as days', () => {
  const now = kst('2026-12-24T04:50');
  const dates = yahooCandles(KS11_YAHOO_NULLS).map((c) => c.date);
  const cal = koreanCalendar(now, [], dates);
  assert.deepEqual(cal.slice(-2), ['2026-12-22', '2026-12-23']);
  // Only 12-21 has a candle, no meta: nothing for 12-23 → omitted rather than quoting 12-21.
  const r = pickKoreanPair(now, cal, yahooCandles(KS11_YAHOO_NULLS).filter((c) => c.close != null));
  assert.ok(r.skip);
});

test('Sunday run quotes Friday vs Thursday', () => {
  const now = kst('2026-12-27T04:50'); // Sunday
  const rows = [
    { localTradedAt: '2026-12-26' }, // never exists on a Saturday; sanity: ignored below
  ].slice(1).concat([
    { localTradedAt: '2026-12-24', closePrice: '5,267.00' },
    { localTradedAt: '2026-12-23', closePrice: '5,223.44' },
    { localTradedAt: '2026-12-22', closePrice: '5,173.41' },
  ]);
  // Friday 12-25 was a holiday (Christmas) in Korea: so Thu 12-24 is the latest session.
  const cal = koreanCalendar(now, rows.map((r) => r.localTradedAt), []);
  const r = pickKoreanPair(now, cal, naverIndexCloses(rows));
  assert.equal(r.last.date, '2026-12-24');
  assert.equal(r.prev.date, '2026-12-23');
});

test('weekend: Friday vs Thursday', () => {
  const now = kst('2026-12-20T04:50'); // Sunday
  const rows = [
    { localTradedAt: '2026-12-18', closePrice: '5,150.48' },
    { localTradedAt: '2026-12-17', closePrice: '5,100.00' },
    { localTradedAt: '2026-12-16', closePrice: '5,000.00' },
  ];
  const cal = koreanCalendar(now, rows.map((r) => r.localTradedAt), []);
  const r = pickKoreanPair(now, cal, naverIndexCloses(rows));
  assert.deepEqual([r.last.date, r.prev.date], ['2026-12-18', '2026-12-17']);
});

test('holiday gap: the previous close is the session before the holiday', () => {
  const now = kst('2026-12-29T04:50'); // Tue after the 12-25 holiday... 12-28 Mon traded
  const rows = [
    { localTradedAt: '2026-12-28', closePrice: '5,300.00' },
    { localTradedAt: '2026-12-24', closePrice: '5,267.00' }, // 12-25 holiday, 12-26/27 weekend
  ];
  const cal = koreanCalendar(now, rows.map((r) => r.localTradedAt), []);
  const r = pickKoreanPair(now, cal, naverIndexCloses(rows));
  assert.deepEqual([r.last.date, r.prev.date], ['2026-12-28', '2026-12-24']);
});

test('a missing middle candle never pairs across the gap', () => {
  const now = kst('2026-12-24T04:50');
  const cal = ['2026-12-21', '2026-12-22', '2026-12-23'];
  const r = pickKoreanPair(now, cal, [
    { date: '2026-12-21', close: 1247000, src: 'yahoo' },
    { date: '2026-12-23', close: 1177000, src: 'yahoo-meta' },
  ]);
  assert.match(r.skip, /previous session 2026-12-22/);
});

test('daytime run: an in-progress session is ignored, meta before 15:30 is not a close', () => {
  const now = kst('2026-12-24T11:00');
  assert.deepEqual(closedTradingDays(['2026-12-22', '2026-12-23', '2026-12-24'], now), ['2026-12-22', '2026-12-23']);
  assert.equal(yahooMetaClose({ regularMarketPrice: 1190000, regularMarketTime: kst('2026-12-24T10:58') }), null);
  const m = yahooMetaClose({ regularMarketPrice: 1177000, regularMarketTime: kst('2026-12-23T15:30') });
  assert.deepEqual([m.date, m.close], ['2026-12-23', 1177000]);
});

test('nothing fresh anywhere → omitted', () => {
  const now = kst('2026-12-24T04:50');
  const r = pickKoreanPair(now, ['2026-12-22', '2026-12-23'], [{ date: '2026-12-18', close: 1225000, src: 'yahoo' }]);
  assert.match(r.skip, /no close for 2026-12-23/);
  assert.ok(pickKoreanPair(now, [], []).skip);
});

test('derived previous close handles a falling row by sign or code', () => {
  const d = naverDerivedPrevCloses(NAVER_HYNIX.slice(1));
  assert.deepEqual(d.map((p) => [p.date, p.close]), [['2026-12-22', 1182000], ['2026-12-21', 1247000]]);
  const unsigned = naverDerivedPrevCloses([
    { localTradedAt: '2026-12-22', closePrice: '1,170,000', compareToPreviousClosePrice: '77,000', compareToPreviousPrice: { code: '5' } },
    { localTradedAt: '2026-12-21' },
  ]);
  assert.equal(unsigned[0].close, 1247000);
});

test('24h assets: the still-moving newest candle is not a close', () => {
  const now = kst('2026-12-24T04:50');
  const btc = yahooCandles({
    timestamp: [utc('2026-12-21T00:00'), utc('2026-12-22T00:00'), utc('2026-12-23T00:00'), utc('2026-12-24T00:00')],
    indicators: { quote: [{ close: [44984, 47983, null, 47043] }] },
  });
  // 12-24 is moving and 12-23 is not over yet (it ends 09:00 KST): last two finished are 12-21 and 12-22.
  assert.deepEqual(finishedCandles(btc, now).map((c) => c.close), [44984, 47983]);
  assert.deepEqual(finishedCandles(btc.slice(2), now), []);
  const fx = yahooCandles({
    timestamp: [utc('2026-12-21T00:00'), utc('2026-12-22T00:00'), utc('2026-12-23T00:00'), utc('2026-12-24T00:00')],
    indicators: { quote: [{ close: [1342.4, 1331.5, 1336.3, 1334.9] }] },
  });
  assert.deepEqual(finishedCandles(fx, now).map((c) => c.close), [1342.4, 1331.5]);
});
