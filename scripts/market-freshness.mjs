// Pure date/pairing logic for the market lines (generate.mjs has top-level
// side effects, so it is never imported by the tests).
//
// Why this exists: the deck is generated at 04:50 KST, when Yahoo's daily
// candles for the newest Korean sessions are still null. Taking "the last two
// non-null candles" quoted closes from days ago ("SK하이닉스가 화요일에 내렸다"
// on a Thursday, 2026-12-24) and silently compared across gaps. Rule now: find
// the latest COMPLETED Korean trading day, require a close for that day AND the
// trading day right before it from the same kind of source, else say nothing.

const KST_MS = 9 * 3600 * 1000;
export const KR_CLOSE_MINUTE = 15 * 60 + 30; // KRX regular session ends 15:30 KST

const pad = (n) => String(n).padStart(2, '0');

// 'YYYY-MM-DD' of an epoch-seconds instant, in KST.
export function kstDate(epochSec) {
  const d = new Date(epochSec * 1000 + KST_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
const kstMinuteOfDay = (epochSec) => {
  const d = new Date(epochSec * 1000 + KST_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

// A Korean session dated `date` is finished at `nowSec` unless it is today and
// it is still before 15:30 KST (or it lies in the future).
export function isClosedDay(date, nowSec) {
  const today = kstDate(nowSec);
  if (date > today) return false;
  if (date < today) return true;
  return kstMinuteOfDay(nowSec) >= KR_CLOSE_MINUTE;
}

// Trading days seen (any order, may repeat, may include today's open session)
// → sorted ascending list of the ones that are completed.
export function closedTradingDays(dates, nowSec) {
  return [...new Set(dates.filter(Boolean))].filter((d) => isClosedDay(d, nowSec)).sort();
}

// Yahoo `meta` carries the official close even while the daily candle is
// still null. Only trust it when it belongs to a finished session: a price
// stamped before 15:30 KST on its own date is an intraday tick.
export function yahooMetaClose(meta) {
  const price = meta?.regularMarketPrice;
  const t = meta?.regularMarketTime;
  if (!(price > 0) || !t) return null;
  if (kstMinuteOfDay(t) < KR_CLOSE_MINUTE) return null;
  return { date: kstDate(t), close: price, src: 'yahoo-meta' };
}

// Yahoo candles → [{date, close}] with null closes KEPT as close=null, so the
// timestamps still count as trading days for the calendar.
export function yahooCandles(res) {
  const ts = res?.timestamp || [];
  const cl = res?.indicators?.quote?.[0]?.close || [];
  return ts.map((t, i) => ({ t, date: kstDate(t), close: cl[i] ?? null }));
}

const num = (s) => {
  const n = Number(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

// Naver index rows (newest first) → official closes of the index per date.
export function naverIndexCloses(rows) {
  return (rows || [])
    .map((r) => ({ date: r.localTradedAt, close: num(r.closePrice), src: 'naver-index' }))
    .filter((p) => p.date && p.close > 0);
}

// Naver STOCK rows: a past row's closePrice is NOT the official KRX close
// (it includes after-hours trading), but closePrice - compareToPreviousClosePrice
// of a row IS the official close of the row before it. So the only thing taken
// from stock rows is that derived previous close, dated by the next-older row.
export function naverDerivedPrevCloses(rows) {
  const out = [];
  const list = rows || [];
  for (let i = 0; i + 1 < list.length; i++) {
    const close = num(list[i].closePrice);
    let diff = num(list[i].compareToPreviousClosePrice);
    const code = String(list[i].compareToPreviousPrice?.code ?? '');
    if (close == null || diff == null) continue;
    if ((code === '4' || code === '5') && diff > 0) diff = -diff;
    if ((code === '1' || code === '2') && diff < 0) diff = -diff;
    const prev = close - diff;
    const date = list[i + 1].localTradedAt;
    if (date && prev > 0) out.push({ date, close: prev, src: 'naver-prev' });
  }
  return out;
}

// Calendar of finished Korean sessions: Naver's KOSPI rows when we have them
// (they skip weekends and holidays by construction), otherwise every date seen
// on Yahoo's Korean candles, null or not.
export function koreanCalendar(nowSec, naverDates, yahooDates) {
  const naver = closedTradingDays(naverDates || [], nowSec);
  return naver.length >= 2 ? naver : closedTradingDays(yahooDates || [], nowSec);
}

// candidates: [{date, close, src}] in priority order (first wins per date).
// Returns {last, prev} when BOTH the latest finished session and the one right
// before it have a close, else {skip: reason}.
export function pickKoreanPair(nowSec, calendar, candidates) {
  if (calendar.length < 2) return { skip: 'no trading calendar' };
  const lastDay = calendar[calendar.length - 1];
  const prevDay = calendar[calendar.length - 2];
  const find = (day) => {
    const c = candidates.find((p) => p.date === day && p.close > 0);
    return c ? { date: day, close: c.close, src: c.src } : null;
  };
  const last = find(lastDay);
  const prev = find(prevDay);
  if (!last) return { skip: `no close for ${lastDay}` };
  if (!prev) return { skip: `no close for previous session ${prevDay}` };
  return { last, prev };
}

// 24h markets (BTC, USD/KRW) are not on the Korean calendar. A daily candle is
// a close only once its day is over; the newest candle at 04:50 KST is still
// moving. Returns the last two finished candles, [] when fewer than two.
export function finishedCandles(candles, nowSec) {
  const done = candles.filter((c) => c.close != null && c.t != null && c.t + 86400 <= nowSec);
  return done.length >= 2 ? done.slice(-2) : [];
}
