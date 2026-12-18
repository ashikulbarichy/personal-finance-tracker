import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CalendarClock, PartyPopper, Pencil, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { closeEmi, closedByPayment, deleteEmi, emiMoney, linkPayment, reopenEmi, unlinkPayment, type EmiResult } from '../lib/emi';
import { emiDueDate, spread, type EmiDue } from '../lib/emiMath';
import { parseDay, startOfToday, toISODate } from '../lib/recurring';
import { totalOf } from '../lib/txMath';
import {
  Badge, Button, EmptyState, Kpi, KpiStrip, ListSkeleton, Modal, PageHeader, Progress, SearchInput, cx, useToast,
} from '../components/ui';
import { EmiFormModal } from '../components/emi/EmiFormModal';
import { EmiPayModal } from '../components/emi/EmiPayModal';
import { useEmiPlans, type EmiPlan, type EmiPlanPayment } from '../components/emi/useEmiPlans';

const dayText = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dueText = (s: string) => dayText(parseDay(s));

type MonthState = 'Paid' | 'Already paid' | 'Due' | 'Overdue' | 'Upcoming' | 'Not needed';
interface MonthRow { number: number; due: string; amount: number | null; state: MonthState; payment?: EmiPlanPayment }

/** Every month of the plan, plus any extra payment after the last one. */
function monthRows(p: EmiPlan): MonthRow[] {
  const today = toISODate(startOfToday());
  const before = spread(p.total_amount, p.months);
  const paid = new Map(p.payments.filter((x) => (x.emi_number ?? 0) > 0).map((x) => [x.emi_number!, x]));
  const open = new Map([...p.status.unpaid, ...(p.status.next ? [p.status.next] : [])].map((u) => [u.number, u]));
  const last = Math.max(p.months, ...paid.keys(), ...open.keys());
  return Array.from({ length: last }, (_, i): MonthRow => {
    const number = i + 1;
    const due = emiDueDate(p.first_due_date, Math.min(number, p.months));
    const payment = paid.get(number);
    if (payment) return { number, due, amount: payment.amount, state: 'Paid', payment };
    if (number <= p.paid_before) return { number, due, amount: before[i], state: 'Already paid' };
    const u = open.get(number);
    if (!u) return { number, due, amount: null, state: 'Not needed' }; // the plan finished without it
    return { number, due, amount: u.amount, state: due < today ? 'Overdue' : due === today ? 'Due' : 'Upcoming' };
  });
}

