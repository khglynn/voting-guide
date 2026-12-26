/* How covered your ballot is, said plainly (Kevin, Oct 25: "St. Louis doesn't have very many sources and
   I don't think the site should pretend we can show picks if we haven't fully scraped for that one
   yet"). The counts are the ballot's own, so they match the list "Every source on your ballot" shows;
   the date and the thin rule come from build-data (index.json, scripts/coverage.mjs). Three kinds:
   - full: "24 sources for Chicago, 12 with picks. Last checked Oct 19."
   - thin: a place none of whose own sources has a pick, with some of its own races unpicked: say so,
     and offer to gather its endorsements in one tap. Once a hard look for them came up empty (the place's
     local_picks_checked, Oct 29; Kevin: "request city is based on whether we've done a robust run for that
     spot not the number of sources we've found"), say we looked, when and where, and offer nothing.
   - statewide: no place (a ZIP in a covered state the guide has no city for, like Springfield, Missouri, or a
     state picked from the list): say we only have the statewide races, and with a ZIP offer to add the
     city in one tap.
   A one-tap request is remembered on this device (localStorage `vg-asked`, never the save link or
   `vg2`) until its data lands: a place's once its data was checked after the request day, a ZIP's once
   the ZIP has a place. Three days with nothing landed (the day sent and the two after) and the offer
   comes back, so a request the pipeline turned down never reads "about a day" forever. */
import type { Ballot } from '../ballot';
import type { Index, LocalPicksChecked, PlaceCoverage } from '../types';
import { daysBetween, fmtDate, load, save, todayISO } from '../util';
import { S, asItWas } from '../state';
import { withPicks } from './lens';
import { cityOf, lookupIndex } from './elections';
import { placeName } from '../geo';

/* The same rule as scripts/coverage.mjs isThin (tests/model.mjs checks they agree on every place). */
export const isThin = (p: PlaceCoverage): boolean => p.local_with_picks === 0 && p.local_races_with_picks < p.local_races;

/* What one tap sends (actions.ts A['cov-ask'], through the shelf's form): its own words for "Which race
   or measure?" and "What's wrong?", nothing typed. A thin place asks to gather its endorsements; a ZIP
   with no city asks for the city the way Request a city does, so the pipeline reads both the same. */
export interface Ask { key: string; what: string; wrong: string; name: string }
export type AskState = 'none' | 'asked' | 'landed';
export interface Cov {
  kind: 'full' | 'thin' | 'statewide';
  sources: number;
  withPicks: number;
  checked: string | null;
  name: string;        // "Chicago", "Aurora or Denver", "Missouri"
  stateName: string;   // "Florida": the thin card's "picks from newspapers and groups across Florida"
  single: boolean;     // one place on the ballot ("24 sources on Chicago's ballot")
  zip: string;
  ask: Ask | null;     // what one tap would ask for, when it can
  state: AskState;     // landed: a statewide ballot whose ZIP has a place now
  askedOn: string | null; // the day this device sent the request, while it counts
  code: string | null;    // a city request's random code (askedCode), while it counts: the status and the preview go by it
  localRaces: number;  // a thin place's own races a voter decides, and how many have a pick from anyone
  localRacesWithPicks: number;
  searched: LocalPicksChecked | null; // a thin place's hard look that came up empty: no ask, the card says so
  late: boolean;      // Election Day is two days away or less: say it may not land before you vote
  /* A statewide ballot from a ZIP split between a place and a town the guide doesn't cover (zip_outside), when
     the voter didn't say which they live in ("I'm not sure"): the card says so and offers the address. `places`
     names every place the ZIP has, as the first page offered them (90810: Long Beach and Los Angeles). */
  shared: { places: string[]; outside: string } | null;
}

