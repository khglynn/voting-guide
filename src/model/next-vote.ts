/* When the people on this ballot vote next, once the guide's own election is counted (data/next-elections.json,
   scripts/next-votes.mjs). The wrong day is the worst thing this page could say, so: only a place's own entry speaks,
   never the state's calendar, and a ballot with no place says nothing (its cities vote on their own days); a ballot over
   several places (DC's wards, two boroughs) shows a day only when every one of them has it; a day only some of a place
   votes comes second and says so; and with nothing sure it says nothing. */
import type { NextDay, NextVote } from '../types';
import { S } from '../state';
import { fmtDate, todayISO } from '../util';

export interface NextLine { day: NextDay; lead: string; when: string; rest: string; lookup: NextVote['lookup'] | null }
const VARIES = 'what’s on it depends on where you live';

/* The first day ahead (or today) that everyone here votes, and an earlier one that only some do. A runoff that may not
   happen waits until the election before it has passed. */
export function nextDays(places: { next_vote?: NextVote }[], t = todayISO()): { day: NextDay; sooner: NextDay | null; then: NextDay | null } | null {
  if (!places.length || !places.every((p) => p.next_vote)) return null;
  const lists = places.map((p) => p.next_vote!.days.filter((d, _, all) => d.date >= t && !(d.if_needed && !all.some((x) => !x.if_needed && x.date < t))));
  const everyone = lists.map((l) => l.find((d) => d.who !== 'part') || null), some = lists.map((l) => l.find((d) => d.who === 'part') || null);
  // Two places whose next days differ: one line can't be right for both. Where only the days to register or to vote
  // early differ, those go unsaid.
  const same = (ds: (NextDay | null)[]): NextDay | null => {
    const [a] = ds, agree = (...ks: (keyof NextDay)[]): boolean => ds.every((d) => d && ks.every((k) => d[k] === a![k]));
    if (!a || !agree('date', 'who', 'if_needed')) return null;
    const { register_by, register_online, early_start, early_end, mail, ...rest } = a;
    return { ...rest, what: agree('what') ? a.what : VARIES, ...(agree('register_by', 'register_online') ? { register_by, register_online } : {}), ...(agree('early_start', 'early_end', 'mail') ? { early_start, early_end, mail } : {}) };
  };
  const all = same(everyone), part = same(some);
  // After a party's primary, the day the rest vote too.
  if (all) return { day: all, sooner: part && part.date < all.date ? part : null, then: all.who === 'party' ? same(lists.map((l) => l.find((d) => d.who === 'all') || null)) : null };
  return part && everyone.every((d) => !d) ? { day: part, sooner: null, then: null } : null;
}
const day = (iso: string): string => fmtDate(iso, { weekday: false });
const upper = (s: string): string => `${s[0].toUpperCase()}${s.slice(1)}`;
/* "Register by mail by Jan 26, online by Feb 7, or in person when you vote.": only the ways still open, so a deadline
   that has passed never reads as the last chance in a state where it isn't. `sameDay`: the state registers people where
   they vote, early voting and Election Day alike. */
function register(d: NextDay, t: string, sameDay: boolean): string[] {
  if (!d.register_by) return [];
  const split = d.register_online && d.register_online !== d.register_by;
  const open = [[d.register_by, split ? 'by mail by' : 'by'], ...(split ? [[d.register_online!, 'online by']] : [])].filter(([last]) => t <= last).map(([last, by]) => `${by} ${day(last)}`);
  if (!open.length) return sameDay ? ['You can still register in person when you vote.'] : [];
  if (sameDay) open.push('in person when you vote');
  return [`Register ${open.length > 1 ? `${open.slice(0, -1).join(', ')}, or ` : ''}${open[open.length - 1]}.`];
}
/* "Early voting starts Apr 19. Register by Apr 1.": each only while it's still ahead or true. */
function dates(d: NextDay, t: string, sameDay: boolean): string[] {
  if (t >= d.date) return register(d, t, sameDay);
  const out: string[] = [], on = d.early_start;
  if (on && d.mail) out.push(t >= on ? (d.mail === 'may' ? 'Ballots can go out by mail now.' : 'Voting by mail is under way.') : d.mail === 'will' ? `Ballots go out by mail ${day(on)}.` : d.mail === 'may' ? `Ballots can go out by mail from ${day(on)}.` : `Voting by mail starts ${day(on)}.`);
  else if (on && t < on) out.push(`Early voting starts ${day(on)}.`);
  else if (on && d.early_end && t <= d.early_end) out.push(`Early voting is open through ${day(d.early_end)}.`);
  return [...out, ...register(d, t, sameDay)];
}
export function nextLine(t = todayISO()): NextLine | null {
  const b = S.ballot;
  const n = b && nextDays(b.places, t);
  if (!n) return null;
  const { day: d, sooner, then } = n, some = d.who === 'part', party = d.who === 'party', today = d.date === t, sameDay = !!b.stateHowto.registration.same_day_registration;
  const year = (iso: string): string => (iso.slice(0, 4) === t.slice(0, 4) ? '' : `, ${iso.slice(0, 4)}`);
  const lookup = b.places[0].next_vote!.lookup;
  return {
    day: d, lead: d.if_needed ? (today ? 'Any runoff is' : 'There may be a runoff') : party ? 'The next election is' : `${some ? 'Some voters here vote' : 'You vote'}${today ? '' : ' next'}`, when: today ? 'today' : `${fmtDate(d.date)}${year(d.date)}`,
    rest: [`${upper(d.what)}.`, ...(party ? [`Only voters registered in a party pick its candidates.${then ? ` Everyone votes ${day(then.date)}.` : ''}`] : []), ...dates(d, t, sameDay),
      ...(sooner ? [`Some voters here also vote ${sooner.date === t ? 'today' : day(sooner.date)}: ${sooner.what}.`, ...register(sooner, t, sameDay)] : [])].join(' '),
    lookup: lookup && b.places.every((p) => p.next_vote!.lookup?.url === lookup.url) ? lookup : null,
  };
}
