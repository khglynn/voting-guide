/* The guide between elections: one rule for what time of year it is, from the dates in the data, and what a ballot
   says once it's over: who holds each office today, who takes over and when, and what passed. No one flips a switch:
   the rule reads the guide's own election (the state file), the next ones (data/next-elections.json) and today.
   Kevin, Nov 3: "there just needs to be a shift in the information and then a shift in the information again". */
import type { Contest, Measure, NextElection } from '../types';
import { S } from '../state';
import { entriesBySection, isMaybe, SECTIONS, type Ballot, type SectionKey } from '../ballot';
import { daysBetween, todayISO } from '../util';
import { countOver } from './plan';
import { endedOf, resultOf } from './results';

/* guide: the guide's own election is still ahead, or its votes are being counted (plan.ts and the results view have it).
   between, soon, now, results: around the next one. */
export type Phase = 'guide' | 'between' | 'soon' | 'now' | 'results';
export interface Year { phase: Phase; el: NextElection | null; after: NextElection | null }
/* "Voting soon" starts this long before the first day anyone can vote: time to register and to hear what's on it. */
export const SOON_DAYS = 45;
/* After a next election the guide has no ballot for, how long the page points at its results. */
export const RESULTS_DAYS = 21;
/* The guide's own results lead until every office's date has passed, or this many days, whichever is first. */
export const COUNT_DAYS = 45;

export const firstDay = (e: NextElection): string => e.early_start || e.date;
export function yearAt(ownDate: string, counted: boolean, next: NextElection[], t = todayISO()): Year {
  if (t <= ownDate || (!counted && daysBetween(ownDate, t) <= COUNT_DAYS)) return { phase: 'guide', el: null, after: null };
  const rows = next.filter((e) => e.date > ownDate);
  const last = rows.filter((e) => e.date < t && daysBetween(e.date, t) <= RESULTS_DAYS).pop();
  const ahead = rows.filter((e) => e.date >= t);
  const el = ahead[0] || null, after = ahead[1] || null;
  if (el && t >= firstDay(el)) return { phase: 'now', el, after };
  if (last) return { phase: 'results', el: last, after: el };
  if (el && daysBetween(t, firstDay(el)) <= SOON_DAYS) return { phase: 'soon', el, after };
  return { phase: 'between', el, after };
}
export const yearOf = (b: Ballot, t = todayISO()): Year => yearAt(b.howto.election_date, countOver(b.howto, t), b.year.next, t);
/* Whether a ballot opens on its home (views/home.ts) rather than on the ballot itself. */
export const atHome = (b: Ballot | null = S.ballot): boolean => !!b && yearOf(b).phase !== 'guide';

/* ---------- how it ended ---------- */
/* The winners: the body that made it official, else the results feed's own official mark. Never a leader. */
export function winnersOf(it: Contest): string[] | null {
  const e = endedOf(it);
  if (e?.winners) return e.winners;
  const f = resultOf(it)?.final;
  return f && 'winners' in f && f.winners.length ? f.winners : null;
}
export function passedOf(it: Measure): boolean | null {
  const e = endedOf(it);
  if (e && e.passed != null) return e.passed;
  const f = resultOf(it)?.final;
  return f && 'passed' in f ? f.passed : null;
}
export function yesPct(it: Measure): number | null {
  const e = endedOf(it), m = e && e.for != null && e.against != null ? { yes: e.for, no: e.against } : resultOf(it)?.measure;
  return m && m.yes + m.no ? (m.yes / (m.yes + m.no)) * 100 : null;
}

/* ---------- who represents you ---------- */
/* One seat today. `now`: who holds it, or null when the guide can't say (no settled winner, or no start day): then the
   page never names the old holder as if they still served. `next`: who takes over, and `on`, when. */
export interface Seat { id: string | null; it: Contest | null; office: string; now: string | null; next: string | null; on: string | null; about: boolean; won: boolean }
/* The data's incumbent carries a note after the name ("John Cornyn (not on ballot)"). */
const bare = (s: string | null): string | null => (s || '').replace(/\s*\(.*$/, '').trim() || null;
const nameKey = (s: string): string => { const w = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[“”"‘’'].*?[“”"‘’']/g, ' ').replace(/,?\s+(jr|sr|ii|iii|iv)\.?$/i, '').toLowerCase().split(/\s+/).filter(Boolean); return `${w[0]?.[0] || ''} ${w[w.length - 1] || ''}`; };
export function seatOf(it: Contest, t = todayISO()): Seat | null {
  if (it.is_retention) return null;
  const won = winnersOf(it);
  const now = bare(it.incumbent);
  const e = endedOf(it);
  const start = e?.starts ? { on: e.starts, about: false } : S.ballot!.year.starts[it.id] || null;
  const base = { id: it.id, it, office: it.office, on: start?.on || null, about: !!(start && start.about) };
  if (!won) return { ...base, now: null, next: null, won: false };
  const w = won.join(' and ');
  if (now && won.length === 1 && nameKey(now) === nameKey(w)) return { ...base, now: w, next: null, won: true };
  if (start && t >= start.on) return { ...base, now: w, next: null, won: true };
  return { ...base, now: start ? now : null, next: w, won: true };
}
/* The people you'd call about something: who writes your laws and runs your state, county and city. The rest (clerks,
   boards, courts) wait behind one line, so the home stays short. */
const CALL = /^(U\.?S\.? (Senat|Represent)|Governor$|State (Senat|Represent)|Assembly|Delegate|.*\b(Mayor|Council|Alder|Supervisor)|County (Judge|Commissioner|Executive|Mayor))/i;
export const youdCall = (s: Seat): boolean => CALL.test(s.office) && !/court/i.test(s.office);
export interface SeatGroup { sec: SectionKey; seats: Seat[] }
/* The offices this voter certainly has a say in: never a "maybe", never another district's. */
export function seats(t = todayISO()): { groups: SeatGroup[]; judges: Seat[]; ask: number } {
  const b = S.ballot!;
  const by = entriesBySection();
  let ask = 0;
  const judges: Seat[] = [];
  const groups: SeatGroup[] = [];
  for (const [sec] of SECTIONS) {
    if (sec === 'measures') continue;
    const list: Seat[] = b.year.officials.filter((o) => o.level === sec).map((o) => ({ id: null, it: null, office: o.office, now: o.name, next: null, on: null, about: false, won: false }));
    for (const e of by.get(sec) || []) {
      if (e.t === 'question') { ask++; continue; }
      if (e.t !== 'item' || isMaybe(e.id)) continue;
      const it = b.byId.get(e.id);
      const s = it && it.kind === 'contest' ? seatOf(it, t) : null;
      if (s) list.push(s);
    }
    if (sec === 'judicial') judges.push(...list); else if (list.length) groups.push({ sec, seats: list });
  }
  return { groups, judges, ask };
}
export function measures(): Measure[] {
  const b = S.ballot!;
  return (entriesBySection().get('measures') || []).flatMap((e) => { const it = e.t === 'item' && !isMaybe(e.id) ? b.byId.get(e.id) : null; return it && it.kind === 'measure' ? [it] : []; });
}
