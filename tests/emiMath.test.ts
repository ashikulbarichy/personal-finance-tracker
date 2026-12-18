// Run with: node --test tests/emiMath.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emiDueDate, emiLabel, emiStatus, spread, type EmiPayment, type EmiTerms } from '../src/lib/emiMath.ts';

const plan = (o: Partial<EmiTerms> = {}): EmiTerms => ({
  total_amount: 120000, months: 12, first_due_date: '2027-01-05', paid_before: 0, cash_price: null, closed_at: null, ...o,
});
const pay = (n: number, amount = 10000, o: Partial<EmiPayment> = {}): EmiPayment => ({
  emi_number: n, amount, charge_amount: null, transaction_date: `${emiDueDate('2027-01-05', Math.max(1, n))}T06:00:00Z`, ...o,
});
const sum = (a: number[]) => Math.round(a.reduce((s, n) => s + n, 0) * 100) / 100;

test('spread: equal payments, with the last one taking the remainder', () => {
  assert.deepEqual(spread(120000, 12), Array(12).fill(10000));
  const uneven = spread(100000, 12);
  assert.deepEqual(uneven, [...Array(11).fill(8333.33), 8333.37]);
  assert.equal(sum(uneven), 100000);
  assert.deepEqual(spread(1000, 0), []);
});

test('due dates clamp to the end of a shorter month and cross years', () => {
  const from = (first: string, count: number) => Array.from({ length: count }, (_, i) => emiDueDate(first, i + 1));
  assert.deepEqual(from('2027-01-31', 4), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(emiDueDate('2028-01-31', 2), '2028-02-29');
  assert.deepEqual(from('2026-11-30', 4), ['2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28']);
});

test('three months paid', () => {
  const s = emiStatus(plan(), [pay(1), pay(2), pay(3)]);
  assert.deepEqual([s.paid, s.left, s.paidCount, s.finished], [30000, 90000, 3, false]);
  assert.deepEqual(s.next, { number: 4, due: '2027-04-05', amount: 10000 });
  assert.equal(s.unpaid.length, 9);
});

test('paying more one month lowers the others', () => {
  const s = emiStatus(plan(), [pay(1, 11000)]);
  assert.equal(s.unpaid.length, 11);
  assert.equal(sum(s.unpaid.map((u) => u.amount)), 109000);
});

test('months paid before tracking count like linked payments', () => {
  const a = emiStatus(plan({ paid_before: 3 }), []);
  const b = emiStatus(plan(), [pay(1), pay(2), pay(3)]);
  assert.deepEqual([a.paid, a.left, a.next, a.paidCount], [b.paid, b.left, b.next, b.paidCount]);
});

test('a skipped month is next', () => {
  assert.equal(emiStatus(plan(), [pay(2)]).next?.number, 1);
});

test('something left after the last month becomes one extra payment', () => {
  const used = Array.from({ length: 12 }, (_, i) => pay(i + 1, i === 11 ? 9500 : 10000));
  const s = emiStatus(plan(), used);
  assert.deepEqual(s.next, { number: 13, due: '2027-12-05', amount: 500 });
  assert.equal(s.finished, false);
  const done = emiStatus(plan(), [...used, pay(13, 500)]);
  assert.deepEqual([done.left, done.finished, done.next], [0, true, null]);
});

test('full cost and extra cost include the upfront payment and charges', () => {
  const s = emiStatus(plan({ cash_price: 115000 }), [pay(0, 5000)]);
  assert.deepEqual([s.upfront, s.fullCost, s.extraCost, s.paid, s.paidCount], [5000, 125000, 10000, 0, 0]);
  assert.equal(emiStatus(plan(), [pay(1, 10000, { charge_amount: 15 })]).fullCost, 120015);
  assert.equal(emiStatus(plan(), []).extraCost, null);
});

test('closed early: nothing left, and only what was paid counts', () => {
  const s = emiStatus(plan({ closed_at: '2027-06-10T00:00:00Z' }), [1, 2, 3, 4, 5, 6].map((n) => pay(n)));
  assert.deepEqual([s.paid, s.left, s.finished, s.fullCost, s.next, s.unpaid.length], [60000, 0, true, 60000, null, 0]);
});

test('paying everything early finishes the plan', () => {
  const s = emiStatus(plan(), [pay(1, 120000)]);
  assert.deepEqual([s.left, s.finished, s.next, s.unpaid.length], [0, true, null, 0]);
});

test('asOf ignores what happened later', () => {
  const asOf = new Date(2027, 0, 20, 23, 59, 59);
  const s = emiStatus(plan({ closed_at: '2027-03-01T00:00:00Z' }), [pay(1), pay(2)], asOf);
  assert.deepEqual([s.paid, s.left, s.finished], [10000, 110000, false]);
  // Months paid before tracking only count once they were due.
  assert.equal(emiStatus(plan({ paid_before: 3 }), [], asOf).paid, 10000);
});

test('numerics that arrive as strings are converted', () => {
  const terms = { ...plan({ cash_price: 1 }), total_amount: '120000.00', cash_price: '115000.00' } as unknown as EmiTerms;
  const rows = [{ ...pay(1), amount: '10000.50', charge_amount: '2.50' }] as unknown as EmiPayment[];
  const s = emiStatus(terms, rows);
  assert.deepEqual([s.paid, s.left, s.charges, s.fullCost, s.extraCost], [10000.5, 109999.5, 2.5, 120002.5, 5002.5]);
});

test('labels', () => {
  assert.deepEqual([emiLabel(4, 12), emiLabel(0, 12), emiLabel(13, 12)], ['EMI 4/12', 'EMI upfront', 'EMI 13/13']);
});
