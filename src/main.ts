/* Boot and input wiring. Flows live in app.ts, controls in actions.ts, drawing in render.ts. */
import { reportError } from './errors'; // first, so it hears errors from everything after it
import './styles.css';
import { S, readSaved, persist, parseShareHead, leftBallot, type Filled } from './state';
import { stepKey, planKey, nearKey, nearKeyNow } from './views/planstrip';
import { render, anchored } from './render';
import { localize } from './ballot';
import { RAIL_AT, barAfter, endcapHTML } from './views/ledger';
import { covCardHTML } from './views/coverage';
import { afterPolls } from './model/plan';
import { printTitle } from './views/mast';
import { ensureIndex, openBallot, openChosen, zipTyped, offerResume, dismissResume, lookZip, viewed, repaintNear, openFilled, openExample, leaveExample, dropSpot } from './app';
import { A, runAddress, sendReport, reportInput, srcSearch, clearSearch, wiSearch, clearWi } from './actions';
import { startStats, startOwnCount } from './stats';
import { startResults, tickResults } from './results';
import { startOffline, takeNext, otherWay } from './offline';
import { doorKey, doorShown } from './views/mast';
import { painted } from './native';
import { framed, query, onExample } from './address';
import { startFramed, touch as used } from './framed';

/* ---------- taps: pointerdown for mouse and pen; touch fires on a still pointerup so a
   scroll never counts as a tap; click covers the keyboard. Tuned on phones in v2.1; the e2e
   keyboard check depends on the 650ms click window. ---------- */
let lastTap = 0;
let touch: { el: HTMLElement; x: number; y: number; t: number; id: number } | null = null;
function fire(el: HTMLElement): void {
  const fn = A[el.dataset.act || ''];
  if (!fn || (el as HTMLButtonElement).disabled) return;
  used();
  lastTap = Date.now();
  el.classList.add('is-pressed');
  window.setTimeout(() => el.classList.remove('is-pressed'), 120);
  dismissResume(); // "Welcome back" lasts until the first tap, whatever it is
  try { void fn(el.dataset, el); } catch (e) { console.error(e); reportError(e); } // a control's own crash: for a problem report, and a crash report (errors.ts)
  // Count the click-dedupe window from when the action finished painting, not when it started:
  // on a slow phone a long repaint could otherwise outlast it and let the follow-up click fire twice.
  lastTap = Date.now();
}
/* After a tap has fired, cancel the touch's follow-up mouse events: the page may have
   re-rendered under the finger, and a stray mousedown there would pull focus away. A control the
   tap moved into a closing sheet or panel (motion.ts, [data-husk]) counts as the control it was. */
