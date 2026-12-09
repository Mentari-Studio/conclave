/**
 * Mattermost-style tooltips for every element with a `title`: a dark 12px label above the control,
 * shown on hover and on keyboard focus, instead of the browser's slow native bubble.
 *
 * On first hover/focus the title moves into `data-tip` (so the native bubble never shows), and an
 * element with no other accessible name gets the title as its `aria-label`. If a re-render sets a
 * new title, the next hover picks it up.
 */
const SHOW_DELAY = 300;
let tip = null;
let timer = 0;
let owner = null;

function bubble() {
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'ui-tooltip';
    tip.setAttribute('role', 'tooltip');
    tip.hidden = true;
    document.body.append(tip);
  }
  return tip;
}

function adopt(el) {
  const t = el.getAttribute('title');
  if (t) {
    el.dataset.tip = t;
    el.removeAttribute('title');
    if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby') && !el.textContent.trim())
      el.setAttribute('aria-label', t);
  }
  return el.dataset.tip;
}

function place(el) {
  const b = bubble();
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return hide();
  b.hidden = false;
  const w = b.offsetWidth;
  const h = b.offsetHeight;
  const gap = 8;
  let top, left;
  if (el.closest('.team-bar')) {
    // The workspace rail: beside the icon, as Mattermost does, never over the icon above it.
    left = r.right + gap;
    top = r.top + r.height / 2 - h / 2;
  } else {
    top = r.top - h - gap;
    if (top < 4) top = r.bottom + gap;
    left = r.left + r.width / 2 - w / 2;
  }
  left = Math.max(4, Math.min(window.innerWidth - w - 4, left));
  top = Math.max(4, Math.min(window.innerHeight - h - 4, top));
  b.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function show(el, delay) {
  clearTimeout(timer);
  const text = adopt(el);
  if (!text) return;
  owner = el;
  timer = setTimeout(() => {
    if (owner !== el || !el.isConnected) return;
    bubble().textContent = text;
    place(el);
  }, delay);
}

function hide() {
  clearTimeout(timer);
  owner = null;
  if (tip) tip.hidden = true;
}

const target = (e) => (e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null);

document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const el = target(e);
  if (el && el !== owner) show(el, SHOW_DELAY);
  else if (!el && owner) hide();
});
document.addEventListener('pointerout', (e) => {
  if (owner && !owner.contains(e.relatedTarget)) hide();
});
document.addEventListener('focusin', (e) => {
  const el = target(e);
  if (el && el.matches(':focus-visible')) show(el, 0);
});
document.addEventListener('focusout', hide);
document.addEventListener('pointerdown', hide, true);
document.addEventListener('scroll', hide, true);
document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
