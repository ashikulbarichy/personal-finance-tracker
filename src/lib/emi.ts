/* ============================================================================
 * EMI plans: every write. A payment is an ordinary expense with `emi_plan_id`
 * and `emi_number`, so balances, reports and budgets need nothing special.
 * ========================================================================= */
import { supabase } from './supabase';
import { nowInTZ, tzLocalToUTC } from './dateUtils';
import { emiDueDate, spread } from './emiMath';
import { loadManualRates } from './manualRates';
import { formatMoney } from './money';
import { entryMoney } from './txMath';
import type { EmiPlan } from '../components/emi/useEmiPlans';
import type { Database } from './database.types';

type PlanInsert = Database['public']['Tables']['emi_plans']['Insert'];
type PlanUpdate = Database['public']['Tables']['emi_plans']['Update'];
type TxInsert = Database['public']['Tables']['transactions']['Insert'];

export type EmiResult = { error: string | null };
/** Who is saving, and how their dates and reports work. */
export interface EmiContext { userId: string; timezone: string; base: string }

/** Like formatMoney, but shows paisa when there are some. */
export const emiMoney = (n: number, cur: string, sign = false) =>
  formatMoney(n, cur, { ...(sign && { sign }), ...(!Number.isInteger(n) && { decimals: 2 }) });

const changed = () => window.dispatchEvent(new Event('ft-data-changed'));
const done = (error: { message: string } | null): EmiResult => {
  if (!error) changed();
  return { error: error?.message ?? null };
};

/** Run a write; a dropped connection becomes an error message, not a rejected promise. */
async function attempt<T extends EmiResult>(write: () => Promise<T>): Promise<T> {
  // Everything but `error` is optional in T, so a bare error is a complete result.
  try { return await write(); } catch (e) { return { error: e instanceof Error ? e.message : 'Something went wrong' } as T; }
}

/** Today keeps the current time; any other day is saved at noon. */
function paidAt(date: string, timezone: string): string {
  const now = nowInTZ(timezone);
  return tzLocalToUTC(now.slice(0, 10) === date ? now : `${date}T12:00`, timezone);
}

interface PaymentInput { number: number; amount: number; charge?: number | null; accountId: string; date: string }

function paymentRow(
  ctx: EmiContext,
  plan: { id: string; name: string; currency: string; category_id?: string | null; payee_id?: string | null },
  p: PaymentInput,
): TxInsert {
  return {
    user_id: ctx.userId,
    account_id: p.accountId,
    category_id: plan.category_id ?? null,
    payee_id: plan.payee_id ?? null,
    ...entryMoney({
      typed: p.amount, typedCurrency: plan.currency, currency: plan.currency, charge: p.charge || null, entryRate: null,
      baseRate: loadManualRates(ctx.userId)[plan.currency] || null, base: ctx.base,
    }),
    type: 'expense',
    title: plan.name,
    transaction_date: paidAt(p.date, ctx.timezone),
    timezone: ctx.timezone,
    emi_plan_id: plan.id,
    emi_number: p.number,
  };
}

/** The payee with this name, created if it's new. '' means no payee. */
export async function payeeIdFor(userId: string, name: string, known: { id: string; name: string }[]): Promise<{ id: string | null; error: string | null }> {
  const wanted = name.trim();
  if (!wanted) return { id: null, error: null };
  const existing = known.find((p) => p.name.trim().toLowerCase() === wanted.toLowerCase());
  if (existing) return { id: existing.id, error: null };
  const { data, error } = await supabase.from('payees').insert({ user_id: userId, name: wanted }).select('id').single();
  return { id: data?.id ?? null, error: error ? `Couldn't add the payee: ${error.message}` : null };
}

