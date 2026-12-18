/*
  EMI plans (specs/002-emi-plans).
  Run by hand in the Supabase SQL editor on 2026-12-15.
  One row per purchase; each payment is an ordinary expense linked to its plan.
*/

begin;

create table if not exists public.emi_plans (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  account_id      uuid references public.accounts(id) on delete set null,
  category_id     uuid references public.categories(id) on delete set null,
  payee_id        uuid references public.payees(id) on delete set null,
  name            text not null,
  currency        text not null,
  total_amount    numeric(15, 2) not null check (total_amount > 0),
  months          integer not null check (months between 2 and 120),
  cash_price      numeric(15, 2) check (cash_price > 0),
  purchased_on    date not null default current_date,
  first_due_date  date not null,
  paid_before     integer not null default 0 check (paid_before >= 0 and paid_before < months),
  closed_at       timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_emi_plans_user_id on public.emi_plans(user_id);

alter table public.emi_plans enable row level security;
drop policy if exists "own emi plans" on public.emi_plans;
create policy "own emi plans" on public.emi_plans for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop trigger if exists update_emi_plans_updated_at on public.emi_plans;
create trigger update_emi_plans_updated_at before update on public.emi_plans
  for each row execute function public.update_updated_at_column();

alter table public.transactions
  add column if not exists emi_plan_id uuid references public.emi_plans(id) on delete set null,
  add column if not exists emi_number integer check (emi_number >= 0);

-- A month can only be paid once, even from two devices. 0 = the upfront payment.
create unique index if not exists idx_transactions_emi_month
  on public.transactions(emi_plan_id, emi_number) where emi_plan_id is not null;

commit;

-- To undo. DESTRUCTIVE: deletes every EMI plan. Payments stay as ordinary expenses.
-- drop index if exists public.idx_transactions_emi_month;
-- alter table public.transactions drop column if exists emi_number, drop column if exists emi_plan_id;
-- drop table if exists public.emi_plans;
