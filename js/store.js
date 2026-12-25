// Everything is saved on the phone first, then synced. The app works offline.
import { SUPABASE_URL, SUPABASE_KEY } from '../config.js';
import { isValid, toWire, fromWire, logOf } from './money.js';

const INDEX = 'evens:groups';
const FORMAT = 3;
const LOG_UNTIL = 4000; // the database holds 5000 records per group: past this, keep the room for entries

const keyOf = (id) => `evens:g:${id}`;
const groups = new Map();
const status = new Map(); // id -> 'ok' | 'offline' | 'error'
const running = new Map();
const listeners = new Set();

export const syncEnabled = Boolean(SUPABASE_URL && SUPABASE_KEY);
export const isGroupId = (id) => /^[A-Za-z0-9_-]{22,64}$/.test(id);

export function randomId(bytes) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function load() {
  groups.clear();
  for (const id of read(INDEX, [])) {
    const g = read(keyOf(id), null);
    if (!g?.records?.meta) continue;
    if (g.format !== FORMAT) { g.format = FORMAT; g.since = 0; } // fetch again what an older version skipped
    groups.set(id, g);
  }
}

function save(g) {
  localStorage.setItem(keyOf(g.id), JSON.stringify(g));
  localStorage.setItem(INDEX, JSON.stringify([...groups.keys()]));
}

const emit = (id) => listeners.forEach((fn) => fn(id));
export const subscribe = (fn) => listeners.add(fn);
export const allGroups = () => [...groups.values()];
export const getGroup = (id) => groups.get(id);
export const statusOf = (id) => status.get(id);

export function records(g, kind) {
  return Object.values(g.records).filter((r) => r.kind === kind && !r.deleted);
}

export function createGroup(name, currency, me, others, look) {
  const g = { id: randomId(18), format: FORMAT, me: null, since: 0, records: {}, pending: [] };
  groups.set(g.id, g);
  const add = (rec) => { g.records[rec.id] = { ...rec, t: Date.now() }; g.pending.push(rec.id); };
  add({ id: 'meta', kind: 'group', name, currency, look });
  g.me = randomId(9);
  add({ id: g.me, kind: 'member', name: me, joined: true });
  for (const other of others) add({ id: randomId(9), kind: 'member', ...other }); // { name, open? }
  save(g);
  sync(g.id);
  return g;
}

export function put(gid, ...recs) {
  const g = groups.get(gid);
  // Always later than the version it replaces, even if this phone's clock is slow.
  const next = recs.map((rec) => ({ ...rec, t: Math.max(Date.now(), (g.records[rec.id]?.t || 0) + 1) }));
  if (!next.every(isValid)) throw new Error('Refusing to save an invalid record');
  for (const rec of next) {
    g.records[rec.id] = rec;
    if (!g.pending.includes(rec.id)) g.pending.push(rec.id);
  }
  save(g);
  emit(gid);
  sync(gid);
}

// Save an expense, payment or conversion, and note in the activity list who did it.
export function change(gid, rec) {
  const g = groups.get(gid);
  const log = Object.keys(g.records).length < LOG_UNTIL && logOf(g.records[rec.id], rec, g.me, randomId(9), Date.now());
  put(gid, rec, ...(log ? [log] : []));
}

// This phone's choices for the next expense: { currency, without: [ids left out] }
export function remember(gid, last) {
  const g = groups.get(gid);
  g.last = last;
  save(g);
}

// `leaving` is for someone who picked the wrong name: it frees that name up again.
// (If its real owner has joined too, their phone marks it as joined at its next sync.)
export function setMe(gid, memberId, leaving = false) {
  const g = groups.get(gid);
  const old = g.records[g.me];
  g.me = memberId;
  delete g.claim;
  save(g);
  emit(gid);
  if (leaving && old?.joined && !old.deleted) put(gid, { ...old, joined: undefined });
  else sync(gid);
}

// Take an unnamed spot. The token tells us if another phone took it at the same moment and won.
export function claim(gid, memberId, name) {
  const g = groups.get(gid);
  g.me = memberId;
  g.claim = randomId(9);
  put(gid, { ...g.records[memberId], name, open: undefined, joined: true, by: g.claim });
}
export const lostSpot = (g) => Boolean(g.claim && g.records[g.me]?.by !== g.claim);

