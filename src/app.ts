/* The app's flows: loading data, opening a ballot (saved picks, save links, the restore prompt),
   the ZIP box, the Census address lookup, views and the browser's Back button, the example ballot and the
   hidden "try as" scenarios. */
import type { Index, PlaceBundle, StateBundle } from './types';
import { resetCompare } from './model/results';
import { S, emptyBallotState, noSections, persist, leaveLast, leftBallot, savedBallot, parseShareHead, decodeShare, normalizeRanks, settleSaved, scenario, asItWas, isExample, type BallotState, type Filled, type View } from './state';
import { buildBallot, localize, entriesBySection, status, isRCV, isMultiSeat, isMultiJudge, rankMax, decisionItems, chosenIds, sectionOf, sameSeat, type Ballot } from './ballot';
import { zipState, censusLookup, settleAddress, ballotFor, whichPlace, outsideOf, zipPlaces, placeName, withPlace, tidyAddress, type GeoResult } from './geo';
import { toast, hideToast, topEdge, andList, fmtDate } from './util';
import { keepPrivate } from './errors';
import { tickResults } from './results';
import { track, tellStep, tellScreen, type Events } from './stats';
import { KEPT, dataFile, orCopy, otherWay, notSaved, keepBallot } from './offline';
import { render, renderBallot, renderAddr, anchored, atPlan, $ } from './render';
import { setInvolved, type GetInvolved } from './views/pass';
import { planAgree, applyFills, planParty, planSetup, forgetUndo, fillStands, canUndo } from './model/bulk';
import { EXAMPLE, fillExample } from './model/example';
import { addrSummary, localAnswers, mapNotes, lookupPasses, type MapResult } from './model/address';
import { ballotMaps, fromTopo, answerAt, edgeOf, type FeatureCollection, type Topology } from './model/maps';
import { partiesOnBallot, toggleChip, setSources, setParty, chipMembers, chipState, doorNone, noEndorsements, endsOff, CHIPS } from './model/lens';
import { covOf, cityPreviewId, cityPreviewBase } from './model/coverage';
import { readAdds, updateAdd, forgetAdd, readStatus, pickNew, mergeFound, withoutIds, withFound, idsIn, settled, typedSource, POLL_MS, WATCH_MS, type Add, type AddStatus, type Found } from './model/adds';
import { statusOf, addsHTML, addName, ADD_COPY } from './views/adds';
import { stateFile, oneElection, withLater, lookupIndex } from './model/elections';
import { onWantSites, putSites, retrySites } from './model/sites';
import { doorFills } from './views/mast';
import { framed, folder, dropStep, toFirst, query, pushStep, replaceStep, back, isBehind, onBack, firstStep, step, type Step, type Spot } from './address';

/* ---------- data ---------- */
const BASE = folder || import.meta.env.BASE_URL || '/';
const cache = new Map<string, Promise<unknown>>();
export function getJSON<T>(path: string): Promise<T> {
  if (!cache.has(path)) {
    const p = dataFile(path, `${BASE}data/${path}`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${path}`);
      return r.json();
    });
    p.catch(() => cache.delete(path));
    cache.set(path, p);
  }
  return cache.get(path) as Promise<T>;
}
export async function ensureIndex(): Promise<Index> {
  if (!S.index) S.index = withLater(await orCopy(getJSON<Index>('index.json'), ['index.json']));
  return S.index;
}
/* The index as a ZIP or an address reads it: today's ballot for each place, or, on a ballot, that ballot's election. */
const lookup = (b: Ballot | null = null): Index => lookupIndex(S.index!, b ? b.places.map((p) => p.id) : null, asItWas());
/* A district map's boundaries (model/maps.ts), once per visit. Fetched only after an address
   lookup on a ballot whose places list it, or while that lookup is out with the Census. A map that
   doesn't answer in a few seconds counts as not loaded: its request is aborted and forgotten, so a
   second lookup asks again instead of waiting on the same stuck request. Not through getJSON, whose
   cache would keep the stuck request. */
const maps = new Map<string, Promise<FeatureCollection>>();
const mapsLoaded = new Set<string>();
/* Data files the live guide doesn't have, by the preview that does (a city request's maps): file -> base. */
const farFiles = new Map<string, string>();
/* The same for places (openCityPreview): place id -> its preview's base. A ballot whose places all came from one
   preview loads from there whichever way it's opened. */
const farPlaces = new Map<string, string>();
const farBase = (ids: string[]): string | undefined => {
  const b = ids.length ? farPlaces.get(ids[0]) : undefined;
  return b && ids.every((id) => farPlaces.get(id) === b) ? b : undefined;
};
export const MAP_TIMEOUT_MS = 6000;
export function loadMap(file: string, timeoutMs = MAP_TIMEOUT_MS): Promise<FeatureCollection> {
  if (!maps.has(file)) {
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), timeoutMs);
    // A map that only a city request's preview has comes from that preview (openCityPreview).
    const p = fetch(`${farFiles.get(file) || BASE}data/${file}`, { cache: 'no-cache', signal: stop.signal })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status} for ${file}`); return r.json() as Promise<Topology>; })
      .then((t) => { const fc = fromTopo(t); mapsLoaded.add(file); return fc; })
      .finally(() => window.clearTimeout(timer));
    p.catch(() => { maps.delete(file); });
    maps.set(file, p);
  }
  return maps.get(file)!;
}
const warmMaps = (b: Ballot | null): void => { if (b) for (const { meta } of ballotMaps(b)) loadMap(meta.file).catch(() => { /* counted when it's needed */ }); };
/* On the first page or the place question, before the ballot opens: the places' maps, from the index. */
const warmPlaces = (idx: Index | null, ids: string[]): void => { for (const id of ids) for (const f of (idx && idx.places[id]?.maps) || []) loadMap(f).catch(() => { /* counted when it's needed */ }); };

/* A county's Election Day vote centers (model/sites.ts), once per visit, asked for by the plan only when its
   "Closest to your address" block would show. A list that doesn't load in a few seconds, or doesn't read, shows
   nothing new and logs nothing; once one lands, the plan repaints in place, the way a lookup's late maps do. */
const SITES_TIMEOUT_MS = 8000;
async function loadSites(id: string): Promise<boolean> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), SITES_TIMEOUT_MS);
  try {
    const r = await fetch(`${BASE}data/sites-${id}.json`, { cache: 'no-cache', signal: stop.signal });
    if (!r.ok || !putSites(id, await r.json())) return false;
  } catch { return false; } finally { window.clearTimeout(timer); }
  try { repaintNear(); } catch { /* the list is kept; the next paint shows it */ }
  return true;
}
/* The plan again, in place, when its closest-sites block may have changed: its list landed, the address form
   opened or closed, or the polls closed (main.ts refreshPlan). `head`: the ballot head too, for the address box's
   "Closest vote center" line (views/ledger.ts), unless the form is open (a repaint would clear what's typed) or the
   caller just painted it. Nothing happens for a voter with no address looked up this visit. */
export function repaintNear(head = true): void {
  if (S.view !== 'ballot' || !S.ballot || S.ui.view !== 'ballot' || !S.ui.addrPoint) return;
  anchored(() => { render(['plan']); if (head && !S.ui.addrOpen) renderAddr(); }, nearAnchor());
}
/* What stays still while the block comes or goes: the plan, while the voter is reading it (the block opens under its
   buttons, and what's below moves down); the ballot's heading, while they're at the address box (the block above is
   off screen, and the line opens under "Found:"); else the ballot's rows, anchored's own pick. Anchoring on the rows
   alone moved the page 261px under a voter reading the plan at the top (Nov 3, a statewide ballot's first lookup). */
function nearAnchor(): string | undefined {
  if (atPlan()) return 'plan';
  const head = document.querySelector('.wrap-led')?.getBoundingClientRect();
  return head && head.bottom > 0 && document.getElementById('ballot-h') ? 'ballot-h' : undefined;
}
onWantSites(loadSites);

/* Optional: ways to get involved, from the data track. A missing file is normal. */
let involvedTried = false;
export async function loadInvolved(): Promise<void> {
  if (involvedTried || !S.index || !S.index.involved) return;
  involvedTried = true;
  try {
    const r = await dataFile('get-involved.json', `${BASE}data/get-involved.json`);
    if (r.ok) setInvolved(await r.json() as GetInvolved);
  } catch { /* none yet */ }
}

/* ---------- views and the Back button ---------- */
/* Each screen the page shows, counted once each time it changes (stats.ts "view"): the first page, the
   ballot, My plan, Help friends vote, Full details. */
let lastView = '';
export function viewed(): void {
  if (S.view === 'loading') return;
  if (S.view === 'ballot') tickResults(); // a ballot whose polls have closed reads its results file (src/results.ts)
  // A city this device asked for: its status, whichever way the ballot came to show (a load, the first page's Show
  // my ballot, Back; the review of #162 found Show my ballot missed it). At most once a minute (checkCity).
  if (S.view === 'ballot') checkCity();
  keepBallot(); // saved on this device, so it opens again with no signal (src/offline.ts)
  const name: Events['view']['name'] = S.view !== 'ballot' ? 'start' : S.ui.reader ? 'reader' : S.ui.view === 'cheat' ? 'plan' : S.ui.view === 'pass' ? 'share' : 'ballot';
  if (name === lastView) return;
  lastView = name;
  track('view', { name });
  tellScreen(({ start: '', ballot: 'The ballot', plan: 'My plan', share: 'Help friends vote', reader: 'Full details' } as const)[name]);
}
export function resetUI(): void {
  const u = S.ui;
  u.view = 'ballot'; u.row = null; u.page = {}; u.others.clear(); u.keep = null; u.beat = null;
  // The sections as you left them on this ballot (S.b.secs, saved with it).
  const secs = S.b.secs || noSections();
  u.folded = new Set(secs.folded); u.unfolded = new Set(secs.unfolded); u.reveal = new Set(secs.reveal);
  u.noteOpen.clear(); u.reader = null; u.sheet = null; u.sheetFrom = null; u.sheetBack = null; u.addrOpen = false; u.addrMsg = null; u.addrFail = ''; u.addrCounty = null; u.addrPoint = null; u.addrFound = null; u.addrMoved = null; u.addrWhich = null; u.addrMaps = []; u.addrMapsPending = false; u.saveOpen = false; u.copyFallback = null; u.bulk = null; u.bulkWhy = null; u.addrFilled = null; u.lensEmptied = false;
  u.resume = false; u.covAsk = ''; u.srcQ = ''; u.wiQ = '';
  u.open.delete('voted');
  resetCompare();
}
/* Where the ballot was when My plan, What's next or the share page opened over it: their own "Back to the ballot" goes there,
   as the browser’s Back does (Kevin, Nov 15, of another site: "it jumps me to the top of the page, which is already jarring"). */
let leftAt: (Spot & { key: string }) | null = null;
export function go(view: View, push = true): void {
  if (S.ui.view === view) return;
  if (push && isBehind({ vg: view })) { back(); return; }
  if (S.ui.view === 'ballot' && S.ballot) leftAt = { key: S.ballot.key, ...spotNow() };
  S.ui.view = view;
  S.ui.reader = null; S.ui.sheet = null; S.ui.sheetBack = null;
  hideToast(); // a toast belongs to the view it was raised on
  if (push) pushStep({ vg: view });
  render();
  viewed();
  if (view === 'cheat') render(['print']);
  toSpot(view === 'ballot' && leftAt?.key === S.ballot?.key ? leftAt : null);
  if (view === 'pass') void loadInvolved().then(() => { if (S.ui.view === 'pass') render(['pass']); });
}
export function openReader(id: string, push = true): void {
  S.ui.reader = id;
  if (push) pushStep({ vg: S.ui.view, reader: id });
  render(['sheet']);
  viewed();
  document.body.classList.add('sheet-open');
  ($('[data-fk="reader-x"]'))?.focus({ preventScroll: true });
}
/* The first page. Back after a ZIP lands here (the history entry it left is marked "start"), and
   so does "Change". Picks already saved stay saved; the guide just stops reopening that ballot. */
