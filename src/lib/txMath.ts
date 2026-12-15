/* ============================================================================
 * Transaction money math: the only place that combines amount, charge and rate.
 * ----------------------------------------------------------------------------
 *  - `amount` and `charge_amount` are in the account's currency (`currency`).
 *  - A charge is on top of what you spend or send, and comes out of what you
 *    receive. On a transfer only the sending leg has one.
 *  - `entry_rate` = units of `original_currency` per 1 unit of `currency`.
 *  - `custom_rate` = units of `custom_rate_currency` per 1 unit of `currency`.
 * Keep this file free of runtime imports: tests/txMath.test.ts runs it in Node.
 * ========================================================================= */

/** The money columns of a transaction as they are saved. */
export interface MoneyFields {
  amount: number;
  currency: string;
  charge_amount: number | null;
  original_amount: number | null;
  original_currency: string | null;
  entry_rate: number | null;
  custom_rate: number | null;
  custom_rate_currency: string | null;
}

/** What the read helpers need from a row. */
export type TxMoney = Omit<MoneyFields, 'entry_rate'> & { type: 'income' | 'expense' };

/** 1 unit of <code> = n units of the default currency (see manualRates.ts). */
type Rates = Record<string, number>;

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/* ── Reading saved rows ─────────────────────────────────────────────────── */

const chargeOf = (t: Pick<TxMoney, 'charge_amount'>) => Number(t.charge_amount ?? 0);

/** Account currency: what an expense cost, or what an income brought in. */
export const totalOf = (t: Pick<TxMoney, 'type' | 'amount' | 'charge_amount'>) =>
  round2(Number(t.amount) + (t.type === 'income' ? -chargeOf(t) : chargeOf(t)));

/** Change to the account balance. Must match the DB's apply_transaction_delta(). */
export const balanceDelta = (t: Pick<TxMoney, 'type' | 'amount' | 'charge_amount'>) =>
  (t.type === 'income' ? totalOf(t) : -totalOf(t));

/** 1 unit of the row's currency in `base`: its own rate first, then the manual one. */
export function reportRate(
  t: Pick<TxMoney, 'currency' | 'custom_rate' | 'custom_rate_currency'>,
  base: string,
  rates: Rates,
): number | null {
  if (!t.currency || t.currency === base) return 1;
  const own = Number(t.custom_rate ?? 0);
  if (own > 0 && t.custom_rate_currency === base) return own;
  return rates[t.currency] || null;
}

/** The amount in `base`, without the charge. A missing rate counts as 1, like convertManual. */
export function amountIn(t: TxMoney, base: string, rates: Rates): number {
  // Typed in the base currency: use exactly what was typed.
  if (t.original_amount != null && t.original_currency === base) return Number(t.original_amount);
  return Number(t.amount) * (reportRate(t, base, rates) ?? 1);
}

/** The charge in `base`. */
export const chargeIn = (t: TxMoney, base: string, rates: Rates) =>
  chargeOf(t) * (reportRate(t, base, rates) ?? 1);

/** totalOf(), in `base`. */
export const totalIn = (t: TxMoney, base: string, rates: Rates) =>
  amountIn(t, base, rates) + (t.type === 'income' ? -chargeIn(t, base, rates) : chargeIn(t, base, rates));

/* ── Building rows to save ──────────────────────────────────────────────── */

/** `entryRate` = units of the typed currency per 1 unit of the account's currency. */
export const convertEntry = (typed: number, entryRate: number) => round2(typed / entryRate);

const customRate = (rate: number | null, currency: string, base: string) =>
  (currency !== base && rate ? { custom_rate: rate, custom_rate_currency: base } : { custom_rate: null, custom_rate_currency: null });

/** Money columns for an expense or income. */
export function entryMoney(o: {
  typed: number;
  typedCurrency: string;
  currency: string;         // the account's
  charge: number | null;    // in the account's currency
  entryRate: number | null; // typed currency per 1 account currency
  baseRate: number | null;  // base per 1 account currency
  base: string;
}): MoneyFields {
  const converted = o.typedCurrency !== o.currency && o.entryRate != null;
  return {
    amount: converted ? convertEntry(o.typed, o.entryRate!) : o.typed,
    currency: o.currency,
    charge_amount: o.charge,
    original_amount: converted ? o.typed : null,
    original_currency: converted ? o.typedCurrency : null,
    entry_rate: converted ? o.entryRate : null,
    ...customRate(converted && o.typedCurrency === o.base ? o.entryRate : o.baseRate, o.currency, o.base),
  };
}

/** Money columns for both legs of a transfer. The charge stays on the sending leg. */
export function transferMoney(o: {
  amount: number;
  from: string;
  to: string;
  charge: number | null;    // in `from`
  entryRate: number | null; // `from` per 1 `to`
  baseRate: number | null;  // base per 1 `from`; only needed when neither side is base
  base: string;
}): { out: MoneyFields; in: MoneyFields } {
  const crossing = o.from !== o.to && o.entryRate != null;
  const fromToBase = o.from === o.base ? 1 : crossing && o.to === o.base ? 1 / o.entryRate! : o.baseRate;
  const toToBase = crossing ? (fromToBase == null ? null : fromToBase * o.entryRate!) : fromToBase;
  return {
    out: {
      amount: o.amount, currency: o.from, charge_amount: o.charge,
      original_amount: null, original_currency: null, entry_rate: null,
      ...customRate(fromToBase, o.from, o.base),
    },
    in: {
      amount: crossing ? convertEntry(o.amount, o.entryRate!) : o.amount, currency: o.to, charge_amount: null,
      original_amount: crossing ? o.amount : null,
      original_currency: crossing ? o.from : null,
      entry_rate: crossing ? o.entryRate : null,
      ...customRate(toToBase, o.to, o.base),
    },
  };
}

/** Convert split lines so they add up to the converted total; the last line takes the rounding. */
export function convertSplits(typed: number[], entryRate: number): number[] {
  const out = typed.map((n) => convertEntry(n, entryRate));
  if (!out.length) return out;
  const total = convertEntry(typed.reduce((s, n) => s + n, 0), entryRate);
  const others = out.slice(0, -1).reduce((s, n) => s + n, 0);
  out[out.length - 1] = round2(total - others);
  return out;
}
