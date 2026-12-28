/* App state, saved state and the save-my-picks link. */
import type { Endorser, Index } from './types';
import type { Ballot } from './ballot';
import type { ChipKey } from './model/lens';
import type { GeoResult } from './geo';
import { load, save, hash, b64urlEncode, b64urlDecode } from './util';
import { heldIds } from './model/adds';
import { chipOf } from './model/lens';

export interface Prefs {
  parties: string[] | null;   // null = every party shown
  endorsedOnly: boolean;
  foldDecided: boolean;
  autoPick: boolean;
}
export interface BallotState {
  zip: string;
  picks: Record<string, string>;     // contest/measure id (or "id|judge") -> name | YES | NO | SKIP | DONE | PICK
  ranks: Record<string, string[]>;   // ranked-choice contest id -> candidate names, 1st choice first
  auto: Record<string, string>;      // contest id -> why it was auto-picked
  noAuto: string[];                  // contests the user un-did; never auto-pick again
  notes: Record<string, string>;
  districts: Record<string, string>; // group key -> contest id | "*" (not sure) | "none"
  notMine: string[];                 // "may apply" races the user said aren't on their ballot, or an address took off
  sources: string[] | null;          // null = the defaults
  planSeen: boolean;
  offerDismissed: string | null;     // v2 only; kept so old saved state reads cleanly
  addrNote: string | null;           // what an address lookup set ("Set from your address: ..."), never the address
  party: string | null;              // the party chosen in "A party" (for its sources and its candidates in the fill)
  ticks: string[];                   // Help your friends vote: who you've texted
  setupDone: boolean;                // step 2 ("Pick by endorsements or party") finished on this device
  hideDecided: boolean;              // "Hide races I've decided", on this device; never in the save link
  mine: string[];                    // races on your ballot that might not have been: put there by an address lookup (then also in addrSet) or by your own "It's on my ballot"; never in the save link
  secs: SectionsShown;               // the sections and court groups you folded, opened or showed decided rows in, on this device; never in the save link
  away: string[];                    // places this ballot's ZIP opens that the voter isn't in, by their own answer ("Pine Lawn, in St. Louis County") or their address's county (Oct 29), so a statewide ballot never offers one as their city; never the address, never in the save link
  asked: string | null;              // the precinct an address lookup found, where a question is asked in only some ("<the ward race's id>|<precinct>", ballot.ts askedHere); never the address, never in the save link
  addrSet: string[];                 // what the last address lookup settled and the voter hasn't changed since: district questions (group keys), so the race says so, and the "may apply" races it moved (item ids), so a corrected address can undo them; never the address, never in the save link
}
/* What you did to the ballot's sections, kept with it so a reload looks the way you left it (Kevin,
   Oct 20): the UI's folded, unfolded and reveal sets. */
export interface SectionsShown { folded: string[]; unfolded: string[]; reveal: string[] }
export const noSections = (): SectionsShown => ({ folded: [], unfolded: [], reveal: [] });
export const emptyBallotState = (zip = ''): BallotState => ({
  zip, picks: {}, ranks: {}, auto: {}, noAuto: [], notes: {}, districts: {}, notMine: [], sources: null,
  planSeen: false, offerDismissed: null, addrNote: null, party: null, ticks: [], setupDone: false, hideDecided: false, mine: [],
  secs: noSections(), asked: null, addrSet: [], away: [],
});

/* View state for the ledger. Nothing here is saved, except the section sets, which persist() copies to
   S.b.secs and resetUI reads back when a ballot opens. */