export function forget(gid) {
  groups.delete(gid);
  localStorage.removeItem(keyOf(gid));
  localStorage.setItem(INDEX, JSON.stringify([...groups.keys()]));
  emit(gid);
}

export async function rpc(name, args, timeout = 15000) {
  const headers = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`; // older key format
  let res;
  try {
    res = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify(args),
    });
  } catch { throw Object.assign(new Error('offline'), { status: 'offline' }); }
  if (!res.ok) throw Object.assign(new Error(`Sync failed (${res.status})`), { status: 'error' });
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function call(id, since, changes) {
  const answer = await rpc('evens_sync', { p_group: id, p_since: since, p_changes: changes.map(toWire) });
  if (!answer) throw Object.assign(new Error('Unreadable answer'), { status: 'error' });
  return { rev: answer.rev, records: answer.records.map(fromWire) };
}

function merge(g, incoming) {
  let changed = false;
  for (const r of incoming) {
    if (!isValid(r)) continue;
    const mine = g.records[r.id];
    if (mine && mine.t === r.t) continue;
    if (mine && g.pending.includes(r.id) && mine.t > r.t) continue; // edited here meanwhile
    g.records[r.id] = r;
    changed = true;
  }
  return changed;
}

export function sync(id) {
  if (!syncEnabled || !groups.has(id)) return Promise.resolve();
  if (running.has(id)) { running.get(id).again = true; return running.get(id).promise; }
  const job = { again: false };
  running.set(id, job);
  job.promise = (async () => {
    let changed = false;
    const before = status.get(id);
    try {
      do {
        job.again = false;
        const g = groups.get(id);
        if (!g) return;
        const sent = g.pending.slice(0, 200).map((rid) => g.records[rid]);
        const { rev, records: incoming } = await call(id, g.since, sent);
        if (groups.get(id) !== g) { job.again = groups.has(id); continue; } // reloaded or removed
        g.pending = g.pending.filter((rid) => !sent.some((s) => s.id === rid && s.t === g.records[rid].t));
        if (rev < g.since) {
          // The database was replaced: send it everything this phone has.
          g.since = 0;
          g.pending = Object.keys(g.records);
          job.again = true;
        } else g.since = rev;
        changed = merge(g, incoming) || changed;
        if (!job.again && markJoined(g)) changed = true;
        save(g);
        if (g.pending.length) job.again = true;
      } while (job.again);
      status.set(id, 'ok');
    } catch (e) {
      status.set(id, e.status || 'error');
    } finally {
      running.delete(id);
      if (changed || before !== status.get(id)) emit(id);
    }
  })();
  return job.promise;
}

// Done straight after hearing from the server, so it never overwrites a newer edit.
function markJoined(g) {
  const m = g.records[g.me];
  if (!m || m.deleted || m.open || m.joined || (g.claim && m.by !== g.claim)) return false;
  g.records[m.id] = { ...m, joined: true, t: Math.max(Date.now(), m.t + 1) };
  if (!g.pending.includes(m.id)) g.pending.push(m.id);
  return true;
}

export const syncAll = () => Promise.all([...groups.keys()].map(sync));

// Returns 'ok', 'missing', 'offline' or 'error'.
export async function join(id) {
  if (!syncEnabled) return 'missing';
  try {
    const { rev, records: incoming } = await call(id, 0, []);
    const g = { id, format: FORMAT, me: null, since: rev, records: {}, pending: [] };
    merge(g, incoming);
    if (!g.records.meta) return 'missing';
    groups.set(id, g);
    status.set(id, 'ok');
    save(g);
    return 'ok';
  } catch (e) { return e.status || 'error'; }
}

load();
addEventListener('storage', (e) => { // changed in another tab
  if (e.key?.startsWith('evens:')) { load(); emit(null); }
});
if (syncEnabled) {
  const tick = () => { if (document.visibilityState === 'visible') syncAll(); };
  setInterval(tick, 10000);
  addEventListener('online', tick);
  document.addEventListener('visibilitychange', tick);
  tick();
}