const cancelFollowUp = (e: Event): void => {
  if (Date.now() - lastTap < 80 && (e.target as HTMLElement).closest('[data-act], [data-husk]')) e.preventDefault();
};
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  if (e.pointerType === 'touch') {
    touch = { el, x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
    // Also on the touched element itself: when the tap replaced it (a form opening where its
    // button was, one sheet swapped for another), its touchend never reaches the document.
    e.target!.addEventListener('touchend', cancelFollowUp, { once: true, passive: false });
    return;
  }
  fire(el);
});
document.addEventListener('pointerup', (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const t = touch; touch = null;
  if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10 || Date.now() - t.t > 700) return;
  if ((e.target as HTMLElement).closest('[data-act]') === t.el) fire(t.el);
});
document.addEventListener('pointercancel', () => { touch = null; });
document.addEventListener('touchend', cancelFollowUp, { passive: false });
document.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  e.preventDefault();
  if (Date.now() - lastTap < 650) return;
  fire(el);
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  // Enter in the ZIP box does what "Show my ballot" does.
  if (f.dataset.form === 'zip') { S.zip = (f.querySelector('input') as HTMLInputElement).value.replace(/\D/g, '').slice(0, 5); void A['setup-done']({}, f); }
  if (f.dataset.form === 'addr') { const i = f.querySelector('input') as HTMLInputElement; void runAddress(i.value); }
  if (f.dataset.form === 'report') void sendReport();
  // Enter (the phone's Search key) in a search box: the keyboard goes, the matches stay.
  if (f.dataset.form === 'src-q' || f.dataset.form === 'wi-q') (f.querySelector('input') as HTMLInputElement).blur();
});
document.addEventListener('input', (e) => {
  const t = e.target as HTMLElement;
  used();
  if (t.matches('.zip-input')) {
    const i = t as HTMLInputElement; i.value = i.value.replace(/\D/g, '').slice(0, 5); S.zip = i.value;
    zipTyped(S.zip);
  }
  if (t.matches('textarea[data-note]')) { const ta = t as HTMLTextAreaElement; S.b.notes[ta.dataset.note!] = ta.value; persist(); }
  if (t.matches('[data-rf]')) reportInput(t as HTMLInputElement);
  if (t.matches('[data-src-q]')) srcSearch(t as HTMLInputElement);
  if (t.matches('[data-wi-q]')) wiSearch(t as HTMLInputElement);
});
document.addEventListener('keydown', (e) => {
  // The app's tip sheet is open over ours (views/shelf.ts thanksHTML): the browser keeps Tab in it and Escape closes it alone.
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Tab' && (S.ui.reader || S.ui.sheet)) {
    // Keep Tab inside the open dialog: from the last control back to the first, and back. (Full details
    // behind the shelf is inert, so the shelf is the one.)
    const dlg = document.querySelector<HTMLElement>('#r-sheet [role="dialog"]:not([inert])');
    if (!dlg) return;
    const all = [...dlg.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null || x === document.activeElement);
    if (!all.length) return;
    const first = all[0], last = all[all.length - 1];
    const inside = dlg.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    return;
  }
  if (e.key !== 'Escape') return;
  // Escape in a search box clears what's typed first; in the sources sheet's, with nothing typed, it closes the sheet.
  const t = e.target as HTMLElement;
  if (t.matches?.('[data-src-q]') && (t as HTMLInputElement).value) { e.preventDefault(); clearSearch(); return; }
  if (t.matches?.('[data-wi-q]') && (t as HTMLInputElement).value) { e.preventDefault(); clearWi(); return; }
  if (framed && (S.ui.sheet || S.ui.reader)) e.preventDefault(); // it closes this, and the page around the guide leaves it at that
  if (S.ui.sheet === 'shelf') A['sheet-close']({}, document.body);
  else if (S.ui.reader) A['reader-close']({}, document.body);
  else if (S.ui.sheet) A['sheet-close']({}, document.body);
});
/* A saved PDF takes the page's title as its name, and print headers show it: while printing it says whose plan
   this is (mast.ts printTitle), and afterward it is the page's own title again. */
let titleBefore: string | null = null;
window.addEventListener('beforeprint', () => {
  render(['print']);
  const t = printTitle();
  if (!t) return;
  if (titleBefore === null) titleBefore = document.title;
  document.title = t;
});
window.addEventListener('afterprint', () => { if (titleBefore !== null) { document.title = titleBefore; titleBefore = null; } });
/* From 1180px the menu stands as a rail in the margin (drawn with the bar): crossing that width
   redraws the bar, and a menu sheet left open closes, since the rail now shows it. */
try {
  window.matchMedia(RAIL_AT).addEventListener('change', (e) => {
    if (!S.ballot || S.view !== 'ballot') return;
    if (e.matches && S.ui.sheet === 'toc') S.ui.sheet = null;
    render(['bar', 'sheet']);
  });
} catch { /* an old browser: the bar redraws on the next tap */ }
/* The next step can change while the page sits open: the polls close at 7, or midnight passes.
   Check once a minute and whenever the tab comes back; repaint the strip only when it changed. */
