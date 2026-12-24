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

// "오늘"/"어제"/"12월 22일(화)" for an instant, relative to nowSec (KST dates).
export function dayLabel(epochSec, nowSec) {
  const d = new Date(epochSec * 1000 + KST_MS);
  const wd = ['일', '월', '화', '수', '목', '금', '토'][d.getUTCDay()];
  const key = kstDate(epochSec);
  if (key === kstDate(nowSec)) return '오늘';
  if (key === kstDate(nowSec - 86400)) return '어제';
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${wd})`;
}

// Time-of-day word for an instant, in KST ("새벽" for 00-05h, ...).
export function timeWord(epochSec) {
  const h = Math.floor(kstMinuteOfDay(epochSec) / 60);
  return h < 6 ? '새벽' : h < 12 ? '오전' : h < 18 ? '오후' : '저녁';
}

const BTC_MAX_AGE = 3 * 3600; // BTC trades around the clock: a price older than this is stale
const FX_FRESH_AGE = 6 * 3600; // FX on a weekday
const FX_TIME_WORD_AGE = 12 * 3600; // older than this → quote by date, not "오늘 새벽"

// Bitcoin: the latest price against the price 24h earlier (hourly candles).
// Never a "종가". Returns {price, label, ref} or {skip}.
export function btcQuote(nowSec, meta, hourly) {
  const price = meta?.regularMarketPrice;
  const t = meta?.regularMarketTime;
  if (!(price > 0) || !t) return { skip: 'no latest price' };
  if (nowSec - t > BTC_MAX_AGE) return { skip: `latest price is ${Math.round((nowSec - t) / 3600)}h old` };
  // The hourly candle whose end (t+1h) is nearest to 24h before the latest
  // tick, within 2h; its close is the price at that moment.
  let best = null;
  for (const c of hourly) {
    if (c.close == null || c.t == null) continue;
    const gap = Math.abs(c.t + 3600 - (t - 86400));
    if (gap <= 7200 && (!best || gap < best.gap)) best = { gap, close: c.close, t: c.t + 3600 };
  }
  if (!best) return { skip: 'no hourly price 24h earlier' };
  return { price, ref: best.close, label: `${dayLabel(t, nowSec)} ${timeWord(t)}`, asOf: t, refAt: best.t };
}

// USD/KRW trades Mon-Fri. Latest price against the close of the previous daily
// candle. Labelled "오늘 새벽" when fresh, by the candle's own date (e.g.
// "12월 26일(금)") when the market is shut. Returns {price, label, ref, refLabel} or {skip}.
export function fxQuote(nowSec, meta, candles) {
  const price = meta?.regularMarketPrice;
  const t = meta?.regularMarketTime;
  if (!(price > 0) || !t) return { skip: 'no latest price' };
  const age = nowSec - t;
  if (age < -600) return { skip: 'latest price is in the future' };
  // A newer candle than the latest price means the price is stale.
  if (candles.some((c) => c.t > t && c.t <= nowSec)) return { skip: 'a newer daily candle exists than the latest price' };
  if (age > FX_FRESH_AGE) {
    // Only acceptable across the weekly close: last tick Friday night (UTC) or
    // the weekend, and no more than ~3 days old.
    const d = new Date(t * 1000);
    const dow = d.getUTCDay();
    const weekendClose = (dow === 5 && d.getUTCHours() >= 19) || dow === 6 || dow === 0;
    if (!weekendClose || age > 3.5 * 86400) return { skip: `latest price is ${Math.round(age / 3600)}h old on a trading day` };
  }
  const cur = [...candles].reverse().find((c) => c.t <= t);
  if (!cur) return { skip: 'no daily candle for the latest price' };
  const prev = [...candles].reverse().find((c) => c.t < cur.t && c.close != null);
  if (!prev) return { skip: 'no previous daily close' };
  const label = age <= FX_TIME_WORD_AGE ? `${dayLabel(t, nowSec)} ${timeWord(t)}` : dayLabel(cur.t, nowSec);
  return { price, ref: prev.close, label, refLabel: dayLabel(prev.t, nowSec), asOf: t };
}
