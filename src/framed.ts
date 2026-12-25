/* The guide shown inside Kevin's own site (address.ts VG_FRAMED). Three things that page needs and vote.kevinhg.com
   doesn't:
     - a strip along the top saying what this is (views/strip.ts);
     - `window.VG`, which tells the page around it what is open, lowest first, so Back closes one thing at a time;
     - a way to put everything back as it opened, for when that page leaves and comes again.
   Nothing here runs on the guide's own site. */
import { S } from './state';
import { depth, back } from './address';
import { openFilled, toFilled, filledAt } from './app';
import { glideTo } from './motion';
import { rowEl } from './render';
import { A } from './actions';
import { fitStrip } from './views/strip';
import { toast } from './util';
import { canUndo } from './model/bulk';
import { decisionItems } from './ballot';

/* What is open over the ballot the visit opened on, lowest first, each as the way to close it. */
const open = (): (() => void)[] => [
  ...Array.from({ length: depth() }, () => back),
  ...(S.ui.sheet ? [() => { A['sheet-close']({}, document.body); }] : []),
];

/* Has anyone used it since it opened? Then going home puts it all back. If they only read, only the scroll goes back. */
let used = false;
export const touch = (): void => { used = true; };
/* Until someone lays a hand on the page, it stays on the row it opened at while fonts land and the screen turns. */
let still = true;
const settle = (): void => { fitStrip(); if (still && !used && S.view === 'ballot') toFilled(); };

/* The visit opens below the ballot's head, whose line says what the first page's switch filled in. So it's said once, in a
   note with its Undo, when someone has just arrived. */
let said = false;
const sayFilled = (): void => {
  if (said || used || S.view !== 'ballot' || !S.ui.bulk || !canUndo()) return;
  said = true;
  toast(`${S.ui.bulk} of ${decisionItems().length} are filled in, where the newspapers and guides agree.`, { label: 'Undo', act: 'undo-bulk' });
};

async function home(now = false): Promise<void> {
  if (!used) {
    if (now) toFilled();
    else if (Math.abs(window.scrollY - filledAt()) > 1) await new Promise<void>((done) => { glideTo(S.ui.row ? rowEl(S.ui.row) : document.body, 4, done); window.setTimeout(done, 2000); }); // a finger on the way stops the glide without a word
  } else {
    const fade = (from: number, to: number): Promise<unknown> => (now || typeof document.body.animate !== 'function' ? Promise.resolve()
      : document.body.animate([{ opacity: from }, { opacity: to }], { duration: 110, fill: 'both' }).finished.catch(() => {}));
    await fade(1, 0);
    await openFilled();
    await fade(0, 1);
    document.body.getAnimations?.().forEach((a) => a.cancel());
    used = false;
  }
  still = true;
}

export function startFramed(started: Promise<void>): void {
  // The page around it may load this one before showing it. A focus taken then would take the keys from that page.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, how?: FocusOptions): void { if (document.documentElement.dataset.chif !== 'waiting') focus.call(this, how); };
  document.documentElement.classList.add('framed');
  // The strip's own place, unless the page around the guide already made one.
  if (!document.querySelector('#r-was')) { const was = document.createElement('div'); was.id = 'r-was'; was.className = 'screen-only'; was.setAttribute('role', 'note'); document.body.prepend(was); }
  for (const k of ['wheel', 'touchmove', 'pointerdown', 'keydown']) window.addEventListener(k, () => { still = false; }, { passive: true, capture: true });
  window.addEventListener('resize', settle);
  const ready = started.then(() => document.fonts?.ready).then(() => { settle(); });
  const here = (): void => { void ready.then(() => { window.setTimeout(sayFilled, 900); }); };
  window.addEventListener('chif:arrived', here);
  if (document.documentElement.dataset.chif !== 'waiting') here();
  (window as unknown as { VG: unknown }).VG = { ready, open, home };
}
