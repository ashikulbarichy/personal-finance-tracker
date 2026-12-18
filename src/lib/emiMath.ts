/* ============================================================================
 * EMI math: the only place that works out what a plan has paid, has left and
 * asks for next. Nothing here is stored; it all comes from the plan and its
 * linked transactions.
 * Keep this file free of runtime imports: tests/emiMath.test.ts runs it in Node.
 * ========================================================================= */

export interface EmiTerms {
  total_amount: number;
  months: number;
  first_due_date: string;       // 'YYYY-MM-DD'
  paid_before: number;          // months 1..n paid before tracking started
  cash_price: number | null;
  closed_at: string | null;
}
export interface EmiPayment {
  emi_number: number | null;    // 0 = upfront
  amount: number;
  charge_amount: number | null;
  transaction_date: string;
}
export interface EmiDue { number: number; due: string; amount: number }

export interface EmiStatus {
  upfront: number;
  charges: number;
  paid: number;                 // installments only: no upfront, no charges
  left: number;
  paidCount: number;
  unpaid: EmiDue[];             // in order
  next: EmiDue | null;
  finished: boolean;
  fullCost: number;
  extraCost: number | null;     // fullCost − cash_price
}

const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Equal amounts rounded down to 2 decimals; the last one takes the remainder. */
export function spread(total: number, count: number): number[] {
  if (!(count > 0)) return [];
  const cents = Math.round(total * 100);
  const each = Math.floor(cents / count);
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? cents - each * (count - 1) : each) / 100);
}

/** Due date of month n. The 31st becomes the last day of a shorter month. */
export function emiDueDate(firstDue: string, n: number): string {
  const [y, m, d] = firstDue.split('-').map(Number);
  const index = y * 12 + (m - 1) + (n - 1);
  const year = Math.floor(index / 12), month = index % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${pad(month + 1)}-${pad(Math.min(d, lastDay))}`;
}

/** "4/12", or "upfront" for number 0. */
export const emiPart = (number: number, months: number) =>
  (number === 0 ? 'upfront' : `${number}/${Math.max(months, number)}`);
export const emiLabel = (number: number, months: number) => `EMI ${emiPart(number, months)}`;

export function emiStatus(plan: EmiTerms, payments: EmiPayment[], asOf?: Date): EmiStatus {
  const total = Number(plan.total_amount);
  const months = Number(plan.months);
  const cutoff = asOf ? localDay(asOf) : null;
  const counted = asOf ? payments.filter((p) => new Date(p.transaction_date) <= asOf) : payments;
  const closed = plan.closed_at != null && !(asOf && new Date(plan.closed_at) > asOf);

  let upfront = 0, charges = 0, paid = 0;
  const used = new Set<number>();
  spread(total, months).slice(0, Number(plan.paid_before)).forEach((amount, i) => {
    if (cutoff && emiDueDate(plan.first_due_date, i + 1) > cutoff) return;
    used.add(i + 1);
    paid += amount;
  });
  counted.forEach((p) => {
    charges += Number(p.charge_amount ?? 0);
    const n = Number(p.emi_number ?? 0);
    if (n < 1) { upfront += Number(p.amount); return; }
    used.add(n);
    paid += Number(p.amount);
  });
  upfront = money(upfront); charges = money(charges); paid = money(paid);

  const left = closed ? 0 : Math.max(0, money(total - paid));
  const finished = closed || left < 0.005;

  let unpaid: EmiDue[] = [];
  let next: EmiDue | null = null;
  if (!finished) {
    const numbers = Array.from({ length: months }, (_, i) => i + 1).filter((n) => !used.has(n));
    const amounts = spread(left, numbers.length);
    unpaid = numbers.map((number, i) => ({ number, due: emiDueDate(plan.first_due_date, number), amount: amounts[i] }));
    next = unpaid[0] ?? { number: Math.max(months, ...used) + 1, due: emiDueDate(plan.first_due_date, months), amount: left };
  }

  const fullCost = money(upfront + charges + (closed ? paid : Math.max(total, paid)));
  return {
    upfront, charges, paid, left, paidCount: used.size, unpaid, next, finished, fullCost,
    extraCost: plan.cash_price == null ? null : money(fullCost - Number(plan.cash_price)),
  };
}