export function toDoor(): void {
  if (S.view === 'ballot') persist(true);
  if (S.view === 'ballot' && S.b.zip) S.zip = S.b.zip;
  leaveLast();
  // Counted the way the bar counts, while the ballot is still here (rankings count, hidden races don't).
  S.doorSaved = leftBallot(S.view === 'ballot' && S.ballot ? decisionItems().filter((x) => x.done).length : undefined);
  cancelLoad();
  S.view = 'start'; S.ballot = null; S.zipChoice = null; S.picked = null; S.coverage = null; S.pending = null; S.loadErr = null; S.retry = null; S.zipErr = '';
  S.ui.view = 'ballot'; S.ui.reader = null; S.ui.sheet = null; S.ui.sheetBack = null; S.ui.addrOpen = false; S.ui.addrMsg = null; S.ui.addrFail = ''; S.ui.addrCounty = null; S.ui.addrPoint = null; S.ui.addrFound = null; S.ui.addrMoved = null; S.ui.addrWhich = null; S.ui.resume = false;
  forgetUndo();
  hideToast();
  render();
  viewed();
  window.scrollTo(0, 0);
  $('#zip')?.focus({ preventScroll: true });
  // The ZIP still in the box finds its place again (from the cache): the place line and the counts.
  if (/^\d{5}$/.test(S.zip)) void lookZip(S.zip);
}
/* A place picked from the shelf's list of cities while a ballot shows: the ballot is left as Change
   leaves it (saved, remembered as left, and offered on the first page), before the place opens there. */
export function leaveBallot(): void {
  if (S.view !== 'ballot' || !S.ballot) return;
  persist(true);
  leaveLast();
  S.doorSaved = leftBallot(decisionItems().filter((x) => x.done).length);
  S.view = 'start'; // off the ballot now, so the place's load doesn't save this one again as the one to reopen
}
/* "Open my ballot" on the first page: the ballot you left, as you left it. */
export async function openSaved(): Promise<void> {
  const d = S.doorSaved;
  if (!d || !S.index) return;
  const [st, placesStr] = d.key.split('|');
  const places = placesStr === '-' ? [] : placesStr.split('+').filter((p) => S.index!.places[p]);
  if (S.index.states[st] && await openBallot(st, places, d.zip, { noSetup: true, how: 'returning' })) leftDoor(); // Back returns here
}
/* Leaving the first page for a ballot (a ZIP, a place picked, an address): the entry we leave
   becomes the first page, so the phone's Back button returns to it instead of leaving the site. */
function leftDoor(): void {
  S.doorSaved = null;
  replaceStep({ vg: 'start' });
  pushStep({ vg: 'ballot', door: 1 });
  viewed();
}
/* The guide as it was (?try=before) and today, one visit on two dates: "See how it landed" shows the same ballot and the
   same picks today, beside the results, and "Back to Oct 30" returns. The address says which date it is
   (util.ts todayISO), so the phone's Back does the same (popstate, below). */
export function visitDay(day: 'before' | 'after'): void {
  if (!asItWas() || S.tryMode === day) return;
  const at: Step = { vg: S.view === 'ballot' ? 'ballot' : 'start' };
  if (isBehind(at, day === 'before' ? 'before' : null)) { back(); return; }
  const q = query();
  ['try', 'today', 'now'].forEach((k) => q.delete(k));
  if (day === 'before') q.set('try', 'before');
  const rest = q.toString();
  if (!pushStep(at, rest ? `?${rest}` : '')) return;
  S.ui.view = 'ballot'; S.ui.reader = null; S.ui.sheet = null; S.ui.sheetBack = null;
  turnDay(day);
  window.scrollTo(0, 0);
  $('[data-fk="plan-k"]')?.focus({ preventScroll: true });
}
/* The date in the address changed: the visit's name, every line dated to change and the results follow it. */
function turnDay(day: 'before' | 'after'): void {
  S.tryMode = day;
  if (day === 'after') S.b.hideDecided = false; // the races you decided are the ones you came to see
  resetCompare(); // beside your picks first, whatever the last look compared with
  forgetUndo();
  hideToast();
  if (S.ballot) localize(S.ballot, S.b.zip, S.ui.addrCounty);
  render();
  tickResults();
}
/* The row at the top of the screen, for a step to come back to when framed (address.ts), and for a reload (below). */
function spotNow(): Spot {
  for (const r of document.querySelectorAll<HTMLElement>('.ledger .row[id]')) {
    const b = r.getBoundingClientRect();
    if (b.bottom > topEdge() + 4) return { y: window.scrollY, id: r.id, top: b.top };
  }
  return { y: window.scrollY };
}
function toSpot(at: Spot | null): void {
  window.scrollTo(0, at?.y || 0);
  const el = at?.id && at.y ? document.getElementById(at.id) : null;
  if (!el) return;
  const now = el.getBoundingClientRect(), under = topEdge() + 4;
  // Open and read partway down then, closed now: its own line, not the rows after it.
  window.scrollBy(0, now.top - (at!.top! + now.height > under ? at!.top! : under));
}

/* A reload comes back to the row you were on. Opening a ballot starts it at the top, and the browser puts its own scroll
   back at about the same moment, so whichever came last won (Dec 25, 2026: your place was lost about half the time). The
   spot is written down for this tab as the page goes, and used by the first ballot that opens after a reload, or after
   Back from another site; until then the browser is told to leave the scroll alone. A row's name and two heights,
   never a pick. */
const SPOT_KEY = 'vg-spot';
let kept: (Spot & { key: string }) | null = null;
if (!framed) {
  try {
    const how = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
    const was = JSON.parse(window.sessionStorage.getItem(SPOT_KEY) || 'null') as (Spot & { key: string }) | null;
    if (was && typeof was.y === 'number' && (how === 'reload' || how === 'back_forward')) { kept = was; history.scrollRestoration = 'manual'; }
    else { window.sessionStorage.removeItem(SPOT_KEY); if (history.scrollRestoration === 'manual') history.scrollRestoration = 'auto'; } // left so by a load that didn't finish
  } catch { /* the browser's own try, as before */ }
  window.addEventListener('pagehide', () => {
    if (kept) return; // going again before the ballot came: the spot written down last time still holds
    try {
      if (S.view === 'ballot' && S.ui.view === 'ballot' && S.ballot && !S.tryMode) window.sessionStorage.setItem(SPOT_KEY, JSON.stringify({ key: S.ballot.key, ...spotNow() }));
      else window.sessionStorage.removeItem(SPOT_KEY);
    } catch { /* ignore */ }
  });
}
/* The spot, once, if it's this ballot's. The browser's own scroll is back on when the page has finished loading: sooner,
   and it could still move the page. */
function takeSpot(key: string): Spot | null {
  const at = kept;
  if (!at) return null;
  kept = null;
  try { window.sessionStorage.removeItem(SPOT_KEY); } catch { /* ignore */ }
  const on = (): void => { window.setTimeout(() => { try { history.scrollRestoration = 'auto'; } catch { /* ignore */ } }); };
  if (document.readyState === 'complete') on(); else window.addEventListener('load', on, { once: true });
  return at.key === key ? at : null;
}
/* The page has started, whatever it opened: a spot nothing used is let go, so it can't move a ballot opened later. Not
   when the ballot didn't load: "Try again" still wants it. So does a second quick reload, since Safari calls off the
   page's requests before it tells the page it's going, and that looks the same. */
export function dropSpot(): void { if (!S.loadErr) takeSpot(''); }
onBack((st, at) => {
  const day = query().get('try') === 'before' ? 'before' : 'after';
  if (asItWas() && S.tryMode !== day) turnDay(day);
  if (st.vg === 'start') { if (S.view !== 'start' || S.ballot) toDoor(); return; }
  if (!S.ballot || S.view !== 'ballot') { if (framed) void reopen(st, at); return; } // back past the first page, which let the ballot go
  const view: View = st.vg || 'ballot';
  const fromReader = S.ui.reader;
  S.ui.reader = st.reader || null;
  S.ui.sheet = null; S.ui.sheetBack = null;
  if (view !== 'ballot' && S.ui.view === 'ballot') leftAt = { key: S.ballot.key, ...spotNow() }; // Forward, off the ballot again
  if (view !== S.ui.view) { S.ui.view = view; render(); toSpot(at); }
  else { render(['sheet']); if (at && !fromReader) toSpot(at); }
  viewed();
  if (fromReader && !S.ui.reader) document.querySelector<HTMLElement>(`[data-fk="rd-${CSS.escape(fromReader)}"]`)?.focus({ preventScroll: true });
}, spotNow);

/* Framed only (address.ts): leaving a ballot for the first page. Nothing is saved on that visit, so the step behind keeps
   the ballot itself, picks and all, for Back. */
interface Held { st: string; places: string[]; zip: string; b: BallotState; row: string | null; unfolded: string[]; folded: string[] }
export function doorStep(): void {
  if (!framed || S.view !== 'ballot' || !S.ballot) return;
  if (isBehind({ vg: 'start' })) { dropStep(); return; } // the first page is already the step behind
  step().held = { st: S.ballot.st, places: S.ballot.places.map((p) => p.id), zip: S.b.zip, b: structuredClone(S.b), row: S.ui.row, unfolded: [...S.ui.unfolded], folded: [...S.ui.folded] } satisfies Held;
  pushStep({ vg: 'start' });
}
/* Framed only: the strip's "Back to Denver's ballot". */
export function toOpened(): void { toFirst((h) => (h as Held).places.join() === S.filled?.place); }
async function reopen(to: Step, at: Spot | null): Promise<void> {
  const h = to.held as Held | undefined;
  if (!h) { await openFilled(); return; }
  if (!await openBallot(h.st, h.places, h.zip, { noSetup: true }) || !S.ballot) return;
  S.b = structuredClone(h.b);
  S.ui.view = to.vg && to.vg !== 'start' ? to.vg : 'ballot'; S.ui.row = h.row;
  S.ui.unfolded = new Set(h.unfolded); S.ui.folded = new Set(h.folded);
  localize(S.ballot, S.b.zip, S.ui.addrCounty);
  render();
  toSpot(at);
}

/* ---------- opening a ballot ---------- */
/* An address on the first page that matched a ZIP with several places: kept in memory until a
   place is picked, so its districts come along. */
let chooserGeo: { zip: string; r: GeoResult } | null = null;
const countPicks = (b: BallotState): number => Object.keys(b.picks).length + Object.keys(b.ranks || {}).filter((k) => !(k in b.picks)).length;
/* A ballot this device has nothing for yet: no picks, the default sources, no party, and the first
   page never finished. The first page's choices become its sources and party. */
const needsSetup = (b: BallotState | null): boolean => !b || (!b.setupDone && countPicks(b) === 0 && b.sources === null && b.party === null);
/* The first page's chips and party, onto a ballot that has nothing yet: each chip on or off as
   chosen (a group with no picks here stays out, as its chip does), then the party if it is on
   this ballot. A party it doesn't have just drops out. */