export type View = 'ballot' | 'cheat' | 'pass';
export interface UI {
  view: View;
  addrFilled: string | null;  // after a lookup on a filled ballot, what the fill did with the races it added ("Filled both from your sources."), for this visit
  lensEmptied: boolean;       // you turned your last chip or party off by hand, not "Show endorsements": the chips stay so you can choose again
  takeWas?: { sources: string[] | null; party: string | null } | null; // the lens before "Make these my picks", restored by its Undo
  cmp?: string | null;        // what the results card compares with, this visit only: 'mine', a chip key, 'party:<name>'; null for nothing chosen, undefined for the default (model/results.ts cmpSel)
  open: Set<string>;          // generic disclosures ("More", what-ifs, lean basis)
  row: string | null;         // the one open row: an item id or "q:<group key>"
  page: Record<string, number>; // candidate pager per race (3 per page)
  others: Set<string>;        // rows showing sources outside your lens
  folded: Set<string>;        // sections or court groups the voter folded
  unfolded: Set<string>;      // decided sections and long groups the voter opened
  reveal: Set<string>;        // sections whose decided rows show under "Hide races I've decided" (their count, tapped)
  keep: string | null;        // the row just decided ("Next up" goes on from it)
  beat: string | null;        // under "Hide races I've decided", the row just decided, showing its pick for a beat before it folds away
  noteOpen: Set<string>;
  reader: string | null;      // the "Full details" sheet, by item id
  sheet: null | 'sources' | 'party' | 'whatif' | 'picks' | 'toc' | 'shelf';  // picks: the ballot's Edit sheet; toc: the menu; shelf: the foot's sheet (views/shelf.ts)
  report: Shelf | null;       // the shelf while it is open: which opening, and a form's fields (in memory only; named before it had five openings)
  sheetFrom: string | null;   // data-fk to focus when a sheet closes
  sheetBack: string | null;   // all sources or a party, opened from the Edit sheet: its sheetFrom, kept to go back to it
  addrOpen: boolean;
  addrBusy: boolean;
  addrMsg: string | null;
  addrFail: '' | 'down' | 'miss'; // the lookup didn't answer (Try again) or matched nothing usable
  addrCounty: string | null;  // the county the Census put that address in ("Travis"), for this visit only: picks a county's where-to-vote links (ballot.localize)
  /* where the Census put that address, for this visit only (Nov 3): the plan's Election Day step measures the
     county's closest vote centers from it (model/sites.ts). Memory only: never in BallotState, the save link,
     storage, a report or a crash report. */
  addrPoint: { lat: number; lon: number } | null;
  addrMoved: string | null;   // why an address lookup opened another ballot ("Your address is in St. Louis County, so ..."), for this visit only
  addrFound: string | null;   // the address the Census matched, tidied, shown back until a reload or another ballot ("Found: ...")
  addrWhich: GeoResult[] | null; // the Census matched several addresses: "Which one is yours?"
  addrMaps: string[];         // after a lookup, what the district maps said beyond the races they set, for this visit only: the voting precinct, a line they didn't guess at, a map that didn't load
  addrMapsPending: boolean;   // the lookup's district maps are still on their way (the Census's answers are in)
  saveOpen: boolean;
  copyFallback: string | null;
  bulk: string | null;        // how many races the last fill from your sources filled, while its Undo is live
  bulkWhy: string | null;     // what that fill drew on, for the head's line (" from your sources")
  setupFill: boolean;         // "Fill in my ballot with their picks" in the Edit sheet
  setupOnly: boolean;         // "Hide races I've decided" in the Edit sheet, applied when it closes (to S.b.hideDecided)
  resume: boolean;            // "Welcome back" above the plan: once per visit to a started ballot, until any tap
  covAsk: '' | 'sending' | 'failed' | 'unsure'; // a one-tap request (views/coverage.ts) on its way, or how it failed; this visit only
  srcQ: string;               // what's typed in the sources sheet's search (views/lens.ts); emptied each time the sheet opens, never saved
  wiQ: string;                // what's typed in the plan's dates, ID and what-ifs search (views/planstrip.ts); emptied when that closes, never saved
}

/* The shelf: one sheet from the bottom with five openings (Kevin, Oct 21: "let's use that for all of
   them"): the list of cities, How this guide works, Report a problem, Request a city, Support. A form's
   fields live here only so a repaint can't lose them, and go when the sheet closes. Never saved, never
   in the save link. */
export type ShelfKind = 'cities' | 'how' | 'report' | 'city' | 'support' | 'source';
/* What a report or a city request collects by itself and shows under "What'll be sent" before it
   goes (Kevin, Oct 21: "everything else to just be collected programmatically, and then maybe they
   can see what we're sending"). Never the address typed in the address box, the save link or
   anything from the page's hash (it carries picks), or the Census's map point. */
