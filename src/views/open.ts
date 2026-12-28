/* An open row: what this race, measure or judge is, who among your sources weighed in, and
   the buttons to decide. One tap deeper ("Full details") is the reader. */
import type { Candidate, Contest, Endorser, Item, Measure } from '../types';
import { S, isExample } from '../state';
import { status, isRCV, isMultiSeat, isMultiJudge, isPartisan, rankMax, ranksOf, ordinal, chosen, chosenIds, contestDistrict, sameSeat, askedHere } from '../ballot';
import { andList, esc, fmtDate, hash, plural, host } from '../util';
import { lineup, weighedIn, orderCandidates, type Lineup } from '../model/tally';
import { candidateReview, judicialReview, judgesLead, surveyLines, surveySentence, pollsFor, raceRatings, hasRatings, type Review } from '../model/judges';
import { seatLabel, cheatTitle, thresholdLabel } from '../model/labels';
import { picksOnBallot } from '../model/lens';
import { sourceLean, leanHTML, ext, clampP, escP, sampleBallot, isOpen, leadRest, wordsSrc, reportAttrs, paywallRowHTML, blockedRowHTML } from './common';
import { headsUp, headsHTML, addressCount } from './ledger';
import { schoolOf } from '../model/address';
import { mapSettles, seatless } from '../model/maps';
import { outcomeOf, resultOf, hasNumbers, resOpen, shortOf, leaders, pct0, pct1, fmtTime, sourceName, countyLabel, statusWord, labelWords, sourceDown, R, resultsMode, resultsWaiting, officeFor, officeShort, officeText, sharesOnly, stateRow } from '../model/results';
import { countOver } from '../model/plan';
import { apRaceURL } from '../model/news';
import type { ItemResult } from '../types';

/* "Report a problem" on a row and in its Full details: the report sheet, prefilled with this row (its
   title, and its id for the form). */
export const reportRowAttrs = (it: Item, fk: string): string => reportAttrs({ what: cheatTitle(it), tag: it.id, fk });

// A pen tick, drawn rather than typeset (the same stroke as --pen-tick in styles.css).
const CHECK = '<svg viewBox="0 0 26 24" aria-hidden="true" focusable="false"><path d="M4 13.6c1.6 1.1 3 2.8 4.1 5C11 12 15.4 6.6 22.4 2.6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ARROW = '<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path d="M6 3l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const PAGE = 3;

/* ---------- the top of an open row: where it applies ---------- */
/* The Census lookup answers Congress and the state legislature (DC's "upper" is a ward, which it
   doesn't), and a race or measure every voter in one school district votes on (model/address.ts),
   so only those rows offer to check with your address. */
export function censusSettles(c: Item): boolean {
  if (c.kind !== 'contest') return !!schoolOf(c)?.whole;
  const k = contestDistrict(c).kind;
  return (!!k && !(S.ballot!.st === 'DC' && k === 'upper')) || !!schoolOf(c)?.whole;
}
/* What a lookup can settle on this ballot: the Census's races, and the races one of the ballot's
   district maps names (a council seat, a trustee district, a county precinct's offices). */
export function addressSettles(c: Item): boolean {
  if (isExample()) return false; // no address is asked for there: a real one typed on it would go to the Census for nothing
  return censusSettles(c) || mapSettles(S.ballot!, c);
}
/* "Only on some ballots": who votes on it, then a way to find out: your address (where the Census
   settles it), your sample ballot, or "It's not on my ballot". Hiding every one like it at once
   stays as a quiet extra. */
function mayHTML(it: Item, scope: string, same: number, allLabel: string): string {
  const sb = sampleBallot();
  // The form opens in the address box at the top, which shows while any race depends on your
  // address. Once a lookup has run on this ballot, it has answered all it can.
  const addr = addressSettles(it) && !S.b.addrNote && addressCount() > 0;
  const btns = [
    addr ? `<button class="mini dark" data-act="addr-open" data-fk="ma-${esc(it.id)}">Check with my address</button>` : '',
    // A plain link: the head's notice has the one sample-ballot button on the screen (Kevin, Oct 25).
    sb ? `<a class="linkbtn" href="${esc(sb.url)}" target="_blank" rel="noopener">Official sample ballot</a>` : '',
    `<button class="mini" data-act="notmine" data-id="${esc(it.id)}" data-fk="nm-${esc(it.id)}">It’s not on my ballot</button>`,
  ].join('');
  return `<div class="may"><p><b>Only on some ballots.</b> ${escP(scope)}</p>
    <p class="may-acts">${btns}</p>${same ? `<p class="may-acts"><button class="mini quiet" data-act="notmine" data-id="${esc(it.id)}" data-all="1">${esc(allLabel.replace('N', String(same + 1)))}</button></p>` : ''}</div>`;
}
function whereHTML(it: Item): string {
  const b = S.ballot!;
  if (it.kind !== 'contest') {
    if (b.onlyIn[it.id]) return `<p class="ob-meta">Only on ballots in ${esc(b.onlyIn[it.id].join(', '))}.</p>`;
    if (!b.mayApply.has(it.id)) return '';
    if (it.only_in && askedHere(it) === 'yes') return `<p class="ob-meta">Only some ballots here ask this, and yours does. <button class="linkbtn" data-act="notmine" data-id="${esc(it.id)}" data-fk="nm-${esc(it.id)}">Not on my ballot</button></p>`;
    // Another district's measure: who votes on it, and a way to clear every one like it at once.
    const same = [...b.mayApply].filter((id) => id !== it.id && !S.b.notMine.includes(id) && (b.byId.get(id) as Measure | undefined)?.jurisdiction === it.jurisdiction);
    return mayHTML(it, it.jurisdiction, same.length, 'Hide all N for this area');
  }
  const g = b.groupOf[it.id];
  if (g) {
    const ans = S.b.districts[g];
    const grp = b.groups.find((x) => x.key === g)!;
    // Who chose the district: the address lookup, or you. A district with two seats is one answer.
    if (ans === it.id || (ans && ans !== '*' && ans !== 'none' && sameSeat(b.byId.get(ans), it))) {
      const where = seatless(seatLabel(b.byId.get(ans) as Contest) || 'this district');
      return `<p class="ob-meta">${(S.b.addrSet || []).includes(g) ? 'Your address puts you in' : 'You said you’re in'} ${esc(where)}. <button class="linkbtn" data-act="district-change" data-g="${esc(g)}">Change</button></p>`;
    }
    return `<p class="ob-meta"><b>Maybe on your ballot.</b> You weren’t sure of your ${esc(grp.office)} district, so all ${grp.members.length} show. ${escP(it.scope_plain)} <button class="linkbtn" data-act="district-change" data-g="${esc(g)}">Choose one</button></p>`;
  }
  if (b.onlyIn[it.id]) return `<p class="ob-meta">Only on ballots in ${esc(b.onlyIn[it.id].join(', '))}. <button class="linkbtn" data-act="notmine" data-id="${esc(it.id)}">Not on my ballot</button></p>`;
  // A race your address or your own "It's on my ballot" put on your ballot isn't a maybe any more
  // (model/address.ts), but it keeps a way back, like a district's Change. Only the address's own is
  // named as such: a save from before Oct 26 can't tell whose the rest are.
  if (b.mayApply.has(it.id) && (S.b.mine || []).includes(it.id)) {
    return `<p class="ob-meta">${(S.b.addrSet || []).includes(it.id) ? 'Your address puts it on your ballot.' : 'On your ballot.'} <button class="linkbtn" data-act="notmine" data-id="${esc(it.id)}" data-fk="nm-${esc(it.id)}">Not on my ballot</button></p>`;
  }
  if (b.mayApply.has(it.id)) {
    const same = [...b.mayApply].filter((id) => id !== it.id && !S.b.notMine.includes(id) && !(S.b.mine || []).includes(id) && (b.byId.get(id) as Contest | undefined)?.scope_plain === it.scope_plain);
    return mayHTML(it, it.scope_plain, same.length, 'Hide all N like this');
  }
  return '';
}