function refreshPlan(): void {
  if (!S.ballot || S.view !== 'ballot') return;
  const day = S.ballot.howto.day;
  localize(S.ballot, S.b.zip, S.ui.addrCounty); // a new day: text dated to change does (plan.applyDated)
  // The closest sites close at 7 PM Central on their own, even while a statewide ballot's step is still open.
  const nearMoved = S.ui.view === 'ballot' && nearKeyNow(S.ballot.howto) !== nearKey;
  // The polls closing changes more than the strip (Nov 3, results Phase 0): the bar, the endcap, What's next and Share
  // the guide follow the strip's phase, so they repaint with it, once. The bar remembers what it last painted, for
  // whichever ballot is showing; the endcap is swapped alone, so an address being typed in the ballot head stays. So is
  // the coverage card under the masthead (Nov 5): after the close it offers a city's races and results, not a ballot to
  // vote, and a thin place's picks hunt goes (views/coverage.ts).
  if (barAfter !== null && afterPolls(S.ballot.howto) !== barAfter) {
    anchored(() => {
      render(['plan', 'bar', 'cheat', 'pass']);
      const cap = document.querySelector('#r-ballot .endcap');
      if (cap) cap.outerHTML = endcapHTML();
      const card = document.querySelector('#r-restore .cov-card');
      if (card) card.outerHTML = covCardHTML('ballot');
    });
    repaintNear(); // the address box's "Closest vote center" line goes with the plan's block (a no-op without a lookup)
    tickResults(); // the polls just closed: read the results file now (src/results.ts)
    return;
  }
  if (stepKey(S.ballot.howto) === planKey && S.ballot.howto.day === day && !nearMoved) return;
  // After a lookup this visit, the address box's "Closest vote center" line goes with the plan's block (app.ts).
  if (S.ui.addrPoint && S.ui.view === 'ballot') repaintNear(); else anchored(() => render(['plan']));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPlan(); });
window.addEventListener('focus', refreshPlan);
window.setInterval(refreshPlan, 60_000);
/* The first page turns to results as each covered state's polls close (mast.ts): the same once-a-minute check,
   repainting only when a state's line changes. render.ts keeps the ZIP box and what's typed in it. */
function refreshDoor(): void {
  if (S.view === 'ballot' || !S.index || doorShown === null) return;
  if (doorKey() !== doorShown) render(['mast']);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDoor(); });
window.setInterval(refreshDoor, 60_000);
/* A save link pasted into a tab that already has the guide open changes only the hash. */
window.addEventListener('hashchange', () => {
  const head = parseShareHead(location.hash);
  if (!head || !S.index || !S.index.states[head.st]) return;
  if (onExample) { leaveExample(location.hash); return; }
  void openBallot(head.st, head.places.filter((p) => S.index!.places[p]), head.zip, { share: head });
});

/* ---------- boot ---------- */
/* ?place=<place id> or ?state=<ST>: the "Open your ... ballot" button on a place's or a state's own page
   (src/pages/site.ts, Oct 28). Opens the first page with that place chosen, the way the list of cities does. */
let entry: { place: string } | { state: string } | null = null;
/* Framed only, ?ballot=<place id>: that ballot itself, filled the way the first page would (app.ts openFilled). On the
   guide's own address it does nothing, so no link can hand someone a ballot already filled in. */