/* ---------- requests remembered on this device ---------- */
const KEY = 'vg-asked';
const KEEP_DAYS = 3;
/* ask key -> the day it was sent, YYYY-MM-DD, and for a city request since Dec 21 its random code after a bar
   ("2026-12-21|abcdefghijkl"): the code the form script answers the request's status by (askedCode), so this
   device can open the city from its preview while it's being checked (app.ts checkCity). A page loaded before
   reads a value with a code as not asked and offers the tap again, which is all an old tab loses. */
type Asked = Record<string, string>;
const ASKED = /^(\d{4}-\d{2}-\d{2})(?:\|([a-z]{12}))?$/;
/* Anything but a plain object (a list or text left by something else) reads as empty: an array would
   take the new key as a property and drop it when written back (Codex, Oct 26). */
const readAsked = (): Asked => { const a: unknown = load<unknown>(KEY, {}); return Object.prototype.toString.call(a) === '[object Object]' ? (a as Asked) : {}; };
const askedOf = (key: string, today: string): { on: string; code: string | null } | null => {
  const m = ASKED.exec(String(readAsked()[key] ?? ''));
  if (!m) return null;
  const d = daysBetween(m[1], today);
  return d >= 0 && d < KEEP_DAYS ? { on: m[1], code: m[2] || null } : null;
};
/* The day this request went from this device, while it still counts. */
export const askedOn = (key: string, today = todayISO()): string | null => askedOf(key, today)?.on ?? null;
/* Its code, while it still counts: only city requests sent since Dec 21 have one. */
export const askedCode = (key: string, today = todayISO()): string | null => askedOf(key, today)?.code ?? null;
/* Sent: remember it (with its code, for a city), and let go of any older than the window. */
export function rememberAsk(key: string, today = todayISO(), code: string | null = null): void {
  const a = readAsked();
  for (const [k, v] of Object.entries(a)) { const m = ASKED.exec(String(v)); if (!m || !(daysBetween(m[1], today) < KEEP_DAYS)) delete a[k]; }
  a[key] = code && /^[a-z]{12}$/.test(code) ? `${today}|${code}` : today;
  save(KEY, a);
}

/* ---------- a city request's preview (Dec 21; Kevin's plan of Dec 13: "the asker sees it marked as being
   checked, and it goes to everyone after a second model checks it against those pages") ----------
   The workbench's city pickup builds a requested ZIP's city on Gabby's branch gabby/city-<zip> (a retry
   city-<zip>-2), and once that build's pull request is ready, the form script's status for the request's code
   says `ready` with the branch's name as its id. Vercel's preview of that branch holds exactly what the merge
   will ship, so the asker can open their city there now, marked as still being checked; everyone else gets it
   at the merge, after the second model's check (scripts/second-check.mjs) and the review. The id is trusted only
   in that one shape, for the ZIP this device asked about, so a wrong answer can't open any other site. */
export const cityPreviewId = (id: string | null, zip: string): string | null =>
  id && /^\d{5}$/.test(zip) && new RegExp(`^city-${zip}(-[2-9])?$`).test(id) ? id : null;
export const cityPreviewBase = (id: string): string => `https://voting-guide-git-gabby-${id}-kevinhg.vercel.app/`;

/* "today" on the day a request was sent, then its date ("Oct 25"), in the card, the quiet lines and the
   follow-up sheet alike. */
export const askedWord = (on: string | null, today = todayISO()): string => (!on || on === today ? 'today' : fmtDate(on, { weekday: false }));

const bare = (l: string): string => l.replace(/\s*\(.*\)$/, '');

/* The ballot on the page, with its ZIP and what this voter said about it. */
export const covOf = (): Cov | null => (S.ballot && S.index ? ballotCoverage(S.ballot, S.index, S.b.zip, undefined, Array.isArray(S.b.away) ? S.b.away : []) : null);
/* `away`: the places the voter isn't in, kept with the ballot (BallotState.away): a statewide ballot never
   reads them, or the same city's next election, as the voter's city landing. */
