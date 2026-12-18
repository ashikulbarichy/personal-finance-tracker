import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, Plus } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useUserPrefs } from '../contexts/UserPrefsContext';
import { emiMoney } from '../lib/emi';
import { convertManual, loadManualRates } from '../lib/manualRates';
import { formatMoney } from '../lib/money';
import { parseDay, startOfToday, toISODate } from '../lib/recurring';
import { Badge, Button, EmptyState, Kpi, KpiStrip, ListSkeleton, PageHeader, Progress, cx } from '../components/ui';
import { EmiFormModal } from '../components/emi/EmiFormModal';
import { useEmiPlans, type EmiPlan } from '../components/emi/useEmiPlans';

const shortDate = (s: string) => parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** Every installment plan: open ones by next due date, then finished ones. */
export function Emi() {
  const { user } = useAuth();
  const { defaultCurrency: cur } = useUserPrefs();
  const navigate = useNavigate();
  const { plans, loading, error, reload } = useEmiPlans();
  const [adding, setAdding] = useState(false);

  const today = toISODate(startOfToday());
  const open = plans.filter((p) => p.status.next)
    .sort((a, b) => a.status.next!.due.localeCompare(b.status.next!.due) || a.name.localeCompare(b.name));
  const finished = plans.filter((p) => !p.status.next);

  const totals = useMemo(() => {
    const rates = loadManualRates(user?.id);
    const conv = (n: number, p: EmiPlan) => convertManual(n, p.currency, cur, cur, rates);
    const now = new Date();
    const monthEnd = toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    let left = 0, dueNow = 0, overdue = 0;
    plans.forEach((p) => {
      left += conv(p.status.left, p);
      const asks = p.status.unpaid.length ? p.status.unpaid : p.status.next ? [p.status.next] : [];
      asks.forEach((u) => {
        if (u.due <= monthEnd) dueNow += conv(u.amount, p);
        if (u.due < today) overdue += conv(u.amount, p);
      });
    });
    return { left, dueNow, overdue };
  }, [plans, cur, user?.id, today]);

  const row = (p: EmiPlan) => {
    const { status: s } = p;
    const late = !!s.next && s.next.due < today;
    return (
      <button key={p.id} type="button" onClick={() => navigate(`/emi/${p.id}`)}
        className={cx('w-full grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 items-center py-3.5 row-rule text-left hover-tint', s.finished && 'opacity-70')}>
        <span className="min-w-0">
          <span className="flex items-center gap-2 min-w-0">
            <span className="text-[15px] font-bold text-slate-100 truncate">{p.name}</span>
            {s.finished && <Badge>Finished</Badge>}
            {late && <Badge tone="accent">Overdue</Badge>}
          </span>
          <span className="block text-xs text-slate-400 truncate tabular-nums">
            {p.card?.name ?? 'No card'} · {s.paidCount} of {Math.max(p.months, s.paidCount)} paid
          </span>
        </span>
        <span className="text-right">
          <span className="block text-[15px] font-extrabold tabular-nums text-slate-100">{emiMoney(s.left, p.currency)} left</span>
          {s.next && (
            <span className={cx('block text-xs tabular-nums', late ? 'text-red-400' : 'text-slate-400')}>
              {emiMoney(s.next.amount, p.currency)} on {shortDate(s.next.due)}
            </span>
          )}
        </span>
        <span className="col-span-2 block">
          <Progress value={s.finished ? 100 : (s.paid / p.total_amount) * 100} tone="accent" height={4} />
        </span>
      </button>
    );
  };

  return (
    <div className="px-5 md:px-8 pt-3 md:pt-7 pb-8 md:pb-[120px] flex flex-col gap-6 md:gap-7 max-w-[1000px]">
      <PageHeader
        title="EMI"
        description="Things you’re paying for in installments"
        actions={<Button onClick={() => setAdding(true)}><Plus size={16} />New EMI</Button>}
      />

      {error && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-red-400" role="alert">
          <span>Couldn’t load your EMI plans: {error}</span>
          <Button variant="secondary" size="sm" onClick={reload}>Retry</Button>
        </div>
      )}

      {loading ? <ListSkeleton rows={4} /> : plans.length === 0 ? (!error && (
        <EmptyState
          icon={CalendarClock}
          title="No EMI plans yet"
          description="Bought something in installments? Add it once with its total, months and card. Each month you confirm the payment, and only that payment counts as spending."
          action={<Button onClick={() => setAdding(true)}><Plus size={16} />New EMI</Button>}
        />
      )) : (
        <>
          <KpiStrip cols={2}>
            <Kpi label="Total left" value={formatMoney(totals.left, cur)} note={`${open.length} open plan${open.length === 1 ? '' : 's'}`} />
            <Kpi label="Due this month" value={formatMoney(totals.dueNow, cur)}
              note={totals.overdue > 0 ? `${formatMoney(totals.overdue, cur)} of it is overdue` : undefined} noteTone="accent" />
          </KpiStrip>
          {open.length > 0 && <section className="rule-t">{open.map(row)}</section>}
          {finished.length > 0 && (
            <section>
              <div className="t-th mb-1">Finished</div>
              <div className="rule-t">{finished.map(row)}</div>
            </section>
          )}
        </>
      )}

      {adding && <EmiFormModal onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); navigate(`/emi/${id}`); }} />}
    </div>
  );
}
