// All amounts are whole numbers of the currency's smallest unit (cents, pence, yen).

const MAX = 1e12;

export function digitsFor(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
}

// The same signs on every phone, whatever its language: "$" is always US dollars, and pesos are "MX$".
export const signOf = (currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency })
  .formatToParts(0).find((p) => p.type === 'currency').value;

// Whole amounts lose their cents: "$6,000", but "$6,000.50".
export function format(minor, currency) {
  const whole = minor % 10 ** digitsFor(currency) === 0;
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency, ...(whole && { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  }).formatToParts(minor / 10 ** digitsFor(currency)).map((p) => (p.type === 'currency' ? signOf(currency) : p.value)).join('');
}

// For putting an amount back into a text field: 1250 -> "12.50"
export function toInput(minor, digits) {
  return (minor / 10 ** digits).toFixed(digits);
}

// "12.50", "12,50" and "1,234.50" all become plain "1234.50". Null when it isn't a clear number.
function plainNumber(text) {
  let s = String(text).replace(/[\s'’]/g, '');
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const dot = s.lastIndexOf('.');
  const comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    const [dec, group] = dot > comma ? ['.', ','] : [',', '.'];
    s = s.split(group).join('');
    if (s.split(dec).length > 2) return null;
    s = s.replace(dec, '.');
  } else if (comma >= 0) {
    // "1,234" is a thousand and something, "0,056" is a decimal
    s = /^[1-9]\d{0,2}(,\d{3})+$/.test(s) ? s.replaceAll(',', '') : s.replace(',', '.');
  }
  return /^\d*\.?\d*$/.test(s) ? s : null;
}

export function parseDecimal(text, digits) {
  const s = plainNumber(text);
  if (s === null) return null;
  const [whole, part = ''] = s.split('.');
  if (part.length > digits) return null;
  const value = Number((whole || '0') + part.padEnd(digits, '0'));
  return value <= MAX ? value : null;
}

// An exchange rate as a tidy string, or null. Kept as text so no precision is lost.
export function parseRate(text) {
  const s = plainNumber(text);
  if (s === null) return null;
  const [whole, part = ''] = s.split('.');
  if (whole.length > 9 || part.length > 12 || !/[1-9]/.test(s)) return null;
  const tidy = part.replace(/0+$/, '');
  return `${whole.replace(/^0+(?=\d)/, '') || '0'}${tidy && `.${tidy}`}`;
}

// `rate` means "1 base = rate of the other currency"; base is either `from` or `to`.
export function convert(amount, { from, to, base, rate }) {
  const [whole, part = ''] = rate.split('.');
  let n = BigInt(amount) * 10n ** BigInt(digitsFor(to));
  let d = 10n ** BigInt(digitsFor(from));
  const top = BigInt(whole + part);
  const bottom = 10n ** BigInt(part.length);
  if (base === from) { n *= top; d *= bottom; } else { n *= bottom; d *= top; }
  return Number((2n * n + d) / (2n * d));
}

// A conversion is a rule: it covers the entries listed in `items`, or with `future` on, every entry
// in its currency except those listed in `except` (the ones that existed and weren't picked).
const covers = (rule, r) => (rule.future ? !rule.except.includes(r.id) : rule.items.includes(r.id));

// Expenses and payments as they count towards balances: each has its final `currency` and
// amounts, plus `via`, the conversions that got it there. The stored originals never change.
export function countedEntries(records, main) {
  const rules = records.filter((r) => r.kind === 'conversion' && !r.deleted).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return records.filter((r) => !r.deleted && (r.kind === 'expense' || r.kind === 'payment')).map((r) => {
    let { amount, shares, currency = main } = r;
    const via = [];
    // The newest rule wins. A later rule can then carry the result on into a third currency.
    for (let rule; (rule = rules.find((x) => x.from === currency && covers(x, r) && (!via.length || x.at > via.at(-1).at)));) {
      const total = convert(amount, rule);
      if (total > MAX) break;
      if (shares) {
        const ids = Object.keys(shares);
        const parts = allocate(total, ids.map((id) => shares[id]), r.id);
        shares = Object.fromEntries(ids.map((id, i) => [id, parts[i]]));
      }
      amount = total;
      currency = rule.to;
      via.push(rule);
    }
    return { ...r, amount, currency, via, ...(shares && { shares }) };
  });
}

// Divide total by weight so the parts always add up exactly. Spare cents go to the
// largest remainders; ties rotate with `seed` so the same person isn't always unlucky.
export function allocate(total, weights, seed = '') {
  const n = weights.length;
  const sum = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (!n || sum <= 0n) return null;
  let hash = 0;
  for (const c of seed) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const parts = weights.map((w, i) => {
    const x = BigInt(total) * BigInt(w);
    return { i, value: Number(x / sum), rest: x % sum, order: (i + hash) % n };
  });
  let spare = total - parts.reduce((a, p) => a + p.value, 0);
  const ranked = [...parts].sort((a, b) => (a.rest === b.rest ? a.order - b.order : a.rest > b.rest ? -1 : 1));
  for (const p of ranked) if (spare > 0) { p.value++; spare--; }
  return parts.map((p) => p.value);
}

// inputs: { memberId: true | "text typed by the user" }
// Returns { shares: { memberId: minor } } when valid, otherwise { left } or { error }.
export function computeSplit(mode, total, inputs, digits, seed) {
  const ids = Object.keys(inputs).filter((id) => inputs[id] !== false && inputs[id] !== '');
  if (!ids.length) return { error: mode === 'equal' ? 'Pick at least one person' : 'Enter a value for at least one person' };
  const unit = mode === 'amount' ? digits : 2;
  const values = ids.map((id) => (mode === 'equal' ? 1 : parseDecimal(inputs[id], unit)));
  if (values.includes(null)) return { error: 'One of the values isn’t a number' };
  const sum = values.reduce((a, b) => a + b, 0);
  if (mode === 'amount' && sum !== total) return { left: total - sum };
  if (mode === 'percent' && sum !== 10000) return { left: 10000 - sum };
  const parts = mode === 'amount' ? values : allocate(total, values, seed);
  if (!parts) return { error: 'Enter a value for at least one person' };
  const shares = {};
  ids.forEach((id, i) => { if (parts[i] > 0) shares[id] = parts[i]; });
  return { shares };
}

// Positive = is owed money, negative = owes money.
export function balances(records) {
  const net = {};
  const add = (id, v) => { net[id] = (net[id] || 0) + v; };
  for (const r of records) {
    if (r.deleted) continue;
    if (r.kind === 'member') add(r.id, 0);
    if (r.kind === 'expense') {
      add(r.payer, r.amount);
      for (const [id, v] of Object.entries(r.shares)) add(id, -v);
    }
    if (r.kind === 'payment') { add(r.from, r.amount); add(r.to, -r.amount); }
  }
  return net;
}

// Each currency is its own set of balances. Returns [[currency, net], ...], main currency first.
export function balancesByCurrency(records, main) {
  const people = records.filter((r) => r.kind === 'member');
  const byCurrency = new Map([[main, []]]);
  for (const r of countedEntries(records, main)) {
    if (!byCurrency.has(r.currency)) byCurrency.set(r.currency, []);
    byCurrency.get(r.currency).push(r);
  }
  return [...byCurrency].map(([c, list]) => [c, balances([...people, ...list])])
    .sort(([a], [b]) => (b === main) - (a === main) || a.localeCompare(b));
}

// A short list of payments that settles everyone.
export function settlements(net) {
  const bySize = (a, b) => b.v - a.v || (a.id < b.id ? -1 : 1);
  const owed = Object.entries(net).filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const owing = Object.entries(net).filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const out = [];
  while (owed.length && owing.length) {
    owed.sort(bySize); owing.sort(bySize);
    const amount = Math.min(owed[0].v, owing[0].v);
    out.push({ from: owing[0].id, to: owed[0].id, amount });
    owed[0].v -= amount; owing[0].v -= amount;
    if (!owed[0].v) owed.shift();
    if (!owing[0].v) owing.shift();
  }
  return out;
}

// Each change to an entry is also saved as a small 'log' record: who did what, and the main facts
// before and after. The entry itself stays in its own record, even when deleted, so it can be restored.
const FACTS = ['title', 'amount', 'currency', 'payer', 'from', 'to', 'date', 'base', 'rate', 'future', 'photo'];
const factsOf = (r) => Object.fromEntries(FACTS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));

