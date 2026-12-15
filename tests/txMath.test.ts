// Run with: node --test tests/txMath.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  amountIn, balanceDelta, chargeIn, convertEntry, convertSplits, entryMoney, reportRate, totalIn, totalOf, transferMoney,
} from '../src/lib/txMath.ts';

const base = 'BDT';
const noRates = {};
const expense = (o: object) => ({ type: 'expense' as const, ...entryMoney({
  typed: 12000, typedCurrency: 'BDT', currency: 'BDT', charge: null, entryRate: null, baseRate: null, base, ...o,
}) });

test('a charge is added on top of an expense', () => {
  const t = expense({ charge: 15 });
  assert.equal(totalOf(t), 12015);
  assert.equal(balanceDelta(t), -12015);
  assert.equal(totalIn(t, base, noRates), 12015);
});

test('a charge comes out of an income', () => {
  const t = { ...expense({ charge: 15 }), type: 'income' as const };
  assert.equal(balanceDelta(t), 11985);
  assert.equal(totalIn(t, base, noRates), 11985);
  assert.equal(amountIn(t, base, noRates), 12000);
});

test('a transfer charges only the sender', () => {
  const legs = transferMoney({ amount: 12000, from: 'BDT', to: 'BDT', charge: 15, entryRate: null, baseRate: null, base });
  assert.equal(balanceDelta({ type: 'expense', ...legs.out }), -12015);
  assert.equal(balanceDelta({ type: 'income', ...legs.in }), 12000);
  assert.equal(legs.in.charge_amount, null);
  assert.equal(legs.in.entry_rate, null);
});

test('converting an entry', () => {
  assert.equal(convertEntry(1500, 122), 12.3);
  assert.equal(convertEntry(12000, 122), 98.36);
});

test('taka typed on a dollar card keeps both amounts and reports exactly', () => {
  const t = expense({ typed: 1500, currency: 'USD', entryRate: 122 });
  assert.deepEqual(
    [t.amount, t.currency, t.original_amount, t.original_currency, t.entry_rate, t.custom_rate, t.custom_rate_currency],
    [12.3, 'USD', 1500, 'BDT', 122, 122, 'BDT'],
  );
  assert.equal(totalIn(t, base, noRates), 1500);
  assert.equal(totalIn(expense({ typed: 1500, currency: 'USD', entryRate: 122, charge: 0.5 }), base, noRates), 1561);
});

test('BDT to USD transfer matches the example in the spec', () => {
  const legs = transferMoney({ amount: 12000, from: 'BDT', to: 'USD', charge: 15, entryRate: 122, baseRate: null, base });
  assert.deepEqual(legs.out, {
    amount: 12000, currency: 'BDT', charge_amount: 15, original_amount: null, original_currency: null,
    entry_rate: null, custom_rate: null, custom_rate_currency: null,
  });
  assert.deepEqual(legs.in, {
    amount: 98.36, currency: 'USD', charge_amount: null, original_amount: 12000, original_currency: 'BDT',
    entry_rate: 122, custom_rate: 122, custom_rate_currency: 'BDT',
  });
});

test('USD to BDT transfer, with the fee reported in taka', () => {
  const legs = transferMoney({ amount: 100, from: 'USD', to: 'BDT', charge: 2, entryRate: 1 / 122, baseRate: null, base });
  assert.equal(legs.in.amount, 12200);
  assert.equal(legs.in.custom_rate, null);
  assert.equal(Math.round(chargeIn({ type: 'expense', ...legs.out }, base, noRates) * 100) / 100, 244);
});

test('a transfer between two foreign currencies derives the second base rate', () => {
  const legs = transferMoney({ amount: 100, from: 'USD', to: 'EUR', charge: null, entryRate: 1.25, baseRate: 120, base });
  assert.equal(legs.in.amount, 80);
  assert.equal(legs.out.custom_rate, 120);
  assert.equal(legs.in.custom_rate, 150);
});

test("an entry's own rate wins unless it was for another base currency", () => {
  const t = { currency: 'USD', custom_rate: 122, custom_rate_currency: 'BDT' };
  assert.equal(reportRate(t, 'BDT', { USD: 130 }), 122);
  assert.equal(reportRate({ ...t, custom_rate_currency: 'USD' }, 'BDT', { USD: 130 }), 130);
  assert.equal(reportRate({ ...t, custom_rate: null, custom_rate_currency: null }, 'BDT', {}), null);
  assert.equal(reportRate({ ...t, currency: 'BDT' }, 'BDT', {}), 1);
});

test('split lines add up to the converted total', () => {
  const lines = convertSplits([500, 500, 500], 122);
  assert.deepEqual(lines, [4.1, 4.1, 4.1]);
  const uneven = convertSplits([100, 100, 100], 122);
  assert.equal(Math.round(uneven.reduce((s, n) => s + n, 0) * 100) / 100, convertEntry(300, 122));
});