function applyDoor(b: Ballot): void {
  // "Fill in my ballot with their picks" starts on for a new ballot (Kevin, Oct 20) unless you set it.
  if (!S.door.fillSet) S.door.fill = true;
  if (doorNone()) { S.b.sources = []; S.b.party = null; return; } // "Don’t show endorsements"
  let ids = chosenIds();
  for (const c of CHIPS) {
    if (c.key !== 'papers' && chipState(b, c.key) === 'empty') continue;
    const members = chipMembers(b, c.key).map((e) => e.id);
    ids = S.door.chips[c.key] ? [...ids, ...members] : ids.filter((id) => !members.includes(id));
  }
  setSources(b, ids);
  const p = S.door.party;
  if (p && partiesOnBallot(b).some((x) => x.party === p)) setParty(b, p);
}
/* The other way: the first page showing a ballot with choices of its own shows those, so the
   choices kept for the next new ZIP become the ones on screen. A chip this ballot hides (no group
   of that kind made picks here) keeps what it was. */
function doorFromBallot(b: Ballot): void {
  S.door.only = S.b.hideDecided;
  // A ballot this device has shown starts with the fill off, so it can't refill races you cleared.
  if (!S.door.fillSet) S.door.fill = false;
  if (noEndorsements() && !endsOff()) return; // nothing to choose from yet isn't a choice for the next ZIP
  if (endsOff()) { S.door.chips = { papers: false, progressive: false, conservative: false, unions: false }; S.door.party = null; return; }
  for (const c of CHIPS) {
    const st = chipState(b, c.key);
    if (st !== 'empty' || c.key === 'papers') S.door.chips[c.key] = st === 'on' || st === 'some';
  }
  S.door.party = S.b.party;
}
/* Loads race: a ZIP typed again, or cleared, while the last one was still loading. Only the newest
   load lands; `previewing` is the one the first page waits on when "Show my ballot" comes early. */
let loadSeq = 0;
let previewing: Promise<boolean> | null = null;
let lookingUp: string | null = null; // the ZIP lookZip is loading, so the same ZIP again doesn't start over
export function cancelLoad(): void { loadSeq++; previewing = null; lookingUp = null; }
/* Resolves true once the ballot is open (on the first page or shown), false when it couldn't load
   (the first page then shows why, with "Try again") or a newer load took over.
   `door`: for the first page. The ballot loads for the place line and step 2's counts and isn't
   shown until "Show my ballot". A ballot this device has nothing for takes the first page's choices;
   one it has keeps its own. Reopening a ballot from boot that has nothing yet goes there too.
   `noSetup`: the voter is already on a ballot (an address narrowing "Aurora or Denver" to Aurora).
   `after`: what to do once it's open (an address's districts), on the first try or on "Try again".
   `how`: how the voter got here, counted when the ballot shows (stats.ts "ballot"); a save link counts as
   "shared" by itself. A first-page ballot counts when "Show my ballot" shows it (showBallot). None: it
   isn't a new ballot (an address narrowing the one already open), so nothing is counted.
   `carry`: the ballot an address lookup moved the voter off (Oct 29: a Pine Lawn address on the City of
   St. Louis's ballot). A ballot this device has nothing for takes its picks, ranks and notes for the races
   both share, and its sources, party and "Hide races I've decided"; never its districts or what its address
   settled. One that has its own keeps them. */
type How = Events['ballot']['how'];
/* far: the ballot's bundles come from a city request's preview at that base (openCityPreview), not the live guide. */
type OpenOpts = { share?: ReturnType<typeof parseShareHead>; door?: boolean; noSetup?: boolean; how?: How; carry?: BallotState; far?: string; example?: true; after?: () => void | Promise<void> };
/* What `carry` brings: the picks for races on both ballots, counted the way saved picks are. */
function carryOver(from: BallotState, to: BallotState, ballot: Ballot): number {
  const on = (k: string) => ballot.byId.has(k.split('|')[0]);
  const keep = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => on(k)));
  to.picks = keep(from.picks); to.ranks = keep(from.ranks || {}); to.notes = keep(from.notes); to.auto = keep(from.auto);
  to.noAuto = from.noAuto.filter(on);
  to.sources = from.sources ? [...from.sources] : null; to.party = from.party; to.hideDecided = from.hideDecided;
  return countPicks(to);
}
/* How the ballot on the first page was found, for when "Show my ballot" shows it. */
let doorHow: How = 'zip';
/* How many picks the last `carry` brought, for the line that says why the ballot changed. */
let lastCarried = 0;
/* A ballot shown, counted by its state code only (stats.ts Events: a place can name the ZIP typed). */
function shown(b: Ballot, how: How): void {
  track('ballot', { state: b.st, how });
  tellStep('Saw their ballot');
}
export function openBallot(st: string, placeIds: string[], zip: string, opts: OpenOpts = {}): Promise<boolean> {
  // The example visit saves nothing and holds only its own ballot: any other opens in the guide itself.
  if (isExample() && !opts.example) { leaveExample(placeIds.length > 1 ? '' : placeIds.length ? `?place=${placeIds[0]}` : `?state=${st}`); return Promise.resolve(false); }
  const p = loadBallot(st, placeIds, zip, opts);
  previewing = p;
  return p;
}
async function loadBallot(st: string, ids: string[], zip: string, opts: OpenOpts): Promise<boolean> {
  const seq = ++loadSeq;
  const placeIds = oneElection(ids);
  const files = [stateFile(st, placeIds), ...placeIds.map((id) => `place-${id}.json`)];
  if (S.ballot && S.view === 'ballot') persist(true); // a pick made just now lands on its own ballot
  S.view = 'loading';
  S.loadErr = null;
  S.retry = null;
  if (opts.door) { S.zip = zip; S.zipErr = ''; S.zipChoice = null; S.coverage = null; }
  // Every region, not just the masthead: a ballot that was open (a save link pasted into its tab)
  // leaves with its foot and bar, so the first page's own How row isn't painted beside them (Codex, Oct 21).
  render();
  try {
    await ensureIndex();
    // A source this device asked for and already has (model/adds.ts) is read again from its preview beside the
    // live bundles, so it's back before anything can switch it off (the judge's "reload gap", Oct 28).
    // A city's preview, asked for (opts.far) or because a place on this ballot came from one this visit (Back and
    // "Open my ballot", an address, Try again; the review of #162): the state's bundle comes from there too, since the
    // build may have added to it (its county's results source); all or nothing, like any preview read.
    const base = opts.far || farBase(placeIds);
    const held = base ? null : heldRead(st, placeIds);
    const far = base ? await bundlesAt(base, st, placeIds, 10_000) : null;
    if (base && !far) throw new Error('the preview didn’t answer');
    const [sb, ...pbs] = far || await orCopy(Promise.all([getJSON<StateBundle>(stateFile(st, placeIds)), ...placeIds.map((id) => getJSON<PlaceBundle>(`place-${id}.json`))]), files);
    if (seq !== loadSeq) return false;
    S.preview = base ? { base, ids: placeIds, zip } : null;
    const found = held ? heldFound(await held, sb, pbs) : null;
    if (seq !== loadSeq) return false;
    const ballot = build(sb, pbs, found);
    S.ballot = ballot;
    forgetUndo();
    const existing = S.tryMode ? null : savedBallot(ballot.key);
    const { gone, reopened } = existing ? settleSaved(ballot, existing) : { gone: [], reopened: 0 };
    S.b = existing || emptyBallotState(zip);
    const carried = !existing && opts.carry ? carryOver(opts.carry, S.b, ballot) : 0;
    // Who the voter isn't (S.b.away) is about one ZIP's places: another ZIP starts over.
    if (zip && S.b.zip !== zip) S.b.away = [];
    if (zip) S.b.zip = zip;
    // Back on the first page after a reload, the saved line's count, now by the bar's rule.
    if (S.doorSaved && S.doorSaved.key === ballot.key && !opts.share) {
      S.doorSaved = { ...S.doorSaved, n: decisionItems().filter((x) => x.done).length };
    }
    S.pending = null;
    if (gone.length && !opts.share) toast(`${andList(gone)} ${gone.length === 1 ? 'is' : 'are'} off the ballot now, so we cleared ${gone.length === 1 ? 'that pick' : 'those picks'}.`);
    else if (reopened && !opts.share) toast(`${reopened === 1 ? 'A race you marked is' : `${reopened} races you marked are`} ranked choice now. Rank your picks there again.`);
    if (opts.share && !S.tryMode) {
      const { state, dropped } = decodeShare(ballot, opts.share);
      state.setupDone = true; // a ballot that came from a link never asks step 2, even after a reload
      // "Hide races I've decided" and the sections you folded aren't in the link: a link opened on
      // this device keeps this device's.
      state.hideDecided = !!existing && existing.hideDecided;
      state.secs = existing ? existing.secs : noSections();
      normalizeRanks(ballot, state);
      const n = countPicks(state);
      const m = existing ? countPicks(existing) : 0;
      const same = existing && JSON.stringify(existing.picks) === JSON.stringify(state.picks) && JSON.stringify(existing.notes) === JSON.stringify(state.notes)
        && JSON.stringify(existing.ranks) === JSON.stringify(state.ranks);
      if (existing && m > 0 && !same) {
        S.pending = { kind: 'restore', key: ballot.key, incoming: state, summary: `This link has ${n} ${n === 1 ? 'pick' : 'picks'}. This device already has ${m} saved for this ballot. Which do you want to keep?` };
      } else if (!existing || m === 0) {
        // A device that had nothing here: show the picks, and say plainly where they came from.
        S.b = state;
        const where = ballot.places.length ? ballot.places.map((p) => p.label.replace(/\s*\(.*\)$/, '')).join(' or ') : ballot.stateName;
        if (n) S.pending = { kind: 'shared', key: ballot.key, incoming: state, summary: `This link brought ${n} ${n === 1 ? 'pick' : 'picks'} for ${where}${dropped ? ` (${dropped} couldn’t be matched to today’s data)` : ''}. If a friend shared them, use them as a start or start fresh.` };
        else toast('Opened the ballot from your link.');
      } else {
        S.b = state;
        toast(`Restored ${n} ${n === 1 ? 'pick' : 'picks'} from your link.${dropped ? ` ${dropped} couldn’t be matched to today’s data.` : ''}`);
      }
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
    }
    const as = scenario();
    if (as) applyScenario(as);
    const door = !opts.share && !opts.noSetup && (!!opts.door || (!as && needsSetup(existing)));
    if (door && !as && needsSetup(existing)) applyDoor(ballot);
    else if (door) doorFromBallot(ballot);
    if (door) S.zip = zip;
    S.view = door ? 'setup' : 'ballot';
    S.zipChoice = null;
    S.coverage = null;
    resetUI();
    localize(ballot, S.b.zip, null); // a place across county lines: its county's where-to-vote links, when the ZIP names one
    if (!door) S.b.setupDone = true; // a ballot this device has shown never goes back to the first page on its own
    render();
    persist(true); // saves nothing on the first page
    viewed();
    if (door) doorHow = opts.how || 'zip';
    else if (opts.share || opts.how) shown(ballot, opts.share ? 'shared' : opts.how!);
    if (opts.share) track('share', { act: 'opened' });
    if (!door) switchOnNow();
    const spot = takeSpot(ballot.key);
    if (!door) toSpot(opts.how === 'returning' && !opts.share ? spot : null);
    if (S.pending) $('[data-fk="restore-yes"]')?.focus();
    watchAdds('load');
    lastCarried = carried;
    // What the caller does next (an address's districts) can't turn a loaded ballot into a load error.
    if (opts.after) { try { await opts.after(); } catch (e) { console.error(e); } }
    return true;
  } catch (e) {
    if (seq !== loadSeq) return false;
    // The copy saved on this device may have it, or, on a page from that copy, the network may (src/offline.ts).
    if (!opts.far && !opts.carry && await otherWay(['index.json', ...files], { st, places: placeIds, zip, door: !!opts.door })) return false;
    if (seq !== loadSeq) return false;
    console.warn('Could not load ballot', e);
    S.view = 'start';
    S.ballot = null;
    // "Try again" opens the same ballot, and the ZIP box holds its ZIP meanwhile.
    if (zip) S.zip = zip;
    S.loadErr = notSaved() || 'We couldn’t load that ballot. Check your connection.';
    S.retry = () => { void openBallot(st, placeIds, zip, opts); };
    render();
    viewed(); // back on the first page, counted like any other screen
    return false;
  }
}