/* ---------- the sideways grid ---------- */
/* The grid has a row only for sources that picked. Everyone who took no stand, had no pick we
   could find, or hasn't been checked goes on one quiet line under it, so the picks stand out. */
function quietLines(l: Lineup, it: Item, picked = true): string {
  const out: string[] = [];
  const names = (list: Endorser[]) => esc(list.map((e) => e.short).join(', '));
  if (picked && l.noStand.length) out.push(`Took no stand: ${names(l.noStand)}.`);
  if (picked && l.notFound.length) out.push(`No endorsements found: ${names(l.notFound)}.`);
  if (picked && l.notChecked.length) out.push(`Not checked yet: ${names(l.notChecked)}.`);
  if (l.both.length) out.push(`${names(l.both)} ${l.both.length === 1 ? 'lists' : 'list'} campaigns on both sides.`);
  const guides = l.guides.filter((e) => e.guide_url || picksOnBallot(S.ballot!, e.id) === 0);
  if (guides.length) {
    const what = it.kind === 'measure' ? 'take positions on measures' : 'endorse candidates';
    out.push(`${guides.map((e) => (e.guide_url ? ext(e.guide_url, e.short) : esc(e.short))).join(', ')} ${guides.length === 1 ? 'doesn’t' : 'don’t'} ${what}; ${guides.length === 1 ? 'its guide explains' : 'their guides explain'}.`);
  }
  // Called once per open row, so a chosen paywalled source with no readable record here (none, or
  // one marked unreadable) gets its note once (Kevin, Oct 19). One whose record says it was read is
  // named by that record's state instead.
  const pw = paywallRowHTML(l.paywalled, cheatTitle(it)) + blockedRowHTML(l.blocked, cheatTitle(it));
  return `${out.length ? `<p class="gridnote">${out.join(' ')}</p>` : ''}${pw}`;
}
/* Where a source's word on this race lives (Kevin, Oct 20: let people click through to the source):
   the page its pick, or its "no stand", came from, else its guide. A pick opens at the pick where
   the browser can, through a text fragment for the candidate's full name, then last name, or the
   measure's number ("Proposition A", "Prop A"); a browser without them, or a page that words it
   another way, just opens the page. Verified anchors per page are a later research pass. */
