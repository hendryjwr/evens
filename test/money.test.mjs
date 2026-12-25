import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecimal, allocate, computeSplit, balances, balancesByCurrency, countedEntries, toWire, fromWire, convert, parseRate, settlements, isValid, digitsFor, logOf, suggestTitles } from '../js/money.js';

const sum = (a) => a.reduce((x, y) => x + y, 0);

import { parseVenmo, venmoLinks } from '../js/venmo.js';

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

test('currencies are kept apart, main one first', () => {
  const recs = [
    { kind: 'member', id: 'a' }, { kind: 'member', id: 'b' },
    { kind: 'expense', payer: 'a', amount: 1000, shares: { a: 500, b: 500 } },
    { kind: 'expense', payer: 'b', amount: 200, shares: { a: 200 }, currency: 'GBP' },
    { kind: 'payment', from: 'b', to: 'a', amount: 500 },
    { kind: 'expense', payer: 'b', amount: 9, shares: { a: 9 }, currency: 'EUR', deleted: true },
  ];
  assert.deepEqual(balancesByCurrency(recs, 'MXN'), [['MXN', { a: 0, b: 0 }], ['GBP', { a: -200, b: 200 }]]);
  assert.deepEqual(balancesByCurrency([], 'MXN'), [['MXN', {}]]);
});

test('exchange rates', () => {
  for (const [text, want] of [['18', '18'], ['18.50', '18.5'], ['0,056', '0.056'], ['.05', '0.05'], ['1,234.5', '1234.5'], ['0', null], ['', null], ['-2', null], ['x', null]]) assert.equal(parseRate(text), want, text);
  const usd = { from: 'USD', to: 'MXN' };
  assert.equal(convert(15738, { ...usd, base: 'USD', rate: '18' }), 283284);
  assert.equal(convert(10000, { ...usd, base: 'MXN', rate: '0.05' }), 200000);
  assert.equal(convert(1000, { from: 'USD', to: 'JPY', base: 'USD', rate: '150' }), 1500);
  assert.equal(convert(1500, { from: 'JPY', to: 'USD', base: 'USD', rate: '150' }), 1000);
});

const spend = (id, currency, amount, payer = 'a') => ({ kind: 'expense', id, t: 1, title: id, date: '2026-12-24', payer, amount, shares: { a: amount - 2 * Math.floor(amount / 3), b: Math.floor(amount / 3), c: Math.floor(amount / 3) }, ...(currency !== 'MXN' && { currency }) });
const rule = (id, at, extra) => ({ kind: 'conversion', id, t: 1, at, date: '2026-12-24', from: 'USD', to: 'MXN', base: 'USD', rate: '18', ...extra });
const counted = (recs) => Object.fromEntries(countedEntries(recs, 'MXN').map((r) => [r.id, `${r.amount} ${r.currency}`]));

test('a conversion covers only what was picked, and undoing restores everything', () => {
  const recs = [spend('x', 'USD', 10000), spend('y', 'USD', 5000), spend('z', 'MXN', 900)];
  const r = rule('r', 1, { items: ['x'] });
  assert.ok(isValid(r));
  assert.deepEqual(counted([...recs, r]), { x: '180000 MXN', y: '5000 USD', z: '900 MXN' });
  for (const [, net] of balancesByCurrency([...recs, r], 'MXN')) assert.equal(sum(Object.values(net)), 0);
  assert.deepEqual(balancesByCurrency([...recs, { ...r, deleted: true }], 'MXN'), balancesByCurrency(recs, 'MXN'));
});

test('future expenses use the newest rate; earlier ones keep theirs', () => {
  const first = rule('r1', 1, { future: true, except: ['skipped'] });
  const second = rule('r2', 2, { future: true, rate: '20', except: ['skipped', 'early'] });
  assert.ok(isValid(first));
  const recs = [spend('skipped', 'USD', 100), spend('early', 'USD', 100), spend('late', 'USD', 100)];
  assert.deepEqual(counted([...recs, first]), { skipped: '100 USD', early: '1800 MXN', late: '1800 MXN' });
  assert.deepEqual(counted([...recs, first, second]), { skipped: '100 USD', early: '1800 MXN', late: '2000 MXN' });
});

test('conversions can chain but never loop, and shares always add up', () => {
  const there = rule('r1', 1, { items: ['x'], rate: '18.3471' });
  const back = rule('r2', 2, { from: 'MXN', to: 'USD', base: 'MXN', rate: '0.05', future: true, except: [] });
  assert.equal(countedEntries([spend('x', 'USD', 10000), there, back], 'MXN')[0].currency, 'USD');
  for (let i = 1; i < 400; i++) {
    const [e] = countedEntries([spend('x', 'USD', i * 37 + 1), there], 'MXN');
    assert.equal(sum(Object.values(e.shares)), e.amount);
  }
});

test('records survive the trip to the server, and only foreign entries are relabelled', () => {
  const trip = (r) => fromWire(JSON.parse(JSON.stringify(toWire(r))));
  const group = { kind: 'group', id: 'meta', t: 1, name: 'Trip', currency: 'MXN' };
  assert.deepEqual(toWire(group), group);
  assert.deepEqual(toWire(spend('z', 'MXN', 900)), spend('z', 'MXN', 900));
  assert.equal(toWire(spend('x', 'USD', 900)).kind, 'expense/USD');
  assert.ok(!isValid(toWire(spend('x', 'USD', 900)))); // so older versions skip it
  for (const r of [group, spend('x', 'USD', 900), rule('r', 1, { items: ['x'] })]) assert.deepEqual(trip(r), r);
});