/* ---------- the first page: steps 1 and 2 together ---------- */
/* What a complete ZIP finds, as soon as it's typed: its ballot, loaded for the place line and
   step 2's counts (from the cache when it's been opened before); the place question when it covers
   several places; or why not (an unknown ZIP, one we don't cover). Nothing is shown or saved. */
/* A ZIP that found its ballot: on a touch screen the number pad drops, so step 2 and "Show my ballot"
   come into view (UX walk, Oct 20). Focus moves to step 2's heading rather than nowhere, so a screen
   reader goes on from there. A keyboard keeps its place in the ZIP box. */
function dropKeypad(): void {
  const z = document.activeElement as HTMLElement | null;
  if (!z || z.id !== 'zip' || !window.matchMedia('(pointer: coarse)').matches) return;
  const h = document.getElementById('su-h');
  if (h) h.focus({ preventScroll: true }); else z.blur();
}
export async function lookZip(v: string): Promise<void> {
  if (S.view === 'setup' && S.ballot && S.b.zip === v) return; // already showing this ZIP's place
  if ((S.zipChoice && S.zipChoice.zip === v) || (S.coverage && S.coverage.zip === v)) return;
  if (S.view === 'loading' && lookingUp === v) return;
  cancelLoad();
  const mine = loadSeq;
  lookingUp = v;
  chooserGeo = null;
  S.view = 'start'; S.ballot = null;
  S.zip = v; S.zipErr = ''; S.zipChoice = null; S.picked = null; S.coverage = null; S.loadErr = null; S.retry = null;
  let idx: Index;
  try { await ensureIndex(); idx = lookup(); } catch {
    S.loadErr = 'We couldn’t reach the guide’s data. Check your connection.';
    S.retry = () => { void lookZip(v); };
    render(['mast']); return;
  }
  if (S.zip !== v || (framed && mine !== loadSeq)) return; // typed on, or gone back to a ballot, meanwhile
  // One place opens; several ask which. So does one place whose ZIP also reaches a town the guide doesn't
  // cover (zip_outside: 63120 is the City of St. Louis and Pine Lawn), where the other answer is the state's.
  const { ids: places, sure } = zipPlaces(idx, v);
  if (sure) { if (await openBallot(idx.places[places[0]].state, places, v, { door: true, how: 'zip' })) dropKeypad(); return; }
  if (places.length) { S.zipChoice = { zip: v, placeIds: places }; S.ui.addrOpen = false; render(['mast']); return; }
  const st = zipState(v);
  if (st && idx.states[st]) { if (await openBallot(st, [], v, { door: true, how: 'zip' })) dropKeypad(); return; }
  if (!st) { S.zipErr = 'We couldn’t find that ZIP. Check the digits and try again.'; render(['mast']); return; }
  S.coverage = { kind: 'not_covered', state: st, zip: v };
  render(['mast']);
}
/* The ZIP box changed. Five digits look the ZIP up; anything less takes back what the last ZIP
   found (its place, its counts, a message about it), so the page never names a place for a ZIP
   that isn't in the box. */
export function zipTyped(v: string): void {
  if (v.length === 5) { tellStep('Gave a ZIP'); void lookZip(v); return; }
  if (S.view === 'start' && !S.zipChoice && !S.coverage && !S.zipErr && !S.loadErr) return;
  cancelLoad();
  chooserGeo = null;
  S.view = 'start'; S.ballot = null;
  S.zipErr = ''; S.zipChoice = null; S.picked = null; S.coverage = null; S.loadErr = null; S.retry = null;
  render(['mast']);
}
/* After a place is picked on the first page (the place question, the list of cities, an address):
   the place line comes into view and focus moves on to step 2. */
function doorFocus(): void {
  if (S.view !== 'setup') return;
  const line = $('.door-place');
  if (line && line.getBoundingClientRect().top < topEdge()) line.scrollIntoView({ block: 'start' });
  $('[data-fk="su-h"]')?.focus({ preventScroll: true });
}
/* "Show my ballot", and Enter in the ZIP box. With the ballot found: one batch of fills (the
   party's candidates, then where your sources agree), so one Undo takes it all back; the "Hide
   races I've decided" filter when something is left; then the ballot, saved for the first time,
   with the first page one Back away. Before that, it finishes what the ZIP box started: waits for a
   load, looks up a complete ZIP, or says what's missing. */
/* What the head's "N filled in" line says the fill drew on: "from your sources", or each part with a
   party ("6 from the Democratic Party, 17 from your sources"). */
export function fillWhy(plan: ReturnType<typeof planSetup>): string {
  const p = plan.party ? plan.party.fills.length : 0;
  const a = plan.agree.fills.length;
  return p ? `: ${[`${p} from the ${S.b.party} Party`, a ? `${a} from your sources` : ''].filter(Boolean).join(', ')}` : ' from your sources';
}
export async function showBallot(): Promise<{ n: number; plan: ReturnType<typeof planSetup> } | null> {
  if (S.view === 'ballot') return null;
  if (S.view === 'start' && !S.zipChoice && !S.coverage && !S.retry) {
    if (!/^\d{5}$/.test(S.zip)) { S.zipErr = 'Enter all 5 digits, like 80205.'; render(['mast']); $('#zip')?.focus(); return null; }
    await lookZip(S.zip);
  }
  if (S.view === 'loading' && previewing) await previewing;
  if (S.view !== 'setup' || !S.ballot) {
    // The place question still needs an answer, or the ZIP box has something to fix.
    const first = S.zipChoice ? $('.choose [data-act="choose-place"]') : null;
    if (first) first.focus(); else if (S.retry) $('[data-fk="retry"]')?.focus(); else $('#zip')?.focus();
    return null;
  }
  const plan = doorFills() ? planSetup(S.b.party) : null;
  const n = plan && plan.fills.length ? applyFills(plan.fills) : 0;
  // A fill runs once: back on the first page later, the switch is off, so it can't refill races
  // you've since cleared. A new ZIP's ballot starts with it on again.
  if (plan) { S.door.fill = false; S.door.fillSet = false; }
  // Saved with the ballot, so a reload, a save link or a later visit on this device keeps it.
  S.b.hideDecided = S.door.only && !scenario();
  S.ui.row = null; S.ui.keep = null;
  S.ui.bulk = n ? String(n) : null;
  S.ui.takeWas = null; // a new batch: its Undo is about its own picks only
  S.ui.bulkWhy = n && plan ? fillWhy(plan) : null;
  // What the fill filled shows on this first look, even a section it finished (UX walk, Oct 20:
  // finished sections arrived folded, so the friend never saw the picks they agreed to). Under
  // "Hide races I've decided" the filter does what you asked.
  if (n && plan && !S.b.hideDecided) for (const f of plan.fills) { const it = S.ballot!.byId.get(f.id); if (it) S.ui.unfolded.add(sectionOf(it)); }
  S.b.setupDone = true;
  S.view = 'ballot';
  leftDoor();
  render();
  persist(true);
  shown(S.ballot!, doorHow);
  switchOnNow();
  window.scrollTo(0, 0);
  // The page the reader was on is gone, so a screen reader starts at this one's name.
  $('[data-fk="place"]')?.focus({ preventScroll: true });
  return plan && n ? { n, plan } : null;
}
/* A "Your source is in" reply links to ?on=<id> (main.ts boot): once a ballot that has that source shows, it is
   switched on and a toast says so, the same as its switch in the sources sheet (so it is saved, and in the save link,
   as that switch would be). A ballot without it leaves the ask for the next ballot this visit; a "try as" scenario
   never takes it.
   While a restore or shared-picks prompt is open it waits, and each of the prompt's answers runs it (actions.ts),
   with that answer's own words first in the toast. Returns whether it switched one on. */
export function switchOnNow(lead = ''): boolean {
  const id = S.switchOn;
  const b = S.ballot;
  if (!id || !b || S.view !== 'ballot' || S.tryMode || S.pending) return false;
  const e = b.eById.get(id);
  if (!e) return false;
  S.switchOn = null;
  if (!chosenIds().includes(id)) { setSources(b, [...chosenIds(), id]); persist(true); render(); }
  // A source you asked for, here before it's in the guide for everyone (model/adds.ts), says so.
  toast(`${lead ? `${lead} ` : ''}${e.preview ? ADD_COPY.onEarly(e.short || e.name) : `${e.short || e.name} is on. Its picks show beside your races.`}`);
  return true;
}

/* ---------- a source you asked for, on your ballot once it's ready (Oct 28) ----------
   model/adds.ts has the store, the checks and the why. Here: the form script's status, read every 20 seconds
   while a request is waiting and the tab is visible, for 30 minutes from the send, and once more at each ballot
   load and each time the tab comes back; the branch's preview read once the status says ready; and the swap
   that puts the new source on the ballot in place. The swap never calls resetUI or loadBallot: your picks, ranks,
   notes and districts (S.b) and the open row, folds and Undo (S.ui) stay as they are. It rebuilds from the same
   live bundles, checks the ballot and its load are the ones it read for, brings rankings in line, and paints
   inside anchored(), so what you're looking at stays put. It waits while a sheet, Full details, a restore
   prompt, a row's beat, the address form or a lookup's late maps (applyGeo's still() compares S.ballot), a
   field you're typing in, or an Undo toast is up. */
export const STATUS_URL = 'https://script.google.com/macros/s/AKfycbwrtOS4YWpooN9_sapbs98g1m-AvyK_-XtLVCHavDysAuRkK9O-ojmP1v9Zj_-12RLlag/exec';
/* The request's branch preview on Vercel, built about 15 seconds after the pipeline pushes src-<code>. */
export const previewHost = (code: string): string => `https://voting-guide-git-src-${code}-kevinhg.vercel.app`;
/* What each ballot was built from: the live bundles as they came, and the sources requests added. */
const built = new WeakMap<Ballot, { sb: StateBundle; pbs: PlaceBundle[]; found: Found | null }>();
function build(sb: StateBundle, pbs: PlaceBundle[], found: Found | null): Ballot {
  const b = buildBallot(withFound(sb, found), pbs);
  built.set(b, { sb, pbs, found });
  return b;
}
/* Another site's JSON (the status, a preview), or ours fresh: no cookies, no referrer, never the browser's cache. */
async function farJSON(url: string, ms: number): Promise<unknown> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { window.clearTimeout(timer); }
}
/* One ballot's bundles from a host (a preview, or this site fresh), all or nothing: a source's local rows are in
   the place bundle, so half a read could show it with half its picks. */
