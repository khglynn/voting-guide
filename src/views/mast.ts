/* The front door (ZIP, the place question, browse, not covered) and the ballot masthead:
   a forwarded friend must know in five seconds whose ballot this is and how to change it. */
import { S, readSaved, scenario, asItWas, isExample } from '../state';
import { esc, fmtDate, todayISO, BEFORE_DAY, ELECTION_DAY } from '../util';
import { ext, reportAttrs, shelfAttrs, UNDERWAY_SRC } from './common';
import { cityCount, trustHTML } from './trust';
export { cityCount } from './trust';
import { countyName } from './ledger';
import { doorPicksHTML, placeLine } from './setup';
import { covCardHTML } from './coverage';
import { stateName, tidyAddress } from '../geo';
import { pageWalk, decisionItems, type Ballot } from '../ballot';
import { addsHTML } from './adds';
import { offlineHTML } from '../offline';
import { inApp } from '../native';
import { framed, folder } from '../address';
import { anyPick } from '../model/results';
import { resultsLead, DONE_HEAD, RACE_CALLS, type ResultsLead } from '../model/plan';
import { ahead, laterOf, lookupIndex } from '../model/elections';
import { EXAMPLE } from '../model/example';

/* The day the first page is about: the guide's November election (a later one is `upcoming`, below). */
function electionDate(): string {
  const counts: Record<string, number> = {};
  Object.values(S.index?.states || {}).forEach((s) => { counts[s.election_date] = (counts[s.election_date] || 0) + 1; });
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}
/* The day after Election Day, and every day since. */
export const electionOver = (): boolean => todayISO() > (electionDate() || ELECTION_DAY);
/* The later ballot the first page is opening (model/elections.ts), while its election is still ahead: Chicago's of Feb
   23, 2027, from the ZIP's last digit on. Then the page is the plan page again, whatever November's says. */
function upcoming(): { election?: string; election_name?: string } | null {
  if (!S.index || scenario() || asItWas()) return null;
  const p = S.view === 'setup' && S.ballot ? laterOf(S.ballot.places)
    : S.view === 'loading' && /^\d{5}$/.test(S.zip) ? (() => { const ids = lookupIndex(S.index!).zips[S.zip] || []; return ids.length === 1 ? S.index!.places[ids[0]] : null; })() : null;
  return p && p.election && p.election >= todayISO() ? p : null;
}
/* "City election, Tue, Feb 23, 2027" */
const laterLine = (p: { election?: string; election_name?: string }): string => `${p.election_name || 'Election'}, ${fmtDate(p.election)}, ${p.election!.slice(0, 4)}`;
const dateline = (): string => { const d = electionDate(); return d ? `General election, ${fmtDate(d)}` : 'General election'; };
/* The first page's opening line: about voting right now, not about the guide. Its source is numbered 1, as
   in "How this guide works" (Kevin, Oct 28: "sources should use superscript numbers"); the 1 links to it.
   Once Election Day has passed, the plain dateline again. */
function kickerHTML(): string {
  const d = electionDate();
  if (!(d && todayISO() <= d)) return esc(dateline());
  const cite = `<sup class="cite"><a href="${esc(UNDERWAY_SRC.url)}" target="_blank" rel="noopener" aria-label="${esc(`Source 1: ${UNDERWAY_SRC.name}`)}">1</a></sup>`;
  return `Voting is underway in every state.${cite} Election Day is ${esc(fmtDate(d))}.`;
}

const offlinePart = (): string => `<div data-part="offline">${offlineHTML()}</div>`;

/* A visit that saves nothing says so at the top: the guide as it was, with the way on to the results and the way
   out; the example ballot, with whose picks it shows (model/example.ts; the way out is in the bar, ledger.ts); or a
   scenario ("Demo"). */
function tryBanner(): string {
  if (framed) return ''; // it says so in the strip along the top instead (framed.ts)
  const out = (text: string): string => `<a href="${esc(location.pathname)}" data-fk="try-out">${text}</a>`;
  if (asItWas()) {
    const go = (act: string, text: string): string => (S.view === 'ballot' ? `<button class="linkbtn" data-act="${act}" data-fk="${act}">${text}</button>` : '');
    return S.tryMode === 'before'
      ? `<div class="trybar" role="note"><p>You’re seeing the guide as it was on <span class="nw">${esc(fmtDate(todayISO()))}, ${todayISO().slice(0, 4)}.</span> Nothing you pick is saved.</p><p class="try-acts">${go('see-landed', 'See how it landed')}${out('Back to today')}</p></div>`
      : `<div class="trybar" role="note"><p>${S.view !== 'ballot' ? 'Nothing you pick here is saved.' : anyPick() ? `This is today, with your ${esc(fmtDate(BEFORE_DAY, { weekday: false }))} picks beside the results. They aren’t saved.` : 'This is today. Nothing you pick here is saved.'}</p><p class="try-acts">${go('see-before', `Back to ${esc(fmtDate(BEFORE_DAY, { weekday: false }))}`)}${out('Start fresh')}</p></div>`;
  }
  if (isExample()) return `<div class="trybar" role="note"><p><b>This is an example,</b> to show how yours could look. The picks are nobody’s: they follow newspapers and nonpartisan guides where they agree, and the official reviews of judges.</p><p class="try-acts"><a href="${beforeURL(`&place=${EXAMPLE.place}`)}" data-fk="example-before">See it before the election</a></p></div>`;
  return S.tryMode ? `<p class="trybar" role="status">Demo: “${esc(S.tryMode)}”. Nothing here is saved. <a href="${esc(location.pathname)}">Exit demo</a></p>` : '';
}