export function logOf(old, next, by, id, at) {
  if (!['expense', 'payment', 'conversion'].includes(next.kind)) return null;
  const act = !old ? 'add' : next.deleted && !old.deleted ? 'delete' : old.deleted && !next.deleted ? 'restore' : 'edit';
  const log = { id, kind: 'log', at, by, of: next.id, what: next.kind, act, now: factsOf(next) };
  if (act !== 'edit') return log;
  log.was = factsOf(old);
  const split = (r) => JSON.stringify([r.mode, Object.entries(r.shares || {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => (old.amount === next.amount ? [k, v] : k))]);
  if (split(old) !== split(next)) log.split = true;
  return log.split || FACTS.some((k) => log.was[k] !== log.now[k]) ? log : null; // saved without changing anything
}

function isFacts(what, f) {
  const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const code = (v) => /^[A-Z]{3}$/.test(v);
  if (!f || typeof f !== 'object' || !/^\d{4}-\d\d-\d\d$/.test(f.date)) return false;
  if (what === 'conversion') return code(f.from) && code(f.to) && [f.from, f.to].includes(f.base) && typeof f.rate === 'string' && parseRate(f.rate) === f.rate;
  if (!Number.isSafeInteger(f.amount) || f.amount <= 0 || (f.currency !== undefined && !code(f.currency))) return false;
  if (what === 'expense') return str(f.title, 100) && str(f.payer, 64);
  return what === 'payment' && str(f.from, 64) && str(f.to, 64);
}

// Names for the next expense: used most often first, then most recent, then common ones.
const COMMON = ['Dinner', 'Taxi', 'Drinks', 'Groceries', 'Coffee', 'Tickets'];
export function suggestTitles(expenses, typed = '', max = 4) {
  const seen = new Map();
  for (const r of expenses) {
    const key = r.title.trim().toLowerCase();
    const x = seen.get(key) || { title: r.title.trim(), n: 0, t: 0 };
    x.n++;
    if (r.t > x.t) { x.t = r.t; x.title = r.title.trim(); }
    seen.set(key, x);
  }
  const used = [...seen.values()].sort((a, b) => b.n - a.n || b.t - a.t).map((x) => x.title);
  const text = typed.trim().toLowerCase();
  return [...used, ...COMMON.filter((c) => !seen.has(c.toLowerCase()))]
    .filter((s) => s.length <= 24 && s.toLowerCase().includes(text) && s.toLowerCase() !== text).slice(0, max);
}

// Records arrive from other people's phones, so check them before trusting them.
export function isValid(r) {
  const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const amt = (v) => Number.isSafeInteger(v) && v > 0 && v <= MAX;
  const date = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
  if (!r || typeof r !== 'object' || !str(r.id, 64) || !Number.isSafeInteger(r.t)) return false;
  if (r.kind === 'group') return r.id === 'meta' && str(r.name, 80) && /^[A-Z]{3}$/.test(r.currency);
  if (r.kind === 'member') return str(r.name, 40) && (r.venmo === undefined || /^[A-Za-z0-9_-]{5,30}$/.test(r.venmo));
  if (r.kind === 'log') {
    return str(r.by, 64) && str(r.of, 64) && Number.isSafeInteger(r.at) && Math.abs(r.at) < 8e15 && ['add', 'edit', 'delete', 'restore'].includes(r.act)
      && isFacts(r.what, r.now) && (r.act !== 'edit' || isFacts(r.what, r.was));
  }
  if (r.currency !== undefined && !/^[A-Z]{3}$/.test(r.currency)) return false;
  if (r.kind === 'conversion') {
    const code = (v) => /^[A-Z]{3}$/.test(v);
    if (!code(r.from) || !code(r.to) || r.from === r.to || ![r.from, r.to].includes(r.base) || !date(r.date)) return false;
    if (typeof r.rate !== 'string' || parseRate(r.rate) !== r.rate || !Number.isSafeInteger(r.at)) return false;
    const list = r.future ? r.except : r.items;
    return Array.isArray(list) && list.length <= 1000 && list.every((id) => str(id, 64));
  }
  if (r.kind === 'payment') return str(r.from, 64) && str(r.to, 64) && r.from !== r.to && amt(r.amount) && date(r.date);
  if (r.kind === 'expense') {
    if (!str(r.title, 100) || !str(r.payer, 64) || !amt(r.amount) || !date(r.date)) return false;
    if (r.photo !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(r.photo)) return false;
    if (!r.shares || typeof r.shares !== 'object') return false;
    const parts = Object.values(r.shares);
    return parts.every(amt) && parts.reduce((a, b) => a + b, 0) === r.amount;
  }
  return false;
}

// An expense or payment in another currency travels as kind "expense/USD". Versions of the app from
// before currencies could be mixed skip that kind, instead of misreading dollars as pesos.
export const toWire = (r) => (r.currency && (r.kind === 'expense' || r.kind === 'payment')
  ? { ...r, kind: `${r.kind}/${r.currency}`, currency: undefined } : r);
export function fromWire(r) {
  const m = /^(expense|payment)\/([A-Z]{3})$/.exec(r?.kind);
  return m ? { ...r, kind: m[1], currency: m[2] } : r;
}
