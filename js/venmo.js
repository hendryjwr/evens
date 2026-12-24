// Builds links that open Venmo with a payment filled in. Evens never moves money itself.
import { toInput } from './money.js';

export const isVenmo = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{5,30}$/.test(s);

// Accepts "name", "@name" or a pasted venmo.com link. Null when it isn't a username.
export function parseVenmo(text) {
  const s = text.trim().replace(/^(https?:\/\/)?(www\.|account\.)?venmo\.com\/(u\/)?/i, '').replace(/[?#/].*$/, '').replace(/^@/, '');
  return isVenmo(s) ? s : null;
}

// txn is "pay" or "charge" (ask for money). Without a username, Venmo asks who it's for.
export function venmoLinks({ txn, username, amount, note }) {
  const query = Object.entries({ txn, recipients: username, amount: amount ? toInput(amount, 2) : '', note })
    .filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return { app: `venmo://paycharge?${query}`, web: `https://account.venmo.com/pay?${query}` };
}