/* The address form. When the Census matched more than one address, "Which one is yours?" takes its
   place: each match is a button, and "None of these" brings the form back with what you typed. */
export function addrHTML(forPlaces = false): string {
  if (!S.ui.addrOpen) return '';
  const which = S.ui.addrWhich;
  if (which && which.length) {
    return `<div class="addr addr-which" role="group" aria-labelledby="aw-h">
    <p id="aw-h"><b>Which one is yours?</b></p>
    <div class="opts">${which.map((r, i) => `<button class="opt" type="button" data-act="addr-which" data-i="${i}" data-fk="aw-${i}"><b>${esc(tidyAddress(r.matched))}</b></button>`).join('')}</div>
    <div class="row-btns"><button class="mini quiet" type="button" data-act="addr-again" data-fk="aw-none">None of these</button></div>
  </div>`;
  }
  return `<form class="addr" data-form="addr" novalidate>
    <label for="addr-in"><b>Street address</b></label>
    <input id="addr-in" name="addr" data-fk="addr" autocomplete="street-address" placeholder="Street, city and ZIP" ${S.ui.addrBusy ? 'disabled' : ''}>
    <div class="row-btns"><button class="mini dark" type="submit" ${S.ui.addrBusy ? 'disabled' : ''}>${S.ui.addrBusy ? 'Looking up...' : forPlaces ? 'Find my ballot' : 'Find my districts'}</button>
      <button class="mini quiet" type="button" data-act="addr-close">Cancel</button></div>
    <p class="fine">We send your address only to the U.S. Census Bureau’s free lookup to find your districts, and we never store it. Double-check with your official sample ballot.</p>
    ${S.ui.addrMsg ? `<p class="small" role="status">${esc(S.ui.addrMsg)}</p>${addrNextHTML()}` : ''}
  </form>`;
}
/* After a lookup that went wrong: "Try again" when the Census didn't answer, and on a ballot with a
   district question left, "Pick them myself" (it opens the first one). */
function addrNextHTML(): string {
  const f = S.ui.addrFail;
  if (!f || S.ui.addrBusy) return '';
  const pick = S.view === 'ballot' && S.ballot && pageWalk().some((x) => x.question);
  const btns = [
    f === 'down' ? '<button class="mini dark" type="button" data-act="addr-retry" data-fk="addr-retry">Try again</button>' : '',
    pick ? '<button class="mini" type="button" data-act="addr-pick" data-fk="addr-pick">Pick them myself</button>' : '',
  ].join('');
  return btns ? `<div class="row-btns addr-next">${btns}</div>` : '';
}
/* "Try again" under a load error: the same ZIP, ballot or first visit again. */
const retryHTML = (): string => (S.retry ? '<p class="row-btns"><button class="mini dark" data-act="retry" data-fk="retry">Try again</button></p>' : '');

/* The ballot's place as the masthead names it: "Brooklyn (Kings County)" is "Brooklyn" (the note goes on the line
   below); a DC "not sure" is the city, not four ward names; a statewide ballot is its state. */
const dcWards = (b: Ballot): string[] | null => (b.places.length > 1 && b.places.every((p) => /^DC Ward \d+$/.test(p.label)) ? b.places.map((p) => p.label.replace('DC Ward ', '')) : null);
export const placeName = (b: Ballot): string => (dcWards(b) ? 'Washington, DC' : b.places.length ? b.places.map((p) => p.label.replace(/\s*\(.*\)$/, '')).join(' or ') : b.stateName);
/* What a saved PDF is called (browsers name it after the page's title) and print headers show, while printing
   (main.ts): "2611 Austin 78702 Voting Guide from vote.kevinhg.com". The election's year and month from the
   data, not today's clock; the place as the masthead names it; the ZIP when we know it. */