export interface Along {
  page: string;               // "Your ballot", "My plan", "Help friends vote", "First page"; ", Full details" when it was open
  where: string;              // the ballot's places and the ZIP ("Austin, 78704"), or ""
  url: string;                // the page's address without its hash, and only the test settings of its query (?today, ?now, ?try)
  data: string;               // when the guide's data was built (index.generated, "2026-10-21 19:04 UTC")
  build: string;              // the site's short commit, from the build
  device: string;             // "Safari 18 on iPhone, 390px wide"
  errors: string[];           // the last errors the page caught (errors.ts), newest first
  crash?: string;             // the id of the last crash report Sentry took in (errors.ts lastErrorId), so a note links to it
  request?: string;           // Add a source's random code (model/adds.ts), or a one-tap city request's (model/coverage.ts askedCode), sent as "Request: <code>"
}
export interface Shelf {
  kind: ShelfKind;
  f: Record<string, string>;  // a form's fields by name: wrong and reach (a report); city, zip and reach (a city); src, where, picks and reach (a source)
  what: string;               // the race, measure or source it was opened from, or the page
  tag: string;                // that item or source id, sent after it so a fix can find the record
  hint: string;               // 'paywall' or 'blocked': from a source's "Send it to us"; 'follow': from "Want to hear when it's in?"; 'paste': Add a source from the request banner's "Paste their picks"
  prev?: string;              // 'paste' only: the code of the request this one follows (model/adds.ts), let go once this one is sent
  watched?: boolean;          // Add a source, sent: this device will add it to the ballot when it's ready (so the sent line can say so)
  along: Along;               // what a form sends along by itself, read when it opened (views/shelf.ts)
  state: 'edit' | 'sending' | 'sent' | 'failed' | 'unsure'; // failed: the request was refused outright; unsure: no answer in time, so it may or may not have gone
  err: boolean;               // Send was tapped with the one required field empty
  fk: string;                 // the control that opened it, focused again when it closes
  back: { sheet: UI['sheet']; from: string | null; back: string | null } | null; // the sheet it was opened over, to go back to
}

/* restore: this device has other picks for the ballot, so ask which to keep. shared: a link
   brought picks to a device that had none here, which is often a friend's link, so say so
   instead of quietly calling them "your" picks. */
export interface Pending { kind: 'restore' | 'shared'; key: string; incoming: BallotState; summary: string }

/* The first page's step 2 as chosen so far: the chips, a party, and the two switches. In memory
   only. Before a ZIP they are all there is; once a ballot this device has nothing for loads, they
   become its sources and party (app.ts applyDoor), and the switches apply on "Show my ballot". */
export interface Door { chips: Record<ChipKey, boolean>; party: string | null; fill: boolean; only: boolean; fillSet?: boolean }

/* Framed only: a ballot opened by the address it was given, ?ballot= (app.ts openFilled): the place, its ZIP and the row to open, either may be ''. */
export interface Filled { place: string; zip: string; open: string }