export function EmiDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const { plans, loading, error, reload } = useEmiPlans();
  const plan = plans.find((p) => p.id === id);

  const [paying, setPaying] = useState<'next' | 'rest' | null>(null);
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState<EmiDue | null>(null);
  const [confirming, setConfirming] = useState<'close' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const payMode = paying ?? (params.get('pay') === '1' ? 'next' : null);
  const stopPaying = () => {
    setPaying(null);
    if (params.has('pay')) { params.delete('pay'); setParams(params, { replace: true }); }
  };

  const shell = 'px-5 md:px-8 pt-3 md:pt-7 pb-8 md:pb-[120px] flex flex-col gap-6 md:gap-7 max-w-[1000px]';
  const loadFailed = error && (
    <div className="flex flex-wrap items-center gap-3 text-sm text-red-400" role="alert">
      <span>Couldn’t load your EMI plans: {error}</span>
      <Button variant="secondary" size="sm" onClick={reload}>Retry</Button>
    </div>
  );
  if (loading) return <div className={shell}><ListSkeleton rows={5} /></div>;
  if (!plan) {
    return (
      <div className={shell}>
        {loadFailed || (
          <EmptyState icon={CalendarClock} title="EMI plan not found" description="It may have been deleted."
            action={<Button variant="secondary" onClick={() => navigate('/emi')}>All EMI plans</Button>} />
        )}
      </div>
    );
  }

  const { status: s, currency: cur } = plan;
  const m = (n: number) => emiMoney(n, cur);
  const upfront = plan.payments.find((p) => p.emi_number === 0);
  const closed = plan.closed_at != null;
  const paidOff = s.finished && (!closed || closedByPayment(plan) || s.paid >= plan.total_amount - 0.005);

  /** Run a small action on the page and say how it went. */
  const act = async (write: Promise<EmiResult>, ok: string) => {
    setBusy(true);
    const res = await write;
    setBusy(false);
    toast.show(res.error ? `Couldn't save: ${res.error}` : ok);
  };
  const confirm = async () => {
    setBusy(true);
    setConfirmError(null);
    const res = await (confirming === 'delete' ? deleteEmi(plan.id) : closeEmi(plan.id));
    setBusy(false);
    if (res.error) { setConfirmError(res.error); return; }
    toast.show(confirming === 'delete' ? `Deleted ${plan.name}. Its payments are still in Transactions.` : `${plan.name} is closed`);
    setConfirming(null);
    if (confirming === 'delete') navigate('/emi', { replace: true });
  };
  const ask = (what: 'close' | 'delete') => { setConfirmError(null); setConfirming(what); };

  const extra = s.extraCost == null ? undefined
    : s.extraCost === 0 ? 'Same as the cash price'
      : `${m(Math.abs(s.extraCost))} ${s.extraCost > 0 ? 'more' : 'less'} than the cash price`;
  const paymentNote = (p: EmiPlanPayment) =>
    `${dayText(new Date(p.transaction_date))}${p.charge_amount ? ` · incl. ${m(p.charge_amount)} charge` : ''}`;

  return (
    <div className={shell}>
      {loadFailed}
      <PageHeader
        title={plan.name}
        description={<>{plan.card ? `${plan.card.name}${plan.card.is_active ? '' : ' (archived)'}` : 'Card deleted'} · {plan.months} months · bought {dueText(plan.purchased_on)}</>}
        actions={<>
          {s.next && <Button onClick={() => setPaying('next')}>Pay {m(s.next.amount)}</Button>}
          {s.next && <Button variant="secondary" onClick={() => setPaying('rest')}>Pay the rest</Button>}
          <Button variant="secondary" onClick={() => setEditing(true)}><Pencil size={16} />Edit</Button>
        </>}
      />

      {s.finished && (
        <div className="flex items-start gap-3 p-4 bg-blue-100">
          {paidOff && <PartyPopper size={20} className="text-blue-600 dark:text-blue-400 shrink-0" />}
          <div>
            <p className="font-extrabold text-slate-100">{paidOff ? 'Paid off' : 'Closed'}</p>
            <p className="text-sm text-slate-300 tabular-nums">
              {paidOff ? `You paid ${m(s.fullCost)} in all.` : 'No more reminders, and nothing counts as left to pay.'}
            </p>
          </div>
        </div>
      )}

      <KpiStrip cols={3}>
        <Kpi label="Full cost" value={m(s.fullCost)} note={extra} />
        <Kpi label="Paid so far" value={m(s.paid)}
          note={[`${s.paidCount} of ${Math.max(plan.months, s.paidCount)} paid`, s.upfront > 0 && `plus ${m(s.upfront)} upfront`, s.charges > 0 && `${m(s.charges)} in charges`].filter(Boolean).join(' · ')} />
        <Kpi label="Left" value={m(s.left)} note={s.next ? `Next ${m(s.next.amount)} on ${dueText(s.next.due)}` : undefined} />
      </KpiStrip>
      <Progress value={s.finished ? 100 : (s.paid / plan.total_amount) * 100} tone="accent" height={8} />

      <section className="rule-t">
        {upfront && (
          <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 items-center min-h-[56px] py-2 row-rule">
            <span className="text-xs font-extrabold text-slate-400">—</span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-100">Paid upfront</span>
              <span className="block text-xs text-slate-400 tabular-nums">{paymentNote(upfront)}</span>
            </span>
            <span className="text-sm font-semibold tabular-nums text-slate-100">{m(upfront.amount)}</span>
          </div>
        )}
        {monthRows(plan).map((r) => {
          const unpaid = r.state === 'Due' || r.state === 'Overdue' || r.state === 'Upcoming';
          return (
            <div key={r.number} className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 items-center min-h-[56px] py-2 row-rule">
              <span className="text-xs font-extrabold text-slate-400 tabular-nums no-mask">{r.number}/{Math.max(plan.months, r.number)}</span>
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2 text-sm text-slate-100">
                  {dueText(r.due)}
                  <Badge tone={r.state === 'Overdue' ? 'accent' : r.state === 'Due' ? 'outline' : r.state === 'Paid' ? 'ink' : 'neutral'}>{r.state}</Badge>
                </span>
                {r.payment && <span className="block text-xs text-slate-400 tabular-nums">Paid {paymentNote(r.payment)}</span>}
                {unpaid && (
                  <button type="button" disabled={busy} onClick={() => setLinking({ number: r.number, due: r.due, amount: r.amount ?? 0 })}
                    className="block text-xs font-semibold text-blue-400 py-0.5">Link an existing expense</button>
                )}
                {r.payment && (
                  <button type="button" disabled={busy} onClick={() => act(unlinkPayment(r.payment!.id), `Unlinked month ${r.number}. The expense is still in Transactions.`)}
                    className="block text-xs font-semibold text-blue-400 py-0.5">Unlink</button>
                )}
              </span>
              <span className="flex flex-col items-end gap-1">
                <span className={cx('text-sm tabular-nums', r.payment ? 'font-semibold text-slate-100' : 'text-slate-300')}>{r.amount == null ? '—' : m(r.amount)}</span>
                {s.next?.number === r.number && <Button size="sm" onClick={() => setPaying('next')}>Pay</Button>}
              </span>
            </div>
          );
        })}
      </section>

      <div className="flex flex-wrap gap-2">
        {closed
          ? <Button variant="secondary" disabled={busy} onClick={() => act(reopenEmi(plan.id), `${plan.name} is open again`)}>Reopen</Button>
          : !s.finished && <Button variant="secondary" onClick={() => ask('close')}>Close plan</Button>}
        <Button variant="danger" onClick={() => ask('delete')}><Trash2 size={16} />Delete plan</Button>
      </div>

      {payMode && s.next && <EmiPayModal key={payMode} plan={plan} due={s.next} rest={payMode === 'rest'} onClose={stopPaying} />}
      {editing && <EmiFormModal plan={plan} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {linking && <LinkExpenseModal plan={plan} month={linking} onClose={() => setLinking(null)} />}

      <Modal
        open={!!confirming}
        onClose={() => { if (!busy) setConfirming(null); }}
        title={confirming === 'delete' ? 'Delete this plan?' : 'Close this plan?'}
        footer={<>
          <Button variant="secondary" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
          <Button variant={confirming === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={confirm}>
            {busy ? 'Saving…' : confirming === 'delete' ? 'Delete plan' : 'Close plan'}
          </Button>
        </>}
      >
        <p className="text-sm text-slate-300">
          {confirming === 'delete'
            ? `${plan.name} will be removed. Its payments stay in Transactions as ordinary expenses, and no balance changes.`
            : `Reminders stop and the ${m(s.left)} left no longer counts as debt. Nothing is paid. You can reopen it later.`}
        </p>
        {confirmError && <p className="text-xs font-semibold text-red-400 mt-3" role="alert">{confirmError}</p>}
      </Modal>
    </div>
  );
}

/* ─── Pick an expense that is already saved ─────────────────────────────── */
interface Candidate { id: string; title: string; notes: string | null; amount: number; charge_amount: number | null; transaction_date: string; account: string; payee: string }

function LinkExpenseModal({ plan, month, onClose }: { plan: EmiPlan; month: EmiDue; onClose: () => void }) {
  const { user } = useAuth();
  const userId = user?.id;
  const toast = useToast();
  const [rows, setRows] = useState<Candidate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    const [tx, acc, pay] = await Promise.all([
      supabase.from('transactions').select('id, title, notes, amount, charge_amount, transaction_date, account_id, payee_id')
        .eq('user_id', userId).eq('type', 'expense').eq('currency', plan.currency).eq('is_adjustment', false)
        .is('transfer_pair_id', null).is('split_group_id', null).is('loan_payment_id', null).is('emi_plan_id', null)
        .order('transaction_date', { ascending: false }).limit(200),
      supabase.from('accounts').select('id, name').eq('user_id', userId),
      supabase.from('payees').select('id, name').eq('user_id', userId),
    ]);
    const failed = tx.error ?? acc.error ?? pay.error;
    setLoadError(failed?.message ?? null);
    if (failed) return;
    const accounts = new Map((acc.data ?? []).map((a) => [a.id, a.name]));
    const payees = new Map((pay.data ?? []).map((p) => [p.id, p.name]));
    setRows((tx.data ?? []).map(({ account_id, payee_id, ...t }) => ({
      ...t, account: accounts.get(account_id) ?? '', payee: (payee_id && payees.get(payee_id)) || '',
    })));
  }, [userId, plan.currency]);
  useEffect(() => { load(); }, [load]);

  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !term
    || [r.title, r.payee, r.notes, r.account, String(r.amount)].filter(Boolean).join(' ').toLowerCase().includes(term));

  const link = async (r: Candidate) => {
    setSaving(true);
    setError(null);
    const res = await linkPayment(plan.id, month.number, r.id);
    setSaving(false);
    if (res.error) { setError(res.error); return; }
    toast.show(`Month ${month.number} is marked paid`);
    onClose();
  };

  return (
    <Modal open onClose={() => { if (!saving) onClose(); }} title={`Link month ${month.number} of ${plan.name}`}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-300 tabular-nums">
          Choose the expense that paid the {emiMoney(month.amount, plan.currency)} due on {dueText(month.due)}. Balances don’t change.
        </p>
        <SearchInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, payee, note or amount" aria-label="Search expenses" />
        {error && <p className="text-xs font-semibold text-red-400" role="alert">{error}</p>}
        {loadError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-red-400" role="alert">Couldn’t load your expenses: {loadError}</p>
            <Button variant="secondary" size="sm" onClick={load}>Retry</Button>
          </div>
        ) : !rows ? <ListSkeleton rows={4} /> : shown.length === 0 ? (
          <p className="text-sm text-slate-400 py-3">{term ? 'No expenses match.' : `No ${plan.currency} expenses to link yet.`}</p>
        ) : (
          <div className="rule-t">
            {shown.map((r) => (
              <button key={r.id} type="button" disabled={saving} onClick={() => link(r)}
                className="w-full grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-center min-h-[52px] py-2 row-rule text-left hover-tint disabled:opacity-45">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-slate-100 truncate">{r.payee || r.title}</span>
                  <span className="block text-xs text-slate-400 truncate">{[dayText(new Date(r.transaction_date)), r.account, r.payee && r.title].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="text-sm tabular-nums text-slate-100">{emiMoney(totalOf({ type: 'expense', ...r }), plan.currency)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
