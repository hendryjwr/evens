import * as store from './store.js';
import * as photos from './photos.js';
import { kindOf, PICTURES } from './kinds.js';
import * as motion from './motion.js';
import { todaysRate } from './rates.js';
import { parseVenmo, venmoLinks } from './venmo.js';
import { format, toInput, parseDecimal, computeSplit, balances, balancesByCurrency, countedEntries, convert, parseRate, settlements, digitsFor, suggestTitles } from './money.js';

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

/* ---------- small helpers ---------- */

// Builds elements; strings become text nodes, so names typed by others can't inject HTML.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const asDate = (ymd) => new Date(`${ymd}T12:00:00`);
const dateText = (ymd, opts) => asDate(ymd).toLocaleDateString(undefined, opts);

let toastTimer;
function toast(message, action) {
  clearTimeout(toastTimer);
  const button = action && h('button', { type: 'button', onclick: () => { toastEl.replaceChildren(); action.run(); } }, action.label);
  const box = h('div', { class: 'toast' }, h('span', null, message), button);
  toastEl.replaceChildren(box);
  motion.rise(box);
  toastTimer = setTimeout(() => motion.leave(box, () => box.remove()), action ? 7000 : 3000);
}

const nameOf = (g, id) => (id === g.me ? 'You' : g.records[id]?.name || 'Someone');
const midName = (g, id) => (id === g.me ? 'you' : nameOf(g, id));
const metaOf = (g) => g.records.meta;
const netsOf = (g) => balancesByCurrency(Object.values(g.records), metaOf(g).currency);
const countedOf = (g) => countedEntries(Object.values(g.records), metaOf(g).currency);
const currencyOf = (g, r) => r.currency || metaOf(g).currency;
// What you owe or are owed, one entry per currency that isn't settled.
const mineOf = (g) => netsOf(g).map(([c, net]) => [c, net[g.me] || 0]).filter(([, v]) => v);
const moodOf = (mine) => (mine.length && mine.every(([, v]) => v > 0) ? 'plus' : mine.length && mine.every(([, v]) => v < 0) ? 'minus' : 'even');
const standings = (key, mine, owed, owe, evenLabel) => (mine.length
  ? h('div', { class: mine.length > 1 ? 'standings multi' : 'standings' }, mine.map(([c, v]) => h('p', { class: `standing ${tone(v)}` }, h('span', null, v > 0 ? owed : owe),
    h('strong', { class: format(Math.abs(v), c).length > 9 ? 'long' : null, 'data-count': `${key} ${c}`, 'data-value': v, 'data-currency': c }, format(Math.abs(v), c)))))
  : h('p', { class: 'standing' }, h('span', null, evenLabel), h('strong', null, 'All even')));
// Named people first, then unnamed spots ("Person 4") in number order.
const byName = (a, b) => Boolean(a.open) - Boolean(b.open) || a.name.localeCompare(b.name, undefined, { numeric: true });
const membersOf = (g) => store.records(g, 'member').sort((a, b) => (b.id === g.me) - (a.id === g.me) || byName(a, b));
const tone = (v) => (v > 0 ? 'plus' : v < 0 ? 'minus' : 'even');

// Each person keeps one colour within a group.
function coloursOf(g) {
  const out = {};
  const used = new Set();
  for (const id of Object.keys(g.records).filter((k) => g.records[k].kind === 'member').sort()) {
    let n = 0;
    for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    n %= 8;
    while (used.size < 8 && used.has(n)) n = (n + 1) % 8;
    used.add(n);
    out[id] = n;
  }
  return out;
}
const initial = (name) => [...name][0].toUpperCase();
const avatar = (g, id, away) => {
  const m = g.records[id];
  return h('span', { class: `avatar ${away ? 'away ' : ''}${m?.open ? 'open' : `c${coloursOf(g)[id] ?? 0}`}`, 'aria-hidden': 'true' }, m?.open ? m.name.replace(/\D+/, '') : initial(m?.name || '?'));
};

const hasJoined = (g, m) => Boolean(m.joined) || m.id === g.me;
const joinLabel = (g, m) => h('small', { class: 'joinlabel' }, hasJoined(g, m) ? 'Joined' : 'Not joined yet');

// "3 of 5 joined. Waiting for Lily and Ricki." Nothing once everyone is in.
function joinSummary(g) {
  const people = membersOf(g);
  const waiting = people.filter((m) => !hasJoined(g, m));
  if (!store.syncEnabled || !waiting.length) return null;
  const shown = waiting.filter((m) => !m.open).slice(0, 3).map((m) => m.name);
  const rest = waiting.length - shown.length;
  if (rest) shown.push(shown.length ? `${rest} ${rest === 1 ? 'other' : 'others'}` : `${rest} ${rest === 1 ? 'person' : 'people'}`);
  return `${people.length - waiting.length} of ${people.length} joined. Waiting for ${new Intl.ListFormat('en-GB').format(shown)}.`;
}

function dayLabel(ymd) {
  const days = Math.round((asDate(today()) - asDate(ymd)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = ymd.slice(0, 4) === today().slice(0, 4);
  return dateText(ymd, { weekday: 'short', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

/* ---------- navigation ---------- */

const trail = [];
const scrolls = {};
let replacing = false;
const current = () => location.hash.slice(1) || '/';
const go = (path) => { location.hash = path; };
const swap = (path) => {
  if (path === current()) return render();
  replacing = true;
  location.replace(`#${path}`);
};
// The tabs in a group sit side by side; Expenses is the group's own address.
const TABS = ['expenses', 'balances', 'activity', 'settings'];
const baseOf = (path) => path.replace(/\/(balances|activity|settings)$/, '');
const tabNumber = (path) => Math.max(0, TABS.indexOf(path.split('/')[3]));
// Go up to `parent`, using real history when that's where we came from.
function up(parent) {
  const prev = trail.at(-2);
  if (prev && baseOf(prev) === parent) history.back();
  else swap(parent);
}

addEventListener('hashchange', () => {
  const path = current();
  scrolls[trail.at(-1)] = scrollY;
  let back = false;
  const from = trail.at(-1);
  const swapped = replacing;
  if (replacing) trail[trail.length - 1] = path;
  else if (trail.at(-2) === path) { trail.pop(); back = true; } else trail.push(path);
  replacing = false;
  // Between tabs, only the part below the header moves.
  const tabs = swapped && baseOf(from) === baseOf(path);
  render(tabs ? { tab: tabNumber(path) > tabNumber(from) ? 1 : -1 } : { way: back || swapped ? -1 : 1 });
  scrollTo(0, back ? scrolls[path] || 0 : 0);
});

/* ---------- shared pieces ---------- */

function icon(path) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
const ICONS = {
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7',
  back: 'M15 5l-7 7 7 7',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  down: 'M7 10l5 5 5-5',
  swap: 'M7 4v14M3.5 14.5L7 18l3.5-3.5M17 20V6M13.5 9.5L17 6l3.5 3.5',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  expenses: 'M5 7h14M5 12h14M5 17h9',
  balances: 'M12 4v16M6 20h12M4 8h16M4 8l-2 6h5zM20 8l-3 6h5z',
  activity: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 8v4l3 2',
  settings: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M3 19c0-3 2.500-5 6-5s6 2 6 5M16 5.500a3 3 0 0 1 0 5.500M17.500 14.500c2 .5 3.500 2 3.500 4.500',
};

// How a group looks, for everyone in it. The first trip's group was made before there was a choice.
const LOOKS = [['default', 'Default'], ['city', 'City break'], ['beach', 'Beach'], ['ski', 'Ski trip'], ['camping', 'Camping'], ['road', 'Road trip'], ['home', 'Home'], ['party', 'Party'], ['mexico', 'Mexico']];
function lookOf(g) {
  const look = metaOf(g).look ?? 'mexico';
  return LOOKS.some(([id]) => id === look) ? look : 'default';
}
let pageLook = 'default';
function wear(look) {
  pageLook = look;
  document.documentElement.dataset.look = look;
}
const lookPicker = (value, onpick) => h('fieldset', null, h('legend', { class: 'label' }, 'Look'),
  h('div', { class: 'looks' }, LOOKS.map(([id, label]) => h('label', { class: 'look' },
    h('input', { type: 'radio', name: 'look', value: id, checked: id === value, onchange: () => onpick(id) }),
    h('span', { class: 'art', 'data-look': id }), h('span', { class: 'who' }, label)))),
  h('p', { class: 'hint' }, 'Everyone in the group sees the same look.'));

const flags = () => h('div', { class: 'flags', 'aria-hidden': 'true' });

// The coloured top of a page. `inside` sits in the colour, under the title.
function topbar(title, parent, { tone: colour = 'add', sign = 'back', inside } = {}) {
  return h('header', { class: `band sheet ${colour}` }, flags(),
    h('div', { class: 'bar' },
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': sign === 'close' ? 'Close' : 'Back', onclick: () => up(parent) }, icon(ICONS[sign])),
      h('h1', null, title)),
    inside);
}

// The trip's picture, with its name above it. The picture itself belongs to the look.
// The bar stays at the top of the screen, and takes over the title as the big one scrolls away.
const topline = (title, colour, left, right) => h('div', { class: `topline ${colour}` }, left, h('span', { class: 'mini', 'aria-hidden': 'true' }, title), right);
const cover = (title, left, right) => [topline(title, 'cover-line', left, right),
  h('header', { class: 'cover art', 'data-look': pageLook }, flags(), h('h1', { class: [...title].length > 22 ? 'long' : null }, title))];

// How far the big title has gone into the bar: 0 at rest, 1 once the bar has taken over.
function collapse() {
  const line = app.querySelector('.topline');
  const title = line?.nextElementSibling.querySelector('h1');
  if (!title) return;
  const mini = line.querySelector('.mini');
  const start = Math.max(0, title.offsetTop - line.offsetHeight);
  const end = Math.max(start + 1, title.offsetTop + title.offsetHeight / 2 - mini.offsetTop - mini.offsetHeight / 2); // lined up with the bar
  let p = Math.min(1, Math.max(0, (scrollY - start) / (end - start)));
  if (motion.still()) p = Math.round(p);
  line.parentElement.style.setProperty('--gone', p.toFixed(3));
  // A title on one line glides into the bar. A longer one fades across.
  const size = parseFloat(getComputedStyle(title).fontSize);
  const glide = title.offsetHeight < size * 1.7 && !motion.still();
  line.parentElement.classList.toggle('gliding', glide && p > 0);
  if (!glide || !p) { mini.style.transform = ''; return; }
  const left = Math.max(0, 1 - p * 1.7); // shrinks early, so it's small by the time it's between the buttons
  const shrink = 1 + (size / parseFloat(getComputedStyle(mini).fontSize) - 1) * left;
  const across = (parseFloat(getComputedStyle(line).paddingLeft) - mini.offsetLeft) * left;
  mini.style.transform = `translate(${across}px, ${(end - start) * (1 - p)}px) scale(${shrink})`;
}
addEventListener('scroll', collapse, { passive: true });
addEventListener('resize', collapse);

// A white box with a heading, and maybe something on the right of it.
const card = (label, side, ...inside) => h('section', { class: 'card', role: 'group', 'aria-label': label }, h('div', { class: 'cardhead' }, h('h2', null, label), side), inside);

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint && h('span', { class: 'hint' }, hint));

function segmented(name, options, value, onchange) {
  return h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': name }, options.map(([v, label]) => h('label', null,
    h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => onchange(v) }), h('span', null, label))));
}

