/* ============================================================================
 * Market exchange rates, used only to pre-fill the rate on a new entry.
 * ----------------------------------------------------------------------------
 * Source: open.er-api.com (no key, updated once a day). Its terms require a
 * visible link wherever the rates are shown: see RATES_LINK.
 * These never touch the user's own rates on the Currencies page.
 * ========================================================================= */
import { useCallback, useEffect, useState } from 'react';
import type { ManualRates } from './manualRates';

const URL_USD = 'https://open.er-api.com/v6/latest/USD';
const CACHE_KEY = 'ft-live-rates';
const RETRY_KEY = 'ft-live-rates-retry';
const RETRY_AFTER_MS = 20 * 60_000; // the service's rate-limit window
const TIMEOUT_MS = 5000;
const DAY_MS = 86_400_000;

export const RATES_LINK = { href: 'https://www.exchangerate-api.com', text: 'Rates By Exchange Rate API' };

/** `rates` are units per 1 USD; times are epoch milliseconds. */
interface LiveRates { rates: Record<string, number>; updated: number; next: number }

function readCache(): LiveRates | null {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
    return v && typeof v.rates === 'object' && v.rates && Number(v.updated) > 0 ? v : null;
  } catch {
    return null;
  }
}
const retryAt = () => { try { return Number(localStorage.getItem(RETRY_KEY)) || 0; } catch { return 0; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode: works without the cache */ } };

async function download(): Promise<LiveRates> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(URL_USD, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`Exchange rates: HTTP ${res.status}`);
    const body = await res.json();
    if (body?.result !== 'success' || !body.rates) throw new Error('Exchange rates: unexpected response');
    const updated = Number(body.time_last_update_unix) * 1000 || Date.now();
    const live = { rates: body.rates, updated, next: Number(body.time_next_update_unix) * 1000 || updated + DAY_MS };
    store(CACHE_KEY, JSON.stringify(live));
    return live;
  } catch (e) {
    store(RETRY_KEY, String(Date.now() + RETRY_AFTER_MS));
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

let inflight: Promise<LiveRates> | null = null;

/** Cached market rates, refreshed in the background while `active`. Never blocks. */
export function useLiveRates(active: boolean): { live: LiveRates | null; failed: boolean } {
  const [live, setLive] = useState<LiveRates | null>(readCache);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    const cached = readCache();
    setLive(cached);
    setFailed(false);
    if (cached && Date.now() < cached.next) return;
    if (Date.now() < retryAt()) { setFailed(true); return; }
    let on = true;
    inflight ??= download().finally(() => { inflight = null; });
    inflight.then((v) => { if (on) setLive(v); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [active]);
  return { live, failed };
}

/** 1 `a` = `rate` `b`: the market rate, else the user's Currencies page, else null. */
export function latestRate(a: string, b: string, base: string, manual: ManualRates, live: LiveRates | null) {
  const la = live?.rates[a], lb = live?.rates[b];
  if (live && la && lb) return { rate: lb / la, source: 'live' as const, date: live.updated };
  const of = (c: string) => (c === base ? 1 : manual[c]);
  const ma = of(a), mb = of(b);
  return ma && mb ? { rate: ma / mb, source: 'manual' as const, date: 0 } : null;
}

const tidy = (n: number, digits: number) => String(Number(n.toPrecision(digits)));

export interface RateInput {
  /** Reads "1 `left` = `text` `right`". */
  left: string;
  right: string;
  text: string;
  placeholder: string;
  /** Where the number came from. */
  note: string;
  /** True when a market rate is on show, so the source must be credited. */
  credit: boolean;
  /** True when the number isn't simply the latest one. */
  edited: boolean;
  /** True while it is still the rate loaded from a saved entry. */
  saved: boolean;
  /** Units of `x` per 1 `y`, or null when the field is empty or invalid. */
  per: (x: string, y: string) => number | null;
  set: (text: string) => void;
  /** Go back to the latest rate. */
  reset: () => void;
  /** Show a saved rate (units of `x` per 1 `y`), or an empty field for null. */
  load: (x: string, y: string, rate: number | null) => void;
}

const pairKey = (a: string, b: string) => [a, b].sort().join('/');

/**
 * One editable exchange rate between `a` and `b`. Untouched, it follows the
 * latest rate (including one that arrives late); typed or loaded values stick
 * to their pair, so switching currency shows the latest rate for the new one.
 */
export function useRateInput(
  a: string, b: string, base: string, manual: ManualRates, market: { live: LiveRates | null; failed: boolean },
): RateInput {
  const [own, setOwn] = useState<{ key: string; left: string; right: string; text: string; saved: boolean } | null>(null);
  const key = pairKey(a, b);
  const latest = a === b ? null : latestRate(a, b, base, manual, market.live);

  // Stronger currency on the left, so it reads "1 USD = 122 BDT" either way.
  const aLeft = latest ? latest.rate >= 1 : b === 'BDT' || (a !== 'BDT' && b === base);
  const mine = own?.key === key ? own : null;
  const left = mine?.left || (aLeft ? a : b);
  const right = mine?.right || (aLeft ? b : a);
  const latestText = latest ? tidy(left === a ? latest.rate : 1 / latest.rate, 6) : '';
  const text = mine ? mine.text : latestText;
  const value = Number(text);

  const note = mine
    ? mine.saved ? (mine.text ? 'Saved rate' : 'No rate saved on this entry') : 'Your rate'
    : latest?.source === 'live'
      ? `Market rate, ${new Date(latest.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
      : `${market.failed ? 'Market rate unavailable. ' : ''}${latest ? 'Your Currencies page rate' : 'Enter the rate'}`;

  return {
    left, right, text, note,
    placeholder: latestText || 'Enter rate',
    credit: !mine && latest?.source === 'live',
    edited: !!mine,
    saved: !!mine?.saved,
    per: (x, y) => {
      if (x === y) return 1;
      if (text.trim() === '' || !Number.isFinite(value) || value <= 0) return null;
      if (x === right && y === left) return value;
      return x === left && y === right ? 1 / value : null;
    },
    set: (t) => setOwn({ key, left, right, text: t, saved: false }),
    reset: useCallback(() => setOwn(null), []),
    load: useCallback((x: string, y: string, rate: number | null) => {
      const k = pairKey(x, y);
      if (!rate) setOwn({ key: k, left: '', right: '', text: '', saved: true });
      else if (rate >= 1) setOwn({ key: k, left: y, right: x, text: tidy(rate, 10), saved: true });
      else setOwn({ key: k, left: x, right: y, text: tidy(1 / rate, 10), saved: true });
    }, []),
  };
}
