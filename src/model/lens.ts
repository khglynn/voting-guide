/* "Show endorsements from": the chips are presets over S.b.sources, the explicit list of endorser
   ids that save links already carry. A chip never stores itself; it reads and writes that list.
   Membership is a rule over each source's own fields (type, lean, party), never a hand list,
   and never inferred from whom a source endorsed. */
import type { Endorser } from '../types';
import type { Ballot } from '../ballot';
import { S } from '../state';
import { chosenIds, isPartisan, entriesBySection, status, isDecision, unclaimed } from '../ballot';
import { heldIds } from './adds';
import { laterOf } from './elections';

export type ChipKey = 'papers' | 'progressive' | 'conservative' | 'unions';
const LEFT = ['left', 'lean_left'];
const RIGHT = ['lean_right', 'right'];

/* Newspapers and guides: newsrooms and nonpartisan civic groups. These are the defaults
   (Kevin's founding rule: neutral by default, partisan by choice). */
/* A publication whose lean comes only from its own stated mission (Knock LA: "a voice to the
   left") is an advocate, not a newsroom rated from outside, so it sits with the groups on its side
   and starts off (Kevin, Oct 20). build-data's default_on follows the same rule. */
export const sidedByMission = (e: Endorser): boolean => e.type === 'publication' && e.lean_basis_kind === 'mission' && !!e.lean && [...LEFT, ...RIGHT].includes(e.lean);
export const isPaper = (e: Endorser): boolean => (e.type === 'publication' && !sidedByMission(e)) || e.type === 'civic_nonpartisan';
const isGroup = (e: Endorser): boolean => e.type !== 'party' && (e.type !== 'publication' || sidedByMission(e));
/* A source that never picks anything (an explainer: Colorado Sun, CalMatters, VOTE411). */
export const explainsOnly = (e: Endorser): boolean => !e.endorses_candidates && !e.endorses_measures;
/* A paper whose endorsements sit behind a paywall we couldn't read, with its note on (Kevin, Oct 19). */
export const hasPaywallNote = (e: Endorser): boolean => e.paywall === true && e.paywall_note_ok !== false;
/* A source whose site shows a bot check to anything that isn't a browser (Oct 25): read like a paywall. */
export const isBlocked = (e: Endorser): boolean => e.blocked === true;
/* Behind a paywall or a bot check: the sources sheet lists it under "Couldn't read" when it has no pick
   on the ballot, since there is nothing of its to turn on. */
export const cantRead = (e: Endorser): boolean => e.paywall === true || isBlocked(e);

export const CHIPS: { key: ChipKey; label: string; empty: string }[] = [
  { key: 'papers', label: 'Newspapers and guides', empty: 'None of the newspapers here made endorsements on this ballot. Try another group.' },
  { key: 'progressive', label: 'Progressive groups', empty: 'No progressive groups we checked made endorsements on this ballot.' },
  { key: 'conservative', label: 'Conservative groups', empty: 'No conservative groups we checked made endorsements on this ballot.' },
  { key: 'unions', label: 'Unions', empty: 'No unions we checked made endorsements on this ballot.' },
];

/* The one chip a source belongs to, or none (a party, a group with no lean). One each, so a tap on a chip
   moves only its own sources and never lights or dims another (Nov 3: two reviews of #102 found chips that
   shared the labor councils misbehaving, so the sharing was cut, not patched again).
   Unions (Kevin, Nov 2: LA friends asked for the unions' picks) is the one chip by kind, not lean: every
   source whose type is labor, so police, deputies' and firefighters' unions sit beside the teachers, nurses
   and labor councils, whatever their lean or none (the build brief's call, which Kevin knows of and can
   change). That includes a labor council rated left or right by its
   mission, so it is in Unions and not in Progressive or Conservative; the sources sheet still lists it
   under its lean. */
const sideOf = (e: Endorser): ChipKey | null => (!e.lean ? null : LEFT.includes(e.lean) ? 'progressive' : RIGHT.includes(e.lean) ? 'conservative' : null);
export function chipOf(e: Endorser): ChipKey | null {
  if (isPaper(e)) return 'papers';
  if (e.type === 'labor') return 'unions';
  return isGroup(e) ? sideOf(e) : null;
}
export const chipMembers = (b: Ballot, key: ChipKey): Endorser[] => b.endorsers.filter((e) => chipOf(e) === key);
/* What a chip with nothing on this ballot says (the sources sheet). Where a union on that side has picks (Florida's
   AFL-CIO, rated left by its mission, is under Unions, and the sheet lists it under its lean), it says so. */
