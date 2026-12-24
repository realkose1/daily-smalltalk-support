// node --test scripts/market-freshness.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  kstDate, isClosedDay, closedTradingDays, yahooMetaClose, yahooCandles, naverIndexCloses,
  naverDerivedPrevCloses, koreanCalendar, pickKoreanPair, btcQuote, fxQuote, dayLabel, timeWord,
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

// Simulated 04:50 KST runs for the 24h / weekday markets.
const NOW_THU = kst('2026-12-24T04:50');
const NOW_SUN = kst('2026-12-27T04:50');
const NOW_MON = kst('2026-12-28T04:50');
const hourlyAround = (endSec, price) => // hourly candles for the 5 days before endSec, close = price + hour index
  Array.from({ length: 120 }, (_, i) => ({ t: endSec - (120 - i) * 3600, close: price + i }));

test('BTC 04:50 Thursday: latest price vs 24h earlier, worded 오늘 새벽, never 종가', () => {
  const metaT = NOW_THU - 120; // two minutes old
  const q = btcQuote(NOW_THU, { regularMarketPrice: 47043.82, regularMarketTime: metaT }, hourlyAround(metaT, 46000));
  assert.equal(q.label, '오늘 새벽');
  assert.equal(q.price, 47043.82);
  assert.ok(Math.abs(q.refAt - (metaT - 86400)) <= 7200);
  assert.ok(q.ref > 46000 && q.ref < 46120);
});

test('BTC on Sunday and Monday 04:50 is the same shape; a stale BTC price is omitted', () => {
  for (const now of [NOW_SUN, NOW_MON]) {
    const t = now - 600;
    assert.equal(btcQuote(now, { regularMarketPrice: 1, regularMarketTime: t }, hourlyAround(t, 100)).label, '오늘 새벽');
  }
  const old = NOW_THU - 5 * 3600;
  assert.match(btcQuote(NOW_THU, { regularMarketPrice: 1, regularMarketTime: old }, hourlyAround(old, 100)).skip, /old/);
  assert.match(btcQuote(NOW_THU, { regularMarketPrice: 1, regularMarketTime: NOW_THU - 60 }, []).skip, /24h earlier/);
});

const fxCandles = (dates, closes) => dates.map((d, i) => ({ t: utc(`${d}T00:00`), close: closes[i] }));

test('FX 04:50 Thursday: latest price vs Wed 12-22 close, labelled 오늘 새벽', () => {
  const candles = fxCandles(['2026-12-21', '2026-12-22', '2026-12-23'], [1342.4, 1331.5, null]);
  const q = fxQuote(NOW_THU, { regularMarketPrice: 1334.9, regularMarketTime: NOW_THU - 60 }, candles);
  assert.equal(q.label, '오늘 새벽');
  assert.equal(q.ref, 1331.5);
  assert.equal(q.refLabel, '12월 22일(화)');
});

test('FX Sunday 04:50: Friday date, no "오늘"/"어제"; Monday 04:50 likewise', () => {
  const candles = fxCandles(['2026-12-23', '2026-12-24', '2026-12-25'], [1336, 1335, null]);
  const lastTick = utc('2026-12-25T21:58'); // Friday night UTC
  for (const now of [NOW_SUN, NOW_MON]) {
    const q = fxQuote(now, { regularMarketPrice: 1338, regularMarketTime: lastTick }, candles);
    assert.equal(q.label, '12월 25일(금)');
    assert.equal(q.ref, 1335);
  }
});

test('FX: a stale price is omitted (newer candle exists, or old on a weekday)', () => {
  const candles = fxCandles(['2026-12-22', '2026-12-23'], [1331, null]);
  assert.match(fxQuote(NOW_THU, { regularMarketPrice: 1, regularMarketTime: utc('2026-12-22T20:00') }, candles).skip, /newer daily candle/);
  const weekday = fxCandles(['2026-12-21', '2026-12-22'], [1342, null]);
  assert.match(fxQuote(NOW_THU, { regularMarketPrice: 1, regularMarketTime: utc('2026-12-22T09:00') }, weekday).skip, /old on a trading day/);
});

test('labels: dayLabel and timeWord at a simulated 04:50 KST Thursday', () => {
  assert.equal(dayLabel(kst('2026-12-23T15:30'), NOW_THU), '어제');
  assert.equal(dayLabel(kst('2026-12-22T15:30'), NOW_THU), '12월 22일(화)');
  assert.deepEqual([4, 8, 14, 21].map((h) => timeWord(kst(`2026-12-24T${String(h).padStart(2, '0')}:00`))), ['새벽', '오전', '오후', '저녁']);
});

test('Korean stocks at a simulated 04:50 KST with null candles quote 어제(Wed) vs Tue', () => {
  const cal = koreanCalendar(NOW_THU, NAVER_KOSPI.map((r) => r.localTradedAt), []);
  const r = pickKoreanPair(NOW_THU, cal, [
    { date: '2026-12-23', close: 1177000, src: 'yahoo-meta' },
    ...naverDerivedPrevCloses(NAVER_HYNIX.slice(1)),
  ]);
  assert.equal(dayLabel(kst(`${r.last.date}T12:00`), NOW_THU), '어제');
  assert.equal(dayLabel(kst(`${r.prev.date}T12:00`), NOW_THU), '12월 22일(화)');
});
