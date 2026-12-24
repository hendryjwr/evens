// All amounts are whole numbers of the currency's smallest unit (cents, pence, yen).

const MAX = 1e12;

export function digitsFor(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
}

export function format(minor, currency) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol',
  }).format(minor / 10 ** digitsFor(currency));
}

// For putting an amount back into a text field: 1250 -> "12.50"
export function toInput(minor, digits) {
  return (minor / 10 ** digits).toFixed(digits);
}

// "12.50", "12,50" and "1,234.50" all work. Returns null when it isn't a clear amount.
export function parseDecimal(text, digits) {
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
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replaceAll(',', '') : s.replace(',', '.');
  }
  const m = /^(\d*)\.?(\d*)$/.exec(s);
  if (!m || m[2].length > digits) return null;
  const value = Number((m[1] || '0') + m[2].padEnd(digits, '0'));
  return value <= MAX ? value : null;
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

// Records arrive from other people's phones, so check them before trusting them.
export function isValid(r) {
  const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const amt = (v) => Number.isSafeInteger(v) && v > 0 && v <= MAX;
  const date = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
  if (!r || typeof r !== 'object' || !str(r.id, 64) || !Number.isSafeInteger(r.t)) return false;
  if (r.kind === 'group') return r.id === 'meta' && str(r.name, 80) && /^[A-Z]{3}$/.test(r.currency);
  if (r.kind === 'member') return str(r.name, 40);
  if (r.kind === 'payment') return str(r.from, 64) && str(r.to, 64) && r.from !== r.to && amt(r.amount) && date(r.date);
  if (r.kind === 'expense') {
    if (!str(r.title, 100) || !str(r.payer, 64) || !amt(r.amount) || !date(r.date)) return false;
    if (!r.shares || typeof r.shares !== 'object') return false;
    const parts = Object.values(r.shares);
    return parts.every(amt) && parts.reduce((a, b) => a + b, 0) === r.amount;
  }
  return false;
}
