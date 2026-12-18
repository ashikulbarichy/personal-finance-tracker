# 002 — EMI plans

Written: 2026-12-15 · Status: executed

## Goal

Track something bought in installments, such as a phone on a card EMI, as one plan. The user
enters the total payment, picks the number of months and picks the card it is charged to. The
app works out the monthly amount, reminds them each month, and saves each payment as a normal
expense linked to the plan. The plan always shows the full cost, what is paid and what is left.

**Terms used below**
- **Total payment**: everything paid through the monthly installments, interest included.
- **Paid upfront**: an optional single amount paid at purchase (down payment plus processing fee).
  It is not part of the total payment.
- **Full cost**: paid upfront + total payment + any charges on the payments.

## Out of scope

- Posting payments automatically. The user always confirms, as with Recurring.
- Reading card statements, credit limits, billing cycles or interest-rate (APR) calculations.
- EMIs the user *receives* from someone else.
- Changing how Loans or Recurring work, or moving existing loans into EMI plans.
- Taking future EMIs out of "Safe to spend". It doesn't subtract recurring bills today either.
- Setting up a plan inside the phone quick-add. Its existing "More" button opens the full form.
- Payments from an account in a different currency than the plan.
- Phone push notifications. Reminders appear in the app's notification panel.
- Moving existing screens to TanStack Query, or tidying files beyond what is listed.

## Files in scope

| File | Change |
|---|---|
| `supabase/migrations/20261215130000_emi_plans.sql` | new: record of the SQL in step 2 |
| `src/lib/database.types.ts` | add `emi_plans` and two `transactions` columns (see Notes) |
| `src/lib/emiMath.ts` | new: all EMI arithmetic, no runtime imports |
| `tests/emiMath.test.ts` | new |
| `src/lib/emi.ts` | new: create, pay, link, unlink, close, reopen, delete (Supabase calls) |
| `src/components/emi/useEmiPlans.ts` | new: loads plans with their payments |
| `src/components/emi/EmiFormModal.tsx` | new: create and edit a plan |
| `src/components/emi/EmiPayModal.tsx` | new: pay one month, or pay the rest |
| `src/pages/Emi.tsx` | new: list at `/emi` |
| `src/pages/EmiDetails.tsx` | new: one plan at `/emi/:id` |
| `src/App.tsx` | two routes |
| `src/lib/nav.ts` | nav item "EMI" under Accounts, page titles |
| `src/components/layout/AppShell.tsx` | phone back button and More-tab highlight for `/emi` |
| `src/pages/More.tsx` | "EMI" row |
| `src/components/transactions/TransactionFormModal.tsx` | "Pay by EMI" entry point; limits when editing an EMI payment |
| `src/pages/Transactions.tsx` | "EMI 4/12" label, link to the plan, duplicate, CSV |
| `src/pages/Dashboard.tsx` | EMIs in "Coming up" |
| `src/lib/notifications.ts` | notice kind `emi`, `emiPlanId` |
| `src/components/notifications/NotificationsContext.tsx` | due-EMI notices, record from the panel |
| `src/components/notifications/NotificationPanel.tsx` | icon and "Record now" for EMIs |
| `src/components/plan/useMoneyPlan.ts` | amount left counts as debt |
| `src/pages/DebtPlan.tsx` | EMI rows and their Pay button |
| `src/pages/TaxSummary.tsx` | amount left as a liability on the chosen date |
| `src/pages/Settings.tsx` | EMI columns in the full export |

Reports, Budgets, Payees and account pages need no edits. EMI payments are ordinary expenses
there.

## Database changes

Run status: **done** (2026-12-15: step 3 returned true, 1, 2)

**Step 1: check first (changes nothing).** Expect one row: `true, true, false, 0`.

```sql
select
  to_regclass('public.transactions') is not null                        as has_transactions,
  to_regprocedure('public.update_updated_at_column()') is not null      as has_updated_at_function,
  to_regclass('public.emi_plans') is not null                           as emi_plans_exists,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'transactions'
      and column_name in ('emi_plan_id', 'emi_number'))                 as emi_columns;
```

If the result differs, stop and paste it back before running step 2.

**Step 2: add the plans table and link transactions to it.** No existing row is changed.