const person = (g, id, input) => h('label', { class: 'person' }, input, h('span', null, avatar(g, id), h('span', { class: 'who' }, nameOf(g, id))));

// Tappable faces instead of a dropdown.
function personPicker(g, ids, value, name, label, onpick) {
  return card(label, null, h('div', { class: 'people', role: 'radiogroup', 'aria-label': label }, ids.map((id) => person(g, id,
    h('input', { type: 'radio', name, value: id, checked: id === value, onchange: () => onpick?.(id) })))));
}

// Picks who paid. An unnamed spot has to be given a name first, so nobody ends up owing "Person 4".
function payerPicker(g, ids, value, name, label) {
  let picked = value;
  const input = h('input', { maxlength: 40, autocomplete: 'off' });
  const caption = h('span', { class: 'label' });
  const ask = h('label', { class: 'field payername' }, caption, input,
    h('span', { class: 'hint' }, 'They’ll see this name when they join.'));
  const show = () => {
    const m = g.records[picked];
    ask.hidden = !m?.open;
    if (m?.open) caption.textContent = `What’s ${m.name}’s name?`;
  };
  const el = personPicker(g, ids, value, name, label, (id) => {
    picked = id;
    input.value = '';
    show();
    if (!ask.hidden) input.focus();
  });
  el.append(ask);
  show();
  // Call last, once the rest of the form is valid. Returns false if a name is still needed.
  const settleName = () => {
    const now = store.getGroup(g.id);
    const m = now.records[picked];
    if (!m?.open) return true; // already named, or claimed by its owner meanwhile
    const typed = input.value.trim();
    if (!typed) toast(`Add ${m.name}’s name first`);
    if (!typed || !freeName(now, typed)) { input.focus(); return false; }
    store.put(g.id, { ...m, name: typed, open: undefined });
    return true;
  };
  return { el, settleName };
}

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'JPY', 'CHF', 'SEK', 'NOK', 'DKK', 'INR', 'SGD', 'HKD', 'MXN', 'BRL', 'ZAR', 'THB', 'KRW', 'CNY', 'PLN', 'CZK', 'IDR', 'PHP', 'MYR', 'VND', 'TRY', 'AED', 'ILS', 'COP'];
const currencyNames = new Intl.DisplayNames(undefined, { type: 'currency' });
const currencyName = (c) => currencyNames.of(c);

// "MX$" for MXN, the same as in amounts elsewhere.
const signOf = (c) => new Intl.NumberFormat(undefined, { style: 'currency', currency: c }).formatToParts(0).find((p) => p.type === 'currency').value;

// The big amount box, with a currency menu that lists the group's own currencies first.
function amountField(g, rec, onchange) {
  const main = metaOf(g).currency;
  const start = currencyOf(g, rec);
  const used = [...new Set([main, start, ...['expense', 'payment'].flatMap((kind) => store.records(g, kind)).map((r) => currencyOf(g, r))])];
  const option = (c) => h('option', { value: c, selected: c === start }, `${c} · ${currencyName(c)}`);
  const code = h('span', { 'aria-hidden': 'true' });
  const sign = h('span', { class: 'sign', 'aria-hidden': 'true' });
  const size = h('span', { class: 'size', 'aria-hidden': 'true' }); // the same text, unseen, so the box is as wide as what's in it
  const note = h('p', { class: 'counts' });
  const input = h('input', { name: 'amount', autocomplete: 'off', oninput: () => { show(); onchange?.(); }, value: rec.amount ? toInput(rec.amount, digitsFor(start)).replace(/\.0+$/, '') : '' });
  const select = h('select', { 'aria-label': 'Currency', onchange: () => { show(); onchange?.(); } },
    h('optgroup', { label: 'In this group' }, used.map(option)),
    h('optgroup', { label: 'Other currencies' }, CURRENCIES.filter((c) => !used.includes(c)).map(option)));
  const box = h('label', null, sign, h('span', { class: 'fit' }, size, input));
  const digits = () => digitsFor(select.value);
  const show = () => {
    code.textContent = select.value;
    sign.textContent = signOf(select.value);
    input.setAttribute('aria-label', `Amount in ${currencyName(select.value)}`);
    input.inputMode = digits() ? 'decimal' : 'numeric';
    input.placeholder = digits() ? '0.00' : '0';
    size.textContent = input.value || input.placeholder;
    const long = size.textContent.length + sign.textContent.length;
    box.className = long > 12 ? 'figure longest' : long > 9 ? 'figure long' : 'figure';
    const amount = parseDecimal(input.value, digits()) || 0;
    const now = counted({ kind: 'payment', amount });
    note.replaceChildren(...(now.via.length ? [h('b', null, amount ? `≈ ${format(now.amount, now.currency)}` : `Counts in ${now.currency}`), h('span', null, now.via.map(rateText).join(', '))] : []));
  };
  // How an entry with this amount will count once any conversion that covers new expenses is applied.
  const counted = (entry) => countedEntries([...Object.values(store.getGroup(g.id).records).filter((r) => r.kind === 'conversion'),
    { ...entry, id: rec.id || '', currency: select.value }], main)[0];
  show();
  return {
    el: h('div', { class: 'amount' }, h('span', { class: 'currency' }, code, icon(ICONS.down), select), box, note),
    input,
    currency: () => select.value,
    counted,
    value: () => parseDecimal(input.value, digits()),
    problem: () => (input.value.trim() && !digits() ? `${currencyName(select.value)} amounts are whole numbers` : 'Enter an amount'),
    tag: () => (select.value === main ? {} : { currency: select.value }),
  };
}

// "After this, you’ll be owed $12", worked out as if `rec` were already saved.
function afterwards(g, rec) {
  const others = Object.values(store.getGroup(g.id).records).filter((r) => r.id !== rec.id);
  const mine = balancesByCurrency([...others, { ...rec, t: Date.now() }], metaOf(g).currency).map(([c, net]) => [c, net[g.me] || 0]).filter(([, v]) => v);
  if (!mine.length) return ['After this, you’ll be ', h('b', { class: 'plus' }, 'even')];
  return ['After this, you’ll ', mine.map(([c, v], i) => [i ? ' and ' : '', v > 0 ? 'be owed ' : 'owe ', h('b', { class: tone(v) }, format(Math.abs(v), c))])].flat(3);
}