export function printTitle(): string | null {
  const b = S.ballot;
  if (!b) return null;
  const d = b.howto.election_date || '';
  const yymm = /^\d{4}-\d{2}/.test(d) ? `${d.slice(2, 4)}${d.slice(5, 7)}` : '';
  return [yymm, placeName(b), S.b.zip, 'Voting Guide from vote.kevinhg.com'].filter(Boolean).join(' ');
}

/* The example ballot on its way, or why it couldn't open: never the first page, which on that visit would save nothing. */
const exampleWait = (): string => `<header class="mast wrap">${tryBanner()}
      <h1 class="place" tabindex="-1" data-fk="place">${EXAMPLE.name}</h1>
      ${S.loadErr ? `<p class="zip-err" role="alert">${esc(S.loadErr)}</p>${retryHTML()}` : '<p class="where" role="status">Opening the ballot...</p>'}
    </header>`;
export function mastHTML(): string {
  if (S.view === 'ballot' && S.ballot) {
    const b = S.ballot;
    const wards = dcWards(b);
    const name = placeName(b);
    const note = wards ? `Ward ${wards.slice(0, -1).join(', ')} or ${wards[wards.length - 1]}` : b.places.length === 1 ? (b.places[0].label.match(/\((.*)\)$/) || [])[1] : '';
    // A city in several counties (Austin) shows just the state: three county names wrap to two lines.
    const county = b.places.length === 1 && b.st !== 'DC' && b.places[0].counties.length === 1 ? countyName(b.places[0]) : '';
    // "Travis County, Texas · 78704 · Change". The election office is in the plan's details.
    const where = [b.places.length ? (county && county !== b.stateName ? `${county}, ${b.stateName}` : b.stateName) : 'Statewide races', S.b.zip].filter(Boolean).join(' · ');
    // A later election's ballot says which one it is, with the way back to November's.
    const later = laterOf(b.places);
    return `<header class="mast wrap">${tryBanner()}
      <h1 class="place" tabindex="-1" data-fk="place">${esc(name)}</h1>
      ${later ? `<p class="elect"><b>${esc(laterLine(later))}</b>${S.index?.places[later.of!] ? ` <button class="linkbtn" data-act="other-ballot" data-ids="${esc(later.of!)}" data-fk="other-ballot">See ${esc(fmtDate(ELECTION_DAY, { weekday: false }))}’s</button>` : ''}</p>` : ''}
      ${note && !/county\)?$/i.test(note) ? `<p class="where-note">${esc(note.charAt(0).toUpperCase() + note.slice(1))}</p>` : ''}
      <p class="where"><span>${esc(where)} ·</span> ${isExample() ? `<span class="nw">${esc(fmtDate(b.howto.election_date, { weekday: false }))}, ${b.howto.election_date.slice(0, 4)}</span>` : '<button class="linkbtn chg" data-act="change-place" data-fk="change-place">Change</button>'}</p>
      ${offlineHTML()}
    </header>`;
  }
  return isExample() ? exampleWait() : doorHTML();
}

/* The first page: Kevin's line and the three ticks, then steps 1 and 2 on one sheet torn off the
   pad My plan is written on, so the plan you start here is the sheet you finish with; "Show my
   ballot" at its foot. The parts marked data-part repaint on their own (render.ts), so the ZIP box
   keeps its caret while the place line and the counts change under it. Once the first covered state's polls
   close, results lead instead (resultsDoorHTML); `data-door` names which page it is, so render.ts repaints the
   whole door when that changes. */
