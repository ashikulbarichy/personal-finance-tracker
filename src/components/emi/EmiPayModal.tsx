import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { useUserPrefs } from '../../contexts/UserPrefsContext';
import { nowInTZ } from '../../lib/dateUtils';
import { emiMoney, payEmi } from '../../lib/emi';
import { emiLabel, type EmiDue } from '../../lib/emiMath';
import { round2 } from '../../lib/txMath';
import { Button, Field, Input, Modal, Select, burst, useToast } from '../ui';
import { usableCard, type EmiPlan } from './useEmiPlans';

/** Pay one month, or everything that's left. Mount it only while it's open. */
export function EmiPayModal({ plan, due, rest, onClose }: {
  plan: EmiPlan;
  due: EmiDue;
  rest: boolean;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const userId = user?.id;
  const { timezone, defaultCurrency: base } = useUserPrefs();
  const toast = useToast();
  const cur = plan.currency;
  // Fixed when the form opens: if this month gets paid elsewhere meanwhile, a
  // second press must not pay the next one.
  const [number] = useState(due.number);
  const [f, setF] = useState(() => ({
    amount: String(rest ? plan.status.left : due.amount),
    charge: '',
    accountId: usableCard(plan) ?? '',
    date: nowInTZ(timezone).slice(0, 10),
  }));
  const [accounts, setAccounts] = useState<{ id: string; name: string }[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    const res = await supabase.from('accounts').select('id, name').eq('user_id', userId).eq('is_active', true)
      .eq('currency', cur).neq('type', 'investment').order('name');
    setLoadError(res.error?.message ?? null);
    if (!res.error) setAccounts(res.data ?? []);
  }, [userId, cur]);
  useEffect(() => { load(); }, [load]);

  const amount = round2(Number(f.amount) || 0);
  const charge = f.charge.trim() === '' ? 0 : round2(Number(f.charge));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId || saving) return;
    const blocked = !(amount > 0) ? 'Amount must be above 0.'
      : !(charge >= 0) ? 'Charge must be 0 or more.'
        : !f.accountId ? `Paid from: choose a ${cur} card or account.`
          : !f.date ? 'Date: choose a date.' : null;
    setError(blocked);
    if (blocked) return;
    setSaving(true);
    const res = await payEmi({ userId, timezone, base }, plan, { number, amount, charge, accountId: f.accountId, date: f.date, rest });
    setSaving(false);
    if (res.error && !res.saved) { setError(res.error); return; }
    onClose();
    if (res.error) { toast.show(res.error); return; }
    if (res.paidOff) {
      burst();
      toast.show(`${plan.name} is paid off!`);
    } else toast.show(`Paid ${emiMoney(round2(amount + charge), cur)} · ${emiLabel(number, plan.months)}`);
  };

  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose(); }}
      title={rest ? `Pay the rest of ${plan.name}` : `${plan.name} · ${emiLabel(number, plan.months)}`}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="submit" form="emi-pay" disabled={saving}>{saving ? 'Saving…' : 'Record payment'}</Button>
      </>}
    >
      <form id="emi-pay" onSubmit={submit} noValidate className="flex flex-col gap-3.5">
        <p className="text-sm text-slate-300 tabular-nums">
          {emiMoney(plan.status.left, cur)} left.
          {rest && ' Change the amount if your bank gives a discount or adds a fee. The plan closes either way.'}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label={`Amount (${cur})`}>
            <Input type="number" inputMode="decimal" min="0" step="any" aria-label="Amount" autoFocus value={f.amount}
              onChange={(e) => setF({ ...f, amount: e.target.value })} className="tabular-nums no-mask" />
          </Field>
          <Field label="Charge (optional, added on top)">
            <Input type="number" inputMode="decimal" min="0" step="any" aria-label="Charge" placeholder="0.00" value={f.charge}
              onChange={(e) => setF({ ...f, charge: e.target.value })} className="tabular-nums no-mask" />
          </Field>
          <Field label="Paid from">
            <Select aria-label="Paid from" value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}>
              {!f.accountId && <option value="">{accounts ? 'Choose…' : 'Loading…'}</option>}
              {accounts
                ? accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)
                : f.accountId && <option value={f.accountId}>{plan.card?.name}</option>}
            </Select>
          </Field>
          <Field label="Date">
            <Input type="date" aria-label="Date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </Field>
        </div>
        {!usableCard(plan) && (
          <p className="text-xs text-slate-400">
            {accounts?.length === 0
              ? `You have no ${cur} account to pay from. Add one under Accounts first.`
              : `This plan’s card is no longer available. Choose another ${cur} card or account.`}
          </p>
        )}
        {loadError && (
          <p className="text-xs text-red-400" role="alert">
            Couldn’t load your accounts: {loadError} <button type="button" onClick={load} className="underline font-semibold">Retry</button>
          </p>
        )}
        {error && <p className="text-xs font-semibold text-red-400" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