async function share(g) {
  const url = `${location.origin}${location.pathname}#/g/${g.id}`;
  if (navigator.share) {
    try { await navigator.share({ title: metaOf(g).name, text: `Join “${metaOf(g).name}” on Evens`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied. Send it to your friends.'); } catch { prompt('Copy this link:', url); }
}

/* ---------- home ---------- */

function home() {
  const groups = store.allGroups().sort((a, b) => metaOf(a).name.localeCompare(metaOf(b).name));
  const totals = {};
  for (const g of groups) {
    for (const [c, v] of mineOf(g)) totals[c] = (totals[c] || 0) + v;
  }
  const open = Object.entries(totals).filter(([, v]) => v);

  if (!groups.length) {
    return h('div', { class: 'screen intro' }, cover('Split costs, stay friends.'),
      h('section', { class: 'card status', 'aria-hidden': 'true' }, [['A', 'Alan paid', 3], ['S', 'Susie paid', 1]].map(([letter, text, colour]) => h('p', { class: 'line' },
        h('span', { class: `avatar c${colour}` }, letter), h('span', { class: 'grow' }, text), h('b', null, format(6000, 'USD'))))),
      h('p', null, 'Add what you paid, see who owes who, settle up. No ads and no accounts.'),
      h('div', { class: 'dock' }, h('a', { class: 'btn primary', href: '#/new' }, 'Start a group'), h('a', { class: 'btn', href: '#/join' }, 'Join with a link')));
  }
  return h('div', { class: 'screen' },
    h('header', { class: `band home ${moodOf(open)}` }, flags(),
      h('div', { class: 'bar' }, h('h1', null, 'Evens'), h('a', { class: 'pill', href: '#/join' }, 'Join with a link')),
      standings('all', open, 'Overall, you’re owed', 'Overall, you owe', 'Across all your groups')),
    h('h2', null, 'Your trips and groups'),
    h('ul', { class: 'cards' }, groups.map((g) => {
      const mine = mineOf(g);
      const people = membersOf(g);
      return h('li', null, h('a', { class: 'postcard', href: `#/g/${g.id}` },
        h('span', { class: 'art', 'data-look': lookOf(g) }, h('b', null, metaOf(g).name)),
        h('span', { class: 'row' },
          h('span', { class: 'grow' }, h('span', { class: 'stackd' }, people.slice(0, 5).map((m) => avatar(g, m.id)), people.length > 5 && h('small', null, `+${people.length - 5}`))),
          h('span', { class: 'side' }, mine.length ? mine.map(([c, v]) => h('span', { class: tone(v) }, h('small', null, v > 0 ? 'you’re owed ' : 'you owe '), h('b', null, format(Math.abs(v), c)))) : h('small', null, 'all even')))));
    })),
    h('div', { class: 'dock' }, h('a', { class: 'btn primary', href: '#/new' }, 'New group')));
}

/* ---------- new group / join ---------- */



const MAX_PEOPLE = 50;

function newGroup() {
  const others = h('div', { class: 'stack' });
  const headcount = h('output', { class: 'count', 'aria-live': 'polite' });
  const inputs = [];
  let count = 0;
  const setCount = (n) => {
    count = Math.min(MAX_PEOPLE, Math.max(2, n));
    while (inputs.length < count - 1) {
      const label = `Person ${inputs.length + 2}`;
      inputs.push(h('input', { name: 'other', maxlength: 40, autocomplete: 'off', placeholder: `${label} (name optional)`, 'aria-label': `Name of ${label}, optional` }));
    }
    others.replaceChildren(...inputs.slice(0, count - 1)); // names typed into hidden rows come back
    headcount.textContent = String(count);
    fewer.disabled = count === 2;
    more.disabled = count === MAX_PEOPLE;
  };
  const fewer = h('button', { class: 'btn step', type: 'button', 'aria-label': 'One person fewer', onclick: () => setCount(count - 1) }, '−');
  const more = h('button', { class: 'btn step', type: 'button', 'aria-label': 'One person more', onclick: () => setCount(count + 1) }, '+');
  setCount(4);
  let last = 'USD';
  try { last = localStorage.getItem('evens:currency') || last; } catch { /* storage blocked */ }
  return h('form', {
    class: 'screen', onsubmit: (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      const name = data.get('name').trim();
      const me = data.get('me').trim();
      if (!name || !me) return toast('Add a group name and your name');
      const friends = data.getAll('other').map((s, i) => (s.trim() ? { name: s.trim() } : { name: `Person ${i + 2}`, open: true }));
      const lower = [me, ...friends.map((f) => f.name)].map((s) => s.toLowerCase());
      if (new Set(lower).size !== lower.length) return toast('Two people have the same name. Add an initial?');
      localStorage.setItem('evens:currency', data.get('currency'));
      const g = store.createGroup(name, data.get('currency'), me, friends, data.get('look'));
      const venmo = store.allGroups().map((x) => x.records[x.me]).find((m) => m?.name === me && m.venmo)?.venmo;
      if (venmo) store.put(g.id, { ...g.records[g.me], venmo });
      swap(`/g/${g.id}`);
    },
  },
  topbar('New group', '/'),
  field('Group name', h('input', { name: 'name', maxlength: 80, required: true, autocomplete: 'off', placeholder: 'Lisbon trip' })),
  field('Main currency', h('select', { name: 'currency' }, CURRENCIES.map((c) => h('option', { value: c, selected: c === last }, `${c} · ${currencyName(c)}`))),
    'New expenses start in this. You can switch any of them to another currency.'),
  field('Your name', h('input', { name: 'me', maxlength: 40, required: true, autocomplete: 'given-name' })),
  h('div', { class: 'counter', role: 'group', 'aria-label': 'How many people, including you' },
    h('span', { class: 'grow' }, h('b', null, 'How many people?'), h('small', null, 'Including you')), fewer, headcount, more),
  h('fieldset', null, h('legend', { class: 'label' }, 'Who else is in?'), others,
    h('p', { class: 'hint' }, 'Leave names blank if you like. Expenses split between everyone from the start, and friends pick their spot when they join.')),
  lookPicker('default', (look) => { wear(look); tint(); }),
  h('div', { class: 'dock' }, h('button', { class: 'btn primary' }, 'Create group')));
}

function joinScreen() {
  return h('form', {
    class: 'screen', onsubmit: (e) => {
      e.preventDefault();
      const id = /[A-Za-z0-9_-]{22,64}\/?$/.exec(new FormData(e.target).get('link').trim())?.[0].replace('/', '');
      if (!id) return toast('That doesn’t look like a group link');
      swap(`/g/${id}`);
    },
  },
  topbar('Join a group', '/'),
  field('Group link', h('input', { name: 'link', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste the link' }),
    'Ask someone in the group to tap Invite and send it to you.'),
  h('div', { class: 'dock' }, h('button', { class: 'btn primary' }, 'Join')));
}

function joining(id) {
  const box = h('div', { class: 'screen welcome' }, h('p', null, 'Opening group…'));
  store.join(id).then((result) => {
    if (current().split('/')[2] !== id) return;
    if (result === 'ok') return render();
    const [title, text] = {
      missing: ['Group not found', store.syncEnabled ? 'Check that the whole link was copied.' : 'This copy of Evens isn’t set up for sharing yet.'],
      offline: ['You’re offline', 'Connect to the internet to open this group for the first time.'],
      error: ['Couldn’t open the group', 'The sharing service didn’t respond properly. Try again in a minute.'],
    }[result];
    box.replaceChildren(h('h1', null, title), h('p', null, text),
      result !== 'missing' && h('button', { class: 'btn primary', type: 'button', onclick: render }, 'Try again') || '',
      h('a', { class: 'btn', href: '#/' }, 'Go to my groups'));
  });
  return box;
}

function whoAreYou(g) {
  const people = membersOf(g);
  const openSpots = people.filter((m) => m.open);
  let spot = openSpots[0];
  const input = h('input', { name: 'name', maxlength: 40, placeholder: 'Your name', 'aria-label': 'Your name', autocomplete: 'given-name' });
  const hint = h('p', { class: 'hint' });
  const button = h('button', { class: 'btn' }, 'Join');
  const rows = new Map();
  const choose = (m) => {
    spot = m;
    for (const [id, row] of rows) row.setAttribute('aria-pressed', String(id === m?.id));
    hint.textContent = m ? `You’ll take the ${m.name} spot, including its share of anything already added.`
      : 'This adds one more person to the group. Expenses already added won’t change.';
  };
  const row = (m) => h('button', {
    class: 'row', type: 'button', onclick: async () => {
      if (m.open) { choose(m); input.focus(); return; }
      await store.sync(g.id); // they may have joined a moment ago
      const latest = store.getGroup(g.id)?.records[m.id];
      if (!latest || latest.deleted) return render();
      if (latest.joined && !confirm(`${latest.name} has already joined. Is that you?`)) return render();
      store.setMe(g.id, m.id);
      render();
    },
  }, avatar(g, m.id), h('span', { class: 'grow' }, h('b', null, m.name), m.venmo && h('small', null, `@${m.venmo}`)), m.open ? h('small', null, 'Not named yet') : m.joined && h('small', null, 'Joined'));
  const list = h('ul', { class: 'list' }, people.map((m) => {
    const el = row(m);
    if (m.open) rows.set(m.id, el);
    return h('li', null, el);
  }));
  choose(spot);
  return h('div', { class: 'screen' }, cover(metaOf(g).name, h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Back', onclick: () => up('/') }, icon(ICONS.back))),
    h('h2', { class: 'big' }, 'Which one are you?'), list,
    h('h2', null, 'Not listed by name?'),
    h('form', {
      class: 'inline', onsubmit: async (e) => {
        e.preventDefault();
        const name = input.value;
        if (!freeName(g, name)) return;
        button.disabled = true;
        if (spot) await store.sync(g.id); // someone else may have just taken it
        button.disabled = false;
        const now = store.getGroup(g.id);
        if (!now || !freeName(now, name)) return;
        if (!spot) store.setMe(g.id, addMember(now, name));
        else if (now.records[spot.id]?.open && !now.records[spot.id].deleted) store.claim(g.id, spot.id, name.trim());
        else toast('Someone just took that spot. Pick another.');
        render();
      },
    }, input, button), hint);
}

function freeName(g, raw) {
  const name = raw.trim();
  if (!name) { toast('Type a name first'); return false; }
  if (membersOf(g).some((m) => m.name.toLowerCase() === name.toLowerCase())) { toast(`${name} is already in the group`); return false; }
  return true;
}

// With no name, adds an unnamed spot for someone to claim later.
function addMember(g, raw) {
  let name = raw.trim();
  const open = !name;
  if (open) {
    const taken = new Set(membersOf(g).map((m) => m.name.toLowerCase()));
    let n = membersOf(g).length + 1;
    while (taken.has(`person ${n}`)) n++;
    name = `Person ${n}`;
  } else if (!freeName(g, name)) return null;
  const id = store.randomId(9);
  store.put(g.id, { id, kind: 'member', name, ...(open && { open }) });
  return id;
}

/* ---------- group ---------- */

const payLink = (g, p) => `#/g/${g.id}/pay/${p.from}/${p.to}/${p.amount}/${p.currency}`;

function groupScreen(g, tab) {
  const plan = netsOf(g).flatMap(([currency, net]) => settlements(net).map((p) => ({ ...p, currency })));
  const [head, ...body] = { expenses: () => [groupCover(g), statusCard(g, plan), expensesTab(g)],
    balances: () => balancesTab(g, plan), activity: () => [tabHead('Activity', 'Who added, changed or deleted what', 'activity'), activityTab(g)], settings: () => settings(g) }[tab]();
  return h('div', { class: 'screen tabbed' }, head, h('div', { class: 'tabbody' }, body), tabBar(g, tab));
}

const inviteButton = (g) => store.syncEnabled && h('button', { class: 'pill', type: 'button', onclick: () => share(g) }, 'Invite');

const groupCover = (g) => cover(metaOf(g).name,
  h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'All groups', onclick: () => up('/') }, icon(ICONS.back)), inviteButton(g));

const tabHead = (title, sub, colour, side) => [topline(title, `${colour} tab-line`), h('header', { class: `band tab ${colour}` }, flags(),
  h('div', { class: 'bar' }, h('div', { class: 'grow' }, h('h1', null, title), h('p', null, sub)), side))];

function tabBar(g, tab) {
  const path = `/g/${g.id}`;
  const link = (to, label) => {
    const at = to === 'expenses' ? path : `${path}/${to}`;
    return h('a', { href: `#${at}`, 'aria-current': to === tab ? 'page' : null, onclick: (e) => { e.preventDefault(); if (to !== tab) swap(at); else scrollTo({ top: 0, behavior: 'smooth' }); } }, icon(ICONS[to]), label);
  };
  return h('nav', { class: 'tabbar', 'aria-label': 'Group' }, link('expenses', 'Expenses'), link('balances', 'Balances'),
    h('a', { class: 'add', href: `#${path}/add`, 'aria-label': 'Add expense' }, icon(ICONS.plus)),
    link('activity', 'Activity'), link('settings', 'Group'));
}

// Your balance, on top of the picture. What you need to pay comes first; the Balances tab has the full list.
function statusCard(g, plan) {
  const mine = mineOf(g);
  const state = store.statusOf(g.id);
  const note = !store.syncEnabled ? 'Saved on this phone only'
    : state === 'offline' ? 'Offline. Changes will sync when you’re back.'
      : state === 'error' ? 'Couldn’t sync. Your changes are safe here and will be retried.' : null;
  const lines = plan.filter((p) => p.from === g.me || p.to === g.me).sort((a, b) => (b.from === g.me) - (a.from === g.me));
  const top = lines.length > 4 ? lines.slice(0, 3) : lines;
  const otherOf = (p) => (p.from === g.me ? p.to : p.from);
  const [only] = lines;
  const single = lines.length === 1;
  const notes = [joinSummary(g), note].filter(Boolean);
  return [h('section', { class: `card status${single ? ' single' : ''}` },
    single ? standings(g.id, mine, `${nameOf(g, otherOf(only))} owes you`, `You owe ${nameOf(g, otherOf(only))}`, '')
      : standings(g.id, mine, 'You’re owed', 'You owe', 'Your balance'),
    single && h('a', { class: 'pill accent', href: payLink(g, only) }, 'Settle up'),
    lines.length > 1 && h('ul', null, top.map((p) => h('li', null, h('a', { class: 'line', href: payLink(g, p) }, avatar(g, otherOf(p)),
      h('span', { class: 'grow' }, h('span', null, p.from === g.me ? `Pay ${nameOf(g, otherOf(p))}` : `${nameOf(g, otherOf(p))} pays you`), h('b', null, format(p.amount, p.currency))), h('span', { class: 'pill accent' }, 'Settle'))))),
    top.length < lines.length && h('button', { class: 'textbtn', type: 'button', onclick: () => swap(`/g/${g.id}/balances`) }, `See all ${lines.length}`)),
  notes.length > 0 && h('div', { class: 'notes' }, notes.map((text) => h('p', null, text)))].filter(Boolean);
}

// What it was, with whoever paid in the corner.
function picture(g, r) {
  const kind = kindOf(r.title);
  return h('span', { class: `kind k-${kind}`, 'aria-hidden': 'true' }, icon(PICTURES[kind]), avatar(g, r.payer));
}

function expensesTab(g) {
  const items = [...countedOf(g), ...store.records(g, 'conversion')]
    .sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t);
  if (!items.length) return h('p', { class: 'empty' }, 'Nothing here yet. Add the first thing someone paid for.');
  const days = Map.groupBy ? Map.groupBy(items, (r) => r.date) : items.reduce((m, r) => m.set(r.date, [...(m.get(r.date) || []), r]), new Map());
  return h('div', { class: 'days' }, [...days].map(([date, list]) => h('section', null,
    h('h2', { class: 'daylabel' }, dayLabel(date)),
    h('ul', { class: 'list' }, list.map((r) => {
      if (r.kind === 'conversion') {
        const n = items.filter((x) => x.via?.some((rule) => rule.id === r.id)).length;
        return h('li', { 'data-id': r.id }, h('a', { class: 'row', href: `#/g/${g.id}/e/${r.id}` }, h('span', { class: 'avatar swap', 'aria-hidden': 'true' }, icon(ICONS.swap)),
          h('span', { class: 'grow' }, h('b', null, `${r.from} converted to ${r.to}`), h('small', null, rateText(r))),
          h('span', { class: 'side even' }, h('small', null, entryCount(n)), r.future && h('small', null, '+ new ones'))));
      }
      let title; let sub; let side;
      const money = (v) => format(v, r.currency);
      const original = g.records[r.id]; // what was typed in, before any conversion
      const typed = format(original.amount, currencyOf(g, original));
      if (r.kind === 'payment') {
        title = `${nameOf(g, r.from)} paid ${midName(g, r.to)}`;
        sub = r.via.length ? `Payment of ${typed}` : 'Payment';
        side = h('span', { class: 'side even' }, h('b', null, money(r.amount)));
      } else {
        title = r.title;
        sub = `${nameOf(g, r.payer)} paid ${typed}${r.via.length ? ` (${money(r.amount)})` : ''}${r.photo ? ' · Photo' : ''}`;
        const v = (r.payer === g.me ? r.amount : 0) - (r.shares[g.me] || 0);
        side = h('span', { class: `side ${tone(v)}` }, v
          ? [h('small', null, v > 0 ? 'you lent' : 'you borrowed'), h('b', null, money(Math.abs(v)))]
          : h('small', null, r.shares[g.me] ? 'just you' : 'not involved'));
      }
      return h('li', { 'data-id': r.id }, h('a', { class: `row ${r.kind}`, href: `#/g/${g.id}/e/${r.id}` }, r.kind === 'payment' ? avatar(g, r.from) : picture(g, r),
        h('span', { class: 'grow' }, h('b', null, title), h('small', null, sub)), side));
    })))));
}

function balanceList(g, currency, net, labels) {
  const everyone = Object.keys(net).filter((id) => net[id] || !g.records[id]?.deleted)
    .sort((a, b) => net[b] - net[a] || nameOf(g, a).localeCompare(nameOf(g, b)));
  const most = Math.max(1, ...Object.values(net).map(Math.abs));
  return h('ul', { class: 'bars' }, everyone.map((id) => {
    const v = net[id];
    const bar = h('i', { class: tone(v) });
    bar.style.width = `${(Math.abs(v) / most) * 50}%`;
    const m = g.records[id];
    const label = labels && m && !m.deleted;
    return h('li', { class: 'row' }, avatar(g, id, label && !hasJoined(g, m)),
      h('span', { class: 'grow' },
        h('span', { class: 'line' }, h('b', null, nameOf(g, id)),
          h('span', { class: tone(v) }, v ? `${v > 0 ? (id === g.me ? 'are owed' : 'is owed') : (id === g.me ? 'owe' : 'owes')} ${format(Math.abs(v), currency)}` : 'even')),
        h('span', { class: 'axis', 'aria-hidden': 'true' }, bar), label && joinLabel(g, m)));
  }));
}

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

async function remind(g, p) {
  const to = p.to === g.me ? 'me' : nameOf(g, p.to);
  const text = `Hi ${nameOf(g, p.from)}, you owe ${to} ${format(p.amount, p.currency)} for ${metaOf(g).name}.`;
  const url = store.syncEnabled ? `${location.origin}${location.pathname}#/g/${g.id}` : undefined;
  if (navigator.share) {
    try { await navigator.share({ text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const whole = [text, url].filter(Boolean).join(' ');
  try { await navigator.clipboard.writeText(whole); toast('Reminder copied. Paste it into a message.'); } catch { prompt('Copy this reminder:', whole); }
}

// A payment to make, as a ticket. Yours are yellow.
function ticket(g, p) {
  const mine = p.from === g.me;
  return h('li', { class: `ticket${mine ? ' mine' : ''}` },
    h('a', { class: 'stub', href: payLink(g, p) }, h('span', { class: 'flow' }, avatar(g, p.from), icon(ICONS.arrow), avatar(g, p.to)),
      h('span', { class: 'grow' }, h('span', null, `${nameOf(g, p.from)} ${mine ? 'pay' : 'pays'} ${midName(g, p.to)}`), h('strong', null, format(p.amount, p.currency)))),
    mine ? h('a', { class: 'tear', href: payLink(g, p) }, 'Settle') : h('button', { class: 'tear', type: 'button', 'aria-label': `Remind ${nameOf(g, p.from)}`, onclick: () => remind(g, p) }, 'Remind'));
}

function balancesTab(g, plan) {
  const nets = netsOf(g);
  const everyoneIn = membersOf(g).every((m) => hasJoined(g, m));
  const open = nets.filter(([, net]) => Object.values(net).some(Boolean));
  const shown = open.length ? open : nets.slice(0, 1);
  const n = plan.length;
  const sorted = [...plan].sort((a, b) => (b.from === g.me) - (a.from === g.me) || (b.to === g.me) - (a.to === g.me));
  return [
    [tabHead(n ? `${NUMBERS[n] || n} ${n === 1 ? 'payment' : 'payments'} to go` : 'Everyone’s even', n ? 'Then everyone is even' : 'Nothing to pay', 'pay')],
    n > 0 && h('ul', { class: 'tickets' }, sorted.map((p) => ticket(g, p))),
    n > 0 && h('p', { class: 'hint' }, `Tap a payment once it’s been made to record it. Debts are simplified, so there are as few payments as possible.${nets.length > 1 ? ' Each currency is settled on its own.' : ''}`),
    shown.map(([c, net], i) => card(shown.length > 1 ? `Balances · ${currencyName(c)}` : 'Everyone’s balance', null,
      balanceList(g, c, net, i === 0 && store.syncEnabled && !everyoneIn))),
    h('div', { class: 'stack' }, h('a', { class: 'btn', href: `#/g/${g.id}/pay` }, 'Record a different payment'),
      countedOf(g).length > 0 && h('a', { class: 'btn', href: `#/g/${g.id}/convert` }, 'Convert a currency')),
  ].flat().filter(Boolean);
}

/* ---------- activity ---------- */

const dayOf = (ms) => { const d = new Date(ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };
const factMoney = (g, f) => format(f.amount, currencyOf(g, f));

function logTitle(g, r) {
  const f = r.now;
  const who = nameOf(g, r.by);
  if (r.what === 'conversion') {
    if (r.act === 'add') return `${who} converted ${f.from} to ${f.to}`;
    return `${who} ${{ edit: 'changed', delete: 'undid', restore: 'brought back' }[r.act]} the ${f.from} to ${f.to} conversion`;
  }
  const verb = { add: r.what === 'payment' ? 'recorded' : 'added', edit: 'changed', delete: 'deleted', restore: 'restored' }[r.act];
  return `${who} ${verb} ${r.what === 'payment' ? 'a payment' : r.act === 'edit' ? r.was.title : f.title}`;
}

const summaryOf = (g, what, f) => (what === 'conversion' ? rateText(f)
  : what === 'payment' ? `${nameOf(g, f.from)} paid ${midName(g, f.to)} ${factMoney(g, f)}`
    : `${factMoney(g, f)}, paid by ${midName(g, f.payer)}`);

function logDetail(g, r) {
  if (r.act !== 'edit') return summaryOf(g, r.what, r.now);
  const { was, now } = r;
  const person = (label, k) => was[k] !== now[k] && `${label} ${midName(g, now[k])}, not ${midName(g, was[k])}`;
  return [
    r.what === 'expense' && was.title !== now.title && `Renamed ${now.title}`,
    r.what !== 'conversion' && factMoney(g, was) !== factMoney(g, now) && `${factMoney(g, was)} → ${factMoney(g, now)}`,
    r.what === 'expense' && person('Paid by', 'payer'),
    r.what === 'payment' && person('Paid by', 'from'),
    r.what === 'payment' && person('Paid to', 'to'),
    was.date !== now.date && `Date is now ${dateText(now.date, { day: 'numeric', month: 'short' })}`,
    r.split && 'Split changed',
    was.photo !== now.photo && (!was.photo ? 'Photo added' : now.photo ? 'Photo replaced' : 'Photo removed'),
    r.what === 'conversion' && was.future && !now.future && 'No longer covers new expenses',
  ].filter(Boolean).join(' · ') || summaryOf(g, r.what, now);
}

function activityTab(g) {
  const logs = store.records(g, 'log').sort((a, b) => b.at - a.at || b.t - a.t);
  const latest = new Map();
  for (const r of logs) if (!latest.has(r.of)) latest.set(r.of, r);
  const restore = (id) => h('button', {
    class: 'btn small', type: 'button', onclick: () => {
      const rec = store.getGroup(g.id).records[id];
      if (rec?.deleted) { store.change(g.id, { ...rec, deleted: undefined }); toast('Restored'); }
    },
  }, 'Restore');
  // Deleted before this list existed, or by a phone that hasn't updated yet.
  const lost = Object.values(g.records).filter((r) => r.deleted && ['expense', 'payment', 'conversion'].includes(r.kind) && latest.get(r.id)?.act !== 'delete').sort((a, b) => b.t - a.t);
  if (!logs.length && !lost.length) return h('p', { class: 'empty' }, 'From now on, you’ll see here who added, changed or deleted what.');
  const days = new Map();
  for (const r of logs) days.set(dayOf(r.at), [...(days.get(dayOf(r.at)) || []), r]);
  return h('div', { class: 'days' },
    [...days].map(([date, list]) => h('section', null,
      h('h2', { class: 'daylabel' }, dayLabel(date)),
      h('ul', { class: 'list' }, list.map((r) => {
        const rec = g.records[r.of];
        const time = new Date(r.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        const inside = [avatar(g, r.by), h('span', { class: 'grow' }, h('b', null, logTitle(g, r)), h('small', null, logDetail(g, r)), h('small', null, time))];
        if (rec && !rec.deleted) return h('li', null, h('a', { class: 'row', href: `#/g/${g.id}/e/${r.of}` }, inside));
        return h('li', { class: 'row' }, inside, rec && r.act === 'delete' && latest.get(r.of) === r && restore(r.of));
      })))),
    lost.length > 0 && h('section', null,
      h('h2', { class: 'daylabel' }, 'Deleted earlier'),
      h('ul', { class: 'list' }, lost.map((r) => h('li', { class: 'row' },
        h('span', { class: 'grow' }, h('b', null, r.kind === 'conversion' ? `${r.from} converted to ${r.to}` : r.title || 'Payment'), h('small', null, summaryOf(g, r.kind, r))), restore(r.id)))),
      h('p', { class: 'hint' }, 'There’s no record of who deleted these.')));
}

/* ---------- expense form ---------- */

const listOf = (names) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
  : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

function removeWithUndo(g, rec, label) {
  store.change(g.id, { ...rec, deleted: true });
  up(`/g/${g.id}`);
  toast(`${label} deleted`, { label: 'Undo', run: () => store.change(g.id, { ...rec, deleted: undefined }) });
}

// Full screen, closed by tapping anywhere.
function showPhoto(url) {
  const box = h('dialog', { class: 'viewer', 'aria-label': 'Photo of the bill', onclick: () => box.close(), onclose: () => box.remove() },
    h('img', { src: url, alt: 'Photo of the bill' }), h('button', { class: 'btn', type: 'button' }, 'Close'));
  document.body.append(box);
  box.showModal();
}

// An optional photo. `save` stores what was picked and returns the photo's id, or undefined for none.
function photoField(g, start) {
  let id = start;
  let fresh; // a new picture, not saved yet
  let url;
  const el = h('div', { class: 'photo' }); // the camera button, or a small picture
  const note = h('div', { class: 'photonote' });
  const file = h('input', { type: 'file', accept: 'image/*', 'aria-label': 'Add a photo of the bill', onchange: async () => {
    if (!file.files[0]) return;
    note.replaceChildren(h('p', { class: 'hint' }, 'Getting the photo ready…'));
    try {
      fresh = await photos.shrink(file.files[0]);
      id = store.randomId(9);
      see(fresh);
    } catch { toast('That picture couldn’t be opened'); }
    file.value = '';
    show();
  } });
  const see = (data) => { if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(photos.toBlob(data)); };
  const remove = h('button', { class: 'textbtn danger', type: 'button', onclick: () => { id = fresh = undefined; show(); } }, 'Remove photo');
  const show = () => {
    if (!id) { el.replaceChildren(h('label', { class: 'pick' }, icon(ICONS.camera), file)); return note.replaceChildren(); }
    if (url) {
      el.replaceChildren(h('button', { class: 'thumb', type: 'button', 'aria-label': 'See the photo', onclick: () => showPhoto(url) }, h('img', { src: url, alt: '' })));
      return note.replaceChildren(h('p', { class: 'hint grow' }, 'Everyone in the group can see the photo'), remove);
    }
    el.replaceChildren(h('span', { class: 'pick' }, icon(ICONS.camera)));
    const say = (text, ...more) => note.replaceChildren(h('p', { class: 'hint grow' }, text), ...more);
    say('Loading the photo…');
    photos.load(g.id, id).then((data) => {
      if (id !== start) return;
      if (data) { see(data); show(); } else say('The photo hasn’t arrived yet. It’s sent from the phone that added it.', remove);
    }).catch(() => { if (id === start) say('Couldn’t load the photo.', h('button', { class: 'textbtn', type: 'button', onclick: show }, 'Try again'), remove); });
  };
  show();
  return { el, note, save: async () => {
    if (fresh) await photos.save(g.id, id, fresh);
    if (start && start !== id) await photos.save(g.id, start, null).catch(() => {});
    return id;
  } };
}

function expenseForm(g, rec) {
  const startDigits = digitsFor(currencyOf(g, rec || {}));
  const id = rec?.id || store.randomId(9);
  // Someone removed from the group still appears on expenses they were part of.
  const ids = [...new Set([...membersOf(g).map((m) => m.id), ...(rec ? [rec.payer, ...Object.keys(rec.shares)] : [])])];
  let mode = rec?.mode || 'equal';
  // A new expense starts with the currency and people of the last one added on this phone.
  const last = { currency: undefined, without: [], ...g.last };
  const known = rec ? [] : ids.filter((m) => last.without.includes(m));
  const leftOut = known.length < ids.length ? known : [];
  const typed = { equal: {}, amount: {}, percent: {}, shares: {} };
  for (const m of ids) {
    typed.equal[m] = rec ? Boolean(rec.shares[m]) : !leftOut.includes(m);
    typed.amount[m] = ''; typed.percent[m] = ''; typed.shares[m] = '1';
  }
  if (rec && mode === 'amount') for (const m of ids) typed.amount[m] = rec.shares[m] ? toInput(rec.shares[m], startDigits) : '';
  if (rec && (mode === 'percent' || mode === 'shares')) for (const m of ids) typed[mode][m] = typeof rec.inputs?.[m] === 'string' ? rec.inputs[m] : '';

  const amount = amountField(g, rec || { currency: last.currency }, () => refresh());
  const payer = payerPicker(g, ids, rec?.payer || g.me, 'payer', 'Who paid?');
  const list = h('div', { class: 'split' });
  const each = h('span', { class: 'each' });
  const after = h('p', { class: 'afterwards', 'aria-live': 'polite' });
  const status = h('p', { class: 'splitstatus', role: 'status' });
  const cells = {};

  const total = () => amount.value();
  const result = () => computeSplit(mode, total() || 0, typed[mode], digitsFor(amount.currency()), id);

  function refresh() {
    const r = result();
    const currency = amount.currency();
    // With a conversion on, each share is shown both ways.
    const now = r.shares && total() ? amount.counted({ kind: 'expense', amount: total(), payer: g.me, shares: r.shares }) : null;
    const both = (v, m) => `${format(v, currency)}${now.via.length ? ` ≈ ${format(now.shares[m] || 0, now.currency)}` : ''}`;
    for (const m of ids) cells[m].textContent = !now ? '' : mode !== 'amount' ? both(r.shares[m] || 0, m).replace(' ≈', '\n≈') : now.via.length && r.shares[m] ? `≈ ${format(now.shares[m] || 0, now.currency)}` : '';
    list.querySelectorAll('.money').forEach((el) => { el.textContent = signOf(currency); });
    const left = r.left && (mode === 'percent' ? `${Math.abs(r.left) / 100}%` : format(Math.abs(r.left), currency));
    status.textContent = !total() ? '' : r.error || (left ? `${left} ${r.left > 0 ? 'left to assign' : 'too much'}` : '');
    const parts = Object.entries(r.shares || {}).filter(([, v]) => v);
    each.textContent = mode !== 'equal' || !total() || !parts.length ? '' : `${parts.some(([, v]) => v !== parts[0][1]) ? 'about ' : ''}${now ? both(parts[0][1], parts[0][0]) : ''} each`;
    const paidBy = form?.elements.payer.value;
    after.replaceChildren(...(r.shares && total() && paidBy ? afterwards(g, { id, kind: 'expense', title: '', amount: total(), payer: paidBy, date: today(), mode, shares: r.shares, ...amount.tag() }) : []));
  }
  function build() {
    if (mode === 'equal') {
      list.replaceChildren(h('div', { class: 'people' }, ids.map((m) => {
        cells[m] = h('span'); // everyone pays the same, so it's said once, at the top
        return person(g, m, h('input', { type: 'checkbox', checked: typed.equal[m], onchange: (e) => { typed.equal[m] = e.target.checked; refresh(); } }));
      })));
      return refresh();
    }
    list.replaceChildren(h('ul', null, ids.map((m) => {
      cells[m] = h('small', { class: 'share' });
      const input = h('input', { class: 'mini', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': `${nameOf(g, m)}, ${{ amount: 'amount', percent: 'percent', shares: 'shares' }[mode]}`, value: typed[mode][m],
        oninput: (e) => { typed[mode][m] = e.target.value.trim(); refresh(); } });
      const step = (by) => h('button', { class: 'nudge', type: 'button', 'aria-label': `One share ${by > 0 ? 'more' : 'fewer'} for ${midName(g, m)}`, onclick: () => {
        input.value = typed.shares[m] = String(Math.max(0, Math.round((Number(typed.shares[m].replace(',', '.')) || 0) + by)));
        refresh();
      } }, by > 0 ? '+' : '−');
      return h('li', { class: 'line' }, avatar(g, m), h('span', { class: 'grow' }, h('b', null, nameOf(g, m)), cells[m]),
        mode === 'shares' && step(-1), mode === 'amount' && h('span', { class: 'unit money' }, signOf(amount.currency())), input, mode === 'percent' && h('span', { class: 'unit' }, '%'), mode === 'shares' && step(1));
    })));
    refresh();
  }

  const photo = photoField(g, rec?.photo);
  let saving = false;
  let form;

  // People left out of the last expense are left out again, so say so where it can't be missed.
  const same = leftOut.length > 0 && h('p', { class: 'same' }, h('span', { class: 'grow' }, `Without ${listOf(leftOut.map((m) => midName(g, m)))}, like last time`),
    h('button', { class: 'textbtn', type: 'button', onclick: () => { for (const m of ids) typed.equal[m] = true; build(); same.remove(); } }, 'Include everyone'));
  const titleInput = h('input', { name: 'title', maxlength: 100, autocomplete: 'off', enterkeyhint: 'done', placeholder: 'What was it for?', 'aria-label': 'What was it for?', value: rec?.title || '', oninput: () => suggest() });
  const mark = h('span', { 'aria-hidden': 'true' });
  const ideas = h('div', { class: 'ideas' });
  const suggest = () => {
    const kind = kindOf(titleInput.value);
    mark.className = `kind k-${kind}`;
    mark.replaceChildren(icon(PICTURES[kind]));
    ideas.replaceChildren(...(rec ? [] : suggestTitles(store.records(g, 'expense'), titleInput.value)).map((title) => h('button', {
    class: 'idea', type: 'button', onclick: () => { titleInput.value = title; suggest(); document.activeElement?.blur(); },
    }, title)));
  };
  suggest();

  form = h('form', {
    class: 'screen', onchange: () => refresh(), onsubmit: async (e) => {
      e.preventDefault();
      if (saving) return;
      const data = new FormData(e.target);
      const title = data.get('title').trim();
      if (!total()) { amount.input.focus(); return toast(amount.problem()); }
      if (!title) { e.target.elements.title.focus(); return toast('What was it for?'); }
      if (!data.get('date')) return toast('Pick a date');
      const r = result();
      if (!r.shares) return toast(r.error || status.textContent);
      if (!payer.settleName()) return;
      const next = { id, kind: 'expense', title, amount: total(), payer: data.get('payer'), date: data.get('date'), mode, shares: r.shares, ...amount.tag() };
      if (mode === 'percent' || mode === 'shares') next.inputs = Object.fromEntries(Object.entries(typed[mode]).filter(([, v]) => v !== ''));
      saving = true;
      try { next.photo = await photo.save(); } catch { saving = false; return toast('This phone couldn’t store the photo. Remove it to save the expense.'); }
      store.change(g.id, next);
      if (!rec) store.remember(g.id, { currency: next.currency, without: mode === 'equal' ? ids.filter((m) => !typed.equal[m]) : last.without });
      up(`/g/${g.id}`);
    },
  },
  topbar(rec ? 'Edit expense' : 'Add expense', `/g/${g.id}`, { sign: 'close', inside: amount.el }),
  same,
  h('div', { class: 'card what' }, h('div', { class: 'line' }, mark, titleInput, photo.el), photo.note, ideas),
  payer.el,
  card('Split between', each,
    segmented('Split', [['equal', 'Equally'], ['amount', 'Amounts'], ['percent', 'Percent'], ['shares', 'Shares']], mode, (v) => { mode = v; build(); }),
    list, status),
  whenField(rec?.date),
  after,
  rec && h('button', { class: 'textbtn danger', type: 'button', onclick: () => removeWithUndo(g, rec, 'Expense') }, 'Delete expense'),
  h('div', { class: 'dock' }, h('button', { class: 'btn primary' }, rec ? 'Save changes' : 'Save expense')));
  build();
  return form;
}

const whenField = (date) => h('label', { class: 'card when' }, h('span', null, 'When'), h('input', { type: 'date', name: 'date', value: date || today() }));

/* ---------- Venmo ---------- */

const onPhone = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// Your Venmo goes on every group on this phone where you have the same name.
function saveVenmo(g, venmo) {
  const { name } = g.records[g.me];
  for (const other of store.allGroups()) {
    const me = other.records[other.me];
    if (me && !me.deleted && me.name === name && me.venmo !== venmo) store.put(other.id, { ...me, venmo });
  }
}

// The Venmo part of settling up: pay someone, or ask them to pay you.
function venmoBox(g, { from, to, amount, currency }) {
  if (from === to || ![from, to].includes(g.me)) return [];
  const paying = from === g.me;
  const other = g.records[paying ? to : from];
  if (!other) return [];
  if (currency !== 'USD') {
    return other.venmo || g.records[g.me].venmo ? [h('p', { class: 'hint' }, 'Venmo only works in US dollars. ', h('a', { class: 'textlink', href: `#/g/${g.id}/convert` }, 'Convert to USD first'))] : [];
  }
  const links = venmoLinks({ txn: paying ? 'pay' : 'charge', username: other.venmo, amount, note: metaOf(g).name });
  const web = { target: '_blank', rel: 'noopener noreferrer' };
  return [
    h('a', {
      class: 'btn', href: onPhone ? links.app : links.web, ...(onPhone ? {} : web),
      onclick: () => {
        if (!onPhone) return;
        // Still here after a moment: the app probably isn't installed.
        setTimeout(() => { if (document.visibilityState === 'visible') toast('Venmo didn’t open?', { label: 'Use the website', run: () => open(links.web, '_blank', 'noopener,noreferrer') }); }, 2500);
      },
    }, paying ? `Pay ${other.name} in Venmo` : `Request from ${other.name} in Venmo`),
    h('p', { class: 'hint' }, other.venmo ? `Goes to @${other.venmo}. Check it’s them before you ${paying ? 'pay' : 'send the request'}.`
      : `${other.name} hasn’t added a Venmo username, so you’ll need to pick them in Venmo. They can add it in the Group tab.`),
  ];
}

/* ---------- payment form ---------- */

function paymentForm(g, rec, preset = {}) {
  const start = rec || preset;
  const ids = [...new Set([...membersOf(g).map((m) => m.id), start.from, start.to].filter((m) => g.records[m]))];
  const from = start.from || g.me;
  const to = start.to || ids.find((m) => m !== from);
  const payer = payerPicker(g, ids, from, 'from', 'Who paid?');
  const amount = amountField(g, start, () => refreshVenmo());
  const venmo = h('div', { class: 'stack' });
  const picked = (name) => form.querySelector(`input[name=${name}]:checked`)?.value;
  const after = h('p', { class: 'afterwards', 'aria-live': 'polite' });
  const id = rec?.id || store.randomId(9);
  const refreshVenmo = () => {
    const now = { from: picked('from'), to: picked('to'), amount: amount.value() };
    venmo.replaceChildren(...(rec ? [] : venmoBox(g, { ...now, currency: amount.currency() })));
    after.replaceChildren(...(now.amount && now.from !== now.to ? afterwards(g, { id, kind: 'payment', date: today(), ...now, ...amount.tag() }) : []));
  };
  const form = h('form', {
    class: 'screen', onchange: () => refreshVenmo(), onsubmit: (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      const value = amount.value();
      if (!value) return toast(amount.problem());
      if (data.get('from') === data.get('to')) return toast('Pick two different people');
      if (!data.get('date')) return toast('Pick a date');
      if (!payer.settleName()) return;
      store.change(g.id, { id, kind: 'payment', from: data.get('from'), to: data.get('to'), amount: value, date: data.get('date'), ...amount.tag() });
      up(`/g/${g.id}`);
      toast('Payment recorded');
    },
  },
  topbar(rec ? 'Edit payment' : 'Record a payment', `/g/${g.id}`, { tone: 'pay', sign: 'close', inside: amount.el }),
  payer.el,
  personPicker(g, ids, to, 'to', 'Who got the money?'),
  whenField(start.date),
  after,
  venmo,
  h('p', { class: 'hint' }, 'Once the money has been sent, tap Record payment. Evens doesn’t move any money itself.'),
  rec && h('button', { class: 'textbtn danger', type: 'button', onclick: () => removeWithUndo(g, rec, 'Payment') }, 'Delete payment'),
  h('div', { class: 'dock' }, h('button', { class: 'btn primary' }, rec ? 'Save changes' : 'Record payment')));
  refreshVenmo();
  return form;
}

/* ---------- currency conversion ---------- */

const rateText = (r) => `1 ${r.base} = ${r.rate} ${r.base === r.from ? r.to : r.from}`;

const entryCount = (n) => `${n} ${n === 1 ? 'entry' : 'entries'}`;
const entryTitle = (g, r) => (r.kind === 'payment' ? `${nameOf(g, r.from)} paid ${midName(g, r.to)}` : r.title);
const newestFirst = (a, b) => b.date.localeCompare(a.date) || b.t - a.t;

function convertForm(g) {
  const main = metaOf(g).currency;
  const entries = countedOf(g).sort(newestFirst);
  if (!entries.length) {
    return h('div', { class: 'screen' }, topbar('Convert a currency', `/g/${g.id}`, { tone: 'pay' }), h('p', { class: 'empty' }, 'Add an expense first, then you can convert it.'));
  }
  const present = [...new Set(entries.map((r) => r.currency))];
  const all = [...new Set([main, ...present, ...CURRENCIES])];
  const option = (picked) => (c) => h('option', { value: c, selected: c === picked }, `${c} · ${currencyName(c)}`);
  const first = present.find((c) => c !== main) || main;
  const from = h('select', { onchange: () => { if (to.value === from.value) to.value = all.find((c) => c !== from.value); reset(); } }, present.map(option(first)));
  const to = h('select', { onchange: () => { if (to.value === from.value) { toast('Pick two different currencies'); to.value = all.find((c) => c !== from.value); } reset(); } },
    all.map(option(all.find((c) => c !== first))));
  let baseIsFrom = true;
  const left = h('span', { class: 'ratecode' });
  const right = h('span', { class: 'ratecode' });
  const rate = h('input', { inputmode: 'decimal', autocomplete: 'off', placeholder: 'Rate', oninput: () => { typed = rate.value.trim() !== ''; source.textContent = ''; credit.textContent = ''; refresh(); } });
  const source = h('span', { role: 'status' });
  const credit = h('p', { class: 'hint fine' });
  const google = h('a', { class: 'textlink', target: '_blank', rel: 'noopener noreferrer' }, 'Check on Google');
  let typed = false; // never overwrite a rate someone entered
  let turned = false; // or a direction they chose
  const problem = h('p', { class: 'splitstatus', role: 'status' });
  const list = h('ul', { class: 'list' });
  const toggle = h('button', { class: 'textbtn', type: 'button', onclick: () => {
    const on = picked.size < candidates.length;
    picked = new Set(on ? candidates.map((r) => r.id) : []);
    list.querySelectorAll('input').forEach((box) => { box.checked = on; });
    refresh();
  } });
  const future = h('input', { type: 'checkbox', onchange: () => refresh() });
  const futureHint = h('small');
  const result = h('p', { class: 'after', 'aria-live': 'polite' });
  let candidates = [];
  let picked = new Set();
  const cells = {};

  const terms = () => {
    const text = parseRate(rate.value);
    return text && { from: from.value, to: to.value, base: baseIsFrom ? from.value : to.value, rate: text };
  };
  const build = () => {
    const ids = candidates.map((r) => r.id);
    // Anything already converted out of this currency must keep its own rate, so it is excepted too.
    const known = Object.values(g.records).filter((r) => r.kind === 'expense' || r.kind === 'payment').map((r) => r.id);
    return { id: store.randomId(9), kind: 'conversion', date: today(), at: Date.now(), t: 1, ...terms(),
      ...(future.checked ? { future: true, except: known.filter((id) => !picked.has(id)) } : { items: ids.filter((id) => picked.has(id)) }) };
  };
  function refresh() {
    const [a, b] = baseIsFrom ? [from.value, to.value] : [to.value, from.value];
    left.textContent = `1 ${a} =`;
    right.textContent = b;
    google.href = `https://www.google.com/search?q=${encodeURIComponent(`1 ${a} to ${b}`)}`;
    rate.setAttribute('aria-label', `How many ${currencyName(b)} for 1 ${currencyName(a)}`);
    toggle.textContent = picked.size < candidates.length ? 'Select all' : 'Select none';
    futureHint.textContent = `Anything added later in ${from.value} uses this rate too`;
    const rule = terms();
    problem.textContent = rate.value.trim() && !rule ? 'That rate doesn’t work. Check the number.' : '';
    for (const r of candidates) cells[r.id].textContent = rule && picked.has(r.id) ? `→ ${format(convert(r.amount, rule), rule.to)}` : '';
    if (!rule || !picked.size) { result.textContent = ''; return; }
    const mine = balancesByCurrency([...Object.values(g.records), build()], main).map(([c, net]) => [c, net[g.me] || 0]).filter(([, v]) => v);
    result.textContent = `Your balance after this: ${mine.length ? new Intl.ListFormat('en-GB').format(mine.map(([c, v]) => `you ${v > 0 ? 'are owed' : 'owe'} ${format(Math.abs(v), c)}`)) : 'all even'}.`;
  }
  // Fills in today's rate, the way round that gives the easier number (1 USD = 20 MXN, not 1 MXN = 0.05 USD).
  async function lookUp() {
    const asked = `${from.value} ${to.value} ${baseIsFrom}`;
    const stale = () => typed || asked !== `${from.value} ${to.value} ${baseIsFrom}`;
    const [a, b] = baseIsFrom ? [from.value, to.value] : [to.value, from.value];
    rate.value = '';
    source.textContent = 'Getting today’s rate…';
    credit.textContent = '';
    refresh();
    const found = await todaysRate(a, b);
    if (stale()) return;
    if (found && !turned && Number(found.rate) < 1) { turned = true; baseIsFrom = !baseIsFrom; lookUp(); return; }
    rate.value = found?.rate || '';
    source.textContent = found ? `Filled in for you: rate from ${dateText(found.date, { day: 'numeric', month: 'short' })}.` : 'Couldn’t get today’s rate. Type it in instead.';
    credit.textContent = found ? 'Source: frankfurter.dev' : '';
    refresh();
  }
  function reset() {
    typed = false; // an old rate would be wrong for a new pair
    turned = false;
    baseIsFrom = true;
    candidates = entries.filter((r) => r.currency === from.value);
    picked = new Set(candidates.map((r) => r.id));
    list.replaceChildren(...candidates.map((r) => {
      cells[r.id] = h('b');
      return h('li', null, h('label', { class: 'row' },
        h('input', { type: 'checkbox', checked: true, onchange: (e) => { picked[e.target.checked ? 'add' : 'delete'](r.id); refresh(); } }),
        h('span', { class: 'grow' }, h('b', null, entryTitle(g, r)), h('small', null, dayLabel(r.date))),
        h('span', { class: 'side' }, h('small', null, format(r.amount, r.currency)), cells[r.id])));
    }));
    lookUp();
  }
  reset();

  return h('form', {
    class: 'screen', onsubmit: (e) => {
      e.preventDefault();
      if (!terms()) { rate.focus(); return toast('Enter the exchange rate'); }
      if (!picked.size && !future.checked) return toast('Pick at least one entry to convert');
      const rec = build();
      if ((rec.items || rec.except).length > 450) return toast('That’s too many at once. Convert them in smaller batches.');
      store.change(g.id, rec);
      up(`/g/${g.id}`);
      toast(`${rec.from} converted to ${rec.to}`, { label: 'Undo', run: () => store.change(g.id, { ...rec, deleted: true }) });
    },
  },
  topbar('Convert a currency', `/g/${g.id}`, { tone: 'pay' }),
  h('div', { class: 'pair' }, field('From', from), field('To', to)),
  h('fieldset', null, h('legend', { class: 'label' }, 'Exchange rate'),
    h('div', { class: 'rate' }, left, rate, right,
      h('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Enter the rate the other way round', onclick: () => { baseIsFrom = !baseIsFrom; turned = true; if (typed) { refresh(); rate.focus(); } else lookUp(); } }, icon(ICONS.swap))),
    h('p', { class: 'hint' }, source, ' ', google),
    h('p', { class: 'hint' }, 'You can type your own, or tap the arrows to enter it the other way round.'), credit, problem),
  h('div', { class: 'listhead' }, h('h2', null, 'Convert these'), toggle),
  list,
  h('div', { class: 'list' }, h('label', { class: 'row' }, future, h('span', { class: 'grow' }, h('b', null, 'Apply to all future expenses'), futureHint))),
  result,
  h('p', { class: 'hint' }, 'The original amounts are kept, and you can undo this at any time.'),
  h('div', { class: 'dock' }, h('button', { class: 'btn primary' }, 'Convert')));
}

function conversionScreen(g, rule) {
  const covered = countedOf(g).filter((r) => r.via.some((x) => x.id === rule.id)).sort(newestFirst);
  const original = (r) => g.records[r.id];
  const stopFuture = () => {
    const next = { ...rule, future: undefined, except: undefined, items: covered.map((r) => r.id) };
    store.change(g.id, next);
    render();
    toast(`New ${rule.from} expenses won’t be converted`);
  };
  return h('div', { class: 'screen' }, topbar('Currency conversion', `/g/${g.id}`, { tone: 'pay' }),
    h('div', null, h('h2', { class: 'big' }, `${rule.from} converted to ${rule.to}`), h('p', null, rateText(rule)), h('p', { class: 'hint' }, dayLabel(rule.date))),
    covered.length ? h('ul', { class: 'list' }, covered.map((r) => h('li', { class: 'row' },
      h('span', { class: 'grow' }, h('b', null, entryTitle(g, r)), h('small', null, format(original(r).amount, currencyOf(g, original(r))))),
      h('span', { class: 'side' }, h('b', null, format(r.amount, r.currency)))))) : h('p', { class: 'empty' }, 'Nothing uses this rate at the moment.'),
    rule.future && h('div', { class: 'list' }, h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', null, 'Applies to future expenses'), h('small', null, `Anything added in ${rule.from}`)),
      h('button', { class: 'btn small', type: 'button', onclick: stopFuture }, 'Stop'))),
    h('p', { class: 'hint' }, `Undoing puts everything here back into ${rule.from}. Payments made in ${rule.to} since then stay as they are.`),
    h('div', { class: 'dock' }, h('button', { class: 'btn danger', type: 'button', onclick: () => removeWithUndo(g, rule, 'Conversion') }, 'Undo this conversion')));
}

/* ---------- settings ---------- */

function csvOf(g) {
  const ids = Object.values(g.records).filter((r) => r.kind === 'member').sort(byName).map((m) => m.id);
  // A leading ' stops spreadsheets from running text that looks like a formula.
  const text = (s) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
  const real = (id) => g.records[id]?.name || 'Someone';
  const rows = [['Date', 'Description', 'Paid by', 'Amount', 'Currency', 'Counts as', 'Counts in', ...ids.map((id) => text(`${real(id)} balance change`))].join(',')];
  const items = countedOf(g).sort((a, b) => a.date.localeCompare(b.date) || a.t - b.t);
  for (const r of items) {
    const net = balances([r]);
    const typed = g.records[r.id];
    rows.push([r.date, text(r.kind === 'payment' ? `Payment to ${real(r.to)}` : r.title), text(real(r.payer || r.from)),
      toInput(typed.amount, digitsFor(currencyOf(g, typed))), currencyOf(g, typed), toInput(r.amount, digitsFor(r.currency)), r.currency,
      ...ids.map((id) => toInput(net[id] || 0, digitsFor(r.currency)))].join(','));
  }
  return rows.join('\r\n');
}

function settings(g) {
  const path = `/g/${g.id}`;
  const meta = metaOf(g);
  const used = new Set([...store.records(g, 'expense').flatMap((r) => [r.payer, ...Object.keys(r.shares)]),
    ...store.records(g, 'payment').flatMap((r) => [r.from, r.to])]);
  const rename = (rec, input) => {
    const name = input.value.trim();
    const undo = () => { input.value = rec.open ? '' : rec.name; };
    if (!name) return undo();
    if (rec.kind === 'member' && name.toLowerCase() !== rec.name.toLowerCase() && !freeName(g, name)) return undo();
    if (name !== rec.name) { store.put(g.id, { ...g.records[rec.id], name, open: undefined }); toast('Saved'); }
  };
  const nameInput = (rec, label, max) => h('input', { value: rec.open ? '' : rec.name, placeholder: rec.open ? `${rec.name} (no name)` : '', maxlength: max, 'aria-label': label, autocomplete: 'off', onchange: (e) => rename(rec, e.target) });
  const count = membersOf(g).length;
  return [tabHead('Group', `${count} ${count === 1 ? 'person' : 'people'}`, 'group', inviteButton(g)),
    field('Group name', nameInput(meta, 'Group name', 80)),
    h('h2', null, 'People'),
    h('ul', { class: 'stack' }, membersOf(g).map((m) => h('li', { class: 'inline' }, avatar(g, m.id, store.syncEnabled && !hasJoined(g, m)),
      h('div', { class: 'grow' }, nameInput(m, `Name of ${m.name}`, 40),
        h('small', { class: 'joinlabel' }, [store.syncEnabled && (hasJoined(g, m) ? 'Joined' : 'Not joined yet'), m.venmo && `Venmo @${m.venmo}`].filter(Boolean).join(' · '))),
      m.id === g.me ? h('span', { class: 'you' }, 'You')
        : h('button', {
          class: 'textbtn danger', type: 'button', onclick: () => {
            if (used.has(m.id)) return toast(`${m.name} is part of an expense, so they can’t be removed`);
            store.put(g.id, { ...g.records[m.id], deleted: true });
            render();
          },
        }, 'Remove')))),
    h('form', {
      class: 'inline', onsubmit: (e) => {
        e.preventDefault();
        if (addMember(g, e.target.elements.name.value)) { render(); app.querySelector('form [name=name]')?.focus(); }
      },
    }, h('input', { name: 'name', maxlength: 40, placeholder: 'Add someone (name optional)', 'aria-label': 'Add someone, name optional', autocomplete: 'off' }), h('button', { class: 'btn' }, 'Add')),
    field('Your Venmo username', h('input', {
      value: g.records[g.me].venmo || '', placeholder: 'Optional', maxlength: 100, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
      onchange: (e) => {
        const text = e.target.value.trim();
        const name = text ? parseVenmo(text) : undefined;
        if (name === null) return toast('Venmo usernames are 5 to 30 letters, numbers, - or _');
        e.target.value = name || '';
        saveVenmo(store.getGroup(g.id), name);
        render(); // shows it in the list above
        toast(name ? 'Venmo saved' : 'Venmo removed');
      },
    }), 'So friends can pay you in a couple of taps. Anyone with a link to your groups can see it.'),
    lookPicker(lookOf(g), (look) => { store.put(g.id, { ...store.getGroup(g.id).records.meta, look }); wear(look); tint(); }),
    h('h2', null, 'This group'),
    h('div', { class: 'stack' },
      store.syncEnabled && h('p', { class: 'hint' }, 'Anyone with the invite link can see and change this group, so only send it to people in it.'),
      h('button', { class: 'btn', type: 'button', onclick: () => { store.setMe(g.id, null, true); swap(path); } }, 'I’m a different person'),
      h('button', {
        class: 'btn', type: 'button', onclick: () => {
          const url = URL.createObjectURL(new Blob([`\ufeff${csvOf(g)}`], { type: 'text/csv' }));
          h('a', { href: url, download: `${meta.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.csv` }).click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        },
      }, 'Download as spreadsheet (CSV)'),
      h('button', {
        class: 'btn danger', type: 'button', onclick: () => {
          const lost = !store.syncEnabled || g.pending.length;
          if (!confirm(lost ? `Delete “${meta.name}”? It has data saved only on this phone, and this can’t be undone.`
            : `Remove “${meta.name}” from this phone? Friends keep it, and you can rejoin with the group link.`)) return;
          store.forget(g.id);
          photos.forget(g.id);
          swap('/');
        },
      }, 'Remove from this phone'))];
}

/* ---------- router ---------- */

function screen() {
  const [, root, gid, page, ...rest] = current().split('/');
  if (root === 'new') return newGroup();
  if (root === 'join') return joinScreen();
  if (root !== 'g' || !store.isGroupId(gid || '')) return home();
  const g = store.getGroup(gid);
  if (!g) return joining(gid);
  if (store.lostSpot(g)) {
    store.setMe(g.id, null);
    toast('Someone else took that spot at the same time. Pick another.');
  }
  if (!g.me || !g.records[g.me] || g.records[g.me].deleted) return whoAreYou(g);
  if (page === 'add') return expenseForm(g);
  if (page === 'pay') return paymentForm(g, null, { from: rest[0], to: rest[1], amount: Number(rest[2]) || 0, currency: /^[A-Z]{3}$/.test(rest[3] || '') ? rest[3] : undefined });
  if (page === 'convert') return convertForm(g);
  if (page === 'e') {
    const rec = g.records[rest[0]];
    if (rec && !rec.deleted && rec.kind === 'expense') return expenseForm(g, rec);
    if (rec && !rec.deleted && rec.kind === 'payment') return paymentForm(g, rec);
    if (rec && !rec.deleted && rec.kind === 'conversion') return conversionScreen(g, rec);
  }
  return groupScreen(g, TABS.includes(page) ? page : 'expenses');
}

// Match the phone's status bar to the top of the screen.
function tint() {
  const top = app.querySelector('.cover, .band') || document.body;
  document.querySelectorAll('meta[name=theme-color]').forEach((m) => { m.content = getComputedStyle(top).backgroundColor; });
}

// Which entries each group's list last showed, so only new ones animate in.
const seen = new Map();
function animate(el, g, { way, tab }) {
  if (tab) motion.slide(el.querySelector('.tabbody'), tab);
  else if (way) motion.slide(el, way);
  if (tab || way) el.querySelectorAll('.axis i').forEach(motion.grow);
  el.querySelectorAll('[data-count]').forEach((n) => motion.count(n, n.dataset.count, Number(n.dataset.value), (v) => {
    // Whole amounts on the way, so the cents don't flicker.
    const unit = 10 ** digitsFor(n.dataset.currency);
    return format(Math.abs(v === Number(n.dataset.value) ? v : Math.round(v / unit) * unit), n.dataset.currency);
  }));
  const rows = [...el.querySelectorAll('li[data-id]')];
  if (g && el.querySelector('.days, .empty') && baseOf(current()) === current()) {
    const before = seen.get(g.id);
    if (before) rows.filter((li) => !before.has(li.dataset.id)).slice(0, 8).forEach(motion.open);
    seen.set(g.id, new Set(rows.map((li) => li.dataset.id)));
  }
}

let shown = '';
function render(moving = {}) {
  const path = current();
  const here = store.getGroup(path.split('/')[2]);
  wear(path.startsWith('/g/') && here ? lookOf(here) : 'default');
  const el = screen();
  const moved = shown !== path;
  shown = path;
  app.replaceChildren(el);
  tint();
  const g = store.getGroup(path.split('/')[2]);
  document.title = g ? `${metaOf(g).name} · Evens` : 'Evens';
  if (moved && path.endsWith('/add')) el.querySelector('[name=amount]')?.focus({ preventScroll: true });
  animate(el, g, moving);
  collapse();
}

let later;
store.subscribe(function redraw() {
  clearTimeout(later);
  if (motion.settling()) { later = setTimeout(redraw, motion.settling() + 20); return; }
  // Don't redraw under someone who is typing.
  if (app.querySelector('form.screen') || /\/settings$/.test(current())) return;
  if (app.contains(document.activeElement) && document.activeElement.matches('input:not([type=radio])')) return;
  render();
});

// Added by the service worker when it reloads the page after an update.
if (location.search) history.replaceState(null, '', location.pathname + location.hash);
// Only Apple's browsers have `standalone`. A home screen app there starts with empty storage, so its icon has to
// remember the group: without a manifest, the icon keeps the address it was added from. Safari reads the manifest
// as the page loads, so it can't be in index.html and removed here.
if (!('standalone' in navigator)) document.head.append(h('link', { rel: 'manifest', href: 'manifest.webmanifest' }));
else {
  // Added from a page inside the group (an expense, say): open the group itself.
  const group = navigator.standalone && /^\/g\/[^/]+(?=\/)/.exec(current());
  if (group) history.replaceState(null, '', `#${group[0]}`);
}
trail.push(current());
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.().catch(() => {});