function doorHTML(): string {
  // Until the list of states arrives, the day alone says which page this is, so nobody who comes after the election
  // sees the voting-plan page first. What the counts are up to, and each state's results, wait for the list.
  const lead = S.index ? resultsLead(S.index.states) : todayISO() > ELECTION_DAY ? { after: true, head: '', sub: [], rows: [] } : null;
  doorShown = S.index ? keyOf(lead) : null;
  const next = upcoming();
  if (lead && !next) return resultsDoorHTML(lead);
  const ticks = ['Plain English', 'Full local details', next ? 'Pick by endorsements' : 'Pick by endorsements or party'];
  return `<header class="mast front wrap" data-door="plan">${tryBanner()}
    ${offlinePart()}
    <div class="mast-top" data-part="kicker"><p class="dateline">${next ? esc(laterLine(next)) : kickerHTML()}</p></div>
    <h1 class="place">Quickly make your voting plan.</h1>
    <ul class="ticks">${ticks.map((t) => `<li><i aria-hidden="true"></i>${esc(t)}</li>`).join('')}</ul>
    ${padHTML(true)}
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
}
function padHTML(saved: boolean, picks = true): string {
  // With step 2 between them, the way to just look stays up by the ZIP; without it, it's under the button.
  const look = lookHTML();
  return `<div class="pad door" id="door">
      <span class="sheet-top" aria-hidden="true"></span><span class="sheet-fill" aria-hidden="true"></span><span class="sheet-bot" aria-hidden="true"></span>
      ${saved ? `<div data-part="saved">${savedLineHTML()}</div>` : ''}
      <form class="zipform" data-form="zip" novalidate>
        <label for="zip" class="step su-h zip-h">${picks ? '<span class="step-n" aria-hidden="true">1</span>' : ''}Where do you vote?</label>
        ${zipRowHTML()}
      </form>
      <div class="door-where" data-part="where">${whereHTML()}${picks ? look : ''}</div>
      ${picks ? `<div class="door-picks" id="setup" data-part="picks">${scenario() ? '' : doorPicksHTML()}</div>` : ''}
      <button class="bigbtn" data-act="setup-done" data-fk="setup-done">Show my ballot</button>
      ${picks ? '' : `<div data-part="look">${look}</div>`}
      ${bringHTML()}
    </div>`;
}
/* The app has its own storage, so picks made in Safari aren't in it: how to bring them, until it has a ballot of its own.
   A tapped save link opens in the app from a message, but not from this site's own page in Safari. */
const bringHTML = (): string => (inApp && !Object.keys(readSaved().ballots).length
  ? '<p class="fine bring"><b>Made picks in Safari?</b> Open your ballot there, tap Save a link to my picks, and text it to yourself. Tap that link on this phone and your ballot opens here.</p>' : '');
const zipRowHTML = (): string => `<div class="zip-row"><input class="zip-input" id="zip" name="zip" data-fk="zip" inputmode="numeric" autocomplete="postal-code" maxlength="5" placeholder="ZIP code" value="${esc(S.zip)}" ${S.zipErr ? 'aria-describedby="zip-err" aria-invalid="true"' : ''}></div>`;

/* The first page once polls start closing (Kevin, Nov 3: "results are rolling in", not "voting has ended"):
   each covered state's official results, a state still voting labeled with when it ends, and the desks that call
   races, once, under them. A saved ballot stays a tap away. While any covered state is still voting, the plan's
   sheet follows, under "Your ballot and local results"; once every one has closed, the page is results and your saved
   ballot, and the ZIP is one quiet line under the list. No mail-ballot tracker here (Kevin, Nov 4: "let's not show the
   track ballot links on the first page. kiss when it fits"): it lives on What's next. */
function resultsDoorHTML(lead: ResultsLead): string {
  // Once every covered state has closed (the last at 8 PM Pacific), the design's first page (Nov 3, results Phase 0):
  // "See how your ballot landed.", the ZIP sheet with step 2 folded away (a new ballot goes straight to the ballot,
  // where Edit and the sources sheet still open; nothing fills, doorFills), then each state's official results under
  // it for anyone whose city the guide doesn't cover.
  // Phase 1 (Nov 3, evening): the rows carry the counts now, so the design's promise comes back (Phase 0 had softened
  // it to links while no numbers showed).
  if (lead.after) {
    const ticks = ['Plain English', 'Official results for your city', 'Your picks beside them'];
    return `<header class="mast front res res-after wrap" data-door="after">${tryBanner()}
    ${offlinePart()}
    <div class="mast-top" data-part="kicker"><p class="dateline">${esc(overLine(lead))}</p></div>
    <h1 class="place">See how your ballot landed.</h1>
    <ul class="ticks">${ticks.map((t) => `<li><i aria-hidden="true"></i>${esc(t)}</li>`).join('')}</ul>
    <div data-part="ahead">${aheadHTML()}</div>
    ${padHTML(true, false)}
    <div data-part="before">${beforeHTML()}</div>
    <div data-part="results">${resultsPartHTML(lead)}</div>
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
  }
  // While some covered states still vote: the head, then the ballot lookup and a saved ballot first, then each state
  // (GPT copy pass, Nov 3: the lookup is what most people came for).
  return `<header class="mast front res wrap" data-door="results">${tryBanner()}
    ${offlinePart()}
    <div class="mast-top" data-part="kicker"><p class="dateline">${esc(dateline())}</p></div>
    <h1 class="place res-h">${esc(lead.head)}</h1>
    <p class="res-sub">${esc(lead.sub.slice(1).join(' '))}</p>
    <div data-part="saved">${savedLineHTML()}</div>
    ${padHTML(false)}
    <div data-part="results">${resultsPartHTML(lead)}</div>
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
}
/* The next election the guide has a ballot for, on the first page after November's: the day, and the way in. Until the
   list of places arrives, its room is kept (the build's guide-next line), so the sheet under it never moves. */
function aheadHTML(): string {
  if (S.tryMode) return '';
  const line = (city: string, day: string, btn: string, wait = ''): string => `<div class="ahead${wait}"><p><b>${esc(city)} votes <span class="nw">${esc(fmtDate(day))}.</span></b> See who’s running.</p>
      <button class="mini dark" type="button" ${btn}>See the ballot</button></div>`;
  if (!S.index) {
    const next = document.querySelector('meta[name="guide-next"]')?.getAttribute('content') || '';
    return next.split('; ').map((x) => [x.slice(11), x.slice(0, 10)]).filter(([city, day]) => city && day >= todayISO()).map(([city, day]) => line(city, day, 'tabindex="-1"', ' ahead-wait')).join('');
  }
  return ahead(S.index).map(({ id, p }) => line(p.label.replace(/\s*\(.*\)$/, ''), p.election!, `data-act="choose-place" data-from="browse" data-ids="${esc(p.of || id)}" data-fk="ahead-${esc(id)}"`)).join('');
}
/* The election is over, said plainly, for someone who first meets the guide after it. On
   election night itself the polls have only just closed. */
function overLine(lead: ResultsLead): string {
  const d = electionDate() || ELECTION_DAY;
  if (todayISO() <= d) return `Polls have closed. ${lead.head}`;
  const p = S.ballot && !asItWas() ? laterOf(S.ballot.places) : null; // a later ballot's door names its own day
  if (p && p.election! < todayISO()) return `The ${fmtDate(p.election, { weekday: false })}, ${p.election!.slice(0, 4)} election is over.`;
  const day = `The ${fmtDate(d, { weekday: false })}, ${d.slice(0, 4)} election is over`;
  return lead.head === DONE_HEAD ? `${day}, and so is the counting.` : `${day}. ${lead.head}`.trim();
}
/* What the guide was for, and the way to see it that way: the same guide on the Friday before the election
   (?try=before), which saves nothing. A plain link, so it opens a page of its own and this one stays as it is. */
const beforeURL = (more = ''): string => `?try=before${more}`;
function beforeHTML(): string {
  if (S.tryMode || !electionOver()) return '';
  return `<section class="as-was" aria-labelledby="was-h"><h2 class="res-zip-h" id="was-h">See it before the election</h2>
      <p class="res-sub">This guide helped you make a voting plan: every race in plain English, who endorsed whom, and a page of your picks to take with you. Fill one out, then see how it landed.</p>
      <a class="cbtn" href="${beforeURL()}" data-fk="as-was">Go back to ${esc(fmtDate(BEFORE_DAY, { weekday: false }))}</a></section>`;
}
/* The same way back from a results ballot, to that ballot: a place's own, or the state's. Nothing where the ballot
   covers several places at once, since the address names one. */
export function ballotBeforeURL(): string | null {
  const b = S.ballot;
  if (!b || S.tryMode || S.preview || laterOf(b.places) || b.places.length > 1 || todayISO() <= b.howto.election_date) return null;
  return beforeURL(b.places.length ? `&place=${b.places[0].id}` : `&state=${b.st}`);
}
/* What the first page's results lead says (`doorShown`: as last painted, null before the door paints), so main.ts
   can repaint it when a state closes while the page sits open. */
const keyOf = (l: ResultsLead | null): string => (l ? `${l.head}|${l.rows.map((r) => `${r.st}:${r.url ? 1 : 0}${r.track ? 1 : 0}`).join(',')}` : '');
export let doorShown: string | null = null;
/* Whether "Show my ballot" fills picks: the switch is on, and the first page shows it. Once every covered state has
   closed, the page hides the endorsement and fill switches while the fill still defaults on, so a new voter's
   saved ballot got newspaper picks they never saw offered (review, Nov 3). */
export const doorFills = (): boolean => S.door.fill && !scenario() && (!!upcoming() || !resultsLead(S.index?.states)?.after);
export const doorKey = (): string => keyOf(resultsLead(S.index?.states));
function resultsPartHTML(lead: ResultsLead): string {
  const a = (url: string, text: string, cls = ''): string => `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  // A closed state: its name links its results page, with who publishes it. One still voting: when its polls close, in
  // its own zone, and its voting-information page.
  const rows = lead.rows.map((r) => `<li class="res-row${r.url ? '' : ' is-open'}">${r.url ? a(r.url, r.name, 'res-st') : `<span class="res-st">${esc(r.name)}</span>`}<span class="res-src">${esc(r.url ? r.source || 'Official results' : r.open || '')}${!r.url && r.info ? ` ${a(r.info, 'Voting information')}` : ''}</span></li>`).join('');
  const sub = lead.after ? lead.sub.slice(1).filter((x) => !/^Already in line/.test(x)) : [];
  if (!rows) return '';
  return `<h2 class="res-zip-h">Official results by state</h2>${sub.map((x) => `<p class="res-sub">${esc(x)}</p>`).join('')}
    <ul class="res-list" aria-label="Official results by state">${rows}</ul>
    <p class="res-calls">${RACE_CALLS.map((d) => a(d.url, 'AP’s race calls')).join(' · ')}. AP reports who it expects to win. Election offices publish the counts.</p>`;
}