async function bundlesAt(base: string, st: string, placeIds: string[], ms: number): Promise<[StateBundle, ...PlaceBundle[]] | null> {
  try {
    const all = await Promise.all([farJSON(`${base}data/${stateFile(st, placeIds)}`, ms), ...placeIds.map((id) => farJSON(`${base}data/place-${id}.json`, ms))]);
    const [sb, ...pbs] = all as [StateBundle, ...PlaceBundle[]];
    if (!sb || sb.state !== st || pbs.some((p, i) => !p || p.id !== placeIds[i])) return null;
    return [sb, ...pbs];
  } catch { return null; }
}
const placesKnown = (): Set<string> => new Set(Object.keys(S.index ? S.index.places : {}));
/* At a load: the requests whose sources this device took in, read from their previews while the live bundles
   load (2.5 seconds at most, so a slow preview never holds up the ballot; the watcher reads it again after). */
type HeldRead = { a: Add; got: [StateBundle, ...PlaceBundle[]] | null }[];
function heldRead(st: string, placeIds: string[]): Promise<HeldRead> | null {
  const held = S.tryMode ? [] : readAdds().filter((a) => a.ids);
  return held.length ? Promise.all(held.map(async (a) => ({ a, got: await bundlesAt(`${previewHost(a.code)}/`, st, placeIds, 2500) }))) : null;
}
/* What those reads bring to this ballot. A request whose sources the live bundles now have is merged: it's let go.
   A read that came back counts as read for this ballot this visit. */
function heldFound(reads: HeldRead, sb: StateBundle, pbs: PlaceBundle[]): Found | null {
  const live = idsIn([sb, ...pbs]);
  const plain = buildBallot(sb, pbs);
  let found: Found | null = null;
  for (const { a, got } of reads) {
    if (a.ids!.every((id) => live.has(id))) { forgetAdd(a.code); continue; }
    if (!got) continue;
    const f = pickNew(got, live, plain.byId, plain.order, placesKnown(), a.ids!);
    // Read and not here (a source for another ballot): not read again this visit. Found, the ballot shows it, which
    // is what the watcher checks; a later load of this ballot whose read times out reads it again.
    if (f.endorsers.length) found = mergeFound(found, f); else readHere.add(`${a.code}|${plain.key}`);
  }
  return found;
}

/* `${code}|${ballot key}`: that request's preview, read in full for that ballot this visit and found to have nothing
   for it. A source it did have shows on the ballot, and that's what the checks look at (a newer load of the same
   ballot that missed it reads again). */
const readHere = new Set<string>();
/* Each request's held preview reads that failed this visit, by code: three, and it stops trying until a load. */
const heldMisses = new Map<string, number>();
/* The 20-second checks a request gets past its first 30 minutes this visit (a ready preview that won't answer, a
   live build that hasn't landed): fifteen, five minutes' worth, then only a load or the tab coming back. */
const lateTicks = new Map<string, number>();
const LATE_MAX = 15;
/* A swap waiting for a free moment: its ballot and load, and either a preview's sources (`found`) or this ballot's
   live bundles read fresh (`fresh`), with what to say once it lands. */
interface Fold { key: string; seq: number; code: string; found?: Found; again?: true; fresh?: [StateBundle, ...PlaceBundle[]]; status?: AddStatus }
let folds: Fold[] = [];
let addsTimer: number | undefined;
let foldTimer: number | undefined;
let checking = false;
let checkAgain: Why | null = null;
type Why = 'load' | 'tick' | 'back' | 'sent';
/* Start a check now. `tick`: the 20-second check, only for requests in their first 30 minutes; any other reason
   checks every request this device is waiting on once. */
export function watchAdds(why: Why = 'tick'): void {
  if (S.tryMode) return;
  window.clearTimeout(addsTimer);
  addsTimer = undefined;
  if (checking) { checkAgain = checkAgain && checkAgain !== 'tick' ? checkAgain : why; return; }
  void checkAdds(why);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) watchAdds('back'); else window.clearTimeout(addsTimer); });
/* A ballot loaded: shown, or on the first page waiting for "Show my ballot" (a preview read then is ready the moment
   it shows). */
const openBallotNow = (): Ballot | null => (S.ballot && (S.view === 'ballot' || S.view === 'setup') ? S.ballot : null);
const pendingFor = (code: string, key: string): boolean => folds.some((f) => f.code === code && f.key === key);
async function checkAdds(why: Why): Promise<void> {
  checking = true;
  try {
    const now = Date.now();
    for (const a of readAdds(now)) {
      const b = openBallotNow();
      if (a.ids) { if (b && why !== 'sent') await rereadHeld(a, b); continue; }
      if (why === 'tick') {
        if (!ticking(a, now, b)) continue;
        if (!a.ids && now - a.at >= WATCH_MS) lateTicks.set(a.code, (lateTicks.get(a.code) || 0) + 1);
      }
      let st: AddStatus | null = null;
      try { st = readStatus(await farJSON(`${STATUS_URL}?status=${a.code}`, 10_000)); } catch { /* no answer: try next time */ }
      if (!st || !st.state) continue;
      statusOf.set(a.code, st);
      if (a.st !== st.state) updateAdd(a.code, { st: st.state });
      if (!b) continue;
      if (st.state === 'ready') await readPreview(a, st, b);
      else if (st.state === 'live') await readLive(a, st, b);
    }
  } finally {
    checking = false;
    paintAdds();
    tryFolds();
    const again = checkAgain;
    checkAgain = null;
    if (again) watchAdds(again); else nextCheck();
  }
}
/* Ready: the preview's bundles for this ballot, and of the sources in them the live data lacks, the one this request
   became: the id the status names, or with none, the one matching what was typed (Codex, Oct 28: a branch can carry
   another new source, one since taken out of the guide, and that one must never come along). None (a source the
   guide already has, with new picks; one for another ballot) waits for "live". */
async function readPreview(a: Add, st: AddStatus, b: Ballot): Promise<void> {
  const k = `${a.code}|${b.key}`;
  const was = built.get(b);
  if (readHere.has(k) || pendingFor(a.code, b.key) || !was) return;
  const seq = loadSeq;
  const got = await bundlesAt(`${previewHost(a.code)}/`, b.st, b.places.map((p) => p.id), 15_000);
  if (!got || S.ballot !== b || seq !== loadSeq) return;
  // A source another request already brought counts as here, so it isn't taken twice.
  const live = new Set([...idsIn([was.sb, ...was.pbs]), ...(was.found ? was.found.endorsers.map((e) => e.id) : [])]);
  const plain = buildBallot(was.sb, was.pbs);
  const all = pickNew(got, live, plain.byId, plain.order, placesKnown());
  const mine = st.id ? all.endorsers.find((e) => e.id === st.id) : typedSource(a.name, all.endorsers);
  const found = mine ? pickNew(got, live, plain.byId, plain.order, placesKnown(), [mine.id]) : null;
  if (!found || !found.endorsers.length) { readHere.add(k); return; }
  folds.push({ key: b.key, seq, code: a.code, found });
}
/* A request whose sources this device took in, on a ballot that doesn't show them yet (the read at the load
   timed out): read its preview again, three times at most this visit. */
async function rereadHeld(a: Add, b: Ballot): Promise<void> {
  const k = `${a.code}|${b.key}`;
  if (readHere.has(k) || pendingFor(a.code, b.key) || a.ids!.every((id) => b.eById.has(id)) || (heldMisses.get(a.code) || 0) >= 3) return;
  const was = built.get(b);
  if (!was) return;
  const seq = loadSeq;
  const got = await bundlesAt(`${previewHost(a.code)}/`, b.st, b.places.map((p) => p.id), 15_000);
  if (S.ballot !== b || seq !== loadSeq) return;
  if (!got) { heldMisses.set(a.code, (heldMisses.get(a.code) || 0) + 1); return; }
  const plain = buildBallot(was.sb, was.pbs);
  const found = pickNew(got, idsIn([was.sb, ...was.pbs]), plain.byId, plain.order, placesKnown(), a.ids!);
  if (!found.endorsers.length) { readHere.add(k); return; }
  // Back as it was: already switched on (or off) by you, so it comes back quietly.
  folds.push({ key: b.key, seq, code: a.code, found, again: true });
}
/* Live, and this device never took the source in (it was away while the request ran, or the guide already had
   the source and this brought new picks). "Live" is written only once the pipeline has seen the source in
   production's own bundle (vg-source.mjs), so production has it: if production's index is a newer build than
   this page's, this ballot's live bundles are read fresh and swapped in; if it's the same build, this page has it
   already. Either way the request is settled on what the ballot then shows. */
async function readLive(a: Add, st: AddStatus, b: Ballot): Promise<void> {
  if (KEPT || pendingFor(a.code, b.key) || !S.index) return; // a page from the offline copy stays on its own release
  const seq = loadSeq;
  let idx: Index | null = null;
  try { idx = await farJSON(`${BASE}data/index.json`, 10_000) as Index; } catch { return; }
  if (!idx || typeof idx.generated !== 'string' || S.ballot !== b || seq !== loadSeq) return;
  if (idx.generated === S.index.generated) { folds.push({ key: b.key, seq, code: a.code, status: st }); return; }
  const got = await bundlesAt(BASE, b.st, b.places.map((p) => p.id), 15_000);
  if (!got || S.ballot !== b || seq !== loadSeq) return;
  // The rest of this visit reads the new build: its index, and these bundles, in place of the ones cached.
  cache.clear();
  cache.set('index.json', Promise.resolve(idx));
  cache.set(stateFile(b.st, b.places.map((p) => p.id)), Promise.resolve(got[0]));
  b.places.forEach((p, i) => cache.set(`place-${p.id}.json`, Promise.resolve(got[i + 1])));
  S.index = withLater(idx);
  folds.push({ key: b.key, seq, code: a.code, fresh: got, status: st });
}
/* What the 20-second check looks at: a request in its first 30 minutes that hasn't finished (blocked, not a
   source, failed); one that's ready or live until this page has settled it, however old (Kevin's own look can
   take hours); and one whose source this device holds, until its preview is read for this ballot. */
function ticking(a: Add, now: number, b: Ballot | null): boolean {
  if (a.ids) return !!b && !readHere.has(`${a.code}|${b.key}`) && !a.ids.every((id) => b.eById.has(id)) && (heldMisses.get(a.code) || 0) < 3;
  if (settled(a)) return false;
  if (now - a.at < WATCH_MS) return true;
  if ((lateTicks.get(a.code) || 0) >= LATE_MAX) return false;
  return a.st === 'live' || (a.st === 'ready' && !!b && !readHere.has(`${a.code}|${b.key}`));
}
/* Due while anything is ticking; never while the tab is hidden. */
function nextCheck(): void {
  window.clearTimeout(addsTimer);
  addsTimer = undefined;
  if (S.tryMode || document.hidden) return;
  const now = Date.now();
  const b = openBallotNow();
  if (readAdds(now).some((a) => ticking(a, now, b))) addsTimer = window.setTimeout(() => watchAdds('tick'), POLL_MS);
}
/* The banner, repainted only when what it says changed, so a screen reader hears it once. */
let addsSaid = '';
function paintAdds(): void {
  const h = addsHTML();
  if (h === addsSaid) return;
  addsSaid = h;
  if (S.view === 'ballot' && S.ballot && S.ui.view === 'ballot') anchored(() => render(['restore']));
}
/* Not now: something is open or moving that a repaint of the ballot would disturb. On the first page it waits
   for "Show my ballot", so the source goes on, and says so, where you'll see it. */
