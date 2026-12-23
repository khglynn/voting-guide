// An iPhone's edges in a desktop browser (2026-12-21, after Kevin opened the
// app and found its first screen cut off at the top). The app and the Home
// Screen web app draw under the clock, the Dynamic Island and the home
// indicator, and only env(safe-area-inset-*) says where those are. A browser
// on a computer answers 0 for all four, so every test and picture we had was
// blind to them. Chromium can be told a phone's real numbers over CDP; WebKit
// under Playwright cannot, so these checks are Chromium's alone, and
// native/ci/simulator.sh asks the same question on a real iOS page.
//
// The numbers are UIKit's safeAreaInsets as the app sees them (the 17 and the
// Air: useyourloaf.com/blog/iphone-17-screen-sizes). A phone on its side is
// wider than 720, so it wears the laptop's layout; with Display Zoom on
// (Settings, Larger Text) it is not, and wears the phone's.
export const IPHONES = [
  { name: 'Larger Text (a notch, zoomed)', w: 320, h: 693, up: { top: 39, bottom: 28, left: 0, right: 0 }, side: { top: 0, bottom: 17, left: 39, right: 39 } },
  { name: 'SE (no notch)', w: 375, h: 667, up: { top: 20, bottom: 0, left: 0, right: 0 }, side: { top: 0, bottom: 0, left: 0, right: 0 } },
  { name: '14 (a notch)', w: 390, h: 844, up: { top: 47, bottom: 34, left: 0, right: 0 }, side: { top: 0, bottom: 21, left: 47, right: 47 } },
  { name: '17 (Dynamic Island)', w: 402, h: 874, up: { top: 62, bottom: 34, left: 0, right: 0 }, side: { top: 20, bottom: 20, left: 62, right: 62 } },
  { name: 'Air (the deepest edges)', w: 420, h: 912, up: { top: 68, bottom: 34, left: 0, right: 0 }, side: { top: 20, bottom: 29, left: 68, right: 68 } },
];

export const viewportOf = (phone, held) => (held === 'side' ? { width: phone.h, height: phone.w } : { width: phone.w, height: phone.h });

export async function wearEdges(page, insets) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
}

// What a person cannot read or reach: words, pictures and controls drawn
// under the phone's edges, as the page stands. Only what is PAINTED there
// counts: a card scrolled up behind an opaque strip is covered, not cut off.
//   top, left, right   never, at any scroll
//   bottom             nothing pinned there, and nothing at the page's end
//                      (a list passing under the home indicator on its way is
//                      how every iPhone app scrolls)
export const cutOff = (page, insets) => page.evaluate(cutOffHere, insets);
// The same question from inside the page. It stands alone (nothing from this
// file), because the iOS test build carries its text: native/build-www.mjs.
export function cutOffHere(edge) {
  const W = window.innerWidth, H = window.innerHeight;
  const doc = document.documentElement;
  const atEnd = window.scrollY + H >= doc.scrollHeight - 1;
  const out = [];
  const alpha = (el) => {
    const c = getComputedStyle(el);
    if (c.backgroundImage !== 'none') return 1;
    const m = /rgba?\(([^)]+)\)/.exec(c.backgroundColor);
    const parts = m ? m[1].split(',') : [];
    return parts.length === 4 ? Number(parts[3]) : parts.length ? 1 : 0;
  };
  // Is `el` what the eye gets at this point? Walk down from the top until
  // it, or something opaque over it.
  const seen = (el, x, y) => {
    if (getComputedStyle(el).pointerEvents === 'none') el = el.closest('button, a, [role="option"]') || el;
    for (const at of document.elementsFromPoint(x, y)) {
      if (at === el || el.contains(at)) return true;
      if (alpha(at) > 0.5) return false;
    }
    return false;
  };
  // Resting at the end of whatever scrolls it: what can still be scrolled
  // clear is not cut off.
  const settled = (el) => {
    let pinned = false;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (/auto|scroll/.test(c.overflowY) && n.scrollTop + n.clientHeight < n.scrollHeight - 1) return false;
      if (c.position === 'fixed' || (c.position === 'sticky' && Math.abs(n.getBoundingClientRect().top - parseFloat(c.top)) < 1)) { pinned = true; break; }
    }
    return pinned || atEnd;
  };
  const say = (el, side, r, by) => out.push({
    side, by: Math.round(by * 10) / 10,
    what: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`,
    text: (el.textContent || '').trim().slice(0, 40), at: [r.left, r.top, r.right, r.bottom].map(Math.round),
  });
  const judge = (el, r) => {
    if (r.width < 1 || r.height < 1) return;
    const c = getComputedStyle(el);
    if (c.visibility === 'hidden' || Number(c.opacity) === 0) return;
    const l = Math.max(0, r.left), rt = Math.min(W, r.right), t = Math.max(0, r.top), b = Math.min(H, r.bottom);
    if (rt <= l || b <= t) return;
    const mx = (l + rt) / 2, my = (t + b) / 2;
    if (edge.top && r.top < edge.top - 0.5 && r.bottom > 0 && seen(el, mx, (t + Math.min(b, edge.top)) / 2)) say(el, 'top', r, edge.top - r.top);
    if (edge.left && r.left < edge.left - 0.5 && r.right > 0 && seen(el, (l + Math.min(rt, edge.left)) / 2, my)) say(el, 'left', r, edge.left - r.left);
    if (edge.right && r.right > W - edge.right + 0.5 && r.left < W && seen(el, (Math.max(l, W - edge.right) + rt) / 2, my)) say(el, 'right', r, r.right - (W - edge.right));
    if (r.bottom > H - edge.bottom + 0.5 && r.top < H && settled(el) && seen(el, mx, (Math.max(t, H - edge.bottom) + b) / 2)) say(el, 'bottom', r, r.bottom - (H - edge.bottom));
  };
  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = words.nextNode(); n; n = words.nextNode()) {
    const el = n.parentElement;
    if (!n.data.trim() || !el || el.closest('.sr-only, script, style, noscript')) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) judge(el, r);
  }
  for (const el of document.querySelectorAll('input, textarea, select, img, svg')) {
    if (!el.closest('.sr-only, [aria-hidden="true"]')) judge(el, el.getBoundingClientRect());
  }
  // Any other button with an outline. (One that is only words has been judged
  // by them, its 44px reach may run past an edge; and a bar may run to it.)
  for (const el of document.querySelectorAll('button')) {
    const c = getComputedStyle(el);
    if (parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderBottomWidth) > 0 && !/, 0\)$/.test(c.borderTopColor)) judge(el, el.getBoundingClientRect());
  }
  // The page's own box: a sideways wiggle would put an edge anywhere.
  if (doc.scrollWidth > W + 1) out.push({ side: 'width', by: doc.scrollWidth - W, what: 'html', text: '', at: [] });
  return out;
}