/* The ballot you went back to the first page from, while anything on it is saved (a pick, a ranking
   not finished yet, a note): saved, and a tap away, with how many races are decided when some are. */
function savedLineHTML(): string {
  const d = S.doorSaved;
  const idx = S.index;
  if (!d || !idx) return '';
  const [st, placesStr] = d.key.split('|');
  const places = placesStr === '-' ? [] : placesStr.split('+').filter((p) => idx.places[p]);
  const where = places.length ? places.map((p) => idx.places[p].label.replace(/\s*\(.*\)$/, '')).join(' or ') : idx.states[st]?.name || '';
  const day = places.length ? idx.places[places[0]].election : null;
  return `<div class="door-saved" role="status"><p>Your ${esc(where)} ballot${day ? ` for ${esc(fmtDate(day, { weekday: false }))}` : ''} is saved${d.n ? `, ${d.n === 1 ? '1 race' : `${d.n} races`} decided` : ''}.</p><button class="mini dark" data-act="saved-open" data-fk="saved-open">Open my ballot</button></div>`;
}

/* The states the guide covers, cut from paper and piled up at the foot of the first page (scripts/paper
   renders it). Outside the repainted parts, so it never reloads while you type. Decoration: empty alt,
   lazy, and the band's size is set in CSS, so nothing shifts when it loads. Dark mode gets its own render. */
