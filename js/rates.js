// Today's reference rates from frankfurter.dev (free, no key). Only the two currency codes are sent.
import { parseRate } from './money.js';

const cache = new Map();

// { rate, date } for "1 base = rate quote", or null when offline or not covered.
export async function todaysRate(base, quote) {
  const key = `${base}/${quote}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 3600e3) return hit;
  try {
    const res = await fetch(`https://api.frankfurter.dev/v2/rate/${key}`, { signal: AbortSignal.timeout(8000), credentials: 'omit' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.base !== base || data.quote !== quote || !(data.rate > 0) || !/^\d{4}-\d\d-\d\d$/.test(data.date)) return null;
    const rate = parseRate(data.rate.toFixed(12));
    if (!rate) return null;
    const found = { rate, date: data.date, at: Date.now() };
    cache.set(key, found);
    return found;
  } catch { return null; }
}
