// Photos of bills. Each is shrunk on the phone, kept there, and uploaded when there's a connection.
// The expense only holds the photo's id, so phones fetch a photo the first time someone opens it.
import { rpc, syncEnabled } from './store.js';

const LONGEST = 1600; // pixels: enough to read a receipt
const MOST = 700000; // characters of base64, the same limit as the database

let opening;
const open = () => (opening ||= new Promise((resolve, reject) => {
  const req = indexedDB.open('evens-photos', 1);
  req.onupgradeneeded = () => { req.result.createObjectStore('photos'); req.result.createObjectStore('outbox'); };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => { opening = null; reject(req.error); };
}));
async function run(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work((name) => tx.objectStore(name));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const keyOf = (gid, id) => `${gid}/${id}`;

// Redrawing the picture also drops its hidden details, such as where it was taken.
export async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let size = Math.min(1, LONGEST / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    for (let quality = 0.72; ; quality -= 0.12) {
      canvas.width = Math.max(1, Math.round(img.naturalWidth * size));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * size));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (!data) throw new Error('Could not read the picture');
      if (data.length <= MOST) return data;
      if (quality < 0.5) { quality = 0.72; size *= 0.7; }
    }
  } finally { URL.revokeObjectURL(url); }
}

export const toBlob = (data) => new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });

// `data` null removes the photo everywhere.
export async function save(gid, id, data) {
  await run(['photos', 'outbox'], 'readwrite', (at) => {
    if (data) at('photos').put(data, keyOf(gid, id)); else at('photos').delete(keyOf(gid, id));
    at('outbox').put(data ? 'add' : 'remove', keyOf(gid, id));
  });
  flush();
}

// Resolves to the picture, or null if its owner's phone hasn't uploaded it yet.
export async function load(gid, id) {
  const here = await run(['photos'], 'readonly', (at) => at('photos').get(keyOf(gid, id))).catch(() => null);
  if (here || !syncEnabled) return here || null;
  const data = await rpc('evens_photo_get', { p_group: gid, p_id: id }, 60000);
  if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(data)) return null;
  run(['photos'], 'readwrite', (at) => at('photos').put(data, keyOf(gid, id))).catch(() => {});
  return data;
}

let busy = false;
export async function flush() {
  if (!syncEnabled || busy) return;
  busy = true;
  try {
    for (const key of await run(['outbox'], 'readonly', (at) => at('outbox').getAllKeys())) {
      const [gid, id] = key.split('/');
      const data = await run(['photos'], 'readonly', (at) => at('photos').get(key));
      await rpc('evens_photo_put', { p_group: gid, p_id: id, p_data: data || null }, 60000);
      const now = await run(['photos'], 'readonly', (at) => at('photos').get(key));
      if (now === data) await run(['outbox'], 'readwrite', (at) => at('outbox').delete(key)); // unless it changed meanwhile
    }
  } catch { /* offline, or not set up: try again at the next tick */ } finally { busy = false; }
}

export async function forget(gid) {
  const range = IDBKeyRange.bound(`${gid}/`, `${gid}/\uffff`);
  await run(['photos', 'outbox'], 'readwrite', (at) => { at('photos').delete(range); at('outbox').delete(range); }).catch(() => {});
}

if (syncEnabled) {
  const tick = () => { if (document.visibilityState === 'visible') flush(); };
  setInterval(tick, 15000);
  addEventListener('online', tick);
  tick();
}
