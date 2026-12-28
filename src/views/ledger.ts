/* The ledger: your ballot as a calm list of rows in printed-ballot order, a verdict column down
   the right edge, section bands that fold when you're done, and the bottom bar.
   Test hooks (a contract with tests/e2e.mjs and tests/sweep.mjs; keep them):
     id="i-<item id>" + data-item on every item, data-undecided on undecided rows,
     data-q="<group key>" on district questions, data-act on every control,
     .sec[data-sec] with .sec-count, .unopp .disc for unopposed races, .bar-txt in the bar. */
import type { Contest, HeadsUp, Item, Measure, PlaceBundle } from '../types';
import { S, isExample, type BallotState } from '../state';
import {
  SECTIONS, type SectionKey, type Entry, type Group, entriesBySection, status, isDecision, sectionOf, decisionItems, isMultiJudge, isMaybe,
  OTH_KEY, otherSchools, othOpen, unclaimed, pageWalk, contestDistrict, sameSeat,
} from '../ballot';
import { andList, esc, hash, plural } from '../util';
import { rowTitle, measureTag, courtGroup, cleanOffice, optionLabel, shortTitle } from '../model/labels';
import { verdict, type Verdict } from '../model/tally';
import { canUndo } from '../model/bulk';
import { FOUND_ONLY, CHECKING, addressKinds } from '../model/address';
import { judgeBatch, judicialReview, judgesLead, judgesRule } from '../model/judges';
import { ext, sampleBallot, isOpen, escP, leadRest, reportAttrs, HIDE, safeURL } from './common';
import { lensSummary } from './lens';
import { covOf } from '../model/coverage';
import { cardShows, cardAsks, headCovHTML } from './coverage';
import { noEndorsements } from '../model/lens';
import { addrHTML } from './mast';
import { messages } from './pass';
import { openHTML, censusSettles, addressSettles } from './open';
import { districtKey, mapCounty, seatless } from '../model/maps';
import { nextStep, afterPolls } from '../model/plan';
import { nearNow, fmtMiles } from '../model/sites';
import { laterOf } from '../model/elections';
import { outcomeNote, resultOf, resCol, noResCol, resultsOn, resultsMode, hasNumbers, footInfo, ballotSources, sourceDown, progressOf, fmtTime, checkedAt, figure, R, hideDecidedNow, labelWords, type ResCol } from '../model/results';
import { figureHTML } from './figure';