function foldWaits(): boolean {
  const u = S.ui;
  if (document.hidden || S.view !== 'ballot' || S.pending || u.sheet || u.reader || u.beat || u.addrOpen || u.addrBusy || u.addrMapsPending || u.addrWhich) return true;
  const f = document.activeElement as HTMLElement | null;
  if (f && f.matches('input, textarea, select, [contenteditable="true"]')) return true;
  return !!document.querySelector('.toast.show [data-act]'); // an Undo toast, which a new toast would cut short
}
/* The swaps waiting, for this ballot and this load, in one rebuild; then the source goes on and a toast says so.
   Swaps for a ballot that's gone, or a load that was replaced, are dropped (the next check reads again). */
function tryFolds(): void {
  window.clearTimeout(foldTimer);
  foldTimer = undefined;
  // Swaps for a ballot that's gone, a load that was replaced, or a request that expired go first.
  const b = openBallotNow();
  const open = new Set(readAdds().map((a) => a.code));
  folds = folds.filter((f) => b && f.key === b.key && f.seq === loadSeq && open.has(f.code));
  if (!folds.length) return;
  // Hidden, the next check when the tab comes back runs this again; otherwise once a second until it can.
  if (foldWaits()) { if (!document.hidden) foldTimer = window.setTimeout(tryFolds, 1000); return; }
  const was = b && built.get(b);
  const now = folds;
  folds = [];
  if (!b || !was) return;
  let { sb, pbs, found } = was;
  for (const f of now) {
    if (f.fresh) [sb, ...pbs] = f.fresh;
    if (f.found) found = mergeFound(found, f.found);
  }
  // A source the live bundles have now comes from them, never from an older preview (Codex, Oct 28).
  found = withoutIds(found, idsIn([sb, ...pbs]));
  const nb = now.some((f) => f.found || f.fresh) ? build(sb, pbs, found) : b;
  const said: string[] = [];
  const turnOn: string[] = [];
  anchored(() => {
    if (nb !== b) { normalizeRanks(nb, S.b); localize(nb, S.b.zip, S.ui.addrCounty); S.ballot = nb; }
    for (const f of now) {
      if (f.found) {
        if (f.again) continue;
        updateAdd(f.code, { ids: f.found.endorsers.map((e) => e.id), st: 'ready' });
        // The first source a request became goes on, as its switch in the sources sheet would.
        turnOn.push(f.found.endorsers[0].id);
      } else if (f.status) {
        const r = settleLive(f, nb);
        if (r.on) turnOn.push(r.on); else if (r.say) said.push(r.say);
      }
    }
    // Every request's source goes on; the toast names the last (switchOnNow).
    const more = turnOn.slice(0, -1).filter((id) => !chosenIds().includes(id));
    if (more.length) setSources(nb, [...chosenIds(), ...more]);
    if (turnOn.length) S.switchOn = turnOn[turnOn.length - 1];
    render();
    if (S.switchOn) switchOnNow();
  });
  persist();
  const line = said.pop();
  if (line && !turnOn.length && S.view === 'ballot') toast(line);
}
/* A live request, settled on the ballot as it is now. Its source is the one matching what was typed (model/adds.ts
   typedSource; the status's own words never pick it): it goes on, or, already on, says its new picks are in.
   With none matching, it says the source is in the guide. Settled, it's let go. */
function settleLive(f: Fold, b: Ballot): { on?: string; say?: string } {
  const st = f.status!;
  const a = readAdds().find((x) => x.code === f.code);
  if (!a) return {};
  const e = typedSource(a.name, b.endorsers, st.id);
  forgetAdd(f.code);
  if (!e) return { say: ADD_COPY.elsewhere(addName(a, st)) };
  if (chosenIds().includes(e.id)) return { say: ADD_COPY.newPicks(e.short || e.name) };
  return { on: e.id };
}

/* ---------- a city request, while it's built and checked (Dec 21; model/coverage.ts cityPreviewId) ----------
   A statewide ballot whose ZIP this device asked a city for, with the request's code: its status from the form
   script, each time the ballot comes to show (viewed) and when the tab comes back (a build takes hours, so nothing
   polls), at most once a minute. The coverage card says what it reads (views/coverage.ts). */
let cityRead = { code: '', at: 0 };
const cityAsked = (): { code: string; zip: string; st: string } | null => {
  const b = S.ballot;
  if (S.tryMode || S.view !== 'ballot' || !b || b.places.length || !S.index || !/^\d{5}$/.test(S.b.zip)) return null;
  const c = covOf();
  return c && c.state === 'asked' && c.code ? { code: c.code, zip: c.zip, st: b.st } : null;
};
export function checkCity(): void {
  const a = cityAsked();
  if (!a) return;
  if (S.cityStatus && S.cityStatus.code !== a.code) S.cityStatus = null;
  if (cityRead.code === a.code && Date.now() - cityRead.at < 60_000) return;
  cityRead = { code: a.code, at: Date.now() };
  void (async () => {
    let st: AddStatus | null = null;
    try { st = readStatus(await farJSON(`${STATUS_URL}?status=${a.code}`, 10_000)); } catch { /* no answer: next load */ }
    if (!st || !st.state) return;
    const was = JSON.stringify(S.cityStatus);
    S.cityStatus = { code: a.code, zip: a.zip, state: st.state, id: cityPreviewId(st.id, a.zip), name: st.name };
    const now = cityAsked();
    if (JSON.stringify(S.cityStatus) !== was && now && now.code === a.code && S.ui.view === 'ballot') anchored(() => render(['restore']));
  })();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkCity(); });
/* "Open my city's ballot" while it's checked: the preview's index names the ZIP's places; they join this visit's
   index (never its ZIP list, so typing the ZIP still opens what everyone sees), their maps come from the preview,
   and the ballot opens from there with the statewide picks carried over. Saved like any ballot, so the picks are
   there when it reaches everyone; a reload opens the statewide races, where the card offers it again. */
export async function openCityPreview(): Promise<boolean> {
  const a = cityAsked();
  const cs = S.cityStatus;
  if (!a || !cs || cs.code !== a.code || cs.state !== 'ready' || !cs.id) return false;
  const base = cityPreviewBase(cs.id);
  let ids: string[] = [];
  let idx: Index | null = null;
  try {
    idx = await farJSON(`${base}data/index.json`, 10_000) as Index;
    const raw = idx && idx.zips && Array.isArray(idx.zips[a.zip]) ? idx.zips[a.zip] : [];
    // Only the places the live guide doesn't have, and none the voter said they aren't in (the review of #162): a
    // live place on the same ZIP is already one tap away, and a ballot of preview places alone reopens from there.
    const away = Array.isArray(S.b.away) ? S.b.away : [];
    ids = raw.filter((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,79}$/.test(id) && !!idx!.places?.[id] && idx!.places[id].state === a.st
      && (!S.index!.places[id] || !!S.index!.places[id].preview) && !away.includes(id)).sort();
  } catch { /* checked below */ }
  if (!idx || !ids.length || cityAsked()?.code !== a.code) { toast('Your city’s ballot didn’t open. Try again in a few minutes.'); return false; }
  for (const id of ids) {
    if (S.index!.places[id]) continue;
    // A new index, never a change to this one: lookupIndex keeps what it made of an index and hands it back.
    S.index = { ...S.index!, places: { ...S.index!.places, [id]: { ...idx.places[id], preview: true } } };
    farPlaces.set(id, base);
    for (const f of idx.places[id].maps || []) if (typeof f === 'string' && /^map-[a-z0-9._-]+$/.test(f)) farFiles.set(f, base);
  }
  const ok = await openBallot(a.st, ids, a.zip, { far: base, carry: S.b, noSetup: true });
  if (!ok) toast('Your city’s ballot didn’t open. Try again in a few minutes.');
  return ok;
}
/* It's in the guide for everyone now: read the index again, then open the ZIP the way the first page would. */
export async function openCityLive(): Promise<void> {
  const a = cityAsked();
  if (!a) return;
  // The new index first, swapped in only once it's here (a failed read leaves this visit's as it was), and the
  // state's bundle read again, since the city's merge may have added to it (the review of #162).
  let fresh: Index;
  try { fresh = await farJSON(`${BASE}data/index.json`, 10_000) as Index; } catch { toast('We couldn’t reach the guide’s data. Check your connection.'); return; }
  if (!fresh || !fresh.places || !fresh.zips) { toast('We couldn’t reach the guide’s data. Check your connection.'); return; }
  S.index = withLater(fresh);
  cache.set('index.json', Promise.resolve(fresh));
  // A place opened from its preview earlier this visit now loads from the guide itself.
  for (const id of Object.keys(fresh.places)) { if (farPlaces.delete(id)) for (const f of fresh.places[id].maps || []) farFiles.delete(f); }
  cache.delete(`state-${a.st}.json`);
  const { ids, sure } = zipPlaces(lookup(), a.zip);
  if (sure && S.index.places[ids[0]].state === a.st) await openBallot(a.st, ids, a.zip, { carry: S.b, how: 'zip' });
  else toDoor(); // several places, or one that shares the ZIP with a town outside: the first page asks which
}

/* "Welcome back. You've decided 12 of 43.": a returning visitor's started ballot, reopened from this
   device (boot's last ballot, never a link or "try as"), with something decided and something left.
   Once per visit, above the plan, until any tap (main.ts). */
export function offerResume(): void {
  if (S.view !== 'ballot' || S.pending || S.tryMode) return;
  const items = decisionItems();
  const done = items.filter((i) => i.done).length;
  if (!done || done === items.length) return;
  S.ui.resume = true;
  // Partway down after a reload, the note goes in above you and what you're reading stays put.
  if (window.scrollY > 0) anchored(() => render(['restore'])); else render(['restore']);
}
export function dismissResume(): void {
  if (!S.ui.resume) return;
  S.ui.resume = false;
  anchored(() => render(['restore']));
}

/* ---------- address lookup ----------
   The address goes only to the Census geocoder and is never stored. Picking a place from the
   result lives in geo.ts (placeFromGeo, settleAddress), where the state must match before
   anything else. Three places ask: the first page before any ZIP, the place question, a ballot. */
/* A place picked on the place question. If an address brought the question up, its districts
   come along. `how`: "list" from the shelf's list of cities; otherwise the ZIP or address that asked.
   No places: the state's ballot, from a ZIP that also reaches a town the guide doesn't cover (`st0` names
   the state). `away`: the places the voter said they're not in ("Pine Lawn, in St. Louis County"), kept
   with that ballot so it never offers one as their city; "I'm not sure" leaves it empty. */