```sql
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
```

**Step 3: confirm.** Expect one row: `true, 1, 2`.

```sql
select
  (select relrowsecurity from pg_class where oid = 'public.emi_plans'::regclass)  as rls_on,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'emi_plans')                      as policies,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'transactions'
      and column_name in ('emi_plan_id', 'emi_number'))                           as emi_columns;
```

Nothing that can be worked out is stored: amount paid, amount left and the schedule all come from
the plan and its linked transactions. Account balances keep moving through the existing
`apply_transaction_delta` trigger.

## Interfaces

`src/lib/emiMath.ts` (type-only imports, so `node --test` can run it):

```ts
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

/** Equal amounts rounded down to 2 decimals; the last one takes the remainder. */
export function spread(total: number, count: number): number[];
/** Due date of month n. The 31st becomes the last day of a shorter month. */
export function emiDueDate(firstDue: string, n: number): string;
export function emiStatus(plan: EmiTerms, payments: EmiPayment[], asOf?: Date): {
  upfront: number; charges: number;
  paid: number;                 // installments only: no upfront, no charges
  left: number;
  paidCount: number;
  unpaid: EmiDue[];             // in order
  next: EmiDue | null;
  finished: boolean;
  fullCost: number;
  extraCost: number | null;     // fullCost − cash_price
};
```

Rules:
- `paid` = the first `paid_before` amounts of `spread(total_amount, months)` + the amounts of
  linked payments numbered 1 or more.
- `left` = `total_amount − paid`, never below 0. It is 0 when the plan is closed.
- `unpaid` = month numbers that are neither in `paid_before` nor linked. Their amounts are
  `spread(left, unpaid.length)`, so paying a little more or less one month corrects itself.
- If every month number is used but something is still left, `next` is one extra payment for the
  whole amount left, numbered one above the highest, due on the last month's due date.
- `finished` = closed, or `left` is below 0.005. A finished plan has no `unpaid` and no `next`.
- `fullCost` = upfront + charges + `max(total_amount, paid)`. When closed early, it is
  upfront + charges + `paid`.
- With `asOf`, ignore payments dated later, months in `paid_before` due later, and a `closed_at`
  that is later.
- Convert database numerics with `Number()` before any arithmetic.

`src/lib/emi.ts` returns `{ error: string | null }` from every write and dispatches
`ft-data-changed` on success. `payEmi` is the only place that creates a payment; the plan page,
the debt page and the notification panel all use it.

## Behaviour

**Creating a plan**

1. In New transaction → Expense, a "Pay by EMI" button opens the EMI form. The amount, title,
   payee, category and account already entered carry over, with the amount as the cash price. It
   is hidden for income, transfers, split entries and when editing. "New EMI" on `/emi` opens the
   same form empty.
2. The form shows these first, in this order:
   - **What did you buy?** (required)
   - **Total payment** (required)
   - **Months** (required): buttons for 3, 6, 9, 12, 18, 24 and 36, plus a box for any whole
     number from 2 to 120. 12 is selected at first.
   - **Monthly payment**: filled in from total ÷ months, and editable.
   - **Card or account** (required): credit and virtual cards first, then other active accounts
     except investments, each with its currency.
   - **First payment due** (required): starts as one month after the purchase date.
3. Total, months and monthly stay in step. Changing the total or the months recalculates the
   monthly amount. Changing the monthly amount sets the total to monthly × months. Only the total
   and months are saved.
4. Under "More details": category, payee, purchase date (today), cash price, paid upfront and the
   account it came from (starts as the chosen card), and how many months are already paid.
5. The plan's currency is the chosen card's currency. Upfront and later payments can only use
   accounts in that currency.
6. A line above Save sums it up, for example: "12 payments of ৳10,000 from City Visa, first on
   5 Jan 2027. Full cost ৳125,000, ৳10,000 more than the cash price." The last part appears only
   with a cash price, and reads "less than" when it is lower. If the last payment differs, say so:
   "11 payments of ৳8,333.33 and a last one of ৳8,333.37".
7. When "already paid" is above 0, the form asks what to do with those months:
   - **They're already in my balance** (selected): saved as `paid_before`. No transactions are
     added and no balance changes.
   - **Add them as expenses**: one linked expense per month, dated on its due date. A note says
     the card's balance will change by the total of those payments.
