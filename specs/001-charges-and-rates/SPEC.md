# 001 — Charges and per-entry exchange rates

Written: 2026-12-15 · Status: executed

## Goal

A charge is added on top of what you spend or send: ৳12,000 with a ৳15 charge costs
৳12,015, and the other side of a transfer still receives the full ৳12,000. An amount typed
in one currency is converted into the account's currency using a rate saved on that entry.
The rate is pre-filled with the latest market rate and can be edited every time.

### What is wrong today

1. A transfer saves `charge_amount` on **both** legs. The database trigger subtracts it from
   each account, so the receiver gets 11,985 and the 15 is lost twice
   (`TransactionFormModal.tsx:544` and `:586`).
2. A transfer between currencies saves the same number on both legs, so 1,500 BDT arrives as
   1,500 USD (`TransactionFormModal.tsx:537`, `:578`; `MobileAddSheet.tsx:115`).
3. You can't type an amount in a currency other than the account's.
4. The rate saved on an entry (`custom_rate`) is never used by any total.
5. Spending totals ignore charges everywhere.
6. Splitting a transaction saves the whole charge on every line.

## Out of scope

- The Currencies page, account balances and net worth. They keep using the rates typed by
  hand there. Live rates must never be written to `profiles.manual_rates`.
- `convertManual` and its fallback of returning the amount unchanged when a rate is missing.
- The charge field, currency picker and purchase rate in phone quick-add. Quick-add only
  gets the transfer rate (behaviour 17).
- Loans, recurring transactions and balance adjustments. They keep saving no charge or rate.
- Historical market rates. A back-dated entry is pre-filled with the latest rate.
- Typing the received amount of a transfer directly. Adjust the rate instead.
- Correcting an investment's `current_value` when a transfer is **edited** (not done today).
- Automatically correcting old cross-currency transfers or old split charges. The SQL only
  lists them.
- Introducing TanStack Query or a test runner.
- Changing the `apply_transaction_delta` trigger. It is correct once charges are saved on
  one leg only.

## Files in scope

| File | Change |
|---|---|
| `supabase/migrations/20261215120000_entry_rates_and_charges.sql` | new — record of SQL steps 2 and 3 below, exactly as run |
| `src/lib/database.types.ts` | add the four new columns to `transactions` Row, Insert and Update (see Notes) |
| `src/lib/txMath.ts` | new — pure money math, the only place that combines amount, charge and rate |
| `src/lib/liveRates.ts` | new — fetch and cache market rates, choose the rate to pre-fill |
| `tests/txMath.test.ts` | new — checks for `txMath.ts`, run by Node's built-in test runner |
| `src/components/transactions/TransactionFormModal.tsx` | currency picker, rate field, total line, corrected saving |
| `src/components/layout/MobileAddSheet.tsx` | transfer rate field, corrected saving |
| `src/pages/Transactions.tsx` | row amounts, totals, day totals, detail panel, CSV |
| `src/pages/AccountDetails.tsx` | running balance, month in/out, row amounts |
| `src/pages/Dashboard.tsx` | month totals, recent list, `select` columns |
| `src/pages/Reports.tsx` | totals, "Transfer fees" row, `TX_COLS` |
| `src/components/budgets/useBudgets.ts` | spent totals, `select` columns |
| `src/components/plan/useMoneyPlan.ts` | spending and savings flow, `select` columns |
| `src/pages/Payees.tsx` | paid/received totals, `select` columns |
| `src/pages/TaxSummary.tsx` | entry rate for income and rebate, balance rollback, `select` columns |
| `src/pages/Settings.tsx` | "Export all" CSV columns (around line 214) |

## Database changes

Run status: **done** (2026-12-15: 4 new columns, 0 double charges left)

Run the steps in order in the Supabase SQL editor. Keep the step 1 results: they are the list
of entries to check by hand. These statements cover every user in the database.

**Step 1a — list transfers whose charge was taken twice. Changes nothing.** Step 3 fixes these.

```sql
select o.transaction_date::date as date, fa.name as from_account, ta.name as to_account,
       o.amount, o.currency, i.charge_amount as will_be_returned_to_receiver, ta.currency as receiver_currency
from public.transactions i
join public.transactions o on o.transfer_pair_id = i.transfer_pair_id and o.type = 'expense'
join public.accounts fa on fa.id = o.account_id
join public.accounts ta on ta.id = i.account_id
where i.type = 'income' and i.charge_amount > 0 and o.charge_amount = i.charge_amount
order by o.transaction_date;
```

**Step 1b — list transfers that crossed currencies without converting. Changes nothing.** Fix
each one in the app afterwards by opening it, entering the real rate and saving.