/** Create a plan with its upfront payment and, if asked, the months already paid. All or nothing. */
export async function createEmi(ctx: EmiContext, o: {
  plan: Omit<PlanInsert, 'id' | 'user_id'> & { account_id: string; purchased_on: string };
  upfront: { amount: number; accountId: string } | null;
  /** Months 1..n to add as expenses, each on its due date. */
  addMonths: number;
}): Promise<EmiResult & { id?: string }> {
  return attempt<EmiResult & { id?: string }>(async () => {
    const { data: plan, error } = await supabase.from('emi_plans').insert({ ...o.plan, user_id: ctx.userId }).select('*').single();
    if (error || !plan) return { error: error?.message ?? 'The plan could not be saved' };

    const rows: TxInsert[] = [];
    if (o.upfront) rows.push(paymentRow(ctx, plan, { number: 0, amount: o.upfront.amount, accountId: o.upfront.accountId, date: o.plan.purchased_on }));
    spread(Number(plan.total_amount), plan.months).slice(0, o.addMonths).forEach((amount, i) => {
      rows.push(paymentRow(ctx, plan, { number: i + 1, amount, accountId: o.plan.account_id, date: emiDueDate(plan.first_due_date, i + 1) }));
    });
    if (rows.length) {
      const saved = await attempt(async () => ({ error: (await supabase.from('transactions').insert(rows)).error?.message ?? null }));
      if (saved.error) {
        const undone = await attempt(async () => {
          // The insert may have reached the server even though the reply didn't.
          const tx = await supabase.from('transactions').delete().eq('emi_plan_id', plan.id);
          if (tx.error) return { error: tx.error.message };
          return { error: (await supabase.from('emi_plans').delete().eq('id', plan.id)).error?.message ?? null };
        });
        if (undone.error) changed();
        return { error: undone.error
          ? `The payments couldn't be saved (${saved.error}), and the new plan couldn't be removed either. Delete “${plan.name}” from the EMI page before trying again.`
          : `Nothing was saved: ${saved.error}` };
      }
    }
    changed();
    return { error: null, id: plan.id };
  });
}

export const updateEmi = (planId: string, patch: PlanUpdate) =>
  attempt(async () => done((await supabase.from('emi_plans').update(patch).eq('id', planId)).error));

export interface PayResult extends EmiResult {
  /** The payment itself was saved, even if closing the plan then failed. */
  saved?: boolean;
  paidOff?: boolean;
}

/** Pay one month, or with `rest` pay everything that's left and close the plan. */
export async function payEmi(ctx: EmiContext, plan: EmiPlan, p: PaymentInput & { rest?: boolean }): Promise<PayResult> {
  return attempt<PayResult>(async () => {
    const row = paymentRow(ctx, plan, p);
    const { error } = await supabase.from('transactions').insert(row);
    if (error) {
      if (error.code !== '23505') return { error: error.message };
      changed(); // paid from somewhere else: show it
      return { error: `Month ${p.number} is already paid` };
    }
    if (p.rest) {
      // Closed at the payment's own time; that is how closedByPayment() tells this from "Close plan".
      const closed = await attempt(async () => ({
        error: (await supabase.from('emi_plans').update({ closed_at: row.transaction_date }).eq('id', plan.id)).error?.message ?? null,
      }));
      if (closed.error) {
        changed();
        return { error: "Payment saved, but the plan couldn't be closed. Use Close plan.", saved: true };
      }
    }
    changed();
    return { error: null, saved: true, paidOff: p.rest || p.amount >= plan.status.left - 0.005 };
  });
}

/** Closed by "Pay the rest", rather than by "Close plan". */
export const closedByPayment = (plan: EmiPlan) =>
  plan.closed_at != null && plan.payments.some((p) => new Date(p.transaction_date).getTime() === new Date(plan.closed_at!).getTime());

/** Count an expense that already exists as month `number`. No balance changes. */
export const linkPayment = (planId: string, number: number, transactionId: string) =>
  attempt<EmiResult>(async () => {
    const { data, error } = await supabase.from('transactions').update({ emi_plan_id: planId, emi_number: number })
      .eq('id', transactionId).is('emi_plan_id', null).select('id');
    if (error?.code === '23505') { changed(); return { error: `Month ${number} is already paid` }; }
    if (!error && !data?.length) { changed(); return { error: 'That expense was deleted or is already in a plan' }; }
    return done(error);
  });

export const unlinkPayment = (transactionId: string) =>
  attempt(async () => done((await supabase.from('transactions').update({ emi_plan_id: null, emi_number: null }).eq('id', transactionId)).error));

export const closeEmi = (planId: string) => updateEmi(planId, { closed_at: new Date().toISOString() });
export const reopenEmi = (planId: string) => updateEmi(planId, { closed_at: null });

/** Removes the plan; the database unlinks its payments, which stay as ordinary expenses. */
export const deleteEmi = (planId: string) =>
  attempt(async () => done((await supabase.from('emi_plans').delete().eq('id', planId)).error));