const PILE = `<picture class="pile">${framed ? '' : '<source srcset="/paper/dark/pile.webp" media="(prefers-color-scheme: dark)">'}<img src="${folder || '/'}paper/pile.webp" alt="" width="640" height="150" loading="lazy" decoding="async"></picture>`;

/* Under the ZIP box: what the ZIP found (the place, the place question, a state we don't cover),
   or what's wrong with it, and the address lookup. */
function whereHTML(): string {
  const idx = S.index;
  const b = S.view === 'setup' ? S.ballot : null;
  const err = S.zipErr ? `<p class="zip-err" role="alert" id="zip-err">${esc(S.zipErr)}</p>` : '';
  let after = '';
  if (b) {
    // "Austin, Texas · 78704", or "Missouri, statewide races only · 65806". After the place question,
    // Change asks it again. Under it, a statewide ballot's or a thin place's coverage card (views/coverage.ts),
    // where coverage belongs: with where you vote (Kevin, Oct 25).
    const zip = S.b.zip ? ` · ${esc(S.b.zip)}` : '';
    const where = b.places.length ? placeLine(b) : `${b.stateName}, statewide races only`;
    after = `<p class="door-place" role="status"><span><b>${esc(where)}</b>${zip}</span>${S.picked ? '<button class="linkbtn" data-act="rechoose" data-fk="rechoose">Change</button>' : ''}</p>${S.ui.addrMoved ? `<p class="addr-moved">${esc(S.ui.addrMoved)}</p>` : ''}${covCardHTML('door')}`;
  } else if (S.zipChoice && idx) {
    // A ZIP that also reaches a town the guide doesn't cover (zip_outside: 63120 is the City of St. Louis and
    // Pine Lawn) offers that town too, with the state's races, and "I'm not sure" starts there as well: every
    // place's races together could put another county's on the ballot as if they were yours (Oct 29).
    const zc = S.zipChoice;
    const outside = [...new Set(zc.placeIds.map((id) => (idx.places[id].zip_outside || {})[zc.zip]).filter((x): x is string => !!x))];
    const st = idx.places[zc.placeIds[0]].state;
    // Pages of one city split by county (Austin): say which county each is, not the whole list.
    const bare = (id: string): string => idx.places[id].label.replace(/\s*\(.*\)$/, '');
    const sameName = zc.placeIds.length > 1 && new Set(zc.placeIds.map(bare)).size === 1;
    const optionNote = (p: { label: string; counties: string[] }): string => {
      if (!sameName) return p.counties.join(', ');
      const county = /\(([^)]*)\)\s*$/.exec(p.label);
      return county ? county[1] : `${p.counties[0]} County`;
    };
    const stName = idx.states[st]?.name || st;
    // One city split by county: the pages' notes contradict each other when opened together, so "I'm not
    // sure" opens the page without a county in its name (Travis, the main one), whose note says where to go.
    const main = sameName ? zc.placeIds.find((id) => !/\(/.test(idx.places[id].label)) || zc.placeIds[0] : '';
    const ordered = sameName ? [main, ...zc.placeIds.filter((id) => id !== main)] : zc.placeIds;
    const unsure = outside.length
      ? `<button class="opt opt-unsure" data-act="choose-outside" data-fk="cp-unsure"><b>I’m not sure</b><small>Start with ${esc(stName)}’s statewide races</small></button>`
      : sameName
      ? `<button class="opt opt-unsure" data-act="choose-place" data-ids="${esc(main)}" data-fk="cp-unsure"><b>I’m not sure</b><small>Start with the ${esc(optionNote(idx.places[main]))} part. Your address can move you.</small></button>`
      : `<button class="opt opt-unsure" data-act="choose-place" data-ids="${esc(zc.placeIds.join('+'))}" data-fk="cp-unsure"><b>I’m not sure</b><small>Show everything that might be on my ballot</small></button>`;
    after = `<div class="choose" role="group" aria-labelledby="which-h">
      ${(() => { const dc = zc.placeIds.every((id) => idx.places[id].state === 'DC'); const n = zc.placeIds.length;
        return dc ? `<h2 id="which-h">${esc(zc.zip)} covers ${n} wards. Pick yours.</h2><p class="small">It’s on your voter registration card.</p>`
          : `<h2 id="which-h">${esc(zc.zip)} ${sameName ? 'is split between counties' : 'covers more than one city'}. Pick yours.</h2><p class="small">It’s on your voter registration or your ballot envelope.</p>`; })()}
      <div class="opts">${ordered.map((id) => { const p = idx.places[id]; return `<button class="opt" data-act="choose-place" data-ids="${esc(id)}" data-fk="cp-${esc(id)}"><b>${esc(p.label)}</b><small>${esc(optionNote(p))}</small></button>`; }).join('')}
        ${outside.map((o, i) => `<button class="opt" data-act="choose-outside" data-away="1" data-fk="cp-outside${i ? `-${i}` : ''}"><b>${esc(o)}</b><small>${idx.places[zc.placeIds[0]].election ? `Not in ${esc(bare(zc.placeIds[0]))}’s election. See ${esc(stName)}’s statewide races.` : `${esc(stName)}’s statewide races only, for now`}</small></button>`).join('')}
        ${unsure}</div>
      ${S.ui.addrOpen ? addrHTML(true) : '<p class="addr-cta"><button class="linkbtn" data-act="addr-open" data-fk="addr-open">Use my address instead</button></p>'}</div>`;
  } else if (S.coverage && S.coverage.kind === 'not_covered') {
    const name = S.coverage.state ? (S.coverage.state in (idx?.states || {}) ? idx!.states[S.coverage.state].name : stateName(S.coverage.state)) : null;
    // A state the guide doesn't cover (a ZIP in a covered state opens that state's statewide races
    // instead): what they get now, Vote.gov, and what they can ask for, their city (Request a city,
    // its ZIP from the box; the shelf names Kevin, so the button doesn't).
    after = `<div class="notice" role="status"><p><b>We don’t cover ${name ? esc(name) : 'that area'} yet.</b> ${ext('https://vote.gov/', 'Vote.gov')} has official info for every state.</p>
      <p class="row-btns"><button class="mini" ${reportAttrs({ city: true, fk: 'ask-kevin' })} data-ask-kevin>Ask for my city</button></p></div>`;
  }
  // "Use my address for a more exact ballot" (Kevin, Oct 20: shorter than "for the most accurate
  // local results", and still true, since the Census settles Congress and the legislature, not every
  // local race) opens the address form right here. The place
  // question has its own link, so this one steps aside while it shows. After a lookup, what the
  // Census found takes its place, for this visit only, with "Not it? Try again" (the form again,
  // with what you typed).
  const found = b && S.ui.addrFound
    ? `<p class="door-found" role="status"><span><b>Found:</b> ${esc(S.ui.addrFound)}</span> <button class="linkbtn" data-act="addr-again" data-fk="addr-again">Not it? Try again</button></p>` : '';
  const addr = S.zipChoice ? '' : S.ui.addrOpen ? addrHTML(true) : found || '<p class="addr-cta"><button class="linkbtn" data-act="addr-open" data-fk="addr-open">Use my address for a more exact ballot</button></p>';
  return `${err}
    ${S.view === 'loading' ? '<p class="small" role="status">Loading your ballot...</p>' : ''}
    ${S.loadErr ? `<p class="zip-err" role="alert">${esc(S.loadErr)}</p>${retryHTML()}` : ''}
    ${after}
    ${addr}`;
}
const LOOK: Record<string, string> = { 'austin-tx': 'Austin', 'chicago-il': 'Chicago', 'denver-co': 'Denver' };
/* Once the election is over (or seen as it was), and before a ZIP is in: a ballot to look at, for someone who came to see the
   guide and has no ZIP to type, or none we cover. The example first (model/example.ts), a plain link, so it opens a page of
   its own; then a city's own results. Their line is there from the first paint, unseen, so the page doesn't move when the
   list of places arrives. */