export async function openChosen(ids: string[], zip: string, how?: How, st0?: string, away: string[] = []): Promise<boolean> {
  const g = chooserGeo && chooserGeo.zip === zip ? chooserGeo.r : null;
  chooserGeo = null;
  const st = st0 || S.index!.places[ids[0]].state;
  const asked = S.zipChoice && S.zipChoice.zip === zip ? S.zipChoice : null;
  const after = async (): Promise<void> => {
    if (!ids.length) S.b.away = away;
    if (g && g.state === st) await applyGeo(g);
  };
  if (!await openBallot(st, ids, zip, { door: true, how: how || (g ? 'address' : 'zip'), after })) return false;
  S.picked = asked;
  if (asked) render(['mast']);
  doorFocus();
  return true;
}
/* "Change" on a place picked from the place question: ask it again. */
export function rechoose(): void {
  const p = S.picked;
  if (!p) return;
  cancelLoad();
  S.view = 'start'; S.ballot = null; S.picked = null;
  S.zip = p.zip; S.zipChoice = p;
  render(['mast']);
  $(`[data-fk="cp-${CSS.escape(p.placeIds[0])}"]`)?.focus();
}
/* What was typed into the address box last, in memory only: "Not it? Try again", "None of these"
   and a message after a match put it back in the box. Never saved, logged or put in the page's
   address. */
let typedAddr = '';
function paintAddr(): void {
  renderAddr();
  const i = $('#addr-in') as HTMLInputElement | null;
  if (i && !i.value) i.value = typedAddr;
}
/* A lookup that went wrong: one line, and what to do next. `down`: the Census didn't answer, so
   "Try again"; `miss`: it answered with nothing we can use. On a ballot, either way, "Pick them
   myself" goes to the first district question. */
function addrFailed(msg: string, fail: 'down' | 'miss'): void {
  S.ui.addrBusy = false; S.ui.addrMsg = msg; S.ui.addrFail = fail;
  paintAddr();
}
export function reopenAddr(): void {
  S.ui.addrOpen = true; S.ui.addrMsg = null; S.ui.addrFail = ''; S.ui.addrWhich = null;
  repaintNear(); // "Not it?": the closest sites go with the address found, and come back with it on Cancel
  paintAddr();
  const i = $('#addr-in') as HTMLInputElement | null;
  if (!i) return;
  i.scrollIntoView({ block: 'center' });
  i.focus({ preventScroll: true });
}
export async function runAddress(addr: string): Promise<void> {
  typedAddr = addr;
  const choosing = S.view !== 'ballot' && S.zipChoice;
  const b = S.view === 'ballot' ? S.ballot : null;
  const door = !b && !choosing;
  S.ui.addrFail = '';
  // Only a ZIP (a friend typed hers, Oct 28, and "Enter a street address with the city or ZIP" read as broken):
  // say the ballot is fine and the box wants a street. Words from a GPT pass.
  if (/^\d{5}(?:-\d{4})?$/.test(addr.trim())) { S.ui.addrMsg = b ? 'Your ballot is ready from your ZIP. Add your street address to find your exact districts.' : 'Add your street address to find your exact districts.'; paintAddr(); return; }
  if (addr.trim().length < 6) { S.ui.addrMsg = 'Enter a street address with the city or ZIP.'; paintAddr(); return; }
  // A crash report that mentions it never leaves (errors.ts). Only once it passes as an address: a short
  // word turned away here stays covered as whole words while it sits in the box, and doesn't silence
  // every later report that happens to contain it (Codex, Oct 25).
  keepPrivate(addr);
  S.ui.addrBusy = true; S.ui.addrMsg = null; paintAddr();
  // This ballot's district maps load while the Census answers (they never load before a lookup).
  warmMaps(b);
  // Add the state and ZIP we already know; if that finds nothing (a typo in the ZIP, or an
  // address across a ZIP line), try once more with exactly what they typed.
  const typedZip = /^\d{5}$/.test(S.zip) ? S.zip : null;
  const st = door ? (typedZip ? zipState(typedZip) : null) : choosing && S.zipChoice ? S.index!.places[S.zipChoice.placeIds[0]]?.state || null : b!.st;
  const zip = door ? typedZip : choosing && S.zipChoice ? S.zipChoice.zip : S.b.zip || null;
  const full = withPlace(addr, st, zip);
  keepPrivate(full);
  let list: GeoResult[];
  try {
    list = await censusLookup(full);
    if (!list.length && full !== addr.trim()) list = await censusLookup(addr.trim());
  }
  catch { addrFailed('The Census lookup didn’t answer.', 'down'); return; }
  // What the Census matched, as it sent it and as the page shows it ("Found:", "Which one is yours?"),
  // and where it is: its point and its block's, as numbers written out.
  keepPrivate(...list.flatMap((r) => [r.matched, tidyAddress(r.matched), ...[r.point, r.block].flatMap((p) => (p ? [String(p.lon), String(p.lat)] : []))]));
  S.ui.addrBusy = false;
  if (!list.length) { addrFailed('The Census lookup couldn’t find that address. Try adding the city and ZIP.', 'miss'); return; }
  // Several matches (an address typed without its city can match more than one): "Which one is
  // yours?", and the one tapped goes on as a single match would (useMatch).
  if (list.length > 1) {
    S.ui.addrWhich = list; S.ui.addrMsg = null;
    paintAddr();
    $('[data-fk="aw-0"]')?.focus({ preventScroll: true });
    return;
  }
  await useMatch(list[0]);
}
/* The places a ZIP opens that an address isn't in: the state's ballot remembers them (S.b.away), so it never offers
   one as the voter's city. */
const ruledOut = (idx: Index, zip: string, st: string, r: GeoResult): string[] =>
  (idx.zips[zip] || []).filter((id) => idx.places[id]?.state === st && outsideOf(idx.places[id], r));
/* Why an address opened another ballot than the one its ZIP (or the voter) had open (Oct 29). `left`: the
   places it isn't in, by its county; with none, the place it is in (`to`). `n`: how many picks came along. */
function movedWhy(idx: Index, st: string, r: GeoResult, left: string[], to: string | null, n = lastCarried): string {
  const kept = !n ? '' : n === 1 ? ' We kept your pick for a race on both ballots.' : ` We kept your ${n} picks for races on both ballots.`;
  if (to) {
    // Two pages with one city name (Austin and Austin (Williamson County)): name the county, or it reads like nothing moved.
    const name = placeName(idx.places[to]);
    const county = /\(([^)]*)\)\s*$/.exec(idx.places[to].label)?.[1] || `${idx.places[to].counties[0]} County`;
    const twin = Object.values(idx.places).filter((p) => p.state === st && placeName(p) === name).length > 1;
    const day = idx.places[to].election; // November's is the ballot it came from, so a later one says its day
    return `Your address is in ${county && twin ? `${name} (${county})` : name}, so here is its ${day ? `${fmtDate(day, { weekday: false })} ` : ''}ballot.${kept}`;
  }
  // A city's own election is only its voters': a suburb's address never gets it (census_place).
  const city = left.length === 1 ? idx.places[left[0]] : null;
  if (city && city.election) return `Your address isn’t in ${placeName(city)}, so you don’t vote in its ${fmtDate(city.election, { weekday: false })} election. Here are ${idx.states[st]?.name || st}’s statewide races from ${fmtDate(idx.states[st]?.election_date, { weekday: false })}.${kept}`;
  const out = left.length === 1 ? `, outside ${placeName(idx.places[left[0]])}` : '';
  return `Your address is in ${r.countyName || 'another county'}${out}, so here are ${idx.states[st]?.name || st}’s statewide races.${kept}`;
}
/* One Census match, from the lookup or tapped from "Which one is yours?": the place it opens on the
   first page or the place question, or the districts it settles on a ballot. An address whose county
   isn't a place's (outsideOf) never gets that place's ballot: the first page and the place question
   open the place the Census names or the state's races, and a ballot moves there, with the picks
   both share (Oct 29: a Pine Lawn address in 63120 was getting the City of St. Louis's ballot). */
export async function useMatch(r: GeoResult): Promise<void> {
  const choosing = S.view !== 'ballot' && S.zipChoice;
  const b = S.view === 'ballot' ? S.ballot : null;
  const door = !b && !choosing;
  S.ui.addrWhich = null; S.ui.addrBusy = false; S.ui.addrFail = '';
  const geo = r;
  if (door) {
    let idx: Index;
    try { await ensureIndex(); idx = lookup(); } catch { addrFailed('We couldn’t reach the guide’s data. Check your connection.', 'down'); return; }
    const hit = settleAddress(idx, r);
    if (hit.kind === 'open' || hit.kind === 'choose') warmPlaces(idx, hit.ids);
    if (hit.kind === 'none') { S.ui.addrMsg = 'We couldn’t tell which place that is. Try your ZIP.'; paintAddr(); return; }
    S.ui.addrOpen = false; S.ui.addrMsg = null; S.zipErr = '';
    if (hit.zip) S.zip = hit.zip;
    if (hit.kind === 'out') {
      cancelLoad();
      S.view = 'start'; S.ballot = null; S.picked = null; S.zipChoice = null;
      S.coverage = { kind: 'not_covered', state: hit.st, zip: hit.zip };
      render(['mast']);
      return;
    }
    if (hit.kind === 'choose') {
      cancelLoad();
      S.view = 'start'; S.ballot = null; S.picked = null;
      chooserGeo = { zip: hit.zip, r };
      S.zipChoice = { zip: hit.zip, placeIds: hit.ids };
      render(['mast']);
      $(`[data-fk="cp-${CSS.escape(hit.ids[0])}"]`)?.focus();
      return;
    }
    // The state's races where the ZIP opens a place the address's county rules out: the ballot remembers
    // the voter isn't in it, and says why.
    const left = !hit.ids.length && hit.zip ? ruledOut(idx, hit.zip, hit.st, r) : [];
    const after = async (): Promise<void> => {
      if (left.length) { S.b.away = left; S.ui.addrMoved = movedWhy(idx, hit.st, r, left, null); }
      await applyGeo(geo);
    };
    if (await openBallot(hit.st, hit.ids, hit.zip, { door: true, how: 'address', after })) doorFocus();
    return;
  }
  if (choosing && S.zipChoice) {
    const idx = lookup();
    const ids = S.zipChoice.placeIds;
    const hit = whichPlace(idx.places, ids, r);
    if (hit) warmPlaces(idx, [hit]);
    if (!hit) {
      const st = idx.places[ids[0]]?.state;
      // In the state but outside every place offered (a Pine Lawn address for 63120): where the first page
      // would send it, the place the Census names or the state's races.
      if (r.state && r.state === st && ids.every((id) => outsideOf(idx.places[id], r))) { S.zipChoice = null; await useMatch(r); return; }
      S.ui.addrMsg = r.state && st && ids.every((id) => idx.places[id].state !== r.state)
        ? `That address is outside ${idx.states[st]?.name || st}. Check the ZIP, or pick a place below.`
        : 'That address didn’t match one of these places. Pick one, or “I’m not sure”.';
      paintAddr(); return;
    }
    const zip = S.zipChoice.zip;
    const asked = S.zipChoice;
    S.ui.addrOpen = false;
    if (await openBallot(idx.places[hit].state, [hit], zip, { door: true, how: 'address', after: () => applyGeo(geo) })) { S.picked = asked; render(['mast']); doorFocus(); }
    return;
  }
  if (!b) return;
  if (r.state && r.state !== b.st) { addrFailed(`That address is outside ${b.stateName}. Change your ZIP first.`, 'miss'); return; }
  // Which ballot the address belongs on (geo.ts ballotFor). Either way the picks for races both ballots share
  // come along (carry); a narrowing says nothing, a move says why.
  const idx = lookup(b);
  const here = b.places.map((p) => p.id);
  const go = ballotFor(idx, here, r);
  if (go) {
    const { to, out } = go;
    const named = to[0] || null;
    const moved = !named || !here.includes(named);
    const after = async (): Promise<void> => {
      if (!to.length) S.b.away = here;
      if (moved) S.ui.addrMoved = movedWhy(idx, b.st, r, out ? here : [], named);
      await applyGeo(geo);
    };
    await openBallot(b.st, to, S.b.zip, { noSetup: true, carry: S.b, after });
    return;
  }
  // Still the state's races, for an address in the town its ZIP shares with a city: the same words as from the first
  // page, and the card stops asking which town.
  if (!here.length) {
    const not = ruledOut(idx, S.b.zip, b.st, r);
    if (not.length) S.b.away = not;
    S.ui.addrMoved = not.length ? movedWhy(idx, b.st, r, not, null, 0) : null;
  }
  await applyGeo(r);
}
/* The districts a Census match settles on this ballot (model/address.ts), and the line that names
   them, which the ballot keeps. What the Census found shows back in the address box (on the first
   page, under the place line) until a reload or another ballot; the address itself is never kept.
   The Census's answers land first; the ballot's district maps fold in as each one arrives (usually
   at once: they load while the Census answers), so a slow or stuck map never holds up Congress.
   Each fold settles everything again from this address (setFromAddress undoes the last pass first)
   but leaves alone every claim the voter made during the lookup (lookupPasses), and a newer lookup, or
   another ballot, makes an older one's late maps change nothing. It returns
   once the first pass is painted, so nothing waits on a slow map ("Show my ballot" included). */