let fill: Filled | null = null;
async function boot(): Promise<void> {
  try { const saved = readSaved(); S.prefs = { ...S.prefs, ...saved.prefs }; } catch { /* defaults */ }
  try {
    const t = query().get('try');
    if (onExample) S.tryMode = 'example';
    else if (t && /^(fresh|aunt|straight|sources|before)$/.test(t)) S.tryMode = t;
  } catch { /* ignore */ }
  try {
    // ?on=<source id>: a "Your source is in" reply's link (the workbench's vg source, Oct 28). Read once, then
    // out of the address bar, so a reload or a shared link doesn't do it again.
    const q = new URLSearchParams(location.search);
    const on = q.get('on');
    if (on && /^[a-z0-9][a-z0-9-]{1,79}$/.test(on) && !S.tryMode) S.switchOn = on;
    if (q.has('on')) { q.delete('on'); const rest = q.toString(); history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`); }
  } catch { /* ignore */ }
  try {
    // Read once, then out of the address bar like ?on=, so a reload or a copied link doesn't keep it.
    const q = new URLSearchParams(location.search);
    const place = q.get('place'), st = q.get('state');
    if (place && /^[a-z0-9][a-z0-9-]{1,79}$/.test(place)) entry = { place };
    else if (st && /^[A-Z]{2}$/.test(st)) entry = { state: st };
    // ?saved: how the page asks the worker for the offline copy (offline.ts otherWay). ?try=example beside a save link: the
    // link won (address.ts), so a reload has to be that ballot too.
    const lost = !onExample && q.get('try') === 'example';
    if (q.has('place') || q.has('state') || q.has('saved') || lost) { if (lost) q.delete('try'); q.delete('place'); q.delete('state'); q.delete('saved'); const rest = q.toString(); history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`); }
  } catch { /* ignore */ }
  if (framed) {
    const q = query();
    const place = q.get('ballot') || '', zip = q.get('zip') || '', open = q.get('open') || '';
    if (/^[a-z0-9][a-z0-9-]{1,79}$/.test(place)) fill = { place, zip: /^\d{5}$/.test(zip) ? zip : '', open: /^[a-z0-9][a-z0-9-]{1,79}$/.test(open) ? open : '' };
  }
  render();
  const head = parseShareHead(location.hash);
  const next = takeNext(); // the ballot this page opened again to load (offline.ts otherWay)
  if (next && !('st' in next)) entry = next;
  if (onExample) { await openExample(); return; }
  try { await ensureIndex(); } catch {
    if (await otherWay(['index.json'], entry)) return; // the copy saved on this device opens instead
    S.loadErr = 'We couldn’t reach the guide’s data. Check your connection.';
    S.retry = () => { S.loadErr = null; void start(); };
    render(); return;
  }
  if (head && S.index!.states[head.st]) {
    const places = head.places.filter((p) => S.index!.places[p]);
    await openBallot(head.st, places, head.zip, { share: head });
    return;
  }
  // A save link above wins; then a page's button. A place or state the guide doesn't have is ignored, and the guide opens as it would without it.
  const go = entry; entry = null;
  const at = fill; fill = null;
  if (at && S.index!.places[at.place]) { await openFilled(at); return; }
  if (go && 'place' in go && S.index!.places[go.place]) { await openChosen([go.place], '', 'page'); return; }
  if (go && 'state' in go && S.index!.states[go.state]) { await openBallot(go.state, [], '', { door: true, how: 'page' }); return; }
  if (next && 'st' in next && S.index!.states[next.st]) { await openBallot(next.st, next.places.filter((p) => S.index!.places[p]), next.zip, next.door ? { door: true, how: 'zip' } : { how: 'returning' }); return; }
  const last = S.tryMode ? null : readSaved().last;
  if (last && !last.left) {
    const [st, placesStr] = last.key.split('|');
    const places = placesStr === '-' ? [] : placesStr.split('+').filter((p) => S.index!.places[p]);
    if (S.index!.states[st]) { if (await openBallot(st, places, last.zip, { how: 'returning' })) offerResume(); return; }
  }
  // You went back to the first page from a ballot: the first page again, its ZIP in the box and the
  // saved ballot a tap away.
  if (last && last.left) { S.zip = last.zip; S.doorSaved = leftBallot(); }
  render();
  viewed();
  if (/^\d{5}$/.test(S.zip)) void lookZip(S.zip);
}
/* Focus rings are for keyboards. After a touch, the focus a repaint puts back (a band, the "Found:" line,
   a picked row) would show as a box around it until the next tap (UX walk, Oct 20), so a touch hides
   them and any key brings them back. */
document.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') document.documentElement.classList.add('touch'); }, { capture: true, passive: true });
document.addEventListener('keydown', () => { document.documentElement.classList.remove('touch'); }, { capture: true });
/* In the iPhone app, a page that got this far with nothing failing is a good copy of the site (native.ts). */
const start = (): Promise<void> => boot().finally(dropSpot).then(() => { if (!S.loadErr) painted(); });
if (framed) startFramed(start()); else void start();
/* Results (Nov 3, Phase 1): the once-a-minute read of the results file while the tab is visible (src/results.ts). */
startResults();
/* A page opened from the offline copy looks for the signal coming back (src/offline.ts). */
startOffline();
/* Visit counts (stats.ts): on the guide's Vercel hosts only, once the page has loaded and gone idle. */
startStats();
startOwnCount(); // Kevin's own, on vote.kevinhg.com only

/* The bar's results line stays one line when the window changes width (views/ledger.ts fitFoot). */
import { fitFoot } from './views/ledger';
let fitT = 0;
window.addEventListener('resize', () => { window.clearTimeout(fitT); fitT = window.setTimeout(fitFoot, 120); });
