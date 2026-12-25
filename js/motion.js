// Small, quick movements. All of it is skipped when the phone asks for reduced motion.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
let until = 0;
export const still = () => reduced.matches;

// How long to leave the screen alone so a redraw doesn't cut a movement short.
export const settling = () => Math.max(0, until - performance.now());

function move(el, frames, duration = 240) {
  if (!el || reduced.matches || !el.animate) return null;
  until = Math.max(until, performance.now() + duration);
  return el.animate(frames, { duration, easing: EASE });
}

// way: 1 going deeper, -1 coming back, 0 just appearing.
export const slide = (el, way) => move(el, [{ opacity: 0, transform: way ? `translateX(${way * 28}px)` : 'translateY(8px)' }, { opacity: 1, transform: 'none' }]);

// A new row opens up a space for itself.
export function open(el) {
  const height = `${el.offsetHeight}px`;
  move(el, [{ height: 0, opacity: 0, overflow: 'hidden' }, { height, opacity: 0, overflow: 'hidden', offset: 0.5 }, { height, opacity: 1, overflow: 'hidden' }], 380);
}

export const grow = (bar) => move(bar, [{ transform: 'scaleX(0)' }, { transform: 'none' }], 420);
export const rise = (el) => move(el, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], 200);
export function leave(el, done) {
  const anim = move(el, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(12px)' }], 160);
  if (anim) anim.finished.then(done, done); else done();
}

// Runs a number from what was last on screen to its new value.
const last = new Map();
export function count(el, key, value, show) {
  const from = last.get(key) ?? value;
  last.set(key, value);
  if (from === value || reduced.matches || Math.sign(from) * Math.sign(value) < 0) return;
  const start = performance.now();
  const step = (now) => {
    if (!el.isConnected) return;
    const p = Math.min(1, Math.max(0, (now - start) / 500));
    const at = p === 1 ? value : Math.round(from + (value - from) * (1 - (1 - p) ** 3));
    last.set(key, at); // a redraw halfway carries on from here
    el.textContent = show(at);
    if (p < 1) requestAnimationFrame(step);
  };
  last.set(key, from);
  requestAnimationFrame(step);
}