```sql
select o.transaction_date::date as date, fa.name as from_account, o.amount as sent, o.currency as sent_currency,
       ta.name as to_account, i.amount as received, i.currency as received_currency, o.custom_rate
from public.transactions i
join public.transactions o on o.transfer_pair_id = i.transfer_pair_id and o.type = 'expense'
join public.accounts fa on fa.id = o.account_id
join public.accounts ta on ta.id = i.account_id
where i.type = 'income' and i.currency <> o.currency and i.amount = o.amount
order by o.transaction_date;
```

**Step 1c — list splits that repeated the charge on every line. Changes nothing.** Clear the
charge on all but one line in the app if it was really charged once.

```sql
select min(transaction_date)::date as date, min(title) as first_title, count(*) as lines,
       min(charge_amount) as charge_each, sum(charge_amount) as charge_taken, min(currency) as currency
from public.transactions
where split_group_id is not null and charge_amount > 0
group by split_group_id
having count(*) > 1
order by 1;
```

**Step 2 — add the columns.** Safe to run twice, and the current app keeps working with them.

```sql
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
```

**Step 3 — give the duplicate charge back to receiving accounts.** Returns one row per corrected
transfer, and should match step 1a. The existing balance trigger raises each receiver's balance
by the charge when it is cleared. If a balance was already corrected by hand for one of these
transfers, it will end up too high by that charge: adjust it afterwards.

```sql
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
```

Run step 3 again after the new version is live, in case a transfer was saved with the old form
in between. It only touches duplicated charges.

## Data rules

Every saved row follows these. `base` is the user's default currency.

| Column | Meaning |
|---|---|
| `amount`, `currency` | In the account's currency, excluding the charge |
| `charge_amount` | In the account's currency. On a transfer, only on the sending (`expense`) leg |
| `original_amount`, `original_currency` | What was typed, only when it differs from the account's currency |
| `entry_rate` | Units of `original_currency` per 1 unit of `currency`. Null when nothing was converted |
| `custom_rate`, `custom_rate_currency` | 1 unit of `currency` = `custom_rate` units of `custom_rate_currency`. Both null when `currency` is `base` |

`custom_rate` is filled like this when the account's currency is not `base`:

- the typed currency (or, on a transfer, the other leg's currency) is `base`: use the entered rate;
- otherwise: use the rate in the account → base field, which is pre-filled like any other.

Cross-currency transfers store `original_amount`, `original_currency` and `entry_rate` on the
receiving leg only. Example, 12,000 BDT to a USD account at 122 with a 15 BDT charge, base BDT:

| Leg | amount | currency | charge | original | entry_rate | custom_rate |
|---|---|---|---|---|---|---|
| expense | 12000 | BDT | 15 | null | null | null |
| income | 98.36 | USD | null | 12000 BDT | 122 | 122 → BDT |

### `src/lib/txMath.ts`

No imports except types, so Node can run it directly. Suggested shape:

```ts
export interface TxMoney {
  type: 'income' | 'expense'; amount: number; currency: string;
  charge_amount: number | null;
  original_amount: number | null; original_currency: string | null;
  custom_rate: number | null; custom_rate_currency: string | null;
}
type Rates = Record<string, number>; // same shape as ManualRates: 1 code = n base

round2(n)                         // 2 decimals
convertEntry(typed, entryRate)    // round2(typed / entryRate)
totalOf(t)                        // expense: amount + charge; income: amount − charge
balanceDelta(t)                   // income: +totalOf; expense: −totalOf. Must match the DB trigger
reportRate(t, base, rates)        // 1 if currency is base; custom_rate if custom_rate_currency is base; else rates[currency]; else null
amountIn(t, base, rates)          // amount in base, without the charge
totalIn(t, base, rates)           // amountIn ± charge converted at reportRate
```

- `amountIn` returns `original_amount` exactly when `original_currency` is `base`. A purchase
  typed as ৳1,500 must report as ৳1,500.00, not 12.30 × 122 = ৳1,500.60.
- When `reportRate` is null, treat it as 1, which matches `convertManual` today.
- Wrap database values in `Number(...)`, since numerics may arrive as strings.

### `src/lib/liveRates.ts`

- Source: `GET https://open.er-api.com/v6/latest/USD`. No key, browser calls are allowed, BDT is
  included. Response fields used: `result` (`"success"`), `rates` (units per 1 USD),
  `time_last_update_unix`, `time_next_update_unix`. Send nothing about the user.
- Rates change once a day. Cache the response in `localStorage` under `ft-live-rates` and only
  fetch when a form is open and `time_next_update_unix` has passed. After a failure, wait at
  least 20 minutes before trying again (the service's limit window). Time out after 5 seconds.
- Cross rate: 1 A = `rates[B] / rates[A]` B.
- `latestRate(a, b)` picks, in order: cached live rates, even if out of date; Currencies page
  rates; nothing. It also returns the source and date for the label.
- The service requires a visible link wherever its rates are shown: text
  "Rates By Exchange Rate API", address `https://www.exchangerate-api.com`.

## Behaviour

### Charges

1. Given a BDT account with ৳50,000, when you save an expense of 12,000 with a charge of 15,
   then the balance becomes ৳37,985.
2. Given two BDT accounts, when you transfer 12,000 with a charge of 15, then the sender drops by
   ৳12,015 and the receiver rises by ৳12,000.
3. Given an income of 12,000 with a charge of 15, then the balance rises by ৳11,985 and reports
   count ৳11,985 of income.
4. The charge field moves out of "More options" and sits directly under the amount, for all three
   types. Its label is "Charge (added on top)", or "Charge (taken from what you receive)" for
   income. It is always in the account's currency and shows that currency's symbol.
5. While a charge or a conversion applies, a line under the amount shows the result before
   saving, for example: "Total ৳12,015.00 from City Bank", "Total $12.80 from Visa ($12.30 +
   $0.50 charge)" or "Sends ৳12,015.00 · Savings receives ৳12,000.00".
6. When a transaction is split, the charge is saved once, on the first line that uses the main
   account, or on the first line if none does.

### Typing in another currency

7. Expense and income forms have a currency picker next to the amount. It offers the account's
   currency first, then `base`, then the rest of `profiles.enabled_currencies`. It follows the
   account's currency until you change it. Transfers have no picker: the amount is always in the
   sending account's currency.
8. Given a USD card and base BDT, when you pick BDT, type 1,500 and the rate is 122, then the form
   shows $12.30, the card drops by $12.30, and the entry keeps 1,500 BDT and the rate 122.
9. A rate field appears directly under the amount whenever a conversion applies:
   typed currency ≠ account currency; the two transfer accounts differ; or the account's currency
   is not `base`. If the first or second case applies and the account → base rate is still needed
   separately (three currencies involved), that second rate goes under "More options".
10. The rate always reads "1 [stronger currency] = [number] [weaker currency]", so dollars and
    taka show as "1 USD = 122 BDT" whichever was typed. Choose the direction from the pre-filled
    rate and don't flip it while typing. With no rate known, put BDT on the right if it is in the
    pair, otherwise `base`.
11. A new entry is pre-filled with the latest rate. Under the field, say where it came from:
    "Market rate, 15 Dec" or "Your Currencies page rate". Once you type, it says "Your rate" and
    offers a button that restores the latest. A rate that finishes loading late never overwrites
    one you typed.
12. Changing either currency in the pair pre-fills the rate for the new pair.
13. "Add another after saving" keeps the chosen currency and rate.
14. Splits: lines are typed in the picked currency and each is converted at the same rate. The last
    line absorbs rounding so the lines add up to the converted total. Every line must use an
    account in the main account's currency, otherwise saving is blocked with "All split lines
    must use [currency] accounts."

### Transfers between currencies

15. Given a BDT account and a USD account and a rate of 122, when you transfer 12,000 BDT, then
    the USD account rises by $98.36. If the receiving or sending account is an investment, its
    `current_value` changes by the amount in **its own** currency.
16. The message "Crossing currencies… Set a custom rate under More options" is removed, because
    the rate field is now visible.
17. Phone quick-add: the same transfer shows an editable rate (same wording, pre-fill and source
    label as above) and "Arrives as $98.36", and saves the same rows as the full form. Expense and
    income in quick-add look the same as now, but save `custom_rate` from the latest rate when the
    account is not in `base`.

### Editing

18. Opening a converted entry shows what was typed, its currency and its saved rate, never
    today's rate. Saving without changes alters no amount.
19. Opening an old cross-currency transfer (currencies differ and `entry_rate` is null) pre-fills
    the latest rate and shows "This transfer was saved without converting. Check the rate, then
    save to correct it."
20. Opening any other old foreign-currency entry with no saved rate leaves the rate empty and
    optional, with the Currencies page rate as the placeholder.

### Lists, reports and totals

21. Lists show the total including the charge (−৳12,015.00), with "incl. ৳15.00 charge" below it.
    This applies to Transactions, AccountDetails and the Dashboard's recent list. The detail panel
    shows the total, plus rows for Amount, Charge, Original amount and Rate when present. For a
    transfer it also shows what the other account received.
22. All spending and income totals use `totalIn`: Transactions totals and day totals, Dashboard,
    Reports, Budgets, Money plan, Payees. AccountDetails month in/out uses `totalOf`, as it stays
    in the account's currency. Transfers remain excluded, except for their charge.
23. A transfer's charge counts as spending in the month it happened, in Transactions totals,
    Dashboard, Reports and Money plan. It belongs to no budget and no payee. In Reports' category
    list it appears as "Transfer fees". It must not add to the Dashboard's uncategorized count.
24. Money plan's savings flow and TaxSummary's income and rebate use `amountIn` (no charge, entry's
    own rate). TaxSummary's balance rollback (line 153) uses `balanceDelta`.
25. Changing a rate on the Currencies page doesn't change totals for entries with their own rate.
    Changing the default currency makes entries fall back to the Currencies page rate, because
    their saved rate was for the old one.
26. The Transactions CSV has columns Amount (without charge), Charge, Total, Currency, Original
    amount, Original currency and Rate, alongside the existing ones. Settings → Export all gains
    the same columns.

### Edge cases

- **Rate service is down or offline:** the form never waits for it. It uses the last downloaded
  rate with its date, then the Currencies page rate. With neither, the field is empty.
- **No rate:** saving is blocked with "Enter the exchange rate" when an amount must be converted.
  If only the account → base rate is missing, saving is allowed and `custom_rate` stays null.
- **Rate is zero, negative or not a number:** saving is blocked with the same message.
- **Converted amount rounds to 0.00:** saving is blocked with "Too small to convert".
- **Income charge is equal to or larger than the amount:** saving is blocked with "The charge is
  larger than the amount."
- **Saving fails:** the form stays open with everything typed and shows the error, as now.
- **Who can do this:** only the signed-in owner. Existing row-level security covers the new
  columns, so no policy changes are needed.

## Verification

```powershell
npm run typecheck --silent
npx eslint src --quiet
node --test tests/txMath.test.ts
```

`tests/txMath.test.ts` imports `../src/lib/txMath.ts` and covers at least:

- expense 12000 + charge 15 → `totalOf` 12015, `balanceDelta` −12015
- transfer receiving leg 12000, no charge → `balanceDelta` +12000
- income 12000, charge 15 → 11985
- `convertEntry(1500, 122)` → 12.3 and `convertEntry(12000, 122)` → 98.36
- USD card, 1500 BDT at 122, base BDT → `totalIn` exactly 1500; with a $0.50 charge → 1561
- saved rate 122 with Currencies page rate 130 → uses 122; `custom_rate_currency` USD with base BDT → uses 130

Then click through it with `npm run dev`. Create accounts "Test BDT", "Test BDT 2" (BDT) and
"Test USD" (USD card), and delete them afterwards, which also deletes their transactions. Base
currency is BDT.

1. Expense: 12,000 from Test BDT, charge 15. The form says "Total ৳12,015.00", the balance drops
   by 12,015, and Transactions shows −৳12,015.00 with "incl. ৳15.00 charge".
2. Transfer 12,000 from Test BDT to Test BDT 2, charge 15. They change by −12,015 and +12,000. Only
   15 is added to spending in Reports, under "Transfer fees".
3. Expense on Test USD: pick BDT and type 1,500. The rate is pre-filled with today's market rate
   and its date. Change it to 122: the form shows $12.30 and the card drops by $12.30. Reports adds
   ৳1,500.00.
4. Reopen that expense. It shows 1,500 BDT and 122. Save it unchanged: the balance stays the same.
5. Transfer 12,000 from Test BDT to Test USD at 122. Test USD rises by $98.36. Repeat in phone
   quick-add at a narrow window size with the same result.
6. In browser dev tools, block `open.er-api.com`, remove `ft-live-rates` from local storage and
   open the form. It opens at once with the Currencies page rate, or an empty field.

## Notes

**Decided in the interview**
- Pre-filled rate: live market rate, editable on every entry.
- Both the typed amount and the converted amount are kept.
- Transfer charges count as spending.
- Old double charges are repaired by SQL; unconverted transfers are only listed.
- Reports use each entry's own rate, then the Currencies page.
- Live rates don't change the Currencies page or net worth.
- Quick-add only gets a rate for transfers between currencies.
- Charges are typed in the account's currency.

**Decided while writing, worth a glance**
- Four columns, not the two mentioned in the interview. The rate needs its own column because
  working it back from $12.30 gives 121.95 instead of 122. `custom_rate_currency` prevents wrong
  totals if the default currency is ever switched.
- Income charges reduce income rather than adding to spending, which matches how the balance
  already moves.
- The market rate updates once a day, and your bank's rate will usually differ a little.

**Exceptions to project rules, for this spec only**
- `database.types.ts` is described as generated and read-only, but it is maintained by hand (it has
  narrowed types such as `'income' | 'expense'` that a generator wouldn't produce). Add the four
  columns by hand; regenerating would drop those types.
- TanStack Query isn't installed. Load the live rates the way neighbouring files load data.