export function pickURL(it: Item, e: Endorser): string | null {
  const r = (S.ballot!.ends[it.id] || {})[e.id];
  const url = (r && r.url) || e.guide_url || null;
  if (!url || !r || !r.url || r.s !== 'endorsed') return url;
  const words: string[] = [];
  if (it.kind === 'contest') {
    const name = (r.c || []).find((x) => it.candidates.some((k) => k.name === x));
    if (name) words.push(name, name.replace(/,?\s+(jr|sr|ii|iii|iv)\.?$/i, '').split(/\s+/).pop() || name);
  } else if (it.kind === 'measure' && it.number) {
    const p = it.number.match(/^Proposition\s+(\S+)$/i);
    words.push(it.number, ...(p ? [`Prop ${p[1]}`, `Prop. ${p[1]}`] : []));
  }
  if (!words.length) return url;
  const enc = (t: string) => encodeURIComponent(t).replace(/-/g, '%2D');
  return `${url}${url.includes('#') ? '' : '#'}:~:${[...new Set(words)].map((w) => `text=${enc(w)}`).join('&')}`;
}
function srcCell(it: Item, e: Endorser): string {
  // The source's name opens its page for this race; the dots and the lean word stay in the cell, and
  // how the lean was placed is one tap away.
  const url = pickURL(it, e);
  const name = url ? `<a class="sn" href="${esc(url)}" target="_blank" rel="noopener">${esc(e.short)}</a>` : `<span class="sn">${esc(e.short)}</span>`;
  return `<th scope="row">${name}<button class="lean-tap" data-act="basis" data-id="${esc(e.id)}" aria-label="${esc(`${e.short}: how its lean was placed`)}">${leanHTML(e.lean)}</button></th>`;
}
function spanCell(it: Item, e: Endorser, cols: string[], n: number): string | null {
  const r = (S.ballot!.ends[it.id] || {})[e.id];
  if (!r) return null;
  if (r.s === 'no_position') return `<td class="span np" colspan="${n}">Took no stand</td>`;
  if (r.s === 'not_found') return `<td class="span nf" colspan="${n}">No endorsement found</td>`;
  const c = r.c || [];
  if (!c.some((x) => cols.includes(x))) {
    const names = c.length ? c.map((x) => (it.kind === 'contest' ? (it.candidates.find((k) => k.name === x)?.short || x) : x)).join(', ') : (r.note || 'Endorsed');
    return `<td class="span" colspan="${n}">Endorses ${esc(names)}</td>`;
  }
  return null;
}
function gridHTML(it: Item, l: Lineup, cols: { key: string; head: string; sub: string; mine: boolean; aria?: string }[], foot: string): string {
  const rows = weighedIn(l);
  const keys = cols.map((c) => c.key);
  const body = rows.map((e) => {
    const span = spanCell(it, e, keys, cols.length);
    if (span) return `<tr>${srcCell(it, e)}${span}</tr>`;
    const r = (S.ballot!.ends[it.id] || {})[e.id]!;
    return `<tr>${srcCell(it, e)}${cols.map((c) => `<td class="${c.mine ? 'col-me' : ''}">${(r.c || []).includes(c.key) ? `<span class="hit" role="img" aria-label="${esc(e.short)} ${c.aria ? esc(c.aria) : `endorses ${esc(c.head)}`}">${CHECK}</span>` : ''}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="gridwrap"><table class="grid c${cols.length}">
    <colgroup><col class="src">${cols.map(() => '<col>').join('')}</colgroup>
    <thead><tr><th class="corner" scope="col">Your sources</th>${cols.map((c) => `<th scope="col" class="cand${c.mine ? ' col-me' : ''}"><span class="nm">${esc(c.head)}</span>${c.sub ? `<span class="py">${esc(c.sub)}</span>` : ''}</th>`).join('')}</tr></thead>
    <tbody>${body}</tbody>
    ${foot ? `<tfoot><tr><td></td>${foot}</tr></tfoot>` : ''}
  </table></div>`;
}
/* When none of your sources weighed in: one calm line instead of an empty table. */
function noneLineHTML(it: Item, l: Lineup): string {
  const parts: string[] = [];
  // "Don’t show endorsements" chosen: nothing to say about sources, so the row stays tight.
  if (!chosen().length) return '';
  if (!l.relevant.length) parts.push(`None of your sources cover this ${it.kind === 'measure' ? 'measure' : 'race'}.`);
  else {
    if (l.noStand.length) parts.push(`${l.noStand.map((e) => e.short).join(', ')} took no stand.`);
    if (l.notFound.length) parts.push(`No endorsement found from ${l.notFound.map((e) => e.short).join(', ')}.`);
    if (l.notChecked.length) parts.push(`Not checked yet: ${l.notChecked.map((e) => e.short).join(', ')}.`);
  }
  // A row whose only sources are paywalled says so once, in the paywall note under it.
  return parts.length ? `<p class="none-line">${esc(parts.join(' '))}</p>` : '';
}
/* Sources outside your lens that did pick here, marked as such. */
function othersHTML(it: Item): string {
  if (!chosen().length) return ''; // "Don’t show endorsements": no other sources either
  const ids = new Set(chosenIds());
  const others = S.ballot!.endorsers.filter((e) => !ids.has(e.id));
  const ol = lineup(it, others);
  const w = weighedIn(ol);
  if (!w.length) return '';
  const k = it.id;
  const open = S.ui.others.has(k);
  const list = open ? `<ul class="others">${ol.groups.flatMap((g) => g.sources.map((e) => { const u = pickURL(it, e); return `<li>${u ? `<a class="o-n" href="${esc(u)}" target="_blank" rel="noopener">${esc(e.short)}</a>` : `<span class="o-n">${esc(e.short)}</span>`}${sourceLean(e)}<span class="o-p">${esc(g.label)}</span>
      <button class="mini quiet" data-act="src" data-id="${esc(e.id)}" data-fk="add-${esc(it.id)}-${esc(e.id)}">Add to my sources</button></li>`; })).join('')}</ul>` : '';
  return `<div class="others-wrap"><button class="linkbtn" data-act="others" data-id="${esc(k)}" aria-expanded="${open}">${open ? 'Hide' : 'See'} ${plural(w.length, 'other source')} that endorsed here</button>${list}</div>`;
}

/* ---------- buttons ---------- */
function pickBtn(c: Contest, k: Candidate, cls = 'pick'): string {
  const id = esc(c.id);
  const fk = `pk-${id}-${hash(k.name, 4)}`;
  if (isRCV(c)) {
    const list = ranksOf(c.id);
    const r = list.indexOf(k.name) + 1;
    const label = r ? `Your ${ordinal(r)}<span class="vh">: ${esc(k.short)}. Tap to remove.</span>` : list.length < rankMax(c) ? `Rank<span class="vh"> ${esc(k.short)}</span> ${ordinal(list.length + 1)}` : `Rank<span class="vh"> ${esc(k.short)}</span>`;
    return `<button class="${cls}${r ? ' on' : ''}" data-act="rank" data-id="${id}" data-v="${esc(k.name)}" aria-pressed="${r > 0}" data-fk="${fk}">${label}</button>`;
  }
  if (isMultiSeat(c)) {
    const on = S.b.picks[`${c.id}|${k.name}`] === 'PICK';
    return `<button class="${cls}${on ? ' on' : ''}" data-act="mpick" data-id="${id}" data-v="${esc(k.name)}" aria-pressed="${on}" data-fk="${fk}">${on ? `${CHECK} Picked` : 'Pick'}<span class="vh"> ${esc(k.short)}</span></button>`;
  }
  const on = S.b.picks[c.id] === k.name;
  return `<button class="${cls}${on ? ' on' : ''}" data-act="pick" data-id="${id}" data-v="${esc(k.name)}" aria-pressed="${on}" data-fk="${fk}">${on ? `${CHECK} Your pick` : 'Pick'}<span class="vh"> ${esc(k.short)}</span></button>`;
}
const partyText = (c: Contest, k: Candidate): string => (isPartisan(c) ? k.party || 'No party listed' : '');

/* ---------- races ---------- */
const WINNERS = ['', 'One person wins.', 'Two people win.', 'Three people win.', 'Four people win.', 'Five people win.', 'Six people win.'];
const HOW_ONE = 'If no one has a majority of first choices, last place is dropped and those ballots count for their next choice, until someone has a majority.';
const HOW_MANY = 'Your vote counts for your top choice; if they’re knocked out, or already have enough votes to win, your vote (or the extra part of it) moves to your next choice.';
export function rcvURL(it: Contest): string | null {
  return it.rcv_url || it.sources.find((x) => /ranked.choice|\brcv\b/i.test(`${x.name} ${x.url}`))?.url || null;
}
function rcvHeadHTML(it: Contest): string {
  const url = rcvURL(it);
  return `<div class="rcv"><p><b>Ranked choice: rank up to ${it.rank_up_to}.</b> ${WINNERS[it.winners] || `${it.winners} people win.`}</p>
    <p class="small">${esc(it.rcv_how || (it.winners > 1 ? HOW_MANY : HOW_ONE))}${url ? ` ${ext(url, 'How the count works')} <span class="host">${esc(host(url))}</span>` : ''}</p></div>`;
}
const UP = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M10 4l-6 6.5M10 4l6 6.5M10 4v12.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
const X = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
function rankPanelHTML(it: Contest): string {
  const list = ranksOf(it.id);
  const max = rankMax(it);
  const id = esc(it.id);
  const extra = (it.rank_up_to || 0) > it.candidates.length ? ' The ballot also has a write-in line you can rank.' : '';
  if (!list.length) return `<p class="rank-empty">Tap <b>Rank</b> on candidates in the order you like them. You can rank just one. Ranking more never hurts your first choice.${extra}</p>`;
  const rows = list.map((name, i) => {
    const h = hash(name, 4);
    return `<li class="rank-row"><span class="rank-n" aria-hidden="true">${i + 1}</span><span class="rank-nm"><span class="vh">${ordinal(i + 1)}: </span>${esc(name)}</span>
      ${i > 0 ? `<button class="ibtn" data-act="rup" data-id="${id}" data-v="${esc(name)}" aria-label="Move ${esc(name)} up to ${ordinal(i)}" title="Move up" data-fk="ru-${id}-${h}">${UP}</button>` : '<span class="ibtn-ph" aria-hidden="true"></span>'}
      <button class="ibtn" data-act="rx" data-id="${id}" data-v="${esc(name)}" aria-label="Remove ${esc(name)} from your ranking" title="Remove" data-fk="rx-${id}-${h}">${X}</button></li>`;
  }).join('');
  const left = list.length < max ? `${list.length} of ${max} ranked. Tap Rank on another candidate to add them ${ordinal(list.length + 1)}.` : `All ${max} ranked.`;
  return `<div class="rank-panel" role="group" aria-labelledby="rk-${id}"><span class="kick" id="rk-${id}">Your ranking</span>
    <ol class="rank-list">${rows}</ol><p class="small">${left}${list.length < max ? extra : ''}</p>
    <button class="pick on rdone" data-act="rdone" data-id="${id}" data-fk="rd-${id}">Done ranking</button></div>`;
}
function backedBy(c: Contest, k: Candidate, l: Lineup): string {
  if (isRCV(c)) {
    // A ranking names where each source put this candidate: "Ranked by Mercury (1st), Oregonian (3rd)".
    const row = S.ballot!.ends[c.id] || {};
    const by = l.groups.flatMap((g) => g.sources).map((e) => { const i = (row[e.id]?.c || []).indexOf(k.name); return i < 0 ? '' : `${e.short} (${ordinal(i + 1)})`; }).filter(Boolean);
    return by.length ? `<span class="by">${CHECK}<span>Ranked by ${esc(by.join(', '))}</span></span>` : '';
  }
  const by = l.groups.filter((g) => g.choices.includes(k.name)).flatMap((g) => g.sources);
  return by.length ? `<span class="by">${CHECK}<span>Endorsed by ${esc(by.map((e) => e.short).join(', '))}</span></span>` : '';
}
/* Every candidate gets the same kind of line: their own words (quote marked), "no statement
   found" when a real search found none, or, when nobody has looked yet, a neutral line that
   says so without implying a search. */
export const NOT_LOOKED = 'We haven’t looked up their own words yet.';
const notLooked = (k: Candidate): boolean => !k.own_words.length && k.own_words_status !== 'none_found';
function wordsLine(k: Candidate): string {
  const o = k.own_words[0];
  // A voter guide that only lists a write-in candidate is not their own words.
  if (o && isWriteIn(k) && /refers readers to VOTE411/i.test(o.text)) return '<span class="cl-w none">Write-in candidate. No statement found.</span>';
  if (o) return `<span class="cl-w${o.is_quote ? ' q' : ''}">${o.is_quote ? (/["“”]/.test(o.text) ? esc(o.text) : `“${esc(o.text)}”`) : escP(o.text)}</span>`;
  if (k.own_words_status === 'none_found') return `<span class="cl-w none">No campaign statement found${k.own_words_checked ? ` (checked ${esc(fmtShort(k.own_words_checked.on))})` : ''}.</span>`;
  return `<span class="cl-w none">${NOT_LOOKED}</span>`;
}
/* Write-in candidates fold into one line when there are two or more, so the real choice isn't
   pushed off the screen; one you picked always stays in view. */
const isWriteIn = (k: Candidate): boolean => k.parties.includes('Write-in') || /^write-?in$/i.test(k.party || '');
function listHTML(c: Contest, l: Lineup, only?: Candidate[]): string {
  const cands = only || orderCandidates(c, l);
  const chosen = (k: Candidate) => (isRCV(c) ? ranksOf(c.id).includes(k.name) : isMultiSeat(c) ? S.b.picks[`${c.id}|${k.name}`] === 'PICK' : S.b.picks[c.id] === k.name);
  const row = (k: Candidate) => `<li class="cl${chosen(k) ? ' on' : ''}">
      <span class="cl-n"><b>${esc(k.name)}</b><span class="py">${esc([partyText(c, k), k.incumbent ? 'incumbent' : '', k.challenged ? 'challenged' : ''].filter(Boolean).join(', '))}</span>${backedBy(c, k, l)}${wordsLine(k)}</span>
      ${pickBtn(c, k, 'pick cl-b')}</li>`;
  const wi = cands.filter((k) => isWriteIn(k) && !chosen(k));
  // With endorsements off there's no grid, so each candidate's own words show in full (UX walk, Oct 20).
  const cls = chosenIds().length ? 'clist' : 'clist full';
  if (wi.length < 2) return `<ol class="${cls}">${cands.map(row).join('')}</ol>`;
  const k = `wi-${c.id}`;
  const open = isOpen(k);
  const last = (n: string) => n.replace(/\s*'[^']*'\s*/, ' ').trim().split(/\s+/).pop() || n;
  return `<ol class="${cls}">${cands.filter((x) => !wi.includes(x)).map(row).join('')}
    <li class="cl wi-fold"><span class="cl-n">${wi.length} write-in candidates: ${esc(wi.map((x) => last(x.name)).join(', '))}.</span><button class="linkbtn" data-act="open" data-k="${esc(k)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'}</button></li>
    ${open ? wi.map(row).join('') : ''}</ol>`;
}
function voicesHTML(c: Contest, cands: Candidate[]): string {
  if (cands.length && cands.every(notLooked)) return c.is_retention ? '' : `<div class="voices"><h4>In their own words</h4><p class="nostmt">We haven’t looked up these candidates’ own words yet.</p></div>`;
  const bits = cands.map((k) => {
    const o = k.own_words[0];
    if (o && isWriteIn(k) && /refers readers to VOTE411/i.test(o.text)) return `<p class="nostmt"><b>${esc(k.short)}:</b> Write-in candidate. No statement found.</p>`;
    if (o) {
      const quote = o.is_quote;
      return `<figure class="pq${quote ? '' : ' para'}"><blockquote class="clamp">${quote ? (/["“”]/.test(o.text) ? esc(o.text) : `“${esc(o.text)}”`) : escP(o.text)}</blockquote>
        <figcaption><b>${esc(k.short)}</b>${quote ? '' : ', paraphrased by us'}${o.source ? `. ${wordsSrc(o)}` : ''}</figcaption></figure>`;
    }
    if (k.own_words_status === 'none_found') {
      const ch = k.own_words_checked;
      return `<p class="nostmt"><b>${esc(k.short)}:</b> No campaign statement found${ch ? `; we checked ${esc(ch.where.join(', ') || 'their sites')} on ${esc(fmtShort(ch.on))}` : ''}.</p>`;
    }
    return `<p class="nostmt"><b>${esc(k.short)}:</b> ${NOT_LOOKED}</p>`;
  }).filter(Boolean);
  return bits.length ? `<div class="voices"><h4>In their own words</h4>${bits.join('')}</div>` : '';
}
const fmtShort = (iso: string): string => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };

function raceHTML(c: Contest): string {
  const l = lineup(c);
  const w = weighedIn(l);
  const rcv = isRCV(c);
  const multi = isMultiSeat(c);
  // Write-ins don't take up the grid's room: Texas's governor and senate races are three names and
  // four write-ins each, and read as a list while every other race read as the grid (Kevin, Oct 21).
  // The write-ins fold under the grid as they do under a list.
  const real = c.candidates.filter((k) => !isWriteIn(k));
  const useGrid = !rcv && w.length > 0 && real.length > 0 && real.length <= 6;
  let body = '';
  let shown: Candidate[] = c.candidates;
  if (useGrid) {
    const ordered = orderCandidates(c, l);
    const cands = ordered.filter((k) => !isWriteIn(k));
    const pages = Math.ceil(cands.length / PAGE);
    const mineIdx = cands.findIndex((k) => (multi ? S.b.picks[`${c.id}|${k.name}`] === 'PICK' : S.b.picks[c.id] === k.name));
    const page = Math.min(S.ui.page[c.id] ?? (mineIdx >= 0 ? Math.floor(mineIdx / PAGE) : 0), pages - 1);
    shown = cands.slice(page * PAGE, page * PAGE + PAGE);
    const cols = shown.map((k) => ({ key: k.name, head: k.short, sub: [partyText(c, k), k.incumbent ? 'incumbent' : '', k.challenged ? 'challenged' : ''].filter(Boolean).join(', '), mine: multi ? S.b.picks[`${c.id}|${k.name}`] === 'PICK' : S.b.picks[c.id] === k.name }));
    const foot = shown.map((k) => `<td>${pickBtn(c, k)}</td>`).join('');
    body += gridHTML(c, l, cols, foot);
    if (pages > 1) {
      const next = (page + 1) % pages;
      const others = cands.slice(next * PAGE, next * PAGE + PAGE);
      body += `<button class="pager" data-act="page" data-id="${esc(c.id)}" data-v="${next}" data-fk="pg-${esc(c.id)}">${ARROW_LEFT_OR_RIGHT(next > page)}<span>${next > page ? `See the other ${others.length}: ${esc(listNames(others))}` : `Back to ${esc(listNames(others))}`}</span></button>`;
    }
    const wi = ordered.filter(isWriteIn);
    if (wi.length) body += listHTML(c, l, wi);
  } else {
    if (!w.length) body += noneLineHTML(c, l);
    if (rcv) body += rankPanelHTML(c);
    body += listHTML(c, l);
  }
  body += quietLines(l, c, w.length > 0);
  if (multi) {
    const n = c.candidates.filter((k) => S.b.picks[`${c.id}|${k.name}`] === 'PICK').length;
    body = `<p class="seats"><b>Fills ${c.vote_for} seats:</b> pick up to ${c.vote_for}. ${n ? `${n} picked.` : ''}</p>${body}${n && n < c.vote_for && status(c) === 'open' ? `<button class="mini" data-act="mdone" data-id="${esc(c.id)}">Leave the other seats blank</button>` : ''}`;
  }
  const nonpartisan = !isPartisan(c) ? '<p class="ob-meta">Nonpartisan race: no party labels on the ballot.</p>' : '';
  return `${c.office_explainer ? clampP(`ex-${c.id}`, c.office_explainer, 22, 'ob-lede') : ''}
    ${headsHTML(headsUp(`item:${c.id}`))}
    ${rcv ? rcvHeadHTML(c) : ''}${nonpartisan}
    ${raceRatingsHTML(c)}
    ${body}
    ${rosterHTML(c)}
    ${othersHTML(c)}
    ${useGrid ? voicesHTML(c, shown) : ''}`;
}
/* Who can still come off this ballot, and who has (Candidate.challenged, Contest.off_ballot): by the election office's own
   list, as of its day. Nothing once the polls close. */
export function rosterHTML(c: Contest): string {
  if (resultsMode()) return '';
  const open = c.candidates.filter((k) => k.challenged).map((k) => k.name);
  const off = (why: string): string[] => (c.off_ballot || []).filter((x) => x.why === why).map((x) => x.name);
  const lines = [
    open.length ? `<b>Challenged:</b> ${esc(andList(open))}. Someone objected to ${open.length === 1 ? 'this candidate’s' : 'these candidates’'} paperwork, and the election board hasn’t decided yet.` : '',
    off('removed').length ? `<b>Taken off the ballot:</b> ${esc(andList(off('removed')))}.` : '',
    off('withdrawn').length ? `<b>Dropped out:</b> ${esc(andList(off('withdrawn')))}.` : '',
  ].filter(Boolean);
  if (!lines.length) return '';
  const src = c.sources[0];
  return `<div class="roster">${lines.map((l) => `<p>${l}</p>`).join('')}${src ? `<p class="fine">${ext(src.url, src.name)}</p>` : ''}</div>`;
}
const listNames = (ks: Candidate[]): string => ks.length <= 1 ? (ks[0]?.short || '') : `${ks.slice(0, -1).map((k) => k.short).join(', ')} and ${ks[ks.length - 1].short}`;
const ARROW_LEFT_OR_RIGHT = (fwd: boolean): string => (fwd ? ARROW : '<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path d="M12 3L6 9l6 6" fill="none" stroke="currentColor" stroke-width="2"/></svg>');

/* ---------- judges ---------- */
function reviewHTML(r: Review | null, c: Candidate): string {
  if (!r) return '';
  const ev = (c.evaluations || []);
  const off = ev.find((e) => e.kind === 'official_commission' || e.kind === 'bar_committee');
  const findings = r.concerns.filter((x) => !x.reason);
  const reasons = r.concerns.filter((x) => x.reason).filter((x, i, a) => a.findIndex((y) => y.text === x.text) === i).slice(0, 3);
  const notes = [
    ...r.strengths.slice(0, 1).map((x) => `<p class="nq"><b>${esc(x.by)} noted:</b> “${esc(x.text)}”</p>`),
    ...findings.map((x) => `<p class="nq"><b>${esc(x.by)} noted a concern:</b> “${esc(x.text)}”</p>`),
    ...reasons.map((x) => `<p class="nq"><b>${esc(x.by)}’s reason:</b> “${esc(x.text)}”</p>`),
  ].join('');
  // The survey in one plain sentence when we can say it honestly; the rows otherwise.
  const plain = off ? surveySentence(off, c.name) : null;
  const lines = off && !plain ? surveyLines(off) : [];
  const survey = plain ? `<div class="sv"><p>${esc(plain.sentence)}</p>${plain.note ? `<p class="fine">${esc(plain.note)}</p>` : ''}${off!.survey!.report_url ? `<p class="fine">${ext(off!.survey!.report_url, 'Full survey report')}</p>` : ''}</div>`
    : lines.length ? `<div class="sv"><p>The survey:</p><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${off!.survey!.report_url ? `<p class="fine">${ext(off!.survey!.report_url, 'The survey report')}</p>` : ''}</div>`
    : off && off.survey_note ? `<p class="sv fine">${esc(off.survey_note)}</p>` : '';
  // Bar associations: each one's full name, its rating and its page, one tap away.
  const k = `eg-${hash(c.name)}`;
  const each = r.groups && r.groups.length ? `<button class="linkbtn" data-act="open" data-k="${k}" aria-expanded="${isOpen(k)}">${isOpen(k) ? 'Hide the ratings' : 'See each bar association’s rating'}</button>${isOpen(k) ? `<ul class="bul eg">${r.groups.map((g) => `<li>${ext(g.url, g.by)}: ${escP(g.rating)}</li>`).join('')}</ul>` : ''}` : '';
  return `<div class="finding ${r.tone}"><p class="q">${esc(r.line)}</p>${notes}${survey}${each}
    ${r.links.length ? `<p class="fl">${r.links.map((x) => ext(x.url, x.label)).join(' · ')}</p>` : ''}</div>`;
}
/* Ratings in a contested judicial race: lawyer polls with every candidate's count side by side,
   then each candidate's bar ratings. No tone color on either. With polls, their one-line lede says
   what they are, so the state's note on what a rating means doesn't say it again under them (UX
   walk, Oct 20: Texas read the same caveat four times before the Pick buttons). */
export function raceRatingsHTML(c: Contest): string {
  if (!hasRatings(c)) return '';
  const polls = pollsFor(c);
  const groups = raceRatings(c);
  const k = `rr-${c.id}`;
  const pollHTML = polls.map((p) => `<li><b>${esc(p.by_short)}</b>, ${esc(p.label)}: ${p.counts.map((x) => `${esc(x.short)} ${x.votes == null ? 'not in this poll' : x.votes.toLocaleString('en-US')}`).join(' · ')}.${p.caveat ? ` <span class="muted">${esc(p.caveat)}</span>` : ''} ${ext(p.url, 'Source')}</li>`).join('');
  const groupHTML = groups.map((g) => `<li><b>${esc(g.name)}:</b> ${esc(g.review.line.replace(/\.$/, ''))}.${isOpen(k) && g.review.concerns.length ? ` <span class="muted">${g.review.concerns.slice(0, 2).map((x) => `${esc(x.by)}: “${esc(x.text)}”`).join(' ')}</span>` : ''}</li>`).join('');
  const jr = judicialReview();
  return `<div class="ratings">
    ${polls.length ? `<h4>Lawyer preference polls</h4><p class="fine">A count of which candidate responding lawyers prefer. Not an endorsement or a job review.</p><ul>${pollHTML}</ul>` : ''}
    ${groups.length ? `<h4>Bar association ratings</h4><ul>${groupHTML}</ul>${groups.some((g) => g.review.concerns.length) ? `<button class="linkbtn" data-act="open" data-k="${esc(k)}" aria-expanded="${isOpen(k)}">${isOpen(k) ? 'Hide the reasons' : 'Show the reasons they gave'}</button>` : ''}` : ''}
    ${jr && jr.what_the_rating_means && !polls.length ? `<p class="fine">${escP(leadRest(jr.what_the_rating_means, 30)[0])}</p>` : ''}
  </div>`;
}
function meansLineHTML(): string {
  // The same plain answer the judges section leads with, not the review's process.
  const lead = judgesLead();
  if (lead) return `<p class="ob-meta"><b>What it means:</b> ${escP(lead)}</p>`;
  const jr = judicialReview();
  if (!jr || !jr.what_the_rating_means) return '';
  return `<p class="ob-meta"><b>What the rating means:</b> ${escP(leadRest(jr.what_the_rating_means, 24)[0])}</p>`;
}
function noReviewHTML(c: Contest): string {
  const jr = judicialReview();
  const out: string[] = [];
  if (c.why_it_matters) out.push(clampP(`wim-${c.id}`, c.why_it_matters, 26, 'ob-lede'));
  if (jr && jr.who_reviews) out.push(`<p class="ob-meta">${escP(jr.who_reviews)}</p>`);
  return out.join('');
}
function judgeHTML(c: Contest): string {
  const j = c.candidates[0];
  const v = S.b.picks[c.id];
  const r = candidateReview(j, !!c.is_retention);
  return `${c.office_explainer ? clampP(`ex-${c.id}`, c.office_explainer, 22, 'ob-lede') : ''}
    ${headsHTML(headsUp(`item:${c.id}`))}
    ${r ? reviewHTML(r, j) + meansLineHTML() : noReviewHTML(c)}
    ${weighedIn(lineup(c)).length ? sourcesYesNo(c) : pwOnly(c)}
    <div class="duo" role="group" aria-label="Keep ${esc(j.name)}?">
      <button class="pick tall${v === 'YES' ? ' on' : ''}" data-act="pick" data-id="${esc(c.id)}" data-v="YES" aria-pressed="${v === 'YES'}" data-fk="pb-${esc(c.id)}-y"><span>Keep</span><small>Mark yes on the ballot</small></button>
      <button class="pick tall${v === 'NO' ? ' on' : ''}" data-act="pick" data-id="${esc(c.id)}" data-v="NO" aria-pressed="${v === 'NO'}" data-fk="pb-${esc(c.id)}-n"><span>Remove</span><small>Mark no on the ballot</small></button>
    </div>`;
}
function multiJudgeHTML(c: Contest): string {
  const p = S.b.picks;
  const done = c.candidates.filter((k) => p[`${c.id}|${k.name}`]).length;
  return `${c.office_explainer ? clampP(`ex-${c.id}`, c.office_explainer, 22, 'ob-lede') : ''}
    ${headsHTML(headsUp(`item:${c.id}`))}${meansLineHTML()}
    <p class="seats"><b>${done} of ${c.candidates.length} answered.</b> You vote keep or remove on each judge.</p>
    <ul class="judges">${c.candidates.map((k) => {
      const key = `${c.id}|${k.name}`;
      const v = p[key];
      const r = candidateReview(k, true);
      const bk = `jb-${key}`;
      return `<li><div class="j-top"><span class="j-nm"><b>${esc(k.name)}</b>${r ? `<span class="j-rv ${r.tone}">${esc(r.main)}${r.split ? ', split' : ''}</span>` : ''}</span>
        <span class="yn" role="group" aria-label="Keep ${esc(k.name)}?">
          <button class="mini${v === 'YES' ? ' on' : ''}" data-act="jpick" data-k="${esc(key)}" data-v="YES" aria-pressed="${v === 'YES'}" data-fk="jp-${hash(key)}-y">Keep</button>
          <button class="mini${v === 'NO' ? ' on' : ''}" data-act="jpick" data-k="${esc(key)}" data-v="NO" aria-pressed="${v === 'NO'}" data-fk="jp-${hash(key)}-n">Remove</button></span></div>
        ${r || k.background || k.own_words.length ? `<button class="linkbtn" data-act="open" data-k="${esc(bk)}" aria-expanded="${isOpen(bk)}">${isOpen(bk) ? 'Less' : 'About this judge'}</button>` : ''}
        ${isOpen(bk) ? `<div class="j-more">${reviewHTML(r, k)}${k.background ? `<p class="small">${escP(k.background)}</p>` : ''}${!r && k.own_words[0] ? `<p class="small">${escP(k.own_words[0].text)} ${wordsSrc(k.own_words[0])}</p>` : ''}</div>` : ''}</li>`;
    }).join('')}</ul>${pwOnly(c)}`;
}
/* A row whose sources made no readable pick still names its paywalled and bot-checked ones, once (Kevin, Oct 19). */
const pwOnly = (it: Item): string => { const l = lineup(it); return paywallRowHTML(l.paywalled, cheatTitle(it)) + blockedRowHTML(l.blocked, cheatTitle(it)); };
/* Sources' yes/no on a measure or a judge, as a two-column grid. */
function sourcesYesNo(it: Item): string {
  const l = lineup(it);
  const mine = S.b.picks[it.id];
  const judge = it.kind === 'contest';
  const cols = [
    { key: 'YES', head: judge ? 'Said keep' : 'Said yes', sub: '', mine: mine === 'YES', aria: judge ? 'says keep' : 'says yes' },
    { key: 'NO', head: judge ? 'Said remove' : 'Said no', sub: '', mine: mine === 'NO', aria: judge ? 'says remove' : 'says no' },
  ];
  return `${gridHTML(it, l, cols, '').replace('class="grid c2"', 'class="grid c2 grid-yn"')}${quietLines(l, it)}`;
}

/* ---------- measures ---------- */
const CONFLICT = /conflict|cancel|nullif|more yes votes/i;
/* The catch box repeats the heads-up when they share their first words; show it once. */
const sameAsHeads = (m: Measure): boolean => {
  const c = (m.confusing_wording_note || '').slice(0, 50).toLowerCase();
  return !!c && headsUp(`item:${m.id}`).some((h) => h.toLowerCase().includes(c));
};
const linkedTo = (m: Measure): Measure[] => m.links.map((id) => S.ballot!.byId.get(id)).filter((x): x is Measure => !!x && x.kind === 'measure');
const bareNum = (o: Measure) => o.number.replace(/^(Proposition|Prop\.?|Amendment|Measure|Question)\s+/i, '');
/* The links to a measure's partners, with the voter's own pick on each. */
function partnerLinks(m: Measure): string {
  return linkedTo(m).map((o) => { const v = S.b.picks[o.id]; return `<button class="linkbtn" data-act="goto" data-id="${esc(o.id)}">${esc(o.number)}</button>${v === 'YES' || v === 'NO' ? ` (you: ${v === 'YES' ? 'yes' : 'no'})` : ''}`; }).join(' and ');
}
/* A heads-up that already names this measure's partners carries their links itself, and the
   separate "Read with" box is dropped: one box per conflict. */
const headsNamesPartners = (m: Measure): boolean => {
  const heads = headsUp(`item:${m.id}`).join(' ');
  return linkedTo(m).length > 0 && linkedTo(m).some((o) => heads.includes(bareNum(o)));
};
function measureHeadsHTML(m: Measure): string {
  const list = headsUp(`item:${m.id}`);
  if (!headsNamesPartners(m)) return headsHTML(list);
  const yesBoth = S.b.picks[m.id] === 'YES' && linkedTo(m).some((o) => S.b.picks[o.id] === 'YES');
  return list.map((t, i) => `<p class="heads${yesBoth ? ' warn' : ''}"><b>Heads up:</b> ${escP(t)}${i === 0 ? ` Read with ${partnerLinks(m)}.${yesBoth ? ' <b>You picked yes on more than one of these.</b>' : ''}` : ''}</p>`).join('');
}
function duelHTML(m: Measure): string {
  const others = linkedTo(m);
  if (!others.length || headsNamesPartners(m)) return '';
  const text = [m.plain_summary, m.confusing_wording_note, m.current_law].filter(Boolean).join(' ');
  // A list number left over from the source ("(2) It conflicts with...") is dropped.
  const found = (text.split(/(?<=[.!?])\s+/).find((s) => CONFLICT.test(s)) || '').replace(/^\(\d+\)\s*/, '');
  // One box per conflict: when a heads-up on this measure already names the others, or the
  // catch below says the same sentence, this box only links them.
  const said = !!m.confusing_wording_note && m.confusing_wording_note.includes(found.slice(0, 40));
  const rule = said ? '' : found;
  const yesBoth = S.b.picks[m.id] === 'YES' && others.some((o) => S.b.picks[o.id] === 'YES');
  const picks = partnerLinks(m);
  return `<div class="heads${yesBoth ? ' warn' : ''}"><b>Read with ${picks}.</b> ${rule ? escP(rule) : 'They conflict.'}${yesBoth ? ' <b>You picked yes on more than one of these.</b>' : ''}</div>`;
}
/* The official title, two lines at most: some run to 239 words. The whole wording is in the
   Full details, one tap away. */
function officialTitleHTML(m: Measure): string {
  if (!m.official_title) return '';
  const long = m.official_title.split(/\s+/).length > 24;
  return `<p class="ob-meta ot${long ? ' two' : ''}">Official title: ${escP(m.official_title)}</p>${long ? `<button class="linkbtn ot-more" data-act="reader" data-id="${esc(m.id)}" data-fk="ot-${esc(m.id)}">Read the full ballot wording</button>` : ''}`;
}
function thresholdLine(m: Measure): string {
  const label = thresholdLabel(m.pass_threshold);
  const who = m.referred_by === 'citizen_initiative' ? 'Put on the ballot by a citizen petition.' : m.referred_by === 'legislature' ? 'Put on the ballot by the legislature.' : '';
  return label || who ? `<p class="ob-meta">${escP([label, who].filter(Boolean).join(' '))}</p>` : '';
}
function measureHTML(m: Measure): string {
  const v = S.b.picks[m.id];
  const l = lineup(m);
  return `${m.plain_summary ? clampP(`sum-${m.id}`, m.plain_summary, 30, 'ob-lede') : ''}
    <div class="means">
      <div class="mean${v === 'YES' ? ' mine' : ''}"><h4>A yes vote means</h4><p>${escP(m.yes_means || 'Not written up yet. See the official text.')}</p></div>
      <div class="mean no${v === 'NO' ? ' mine' : ''}"><h4>A no vote means</h4><p>${escP(m.no_means || 'Not written up yet. See the official text.')}</p></div>
    </div>
    ${measureHeadsHTML(m)}
    ${duelHTML(m)}
    ${m.confusing_wording_note && !sameAsHeads(m) ? `<div class="heads"><b>The wording has a catch.</b> ${clampP(`cw-${m.id}`, m.confusing_wording_note, 26).replace(/^<p>|<\/p>$/g, '')}</div>` : ''}
    ${thresholdLine(m)}
    ${officialTitleHTML(m)}
    ${weighedIn(l).length ? sourcesYesNo(m) : `${noneLineHTML(m, l)}${quietLines(l, m, false)}`}
    ${othersHTML(m)}
    <div class="duo" role="group" aria-label="Your vote on ${esc(m.number)}">
      <button class="pick tall${v === 'YES' ? ' on' : ''}" data-act="pick" data-id="${esc(m.id)}" data-v="YES" aria-pressed="${v === 'YES'}" data-fk="pb-${esc(m.id)}-y"><span>Yes</span></button>
      <button class="pick tall${v === 'NO' ? ' on' : ''}" data-act="pick" data-id="${esc(m.id)}" data-v="NO" aria-pressed="${v === 'NO'}" data-fk="pb-${esc(m.id)}-n"><span>No</span></button>
    </div>`;
}

/* ---------- info rows: the candidates depend on your exact address (until the office's count names who won) ---------- */
function infoHTML(c: Contest): string {
  const sb = sampleBallot();
  return `${c.office_explainer ? `<p class="ob-lede">${escP(c.office_explainer)}</p>` : ''}<p class="ob-meta">${escP(c.scope_plain)}</p>${hasNumbers(resultOf(c)) ? '' : `
    <p class="ob-meta">The candidates depend on your exact address, so they aren’t in this guide.${sb ? ` ${ext(sb.url, sb.label)}.` : ''}</p>`}`;
}

/* ---------- the foot of every open row ---------- */
function footHTML(it: Item): string {
  const s = status(it);
  const decided = s === 'decided' || s === 'auto' || s === 'skipped';
  const hasNote = !!(S.b.notes[it.id] || '').trim();
  const noteOpen = S.ui.noteOpen.has(it.id) || hasNote;
  const rcv = it.kind === 'contest' && isRCV(it);
  const acts = [
    s !== 'info' ? `<button class="mini quiet" data-act="skip" data-id="${esc(it.id)}" aria-pressed="${s === 'skipped'}" data-fk="sk-${esc(it.id)}">${s === 'skipped' ? 'Left blank. Undo' : 'Leave blank'}</button>` : '',
    decided && s !== 'skipped' ? `<button class="mini quiet" data-act="clear" data-id="${esc(it.id)}" data-fk="cl-${esc(it.id)}">${rcv ? 'Clear my ranking' : 'Clear my pick'}</button>` : '',
    noteOpen ? '' : `<button class="mini quiet" data-act="note" data-id="${esc(it.id)}">Add a note</button>`,
    `<button class="mini quiet" ${reportRowAttrs(it, `rp-${it.id}`)}>Report a problem</button>`,
  ].filter(Boolean).join('');
  const auto = S.b.auto[it.id] && decided ? `<p class="filled">${esc(S.b.auto[it.id])}. <button class="linkbtn" data-act="clear" data-id="${esc(it.id)}">Clear it</button></p>` : '';
  return `${auto}<div class="ob-acts">${acts}</div>
    ${noteOpen ? `<label class="note-ed"><span class="kick">Your note</span><textarea data-note="${esc(it.id)}" data-fk="note-${esc(it.id)}" rows="2" maxlength="500" placeholder="Only you see this.${S.tryMode ? '' : ' It saves as you type.'}">${esc(S.b.notes[it.id] || '')}</textarea></label>` : ''}
    ${s === 'info' ? '' : `<button class="deeper" data-act="reader" data-id="${esc(it.id)}" data-fk="rd-${esc(it.id)}"><span><b>Full details</b><small>${it.kind === 'measure' ? 'The ballot wording, both sides, the cost, every source’s reason' : it.kind === 'contest' && it.is_retention ? 'The full review, the judge’s background, the links' : 'The candidates in their own words, every source’s reason, official links'}</small></span>${ARROW}</button>`}`;
}

/* ---------- results (Nov 3, results Phase 1) ----------
   An open row once its count is read: the count and status line, the vote table (your pick ticked in gold), the
   election office with its own update time and progress words and its results link, AP's race calls under federal
   and statewide races, then "Endorsement sources" folded over the grid as it is today (closed once the race has
   numbers, open while it has none), then the rest as today. Words are the honesty rules' (model/results.ts). */
const CHEV_S = '<span class="cv" aria-hidden="true"><svg class="chev" viewBox="0 0 14 14"><path d="M2 5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></span>';
const officeLink = (r: { url: string; source: string }, name = sourceName(r.source)): string => ext(r.url, `${name} results`);
/* The office's page as the open row's one button (overnight): "Travis County results", named as on the row. */
const officeBtn = (url: string, text: string): string => `<p class="rs-go">${ext(url, text, 'mini')}</p>`;
/* When the office says it posts (data/results-sources.json's wait_line), for a race it hasn't posted yet. */
const waitLine = (id: string): string => (S.ballot?.howto.results?.sources || []).find((x) => x.id === id)?.wait_line || '';
/* The office's own note on this race (the Worker's `note`: a feed cut off at an earlier update, a measure counted in
   two parts), shown as written. */
const noteHTML = (r: ItemResult): string => (r.note && r.note.trim() ? `<p class="rs-src rs-note">${esc(r.note.trim())}</p>` : '');
function sourceLineHTML(r: ItemResult): string {
  const s = R.file?.sources.find((x) => x.id === r.source);
  const name = s?.name || sourceName(r.source);
  const down = !!s && sourceDown(s);
  const at = r.updated || s?.updated || null;
  const when = down ? `Couldn’t reach ${name}. Showing its ${at ? `${fmtTime(at)} ` : 'last '}numbers.` : at ? `${name} last posted ${fmtTime(at)}.` : `${name}: source update time unavailable.`;
  const words = `${esc(labelWords(s))}${r.reporting ? ` “${esc(r.reporting.replace(/\.$/, ''))}.”` : ''}`;
  return `<p class="rs-src">${esc(when)}${words} ${officeLink(r, name)}</p>`;
}
/* Under an official ending the guide holds itself (data/outcomes/): the runoff that decided it, the offices that each
   count part of it (Cook's two; every county a district reaches) or the precincts that each counted the question, the
   document, and a note last, since what it says can come after the count. */
const COUNT_WORD = ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
function outcomeHTML(it: Item): string {
  const e = outcomeOf(it)!;
  const day = (d: string): string => esc(fmtDate(d, { weekday: false }));
  const ran = 'runoff' in e && e.runoff ? `No one got more than half the vote on ${day(S.ballot!.howto.election_date)}, so the top two went to a runoff on ${day(e.runoff)}. ` : '';
  const made = e.as_of ? `The official count as of ${day(e.official_on)}.` : `Made official ${day(e.official_on)}.`, note = e.note ? ` ${esc(e.note.text)} ${ext(e.note.source, 'Source')}` : '';
  if (e.parts) {
    const n = COUNT_WORD[e.parts.length] || String(e.parts.length), N = n.charAt(0).toUpperCase() + n.slice(1);
    // Parts that all stand in one document are precincts of one office, not offices.
    const one = e.parts.every((p) => p.source === e.parts![0].source);
    return `<p class="rs-src">${made} ${N} ${one ? 'precincts each voted on this question separately' : 'offices count this race'}, and these are their ${n} official counts added together. ${one ? ext(e.source, 'See the official count') : andList(e.parts.map((p) => ext(p.source, `${p.name}’s count`)))}.${note}</p>`;
  }
  return `<p class="rs-src">${ran}${made} ${ext(e.source, 'no_totals' in e && e.no_totals ? 'See the official notice' : 'See the official count')}${note && `.${note}`}</p>`;
}
/* A race across counties: every county's slice we hold, each with its own numbers, words and time, and the counties we
   don't hold, by name. Never a sum. */
function slicesHTML(it: Item, r: ItemResult): string {
  const rows = (r.slices || []).map((sl) => {
    const name = countyLabel(sl.county);
    const nums = sl.measure && sl.measure.yes + sl.measure.no > 0 ? `Yes ${pct0(sl.measure.yes / (sl.measure.yes + sl.measure.no) * 100)}`
      : sl.candidates && leaders({ ...r, candidates: sl.candidates }).length === 1 ? (() => { const t = leaders({ ...r, candidates: sl.candidates })[0]; return `${shortOf(it, t.name)} ${pct0(t.pct)}`; })() : 'No numbers posted yet';
    const word = statusWord(sl.status);
    const at = sl.updated ? `, last posted ${fmtTime(sl.updated)}` : '';
    return `<li><b>${esc(name)}:</b> ${esc(nums)}${word ? ` (${esc(word)})` : ''}${esc(at)}.${sl.reporting ? ` “${esc(sl.reporting.replace(/\.$/, ''))}.”` : ''} ${ext(sl.url, `${name} results`)}</li>`;
  }).join('');
  // A statewide race held only as county shares (rule 9, Nov 4): the counties we don't hold point at the state's own
  // page, which has the statewide count. Elsewhere a county we don't hold posts its own count, "other counties" theirs.
  const st = sharesOnly(it, r) ? stateRow() : undefined;
  const miss = (r.missing || []).map((c) => {
    const say = st ? `The statewide count is on ${st.label || st.name}’s page.` : /\bcounties\b/i.test(c) ? 'Their election offices post their own counts.' : 'Its election office posts its own count.';
    return `<li><b>${esc(countyLabel(c))}:</b> not in this guide’s results. ${esc(say)}${st ? ` ${ext(st.results_url, `${st.label || st.name} results`)}` : ''}</li>`;
  }).join('');
  return `<p class="rs-src"><b>This race crosses county lines.</b> Each county posts its own count, and we don’t add them up.</p><ul class="rs-sl">${rows}${miss}</ul>`;
}
function tableHTML(it: Item, o: ReturnType<typeof resOpen>): string {
  // A winner no one ran against: no votes to list.
  if (!o.rows.length) return '';
  const judges = it.kind === 'contest' && isMultiJudge(it);
  const head = judges ? 'Judge' : it.kind === 'measure' ? 'Vote' : it.kind === 'contest' && it.is_retention ? 'Vote' : it.kind === 'contest' && isRCV(it) ? (outcomeOf(it) ? 'First round' : 'First choices') : 'Candidate';
  const body = o.rows.map((x) => `<tr class="${x.mine ? 'mine' : ''}${x.other ? ' wi' : ''}"><td><span class="nm">${x.mine ? '<i class="tk" aria-hidden="true"></i>' : ''}${esc(x.name)}</span>${x.party ? `<span class="py">${esc(x.party)}</span>` : ''}${x.mine ? `<span class="rk">${esc(x.said || 'Your pick')}</span>` : ''}</td><td class="n">${x.votes.toLocaleString('en-US')}</td><td class="n">${esc(pct1(x.pct))}</td></tr>`).join('');
  return `<table class="rtab"><thead><tr><th scope="col">${head}</th><th scope="col" class="n">${judges ? 'Keep' : 'Votes'}</th><th scope="col" class="n">${judges ? 'Keep %' : 'Vote %'}</th></tr></thead><tbody>${body}</tbody></table>`;
}
export function resultsHTML(it: Item, r: ItemResult): string {
  const b = S.ballot!;
  const ap = apRaceURL(it, b.st, b.stateName);
  const apLine = ap ? `<p class="rs-ap">${ext(ap, 'AP’s race calls')}</p>` : '';
  const office = officeShort(r.source);
  if (r.status === 'link_only') {
    const unmatched = r.reason === 'not matched';
    return `<div class="rs" data-res="link"><p class="rs-h">${esc(unmatched ? `${office} lists this race under another name, so we link to its count instead.` : `This race’s count is on ${office}’s page.`)}</p>
      ${officeBtn(r.url, officeText(r.source))}${noteHTML(r)}${apLine}</div>`;
  }
  if (!hasNumbers(r as ItemResult | null)) {
    const wl = waitLine(r.source);
    return `<div class="rs" data-res="pending"><p class="rs-h"><b>Not posted yet.</b>${wl ? ` ${esc(wl)}` : ''}</p>${sourceLineHTML(r)}${noteHTML(r)}${apLine}</div>`;
  }
  const o = resOpen(it, r);
  const spansCounties = (r.slices || []).length > 1 || (r.missing || []).length > 0;
  const rcv = it.kind === 'contest' && isRCV(it);
  const rounds = rcv ? rcvURL(it as Contest) : null;
  return `<div class="rs" data-res="${esc(r.status)}"><p class="rs-h">${o.word ? `<b>${esc(o.word)}</b> ` : ''}${esc(o.line)}</p>
    ${tableHTML(it, o)}
    ${o.unmatched.length ? `<p class="rs-src">Also in the office’s count, not in this guide: ${esc(o.unmatched.join(', '))}.</p>` : ''}
    ${noteHTML(r)}
    ${outcomeOf(it) ? outcomeHTML(it) : spansCounties ? slicesHTML(it, r) : sourceLineHTML(r)}
    ${rounds && !outcomeOf(it) ? `<p class="rs-src">${ext(rounds, 'See the round-by-round count')}</p>` : ''}
    ${apLine}</div>`;
}
/* A race the results file has nothing for, once the polls close (a state with no file yet, Colorado's amendments before
   the state's count was in): where its office posts it. */
function noResultHTML(it: Item): string {
  const b = S.ballot!;
  const ap = apRaceURL(it, b.st, b.stateName);
  const apLine = ap ? `<p class="rs-ap">${ext(ap, 'AP’s race calls')}</p>` : '';
  if (resultsWaiting()) return `<div class="rs" data-res="wait"><p class="rs-h">Checking the election office’s results…</p></div>`;
  const o = officeFor(it);
  const over = countOver(b.howto);
  return `<div class="rs" data-res="none"><p class="rs-h">${esc(o ? (over ? 'This guide doesn’t have this race’s count. The election office does.' : 'This guide has no count for this race yet.') : 'This guide has no count for this race. Your election office posts it.')}</p>
    ${o ? officeBtn(o.url, o.text) : ''}${apLine}</div>`;
}
/* "Endorsement sources", one line under the count: who among your sources picked what, then the grid as today. */
function sourcesSum(it: Item): string {
  const l = lineup(it);
  const w = weighedIn(l);
  if (!w.length) return 'None of your sources made a pick here.';
  return l.groups.map((g) => `${g.label}: ${plural(g.sources.length, 'source')}`).join(' · ');
}
export function openHTML(it: Item): string {
  let body: string;
  if (it.kind === 'measure') body = measureHTML(it);
  else if (status(it) === 'info') body = infoHTML(it);
  else if (isMultiJudge(it)) body = multiJudgeHTML(it);
  else if (it.is_retention) body = judgeHTML(it);
  else body = raceHTML(it);
  const r = resultOf(it);
  // Once the polls close, every open row leads with results: the count, or where the office posts it (overnight).
  const res = r ? resultsHTML(it, r) : resultsMode() ? noResultHTML(it) : '';
  if (res) {
    const k = `es-${it.id}`;
    // Closed by default once the race has numbers, open while it has none; a tap flips it either way.
    const open = hasNumbers(r) ? isOpen(k) : !isOpen(k);
    const fold = `<button class="rs-fold" data-act="open" data-k="${esc(k)}" aria-expanded="${open}" data-fk="${esc(k)}"><span class="rf-t"><span class="rf-h">Endorsement sources</span><span class="rf-s">${esc(chosen().length ? sourcesSum(it) : 'Your picks and the candidates')}</span></span>${CHEV_S}</button>`;
    return `<div class="ob" id="ob-${esc(it.id)}">${whereHTML(it)}${res}${fold}${open ? `<div class="rs-was">${body}</div>` : ''}${footHTML(it)}</div>`;
  }
  return `<div class="ob" id="ob-${esc(it.id)}">${whereHTML(it)}${body}${footHTML(it)}</div>`;
}
