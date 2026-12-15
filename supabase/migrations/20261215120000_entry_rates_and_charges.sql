/*
  Entry rates and charges (specs/001-charges-and-rates).
  Run by hand in the Supabase SQL editor on 2026-12-15.
  1. Keeps what was typed and the rate used when an entry is converted.
  2. Clears the charge that old transfers also saved on the receiving account.
*/

alter table public.transactions
  add column if not exists original_amount      numeric(15, 2) check (original_amount > 0),
  add column if not exists original_currency    text,
  add column if not exists entry_rate           numeric check (entry_rate > 0),
  add column if not exists custom_rate_currency text;

comment on column public.transactions.original_amount is 'What the user typed, when it was not in the account currency.';
comment on column public.transactions.original_currency is 'Currency of original_amount.';
comment on column public.transactions.entry_rate is 'Units of original_currency per 1 unit of currency.';
comment on column public.transactions.custom_rate_currency is 'Currency that custom_rate converts into (the default currency when saved).';

-- Existing custom rates were entered against the user's default currency.
update public.transactions t
set custom_rate_currency = p.default_currency
from public.profiles p
where p.id = t.user_id and t.custom_rate is not null and t.custom_rate_currency is null;

notify pgrst, 'reload schema';

-- Undo:
-- DESTRUCTIVE: loses the typed amounts and rates saved by the new form.
-- alter table public.transactions drop column original_amount, drop column original_currency,
--   drop column entry_rate, drop column custom_rate_currency;

update public.transactions i
set charge_amount = null
from public.transactions o
where o.transfer_pair_id = i.transfer_pair_id and o.type = 'expense'
  and i.type = 'income' and i.charge_amount > 0 and o.charge_amount = i.charge_amount
returning i.id, i.transfer_pair_id, i.account_id, o.charge_amount as returned;

-- Undo: use the ids returned above.
-- update public.transactions i set charge_amount = o.charge_amount
-- from public.transactions o
-- where o.transfer_pair_id = i.transfer_pair_id and o.type = 'expense' and i.id in ('<ids>');