function lookHTML(): string {
  const idx = S.index;
  if (!(S.tryMode === 'before' || electionOver()) || (S.view === 'setup' && S.ballot) || S.zipChoice || S.ui.addrOpen) return '';
  const cities = Object.entries(LOOK).filter(([id]) => !idx || idx.places[id]).map(([id, name]) => `<button class="linkbtn" type="button" data-act="choose-place" data-from="look" data-ids="${id}" data-fk="look-${id}">${name}</button>`);
  const ours = !framed && !S.tryMode;
  return `<div class="look">${ours ? '<p class="look-ex"><b>Just looking?</b> <a class="mini" href="?try=example" data-fk="example">See an example ballot</a></p>' : ''}
      <p${idx ? '' : ' class="look-wait"'}>${ours ? 'Or open' : 'Just looking? Open'} ${[...cities, `<span class="nw"><button class="linkbtn" type="button" ${shelfAttrs({ kind: 'cities', fk: 'look-all' })}>any of ${idx ? cityCount(idx) : 50} cities</button>.</span>`].join(', ').replace(/, (?=[^,]*$)/, ' or ')}</p></div>`;
}

/* "Welcome back", above the plan on a returning visitor's started ballot (app.ts offerResume):
   where you are, a way to pick up where you left off (the menu's "Next up"), and a small close. */
