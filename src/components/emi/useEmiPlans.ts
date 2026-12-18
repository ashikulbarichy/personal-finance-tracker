import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { emiStatus, type EmiPayment, type EmiStatus } from '../../lib/emiMath';
import type { Database } from '../../lib/database.types';

type PlanRow = Database['public']['Tables']['emi_plans']['Row'];

export type EmiPlanPayment = EmiPayment & { id: string; account_id: string };
export interface EmiPlan extends PlanRow {
  /** The card; null once it has been deleted. */
  card: { name: string; currency: string; is_active: boolean } | null;
  payments: EmiPlanPayment[];
  status: EmiStatus;
}

/** Every plan with its payments and where it stands today. */
export async function fetchEmiPlans(userId: string): Promise<{ plans: EmiPlan[]; error: string | null }> {
  const { data, error } = await supabase
    .from('emi_plans')
    .select('*, accounts(name, currency, is_active), transactions(id, account_id, emi_number, amount, charge_amount, transaction_date)')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) return { plans: [], error: error.message };
  const rows = (data ?? []) as unknown as (PlanRow & { accounts: EmiPlan['card']; transactions: EmiPlanPayment[] | null })[];
  return {
    error: null,
    plans: rows.map(({ accounts, transactions, ...row }) => {
      const payments = (transactions ?? []).map((p) => ({
        ...p, amount: Number(p.amount), charge_amount: p.charge_amount == null ? null : Number(p.charge_amount),
      }));
      const plan = { ...row, total_amount: Number(row.total_amount), cash_price: row.cash_price == null ? null : Number(row.cash_price) };
      return { ...plan, card: accounts, payments, status: emiStatus(plan, payments) };
    }),
  };
}

/** The plan's own card, when it can still pay (not deleted, archived or switched to another currency). */
export const usableCard = (p: EmiPlan): string | null =>
  (p.account_id && p.card?.is_active && p.card.currency === p.currency ? p.account_id : null);

/** Loads the plans and keeps them fresh. A failed reload keeps the last good list. */
export function useEmiPlans() {
  const { user } = useAuth();
  const userId = user?.id;
  const [plans, setPlans] = useState<EmiPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!userId) { setLoading(false); return; }
    const run = ++latest.current;
    const res = await fetchEmiPlans(userId);
    if (run !== latest.current) return; // a newer load is on its way
    setError(res.error);
    if (!res.error) setPlans(res.plans);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    reload();
    window.addEventListener('ft-data-changed', reload);
    return () => window.removeEventListener('ft-data-changed', reload);
  }, [reload]);

  return { plans, loading, error, reload };
}
