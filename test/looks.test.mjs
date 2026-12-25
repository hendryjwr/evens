import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const looks = readdirSync(new URL('../themes/', import.meta.url)).filter((n) => !n.startsWith('.'));
const vars = (css) => Object.fromEntries([...css.matchAll(/--([\w-]+): (#\w+);/g)].map(([, k, v]) => [k, v]));
const base = vars(read('themes/default/theme.css'));

function light(hex) {
  const full = hex.length === 4 ? hex.replace(/[^#]/g, '$&$&') : hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test('every look is offered, loaded and saved for offline use', () => {
  const offered = [.../const LOOKS = (.*);/.exec(read('js/app.js'))[1].matchAll(/\['(\w+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(offered, [...looks].sort());
  for (const name of looks) {
    assert.ok(read('index.html').includes(`themes/${name}/theme.css`), `${name} in index.html`);
    for (const file of ['theme.css', 'cover.svg', ...(existsSync(new URL(`../themes/${name}/flags.svg`, import.meta.url)) ? ['flags.svg'] : [])]) {
      assert.ok(read('sw.js').includes(`'themes/${name}/${file}'`), `${name}/${file} in sw.js`);
    }
  }
});

test('text is readable in every look', () => {
  for (const name of looks) {
    const v = { ...base, ...vars(read(`themes/${name}/theme.css`)) };
    const pairs = [...['brand', 'head-add', 'head-pay', 'head-activity', 'head-group', 'head-minus'].map((k) => ['#ffffff', v[k], k]),
      ...['ink', 'soft', 'brand', 'plus', 'minus'].map((k) => [v[k], v.bg, `${k} on bg`]), [v.ink, v.accent, 'ink on accent'], [v.soft, v.track, 'soft on track'], [v.ink, v.track, 'ink on track']];
    for (const [a, b, what] of pairs) assert.ok(contrast(a, b) >= 4.5, `${name}: ${what} is ${contrast(a, b).toFixed(2)}`);
  }
});