8. A hint says: "Already saved the full price as an expense? Delete that entry, or the purchase
   counts twice. Already saved some monthly payments? Leave this at 0 and link them from the plan."
9. Saving creates the plan, the upfront expense (`emi_number` 0, dated on the purchase date) and
   any added months, then opens the plan page. If an expense fails to save, the new plan is
   removed and the error is shown. If that removal fails too, the message says so.

**The plan page and list**

10. `/emi` lists open plans first, by next due date, then finished ones. Each row shows the name,
    card, "4 of 12 paid", a progress bar, the amount left, and the next amount and date. Above the
    list: total left and total due this month, converted to the default currency.
11. `/emi/:id` shows full cost, paid so far and left, the extra cost over the cash price when
    known, and every month with its number, due date, amount and state: Paid (with the date),
    Already paid, Due, Overdue or Upcoming. The upfront payment is listed above month 1.
12. Pay opens a small form: amount (filled in), charge (optional), card (the plan's) and date
    (today). It pays the next unpaid month. Saving creates an expense titled with the plan's name
    and using its category and payee, and the card balance falls by amount + charge.
13. "Pay the rest" fills in the whole amount left, editable because banks may discount it or add a
    fee. Saving records one payment and closes the plan, whatever the amount.
14. When the last amount is paid, the plan shows "Paid off" and the app celebrates as it does for
    a paid-off loan.
15. "Link an existing expense" on an unpaid month lists recent expenses in the plan's currency
    that aren't transfers, splits, loan payments, balance adjustments or already in a plan, with a
    search box. Linking one marks the month paid without changing any balance. "Unlink" on a paid
    month keeps the expense and makes the month unpaid.
16. Edit changes the name, card, category, payee, total, months, first due date, purchase date and
    cash price. Months can't go below the highest month paid, and the total can't go below what is
    already paid. Changing the card affects only later payments.
17. "Close plan" stops reminders and clears the amount left without a payment, for example after a
    return. "Reopen" undoes it. "Delete plan" removes the plan and keeps its payments as ordinary
    expenses. Close and Delete confirm first in the app's own `Modal`, not `window.confirm`.

**The rest of the app**

18. Only actual payments count as spending, each in the month it is paid, under the plan's
    category. Creating a plan adds no spending except the upfront payment and any months added
    under 7.
19. Transactions shows "EMI 4/12" beside each payment ("EMI upfront" for number 0), and its
    detail panel links to the plan. Searching "emi" finds them.
20. Editing a payment in the full form keeps its link. Type and Split are hidden, and the account
    list only offers the plan's currency. Duplicating a payment makes an ordinary expense with no
    link. Deleting one makes its month unpaid again, and Undo restores it with its link.
21. When an unpaid month is due or overdue, the notification panel shows one notice per plan:
    "iPhone · EMI 4/12 is due today", with the amount and, if more are overdue, how many. "Record
    now" pays that month at the suggested amount from the plan's card. The button is hidden if
    that card was deleted or archived; tapping the notice opens the plan.
22. Home's "Coming up" mixes each open plan's next payment with recurring items by date and keeps
    its limit of three.
23. The amount left on open plans counts as debt in net worth, "You owe" and the debt-free plan,
    converted at the Currencies page rate. EMI payments also count in "Paid off so far" and "Your
    pace". They stay out of the "pay yourself first" total, because they already count as spending.
    Pay on an EMI in the debt-free plan opens `/emi/:id?pay=1` with the payment form open.
24. Tax summary lists the amount left on the chosen date as a liability under loans, for plans
    purchased on or before it.
25. Both CSV exports gain "EMI plan" and "EMI payment" columns, such as `iPhone` and `4/12`.

### Edge cases

- Total ৳100,000 over 12 months: 11 payments of 8,333.33 and one of 8,333.37.
- First due 31 January: then 28 February (29 in a leap year), 31 March, 30 April.
- Same month paid twice, by double tap or on two devices: the database refuses the second (error
  `23505`). Show "Month 4 is already paid" and reload. Pay is disabled while saving.
- Payment saved but closing fails in "Pay the rest": keep the payment and say "Payment saved, but
  the plan couldn't be closed. Use Close plan."
- Network failure on any save: the form stays open with the typed values and the error. If loading
  fails, show the error with a Retry button, not "No EMI plans yet".
- No plans: an empty state explains EMI and offers "New EMI". No accounts: ask the user to add one.
- Card deleted: the plan stays, its payments from that card are gone with it, and Pay asks for
  another card in the same currency.
- Invalid input (total 0 or blank, months outside 2–120 or not whole, months already paid equal to
  or above the total months, no card): Save is blocked with a message naming the field.
- Amounts show paisa only when they aren't whole, as charges do now.
- Another user's plan URL: "EMI plan not found". Row-level security returns nothing.

## Verification

```powershell
npm run typecheck --silent
npx eslint src --quiet
node --test tests/emiMath.test.ts tests/txMath.test.ts
```

`tests/emiMath.test.ts` covers at least:

- `spread(120000, 12)` → twelve 10,000s; `spread(100000, 12)` → 11 × 8,333.33 and 8,333.37, adding
  up to exactly 100,000
- due dates from 31 January across February in a normal and a leap year, and across a year end
- 120,000 over 12 with months 1–3 paid → paid 30,000, left 90,000, next is month 4
- paying 11,000 in month 1 → the other 11 add up to 109,000
- `paid_before` 3 with no payments → same paid, left and next as three linked payments
- month 2 linked but not month 1 → next is month 1
- all months used with 500 left → one extra payment of 500, number 13
- upfront 5,000, cash price 115,000 → full cost 125,000, extra cost 10,000
- closed with 60,000 paid → left 0, finished, full cost uses 60,000
- `asOf` before the second payment → only the first counts

Then click through it with `npm run dev`. With the user's agreement, create "Test Card" (BDT
credit card, balance 0) and "Test Cash" (BDT, 20,000). Base currency is BDT. Delete the test
plans, expenses and accounts afterwards.

