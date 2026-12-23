/* The front door (ZIP, the place question, browse, not covered) and the ballot masthead:
   a forwarded friend must know in five seconds whose ballot this is and how to change it. */
import { S } from '../state';
import { esc, fmtDate, todayISO } from '../util';
import { ext, reportAttrs, UNDERWAY_SRC } from './common';
import { trustHTML } from './trust';
export { cityCount } from './trust';
import { countyName } from './ledger';
import { doorPicksHTML, placeLine } from './setup';
import { covCardHTML } from './coverage';
import { stateName, tidyAddress } from '../geo';
import { pageWalk, decisionItems, type Ballot } from '../ballot';
import { addsHTML } from './adds';
import { savedPlaces } from '../state';
import { yearOf, atHome, yearAt } from '../model/year';
import { placeLineOf } from './home';
import { resultsLead, RACE_CALLS, type ResultsLead } from '../model/plan';

function electionDate(): string {
  if (S.ballot) return S.ballot.howto.election_date;
  const counts: Record<string, number> = {};
  Object.values(S.index?.states || {}).forEach((s) => { counts[s.election_date] = (counts[s.election_date] || 0) + 1; });
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}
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

function tryBanner(): string {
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
    const home = atHome(b);
    if (home) {
      const old = S.ui.view === 'ballot';
      const line = old ? `Your ${fmtDate(b.howto.election_date, { weekday: false })} ballot, with results` : [where, S.b.nick].filter(Boolean).join(' · ');
      return `<header class="mast wrap" data-year="${yearOf(b).phase}">${tryBanner()}
      <h1 class="place">${esc(name)}</h1>
      <p class="where"><span>${esc(line)}</span></p>${old && typeof navigator !== 'undefined' && navigator.onLine === false ? '<p class="offline" role="status">No signal. This is the copy saved on your phone.</p>' : ''}
    </header>`;
    }
    return `<header class="mast wrap">${tryBanner()}
      <h1 class="place">${esc(name)}</h1>
      ${note && !/county\)?$/i.test(note) ? `<p class="where-note">${esc(note.charAt(0).toUpperCase() + note.slice(1))}</p>` : ''}
      <p class="where"><span>${esc(where)} ·</span> <button class="linkbtn chg" data-act="change-place" data-fk="change-place">Change</button></p>
    </header>`;
  }
  return doorHTML();
}

/* The first page: Kevin's line and the three ticks, then steps 1 and 2 on one sheet torn off the
   pad My plan is written on, so the plan you start here is the sheet you finish with; "Show my
   ballot" at its foot. The parts marked data-part repaint on their own (render.ts), so the ZIP box
   keeps its caret while the place line and the counts change under it. Once the first covered state's polls
   close, results lead instead (resultsDoorHTML); `data-door` names which page it is, so render.ts repaints the
   whole door when that changes. */