const CLOSE = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
function resumeHTML(): string {
  const items = decisionItems();
  const done = items.filter((i) => i.done).length;
  return `<div class="notice resume wrap" role="region" aria-labelledby="rs-h">
    <p id="rs-h"><b>Welcome back.</b> You’ve decided ${done} of ${items.length}.</p>
    <div class="row-btns"><button class="mini dark" data-act="next" data-fk="resume-go">Pick up where I left off</button></div>
    <button class="ibtn resume-x" data-act="resume-x" data-fk="resume-x" aria-label="Close">${CLOSE}</button></div>`;
}
/* The slot under the masthead: a shared link's question, or a source you asked for (views/adds.ts), or "Welcome
   back", one at a time in that order; then the ballot's coverage card (views/coverage.ts), above the next step,
   so a phone shows it on the first screen (Kevin, Oct 25: "It reads as a standard header, not a callout that
   you should wait"). */
export function restoreHTML(): string {
  const on = S.view === 'ballot' && !!S.ballot && S.ui.view === 'ballot';
  const card = on ? covCardHTML('ballot') : '';
  return (on && S.preview ? previewHTML() : '') + (S.pending ? promptHTML() : addsHTML() || promptHTML()) + card;
}
/* A city opened from its request's preview (app.ts openCityPreview): the asker sees it before everyone, and is
   told so plainly, every time it shows (Kevin's plan of Dec 13: "the asker sees it marked as being checked"). */
function previewHTML(): string {
  const name = S.ballot!.places.map((p) => p.label.replace(/\s*\(.*\)$/, '')).join(' and ');
  return `<div class="notice wrap city-preview" role="note"><p><b>${esc(`You’re seeing ${name} before everyone else.`)}</b></p>
    <p class="small">A second model has checked it against the official election pages. Everyone gets it after one last check.</p></div>`;
}
function promptHTML(): string {
  if (!S.pending) return S.ui.resume && S.view === 'ballot' && S.ballot && S.ui.view === 'ballot' ? resumeHTML() : '';
  if (S.pending.kind === 'shared') {
    const where = S.ballot ? (S.ballot.places.length ? S.ballot.places.map((p) => p.label.replace(/\s*\(.*\)$/, '')).join(' or ') : S.ballot.stateName) : '';
    return `<div class="notice strong wrap" role="region" aria-labelledby="rs-h">
    <p id="rs-h"><b>${esc(S.pending.summary)}</b></p>
    <div class="row-btns"><button class="mini dark" data-act="shared-keep" data-fk="restore-yes">Use the link’s picks</button>
      <button class="mini" data-act="shared-fresh">Start fresh</button></div>
    <p class="small">Not in ${esc(where)}? <button class="linkbtn" data-act="change-place">Find your ballot</button></p></div>`;
  }
  return `<div class="notice strong wrap" role="alertdialog" aria-labelledby="rs-h">
    <p id="rs-h"><b>${esc(S.pending.summary)}</b></p>
    <div class="row-btns"><button class="mini dark" data-act="restore-yes" data-fk="restore-yes">Use the link’s picks</button>
      <button class="mini" data-act="restore-no">Keep what I have</button></div></div>`;
}
