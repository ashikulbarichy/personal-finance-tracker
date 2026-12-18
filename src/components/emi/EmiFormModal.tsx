import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Wallet } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { useUserPrefs } from '../../contexts/UserPrefsContext';
import { nowInTZ } from '../../lib/dateUtils';
import { createEmi, emiMoney, payeeIdFor, updateEmi } from '../../lib/emi';
import { emiDueDate, emiStatus, spread } from '../../lib/emiMath';
import { currencySymbol } from '../../lib/money';
import { parseDay } from '../../lib/recurring';
import { round2 } from '../../lib/txMath';
import { Button, Chip, EmptyState, Field, Input, ListSkeleton, Modal, Select, cx, useToast } from '../ui';
import type { EmiPlan } from './useEmiPlans';
import type { Database } from '../../lib/database.types';

type Account = Pick<Database['public']['Tables']['accounts']['Row'], 'id' | 'name' | 'type' | 'currency'>;
type Named = { id: string; name: string };

/** Carried over from a half-filled New transaction form. */
export interface EmiInitial { name: string; cashPrice: string; payee: string; categoryId: string; accountId: string }

const MONTHS = [3, 6, 9, 12, 18, 24, 36];
const CARDS = new Set(['credit_card', 'virtual_card']);
const longDate = (s: string) => parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const toText = (n: number) => String(round2(n));

