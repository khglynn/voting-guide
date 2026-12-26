/* The elections after November's (data/elections/<day>/, built into index.json's `later`). A place's later ballot is a
   place of its own, "chicago-il-2027-02-23": the id says which election, so saved picks, save links and the phone's own
   copy never mix the two, and November's ballot stays as it was, a link away. Two rules:
   - what names a ballot by its id (a save link, a saved ballot, a page's button) opens that one: every id is in S.index;
   - what names where you live (a ZIP, an address, a city on the list) opens the ballot that is current: lookupIndex. */
import type { Index, IndexPlace, PlaceBundle } from '../types';
import { todayISO, ELECTION_DAY } from '../util';

/* The day in a later ballot's id, null for November's. */
export const dayOf = (id: string | undefined): string | null => (/-(\d{4}-\d{2}-\d{2})$/.exec(id || '') || [])[1] || null;
/* The state's bundle for these places: "state-IL.json", or "state-IL-2027-02-23.json" with that day's dates and rules. */
export const stateFile = (st: string, ids: string[]): string => { const d = dayOf(ids[0]); return `state-${st}${d ? `-${d}` : ''}.json`; };
/* A ballot is one election's. "I'm not sure" on a ZIP two cities share can name two (Aurora's of November, Denver's of
   April), and so can a link put together by hand: the soonest still ahead stays or, once all are over, the first one named. */
export function oneElection(ids: string[], t = todayISO()): string[] {
  const day = (id: string | undefined): string => dayOf(id) || ELECTION_DAY;
  const use = ids.map(day).filter((d) => d >= t).sort()[0] || day(ids[0]);
  return ids.filter((id) => day(id) === use);
}

/* The index as the app holds it: the later ballots' places beside the rest, so an id always finds its place. */
export function withLater(idx: Index): Index {
  if (idx.later) idx.places = { ...idx.places, ...idx.later.places };
  return idx;
}
/* A place's later ballot to show today: the next one still ahead (or today), else the last one past. None through
   November's own Election Day, when November's is the next one. */
function current(idx: Index, t: string): Map<string, string> {
  const by = new Map<string, string[]>();
  for (const [id, p] of Object.entries(idx.places)) if (p.election && p.of && t > (idx.states[p.state]?.election_date || '')) by.set(p.of, [...(by.get(p.of) || []), id]);
  return new Map([...by].map(([of, ids]) => {
    const days = ids.sort((a, b) => (dayOf(a)! < dayOf(b)! ? -1 : 1));
    return [of, days.find((id) => dayOf(id)! >= t) || days[days.length - 1]];
  }));
}
/* The index as a ZIP, an address or a city's name should read it. With no ballot open: each place at its current
   election. `here`, the places of the ballot open: that ballot's own election, so an address typed on November's
   ballot settles November's. The state's races alone name no place, so there an address or a ZIP asks where you live,
   the way the first page does. `asWas`: the guide as it was before November's election, which had no other. */
let made: { idx: Index; sig: string; v: Index } | null = null;
export function lookupIndex(idx: Index, here: string[] | null = null, asWas = false, t = todayISO()): Index {
  if (!idx.later) return idx;
  const open = !!here && here.length > 0;
  const day = open ? dayOf(here[0]) : null;
  const use = asWas || (open && !day) ? new Map<string, string>()
    : open ? new Map(Object.entries(idx.places).filter(([, p]) => p.of && p.election === day).map(([id, p]) => [p.of!, id]))
      : current(idx, t);
  const sig = [...use].join();
  if (made && made.idx === idx && made.sig === sig) return made.v;
  const on = new Set(use.values());
  const zips: Record<string, string[]> = {};
  for (const [z, ids] of Object.entries(idx.zips)) { const keep = ids.filter((id) => !use.has(id)); if (keep.length) zips[z] = keep; }
  for (const [z, ids] of Object.entries(idx.later.zips)) { const add = ids.filter((id) => on.has(id)); if (add.length) zips[z] = [...(zips[z] || []), ...add]; }
  const v = { ...idx, places: Object.fromEntries(Object.entries(idx.places).filter(([id, p]) => (p.election ? on.has(id) : !use.has(id)))), zips };
  made = { idx, sig, v };
  return v;
}
/* A city's current ballot, for the list of cities: "chicago-il" is "chicago-il-2027-02-23" once that is the one to open. */
export function currentId(idx: Index, id: string, asWas = false, t = todayISO()): string {
  return (!asWas && idx.later && current(idx, t).get(id)) || id;
}
/* The city a ballot is of, whichever election: what a voter who isn't in it isn't in, either way (BallotState.away). */
export const cityOf = (idx: Index, id: string): string => idx.places[id]?.of || id;
/* The later elections still ahead (or today), soonest first, for the first page. */
export function ahead(idx: Index | null, t = todayISO()): { id: string; p: IndexPlace }[] {
  if (!idx || !idx.later) return [];
  return [...current(idx, t).values()].map((id) => ({ id, p: idx.places[id] })).filter(({ p }) => p.election! >= t).sort((a, b) => (a.p.election! < b.p.election! ? -1 : 1));
}
/* The election a ballot is for, when it isn't November's. */
export const laterOf = (places: PlaceBundle[] | undefined): PlaceBundle | null => (places && places[0] && places[0].election ? places[0] : null);