function doorHTML(): string {
  const lead = resultsLead(S.index?.states);
  doorShown = S.index ? keyOf(lead) : null;
  if (lead && lead.over) return placesDoorHTML(lead);
  if (lead) return resultsDoorHTML(lead);
  const ticks = ['Plain English', 'Full local details', 'Pick by endorsements or party'];
  return `<header class="mast front wrap" data-door="plan">${tryBanner()}
    <div class="mast-top" data-part="kicker"><p class="dateline">${kickerHTML()}</p></div>
    <h1 class="place">Quickly make your voting plan.</h1>
    <ul class="ticks">${ticks.map((t) => `<li><i aria-hidden="true"></i>${esc(t)}</li>`).join('')}</ul>
    ${padHTML(true)}
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
}
/* The first page between elections, on the web and in the app: your places, each with when it votes next, and one box
   to add another. With none yet, what the guide is for all year, and the same box. */
function placesDoorHTML(lead: ResultsLead): string {
  const idx = S.index!;
  const mine = savedPlaces().filter((p) => idx.states[p.st]);
  const label = (p: { st: string; places: string[] }): string => p.places.filter((x) => idx.places[x]).map((x) => idx.places[x].label.replace(/\s*\(.*\)$/, '')).join(' or ') || idx.states[p.st].name;
  const rows = mine.map((p) => {
    const next = [...(idx.states[p.st].next || []), ...p.places.flatMap((x) => idx.places[x]?.next || [])].sort((a, b) => (a.date < b.date ? -1 : 1));
    const y = yearAt(idx.states[p.st].election_date, true, next);
    const l = placeLineOf(y.el || undefined);
    return `<li><button class="pl" data-act="place-open" data-k="${esc(p.key)}" data-phase="${y.phase}" data-fk="pl-${esc(p.key)}"><span class="pl-t"><b>${esc(label(p))}</b>${p.nick ? `<small>${esc(p.nick)}</small>` : ''}</span>
      <span class="pl-n">${l.v ? `${l.k ? `<small>${esc(l.k)}</small>` : ''}<b>${esc(l.v)}</b><small>${esc(l.sub)}</small>` : '<small>No date set yet</small>'}</span><i class="nv-a" aria-hidden="true">›</i></button></li>`;
  }).join('');
  const ticks = ['Who represents you now', 'What passed, and when it starts', 'When you vote next'];
  const typed = S.view === 'setup' || !!S.zipChoice || !!S.coverage;
  const add = `<form class="zipform" data-form="zip" novalidate>
        <label for="zip" class="su-h zip-h">${mine.length ? 'Add a place' : 'Where do you vote?'}</label>${zipRowHTML()}</form>
      <div class="door-where" data-part="where">${whereHTML()}</div>
      ${!mine.length || typed ? '<button class="bigbtn" data-act="setup-done" data-fk="setup-done">Show this place</button>' : ''}`;
  const sheet = (inner: string): string => `<div class="pad door" id="door"><span class="sheet-top" aria-hidden="true"></span><span class="sheet-fill" aria-hidden="true"></span><span class="sheet-bot" aria-hidden="true"></span>${inner}</div>`;
  return `<header class="mast front res places wrap" data-door="places-${mine.length}-${typed ? 1 : 0}">${tryBanner()}
    <h1 class="place">${mine.length ? 'Your places' : 'Your vote, all year.'}</h1>${mine.length ? '<p class="lede">And when each one votes next.</p>' : ''}
    ${mine.length ? sheet(`<ul class="pls">${rows}</ul>`) + `<div class="pl-add">${add}</div>` : `<ul class="ticks">${ticks.map((t) => `<li><i aria-hidden="true"></i>${esc(t)}</li>`).join('')}</ul>${sheet(add)}`}
    <details class="res-fold"><summary>Official Nov 3 results by state</summary><div data-part="results">${resultsPartHTML(lead)}</div></details>
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
}
function padHTML(saved: boolean, picks = true): string {
  return `<div class="pad door" id="door">
      <span class="sheet-top" aria-hidden="true"></span><span class="sheet-fill" aria-hidden="true"></span><span class="sheet-bot" aria-hidden="true"></span>
      ${saved ? `<div data-part="saved">${savedLineHTML()}</div>` : ''}
      <form class="zipform" data-form="zip" novalidate>
        <label for="zip" class="step su-h zip-h"><span class="step-n" aria-hidden="true">1</span>Where do you vote?</label>
        ${zipRowHTML()}
      </form>
      <div class="door-where" data-part="where">${whereHTML()}</div>
      ${picks ? `<div class="door-picks" id="setup" data-part="picks">${S.tryMode ? '' : doorPicksHTML()}</div>` : ''}
      <button class="bigbtn" data-act="setup-done" data-fk="setup-done">Show my ballot</button>
    </div>`;
}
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
    <div class="mast-top" data-part="kicker"><p class="dateline">${esc(`Polls have closed. ${lead.head}`)}</p></div>
    <h1 class="place">See how your ballot landed.</h1>
    <ul class="ticks">${ticks.map((t) => `<li><i aria-hidden="true"></i>${esc(t)}</li>`).join('')}</ul>
    ${padHTML(true, false)}
    <div data-part="results">${resultsPartHTML(lead)}</div>
    <div class="door-foot" data-part="fine">${trustHTML(true)}</div>
    ${PILE}
  </header>`;
  }
  // While some covered states still vote: the head, then the ballot lookup and a saved ballot first, then each state
  // (GPT copy pass, Nov 3: the lookup is what most people came for).
  return `<header class="mast front res wrap" data-door="results">${tryBanner()}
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
/* What the first page's results lead says (`doorShown`: as last painted, null before the door paints), so main.ts
   can repaint it when a state closes while the page sits open. */
const keyOf = (l: ResultsLead | null): string => (l ? `${l.head}|${l.rows.map((r) => `${r.st}:${r.url ? 1 : 0}${r.track ? 1 : 0}`).join(',')}` : '');
export let doorShown: string | null = null;
/* Whether "Show my ballot" fills picks: the switch is on, and the first page shows it. Once every covered state has
   closed, the page hides the endorsement and fill switches while the fill still defaults on, so a new voter's
   saved ballot got newspaper picks they never saw offered (review, Nov 3). */
export const doorFills = (): boolean => S.door.fill && !S.tryMode && !resultsLead(S.index?.states)?.after;
export const doorKey = (): string => keyOf(resultsLead(S.index?.states));
function resultsPartHTML(lead: ResultsLead): string {
  const a = (url: string, text: string, cls = ''): string => `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  // A closed state: its name links its results page, with who publishes it. One still voting: when its polls close, in
  // its own zone, and its voting-information page.
  const rows = lead.rows.map((r) => `<li class="res-row${r.url ? '' : ' is-open'}">${r.url ? a(r.url, r.name, 'res-st') : `<span class="res-st">${esc(r.name)}</span>`}<span class="res-src">${esc(r.url ? r.source || 'Official results' : r.open || '')}${!r.url && r.info ? ` ${a(r.info, 'Voting information')}` : ''}</span></li>`).join('');
  const sub = lead.after ? lead.sub.slice(1).filter((x) => !/^Already in line/.test(x)) : [];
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
  return `<div class="door-saved" role="status"><p>Your ${esc(where)} ballot is saved${d.n ? `, ${d.n === 1 ? '1 race' : `${d.n} races`} decided` : ''}.</p><button class="mini dark" data-act="saved-open" data-fk="saved-open">Open my ballot</button></div>`;
}

/* The states the guide covers, cut from paper and piled up at the foot of the first page (scripts/paper
   renders it). Outside the repainted parts, so it never reloads while you type. Decoration: empty alt,
   lazy, and the band's size is set in CSS, so nothing shifts when it loads. Dark mode gets its own render. */
const PILE = '<picture class="pile"><source srcset="/paper/dark/pile.webp" media="(prefers-color-scheme: dark)"><img src="/paper/pile.webp" alt="" width="640" height="150" loading="lazy" decoding="async"></picture>';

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
        ${outside.map((o, i) => `<button class="opt" data-act="choose-outside" data-away="1" data-fk="cp-outside${i ? `-${i}` : ''}"><b>${esc(o)}</b><small>${esc(stName)}’s statewide races only, for now</small></button>`).join('')}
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