test('Venmo usernames and links', () => {
  for (const [text, want] of [['lily-g', 'lily-g'], [' @Lily_G1 ', 'Lily_G1'], ['https://venmo.com/u/lily-g?x=1', 'lily-g'], ['venmo.com/lily-g/', 'lily-g'], ['abc', null], ['a b c d e', null], ['lily&amount=9', null]]) assert.equal(parseVenmo(text), want, text);
  const full = venmoLinks({ txn: 'pay', username: 'lily-g', amount: 3147, note: 'Trip & food' });
  assert.equal(full.app, 'venmo://paycharge?txn=pay&recipients=lily-g&amount=31.47&note=Trip%20%26%20food');
  assert.equal(venmoLinks({ txn: 'charge', amount: 500, note: 'Trip' }).app, 'venmo://paycharge?txn=charge&amount=5.00&note=Trip');
  const member = { kind: 'member', id: 'a', t: 1, name: 'Lily' };
  assert.ok(isValid({ ...member, venmo: 'lily-g' }) && isValid(member) && !isValid({ ...member, venmo: 'x&y=12' }));
});

test('activity notes who did what, and only real changes', () => {
  const e = spend('x', 'USD', 900);
  const log = (old, next) => logOf(old, next, 'me', 'l1', 5);
  const ok = (l) => isValid({ ...l, t: 1 });
  assert.equal(log(undefined, e).act, 'add');
  assert.equal(log(e, { ...e, deleted: true }).act, 'delete');
  assert.equal(log({ ...e, deleted: true }, e).act, 'restore');
  assert.equal(log(e, { ...e, t: 9 }), null);
  const bigger = log(e, spend('x', 'USD', 1200));
  assert.deepEqual([bigger.was.amount, bigger.now.amount, bigger.split], [900, 1200, undefined]);
  assert.equal(log(e, { ...e, shares: { a: 900 } }).split, true);
  assert.equal(log(undefined, { kind: 'member', id: 'm' }), null);
  for (const l of [log(undefined, e), bigger, log(undefined, rule('r', 1, { items: ['x'] })), log(undefined, { kind: 'payment', id: 'p', from: 'a', to: 'b', amount: 5, date: '2026-12-24' })]) assert.ok(ok(l));
  assert.ok(!ok({ ...bigger, was: undefined }));
  assert.ok(!ok({ ...bigger, now: { ...bigger.now, currency: 'nope' } }));
  assert.ok(!ok({ ...bigger, by: 7 }));
  // Balances ignore the log.
  assert.deepEqual(balancesByCurrency([e, { ...bigger, t: 1 }], 'MXN'), balancesByCurrency([e], 'MXN'));
});

test('suggested names: most used first, then common ones, narrowed as you type', () => {
  const ex = [['Taxi', 1], ['Tacos', 2], ['taxi ', 3], ['Museum', 4]].map(([title, t]) => ({ title, t }));
  assert.deepEqual(suggestTitles(ex), ['taxi', 'Museum', 'Tacos', 'Dinner']);
  assert.deepEqual(suggestTitles(ex, 'ta'), ['taxi', 'Tacos']);
  assert.deepEqual(suggestTitles(ex, 'Tacos'), []);
});

test('pictures are guessed from whole words, in English and Spanish', async () => {
  const { kindOf, PICTURES } = await import('../js/kinds.js');
  const want = { 'Airport taxi': 'taxi', Uber: 'taxi', 'Tacos al pastor': 'food', 'Dinner @ Pujol!': 'food', Dinner: 'food', 'Café de olla': 'coffee', Margaritas: 'drinks',
    'Hotel, 3 nights': 'bed', Airbnb: 'bed', 'Casa Gilardi': 'sights', Groceries: 'groceries', 'Flights to CDMX': 'plane', 'Xochimilco boat': 'boat', Tickets: 'tickets',
    'Museo Frida Kahlo': 'sights', Farmacia: 'pharmacy', 'Bus to Oaxaca': 'train', Gin: 'drinks', Taxi: 'taxi', Cenote: 'beach',
    // not fooled by part of a word
    Carlos: 'other', Barbara: 'other', Ginger: 'other', Teamwork: 'other', '': 'other', '🎉': 'other' };
  assert.equal(kindOf('Boat hire'), 'boat');
  assert.equal(kindOf('Car hire'), 'car');
  for (const [title, kind] of Object.entries(want)) assert.equal(kindOf(title), kind, title);
  for (const kind of Object.values(want)) assert.ok(PICTURES[kind]);
});

test('whole amounts are shown without cents, and nothing else changes', async () => {
  const { format } = await import('../js/money.js');
  const digits = (text) => text.replace(/[^\d.,-]/g, '');
  assert.match(digits(format(600000, 'MXN')), /^6[.,]?000$/);
  assert.match(digits(format(100000000, 'USD')), /^1[.,]000[.,]000$/);
  assert.match(digits(format(600050, 'USD')), /^6[.,]?000[.,]50$/);
  assert.match(digits(format(600010, 'USD')), /^6[.,]?000[.,]10$/);
  assert.equal(digits(format(0, 'USD')), '0');
  assert.match(digits(format(6000, 'JPY')), /^6[.,]?000$/);
  assert.match(digits(format(-92800, 'MXN')), /^-928$/);
});

test('a plain $ always means US dollars', async () => {
  const { format, signOf } = await import('../js/money.js');
  assert.equal(signOf('USD'), '$');
  assert.equal(signOf('MXN'), 'MX$');
  for (const c of ['MXN', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'COP']) assert.notEqual(signOf(c), '$', c);
  assert.ok(!format(1250, 'USD').includes('US'));
  assert.ok(format(1250, 'MXN').includes('MX$'));
});