export function emptyNote(b: Ballot, key: ChipKey): string {
  const { empty } = CHIPS.find((c) => c.key === key)!;
  return withPicks(b, chipMembers(b, 'unions')).some((e) => sideOf(e) === key) ? `Apart from unions, ${empty[0].toLowerCase()}${empty.slice(1)}` : empty;
}

/* How many items on this ballot a source made a pick on. */
const pickCache = new WeakMap<Ballot, Map<string, number>>();
export function picksOnBallot(b: Ballot, eid: string): number {
  let m = pickCache.get(b);
  if (!m) {
    m = new Map();
    for (const id of b.order) {
      const row = b.ends[id];
      if (!row) continue;
      for (const [e, en] of Object.entries(row)) if (en.s === 'endorsed') m.set(e, (m.get(e) || 0) + 1);
    }
    pickCache.set(b, m);
  }
  return m.get(eid) || 0;
}
export const withPicks = (b: Ballot, list: Endorser[]): Endorser[] => list.filter((e) => picksOnBallot(b, e.id) > 0);
/* Behind a paywall or a bot check, with endorsements to read but none read on this ballot: nothing of its to
   turn on, so the sources sheet lists it under "Couldn't read" with no switch (views/lens.ts). A paywalled
   paper that doesn't endorse at all stays an explainer. */
export const unreadHere = (b: Ballot, e: Endorser): boolean => cantRead(e) && !explainsOnly(e) && !picksOnBallot(b, e.id);
/* How many of the choices your ballot shows each source endorsed in: the same choices the bar's
   "N of M decided" counts (no district variants you haven't picked, no races you hid), so the
   sources sheet never says "Endorsed in 59" on a 46-item ballot. `unopposed` counts its picks in
   the unopposed races your ballot shows, which the bar leaves out. Computed per call. */
export function picksShown(b: Ballot): { decisions: Map<string, number>; unopposed: Map<string, number> } {
  const decisions = new Map<string, number>();
  const unopposed = new Map<string, number>();
  const shut = unclaimed();
  for (const [, entries] of entriesBySection()) {
    for (const x of entries) {
      if (x.t !== 'item' || shut.has(x.id)) continue;
      const s = status(b.byId.get(x.id)!);
      const m = s === 'unopposed' ? unopposed : isDecision(s) ? decisions : null;
      if (!m) continue;
      for (const [e, en] of Object.entries(b.ends[x.id] || {})) if (en.s === 'endorsed') m.set(e, (m.get(e) || 0) + 1);
    }
  }
  return { decisions, unopposed };
}

/* ---------- parties ---------- */
const PARTY_WORDS: [RegExp, string][] = [
  [/statehood green/i, 'DC Statehood Green'], [/working families|\bwfp\b/i, 'Working Families'],
  [/democrat|\bdems?\b/i, 'Democratic'], [/republican|\bgop\b/i, 'Republican'], [/conservative party/i, 'Conservative'],
  [/libertarian/i, 'Libertarian'], [/green party/i, 'Green'],
];
/* The party a party organization speaks for: the data's `party`, else read from its name
   and matched to the party labels candidates carry on this ballot. */
export function partyOf(e: Endorser, b: Ballot | null = S.ballot): string | null {
  if (e.party) return e.party;
  if (e.type !== 'party') return null;
  const text = `${e.name} ${e.id.replace(/-/g, ' ')}`;
  const hit = PARTY_WORDS.find(([re]) => re.test(text));
  if (!hit) return null;
  const labels = b ? ballotPartyLabels(b) : [];
  return labels.find((l) => l === hit[1]) || labels.find((l) => l.toLowerCase().includes(hit[1].toLowerCase())) || hit[1];
}
const labelCache = new WeakMap<Ballot, string[]>();
/* Party labels on partisan races here, from the normalized `parties` lists (never the display text). */
export function ballotPartyLabels(b: Ballot): string[] {
  let l = labelCache.get(b);
  if (!l) {
    const set = new Set<string>();
    for (const it of b.items) if (it.kind === 'contest' && !it.is_retention && isPartisan(it)) it.candidates.forEach((c) => c.parties.forEach((p) => { if (!/^(nonpartisan|unaffiliated|independent|no party.*|write-in|none)$/i.test(p)) set.add(p); }));
    l = [...set].sort();
    labelCache.set(b, l);
  }
  return l;
}
export interface PartyChoice { party: string; sources: Endorser[]; picks: number; nominees: number }
/* Every party on this ballot: with party sources that made picks, or with nominees. A-Z. None on a later
   election's ballot where no candidate carries a party (Chicago's city election): one ward's Democrats backing one
   alderperson isn't the Democratic Party's endorsement, so their pick is in the sources sheet and never behind "A party". */