export const S = {
  index: null as Index | null,
  /* The first page shows for start, loading and setup. setup: a ballot is loaded for the first page's
     place line and counts, not shown, and nothing is saved until "Show my ballot". */
  view: 'start' as 'start' | 'loading' | 'setup' | 'ballot',
  zip: '',
  zipErr: '' as string,
  zipChoice: null as null | { zip: string; placeIds: string[] },
  /* The place question just answered (its ZIP and places), so the place line's Change can ask again. */
  picked: null as null | { zip: string; placeIds: string[] },
  door: { chips: { papers: true, progressive: false, conservative: false, unions: false }, party: null, fill: true, only: false } as Door,
  coverage: null as null | { kind: 'not_covered'; state: string | null; zip: string },
  ballot: null as Ballot | null,
  b: emptyBallotState(),
  prefs: { parties: null, endorsedOnly: false, foldDecided: true, autoPick: false } as Prefs,
  ui: {
    view: 'ballot', open: new Set(), row: null, page: {}, others: new Set(), folded: new Set(), unfolded: new Set(), reveal: new Set(), keep: null, beat: null,
    noteOpen: new Set(), reader: null, sheet: null, report: null, sheetFrom: null, sheetBack: null, addrOpen: false, addrBusy: false, addrMsg: null, addrFail: '', addrCounty: null, addrPoint: null, addrFound: null, addrMoved: null, addrWhich: null, addrMaps: [], addrMapsPending: false, saveOpen: false, copyFallback: null, bulk: null, bulkWhy: null, addrFilled: null, lensEmptied: false,
    setupFill: false, setupOnly: false, resume: false, covAsk: '', srcQ: '', wiQ: '',
  } as UI,
  /* A visit that is never saved and never touches the picks this device has. ?try=example is the filled-in ballot anyone
     can look at (model/example.ts). ?try=fresh|aunt|straight|sources puts a scenario on whatever ballot opens
     (`scenario` below), for trying the guide out ourselves. ?try=before is the guide as it was the Friday before the
     election, working as it did then; "See how it landed" on it turns this to `after`: today, with the picks made
     there beside the results (app.ts visitDay). `after` has no address of its own: a reload is an ordinary visit. */
  tryMode: null as string | null,
  /* ?on=<source id>, from a "Your source is in" reply (Oct 28): switched on once a ballot that has it shows
     (app.ts switchOnNow), then cleared. Read at boot and taken out of the address bar; never saved. */
  switchOn: null as string | null,
  /* The ballot this visit opened on, when a link named one (app.ts openFilled). */
  filled: null as Filled | null,
  pending: null as Pending | null,
  loadErr: null as string | null,
  /* What "Try again" under a load error does: the same ZIP, ballot or first visit again. */
  retry: null as null | (() => void),
  /* The ballot you left for the first page (Back or Change), while it has picks: the first page says
     it's saved and opens it again in one tap. */
  doorSaved: null as null | { key: string; zip: string; n: number },
  /* A city request's status (model/coverage.ts askedCode), read from the form script for the ZIP on screen
     (app.ts checkCity): `state` is its word, `id` the preview's branch once ready. This visit only. */
  cityStatus: null as null | { code: string; zip: string; state: string | null; id: string | null; name: string },
  /* The ballot on screen came from a city request's preview (app.ts openCityPreview): its places aren't in the
     guide for everyone yet, so the page says it's still being checked. This visit only; never saved. */
  preview: null as null | { base: string; ids: string[]; zip: string },
};

export const asItWas = (): boolean => S.tryMode === 'before' || S.tryMode === 'after';
export const isExample = (): boolean => S.tryMode === 'example';
/* The example and the four scenarios fill the ballot in for you, so they skip the first page's step 2; the guide as it was doesn't. */
export const scenario = (): string | null => (S.tryMode && !asItWas() ? S.tryMode : null);

/* ---------- saved state (localStorage, per ballot) ---------- */
const KEY = 'vg2';
/* last: the ballot this device opened last, which boot opens again; left: you went back to the first
   page from it, so boot shows the first page instead, with a way back to it. */
interface Saved { v: 1; last: { key: string; zip: string; left?: true } | null; prefs: Prefs; ballots: Record<string, BallotState> }
const blank = (): Saved => ({ v: 1, last: null, prefs: S.prefs, ballots: {} });

export function readSaved(): Saved {
  const s = load<Saved>(KEY, blank());
  if (!s || s.v !== 1 || typeof s.ballots !== 'object') return blank();
  return s;
}
export function savedBallot(key: string): BallotState | null {
  const b = readSaved().ballots[key];
  return b ? { ...emptyBallotState(), ...b, ranks: { ...(b.ranks || {}) }, secs: { ...noSections(), ...(b.secs || {}) } } : null;
}
let saveTimer: number | undefined;
let savePending = false;
export function persist(now = false): void {
  if (S.tryMode) return; // the example, a scenario, the guide as it was: none touches the real saved picks
  // The first page saves nothing: someone who leaves before "Show my ballot" finds it again.
  const run = () => {
    if (S.view !== 'ballot') return;
    const s = readSaved();
    s.prefs = S.prefs;
    if (S.ballot) {
      S.b.secs = { folded: [...S.ui.folded], unfolded: [...S.ui.unfolded], reveal: [...S.ui.reveal] };
      s.ballots[S.ballot.key] = S.b;
      s.last = { key: S.ballot.key, zip: S.b.zip };
    }
    save(KEY, s);
  };
  window.clearTimeout(saveTimer);
  savePending = !now;
  if (now) run(); else saveTimer = window.setTimeout(() => { savePending = false; run(); }, 250);
}
/* A save still waiting when the page goes away (a reload, a closed tab, a phone switching apps) is
   written right then, so a section folded or a pick made just before isn't lost. */