1. New transaction → Expense → Pay by EMI. Enter "Test phone", total 120,000, 12 months, Test
   Card, cash price 115,000, upfront 5,000 from Test Cash, first due today. Monthly shows 10,000
   and full cost 125,000. Change months to 6: monthly shows 20,000. Set it back to 12 and save.
2. Test Cash is 15,000 and Test Card is still 0. Reports adds 5,000 of spending, not 125,000.
3. The notification panel shows EMI 1/12 due today. Record it: Test Card is −10,000, the plan shows
   1 of 12 and 110,000 left, and the notice disappears.
4. Transactions shows "EMI 1/12" with a link to the plan. Delete it: the month is unpaid and the
   card is 0. Undo: both come back.
5. The debt-free plan shows the 110,000 left separately from the card's 10,000.
6. Save an ordinary 10,000 expense on Test Card, then link it to month 2. The balance doesn't move
   and the plan shows 2 of 12.
7. "Pay the rest" with 95,000: the plan is paid off, left is 0, and full cost is 120,000
   (5,000 + 20,000 + 95,000).
8. Create a second plan with 3 months already paid, "already in my balance". The card doesn't move
   and the next payment is month 4.
9. At a narrow window, open the list, the plan and the form. Nothing is cut off and Pay works.
10. Delete a plan: its payments stay in Transactions as ordinary expenses.

## Notes

**Asked for by the user**
- One plan holds all the payments for one purchase.
- The user chooses the number of months, the total payment and the card.

**From the plan the user agreed to**
- Monthly payments count as spending; the full price does not.
- The amount left counts as debt.
- Payments are confirmed by the user, never posted automatically.

**Decided while writing, worth a glance**
- Down payment and processing fee share one "Paid upfront" amount, to keep the form short.
- The monthly amount can be typed instead of the total, since bank messages often state only that.
- Months already paid default to "already in my balance", so adding a plan midway doesn't lower a
  balance that is already right.
- Deleting a plan keeps its payments, because that money was really spent.
- Creating a plan lowers net worth by the whole total payment at once, since it is owed from then.

**Exception to project rules, for this spec only**
- `database.types.ts` is maintained by hand in practice (see spec 001). Add the table and the two
  columns by hand.
- TanStack Query isn't installed. Load data the way neighbouring files do, but handle load errors.