export function partiesOnBallot(b: Ballot): PartyChoice[] {
  if (laterOf(b.places) && !ballotPartyLabels(b).length) return [];
  const map = new Map<string, PartyChoice>();
  const get = (p: string) => { let x = map.get(p); if (!x) { x = { party: p, sources: [], picks: 0, nominees: 0 }; map.set(p, x); } return x; };
  for (const e of b.endorsers) {
    if (e.type !== 'party') continue;
    const p = partyOf(e, b);
    if (!p) continue;
    const n = picksOnBallot(b, e.id);
    if (!n) continue;
    const x = get(p); x.sources.push(e); x.picks += n;
  }
  for (const it of b.items) {
    if (it.kind !== 'contest' || it.is_retention || !isPartisan(it)) continue;
    const seen = new Set<string>();
    it.candidates.forEach((c) => c.parties.forEach((p) => { if (ballotPartyLabels(b).includes(p) && !seen.has(p)) { seen.add(p); get(p).nominees++; } }));
  }
  return [...map.values()].sort((a, c) => a.party.localeCompare(c.party));
}

/* ---------- chips over the chosen list ---------- */
export type ChipState = 'on' | 'some' | 'off' | 'empty';
export function chipState(b: Ballot, key: ChipKey): ChipState {
  const members = chipMembers(b, key);
  const live = withPicks(b, members);
  const ids = new Set(chosenIds());
  const pool = live.length ? live : members;
  if (!pool.length) return 'empty';
  const on = pool.filter((e) => ids.has(e.id)).length;
  const st: ChipState = on === pool.length ? 'on' : on ? 'some' : 'off';
  return !live.length && st === 'off' ? 'empty' : st;
}
const defaultIds = (b: Ballot): string[] => b.endorsers.filter((e) => e.default_on).map((e) => e.id);
/* Write a list back, as null when it is exactly the defaults, so a link stays short and new
   default sources join on their own. A source you asked for that this ballot doesn't have right now (its
   preview hasn't answered since a reload, model/adds.ts heldIds) stays in your list, so a chip tapped
   meanwhile can't switch it off for you (the judge's "reload gap", Oct 28). */
export function setSources(b: Ballot, ids: string[]): void {
  const uniq = [...new Set(ids)].filter((id) => b.eById.has(id));
  const held = heldIds();
  const kept = held.size ? (S.b.sources || []).filter((id) => !b.eById.has(id) && held.has(id)) : [];
  const def = defaultIds(b);
  S.b.sources = !kept.length && uniq.length === def.length && def.every((id) => uniq.includes(id)) ? null : [...uniq, ...kept];
}
/* "Show endorsements" turned back on: the defaults, plus a source you asked for that's in your list but not on
   this ballot yet (its preview hasn't answered since a reload), so the switch can't drop it (Codex, Oct 28). */
export function backOn(b: Ballot): string[] | null {
  const held = heldIds();
  const kept = held.size ? (S.b.sources || []).filter((id) => !b.eById.has(id) && held.has(id)) : [];
  return kept.length ? [...defaultIds(b), ...kept] : null;
}
/* "Don’t show endorsements": no source on and no party, so every row shows just the choices. An option,
   never the default (Kevin, Oct 20); turning on any chip or a party ends it. On the first page
   before a ZIP, the same reading of the choices kept so far. */
export const noEndorsements = (): boolean => !S.b.party && chosenIds().length === 0;
/* Turned off by you, that is: a ballot no newspaper has endorsed on yet (Chicago's of Feb 23, in December) has nothing on
   to start, so its switch is on, its groups show, and it asks you to pick one. */
export const endsOff = (): boolean => noEndorsements() && S.b.sources !== null;
export const noPapers = (b: Ballot): boolean => !defaultIds(b).length;
export const doorNone = (): boolean => !S.door.party && !Object.values(S.door.chips).some(Boolean);
export function toggleChip(b: Ballot, key: ChipKey): boolean {
  const st = chipState(b, key);
  const members = chipMembers(b, key).map((e) => e.id);
  const cur = chosenIds();
  const turnOn = st !== 'on';
  setSources(b, turnOn ? [...cur, ...members] : cur.filter((id) => !members.includes(id)));
  return turnOn;
}
/* The party lens: turning a party on adds its sources (and remembers the party, whose candidates
   "Fill in my ballot with their picks" fills first); off removes them. */
export function setParty(b: Ballot, party: string | null): void {
  const prev = S.b.party;
  const cur = chosenIds();
  const ids = (p: string | null) => (p ? (partiesOnBallot(b).find((x) => x.party === p)?.sources || []).map((e) => e.id) : []);
  const drop = ids(prev);
  setSources(b, [...cur.filter((id) => !drop.includes(id)), ...ids(party)]);
  S.b.party = party;
}
