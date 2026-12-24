import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecimal, allocate, computeSplit, balances, settlements, isValid, digitsFor } from '../js/money.js';

const sum = (a) => a.reduce((x, y) => x + y, 0);

test('reads amounts the way people type them', () => {
  for (const [text, want] of [['12.50', 1250], ['12,5', 1250], ['1,234.50', 123450], ['1.234,50', 123450],
    ['1,234', 123400], ['.5', 50], ['7', 700], ['0', 0], ['1.234', null], ['', null], ['.', null],
    ['-5', null], ['1.2.3', null], ['abc', null], ['99999999999999', null]]) {
    assert.equal(parseDecimal(text, 2), want, text);
  }
  assert.equal(parseDecimal('1500', digitsFor('JPY')), 1500);
  assert.equal(parseDecimal('15.5', digitsFor('JPY')), null);
});

test('splits never lose or invent a cent', () => {
  for (let i = 0; i < 3000; i++) {
    const total = 1 + Math.floor(Math.random() * 1e9);
    const weights = Array.from({ length: 1 + (i % 9) }, () => 1 + Math.floor(Math.random() * 500));
    assert.equal(sum(allocate(total, weights, String(i))), total);
  }
  assert.deepEqual(allocate(1000, [1, 1, 1]), [334, 333, 333]);
  assert.equal(sum(allocate(1e12, [3333, 3333, 3334])), 1e12);
});

test('split modes', () => {
  assert.deepEqual(computeSplit('equal', 900, { a: true, b: true, c: false }, 2).shares, { a: 450, b: 450 });
  assert.deepEqual(computeSplit('amount', 900, { a: '4', b: '5' }, 2).shares, { a: 400, b: 500 });
  assert.equal(computeSplit('amount', 900, { a: '4', b: '' }, 2).left, 500);
  assert.equal(computeSplit('amount', 900, { a: '10' }, 2).left, -100);
  assert.deepEqual(computeSplit('percent', 1000, { a: '25', b: '75' }, 2).shares, { a: 250, b: 750 });
  assert.equal(computeSplit('percent', 1000, { a: '25', b: '70' }, 2).left, 500);
  assert.deepEqual(computeSplit('shares', 900, { a: '1', b: '2' }, 2).shares, { a: 300, b: 600 });
  assert.ok(computeSplit('shares', 900, { a: '0' }, 2).error);
  assert.ok(computeSplit('equal', 900, { a: false }, 2).error);
});

test('balances sum to zero and suggested payments clear them', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  for (let i = 0; i < 300; i++) {
    const recs = ids.map((id) => ({ kind: 'member', id }));
    for (let k = 0; k < 12; k++) {
      const amount = 1 + Math.floor(Math.random() * 1e5);
      const who = ids.filter(() => Math.random() > 0.4);
      if (!who.length) who.push('a');
      const parts = allocate(amount, who.map(() => 1), String(k));
      recs.push({ kind: 'expense', payer: ids[k % 5], amount, shares: Object.fromEntries(who.map((w, j) => [w, parts[j]])) });
    }
    const net = balances(recs);
    assert.equal(sum(Object.values(net)), 0);
    const pays = settlements(net);
    assert.ok(pays.length < ids.length);
    const after = balances([...recs, ...pays.map((p) => ({ kind: 'payment', ...p }))]);
    assert.ok(Object.values(after).every((v) => v === 0));
  }
});

test('deleted records do not count; malformed ones are rejected', () => {
  const e = { kind: 'expense', id: 'x', t: 1, title: 'Taxi', payer: 'a', amount: 10, shares: { b: 10 }, date: '2026-01-02' };
  assert.deepEqual(balances([{ ...e, deleted: true }]), {});
  assert.ok(isValid(e));
  assert.ok(!isValid({ ...e, amount: 11 }));
  assert.ok(!isValid({ ...e, amount: '10' }));
  assert.ok(!isValid({ ...e, date: 'soon' }));
  assert.ok(!isValid(null));
});

test('simplifies who pays who: me -> Alan 100, Alan -> Susie 50, Susie -> me 100', () => {
  const owes = (from, to, amount) => ({ kind: 'expense', payer: to, amount, shares: { [from]: amount } });
  const net = balances([owes('me', 'alan', 10000), owes('alan', 'susie', 5000), owes('susie', 'me', 10000)]);
  assert.deepEqual(net, { me: 0, alan: 5000, susie: -5000 });
  assert.deepEqual(settlements(net), [{ from: 'susie', to: 'alan', amount: 5000 }]);
});