/** Create or edit a plan. Mount it only while it's open, so it always starts fresh. */
export function EmiFormModal({ plan, initial, onClose, onSaved }: {
  plan?: EmiPlan;
  initial?: EmiInitial;
  onClose: () => void;
  onSaved: (planId: string) => void;
}) {
  const { user } = useAuth();
  const userId = user?.id;
  const { timezone, defaultCurrency: base } = useUserPrefs();
  const navigate = useNavigate();
  const toast = useToast();

  /* ── Choices ── */
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Named[]>([]);
  const [payees, setPayees] = useState<Named[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  /* ── Values ── */
  const [f, setF] = useState(() => ({
    name: plan?.name ?? initial?.name ?? '',
    total: plan ? toText(plan.total_amount) : '',
    months: String(plan?.months ?? 12),
    monthly: plan ? toText(spread(plan.total_amount, plan.months)[0]) : '',
    accountId: plan?.account_id ?? initial?.accountId ?? '',
    firstDue: plan?.first_due_date ?? emiDueDate(nowInTZ(timezone).slice(0, 10), 2),
    categoryId: plan?.category_id ?? initial?.categoryId ?? '',
    payee: initial?.payee ?? '',
    purchasedOn: plan?.purchased_on ?? nowInTZ(timezone).slice(0, 10),
    cashPrice: plan?.cash_price != null ? toText(plan.cash_price) : initial?.cashPrice ?? '',
    upfront: '',
    upfrontFrom: '', // '' = the chosen card
    paidBefore: '0',
    addPaid: false,
  }));
  const [dueTouched, setDueTouched] = useState(!!plan);
  const [moreOpen, setMoreOpen] = useState(!!initial && !!(initial.cashPrice || initial.payee || initial.categoryId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => setF((prev) => ({ ...prev, ...patch }));

  const planPayee = plan?.payee_id;
  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    const [acc, cat, pay] = await Promise.all([
      supabase.from('accounts').select('id, name, type, currency').eq('user_id', userId).eq('is_active', true).order('name'),
      supabase.from('categories').select('id, name').eq('user_id', userId).eq('type', 'expense').order('name'),
      supabase.from('payees').select('id, name').eq('user_id', userId).order('name'),
    ]);
    const failed = acc.error ?? cat.error ?? pay.error;
    setLoadError(failed?.message ?? null);
    if (!failed) {
      setAccounts((acc.data ?? []) as Account[]);
      setCategories(cat.data ?? []);
      setPayees(pay.data ?? []);
      const name = planPayee && pay.data?.find((p) => p.id === planPayee)?.name;
      if (name) setF((prev) => ({ ...prev, payee: name }));
    }
    setLoading(false);
  }, [userId, planPayee]);
  useEffect(() => { load(); }, [load]);

  /* ── Accounts: cards first, then the rest except investments ── */
  const payable = accounts.filter((a) => a.type !== 'investment');
  const options = [...payable.filter((a) => CARDS.has(a.type)), ...payable.filter((a) => !CARDS.has(a.type))]
    .filter((a) => !plan || a.currency === plan.currency);
  const archived = plan?.account_id && plan.card && !plan.card.is_active ? { id: plan.account_id, name: plan.card.name } : null;
  const card = options.find((a) => a.id === f.accountId);
  const cardName = card?.name ?? (archived?.id === f.accountId ? archived.name : undefined);
  const cur = plan?.currency ?? card?.currency ?? base;
  const sameCurrency = options.filter((a) => a.currency === cur);
  const upfrontFrom = sameCurrency.some((a) => a.id === f.upfrontFrom) ? f.upfrontFrom : card?.id ?? '';

  /* ── Numbers ── */
  const total = round2(Number(f.total) || 0);
  const months = Number(f.months);
  const monthsOk = f.months.trim() !== '' && Number.isInteger(months) && months >= 2 && months <= 120;
  const amounts = total > 0 && monthsOk ? spread(total, months) : [];
  const cashPrice = f.cashPrice.trim() === '' ? null : round2(Number(f.cashPrice));
  const upfront = f.upfront.trim() === '' ? 0 : round2(Number(f.upfront));
  const paidBefore = plan ? plan.paid_before : f.paidBefore.trim() === '' ? 0 : Number(f.paidBefore);
  const paidAmount = round2(amounts.slice(0, Math.max(0, paidBefore)).reduce((s, n) => s + n, 0));

  const monthlyFor = (t: string, m: string) => {
    const n = Number(m);
    return Number(t) > 0 && Number.isInteger(n) && n >= 2 && n <= 120 ? toText(spread(round2(Number(t)), n)[0]) : '';
  };
  const setTotal = (t: string) => set({ total: t, monthly: monthlyFor(t, f.months) });
  // Whichever of total and monthly was typed first stays put until months is valid.
  const setMonths = (m: string) => {
    const n = Number(m);
    const valid = Number.isInteger(n) && n >= 2 && n <= 120;
    if (!valid) set({ months: m });
    else if (Number(f.total) > 0) set({ months: m, monthly: monthlyFor(f.total, m) });
    else set({ months: m, total: Number(f.monthly) > 0 ? toText(Number(f.monthly) * n) : f.total });
  };
  const setMonthly = (m: string) => set({ monthly: m, ...(monthsOk && { total: Number(m) > 0 ? toText(Number(m) * months) : '' }) });

  /** Why this can't be saved, and whether that field is under "More details". */
  const problem = (): { text: string; more?: boolean } | null => {
    if (!f.name.trim()) return { text: 'What did you buy? Enter a name.' };
    if (!(total > 0)) return { text: 'Total payment must be above 0.' };
    if (!monthsOk) return { text: 'Months must be a whole number from 2 to 120.' };
    if (!(amounts[0] > 0)) return { text: 'Total payment is too small for that many months.' };
    if (!cardName) return { text: 'Card or account: choose the one it is charged to.' };
    if (!f.firstDue) return { text: 'First payment due: choose a date.' };
    if (!f.purchasedOn) return { text: 'Purchase date: choose a date.', more: true };
    if (cashPrice != null && !(cashPrice > 0)) return { text: 'Cash price must be above 0, or left empty.', more: true };
    if (plan) {
      const highest = Math.max(plan.paid_before + 1, ...plan.payments.map((p) => p.emi_number ?? 0));
      if (months !== plan.months && months < highest) return { text: `Months can't be lower than ${highest}.` };
      if (total !== plan.total_amount || months !== plan.months) {
        const { paid } = emiStatus({ ...plan, total_amount: total, months, closed_at: null }, plan.payments);
        if (paid > total + 0.005) return { text: `Total payment can't be below the ${emiMoney(paid, cur)} already paid.` };
      }
      return null;
    }
    if (!(upfront >= 0)) return { text: 'Paid upfront must be 0 or more.', more: true };
    if (upfront > 0 && !upfrontFrom) return { text: 'Paid upfront: choose the account it came from.', more: true };
    if (!Number.isInteger(paidBefore) || paidBefore < 0) return { text: 'Months already paid must be a whole number.', more: true };
    if (paidBefore >= months) return { text: 'Months already paid must be lower than the number of months.', more: true };
    return null;
  };

  const summary = (() => {
    if (!amounts.length || !(amounts[0] > 0)) return '';
    const first = amounts[0], last = amounts[amounts.length - 1];
    const payments = first === last
      ? `${months} payments of ${emiMoney(first, cur)}`
      : `${months - 1} payment${months === 2 ? '' : 's'} of ${emiMoney(first, cur)} and a last one of ${emiMoney(last, cur)}`;
    const charged = plan ? plan.status : { upfront, charges: 0 };
    const full = round2(total + (charged.upfront > 0 ? charged.upfront : 0) + charged.charges);
    const extra = cashPrice != null && cashPrice > 0 ? round2(full - cashPrice) : null;
    const versus = extra == null ? '' : extra === 0 ? ', the same as the cash price' : `, ${emiMoney(Math.abs(extra), cur)} ${extra > 0 ? 'more' : 'less'} than the cash price`;
    return `${payments}${cardName ? ` from ${cardName}` : ''}${f.firstDue ? `, first on ${longDate(f.firstDue)}` : ''}. Full cost ${emiMoney(full, cur)}${versus}.`;
  })();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId || saving) return;
    const blocked = problem();
    if (blocked) {
      setError(blocked.text);
      if (blocked.more) setMoreOpen(true);
      return;
    }
    setSaving(true);
    setError(null);
    const payee = await payeeIdFor(userId, f.payee, payees);
    if (payee.error) { setError(payee.error); setSaving(false); return; }
    const terms = {
      name: f.name.trim(), account_id: f.accountId, category_id: f.categoryId || null, payee_id: payee.id,
      total_amount: total, months, cash_price: cashPrice, purchased_on: f.purchasedOn, first_due_date: f.firstDue,
    };
    const res: { error: string | null; id?: string } = plan
      ? { ...(await updateEmi(plan.id, terms)), id: plan.id }
      : await createEmi({ userId, timezone, base }, {
        plan: { ...terms, currency: cur, paid_before: f.addPaid ? 0 : paidBefore },
        upfront: upfront > 0 ? { amount: upfront, accountId: upfrontFrom } : null,
        addMonths: f.addPaid ? paidBefore : 0,
      });
    setSaving(false);
    if (res.error || !res.id) { setError(res.error ?? 'The plan could not be saved'); return; }
    toast.show(plan ? 'Changes saved' : `EMI plan saved · ${terms.name}`);
    onSaved(res.id);
  };

  const symbol = <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs pointer-events-none">{currencySymbol(cur).trim()}</span>;
  const moneyInput = (label: string, value: string, onChange: (v: string) => void) => (
    <div className="relative">
      <Input type="number" inputMode="decimal" min="0" step="any" aria-label={label} value={value}
        onChange={(e) => onChange(e.target.value)} className="pr-14 tabular-nums no-mask" />
      {symbol}
    </div>
  );
  const noAccounts = !loading && !loadError && options.length === 0 && !archived;
  const ready = !loading && !loadError && !noAccounts;

  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose(); }}
      title={plan ? 'Edit EMI plan' : 'New EMI'}
      maxWidth="max-w-[560px]"
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        {ready && <Button type="submit" form="emi-form" disabled={saving}>{saving ? 'Saving…' : plan ? 'Save changes' : 'Save'}</Button>}
      </>}
    >
      {loading ? <ListSkeleton rows={4} /> : loadError ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-red-400" role="alert">Couldn’t load your accounts: {loadError}</p>
          <Button variant="secondary" size="sm" onClick={load}>Retry</Button>
        </div>
      ) : noAccounts ? (
        <EmptyState
          icon={Wallet}
          title={plan ? `No ${plan.currency} account` : 'Add an account first'}
          description={plan ? `Add a ${plan.currency} card or account to pay this plan from.` : 'An EMI is charged to a card or account. Add the one it comes from, then set up the plan.'}
          action={<Button onClick={() => { onClose(); navigate('/accounts'); }}>Go to Accounts</Button>}
        />
      ) : (
        <form id="emi-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
          <Field label="What did you buy?">
            <Input aria-label="What did you buy?" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. iPhone" autoFocus={!f.name} />
          </Field>

          <Field label="Total payment (all installments, interest included)">{moneyInput('Total payment', f.total, setTotal)}</Field>

          <Field label="Months">
            <div className="flex flex-wrap gap-1.5">
              {MONTHS.map((m) => (
                <Chip key={m} active={months === m} aria-pressed={months === m} onClick={() => setMonths(String(m))}>{m}</Chip>
              ))}
              <Input type="number" inputMode="numeric" min="2" max="120" step="1" aria-label="Number of months" value={f.months}
                onChange={(e) => setMonths(e.target.value)} className="!w-20 tabular-nums no-mask" />
            </div>
          </Field>

          <Field label="Monthly payment">{moneyInput('Monthly payment', f.monthly, setMonthly)}</Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Card or account">
              <Select aria-label="Card or account" value={cardName ? f.accountId : ''} onChange={(e) => set({ accountId: e.target.value })}>
                <option value="">Choose…</option>
                {options.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
                {archived && <option value={archived.id}>{archived.name} · archived</option>}
              </Select>
            </Field>
            <Field label="First payment due">
              <Input type="date" aria-label="First payment due" value={f.firstDue} onChange={(e) => { setDueTouched(true); set({ firstDue: e.target.value }); }} />
            </Field>
          </div>

          {/* ── More details ── */}
          <div className="rule-t pt-1">
            <button type="button" onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen}
              className="w-full flex items-center gap-2 h-10 text-left t-th hover:text-slate-100 transition-colors">
              <span className="flex-1">More details</span>
              <span className="normal-case tracking-normal font-normal text-xs text-slate-400 truncate">
                {moreOpen ? '' : plan ? 'Category · payee · cash price' : 'Category · cash price · paid upfront · months already paid'}
              </span>
              <ChevronDown size={16} className={cx('transition-transform', moreOpen && 'rotate-180')} />
            </button>
            {moreOpen && (
              <div className="flex flex-col gap-4 pt-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Category">
                    <Select aria-label="Category" value={f.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
                      <option value="">Uncategorized</option>
                      {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Payee">
                    <Input aria-label="Payee" list="emi-payees" value={f.payee} onChange={(e) => set({ payee: e.target.value })} placeholder="Shop or bank" />
                    <datalist id="emi-payees">{payees.map((p) => <option key={p.id} value={p.name} />)}</datalist>
                  </Field>
                  <Field label="Purchase date">
                    <Input type="date" aria-label="Purchase date" value={f.purchasedOn}
                      onChange={(e) => set({ purchasedOn: e.target.value, ...(!dueTouched && e.target.value && { firstDue: emiDueDate(e.target.value, 2) }) })} />
                  </Field>
                  <Field label="Cash price">{moneyInput('Cash price', f.cashPrice, (v) => set({ cashPrice: v }))}</Field>
                  {!plan && (
                    <>
                      <Field label="Paid upfront (down payment, processing fee)">{moneyInput('Paid upfront', f.upfront, (v) => set({ upfront: v }))}</Field>
                      <Field label="Paid upfront from">
                        <Select aria-label="Paid upfront from" value={upfrontFrom} onChange={(e) => set({ upfrontFrom: e.target.value })}>
                          {!upfrontFrom && <option value="">Choose…</option>}
                          {sameCurrency.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
                        </Select>
                      </Field>
                    </>
                  )}
                </div>

                {!plan && (
                  <div className="flex flex-col gap-2.5">
                    <Field label="Months already paid">
                      <Input type="number" inputMode="numeric" min="0" step="1" aria-label="Months already paid" value={f.paidBefore}
                        onChange={(e) => set({ paidBefore: e.target.value })} className="!w-28 tabular-nums no-mask" />
                    </Field>
                    {paidBefore > 0 && (
                      <div className="flex flex-col gap-2 text-sm text-slate-100" role="radiogroup" aria-label="What to do with the months already paid">
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input type="radio" name="emi-paid" checked={!f.addPaid} onChange={() => set({ addPaid: false })} className="mt-0.5 w-4 h-4 accent-blue-500" />
                          <span>They’re already in my balance</span>
                        </label>
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input type="radio" name="emi-paid" checked={f.addPaid} onChange={() => set({ addPaid: true })} className="mt-0.5 w-4 h-4 accent-blue-500" />
                          <span>
                            Add them as expenses
                            {f.addPaid && paidAmount > 0 && (
                              <span className="block text-xs text-slate-400 mt-0.5 tabular-nums">
                                {cardName ?? 'The card'}’s balance will go down by {emiMoney(paidAmount, cur)}. Each one is dated on its due date.
                              </span>
                            )}
                          </span>
                        </label>
                      </div>
                    )}
                    <p className="text-xs text-slate-400">
                      Already saved the full price as an expense? Delete that entry, or the purchase counts twice. Already
                      saved some monthly payments? Leave this at 0 and link them from the plan.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {summary && <p className="text-sm font-semibold text-slate-100 tabular-nums" aria-live="polite">{summary}</p>}
          {error && <p className="text-xs font-semibold text-red-400" role="alert">{error}</p>}
        </form>
      )}
    </Modal>
  );
}