export function ballotCoverage(b: Ballot, idx: Index, zip: string, today = todayISO(), away: string[] = []): Cov {
  const sources = b.endorsers.length;
  const picks = withPicks(b, b.endorsers).length;
  const e = b.howto.election_date;
  const late = !!e && /^\d{4}-\d{2}-\d{2}$/.test(e) && daysBetween(today, e) <= 2;
  const base = { sources, withPicks: picks, stateName: b.stateName, zip, late, localRaces: 0, localRacesWithPicks: 0, searched: null, shared: null, code: null };
  if (!b.places.length) {
    const st = idx.states[b.st];
    const ask: Ask | null = zip ? {
      key: `z:${zip}`, name: 'your city', what: 'Please add my city',
      wrong: `Please add the city for ZIP ${zip} in ${b.stateName} (one-tap from the page)`,
    } : null;
    // The ZIP has a place now, unless the voter isn't in it (away) or it only shares the ZIP with a town the
    // guide doesn't cover (zip_outside: 63120 is the City of St. Louis and Pine Lawn), where the place may not be
    // theirs: "Your city is in the guide now" would send a Pine Lawn voter to the City's ballot (Oct 29). One
    // place marking it is enough, though another shares the ZIP unmarked: 90810 is Long Beach's and Los Angeles's,
    // and Long Beach marks its Carson side (review of #71, Nov 1). The ZIP is read as the first page reads it, each
    // place at its current election: 60707 is only Chicago's in November's data, and Elmwood Park's too in February's.
    const now = lookupIndex(idx, null, asItWas(), today);
    const gone = new Set(away.map((id) => cityOf(idx, id)));
    const all = zip ? (now.zips[zip] || []).filter((id) => now.places[id]) : [];
    const inZip = all.filter((id) => !gone.has(cityOf(idx, id)));
    const outside = (id: string): string | undefined => (idx.places[id].zip_outside || {})[zip];
    // Split stays split when the voter isn't in the place that says so: the town outside may still be theirs.
    const split = all.find(outside);
    const landed = inZip.length > 0 && !split;
    const shared = split && inZip.length ? { places: inZip.map((id) => placeName(idx.places[id])), outside: outside(split)! } : null;
    const on = ask ? askedOn(ask.key, today) : null;
    return { ...base, kind: 'statewide', checked: st ? st.checked : null, name: b.stateName, single: false, ask,
      state: landed ? 'landed' : on ? 'asked' : 'none', askedOn: landed ? null : on, shared, code: landed || !ask ? null : askedCode(ask.key, today) };
  }
  const ps = b.places.map((p) => idx.places[p.id]).filter(Boolean);
  const checked = ps.map((p) => p.checked).filter((d): d is string => !!d).sort().pop() || null;
  const name = b.places.map((p) => bare(p.label)).join(' or ');
  const one = b.places.length === 1 && ps.length === 1 ? ps[0] : null;
  if (!one || !isThin(one)) return { ...base, kind: 'full', checked, name, single: b.places.length === 1, ask: null, state: 'none', askedOn: null };
  // After a hard look that came up empty there is nothing to ask for. A local pick found later makes the
  // place full by itself, so the date never hides one.
  const searched = one.local_picks_checked || null;
  const key = `p:${b.places[0].id}`;
  const ask: Ask | null = searched ? null : {
    key, name, what: `Gather endorsements: ${name}`,
    wrong: `Please gather local endorsements for ${name} (one-tap from the page)`,
  };
  const on = askedOn(key, today);
  // Asked, until data checked after the request day comes in, or a hard look on or after it: then the place
  // reads as it is.
  const asked = !!on && !(checked && checked > on) && !(searched && searched.on >= on);
  return { ...base, kind: 'thin', checked, name, single: true, ask, state: asked ? 'asked' : 'none', askedOn: asked ? on : null,
    localRaces: one.local_races, localRacesWithPicks: one.local_races_with_picks, searched };
}