/* ---------- names ---------- */
export function countyName(p: PlaceBundle): string {
  if (p.county_label) return p.county_label;
  const names = p.counties.map((x) => x.replace(/\s*\([^)]*\)/g, '').replace(/\s+County$/i, '').trim()).filter(Boolean);
  if (!names.length) return 'County';
  // A city in more than one county names them all: "Travis, Williamson and Hays counties".
  if (names.length > 1) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} counties`;
  const c = p.counties[0].replace(/\s*\([^)]*\)/g, '').trim();
  if (/district of columbia/i.test(c)) return 'District of Columbia';
  return /\b(county|city|parish|borough)$/i.test(c) ? c : `${c} County`;
}
export function sectionTitle(sec: SectionKey): string {
  const b = S.ballot!;
  const one = b.places.length === 1 ? b.places[0] : null;
  switch (sec) {
    case 'federal': return 'Federal offices';
    case 'state': return b.st === 'DC' ? 'District offices' : `${b.stateName} offices`;
    case 'judicial': return 'Judges';
    case 'county': return one ? countyName(one) : 'County';
    case 'city': return b.st === 'DC' ? 'Local offices' : one ? one.label.replace(/\s*\(.*\)$/, '') : 'City';
    case 'school': return 'Schools';
    case 'special_district': return 'Other local districts';
    default: return 'Ballot measures';
  }
}
function sectionSub(sec: SectionKey): string {
  const b = S.ballot!;
  if (sec === 'judicial') {
    return judgesRule();
  }
  if ((sec === 'city' || sec === 'county' || sec === 'school' || sec === 'special_district') && b.places.length > 1) return `Some apply only in ${b.places.map((p) => p.label).join(' or ')}`;
  return '';
}

/* ---------- heads-up notes, each shown once where it applies ----------
   A note can wait on what we know about you (Kevin, Nov 3: a 645-character "which county" note under the
   precinct his address had just found). `until_close`: how to mark or bring the ballot, gone once the polls close
   ("Your ballot has two cards. Check all four sides." sat over the results until Dec 24). `zips`: only for a voter whose ZIP is in the list, or whose ZIP we
   don't know (on a later election's ballot, only the listed ones). `until_address`: a note about which page or county you're on, gone once an address lookup has
   placed this ballot (S.b.addrNote, which only a lookup sets). At the top of the ballot such a note is a
   quiet line in the address box, beside the button that settles it (addrBoxHTML), not a callout. */
export const headsShows = (h: HeadsUp, b: BallotState = S.b): boolean =>
  !(h.until_address && b.addrNote) && !(h.until_close && afterPolls(S.ballot?.howto)) && !(h.zips && h.zips.length && (b.zip ? !h.zips.includes(b.zip) : !!laterOf(S.ballot?.places)));
function headsAt(applies: string): HeadsUp[] {
  const b = S.ballot!;
  const all = [...(b.howto.heads_up || []), ...b.places.flatMap((p) => p.heads_up || [])];
  const seen = new Set<string>();
  return all.filter((h) => h.applies_to === applies && headsShows(h) && !seen.has(h.text) && seen.add(h.text));
}
export const headsUp = (applies: string): string[] => headsAt(applies).map((h) => h.text);
export const headsHTML = (list: string[]): string => list.map((t) => `<p class="heads"><b>Heads up:</b> ${escP(t)}</p>`).join('');

/* ---------- the verdict column ---------- */
export function verdictHTML(v: Verdict): string {
  if (v.kind === 'none' && !v.main) return '<span class="vd none blank"></span>';
  const cls = `${v.kind === 'mine' ? 'done' : v.kind === 'review' ? `review ${v.tone || ''}` : v.kind}${v.shade ? ` ${v.shade}` : ''}`;
  const sub = v.sub;
  const label = v.kind === 'mine' ? 'Your pick: ' : v.kind === 'review' ? 'Official review: ' : v.kind === 'agree' ? (v.shade === 'one' ? 'Endorsed by one source: ' : 'Your sources agree: ') : v.kind === 'split' ? 'Your sources disagree: ' : '';
  // "Tucker 1" keeps its name and number together where it fits; the comma rides with the pair before it,
  // so a wrapped line never starts with one.
  const main = v.kind === 'split' ? v.main.split(', ').map((p, i, a) => `<span class="nw">${esc(p)}${i < a.length - 1 ? ',' : ''}</span>`).join(' ') : esc(v.main);
  return `<span class="vd ${cls}"><span class="m"><span class="vh">${label}</span>${main}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ''}</span>`;
}
/* Once the polls close and the results file is read (Nov 3, results Phase 1): the leader and share ("Paxton 51%"), the
   status word ("counting", "unofficial", "official"), and your pick in gold ink ("Your pick: Talarico"). No new color:
   results are ink, gold stays your pick. Your sources' verdict moves inside the open row (open.ts). */
export function resColOf(it: Item): ResCol | null {
  const r = resultOf(it);
  return r ? resCol(it, r) : noResCol(it);
}
/* A link column (overnight): the office's own results page, as a real link. A link can't sit inside the row's button,
   so the button keeps an empty column (its rule line) and the link sits over it in the same grid cell (.row.has-go). */
const GO = '<svg class="go-a" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3.5 2.5h6v6M9.5 2.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export function resColHTML(it: Item, c = resColOf(it)): string | null {
  if (!c) return null;
  if (c.kind === 'link') return '<span class="vd res go" aria-hidden="true"></span>';
  const cls = c.kind === 'num' ? 'res' : `res none${c.kind === 'wait' ? ' wait' : ''}`;
  return `<span class="vd ${cls}"><span class="m">${esc(c.main)}</span>${c.sub ? `<span class="s">${esc(c.sub)}</span>` : ''}${c.area ? `<span class="s ar">${esc(c.area)}</span>` : ''}${c.pick ? `<span class="p">${esc(c.pick)}</span>` : ''}</span>`;
}
const goHTML = (it: Item, c: ResCol | null): string => (c && c.kind === 'link' && c.url && safeURL(c.url)
  ? `<a class="vd-go" href="${esc(safeURL(c.url))}" target="_blank" rel="noopener" data-fk="go-${esc(it.id)}"><span class="m">${lastWordWith(c.main, GO)}</span></a>` : '');
/* The arrow rides with the last word, so it never wraps onto a line by itself. */
const lastWordWith = (t: string, icon: string): string => { const i = t.lastIndexOf(' '); return `${esc(t.slice(0, i + 1))}<span class="go-w">${esc(t.slice(i + 1))}${icon}</span>`; };
const qVerdict = (main: string, sub = ''): string => `<span class="vd q"><span class="m">${esc(main)}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ''}</span>`;

/* ---------- rows ---------- */
function titleHTML(it: Item, tags = ''): string {
  const r = rowTitle(it);
  if (it.kind === 'measure') {
    // The number, then the measure's short name ("Park bonds"); a long summary is cut to a lead.
    const tag = measureTag(it);
    const name = it.short_title ? shortTitle(it) : leadRest(r.sub || r.title, 40)[0];
    // A short title is a name, so it is never clipped; a summary lead still is.
    const named = it.short_title ? ' named' : '';
    if (tag && tag.length <= 4) return `<span class="ttl is-m"><span class="num">${esc(tag)}</span><span class="t"><span class="t-sum${named}">${esc(name)}</span>${tags}</span></span>`;
    const sub = shortTitle(it) || (r.sub ? leadRest(r.sub, 40)[0] : '');
    return `<span class="ttl is-m-long"><span class="t"><b>${esc(r.title)}</b>${sub ? `<small class="t-sum${named}">${esc(sub)}</small>` : ''}${tags}</span></span>`;
  }
  return `<span class="ttl"><span class="t"><b>${esc(r.title)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}${tags}</span></span>`;
}
/* The chevron column: a row opens and closes in place. */
const CHEV = '<span class="cv" aria-hidden="true"><svg class="chev" viewBox="0 0 14 14"><path d="M2 5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></span>';
export function rowHTML(it: Item): string {
  const s = status(it);
  const b = S.ballot!;
  const open = S.ui.row === it.id;
  const decided = s === 'decided' || s === 'auto' || s === 'skipped';
  let vd: string;
  // Once the polls close, the column is results only (resColOf), whatever the file holds.
  const rc = resultsMode() ? resColOf(it) : null;
  const go = goHTML(it, rc);
  // The candidates depend on your exact address, so they aren't in this guide: your sample ballot has them.
  if (s === 'info' && !rc) vd = '<span class="vd none"><span class="m">On your sample ballot</span></span>';
  else vd = resColHTML(it, rc) ?? verdictHTML(verdict(it));
  const tags: string[] = [];
  if (b.onlyIn[it.id]) tags.push(`Only in ${b.onlyIn[it.id].join(', ')}`);
  else if (isMaybe(it.id)) tags.push('Maybe on your ballot');
  const cls = ['row', decided ? 'is-done' : '', open ? 'is-open' : '', s === 'info' ? 'is-info' : '', S.ui.keep === it.id ? 'just' : '', go ? 'has-go' : ''].filter(Boolean).join(' ');
  return `<li class="${cls}" id="i-${esc(it.id)}" data-item="${esc(it.id)}"${s === 'open' ? ' data-undecided' : ''}${S.ui.beat === it.id ? ' data-beat' : ''}>
    <button class="row-hd" data-act="row" data-id="${esc(it.id)}" aria-expanded="${open}" data-fk="row-${esc(it.id)}">
      <span class="mk" aria-hidden="true"><i></i></span>${titleHTML(it, tags.length ? `<span class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>` : '')}${vd}${CHEV}</button>${go}
    ${open ? openHTML(it) : ''}
  </li>`;
}
export const qId = (g: Group): string => `q-${hash(g.key)}`;
/* What a voter calls the area this question is about: Chicago's alderpersons have wards, everything else here a district. */
export const areaWord = (g: Group): string => (g.members.every((id) => /^Ward \d/.test((S.ballot!.byId.get(id) as Contest).district || '')) ? 'ward' : 'district');
/* A district question's line under its title: "Depends on your address" while "Use my address" can
   still answer it; otherwise the sample ballot is what settles it (Kevin, Oct 20: after a lookup,
   "depends on your address" on every row it couldn't settle read as "your address wasn't enough"). */
const qSub = (g: Group): string => (!S.b.addrNote && addressSettles(S.ballot!.byId.get(g.members[0]) as Contest) ? 'Depends on your address' : 'Your official sample ballot shows which');
function questionHTML(g: Group): string {
  const open = S.ui.row === `q:${g.key}`;
  return `<li class="row is-q${open ? ' is-open' : ''}" id="${qId(g)}" data-q="${esc(g.key)}" data-undecided>
    <button class="row-hd" data-act="row" data-id="${esc(`q:${g.key}`)}" aria-expanded="${open}" data-fk="row-${qId(g)}">
      <span class="mk" aria-hidden="true"><i></i></span><span class="ttl"><span class="t"><b>${esc(cleanOffice(g.office))}</b><small>${qSub(g)}</small></span></span>
      ${qVerdict(`Pick your ${areaWord(g)}`)}${CHEV}</button>
    ${open ? questionBodyHTML(g) : ''}
  </li>`;
}
/* Every district finder that matches this office, across the ballot's places, once per link:
   a place in three counties (Austin) needs each county's page. */
export function findersFor(g: Group): { label: string; url: string }[] {
  const b = S.ballot!;
  const out: { label: string; url: string }[] = [];
  const office = g.office.toLowerCase();
  for (const p of b.places) for (const f of p.district_finders || []) {
    if (office.includes(f.office_match.toLowerCase()) && !out.some((x) => x.url === f.url)) out.push(f);
  }
  return out;
}
/* The district a question's races all belong to, when its office names one a voter may live
   outside of entirely: a school district ("Del Valle ISD Trustee") or a utility district. Null for
   offices every voter here has one of (U.S. Representative, City Council). */
const ENTITY = /([A-Z][\w.'’-]*(?:\s+[A-Z][\w.'’-]*)*?\s+(?:C?ISD|Independent School District|Unified School District|Union High School District|School District|Community College District|People['’]s Utility District))\b/;
export function districtEntity(office: string): string | null {
  const m = office.match(ENTITY);
  return m ? m[1].trim() : null;
}
/* The question's last answer: none of its districts is yours. */
export const noneLabel = (g: Group): string => {
  const e = districtEntity(g.office);
  return e ? `I’m not in ${e}` : 'Not in any of these';
};
/* Under a district question, one line of links: the sample ballot first (it settles every race), then
   the district finders, each page once (UX walk, Oct 20: five links in a row, two of them the same page, the one
   most people need last). When the sample ballot is one county's finder, that finder leads instead,
   with its county's name, since a place across county lines has one finder per county. */
function dqHelpHTML(finders: { url: string; label: string }[], sb: { url: string; label: string } | null): string {
  const seen = new Set<string>();
  const once = finders.filter((f) => !seen.has(f.url) && !!seen.add(f.url));
  const inFinders = !!sb && seen.has(sb.url);
  const list = inFinders ? [...once.filter((f) => f.url === sb!.url), ...once.filter((f) => f.url !== sb!.url)] : once;
  // The sample ballot as a plain link, first: the head's notice has the one button for it (Kevin, Oct 25).
  const all = [...(sb && !inFinders ? [{ url: sb.url, label: 'Official sample ballot' }] : []), ...list];
  return all.length ? `<p class="dq-help">${all.map((f) => ext(f.url, f.label)).join('<span class="dot" aria-hidden="true"> · </span>')}</p>` : '';
}
function questionBodyHTML(g: Group): string {
  const b = S.ballot!;
  // The count is the whole place's, not your ZIP's: say so ("Houston has 24 of these").
  const where = () => (b.places.length === 1 ? b.places[0].label.replace(/\s*\(.*\)$/, '') : b.places.length ? 'Your area' : b.stateName);
  // In number order, as a sample ballot lists them (the data keeps its own order: 10, 11, 27, 37, 31).
  const num = (c: Contest) => contestDistrict(c).n ?? Infinity;
  const members = g.members.map((id) => b.byId.get(id) as Contest).sort((x, y) => num(x) - num(y));
  // Two seats of one district ("District 32, Position 1" and "Position 2"; "Precinct 1, Place 1" and
  // "Place 2") are one choice: the district.
  const choices = members.filter((c, k) => !members.slice(0, k).some((x) => sameSeat(x, c)));
  const finders = findersFor(g);
  const sb = sampleBallot();
  return `<div class="ob dq">
    <h3 class="dq-h">Pick your ${areaWord(g) === 'ward' ? 'ward' : `${esc(cleanOffice(g.office))} district`}</h3>
    <p class="ob-lede">${esc(where())} has ${choices.length} ${areaWord(g) === 'ward' ? 'wards' : 'of these districts'}. Your official sample ballot lists yours.</p>
    <div class="opts">${addressSettles(members[0]) && !S.b.addrNote ? `<button class="opt opt-addr" data-act="addr-open" data-fk="dq-addr"><b>Use my address</b><small>${censusSettles(members[0]) ? 'The Census lookup finds it for you' : 'Your address finds it on the official map'}</small></button>` : ''}${choices.map((c) => { const [l, sub] = optionLabel(c); return `<button class="opt" data-act="district" data-g="${esc(g.key)}" data-v="${esc(c.id)}" data-fk="d-${esc(c.id)}"><b>${esc(choices.length < members.length ? seatless(l) : l)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`; }).join('')}
      <button class="opt opt-unsure" data-act="district" data-g="${esc(g.key)}" data-v="*" data-fk="d-${hash(g.key)}-x">${resultsMode() ? `<b>Show all ${members.length}</b><small>See each one’s count, marked “Maybe on your ballot”</small>` : `<b>Not sure? Skip for now</b><small>Show all ${members.length}, each marked “Maybe on your ballot”</small>`}</button>
      <button class="opt opt-unsure" data-act="district" data-g="${esc(g.key)}" data-v="none" data-fk="d-${hash(g.key)}-n"><b>${esc(noneLabel(g))}</b></button></div>
    ${dqHelpHTML(finders, sb)}
  </div>`;
}
function glineHTML(g: Group): string {
  const b = S.ballot!;
  const ans = S.b.districts[g.key];
  // "none": you said none of them is yours, or your address matched none of them.
  // "Not sure" shows every race: a district with two seats (a Dallas JP precinct's two places) counts twice,
  // so the line counts races then, not districts (Codex on #24).
  const districts = g.members.filter((m, k) => !g.members.slice(0, k).some((x) => sameSeat(b.byId.get(x), b.byId.get(m)))).length;
  const v = ans === '*' ? `showing all ${g.members.length} ${districts < g.members.length ? 'races' : 'districts'}` : ans === 'none' ? 'Not on your ballot' : (() => { const c = b.byId.get(ans) as Contest | undefined; return c ? (g.members.some((m) => sameSeat(c, b.byId.get(m))) ? seatless(optionLabel(c)[0]) : optionLabel(c)[0]) : ''; })();
  return `<li class="row gline" id="${qId(g)}"><div class="gl-in"><span class="gl-t">${esc(cleanOffice(g.office))}: <b>${esc(v)}</b></span>
    <button class="linkbtn" data-act="district-change" data-g="${esc(g.key)}" data-fk="dc-${qId(g)}">Change</button></div></li>`;
}
/* Races the guide knows aren't on your ballot: a "may apply" race you or your address took off, or a
   district question answered "none". They leave their sections (Kevin, Oct 20: "if they're not on
   their ballot, we just shouldn't show them") for one line at the bottom of the ballot (offHTML). */
export const offEntry = (e: Entry): boolean => e.t === 'notmine' || (e.t === 'groupline' && S.b.districts[e.group.key] === 'none');
/* "Not on your ballot: Pflugerville ISD Trustee, Leander ISD Trustee and 2 more." Open, each has
   "It's on my ballot", the other half of the "It's not on my ballot" that took it off. */
export function offHTML(): string {
  const b = S.ballot;
  if (!b) return '';
  const rows: { name: string; html: string }[] = [];
  const by = entriesBySection();
  // Whose race it is, when a county's district map claims it: "Travis County Justice of the Peace", so
  // a voter in another county isn't told they have no JP race (Oct 21 review).
  const whose = (name: string, c: Item): string => {
    const k = mapCounty(b, c);
    if (!k || new RegExp(`\\b${k}\\b`, 'i').test(name)) return name;
    return /^County\b/.test(name) ? `${k} ${name}` : `${k} County ${name}`;
  };
  // An office that still has a race on the ballot (Austin ISD's at-large seat) is named as its district seats.
  const shown = new Set(b.items.filter((it) => it.kind === 'contest' && !b.groupOf[it.id] && !S.b.notMine.includes(it.id)).map((it) => cleanOffice((it as Contest).office)));
  for (const [sec] of SECTIONS) for (const e of by.get(sec) || []) {
    if (e.t === 'notmine') {
      const it = b.byId.get(e.id)!;
      const r = rowTitle(it);
      rows.push({ name: it.kind === 'contest' ? whose(cleanOffice(it.office), it) : r.title, html: `<li class="off-row" id="off-${esc(it.id)}"><span class="off-t">${esc(whose(r.title, it))}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span><button class="linkbtn" data-act="notmine-undo" data-id="${esc(it.id)}" data-fk="on-${esc(it.id)}">It’s on my ballot</button></li>` });
    } else if (e.t === 'groupline' && S.b.districts[e.group.key] === 'none') {
      const g = e.group;
      const name = whose(cleanOffice(g.office), b.byId.get(g.members[0])!);
      rows.push({ name: shown.has(cleanOffice(g.office)) ? `${name} (district seats)` : name, html: `<li class="off-row" id="off-${qId(g)}"><span class="off-t">${esc(name)}<small>${g.members.length} districts</small></span><button class="linkbtn" data-act="district-change" data-g="${esc(g.key)}" data-fk="dc-${qId(g)}">It’s on my ballot</button></li>` });
    }
  }
  if (!rows.length) return '';
  // One name per office: "Leander ISD Trustee", not each of its places.
  const names = [...new Set(rows.map((r) => r.name.replace(/,\s*(Place|Position|Seat|District|Precinct)\s+\S+$/i, '')))];
  const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : andList(names);
  const open = isOpen('off');
  return `<section class="offlist wrap" id="off" aria-label="Not on your ballot"><button class="disc" data-act="open" data-k="off" aria-expanded="${open}" data-fk="off"><b>Not on your ballot:</b> ${esc(list)}.</button>
    ${open ? `<ul class="off-list">${rows.map((r) => r.html).join('')}</ul>` : ''}</section>`;
}
function unoppHTML(sec: SectionKey, list: Contest[]): string {
  if (!list.length) return '';
  const k = `unopp-${sec}`;
  const b = S.ballot!;
  return `<li class="row unopp"><button class="disc" data-act="open" data-k="${k}" aria-expanded="${isOpen(k)}" data-fk="${k}">${plural(list.length, 'unopposed race')}${resultsMode() ? '' : '. Nothing to decide'}.</button>
    ${isOpen(k) ? `<ul class="unopp-list">${list.map((c) => {
      const k1 = c.candidates[0];
      const r = rowTitle(c);
      return `<li id="i-${esc(c.id)}" data-item="${esc(c.id)}"><span class="u-t">${esc(r.title)}${r.sub ? `, ${esc(r.sub)}` : ''}</span> <b>${esc(k1.name)}</b>${k1.challenged ? ' (challenged, not settled yet)' : ''}${k1.party ? ` <span class="py">${esc(k1.party)}</span>` : ''}${b.mayApply.has(c.id) && !(S.b.mine || []).includes(c.id) ? ' <span class="tag">Maybe on your ballot</span>' : ''}</li>`;
    }).join('')}</ul>` : ''}</li>`;
}

/* ---------- sections ---------- */
/* A band's "N of M decided", by the one counting rule (ballot.ts): a district question is one race
   until it's answered, and an unclaimed race in the closed "Other school districts" fold isn't one. */
export function sectionTally(entries: Entry[]): { done: number; total: number; unopp: number } {
  const b = S.ballot!;
  const shut = unclaimed();
  let done = 0, total = 0, unopp = 0;
  for (const e of entries) {
    if (e.t === 'question') { total++; continue; }
    if (e.t !== 'item') continue;
    const s = status(b.byId.get(e.id)!);
    if (s === 'unopposed') { unopp++; continue; }
    if (!isDecision(s) || shut.has(e.id)) continue;
    total++;
    if (s !== 'open') done++;
  }
  return { done, total, unopp };
}
export function sectionCount(entries: Entry[]): string {
  const { done, total, unopp } = sectionTally(entries);
  return total ? `${done} of ${total} decided` : unopp ? 'Nothing to decide' : '';
}
/* Done: something decided and nothing left by the count. */
function sectionDone(entries: Entry[]): boolean {
  const { done, total } = sectionTally(entries);
  return total > 0 && done === total;
}
/* A section folds to its band when you folded it, or when it's done: then it stays folded until you
   open it (its band or its count), which under "Hide races I've decided" means showing its decided
   rows. Never while it holds the open row, or the row in its beat. */
export const sectionFolded = (sec: SectionKey, entries: Entry[]): boolean => {
  if (entries.some((e) => e.t === 'item' && (e.id === S.ui.row || e.id === S.ui.beat))) return false;
  if (S.ui.folded.has(sec)) return true;
  // Once results show, a finished section stays open: its rows carry the numbers now (Nov 3, results Phase 1).
  if (!sectionDone(entries) || resultsOn()) return false;
  return !(hideDecidedNow() ? S.ui.reveal.has(sec) : S.ui.unfolded.has(sec));
};
/* The band's count, "2 of 5 decided", is a button with a word after it (Kevin, Oct 20: "a quick and
   easy way to expand and hide is tapping any of those numbers"). Under "Hide races I've decided" it
   shows or hides the section's decided rows (and a finished section's band opens with them);
   otherwise it folds or unfolds the section, as the band does. With nothing to show or hide (no
   races, or none decided yet under the filter) it's just the count. render.ts repaints it after a
   pick. */
export function countHTML(sec: SectionKey, entries: Entry[], folded = sectionFolded(sec, entries)): string {
  const t = sectionTally(entries);
  // Once results show, the band drops "N of M decided" (every row is about the count now) and keeps Hide (DESIGN 3b).
  if (resultsOn()) return `<button class="sec-r sec-cb" data-act="sec-count" data-sec="${sec}" aria-expanded="${!folded}" data-fk="secn-${sec}"><span class="sec-count"></span><span class="sec-edit">${folded ? 'Show' : 'Hide'}</span></button>`;
  const count = sectionCount(entries);
  if ((!t.total && !folded) || (hideDecidedNow() && !folded && !t.done)) return count ? `<span class="sec-r"><span class="sec-count">${esc(count)}</span></span>` : '';
  const open = hideDecidedNow() ? !folded && S.ui.reveal.has(sec) : !folded;
  return `<button class="sec-r sec-cb" data-act="sec-count" data-sec="${sec}" aria-expanded="${open}" data-fk="secn-${sec}"><span class="sec-count">${esc(count)}</span> <span class="sec-edit">${open ? 'Hide' : 'Show'}</span></button>`;
}
function foldSummary(entries: Entry[]): string {
  const b = S.ballot!;
  const bits: string[] = [];
  let keep = 0, remove = 0;
  for (const e of entries) {
    if (e.t !== 'item') continue;
    const it = b.byId.get(e.id)!;
    if (!isDecision(status(it))) continue;
    if (it.kind === 'contest' && it.is_retention) {
      const ks = isMultiJudge(it) ? it.candidates.map((c) => S.b.picks[`${it.id}|${c.name}`]) : [S.b.picks[it.id]];
      ks.forEach((v) => { if (v === 'YES') keep++; else if (v === 'NO') remove++; });
      continue;
    }
    const v = verdict(it);
    if (v.kind === 'mine') bits.push(v.main);
  }
  // The summary starts with a capital: "Keep 2, remove 1", or "Remove 1" when nothing is kept.
  if (keep || remove) bits.unshift([keep ? `Keep ${keep}` : '', remove ? `${keep ? 'remove' : 'Remove'} ${remove}` : ''].filter(Boolean).join(', '));
  return bits.join(', ');
}

/* Long judge sections fold by court: one heading per court, opened on demand. */
const GROUP_AT = 24;
interface Block { key: string; label: string; entries: Entry[] }
function blocks(sec: SectionKey, entries: Entry[]): Block[] | null {
  if (sec !== 'judicial') return null;
  const b = S.ballot!;
  const rows = entries.filter((e) => e.t !== 'item' || status(b.byId.get(e.id)!) !== 'unopposed');
  if (rows.length <= GROUP_AT) return null;
  const out: Block[] = [];
  for (const e of rows) {
    if (e.t === 'asked') continue; // measures only
    const id = e.t === 'question' || e.t === 'groupline' ? e.group.members[0] : e.id;
    const it = b.byId.get(id) as Contest;
    const label = courtGroup(it);
    const last = out[out.length - 1];
    if (last && last.label === label) last.entries.push(e);
    else out.push({ key: `${sec}|${label}`, label, entries: [e] });
  }
  return out;
}
/* Court group counts, for updating the headings after one pick without repainting the section. */
export function groupCounts(sec: SectionKey): [string, string][] {
  const bl = blocks(sec, entriesBySection().get(sec) || []);
  return bl ? bl.map((g) => [g.key, sectionCount(g.entries)]) : [];
}
/* The questions only some of this ballot's voters are asked, until it knows which voter this is (ballot.ts askedHere). */
function askedHTML(ids: string[]): string {
  const g = S.ballot!.groups.find((x) => S.b.districts[x.key] === undefined && ids.some((id) => (S.ballot!.byId.get(id) as Measure).only_in!.some((o) => x.members.some((m) => districtKey((S.ballot!.byId.get(m) as Contest).district || '') === districtKey(o.district)))));
  return `<li class="row asked"><div class="gl-in"><span class="gl-t"><b>${plural(ids.length, 'more question')}</b> ${ids.length === 1 ? 'is' : 'are'} only on some ballots. Your address or your ${esc(g ? cleanOffice(g.office).toLowerCase() === 'alderperson' ? 'ward' : 'district' : 'district')} shows if you get one.</span>
    <button class="linkbtn" data-act="${S.b.addrNote && g ? 'goto' : 'addr-open'}"${S.b.addrNote && g ? ` data-q="${esc(g.key)}"` : ''} data-fk="asked">${S.b.addrNote && g ? 'Pick yours' : 'Use my address'}</button></div></li>`;
}
function entryHTML(e: Entry): string {
  const b = S.ballot!;
  if (e.t === 'question') return questionHTML(e.group);
  if (e.t === 'groupline') return glineHTML(e.group);
  if (e.t === 'notmine') return ''; // at the bottom (offHTML)
  if (e.t === 'asked') return askedHTML(e.ids);
  return rowHTML(b.byId.get(e.id)!);
}
/* "Hide races I've decided" hides a row once it is decided, except the open one, the one in its beat
   (it shows its pick for a moment, then folds away: actions.ts) and every row of a section whose
   decided rows you asked to see (its count, tapped). render.ts uses the same rule for one-row
   repaints. */
export const hiddenByOnly = (e: Entry, sec: SectionKey): boolean => {
  // After the close every row carries its count, so the filter hides nothing (model/results.ts hideDecidedNow).
  if (!hideDecidedNow()) return false;
  if (e.t === 'question' || e.t === 'asked' || S.ui.reveal.has(sec)) return false;
  if (e.t !== 'item') return true;
  if (e.id === S.ui.beat || e.id === S.ui.row) return false;
  return status(S.ballot!.byId.get(e.id)!) !== 'open';
};
/* The fold helpers live with the counting rule in ballot.ts; the cheat sheet and tests read them here too. */
export { OTH_KEY, otherSchools, othOpen };
/* Every choice and district question in the order the page draws them, for "Next": see pageWalk. */
export function pageOrder(): { key: string; done: boolean; folded?: boolean }[] {
  return pageWalk().map((x) => ({ key: x.key, done: x.done, ...(x.folded ? { folded: true } : {}) }));
}
/* "Klein ISD" from "Klein ISD Trustee, Position 6": the district's own name, for the fold line. */
const districtName = (c: Contest): string => {
  const m = c.office.match(/^(.*?\b(?:ISD|CISD|School District|Unified|Public Schools|Schools))\b/i);
  return (m ? m[1] : c.office.replace(/\s+(Board of Trustees|Trustee|Board Member|School Board).*$/i, '')).trim();
};
function rowsHTML(sec: SectionKey, entries: Entry[]): string {
  const b = S.ballot!;
  const out: string[] = [];
  let lastJur = '';
  const unopp: Contest[] = [];
  const one = (e: Entry) => {
    if (e.t === 'item') {
      const it = b.byId.get(e.id)!;
      if (status(it) === 'unopposed') { unopp.push(it as Contest); return; }
      if (sec === 'measures' && it.kind === 'measure' && it.jurisdiction !== lastJur) {
        lastJur = it.jurisdiction;
        // The district's name, with its own scope note under it when it covers only part of the
        // place ("northwest Harris County, including part of northwest Houston").
        const note = b.mayApply.has(it.id) ? (it.jurisdiction.match(/\(([^)]*)\)/) || [])[1] : '';
        out.push(`<li class="subhd">${escP(it.jurisdiction.replace(/\s*\([^)]*\)/g, ''))}${note ? `<small>${escP(note.charAt(0).toUpperCase() + note.slice(1))}</small>` : ''}</li>`);
      }
    }
    if (hiddenByOnly(e, sec)) return;
    out.push(entryHTML(e));
  };
  // Other school districts' races (Round Rock, Pflugerville and Leander ISD seats on an East
  // Austin ballot) fold into one row where the first of them would be; open, they list there.
  if (sec === 'school') {
    const oth = otherSchools(entries);
    if (oth.length) {
      const k = OTH_KEY;
      const open = othOpen(oth);
      const names = [...new Set(oth.map((e) => districtName(b.byId.get((e as { id: string }).id) as Contest)))];
      const live = oth.filter((e) => e.t === 'item');
      const city = b.places.length === 1 ? b.places[0].label.replace(/\s*\(.*\)$/, '') : 'your area';
      let placed = false;
      entries.forEach((e) => {
        if (!oth.includes(e)) { one(e); return; }
        if (!placed) {
          placed = true;
          const decided = live.filter((x) => x.t === 'item' && status(b.byId.get(x.id)!) !== 'open').length;
          const ct = !live.length ? 'none on your ballot' : decided ? `${decided} of ${live.length} decided` : plural(live.length, 'race');
          out.push(`<li class="grp oth"><button class="grp-hd" data-act="grp" data-g="${k}" aria-expanded="${open}" data-fk="g-oth"><span class="grp-t">Other school districts that touch ${esc(city)}<small>${esc(names.join(', '))}. Open only if one of them is yours.</small></span><span class="grp-ct">${esc(ct)}</span></button></li>`);
          if (open && live.length) out.push(`<li class="oth-none"><button class="mini quiet" data-act="notmine-oth" data-fk="oth-none">None of these are on my ballot</button></li>`);
        }
        if (open && !hiddenByOnly(e, sec)) out.push(entryHTML(e).replace('<li class="row', '<li data-fold="oth" class="row'));
      });
      return `<ol class="rows">${out.join('')}${unoppHTML(sec, unopp)}</ol>`;
    }
  }
  const bl = blocks(sec, entries);
  if (bl) {
    for (const g of bl) {
      // Only a long run of one court earns a heading that folds; short runs just list their rows.
      if (g.entries.length < 5) { g.entries.forEach(one); continue; }
      const open = S.ui.unfolded.has(g.key) || g.entries.some((e) => e.t === 'item' && e.id === S.ui.row);
      const cnt = sectionCount(g.entries);
      out.push(`<li class="grp"><button class="grp-hd" data-act="grp" data-g="${esc(g.key)}" aria-expanded="${open}" data-fk="g-${hash(g.key)}"><span class="grp-t">${esc(g.label)}</span><span class="grp-ct">${esc(cnt)}</span></button></li>`);
      if (open) g.entries.forEach(one);
    }
    entries.filter((e) => e.t === 'item' && status(b.byId.get(e.id)!) === 'unopposed').forEach(one);
  } else entries.forEach(one);
  return `<ol class="rows">${out.join('')}${unoppHTML(sec, unopp)}</ol>`;
}
function judgeToolsHTML(): string {
  const jr = judicialReview();
  const batch = afterPolls(S.ballot?.howto) ? null : judgeBatch(); // no filling in once the polls close
  const k = 'jr-more';
  const parts: string[] = [];
  // The plain answer first, the process and any section notes one tap away (the notes repeated
  // the rule on the band and the paragraph under it).
  const lead = judgesLead();
  if (jr && (lead || jr.what_the_rating_means || jr.who_reviews)) {
    const more = [
      headsHTML(headsUp('section:judicial')),
      jr.what_the_rating_means && lead ? `<p><b>What the rating means.</b> ${escP(jr.what_the_rating_means)}</p>` : '',
      jr.how_judges_get_here ? `<p><b>How judges get on your ballot.</b> ${escP(jr.how_judges_get_here)}</p>` : '',
      jr.who_reviews && jr.what_the_rating_means ? `<p><b>Who reviews them.</b> ${escP(jr.who_reviews)}</p>` : '',
      jr.what_it_doesnt_mean ? `<p><b>What it doesn’t mean.</b> ${escP(jr.what_it_doesnt_mean)}</p>` : '',
      jr.to_keep_a_judge ? `<p><b>To keep a judge.</b> ${escP(jr.to_keep_a_judge)}</p>` : '',
      jr.history ? `<p><b>How often judges lose.</b> ${escP(jr.history)}</p>` : '',
      jr.read_one ? `<p>${ext(jr.read_one.url, jr.read_one.label)}</p>` : '',
      jr.sources.length ? `<p class="fine-src">Sources: ${jr.sources.map((x) => ext(x.url, x.name)).join(', ')}</p>` : '',
    ].join('');
    parts.push(`<div class="jr"><p>${escP(lead || jr.what_the_rating_means || jr.who_reviews)} <button class="linkbtn" data-act="open" data-k="${k}" aria-expanded="${isOpen(k)}">${isOpen(k) ? 'Hide' : 'About judge reviews'}</button></p>${isOpen(k) ? `<div class="jr-more">${more}</div>` : ''}</div>`);
  } else if (headsUp('section:judicial').length) {
    parts.push(headsHTML(headsUp('section:judicial')));
  }
  if (batch) {
    const n = batch.targets.length;
    parts.push(`<button class="retain-all" data-act="bulk" data-k="judges" data-fk="bulk-judges" data-n="${n}"><span>${esc(batch.label)}</span><small>That’s the review’s call, not ours. You can undo it.</small></button>`);
    if (batch.readFirst.length) {
      // Grouped by reason, last names only: "The review noted a concern for Harris, Contiguglia
      // and 2 more." Each name jumps to the judge.
      const last = (name: string) => name.replace(/,?\s+(Jr\.|Sr\.|II|III|IV)$/, '').split(/\s+/).pop() || name;
      const by = new Map<string, { id: string; name: string }[]>();
      batch.readFirst.forEach((x) => { by.set(x.why, [...(by.get(x.why) || []), x]); });
      const lines = [...by].map(([why, list]) => {
        const shown = list.slice(0, 6).map((x) => `<button class="linkbtn" data-act="goto" data-id="${esc(x.id)}">${esc(last(x.name))}</button>`);
        // The last name and its period stay on one line, so a wrap never strands the period.
        const tail = `<span style="white-space:nowrap">${shown[shown.length - 1]}${list.length > 6 ? ` and ${list.length - 6} more` : ''}.</span>`;
        const names = shown.length > 1 ? `${shown.slice(0, -1).join(', ')}${list.length > 6 ? ', ' : ' and '}${tail}` : tail;
        return `${esc(why.charAt(0).toUpperCase() + why.slice(1))}: ${names}`;
      });
      parts.push(`<p class="readfirst"><b>Read these first.</b> ${lines.join(' ')}</p>`);
    }
  }
  const html = parts.join('');
  return html ? `<div class="sec-tools">${html}</div>` : '';
}
/* When none of your sources cover any open race in a section (three or more), say it once here
   instead of on every row. */
function quietNoteHTML(entries: Entry[]): string {
  const b = S.ballot!;
  const open = entries.filter((e) => e.t === 'item').map((e) => b.byId.get((e as { id: string }).id)!).filter((it) => status(it) === 'open' && !(it.kind === 'contest' && it.is_retention));
  if (open.length < 3 || !open.every((it) => { const v = verdict(it); return v.kind === 'none' && v.why === 'no_cover'; })) return '';
  const m = open.every((it) => it.kind === 'measure');
  return `<p class="sec-note">Your sources made no endorsements in these ${m ? 'measures' : 'races'}. Open one to ${m ? 'read both sides' : 'compare the candidates in their own words'}, or <button class="linkbtn" data-act="sheet" data-s="sources" data-fk="sec-more">add sources</button>.</p>`;
}
/* A section shows on the page when it has anything to show: a question, a choice, an unopposed
   race or an information row. (Under "Hide races I've decided" a finished one shows as its band,
   folded, "5 of 5 decided" with Show: that's where its races went.) */
export function sectionShows(entries: Entry[]): boolean {
  const b = S.ballot!;
  return entries.some((e) => { if (e.t !== 'item') return true; const s = status(b.byId.get(e.id)!); return isDecision(s) || s === 'unopposed' || s === 'info'; });
}
export function sectionHTML(sec: SectionKey, all: Entry[]): string {
  const entries = all.filter((e) => !offEntry(e)); // those wait at the bottom (offHTML)
  if (!entries.length || !sectionShows(entries)) return '';
  const folded = sectionFolded(sec, entries);
  const done = sectionDone(entries);
  const title = sectionTitle(sec);
  const sub = folded ? foldSummary(entries) : sectionSub(sec);
  const tools = !folded && sec === 'judicial' ? judgeToolsHTML() : !folded ? `${headsUp(`section:${sec}`).length ? `<div class="sec-tools">${headsHTML(headsUp(`section:${sec}`))}</div>` : ''}${quietNoteHTML(entries)}` : '';
  return `<section class="sec${done ? ' done' : ''}${folded ? ' folded' : ''}" id="sec-${sec}" data-sec="${sec}" aria-labelledby="sh-${sec}">
    <h2 class="sec-h" id="sh-${sec}"><button class="sec-hd" data-act="sec" data-sec="${sec}" aria-expanded="${!folded}" data-fk="sec-${sec}">
      <span class="sec-l"><span class="sec-t">${esc(title)}</span>${sub ? `<span class="sec-sub">${esc(sub)}</span>` : ''}</span></button>${countHTML(sec, entries, folded)}</h2>
    ${folded ? '' : `${tools}${rowsHTML(sec, entries)}`}
  </section>`;
}

/* ---------- the ballot head ----------
   Whose picks you see, in one line with Edit (the sheet holds step 2's controls); after a fill
   from your sources, how many it filled and Undo, while that Undo lasts; then the address box. */
/* Races that depend on your address: each district question still to answer, each one answered
   "Not sure", and each other row tagged "Maybe on your ballot" that the count includes. */
export function addressCount(): number {
  const b = S.ballot!;
  const groups = new Set<string>();
  let n = 0;
  for (const x of decisionItems()) {
    if (x.question) { n++; continue; }
    if (!isMaybe(x.id)) continue;
    const g = b.groupOf[x.id];
    if (!g) n++;
    else if (!groups.has(g)) { groups.add(g); n++; }
  }
  return n;
}
/* The races still depending on your address, each counted once as addressCount counts them: a
   district question by its first race, a "maybe" row (a race or a measure) by itself. */
function addressEntries(): { c: Item; act: string; name: string }[] {
  const b = S.ballot!;
  const groups = new Set<string>();
  const out: { c: Item; act: string; name: string }[] = [];
  for (const x of decisionItems()) {
    if (x.question) {
      const g = b.groups.find((gr) => `q:${gr.key}` === x.id);
      if (g) out.push({ c: b.byId.get(g.members[0]) as Contest, act: `data-q="${esc(g.key)}"`, name: cleanOffice(g.office) });
      continue;
    }
    if (!isMaybe(x.id)) continue;
    const it = b.byId.get(x.id);
    const g = b.groupOf[x.id];
    if (g && groups.has(g)) continue;
    if (g) groups.add(g);
    if (it) out.push({ c: it, act: `data-id="${esc(it.id)}"`, name: rowTitle(it).title });
  }
  return out;
}
const addressRaces = (): Item[] => addressEntries().map((x) => x.c);
/* Whether "Use my address" can still settle one of them. The Census answers Congress, the state
   legislature and whole school districts, and a place's district maps answer the races they name
   (open.addressSettles); anything else (a judge, a utility district) is the sample ballot's to
   settle. And once a lookup has run on this ballot (its addrNote), it has answered all it can. */
export function addressHelps(): boolean {
  if (S.b.addrNote) return false;
  return addressRaces().some((c) => addressSettles(c));
}
/* The address box. Before a lookup, while races depend on your address: how many, with the lookup
   ("Use my address" leads while it can settle something) and your sample ballot. After one: what
   the Census found, for this visit only ("Found: ..." with "Not it? Try again"); what it set, which
   the ballot keeps (S.b.addrNote, never the address); and how many the sample ballot still has to
   settle. A reload shows the last two. When it put no race on the ballot and nothing is left for
   the sample ballot either (a DC ward's), the box holds only what was found, or the form again
   after "Not it? Try again", and after a reload there is no box, as before the lookup.
   While a coverage card shows (views/coverage.ts: a statewide ballot, a thin place), the card owns the
   screen's one dark button (Kevin, Oct 25: "the main CTA being open sample ballot... it's just kind of
   confounding"): "Official sample ballot" is an outline then, and "Use my address" is too until the
   card's request is sent. */
interface AddrParts { lines: string; form: string; btns: string[] }
/* Under "Found:" on Election Day (Nov 3), when the plan's "Closest to your address" block shows (the same
   nearNow, model/sites.ts): the nearest vote center by name and distance, so the answer is right where the voter
   is looking after a lookup, and "See all 3" up to the block, which sits above the ballot, off screen, with each
   one's directions (actions.ts A.near). Nothing for anyone else, and anything wrong here shows nothing. */
function nearLineHTML(): string {
  try {
    const h = S.ballot?.howto;
    // No lookup this visit (nearly everyone): nothing to work out on each repaint of the head.
    const n = h && S.ui.addrPoint ? nearNow(h, nextStep(h)) : null;
    if (!n) return '';
    const { site, mi } = n.rows[0];
    const more = ` <button class="linkbtn" data-act="near" data-fk="addr-near">${n.rows.length > 1 ? `See all ${n.rows.length}` : 'See directions'}</button>`;
    return `<p class="addr-near"><b>Closest vote center:</b> ${esc(`${site.name}, ${fmtMiles(mi)}.`)}${more}</p>`;
  } catch { return ''; }
}
const sbLinkHTML = (sb: { url: string } | null, dark: boolean): string => (sb ? `<a class="mini${dark ? ' dark' : ''}" href="${esc(sb.url)}" target="_blank" rel="noopener">Official sample ballot</a>` : '');
const useAddrHTML = (dark: boolean): string => `<button class="mini${dark ? ' dark' : ''}" data-act="addr-open" data-fk="addr-open">Use my address</button>`;
function addrParts(): AddrParts | null {
  const n = addressCount();
  const note = S.b.addrNote;
  // Once the polls close there is no sample ballot to check: an address still finds your races, and that's all it offers.
  const over = afterPolls(S.ballot?.howto);
  const sb = over ? null : sampleBallot();
  const cov = covOf();
  const card = cardShows(cov);
  const asks = cardAsks(cov);
  const form = S.ui.addrOpen ? addrHTML() : '';
  // What's left for the sample ballot, and why, in a voter's words (Kevin, Oct 20: "N still depend on
  // your address" read as a contradiction right after typing one).
  const kinds = addressKinds(addressRaces().filter((c): c is Contest => c.kind === 'contest' && !addressSettles(c)).map((c) => c.office)).slice(0, 2);
  const why = kinds.length ? ` The address lookup doesn’t cover races like ${kinds.join(' or ')}.` : '';
  // Three or fewer left: name each, a tap away, instead of describing them.
  const left3 = addressEntries();
  const named = left3.length && left3.length <= 3 && left3.length === n
    ? ` ${andList(left3.map((x) => `<button class="linkbtn" data-act="goto" ${x.act}>${esc(x.name)}</button>`))}.` : '';
  const rest = (k: number): string => `<p class="addr-n"><b>${k === 1 ? '1 race needs' : `${k} races need`} your official sample ballot${named ? ':' : '.'}</b>${named || why}</p>`;
  if (!note) {
    // With no race here waiting on an address, the form alone, when it's open: the coverage card asks for one to find
    // the voter's city (a split ZIP on Illinois's statewide races, none of which depend on it).
    const asked = form ? { lines: '', form, btns: [] } : null;
    if (!n) return asked;
    const look = addressHelps();
    if (over && !look) return asked;
    // Before a lookup, what it can and can't do, so what's left after it is no surprise.
    const k = look ? addressRaces().filter((c) => addressSettles(c)).length : 0;
    const tail = !look ? ' Your official sample ballot shows which are yours.' : k < n ? ` Your address can find ${k} of them.${over ? '' : ` Your official sample ballot shows all ${n}.`}` : n > 1 ? ` Your address can find ${n === 2 ? 'both' : `all ${n}`}.` : '';
    return { lines: `<p class="addr-n"><b>${n === 1 ? '1 race depends' : `${n} races depend`} on your address.</b>${tail}</p>`, form, btns: form ? [] : [look ? useAddrHTML(!asks) : '', sbLinkHTML(sb, !look && !card)].filter(Boolean) };
  }
  const found = S.ui.addrFound && !S.ui.addrOpen
    ? `<p class="addr-found" tabindex="-1" data-fk="addr-found"><b>Found:</b> ${esc(S.ui.addrFound)} <button class="linkbtn" data-act="addr-again" data-fk="addr-again">Not it? Try again</button></p>` : '';
  const near = nearLineHTML();
  // Why this is another ballot than the one the address was typed on (app.ts movedWhy), for this visit.
  const moved = S.ui.addrMoved ? `<p class="addr-moved">${esc(S.ui.addrMoved)}</p>` : '';
  const none = note === FOUND_ONLY;
  // What the district maps said beyond the races they set, for this visit: the voting precinct, a line
  // they didn't guess at, a map that didn't load (S.ui.addrMaps).
  const mapLines = S.ui.addrMaps.map((t) => `<p class="addr-map"${t === CHECKING ? ' data-pending' : ''}>${esc(t)}</p>`).join('');
  if (none && !n) return found || near || moved || mapLines || form ? { lines: found + near + moved + mapLines, form, btns: [] } : null;
  // While the maps are still on their way, the races they'll settle aren't the sample ballot's yet.
  const left = n && !over && !S.ui.addrMapsPending ? rest(n) : '';
  const filledLine = S.ui.addrFilled ? `<p class="addr-fill">${esc(S.ui.addrFilled)}</p>` : '';
  const lines = `${found}${near}${moved}${none ? '' : `<p class="addr-set">${esc(note)}</p>`}${mapLines}${filledLine}${left}`;
  const btns = !form && (none || n) && sb ? [sbLinkHTML(sb, !card)] : [];
  // An address that settled nothing has nothing left to say once the polls close: no empty box.
  return lines || form || btns.length ? { lines, form, btns } : null;
}
const btnRow = (btns: string[]): string => (btns.length ? `<div class="row-btns">${btns.join('')}</div>` : '');
/* `route`: the ballot's "which page are you on" notes (headsUp's until_address), a quiet line above the
   address button that settles them. They only show before a lookup, so the box always has that button
   or its form then. */
function addrBoxHTML(route: string[] = []): string {
  const p = addrParts();
  const lines = route.map((t) => `<p class="addr-route">${escP(t)}</p>`).join('');
  return p ? `<div class="addrbox">${p.lines}${lines}${p.form}${btnRow(p.btns)}</div>` : '';
}
/* The ballot's head. A statewide-only ballot's notice is the coverage card under the masthead now
   (mast.ts restoreHTML), so the head holds the address box alone, doing its own job, on every ballot. */
export function ballotHeadHTML(): string {
  const filled = S.ui.bulk && canUndo()
    ? `<p class="filled">${esc(S.ui.bulk)} filled in${esc(S.ui.bulkWhy || '')}. <button class="linkbtn" data-act="undo-bulk" data-fk="filled-undo">Undo</button></p>` : '';
  // How many sources, scoped to this ballot, under whose picks you see; nothing while endorsements are off.
  const cov = noEndorsements() ? '' : headCovHTML();
  // A "which page are you on" note rides in the address box; with no box (nothing depends on the address),
  // it falls back to the usual heads-up spot.
  const top = headsAt('ballot');
  const route = top.filter((h) => h.until_address).map((h) => h.text);
  const box = addrBoxHTML(route);
  const rest = top.filter((h) => !h.until_address || !box).map((h) => h.text);
  // Once results show (Nov 3, results Phase 1; GPT copy pass): the figure right under the heading, then the endorsement
  // controls and the rest. No step number from then on, here or on What's next and Share the guide: the numbers count
  // the steps of a voting plan, and results aren't one.
  const after = afterPolls(S.ballot?.howto);
  const fig = after ? figureHTML() : '';
  return `<div class="bhead"><h2 class="step su-h bal-h" id="ballot-h">${after ? '' : '<span class="step-n" aria-hidden="true">3</span>'}Your ballot</h2>
      ${fig}${fig ? '' : `<p class="picks-line"><span>Endorsements: ${esc(lensSummary())}</span><button class="mini" data-act="picks" data-fk="picks-edit">Edit</button></p>
      ${cov}`}${filled}${box}
    </div>
    ${headsHTML(rest)}`;
}
export function ballotHTML(): string {
  const by = entriesBySection();
  const secs = SECTIONS.map(([k]) => sectionHTML(k, by.get(k) || [])).join('');
  const empty = hideDecidedNow() && !decisionItems().some((i) => !i.done)
    ? `<p class="empty"><b>Nothing left to decide here.</b> Turn off “${HIDE}” to see everything.</p>` : '';
  return `<div class="wrap-led">${ballotHeadHTML()}</div><div class="ledger" aria-labelledby="ballot-h">${secs}${empty}</div>
    <div id="r-off">${offHTML()}</div>
    ${endcapHTML()}`;
}
/* The ballot's last word: save your plan, or once the polls close, what's next. main.ts swaps it alone when the polls
   close on an open page, so a repaint never clears an address being typed (Codex, Nov 3). */
export function endcapHTML(): string {
  return afterPolls(S.ballot?.howto) ? `<div class="endcap wrap"><h3>That’s your whole ballot.</h3><p>More election dates and ballot help.</p>
      <button class="bigbtn" data-act="cheat" data-fk="endcap-cheat">What’s next</button></div>` : `<div class="endcap wrap"><h3>That’s your whole ballot.</h3><p>Next, save your plan.</p>
      <button class="bigbtn" data-act="cheat" data-fk="endcap-cheat">Open my plan</button></div>`;
}

/* ---------- the bottom bar ----------
   On the ballot, two buttons: the menu ("☰ 20 of 43", whose .bar-txt reads "20 of 43 decided") and
   My plan (the cheat sheet). From 1180px the menu also stands as a rail in the left margin, drawn
   here so it repaints with the bar after every pick. */
const BURGER = '<svg class="burger" viewBox="0 0 18 14" aria-hidden="true" focusable="false"><path d="M1 1.5h16M1 7h16M1 12.5h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
export const RAIL_AT = '(min-width: 1180px)';
const wide = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(RAIL_AT).matches;
/* Whether the bar last painted for results (null before it has painted), so main.ts can tell when the polls closed on an
   open page, whichever ballot is showing. */
export let barAfter: boolean | null = null;
export function barHTML(): string {
  if (!S.ballot) return '';
  barAfter = afterPolls(S.ballot.howto);
  const example = isExample();
  // My plan (4) and Help friends vote (5): the left button goes back one step, always (Kevin, Oct 28: "the left
  // button always goes back one step"); the green one goes on, and on the last step shares the guide, the
  // step's own action (actions.ts A['share-guide']).
  if (S.ui.view !== 'ballot') {
    const last = S.ui.view === 'pass';
    const go = example ? OWN : last ? (messages().fam ? '<button class="fcta" data-act="share-guide" data-fk="bar-share">Share the guide</button>' : '')
      : S.tryMode === 'before' && !barAfter ? '<button class="fcta" data-act="see-landed" data-fk="bar-landed">See how it landed</button>' // as the page says (cheat.ts)
      : `<button class="fcta" data-act="view" data-v="pass" data-fk="bar-pass">${afterPolls(S.ballot.howto) ? 'Share the guide' : 'Help friends vote'}</button>`;
    return `<div class="foot screen-only" role="region" aria-label="Navigation">${example ? exampleFoot() : ''}<div class="foot-in two">
      <button class="ftog" data-act="view" data-v="${last ? 'cheat' : 'ballot'}" data-fk="bar-back">${last ? (afterPolls(S.ballot.howto) ? 'Back to What’s next' : 'Back to my plan') : 'Back to the ballot'}</button>
      ${go}</div></div>`;
  }
  const rail = wide() ? `<nav class="rail screen-only" aria-label="Your ballot" data-keep="rail">${menuHTML('rail')}</nav>` : '';
  // Once the polls close (Nov 3, results Phase 0): no count of decided races and no time, since there are no numbers
  // on the rows yet; the left button opens the menu, so it says so ("≡ On this ballot", GPT copy pass), and What's
  // next is where My plan was. `data-results` marks the bar for the tests.
  if (afterPolls(S.ballot.howto)) {
    return `${rail}<div class="foot screen-only" role="region" aria-label="Results" data-results>${example ? exampleFoot('<button class="linkbtn fr-next" data-act="cheat" data-fk="bar-cheat">What’s next</button>') : footResHTML()}
    <div class="foot-in ends">
      <button class="menu-btn" data-act="toc" aria-haspopup="dialog" data-fk="bar-menu">${BURGER}<span class="bar-txt">On this ballot</span></button>
      ${example ? OWN : '<button class="fcta" data-act="cheat" data-fk="bar-cheat">What’s next</button>'}
    </div></div>`;
  }
  // The one counting rule (ballot.ts): a district question is one race until it's answered.
  const items = decisionItems();
  const done = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  // The gold of what you've decided runs along the bottom edge of the screen (Kevin, Oct 21: under
  // the bar's torn top it hung in the air).
  return `${rail}<div class="foot screen-only" role="region" aria-label="Your progress">
    <div class="foot-in ends">
      <button class="menu-btn" data-act="toc" aria-haspopup="dialog" data-fk="bar-menu">${BURGER}<span class="bar-txt"><b>${done}</b> of ${items.length}<span class="vh"> decided</span></span></button>
      <button class="fcta" data-act="cheat" data-fk="bar-cheat">My plan</button>
    </div>
    <div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div></div>`;
}

/* The bar's results line, above its two buttons (second overnight pass, DESIGN-OVERNIGHT-2 section 2; Kevin: the
   footer "still has two lines and no % reporting? there has to be a cleaner clearer design"). One line at every width:
   "Counting · Travis 64 of 201 vote centers · last posted 9:46 PM" and a Refresh icon. The line itself opens the menu at its
   sources, where every office's words, times and our check time live. When it would overflow, fitFoot shortens the
   progress, then drops it, and the office's name only last (PR #144 review: "last posted" without a name doesn't say
   whose post), never the status word or the time. */
const REFRESH = '<svg class="rf-i" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M11.6 5.2A5 5 0 1 0 12 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12.2 1.8v3.6H8.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const refreshBtn = (fk: string): string => `<button class="linkbtn fr-btn" data-act="results-refresh" data-fk="${fk}"${R.checking ? ' aria-busy="true"' : ''}>${REFRESH}${R.checking ? 'Checking…' : 'Refresh'}</button>`;
const refreshIcon = (): string => `<button class="fr-rf" data-act="results-refresh" data-fk="bar-refresh" aria-label="${R.checking ? 'Checking for new results' : 'Refresh results'}"${R.checking ? ' aria-busy="true"' : ''}>${REFRESH}</button>`;
const DOT = '<i class="fr-d" aria-hidden="true"> · </i>';
/* The example ballot's bar (model/example.ts), the one thing always in sight on it: the line says what this is, and the green
   button is always the way to a ballot of your own. A plain link, so the guide opens afresh. */
const exampleFoot = (next = ''): string => `<div class="foot-res" data-kind="example"><span class="fr-line"><b class="fr-w">Example ballot</b><span class="fr-at">${DOT}nothing is saved</span></span>${next}</div>`;
const OWN = '<a class="fcta" href="./" data-fk="example-out">Start your own</a>';
export function footResHTML(): string {
  const f = footInfo();
  if (!f) return '';
  if (f.kind === 'wait') return '<div class="foot-res" data-kind="wait"><span class="fr-line"><span class="fr-p">Checking results…</span></span></div>';
  // Certified counts, all of them: the word and that they're done, with nothing to refresh.
  if (f.kind === 'final') return `<div class="foot-res" data-kind="final"><button class="fr-line" data-act="res-src" data-fk="bar-res" aria-label="${esc(`${f.word}, final counts. Opens where these numbers come from.`)}"><b class="fr-w">${esc(f.word)}</b><span class="fr-at">${DOT}final counts</span></button></div>`;
  if (f.kind === 'links' || f.kind === 'failed') {
    const lead = f.kind === 'failed' ? `<span class="fr-p">Couldn’t check just now</span>${f.link ? DOT : ''}` : '';
    return `<div class="foot-res" data-kind="${f.kind}"><span class="fr-line">${lead}${f.link ? ext(f.link.url, f.link.text, 'fr-go') : ''}</span>${f.kind === 'failed' ? refreshIcon() : ''}</div>`;
  }
  // An office we can't reach keeps "Can't reach Travis" through every fit step; only "showing its 9:12 PM numbers" can
  // drop (the menu has it). Our own failed read keeps its words too. The office's time and day never drop.
  if (f.down) {
    const said = `${f.word}, can’t reach ${f.who}${f.at ? `, showing its ${f.at} numbers` : ''}`;
    return `<div class="foot-res" data-kind="res"><button class="fr-line" data-act="res-src" data-fk="bar-res" aria-label="${esc(`${said}. Opens where these numbers come from.`)}"><b class="fr-w">${esc(f.word)}</b><span class="fr-dn">${DOT}Can’t reach ${esc(f.who)}</span>${f.at ? `<span class="fr-at dn">${DOT}showing its ${esc(f.at)} numbers</span>` : ''}</button>${refreshIcon()}</div>`;
  }
  // The office's own time says it's the office's (Kevin, Nov 5: a bare "Nov 4, 3:37 AM" a day and a half later read like
  // the guide had stopped, when Travis County hadn't posted since; the menu has when we last checked).
  const at = R.failed ? 'couldn’t check for updates' : f.at ? `last posted ${f.at}` : '';
  const mid = f.who || f.prog ? `<span class="fr-mid${f.prog ? '' : ' nop'}">${DOT}<span class="fr-who">${esc(f.who)}${f.prog ? ' ' : ''}</span>${f.prog ? `<span class="fr-pl">${esc(f.prog)}</span><span class="fr-ps">${esc(f.progShort)}</span>` : ''}</span>` : '';
  const said = [f.word, [f.who, f.prog].filter(Boolean).join(' '), at].filter(Boolean).join(', ');
  return `<div class="foot-res" data-kind="res"><button class="fr-line" data-act="res-src" data-fk="bar-res" aria-label="${esc(`${said}. Opens where these numbers come from.`)}"><b class="fr-w">${esc(f.word)}</b>${mid}${at ? `<span class="fr-at${R.failed ? ' fr-keep' : ''}">${DOT}${esc(at)}</span>` : ''}</button>${refreshIcon()}</div>`;
}
/* Fit the bar's line to one line: with the shortest progress words, then without them, then without the office's name.
   Called after the bar paints and when the window resizes (render.ts, main.ts). */
export function fitFoot(): void {
  const el = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.foot-res[data-kind="res"]') : null;
  const line = el?.querySelector<HTMLElement>('.fr-line');
  if (!el || !line) return;
  el.classList.remove('f1', 'f2', 'f3');
  for (const c of ['f1', 'f2', 'f3']) {
    if (line.scrollWidth <= line.clientWidth + 1) break;
    el.classList.add(c);
  }
}

/* ---------- the menu: a sheet under 1180px, a rail from there ----------
   "Next up" first, then rows that go somewhere: your next step, Quick picks (the Edit sheet), the
   "Hide races I've decided" switch right above the sections it filters, each section on the page
   with what's left, My plan, and last, ruled off, "How this guide works". */
/* The next undecided race or question after the one you're on (open, or just decided), in page
   order, wrapping to the first; null when nothing the count includes is left. The menu names it
   and its button opens it, so the two never disagree. */
export function nextUp(): { key: string; title: string } | null {
  const b = S.ballot!;
  const order = pageWalk().filter((x) => !x.folded);
  const left = order.filter((x) => !x.done);
  if (!left.length) return null;
  const from = S.ui.row || S.ui.keep;
  const at = from ? order.findIndex((x) => x.key === from) : -1;
  const pick = order.find((x, i) => i > at && !x.done) || left.find((x) => x.key !== S.ui.row) || left[0];
  const g = pick.key.startsWith('q:') ? b.groups.find((x) => `q:${x.key}` === pick.key) : null;
  return { key: pick.key, title: g ? cleanOffice(g.office) : rowTitle(b.byId.get(pick.key)!).title };
}
const ARROW = '<i class="nv-a" aria-hidden="true">›</i>';
/* The menu once the polls close (overnight, Kevin: "update the menu to be more results focused"): where results stand
   first (the status word, when we checked, Refresh, each source with its own progress words and update time, and the
   offices' own results pages), then each section with how many of its races have numbers here, What's next, and the
   end rows. No "Next up" or Quick picks: deciding is done. No "Hide races I've decided" either: after the close it
   hides nothing (hideDecidedNow), so every row shows its count. */
function resMenuHTML(where: 'toc' | 'rail'): string {
  const by = entriesBySection();
  const h = S.ballot!.howto;
  const row = (attrs: string, fk: string, label: string, right = '', cls = '') =>
    `<li><button class="nv${cls}" ${attrs} data-fk="${where}-${fk}"><span class="nv-t">${esc(label)}</span><span class="nv-n">${esc(right)}</span>${ARROW}</button></li>`;
  const f = footInfo();
  const fig = resultsOn() ? figure() : null;
  const srcs = resultsOn() ? ballotSources().filter((x) => x.status !== 'link_only') : [];
  const at = checkedAt();
  const head = !f || f.kind === 'wait' ? '<p class="nv-rw"><b>Results</b> <span>Checking…</span></p>'
    : f.kind === 'final' ? `<p class="nv-rw"><b>${esc(f.word)}</b> <span>Final counts</span></p>`
    : (!srcs.length && f.kind !== 'failed') || !fig || !fig.posted ? `<p class="nv-rw"><b>Results</b></p><p class="nv-rx">${R.failed && !resultsOn() ? 'Couldn’t check the election offices just now. ' : ''}These races’ counts are on the election offices’ own pages.</p>${R.failed && !resultsOn() ? `<p class="nv-rw">${refreshBtn(`${where}-refresh`)}</p>` : ''}`
    : `<p class="nv-rw"><b>${esc(fig.word)}</b>${R.failed ? ' <span>Couldn’t check just now</span>' : at ? ` <span>We checked ${esc(at)}</span>` : ''} ${refreshBtn(`${where}-refresh`)}</p>`;
  // Where these numbers come from: the one home for detail (DESIGN-OVERNIGHT-2 section 3). Each office with its own
  // progress words, its own update time, when we last read it, and its results page; then any office on this ballot
  // whose numbers aren't here, as its page. The bar's line opens the menu here (#<where>-src).
  const offices = (h.results?.sources || []).filter((x) => /^https:\/\//i.test(x.results_url));
  const used = new Set<string>();
  const srcRows = srcs.map((x) => {
    used.add(x.id);
    const p = progressOf(x);
    const page = offices.find((o) => o.id === x.id)?.results_url || x.url;
    const said = sourceDown(x) ? `Couldn’t reach it. Showing its ${x.updated ? `${fmtTime(x.updated)} ` : 'last '}numbers.`
      : x.status === 'refused' ? 'We can’t read this office’s results. See them on its site.'
      : [p ? `“${p}”` : '', x.updated ? `Last posted ${fmtTime(x.updated)}` : 'No update time given'].filter(Boolean).join(' · ');
    const banner = labelWords(x).trim();
    const ck = x.fetched ? `We checked ${fmtTime(x.fetched).replace(/ [A-Z]T$/, '')}` : '';
    return `<li><span class="nv-sr"><b>${esc(x.name)}</b>${ext(page, 'Results', 'nv-go')}</span><span>${banner ? `${esc(banner)} · ` : ''}${esc(said)}${ck ? ` · ${esc(ck)}` : ''}</span></li>`;
  }).join('');
  const rest = offices.filter((o) => !used.has(o.id));
  const srcList = `<h3 class="nv-sh" id="${where}-src" tabindex="-1">Where these numbers come from</h3>${srcRows || outcomeNote() ? `<ul class="nv-srcs">${srcRows}${outcomeNote() ? `<li><span>${esc(outcomeNote())}</span></li>` : ''}</ul>` : ''}`;
  const links = rest.length ? `<p class="nv-offs">${rest.map((x) => ext(x.results_url, `${x.label || x.name} results`)).join('')}</p>` : '';
  const secs = SECTIONS.map(([k]) => {
    const entries = (by.get(k) || []).filter((e) => !offEntry(e));
    if (!entries.length || !sectionShows(entries)) return '';
    const items = pageWalk().filter((x) => x.sec === k && !x.question && !x.folded).map((x) => S.ballot!.byId.get(x.key)).filter((x): x is Item => !!x);
    const posted = items.filter((it) => hasNumbers(resultOf(it))).length;
    // District questions count as races without numbers until answered (Opus review: "Numbers for all" beside
    // "Pick your district" rows), and a section of only questions says what to do.
    const qs = pageWalk().filter((x) => x.sec === k && x.question).length;
    const all = items.length + qs;
    // Coverage, never completeness (GPT copy pass: "posted" read as "the count is done").
    const right = !all ? '' : !items.length ? 'Pick your district' : posted === all ? 'Numbers for all' : posted ? `Numbers for ${posted} of ${all}` : resultsOn() || R.none ? 'On office sites' : '';
    return row(`data-act="jump" data-to="${k}"`, k, sectionTitle(k), right);
  }).join('');
  return `<div class="nv-res" data-fk="${where}-res">${head}</div>
    <ul class="nv-list nv-secs">
    ${secs}</ul>
    <div class="nv-from">${srcList}${links}</div>
    <ul class="nv-list nv-end nv-next-step">${row('data-act="cheat"', 'cheat', 'What’s next', '', ' nv-plan')}
    ${row('data-act="picks"', 'picks', 'Endorsements', lensSummary())}</ul>
    <ul class="nv-list nv-end"><li><button class="nv nv-report" ${reportAttrs({ fk: `${where}-report` })}><span class="nv-t">Report a problem</span><span class="nv-n"></span>${ARROW}</button></li>
    ${row('data-act="shelf" data-kind="how" aria-haspopup="dialog"', 'how', 'How this guide works', '', ' nv-how')}</ul>`;
}
export function menuHTML(where: 'toc' | 'rail'): string {
  if (resultsMode()) return resMenuHTML(where);
  const by = entriesBySection();
  const up = nextUp();
  const next = up ? `<button class="nv-next" data-act="next" data-k="${esc(up.key)}" data-fk="${where}-next"><span>Next up: ${esc(up.title)}</span>${ARROW}</button>` : '';
  const only = `<button class="su-sw nv-sw" role="switch" aria-checked="${S.b.hideDecided}" data-act="only" data-fk="${where}-only"><span class="su-l"><b>${HIDE}</b></span><span class="tg" aria-hidden="true"><span></span></span></button>`;
  const row = (attrs: string, fk: string, label: string, right = '', cls = '') =>
    `<li><button class="nv${cls}" ${attrs} data-fk="${where}-${fk}"><span class="nv-t">${esc(label)}</span><span class="nv-n">${esc(right)}</span>${ARROW}</button></li>`;
  const secs = SECTIONS.map(([k]) => {
    const entries = (by.get(k) || []).filter((e) => !offEntry(e)); // what the ballot draws (sectionHTML)
    if (!entries.length || !sectionShows(entries)) return '';
    const t = sectionTally(entries);
    return row(`data-act="jump" data-to="${k}"`, k, sectionTitle(k), !t.total ? '' : t.done === t.total ? 'Done' : `${t.total - t.done} left`);
  }).join('');
  return `${next}<ul class="nv-list">
    ${row('data-act="jump" data-to="plan"', 'plan', afterPolls(S.ballot?.howto) ? 'Official results' : 'Your next step')}
    ${row('data-act="picks"', 'picks', 'Quick picks')}</ul>
    ${only}<ul class="nv-list nv-secs">
    ${secs}
    ${row('data-act="cheat"', 'cheat', afterPolls(S.ballot?.howto) ? 'What’s next' : 'My plan', '', ' nv-plan')}</ul>
    <ul class="nv-list nv-end"><li><button class="nv nv-report" ${reportAttrs({ fk: `${where}-report` })}><span class="nv-t">Report a problem</span><span class="nv-n"></span>${ARROW}</button></li>
    ${row('data-act="shelf" data-kind="how" aria-haspopup="dialog"', 'how', 'How this guide works', '', ' nv-how')}</ul>`;
}
export function tocSheetHTML(): string {
  return `<div class="scrim screen-only" data-act="sheet-close"></div>
  <div class="sheet-panel screen-only toc" role="dialog" aria-modal="true" aria-labelledby="sh-h">
    <div class="sheet-hd"><h2 id="sh-h">${resultsMode() ? 'Results on this ballot' : 'Your ballot'}</h2><button class="closebtn" data-act="sheet-close" data-fk="sheet-x">Close</button></div>
    <div class="sheet-bd" data-keep="toc">${menuHTML('toc')}</div></div>`;
}
export { sectionOf };
