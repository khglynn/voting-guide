/* The page's address and its steps in the browser's history, or what stands in for them.

   On the web and in the iPhone app both are the browser's own, and this file only passes them on. Kevin's own site
   opens the guide inside another page, as text with no address of its own. There, a history step that names an address
   is refused, `location` has no query and no path, and Back belongs to the page around it too. So that page says, before
   the app starts, what address to go by:

     <script>window.VG_FRAMED = '?try=before&ballot=denver-co&zip=80205&open=co-amendment-85'</script>

   `try=before` has to be in it: the strip and the wording there are for the guide as it was on October 30.
   From then on the query is that one, the steps are kept here, and `window.VG` (framed.ts) tells the page around it
   what is open, so it can close things one Back at a time. Nothing here runs unless VG_FRAMED is set, and only a page that carries
   its own copy of the guide can set it: a site that frames vote.kevinhg.com can't reach in, and vercel.json lets
   only kevinhg.com frame it at all. */
import type { View } from './state';

/* `held`: framed only, what app.ts reopens this step with after the first page has let go of its ballot. */
export interface Step { vg?: View | 'start'; reader?: string; door?: number; held?: unknown }
/* Where a step was scrolled to: the row at the top of the screen and how far down it was, since what's above can change
   height meanwhile, and the plain scroll for a page with no rows. */
export interface Spot { y: number; id?: string; top?: number }
interface Kept { state: Step; search: string; at: Spot }

/* Framed only: the folder the built guide sits in, since the page showing it is in another. */
const me = import.meta.url;

const given = (globalThis as { VG_FRAMED?: unknown }).VG_FRAMED;
export const framed = typeof given === 'string';
export const folder = framed ? new URL('../', me).href : '';
const opened = framed ? (given as string) : '';
let search = opened;
let steps: Kept[] = [{ state: { vg: 'ballot' }, search, at: { y: 0 } }];
let heard: (st: Step, at: Spot | null) => void = () => {};
let where: () => Spot = () => ({ y: window.scrollY });

export const query = (): URLSearchParams => new URLSearchParams(framed ? search : location.search);
/* ?try=example: the filled-in ballot to look at (model/example.ts). True for the whole visit, since every way out of it opens the
   guide again; so whatever must never happen on it (a save, a count, a send) can ask here. A save link in the same address
   is someone's own ballot, and wins. */
export const onExample = !framed && typeof location !== 'undefined' && query().get('try') === 'example' && !/^#v[12]~/.test(location.hash);
/* The step the page is on. */
export const step = (): Step => (framed ? steps[steps.length - 1].state : (history.state as Step | null) || {});
/* How many steps in from where the visit opened (framed only). */
export const depth = (): number => steps.length - 1;

/* A new step. `q`: the address's query from here on, when it changes ("?try=before"). False when the browser won't. */
export function pushStep(state: Step, q?: string): boolean {
  if (framed) {
    steps[steps.length - 1].at = where();
    if (q !== undefined) search = q;
    steps.push({ state, search, at: { y: 0 } });
    return true;
  }
  try { history.pushState(state, '', location.pathname + (q ?? location.search)); return true; } catch { return false; }
}
export function replaceStep(state: Step): void {
  if (framed) { steps[steps.length - 1].state = state; return; }
  try { history.replaceState(state, '', location.pathname + location.search); } catch { /* ignore */ }
}
export function back(): void {
  if (!framed) { history.back(); return; }
  if (steps.length < 2) return;
  steps.pop();
  const to = steps[steps.length - 1];
  search = to.search;
  heard(to.state, to.at);
}
/* Framed only: straight back to where the visit opened, with the newest of what later steps kept of that same ballot
   (`same`, app.ts), so a pick made there isn't lost by going round through the results. */
export function toFirst(same: (held: unknown) => boolean): void {
  if (steps.length < 2) return;
  const newest = [...steps].reverse().find((x) => x.state.held && same(x.state.held));
  if (newest) steps[0].state.held = newest.state.held;
  steps.length = 2;
  back();
}
/* Framed only: the step the page is on goes, unheard, because the one behind it is where a tap is about to lead. */
export function dropStep(): void { if (steps.length > 1) { steps.pop(); search = steps[steps.length - 1].search; } }
/* Framed only: would this step be the one just behind? Then it's taken as Back, so going to My plan and back again
   doesn't leave three steps to undo. `day`: the visit's ?try=, when that is what changes. */
export function isBehind(state: Step, day?: string | null): boolean {
  const b = framed ? steps[steps.length - 2] : undefined;
  if (!b || b.state.reader || b.state.vg !== state.vg) return false;
  const was = new URLSearchParams(b.search).get('try');
  return was === (day === undefined ? query().get('try') : day);
}
/* The one place that hears Back. `at`: where that step was scrolled to; null on the web, whose browser keeps it. `spot` reads
   it off the page as a step is left. */
export function onBack(fn: (st: Step, at: Spot | null) => void, spot: () => Spot): void {
  heard = fn; where = spot;
  if (!framed) window.addEventListener('popstate', (e) => fn((e.state || {}) as Step, null));
}
/* Framed only: the visit starts over, on the address it opened with. */
export function firstStep(): void { search = opened; steps = [{ state: { vg: 'ballot' }, search, at: { y: 0 } }]; }