if (typeof window !== 'undefined') {
  const flush = () => { if (savePending) persist(true); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}
/* Back or Change on a ballot: boot shows the first page next time, but the ballot stays remembered,
   so the first page can offer it (UX walk, Oct 20: forgetting it made saved picks look gone). */
export function leaveLast(): void {
  if (S.tryMode) return;
  const s = readSaved();
  if (!s.last || s.last.left) return; // nothing to mark, so nothing to write
  s.last = { ...s.last, left: true };
  save(KEY, s);
}
/* The ballot to offer on the first page: the one you left, while it has picks. */
export function leftBallot(count?: number): { key: string; zip: string; n: number } | null {
  if (S.tryMode) return null;
  const s = readSaved();
  if (!s.last || !s.last.left) return null;
  const b = s.ballots[s.last.key];
  // Without the ballot loaded (a reload), races with a choice or a ranking saved, less the ones you
  // hid; app.ts recounts by the bar's rule once the ballot loads, and passes that count when it has it.
  if (!b) return null;
  const ranked = Object.keys(b.ranks || {}).filter((k) => (b.ranks[k] || []).length);
  const noted = Object.values(b.notes || {}).some((t) => !!t && !!String(t).trim());
  if (!Object.keys(b.picks || {}).length && !ranked.length && !noted) return null; // nothing saved to point to
  const hid = new Set(b.notMine || []);
  const ids = [...Object.keys(b.picks || {}), ...ranked].map((k) => k.split('|')[0]).filter((id) => !hid.has(id));
  return { key: s.last.key, zip: s.last.zip, n: count ?? new Set(ids).size };
}

/* ---------- the save link ----------
   v1: #v1~ST~place+place~zip~picks~districts~notes~sources
   v2: the same plus ~ranks, written only when the ballot holds a ranked-choice ranking, so a
       ballot with no rankings still gets a v1 link, byte for byte what older versions wrote.
   Since Oct 19 (ledger): a 10th field, ~notMine, the "May apply" races the voter said aren't
       on their ballot (hash5 of each id), written only when there are some. The head stays v1
       or v2 as above (an empty ranks field fills slot 9). Older clients read fields by
       position and ignore extras, so these links still open there, minus that one answer.
   Each pick is hash5(key) + Y|N|S|D|P, or hash5(key) + hash3(candidate name).
   Each ranking is hash5(contest id) + hash3(1st choice) + hash3(2nd choice) + ...; hashes are
   lower-case base36, so the fixed widths parse without separators.
   Since Nov 3 (Election Day: "our save my plan url is sooooo long"): an 11th field, ~lens, the
       sources as a short recipe instead of one hash each, written only when that makes the link
       shorter (lensRecipe below). The sources field is then empty, the ranks and notMine slots fill
       9 and 10, and the head stays v1 or v2. An older client ignores the 11th field and reads the
       empty sources field as the default lens: every pick, district, note and ranking still opens.
   Hashes keep the link short and survive data refreshes: a pick whose candidate can't be
   found is dropped and reported, never guessed. */
const CODE: Record<string, string> = { YES: 'Y', NO: 'N', SKIP: 'S', DONE: 'D', PICK: 'P' };
const UNCODE: Record<string, string> = { Y: 'YES', N: 'NO', S: 'SKIP', D: 'DONE', P: 'PICK' };

/* The lens recipe: letters naming sets of this ballot's sources, joined, then +hash for a source
   added on top and -hash for one taken out. a = every source on the ballot, d = the defaults,
   p l r u = the four chips (Newspapers and guides, Progressive, Conservative, Unions). The sets are
   read from the data when the link opens, the way a default lens (an empty sources field) always
   has been: a source added to a chip since the link was made comes with it, and one re-rated out of
   it drops off. Picks never depend on it; it only says whose endorsements show. */
const LENS: [string, (e: Endorser) => boolean][] = [
  ['a', () => true],
  ['d', (e) => !!e.default_on],
  ['p', (e) => chipOf(e) === 'papers'],
  ['l', (e) => chipOf(e) === 'progressive'],
  ['r', (e) => chipOf(e) === 'conservative'],
  ['u', (e) => chipOf(e) === 'unions'],
];
const RECIPE = /^([adplru]*)((?:[+-][0-9a-z]{5})*)$/;
/* Whether a letter covers a source, the same when the link is written and when it opens. A source still in
   preview (Add a source, model/adds.ts) is never covered: one you turned on always travels as its own +hash, which
   decodeShare reads back in the reload gap while the request is held, and a friend's "a" link never switches on a
   preview this device holds (Codex and Opus reviews, Nov 3). */
const covered = (e: Endorser, sets: typeof LENS): boolean => !e.preview && sets.some(([, f]) => f(e));
/* The shortest recipe for this list on this ballot, or null when two of its sources share a hash
   (none do today; then the plain list is written, as before). */
function lensRecipe(ballot: Ballot, ids: string[]): string | null {
  if (new Set(ballot.endorsers.map((e) => hash(e.id))).size !== ballot.endorsers.length) return null;
  const want = new Set(ids);
  let best: string | null = null;
  for (let mask = 1; mask < 1 << LENS.length; mask++) {
    if (mask & 1 && mask !== 1) continue; // "a" already holds every other set
    const sets = LENS.filter((_, i) => mask & (1 << i));
    const base = ballot.endorsers.filter((e) => covered(e, sets)).map((e) => e.id);
    const s = sets.map(([k]) => k).join('')
      + [...want].filter((id) => !base.includes(id)).map((id) => `+${hash(id)}`).join('')
      + base.filter((id) => !want.has(id)).map((id) => `-${hash(id)}`).join('');
    if (best === null || s.length < best.length) best = s;
  }
  return best;
}

export function encodeShare(ballot: Ballot, b: BallotState): string {
  const picks = Object.entries(b.picks).map(([k, v]) => hash(k) + (CODE[v] || hash(v, 3))).join('.');
  const dist = Object.entries(b.districts).map(([g, v]) => hash(g) + (v === '*' ? '*' : v === 'none' ? '-' : hash(v))).join('.');
  const notes = Object.entries(b.notes).filter(([, t]) => t && t.trim()).map(([k, t]) => hash(k) + b64urlEncode(t.trim().slice(0, 500))).join('.');
  const src = b.sources ? (b.sources.length ? b.sources.map((e) => hash(e)).join('.') : '0') : '';
  const ranks = Object.entries(b.ranks || {}).filter(([k, l]) => ballot.byId.has(k) && l && l.length)
    .map(([k, l]) => hash(k) + l.map((n) => hash(n, 3)).join('')).join('.');
  const notMine = (b.notMine || []).filter((id) => ballot.byId.has(id)).map((id) => hash(id)).join('.');
  const places = ballot.places.map((p) => p.id).join('+') || '-';
  const fields = [ranks ? 'v2' : 'v1', ballot.st, places, b.zip || '-', picks, dist, notes, src];
  if (ranks || notMine) fields.push(ranks);
  if (notMine) fields.push(notMine);
  const plain = fields.join('~');
  const recipe = b.sources && b.sources.length ? lensRecipe(ballot, b.sources) : null;
  if (recipe === null) return plain;
  const short = [...fields.slice(0, 7), '', ranks, notMine, recipe].join('~');
  return short.length < plain.length ? short : plain;
}

export interface ShareHead { v: number; st: string; places: string[]; zip: string; raw: string[] }
export function parseShareHead(hashStr: string): ShareHead | null {
  const h = hashStr.replace(/^#/, '');
  const m = h.match(/^v([12])~/);
  if (!m) return null;
  const raw = h.split('~');
  if (raw.length < 4 || !/^[A-Z]{2}$/.test(raw[1])) return null;
  return { v: +m[1], st: raw[1], places: raw[2] === '-' ? [] : raw[2].split('+').filter(Boolean), zip: raw[3] === '-' ? '' : raw[3], raw };
}

export function decodeShare(ballot: Ballot, head: ShareHead): { state: BallotState; dropped: number } {
  const st = emptyBallotState(head.zip);
  let dropped = 0;
  const [, , , , picks = '', dist = '', notes = '', src = '', ranks = '', notMine = '', lens = ''] = head.raw;
  // Every key this ballot could hold, by hash. A collision makes both ambiguous; we drop them.
  const keyByHash = new Map<string, string | null>();
  const addKey = (k: string) => { const h = hash(k); keyByHash.set(h, keyByHash.has(h) && keyByHash.get(h) !== k ? null : k); };
  for (const it of ballot.items) {
    addKey(it.id);
    // Per-candidate keys for judges and "mark up to N" seats. Ranked races keep their ranking
    // in its own field, so an old link's seat marks on a now-ranked race drop and get reported.
    if (it.kind === 'contest' && it.candidates.length > 1 && (it.is_retention || (it.vote_for > 1 && !it.ranked_choice))) it.candidates.forEach((c) => addKey(`${it.id}|${c.name}`));
  }
  for (const e of picks.split('.').filter(Boolean)) {
    const key = keyByHash.get(e.slice(0, 5));
    const v = e.slice(5);
    if (!key) { dropped++; continue; }
    if (v.length === 1 && UNCODE[v]) { st.picks[key] = UNCODE[v]; continue; }
    const it = ballot.byId.get(key);
    const cand = it && it.kind === 'contest' ? it.candidates.find((c) => hash(c.name, 3) === v) : null;
    if (cand) st.picks[key] = cand.name; else dropped++;
  }
  const groupByHash = new Map(ballot.groups.map((g) => [hash(g.key), g]));
  for (const e of dist.split('.').filter(Boolean)) {
    const g = groupByHash.get(e.slice(0, 5));
    const v = e.slice(5);
    if (!g) continue;
    if (v === '*') st.districts[g.key] = '*';
    else if (v === '-') st.districts[g.key] = 'none';
    else { const m = g.members.find((id) => hash(id) === v); if (m) st.districts[g.key] = m; }
  }
  for (const e of notes.split('.').filter(Boolean)) {
    const key = keyByHash.get(e.slice(0, 5));
    if (!key) continue;
    try { st.notes[key] = b64urlDecode(e.slice(5)); } catch { /* skip a broken note */ }
  }
  // A source this device asked for and holds, which the ballot doesn't have yet (its preview hasn't answered since
  // a reload, model/adds.ts), is read back too, so your own link can't drop it (Codex, Oct 28). The link is unchanged.
  const eByHash = (): Map<string, string> => {
    const m = new Map([...heldIds()].filter((id) => !ballot.eById.has(id)).map((id) => [hash(id), id]));
    ballot.endorsers.forEach((e) => m.set(hash(e.id), e.id));
    return m;
  };
  // The 11th field is the link's last, so a chat app that keeps a trailing "." or ")" (or "%20") would make it
  // unreadable and the lens would fall back to the defaults: the recipe ends at the first character it can't hold.
  const lensTxt = lens.split(/[^0-9a-z+-]/)[0];
  const recipe = lensTxt ? lensTxt.match(RECIPE) : null;
  if (recipe) {
    // The 11th field (Nov 3): the named sets as this ballot's data has them now, less each -hash, plus each +hash.
    const sets = LENS.filter(([k]) => recipe[1].includes(k));
    const toks = recipe[2].match(/[+-][0-9a-z]{5}/g) || [];
    const out = new Set(toks.filter((t) => t[0] === '-').map((t) => t.slice(1)));
    const byHash = eByHash();
    const base = ballot.endorsers.filter((e) => covered(e, sets) && !out.has(hash(e.id))).map((e) => e.id);
    const added = toks.filter((t) => t[0] === '+').map((t) => byHash.get(t.slice(1))).filter((x): x is string => !!x);
    st.sources = [...new Set([...base, ...added])];
  } else if (src === '0') st.sources = [];
  else if (src) {
    const byHash = eByHash();
    st.sources = src.split('.').map((h) => byHash.get(h)).filter((x): x is string => !!x);
  }
  if (head.v >= 2) {
    for (const e of ranks.split('.').filter(Boolean)) {
      const key = keyByHash.get(e.slice(0, 5));
      const it = key ? ballot.byId.get(key) : null;
      if (!key || !it || it.kind !== 'contest' || !it.ranked_choice) { dropped++; continue; }
      const max = Math.min(it.rank_up_to || it.candidates.length, it.candidates.length);
      const list: string[] = [];
      for (let i = 5; i + 3 <= e.length; i += 3) {
        const hits = it.candidates.filter((c) => hash(c.name, 3) === e.slice(i, i + 3));
        // A candidate who left the race, or two names sharing a hash, drops out; the rest keep their order.
        if (hits.length === 1 && !list.includes(hits[0].name) && list.length < max) list.push(hits[0].name); else dropped++;
      }
      if (list.length) st.ranks[key] = list;
    }
  }
  if (notMine) {
    // "May apply" races, and the few school-district races an address can take off (model/address.ts);
    // a "may apply" race wins a shared hash, as before.
    const mayByHash = new Map([...ballot.items.filter((it) => !ballot.mayApply.has(it.id)).map((it) => it.id), ...ballot.mayApply].map((id) => [hash(id), id]));
    st.notMine = notMine.split('.').map((h) => mayByHash.get(h)).filter((x): x is string => !!x);
  }
  st.planSeen = true;
  return { state: st, dropped };
}

/* Bring a saved or linked ballot in line with today's data on ranked-choice races.
   - A pick-one choice on a race that is now ranked becomes the 1st choice (that's what it
     was), and the race stays decided.
   - "Mark up to N" seat marks on a race that is now ranked can't be turned into an order
     without guessing, so they're cleared and the race reopens. The count comes back so the
     page can say so.
   - Rankings for candidates no longer listed, or past the ballot's limit, drop out. */
export function normalizeRanks(ballot: Ballot, b: BallotState): number {
  let cleared = 0;
  if (!b.ranks) b.ranks = {};
  for (const it of ballot.items) {
    if (it.kind !== 'contest') continue;
    const rcv = it.ranked_choice && !it.is_retention;
    if (!rcv) { delete b.ranks[it.id]; continue; }
    const names = new Set(it.candidates.map((c) => c.name));
    const seat = it.candidates.filter((c) => b.picks[`${it.id}|${c.name}`]);
    if (seat.length) { seat.forEach((c) => { delete b.picks[`${it.id}|${c.name}`]; }); cleared++; }
    const v = b.picks[it.id];
    if (v && names.has(v)) {
      if (!b.ranks[it.id] || !b.ranks[it.id].length) b.ranks[it.id] = [v];
      b.picks[it.id] = 'DONE';
      delete b.auto[it.id];
    }
    const max = Math.min(it.rank_up_to || it.candidates.length, it.candidates.length);
    const list = (b.ranks[it.id] || []).filter((n, i, a) => names.has(n) && a.indexOf(n) === i).slice(0, max);
    if (list.length) b.ranks[it.id] = list;
    else { delete b.ranks[it.id]; if (b.picks[it.id] === 'DONE') delete b.picks[it.id]; }
  }
  return cleared;
}
/* A name that has come off the ballot since it was picked (Contest.off_ballot; an objection upheld, a candidate out):
   the pick goes, so a plan never sends anyone to look for it. Returns the names, for the line that says so. */
/* A saved ballot, read against today's data. In this order: normalizeRanks drops any name it doesn't know, so a ranked
   name that came off the ballot has to be found, and told, first. */
export function settleSaved(ballot: Ballot, b: BallotState): { gone: string[]; reopened: number } {
  const gone = dropOff(ballot, b);
  return { gone, reopened: normalizeRanks(ballot, b) };
}
export function dropOff(ballot: Ballot, b: BallotState): string[] {
  const gone: string[] = [];
  for (const it of ballot.items) {
    if (it.kind !== 'contest') continue;
    for (const { name } of it.off_ballot || []) {
      if (b.picks[it.id] === name) { delete b.picks[it.id]; delete b.auto[it.id]; gone.push(name); }
      if (b.picks[`${it.id}|${name}`]) { delete b.picks[`${it.id}|${name}`]; if (b.picks[it.id] === 'DONE') delete b.picks[it.id]; gone.push(name); }
      if ((b.ranks[it.id] || []).includes(name)) { b.ranks[it.id] = b.ranks[it.id].filter((n) => n !== name); delete b.auto[it.id]; gone.push(name); }
    }
  }
  return gone;
}