let geoSeq = 0;
export async function applyGeo(r: GeoResult): Promise<void> {
  const b = S.ballot!;
  const seq = ++geoSeq;
  const list = r.point ? ballotMaps(b) : [];
  const at = { point: r.point!, block: r.block };
  const results: MapResult[] = [];
  const fill = { n: 0, added: new Set<string>() };
  const pass = lookupPasses();
  const still = (): boolean => seq === geoSeq && S.ballot === b;
  // Maps already in hand answer in the first pass, the rest as they come.
  const ready = list.filter(({ meta }) => mapsLoaded.has(meta.file));
  const waiting = list.filter((m) => !ready.includes(m));
  for (const { meta } of ready) results.push({ meta, answer: answerAt(await loadMap(meta.file), at, { edge: edgeOf(meta) }) });
  if (!still()) return;
  settleGeo(b, r, results, waiting.length > 0, fill, pass, true);
  void Promise.all(waiting.map(async ({ meta }) => {
    let answer = null;
    try { answer = answerAt(await loadMap(meta.file), at, { edge: edgeOf(meta) }); } catch { /* didn't load: mapNotes says so */ }
    if (!still()) return;
    results.push({ meta, answer });
    settleGeo(b, r, results, results.length < list.length, fill, pass, false);
  }));
}
/* One pass: settle from the Census and the maps so far, fill what that put on the ballot (the fill
   ran here), and paint. `first`: the pass that closes the form and moves focus to what was found. */
function settleGeo(b: Ballot, r: GeoResult, results: MapResult[], pending: boolean, fill: { n: number; added: Set<string> }, pass: ReturnType<typeof lookupPasses>, first: boolean): void {
  const was = { districts: { ...S.b.districts }, mine: [...(S.b.mine || [])] };
  // The Census's county picks a county's where-to-vote links on a ballot across county lines (this visit only).
  if (first) { S.ui.addrCounty = r.county || null; localize(b, S.b.zip, S.ui.addrCounty); }
  // Its point, for the plan's closest Election Day sites (model/sites.ts): this visit only, never saved or sent.
  if (first) { S.ui.addrPoint = r.point ? { lat: r.point.lat, lon: r.point.lon } : null; retrySites(); }
  S.b.addrNote = addrSummary(pass(b, S.b, r, localAnswers(results, r)));
  S.ui.addrMaps = mapNotes(b, S.b, r, results, pending);
  S.ui.addrMapsPending = pending;
  // The fill ran on this ballot: the races the address just put on it get it too, by the same rules
  // (the party's candidates, then where your sources agree), in the same Undo, so the order you did
  // things in doesn't leave Congress blank (UX walk, Oct 20). Each pass fills only what it added; the
  // line counts every pass of this lookup.
  if (first) S.ui.addrFilled = null;
  if (S.view === 'ballot' && fillStands()) {
    const added = new Set([
      ...Object.entries(S.b.districts).filter(([k, v]) => v !== was.districts[k] && v !== 'none' && v !== '*').map(([, v]) => v),
      ...(S.b.mine || []).filter((id) => !was.mine.includes(id)),
    ]);
    // One answer can show two races (a Washington district's two House seats): both are new.
    for (const id of [...added]) for (const g of b.groups) for (const m of g.members) if (sameSeat(b.byId.get(id), b.byId.get(m))) added.add(m);
    added.forEach((id) => fill.added.add(id));
    const plan = planSetup(S.b.party);
    const fills = plan.fills.filter((f) => added.has(f.id));
    const live = canUndo();
    const n = fills.length ? applyFills(fills, true) : 0;
    if (n) {
      fill.n += n;
      const p = plan.party ? fills.filter((f) => plan.party!.fills.includes(f)).length : 0;
      const from = p === n ? `with ${S.b.party} candidates` : p ? `from your party and your sources` : 'from your sources';
      const t = fill.n, all = fill.added.size;
      S.ui.addrFilled = `Filled ${t === 1 ? (all === 1 ? 'it' : '1 of them') : t === all ? (t === 2 ? 'both' : `all ${t}`) : `${t} of them`} ${from}.`;
      S.ui.bulk = String((live && S.ui.bulk ? Number(S.ui.bulk) : 0) + n);
      // The head's line names your sources only when no party candidate is in its total: a party
      // breakdown's counts no longer add up after this, and a party fill isn't your sources' pick.
      const before = live ? S.ui.bulkWhy || '' : ' from your sources';
      S.ui.bulkWhy = p || before !== ' from your sources' ? null : ' from your sources';
    }
  }
  if (!first) {
    // A later pass repaints in place: the page doesn't jump, and focus stays where it was.
    const fk = (document.activeElement as HTMLElement | null)?.dataset?.fk;
    anchored(() => render());
    persist();
    if (fk) $(`[data-fk="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
    return;
  }
  S.ui.addrFound = tidyAddress(r.matched) || null;
  S.ui.addrOpen = false;
  S.ui.addrMsg = null;
  S.ui.addrFail = '';
  S.ui.addrWhich = null;
  render();
  persist();
  // On a ballot, focus goes to what was found, in the box where the form was.
  if (S.view !== 'ballot') return;
  const f = $('[data-fk="addr-found"]') || $('.addrbox');
  if (!f) return;
  const r0 = f.getBoundingClientRect();
  if (r0.top < 0 || r0.bottom > window.innerHeight) f.scrollIntoView({ block: 'center' });
  if (f.matches('[tabindex]')) f.focus({ preventScroll: true });
}

/* ---------- a filled ballot from a link ---------- */
/* Framed only, ?ballot=<place id>[&zip=<ZIP>][&open=<item id>]: straight to that ballot as "Show my ballot" would give it to someone who
   changed nothing on the first page, with one race or measure open and at the top of the screen. That site's visit
   opens this way (address.ts), and comes back to it each time that page is left and opened again. */
export async function openFilled(f: Filled | null = S.filled): Promise<boolean> {
  if (!f || !S.index?.places[f.place]) return false;
  S.filled = f;
  if (framed) { firstStep(); S.tryMode = query().get('try') === 'before' ? 'before' : S.tryMode; S.ui.open.clear(); }
  // A device with its own picks here keeps them as they are: loadBallot then turns the fill off (doorFromBallot).
  S.door = { chips: { papers: true, progressive: false, conservative: false, unions: false }, party: null, fill: true, only: false };
  if (!await openBallot(S.index.places[f.place].state, [f.place], f.zip, { door: true, how: 'page' })) return false;
  await showBallot();
  if (S.view !== 'ballot') return false;
  if (framed) firstStep(); // the first page was never shown, so it isn't a step behind this one
  const it = f.open ? S.ballot!.byId.get(f.open) : undefined;
  if (it) { S.ui.unfolded.add(sectionOf(it)); S.ui.row = it.id; render(['ballot', 'bar']); }
  toFilled();
  return true;
}
/* The scroll it opens at: the open row under the page's top edge, or the top of the ballot. */
export const filledAt = (): number => {
  const el = S.filled?.open ? document.getElementById(`i-${S.filled.open}`) : null;
  return el ? Math.max(0, Math.round(window.scrollY + el.getBoundingClientRect().top - topEdge() - 4)) : 0;
};
export function toFilled(): void { window.scrollTo(0, filledAt()); }

/* ---------- the example ballot (model/example.ts) ---------- */
/* Straight to it, filled by applyScenario below. Which files it needs is known, so they're asked for beside the index. */
export function openExample(): Promise<boolean> {
  for (const f of [stateFile(EXAMPLE.st, [EXAMPLE.place]), `place-${EXAMPLE.place}.json`]) void getJSON(f);
  return openBallot(EXAMPLE.st, [EXAMPLE.place], '', { noSetup: true, example: true });
}
/* Out of the example, to the guide opened afresh at `at` (a place, a state, a save link, or the first page), so nothing of
   the example comes along. What led here (the list of cities) has let go of the ballot by then, and a browser can bring this
   very page back on Back, as it was left: then it opens again. A save link's address takes this one's place, so Back is the
   example and not the link once more. */
export function leaveExample(at = ''): void {
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  location[at.startsWith('#') ? 'replace' : 'assign'](location.pathname + at);
}

/* ---------- "try as": the example, and scenarios for feeling the guide, never saved ---------- */
function applyScenario(kind: string): void {
  const b = S.ballot!;
  S.b = emptyBallotState(S.b.zip);
  if (kind === 'example') { fillExample(); return; }
  b.groups.forEach((g) => { S.b.districts[g.key] = g.members[0]; });
  if (kind === 'fresh') return;
  if (kind === 'sources') { toggleChip(b, 'progressive'); toggleChip(b, 'conservative'); return; }
  if (kind === 'straight') {
    const p = partiesOnBallot(b).sort((x, y) => y.nominees - x.nominees)[0];
    if (p) { S.b.party = p.party; applyFills(planParty(p.party).fills); forgetUndo(); }
    return;
  }
  if (kind === 'aunt') {
    // Everything decided but the measures: her sources where they agree, then the first name.
    applyFills(planAgree().fills.filter((f) => b.byId.get(f.id)?.kind !== 'measure'));
    for (const [, entries] of entriesBySection()) {
      for (const e of entries) {
        if (e.t !== 'item') continue;
        const it = b.byId.get(e.id)!;
        if (it.kind !== 'contest' || status(it) !== 'open') continue;
        if (isMultiJudge(it)) it.candidates.forEach((c) => { S.b.picks[`${it.id}|${c.name}`] = 'YES'; });
        else if (it.is_retention) S.b.picks[it.id] = 'YES';
        else if (isRCV(it)) { S.b.ranks[it.id] = it.candidates.slice(0, Math.min(2, rankMax(it))).map((c) => c.name); S.b.picks[it.id] = 'DONE'; }
        else if (isMultiSeat(it)) { it.candidates.slice(0, it.vote_for).forEach((c) => { S.b.picks[`${it.id}|${c.name}`] = 'PICK'; }); }
        else if (it.candidates[0]) S.b.picks[it.id] = it.candidates[0].name;
      }
    }
    forgetUndo();
  }
}
export { renderBallot };
