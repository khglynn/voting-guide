/* The plan strip (green paper): the next step and its date, one short line, the main button,
   "Check my registration" (with "Lookup can't find you?" under it, since state lookups match names
   exactly and a failed search reads as "I've been purged"; Kevin, Oct 20), "Dates, ID, ..." and "I already voted". Behind "Dates, ID, ...", on the same
   paper, sit the key dates and the rules for ID and the booth, the gotchas, and what to do if
   something goes wrong: everything the v2 plan card held, one tap away. Every date is read from the state file. */
import type { HowTo, HelpAction, OfficeLine, PlaceEarly } from '../types';
import { S, asItWas } from '../state';
import { nextLine, type NextLine } from '../model/next-vote';
import { esc, fmtDate, fmtDay, todayISO, host, hash } from '../util';
import { nextStep, registrationAlert, registerAction, isMailState, applyDated, countyKey, apStateURL, officialLines, COUNTING_HEAD, COUNTING_SUB, DONE_HEAD, DONE_SUB, DONE_OFFICIAL, DONE_PART, type Step } from '../model/plan';
import { ext, isOpen, bulletsHTML, leadBulletsHTML, escP, srcLink, sentences, telHTML, wordCount, deshout } from './common';
import { queryOf, textOf, best, type Item } from '../model/search';
import { nearNow, fmtMiles, directionsURL, type NearNow } from '../model/sites';
import { allLinksNow } from './figure';
import { ballotBeforeURL } from './mast';
import { ahead, laterOf } from '../model/elections';
import { R, resultsOn, resultsWaiting, unread, allFromDocs, checkedLine, ballotSources, sourceDown, fmtTime, figure } from '../model/results';

/* What the strip last showed, so main.ts can repaint it when the step changes while the page
   sits open (the polls close, midnight passes). */
export let planKey = '';
export const stepKey = (h: HowTo): string => { const s = nextStep(h); return `${s.phase}|${s.head.map((p) => p[0]).join('')}`; };
/* What the closest-sites block last showed ('' for none), so main.ts can repaint when it changes on its own: the
   sites close at 7 PM Central while a statewide ballot's step stays open until El Paso's polls close. */
export let nearKey = '';
const keyOfNear = (n: NearNow | null): string => (n ? `${n.county}|${n.rows.map((r) => r.site.name).join('|')}` : '');
export const nearKeyNow = (h: HowTo): string => { try { return S.ui.addrPoint ? keyOfNear(nearNow(h, nextStep(h))) : ''; } catch { return ''; } };
/* After Election Day the strip and the results summary under it say the same thing (Dec 13; review, PR #160). With
   counts on the ballot, the strip follows the summary's word: "Official" (every count here is an office's official one)
   is "Counting is over. These are the official results.", or "The counts here are official." where some races only link
   to their office;
   "Last posted counts" (every race settled, its office past its date) is "Counting is over." and the dates line, even
   where the guide's own dates aren't sure (Portland, Philadelphia: the summary already says their dates passed); and
   "Counting" keeps the strip counting, even past every date (an office we can't reach, whose numbers are our last
   read). Without counts, the step's own dates decide (plan.countOver). The key main.ts compares stays nextStep's, so
   the minute tick doesn't repaint for this; the file's arrival repaints the strip itself (results.ts). */
export function doneStep(h: HowTo, step: Step): Step {
  if (!RESULTS_PHASES.includes(step.phase) || todayISO() <= h.election_date || resultsWaiting()) return step;
  const f = figure(null);
  if (!f || !f.posted) return step;
  const done = (sub: string): Step => ({ ...step, phase: 'results_done', head: [[DONE_HEAD, false]], sub: [sub], notes: [] });
  if (f.word === 'Official') return done(f.posted === f.total ? DONE_OFFICIAL : DONE_PART);
  if (f.word === 'Last posted counts') return done(DONE_SUB);
  if (f.word === 'Counting') return { ...step, phase: 'results_counting', head: [[COUNTING_HEAD, false]], sub: [COUNTING_SUB] };
  return step;
}
/* The same news for What's next, a page with no counts on it, so no "these" and no "here": once the counts on this
   ballot are official it says that, never "check your election office"; until then, when they become official
   (plan.officialLines). */
export function countLines(h: HowTo): string[] {
  const s = doneStep(h, nextStep(h));
  if (s.phase !== 'results_done' || s.sub[0] === DONE_SUB) return officialLines(h);
  return [`${DONE_HEAD} ${s.sub[0] === DONE_OFFICIAL ? 'The results are official.' : 'The counts in this guide are official.'}`];
}
/* Once the counting is over: when this place votes next, and where to see that ballot, since the guide has none for it. */
function nextVoteHTML(step: Step): string {
  const n = step.phase === 'results_done' ? nextLine() : null;
  if (!n) return '';
  const link = nextLink(n);
  // The guide has that ballot: open it here. Not from the guide as it was, where November's is the only one
  // (model/elections.ts): "Back to Oct 30" from February's would call it a ballot of Oct 30.
  const one = S.ballot!.places.length === 1 ? S.ballot!.places[0].id : '';
  const mine = !asItWas() && one && ahead(S.index).find(({ p }) => p.of === one && p.election === n.day.date);
  if (mine) return `<div class="plan-next" data-next="${esc(n.day.date)}"><p><b>${esc(n.lead)} <span class="nw">${esc(n.when)}.</span></b> ${nextRest(n)}</p><p class="plan-acts"><button class="pbtn gold" data-act="other-ballot" data-ids="${esc(mine.id)}" data-fk="plan-next">Open your ${esc(fmtDate(n.day.date, { weekday: false }))} ballot</button></p></div>`;
  return `<p class="plan-next" data-next="${esc(n.day.date)}"><b>${esc(n.lead)} <span class="nw">${esc(n.when)}.</span></b> ${nextRest(n)} <a href="${esc(link.url)}" target="_blank" rel="noopener" data-fk="plan-next">${esc(link.label)}</a></p>`;
}
const nextLink = (n: NextLine): { label: string; url: string } => n.lookup || { label: 'Where this date is from', url: n.day.source };
const nextRest = (n: NextLine): string => esc(n.rest).replace(/\b([A-Z][a-z]{2}) (\d{1,2})\b/g, '$1\u00a0$2');
export function planHTML(): string {
  const b = S.ballot!;
  const h = b.howto;
  const first = nextStep(h);
  planKey = `${first.phase}|${first.head.map((p) => p[0]).join('')}`;
  const step = doneStep(h, first);
  const head = step.head.map(([t, em]) => (em ? `<span class="d">${esc(t)}</span>` : esc(t))).join('');
  // Once the polls close, no "register and vote today" under the results (review, Nov 3).
  const reg = RESULTS_PHASES.includes(step.phase) ? null : registrationAlert(h);
  const regBtn = reg ? registerAction(h) : null;
  const open = isOpen('whatif');
  const check = h.registration.check_url;
  const sub = planSub(step);
  const res = resultsActs(h, step);
  const was = res ? ballotBeforeURL() : null;
  return `<section class="plan" id="plan" aria-labelledby="plan-h"><div class="wrap plan-in">
      <h2 class="vh" id="plan-k" tabindex="-1" data-fk="plan-k">Your next step</h2>
      <p class="plan-h" id="plan-h">${head}</p>
      ${sub.length ? `<p class="plan-sub">${esc(sub.join(' '))}</p>` : ''}${res ? resultsNoteHTML(step) + freshHTML() : ''}${nextVoteHTML(step)}
      ${reg ? `<div class="plan-reg"><p>${esc(reg)}</p>${regBtn ? `<a class="pbtn line" href="${esc(regBtn.url)}" target="_blank" rel="noopener" data-fk="plan-register">${esc(regBtn.label)}</a>` : ''}</div>` : ''}
      ${res || `${countyActs(h, step)}
      <div class="plan-acts">${step.primary && !countyActs(h, step) ? `<a class="pbtn gold" href="${esc(step.primary.url)}" target="_blank" rel="noopener">${esc(step.primary.label)}</a>` : ''}
        ${check ? `<a class="pbtn line" href="${esc(check)}" target="_blank" rel="noopener">Check my registration</a>` : ''}</div>`}
      ${closestHTML(h, step)}${waitsHTML(h, step)}
      ${check && !res && (h.situations || []).some((x) => x.id === 'lookup_cant_find') ? `<p class="plan-hint">Lookup can’t find you? <button class="linkbtn" data-act="whatif-sit" data-k="lookup_cant_find" data-fk="plan-cant-find">Try your name these ways</button></p>` : ''}
      ${res ? `<div class="plan-row"><button class="whatif-tog" data-act="open" data-k="whatif" aria-expanded="${open}" data-fk="whatif"><span>Dates and ballot <span class="nw">help${CHEV}</span></span></button>${was ? `
        <a class="voted" href="${esc(was)}" data-fk="plan-before">See it before the election</a>` : ''}</div>
      ${open ? nextFoldHTML(h) : ''}` : `<div class="plan-row"><button class="whatif-tog" data-act="open" data-k="whatif" aria-expanded="${open}" data-fk="whatif"><span>Dates, ID, and if you moved or lost <span class="nw">your ballot${CHEV}</span></span></button>
        <button class="voted" data-act="view" data-v="pass" data-voted="1" data-fk="voted">I already voted</button></div>
      ${open ? whatIfHTML(h) : ''}`}
    </div></section>`;
}

/* A ballot across county lines whose voter's county the guide doesn't know yet (Austin reaches into Williamson
   and Hays, and a ZIP can too; Oct 28): the step's where-to-vote button becomes one per county, labeled, the
   main county's first. In Texas you vote early only in your own county, so a single county's map would be
   wrong for some. An address lookup, or a ZIP wholly in one county, brings back the one button. */
function countyActs(h: HowTo, step: Step): string {
  const links = h.county_links || [];
  const look = step.primary?.look;
  if (links.length < 2 || !look) return '';
  const urls = links.map((l) => l.lookups[look] || (look === 'drop_box' ? l.lookups.election_day : null) || step.primary!.url);
  // Every county's button would open the same page (Nov 3: Vote.org's address lookup on Election Day): the step's
  // one button instead, which plan.ts points at that page. Kevin wants no "which one do I tap?" today.
  if (new Set(urls).size === 1 && urls[0] === step.primary!.url) return '';
  const btns = links.map((l, i) => `<a class="pbtn ${i ? 'line' : 'gold'}" href="${esc(urls[i])}" target="_blank" rel="noopener" data-county="${esc(l.county)}">${esc(`${l.county} County`)}</a>`).join('');
  return `<p class="plan-cty">${esc(step.primary!.label)} in your county:</p><div class="plan-acts plan-ctys">${btns}</div>`;
}

/* The county's live wait times (Nov 3), a quiet link under the where-to-vote button, only on Election Day while the
   polls are open (the step's own phase). Kevin, Election Day morning: a site where you put in your address and get your
   voting location; any site in the county works, so the next question is which one has a short line. On a ballot
   across county lines whose county isn't known, one link per county that has a page, by name. */
function waitsHTML(h: HowTo, step: Step): string {
  if (step.phase !== 'election_day' || !step.primary) return '';
  const a = (url: string, text: string): string => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
  if (h.election_day.waits_url) return `<p class="plan-hint plan-waits">${a(h.election_day.waits_url, 'See live wait times')}</p>`;
  const ws = (h.county_links || []).filter((l) => l.lookups.election_day_waits);
  return ws.length ? `<p class="plan-hint plan-waits">See live wait times: ${ws.map((l) => a(l.lookups.election_day_waits!, `${l.county} County`)).join(' · ')}</p>` : '';
}

/* The closest Election Day vote centers to the address looked up this visit (Nov 3): in Travis, Williamson and
   Hays any voter can vote at any vote center in their county, so after "Use my address" the step names the three
   nearest, each with its distance and directions, under the where-to-vote button. When it shows is nearNow's
   (model/sites.ts): Election Day while the polls are open, while the address found shows ("Not it? Try again"
   hides it, Cancel brings it back), for a county with a list, once the list is here. The address box's line
   ("Closest vote center: ... See all 3", views/ledger.ts) reads the same and jumps here, to the heading
   (`plan-near`). The distances come from the Census's point in memory; the links carry only each site's own
   address. Anything wrong here shows nothing rather than breaking the step. */
function closestHTML(h: HowTo, step: Step): string {
  nearKey = '';
  try {
    const n = nearNow(h, step);
    nearKey = keyOfNear(n);
    if (!n) return '';
    const rows = n.rows.map(({ site, mi }, i) => `<li><span class="pn-name">${esc(site.name)}</span><span class="pn-mi">${esc(fmtMiles(mi))}</span><a class="pn-dir" href="${esc(directionsURL(site))}" target="_blank" rel="noopener" data-fk="pn-dir-${i}" aria-label="${esc(`Directions to ${site.name}`)}">Directions</a></li>`).join('');
    return `<div class="plan-near"><p class="plan-near-h" id="plan-near-h" tabindex="-1" data-fk="plan-near">Closest to your address:</p><ol class="plan-near-list" aria-labelledby="plan-near-h">${rows}</ol><p class="plan-hint plan-near-any">${esc(`You can vote at any site in ${n.county} County.`)}</p></div>`;
  } catch { return ''; }
}

/* The line under the next step. While you can vote in person (not in a mail state), "Bring a
   photo ID." ends it where the state asks for one. During early voting, when the place gives its
   sites' hours in one line, that line stands in for the step's own lines (under "Early voting is
   open through Sun, Nov 1.": "Orange County sites are open 8 AM to 8 PM every day. Bring a photo
   ID."); before it opens, the date it runs through stays first. The rest stays behind "Dates,
   ID, ...". */
const IN_PERSON: Step['phase'][] = ['early_before', 'early_open', 'election_day', 'election_day_next'];
function planSub(step: Step): string[] {
  const h = S.ballot!.howto;
  // Once the polls close, the strip says its button is the results (Kevin, Nov 3); the cheat sheet has no button.
  if (RESULTS_PHASES.includes(step.phase)) return step.sub; // each results button names its office (GPT copy pass, Nov 3)
  if (isMailState(h) || !IN_PERSON.includes(step.phase)) return step.sub;
  const id = h.id_rules.required === 'photo' ? ['Bring a photo ID.'] : [];
  const hours = hoursLine(step);
  if (!hours) return [...step.sub, ...id];
  const runs = step.phase === 'early_before' ? step.sub.filter((s) => /^It runs through /.test(s)) : [];
  return [...runs, hours, ...id];
}
/* A place's early-voting hours in one line (its `hours_short`, else an `hours_note` that already
   fits), when every place on the ballot gives the same one and lies in one county. One county's
   hours can't speak for a place across county lines: Austin reaches into Williamson and Hays,
   and in Texas you vote early only in your own county. */
export function hoursLine(step: Step): string {
  if (step.phase !== 'early_before' && step.phase !== 'early_open') return '';
  if (S.ballot!.places.some((p) => p.counties.length !== 1)) return '';
  const line = (e: PlaceEarly | undefined): string => {
    const n = (e?.hours_note || '').trim();
    return (e?.hours_short || '').trim() || (n && wordCount(n) <= 12 && sentences(n).length === 1 ? n : '');
  };
  const lines = [...new Set(S.ballot!.places.map((p) => line(p.early_in_person)))];
  return lines.length === 1 ? lines[0] : '';
}

interface Row { date: string; label: string; detail: string | null; source: string | null; key: string }
function dateRows(h: HowTo): Row[] {
  const out: Row[] = [];
  const labels: Record<string, string> = { online: 'Last day to register online', mail: 'Last day to register by mail', in_person: 'Last day to register in person' };
  h.registration.deadlines.forEach((d, i) => { if (d.date) out.push({ date: d.date, label: labels[d.method] || `Registration deadline (${d.method})`, detail: d.rule, source: d.source, key: `reg${i}` }); });
  const rq = h.mail_ballot.request_deadline;
  if (rq && rq.date) out.push({ date: rq.date, label: 'Last day to ask for a mail ballot', detail: rq.rule, source: rq.source, key: 'req' });
  const ep = h.early_in_person;
  if (ep.available && ep.start) out.push({ date: ep.start, label: 'Early voting starts', detail: ep.hours_note, source: ep.lookup_url, key: 'eps' });
  // Where the window is a minimum with a later county day (statewide Florida: Oct 31, then Nov 1), both ends.
  const later = ep.available && ep.end && ep.latest_end && ep.latest_end > ep.end ? ep.latest_end : null;
  if (ep.available && ep.end) out.push({ date: ep.end, label: later ? 'Early voting ends in some counties' : 'Early voting ends', detail: ep.available && ep.start ? null : ep.hours_note, source: ep.lookup_url, key: 'epe' });
  if (later) out.push({ date: later, label: 'Early voting ends in the rest', detail: null, source: ep.lookup_url, key: 'epl' });
  const r = h.mail_ballot.return_deadline;
  out.push({ date: r.date, label: `Mail ballots must be ${r.rule === 'received_by' ? 'received' : r.rule === 'postmarked_by' ? 'postmarked' : 'returned'}`, detail: r.time, source: r.source, key: 'ret' });
  out.push({ date: h.election_date, label: `Election Day. Polls close ${h.election_day.polls_close}`, detail: h.election_day.in_line_rule, source: h.election_day.lookup_url, key: 'ed' });
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
const IDS: Record<string, string> = {
  photo: 'Photo ID required in person', non_photo_ok: 'ID required in person; non-photo ID is OK',
  first_time_only: 'ID needed only for some first-time voters', none: 'No ID needed for most voters',
};
const RULE: Record<string, string> = { allowed: 'allowed', restricted: 'restricted', prohibited: 'not allowed', unclear: 'unclear' };

/* A common question, opened: the quick answer and its buttons, with the full answer, steps and
   source behind "More" (Kevin, Oct 20: quick answers with things you can do). A question with no
   short answer in the data shows the full answer as before. */
type Situation = NonNullable<HowTo['situations']>[number];
const moreBtn = (k: string, label: string): string => `<button class="pd-more" data-act="open" data-k="${esc(k)}" data-fk="${esc(k)}" aria-expanded="${isOpen(k)}" aria-label="${esc(isOpen(k) ? `Less: ${label}` : `More: ${label}`)}">${isOpen(k) ? 'Less' : 'More'}</button>`;
/* A short line with any phone number in it tappable. */
const shortHTML = (s: string): string => telHTML(deshout(s));
const actsHTML = (acts: HelpAction[] | undefined): string => (acts && acts.length ? `<div class="plan-acts wi-acts">${acts.map((a) => `<a class="pbtn line" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.label)}</a>`).join('')}</div>` : '');
function sitBody(x: Situation, showFull = false): string {
  const full = `<p>${escP(x.answer)}</p>${x.steps && x.steps.length ? `<ol>${x.steps.map((s) => `<li>${escP(s)}</li>`).join('')}</ol>` : ''}${x.source ? `<p class="meta">Source: ${srcLink(x.source)}${x.confidence === 'unverified' ? '. Not yet confirmed' : ''}</p>` : ''}`;
  if (!x.short) return full;
  const k = `wim-${x.id}`;
  // Found by a search in its full text: the full text shows, with no More to tap.
  if (showFull) return `<p class="wi-short">${shortHTML(x.short)}</p>${actsHTML(x.actions)}<div class="wi-full">${full}</div>`;
  // An answer we haven't confirmed says so beside its quick answer, not only behind "More".
  return `<p class="wi-short">${shortHTML(x.short)}</p>${actsHTML(x.actions)}<p class="meta wi-more">${x.confidence === 'unverified' ? 'Not yet confirmed. ' : ''}${moreBtn(k, x.question)}</p>${isOpen(k) ? `<div class="wi-full">${full}</div>` : ''}`;
}
/* "Gotchas": each one's fix in a line, the full text behind its "More". A gotcha with no short line in the
   data shows as before. `only`: while searching, the gotchas found, and which of them show their full text. */
function gotchaLi(h: HowTo, i: number, full = false): string {
  const t = h.gotchas[i];
  const sh = (h.gotcha_shorts || [])[i];
  if (!sh) { const ss = sentences(t); return `<li><strong>${escP(ss[0] || t)}</strong>${ss.length > 1 ? ` <span class="bul-rest">${escP(ss.slice(1).join(' '))}</span>` : ''}</li>`; }
  const k = `gm-${i}`;
  return `<li class="g-short">${shortHTML(sh)}${full ? ` <span class="pd-x">${escP(t)}</span>` : ` ${moreBtn(k, sh)}${isOpen(k) ? `<span class="pd-x">${escP(t)}</span>` : ''}`}</li>`;
}
function gotchasHTML(h: HowTo, only?: { shown: number[]; full: Set<number> }): string {
  const shorts = h.gotcha_shorts || [];
  if (!only && !shorts.some(Boolean)) return leadBulletsHTML(h.gotchas, 'bul bul-lead gotchas');
  const list = only ? only.shown : h.gotchas.map((_, i) => i);
  return `<ul class="bul bul-lead gotchas">${list.map((i) => gotchaLi(h, i, !!only && only.full.has(i))).join('')}</ul>`;
}

/* The county's election office: its name (linked), phone and address. */
/* The places on this ballot as of today: text dated to change (their notes, an office's hours) has. */
const placesNow = () => { const t = todayISO(); return S.ballot!.places.map((p) => (p.dated ? applyDated(p, p.dated, t) : p)); };
/* The election office: on a ballot across county lines whose voter's county is known, that county's office
   when the place lists one (Oct 28: Williamson's for north Pflugerville); otherwise the place's. */
function officeOf(): { name: string; url: string | null; phone: string | null; addr: string; phone_label?: string; lines: OfficeLine[]; hours?: string } | null {
  const b = S.ballot!;
  const ps = placesNow();
  const known = b.county;
  const own = known ? ps.map((p) => p.by_county?.find((c) => countyKey(c.county) === countyKey(known))?.office).find(Boolean) : undefined;
  // A county the place doesn't list (a Caldwell address on San Marcos's ballot) gets no office card, rather
  // than the wrong county's: the same rule as its links (plan.lookupsFor).
  const elsewhere = !!known && ps.some((p) => p.by_county && p.by_county.length && !p.by_county.some((c) => countyKey(c.county) === countyKey(known)));
  const office = own || (elsewhere ? null : ps.map((p) => p.county_election_office).find(Boolean));
  if (!office) return null;
  const m = office.name.match(/^(.*?)[,:]\s*(\d[\s\S]*)$/);
  const [n, a] = m ? [m[1], m[2]] : [sentences(office.name)[0], sentences(office.name).slice(1).join(' ')];
  return { name: n, url: office.url || null, phone: office.phone || null, addr: a, phone_label: office.phone_label, lines: office.lines || [], hours: office.hours };
}
/* The office card: its name and link, its main phone (labeled when there are direct lines too), each direct
   line with its label (Oct 28: Orange's vote-by-mail line), the address, then its hours. */
function officeHTML(o: NonNullable<ReturnType<typeof officeOf>>): string {
  const phone = o.phone ? `<br>${o.phone_label ? `${esc(o.phone_label)}: ` : ''}${telHTML(o.phone)}` : '';
  const lines = o.lines.map((l) => `<br>${esc(l.label)}: ${telHTML(l.phone)}${l.hours ? ` (${esc(l.hours)})` : ''}`).join('');
  return `<p class="office">${officeName(o)}${phone}${lines}${o.addr ? `<br>${esc(o.addr)}` : ''}${o.hours ? `<br>${esc(o.hours)}` : ''}</p>`;
}
const officeName = (o: NonNullable<ReturnType<typeof officeOf>>): string => (o.url ? ext(o.url, o.name) : esc(o.name));

/* Everything behind "Dates, ID, ...", as the search reads it: each piece's heading (its question, or what it's
   about, and its quick answer) and its body (the full text behind "More", the dates, the ID list). */
type Part = { sec: 'basic' | 'gotcha' | 'sit'; i: number; k: string; q: string; body: string; full: string; item: Item };
const strip = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
function partsOf(h: HowTo): Part[] {
  const b = S.ballot!;
  const t = todayISO();
  const out: Part[] = [];
  // `full`: what a piece shows when a search found it behind its "More" or "Details" (Codex, Oct 28: a word only
  // in a date's fine print showed "Key dates" with that fine print folded away).
  const add = (sec: Part['sec'], i: number, k: string, q: string, head: string, body: string, bodyText = strip(body), full = body) => out.push({ sec, i, k, q, body, full, item: { head: textOf(`${q} ${head}`), body: textOf(bodyText) } });
  const rows = dateRows(h);
  // Each date keeps its fine print (the rule, the hours, the noon cutoff) one tap away; `all` shows every one.
  const dates = (all: boolean) => rows.map((r) => {
    const k = `kd-${r.key}`;
    const open = !!r.detail && (all || isOpen(k));
    const more = r.detail && !all ? ` <button class="pd-more" data-act="open" data-k="${k}" data-fk="${k}" aria-expanded="${open}" aria-label="${esc(open ? `Hide details: ${r.label}` : `Details: ${r.label}`)}">${open ? 'Hide details' : 'Details'}</button>` : '';
    return `<li class="${r.date < t ? 'past' : ''}"><span class="pd-d">${esc(fmtDate(r.date))}</span><span class="pd-l">${esc(r.label)}${r.date < t ? ' <span class="passed">passed</span>' : ''}${r.source ? ` ${ext(r.source, host(r.source))}` : ''}${more}${open ? `<span class="pd-x">${escP(r.detail)}</span>` : ''}</span></li>`;
  }).join('');
  const idr = h.id_rules;
  const booth = h.in_the_booth;
  const mail = h.mail_ballot;
  const office = officeOf();
  const basics: [string, string, string, string][] = [
    ['bx-dates', 'Key dates', `<ol class="pdates">${dates(false)}</ol>`, `deadline ${rows.map((r) => r.label).join(' ')}`],
    ['bx-id', `What to bring: ${IDS[idr.required] || idr.required}`, `${idr.accepted.length ? `<ul>${idr.accepted.map((a) => `<li>${escP(a)}</li>`).join('')}</ul>` : ''}${idr.no_id_option ? `<p><b>No ID?</b> ${escP(idr.no_id_option)}</p>` : ''}`, ''],
    ['bx-booth', `In the booth: notes ${RULE[booth.notes_allowed] || booth.notes_allowed}, phones ${RULE[booth.phones] || booth.phones}`, `${booth.notes_detail ? `<p><b>Notes and your plan.</b> ${escP(booth.notes_detail)}</p>` : ''}${booth.phones_detail ? `<p><b>Phones.</b> ${escP(booth.phones_detail)}</p>` : ''}${booth.apparel_rule ? `<p><b>What to wear.</b> ${escP(booth.apparel_rule)}</p>` : ''}`, booth.apparel_rule ? 'what to wear' : ''],
    ['bx-mail', isMailState(h) ? 'How voting by mail works' : 'Voting by mail instead', `${bulletsHTML(mail.who_gets_one)}${mail.return_options && mail.return_options.length ? `<ul>${mail.return_options.map((o) => `<li>${escP(o)}</li>`).join('')}</ul>` : ''}${mail.mail_cutoff_advice ? `<p>${escP(mail.mail_cutoff_advice)}</p>` : ''}<p>${[mail.tracking_url ? ext(mail.tracking_url, 'Track your ballot') : '', mail.drop_box_lookup_url ? ext(mail.drop_box_lookup_url, 'Find a drop box') : ''].filter(Boolean).join(' · ')}</p>`, ''],
  ];
  if (office) basics.push(['bx-office', 'Your election office', officeHTML(office), `contact call help ${office.lines.map((l) => l.label).join(' ')}`]);
  if (h.model_plain) basics.push(['bx-how', `How voting works in ${b.stateName}`, bulletsHTML(h.model_plain), '']);
  placesNow().filter((p) => p.notes).forEach((p) => basics.push([`bx-n-${p.id}`, `Notes for ${p.label}`, bulletsHTML(p.notes), '']));
  basics.forEach(([k, q, body, extra], i) => (k === 'bx-dates'
    ? add('basic', i, k, q, extra, body, rows.map((r) => r.detail || '').join(' '), `<ol class="pdates">${dates(true)}</ol>`)
    : add('basic', i, k, q, extra, body)));
  h.gotchas.forEach((g, i) => { const sh = (h.gotcha_shorts || [])[i]; add('gotcha', i, `gm-${i}`, sh || g, '', sh ? g : ''); });
  sitsOf(h).forEach((x, i) => add('sit', i, `wi-${x.id}`, x.question, x.short || '', `${x.answer} ${(x.steps || []).join(' ')}`));
  return out;
}
const sitsOf = (h: HowTo): Situation[] => (h.situations || []).filter((x) => x && x.question && x.answer);

/* The three groups: dates and ID, then the state's gotchas, then what to do if something goes wrong (Kevin,
   Oct 20). While a search is on (Kevin, Oct 28: "can we add it to the gotchas section too?"), only what it
   found, each answer showing (the full text too when that's where the words were), and no match says so and
   names the election office, which answers what the guide doesn't. Repainted alone as you type (actions.ts). */
const discHTML = (k: string, q: string, body: string) => `<li><button class="wi-q" data-act="open" data-k="${esc(k)}" data-fk="${esc(k)}" aria-expanded="${isOpen(k)}"><span>${esc(q)}</span><svg class="chev" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></button>${isOpen(k) ? `<div class="wi-a">${body}</div>` : ''}</li>`;
const foundHTML = (q: string, body: string) => `<li class="wi-found"><p class="wi-rq">${esc(q)}</p><div class="wi-a">${body}</div></li>`;
function partsFound(h: HowTo): { parts: Part[]; shown: Part[] | null; full: Set<string> } {
  const parts = partsOf(h);
  const q = queryOf(S.ui.wiQ);
  if (!q) return { parts, shown: null, full: new Set() };
  const r = best(q, parts.map((p) => p.item));
  return { parts, shown: r.shown.map((i) => parts[i]), full: new Set([...r.inBody].map((i) => parts[i].k)) };
}
export function whatIfBody(h: HowTo): string {
  const b = S.ballot!;
  const { parts, shown, full } = partsFound(h);
  const sits = sitsOf(h);
  const pick = (sec: Part['sec']) => (shown || parts).filter((p) => p.sec === sec);
  const basics = pick('basic').map((p) => (shown ? foundHTML(p.q, full.has(p.k) ? p.full : p.body) : discHTML(p.k, p.q, p.body))).join('');
  const gotchas = pick('gotcha');
  const sitParts = pick('sit');
  const sitList = sitParts.map((p) => { const x = sits[p.i]; return shown ? foundHTML(x.question, sitBody(x, full.has(p.k))) : discHTML(p.k, x.question, sitBody(x)); }).join('');
  if (shown && !shown.length) {
    const o = officeOf();
    const who = o ? `Contact your election office: ${officeName(o)}${o.phone ? ` · ${telHTML(o.phone)}` : ''}.` : `Contact ${ext(h.official_site.url, h.official_site.name)}.`;
    return `<p class="wi-none">No answers match “${esc(S.ui.wiQ.trim())}”. ${who}</p>`;
  }
  return `${basics ? `<h3 class="wi-h">Dates, ID and voting rules</h3><ul class="wi-list">${basics}</ul>` : ''}
    ${gotchas.length ? `<h3 class="wi-h">Gotchas in ${esc(b.stateName)}</h3>${gotchasHTML(h, shown ? { shown: gotchas.map((p) => p.i), full: new Set(gotchas.filter((p) => full.has(p.k)).map((p) => p.i)) } : undefined)}` : ''}
    ${sitList ? `<h3 class="wi-h">If something goes wrong</h3><p class="wi-sub">Answers come from ${ext(h.official_site.url, h.official_site.name)}.</p><ul class="wi-list">${sitList}</ul>` : ''}`;
}
/* How many answers the search found, for a screen reader once typing pauses. */
export function wiMatchWords(): string {
  const { shown } = partsFound(S.ballot!.howto);
  const n = shown ? shown.length : 0;
  return n ? `${n} ${n === 1 ? 'answer matches' : 'answers match'}.` : 'No answers match.';
}
function whatIfHTML(h: HowTo): string {
  const q = S.ui.wiQ;
  return `<div class="whatifs" role="region" aria-label="Dates, ID, gotchas and what to do">
    <form class="wi-find" data-form="wi-q" role="search">
      <label class="vh" for="wi-q">Search voting dates, ID rules and help</label>
      <input id="wi-q" type="search" placeholder="Search: lost ballot, ID, moved…" value="${esc(q)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" data-wi-q data-fk="wi-q">
      <button type="button" class="linkbtn s-q-x" data-act="wi-q-x" data-fk="wi-q-x" aria-label="Clear search"${q ? '' : ' hidden'}>Clear</button>
    </form>
    <div class="wi-res" id="wi-res">${whatIfBody(h)}</div>
    <p class="meta">${h.last_verified ? `Checked ${esc(fmtDay(h.last_verified))}. ` : ''}Official info: ${ext(h.official_site.url, h.official_site.name)}.</p>
  </div>`;
}

const CHEV = '<svg class="chev" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
/* Once the polls close (Kevin, Nov 3: results, not "voting has ended"; order and words from the GPT copy pass that
   night): the head, one line on when the county posts (plan.resultsNotes), then the results buttons, each naming its
   office ("Travis County results"): the most local page the ballot has (plan.localHowto), or on a ballot across
   county lines whose county isn't known, one named button per county, the way the where-to-vote buttons split
   (Pflugerville: Travis and Williamson), a county with no page of its own tonight (Atlanta's Fulton) getting the
   state's, labeled as the state's. Then "Track your mail ballot", then AP's race calls for the state (Kevin chose AP
   only), said plainly to be AP's. No registration check, no registration alert, no "I already voted": that's past. */
export const RESULTS_PHASES: Step['phase'][] = ['results_counting', 'results_done'];
function resultsActs(h: HowTo, step: Step): string {
  if (!RESULTS_PHASES.includes(step.phase)) return '';
  const a = (url: string, text: string, cls: string, attrs = ''): string => `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener"${attrs}>${esc(text)}</a>`;
  const p = step.primary, two = step.secondary;
  const isRes = p?.look === 'results';
  const stName = S.ballot?.stateName || h.state;
  const rows = h.results?.sources || [];
  const named = (url: string, fallback: string): string => { const r = rows.find((x) => x.results_url === url); return `${r ? r.label || r.name.replace(/\s*\(.*\)\s*$/, '') : fallback} results`; };
  const links = isRes && (h.county_links || []).length > 1 ? h.county_links! : [];
  const btns = links.length
    ? links.map((l, i) => {
      const own = l.lookups.results;
      const label = own ? named(own, `${l.county} County`) : `${l.county} County, on ${stName}’s page`;
      return a(own || p!.url, label, `pbtn ${i ? 'line' : 'gold'}`, `${i ? '' : ' data-fk="plan-results"'} data-county="${esc(l.county)}"`);
    }).join('')
    : p ? a(p.url, isRes ? named(p.url, h.results_source || stName) : p.label, 'pbtn gold', ' data-fk="plan-results"') : '';
  const res = `<div class="plan-acts${links.length ? ' plan-ctys' : ''}">${btns}</div>`;
  // Nothing left to track once the counting is over; What's next still says how to check it was counted.
  const track = two && step.phase !== 'results_done' ? `<div class="plan-acts">${a(two.url, two.label, 'pbtn line', ' data-fk="plan-track"')}</div>` : '';
  const calls = `<p class="plan-hint plan-calls"><a href="${esc(apStateURL(h.state, stName))}" target="_blank" rel="noopener" data-fk="plan-ap">AP’s race calls</a>. AP reports who it expects to win. Election offices publish the counts.</p>`;
  return `${res}${track}${laterOf(S.ballot?.places) ? '' : calls}`; // AP's page is November's
}
/* When we last read the election offices, with Refresh (Nov 3, results Phase 1), under the wait line: "We checked:
   9:42 PM CT. Refresh", per source on a ballot across counties. A source we couldn't reach says so and when its last
   numbers are from; a Refresh that found nothing new says "No change since 9:35 PM CT", never a fresh time. Nothing
   until the results file has been read for this ballot (a state with no file shows nothing). */
export function freshHTML(): string {
  if (!S.ballot || R.st !== S.ballot.st || R.none) return '';
  if (!R.file && !R.failed) return '';
  const btn = `<button class="linkbtn" data-act="results-refresh" data-fk="res-refresh"${R.checking ? ' aria-busy="true"' : ''}>${R.checking ? 'Checking…' : 'Refresh'}</button>`;
  if (!resultsOn() || unread()) return `<p class="plan-fresh">Couldn’t check the election office’s results just now. ${btn}</p>`;
  // Every race a link (Manhattan): nothing of ours to check or refresh (DESIGN, link-only places).
  if (allLinksNow() || allFromDocs()) return '';
  const srcs = ballotSources();
  const checked = checkedLine(srcs);
  const down = srcs.filter(sourceDown).map((x) => `Couldn’t reach ${x.name}. Showing its ${x.updated ? `${fmtTime(x.updated)} ` : 'last '}numbers.`);
  const lines = [
    R.failed ? 'Couldn’t check just now. These are the last numbers we read.' : '',
    ...down,
    R.nochange ? `No change since ${R.nochange}.` : '',
  ].filter(Boolean);
  return `<p class="plan-fresh" role="status">${checked ? `${esc(checked)}. ` : ''}${btn}</p>${lines.map((l) => `<p class="plan-fresh">${esc(l)}</p>`).join('')}`;
}
/* The one line on when the county posts, right under the head (plan.resultsNotes). */
function resultsNoteHTML(step: Step): string {
  return (step.notes || []).map((n) => `<p class="plan-sub plan-note">${esc(n)}</p>`).join('');
}

/* "Dates and ballot help" (the strip's fold once the polls close) and the What's next page share one body (GPT copy
   pass, Nov 3): when the counts become official, as deadlines (plan.officialLines); "Check or fix your ballot" (the
   questions that still apply after the election, then the election office; once the counting is over, only "was it
   counted?", because every deadline to fix a ballot has passed); "Upcoming dates" (the dated steps after
   Election Day the data holds as verified or sourced; build-data leaves computed and unconfirmed ones out), each with
   its source; and the dates already past folded under "Earlier dates". "Takes office" and "Measures take effect" wait
   for Phase 2. `forPrint`: plain text, nothing to tap. */
const AFTER_SITS = ['check_ballot_counted', 'signature_problem', 'provisional_ballot'];
export function nextBodyHTML(h: HowTo, forPrint = false, official = true): string {
  const t = todayISO();
  const rows = h.results?.next || [];
  const up = rows.filter((r) => r.date >= t), past = rows.filter((r) => r.date < t);
  const link = (url: string, text: string): string => (forPrint ? esc(text) : ext(url, text));
  // Each line's source as a small arrow, named for screen readers (overnight: "sos.texas.gov" on every line was clutter).
  const srcA = (url: string, when: string): string => (/^https?:\/\//i.test(url || '') ? `&nbsp;<a class="pd-src" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(`Source for ${when}: ${host(url)}`)}" title="${esc(host(url))}"><svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3.5 2.5h6v6M9.5 2.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></a>` : '');
  // The arrow rides with the line's last word in a span that never wraps (an inline-flex link breaks off even after a
  // no-break space; Opus review, Nov 4).
  const withEnd = (line: string, tail: string): string => { if (!tail) return esc(line); const i = line.lastIndexOf(' '); return `${esc(line.slice(0, i + 1))}<span class="pd-end">${esc(line.slice(i + 1))}${tail}</span>`; };
  // Dates you can scan (DESIGN-OVERNIGHT-2 section 4; Kevin: "this text is toooo much"): grouped by date, a range shown
  // as a range ("Nov 6 to 17", never its last day), each row its short label, with the full sentence and its source
  // opening under it. A row with no label, and the printed page, show the full sentence.
  const when = (r: (typeof rows)[number]): string => {
    if (!r.from) return fmtDate(r.date);
    const a = fmtDate(r.from, { weekday: false }), b = fmtDate(r.date, { weekday: false });
    return a.split(' ')[0] === b.split(' ')[0] ? `${a} to ${b.split(' ')[1]}` : `${a} to ${b}`;
  };
  const item = (r: (typeof rows)[number]): string => {
    if (forPrint || !r.short) return `<li class="pd-i">${withEnd(r.line, forPrint ? '' : srcA(r.source, when(r)))}</li>`;
    const k = `nx-${hash(`${r.date}|${r.line}`)}`;
    const open = isOpen(k);
    return `<li class="pd-i"><button class="pd-s" data-act="open" data-k="${k}" aria-expanded="${open}" data-fk="${k}"><span>${esc(r.short)}</span>${CHEV}</button>${open ? `<p class="pd-x">${withEnd(r.line, srcA(r.source, when(r)))}</p>` : ''}</li>`;
  };
  // The next vote is the last of the upcoming dates, in the strip's own words, so this page never says "no more dates"
  // under a strip that names one.
  const nv = nextLine(t);
  const vote = nv ? `<li><span class="pd-d">${esc(nv.when)}</span><ul class="pd-g"><li class="pd-i nx-vote"><b>${esc(nv.lead.replace(/ is$/, ''))}.</b> ${nextRest(nv)}${forPrint ? '' : ` ${ext(nextLink(nv).url, nextLink(nv).label)}`}</li></ul></li>` : '';
  const list = (rs: typeof rows, last = '') => {
    const groups = new Map<string, typeof rows>();
    for (const r of rs) { const k = `${r.from || ''}|${r.date}`; const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); }
    return `<ol class="pdates nx-dates">${[...groups.values()].map((g) => `<li><span class="pd-d">${esc(when(g[0]))}</span><ul class="pd-g">${g.map(item).join('')}</ul></li>`).join('')}${last}</ol>`;
  };
  const over = doneStep(h, nextStep(h, t)).phase === 'results_done';
  const sits = (over ? AFTER_SITS.slice(0, 1) : AFTER_SITS).map((id) => sitsOf(h).find((x) => x.id === id)).filter((x): x is Situation => !!x);
  const o = S.ballot ? officeOf() : null;
  const fix = forPrint
    ? sits.map((x) => `<li><b>${esc(x.question)}</b> ${esc(x.short || sentences(x.answer)[0] || '')}</li>`).join('') + (o ? `<li><b>Your election office:</b> ${esc(o.name)}${o.phone ? `, ${esc(o.phone)}` : ''}</li>` : '')
    : sits.map((x) => discHTML(`wi-${x.id}`, x.question, sitBody(x))).join('') + (o ? discHTML('bx-office', 'Your election office', officeHTML(o)) : '');
  const k = 'nx-earlier';
  const earlier = !past.length ? '' : forPrint ? `<h3 class="wi-h">Earlier dates</h3>${list(past)}`
    : `<p class="nx-more"><button class="pd-more" data-act="open" data-k="${k}" data-fk="${k}" aria-expanded="${isOpen(k)}">Earlier dates</button></p>${isOpen(k) ? list(past) : ''}`;
  // Over the fold, the strip has just said the counting is over.
  return `${official && !over ? countLines(h).map((x) => `<p class="wi-sub nx-official">${esc(x)}</p>`).join('') : ''}
    ${fix ? `<h3 class="wi-h">${over ? 'Check' : 'Check or fix'} your ballot</h3><ul class="wi-list nx-fix">${fix}</ul>` : ''}
    <h3 class="wi-h">Upcoming dates</h3>${up.length || vote ? list(up, vote) : `<p class="wi-sub">No more dates here we’re sure of. ${link(h.official_site.url, h.official_site.name)} has the official ones.</p>`}
    ${earlier}`;
}
function nextFoldHTML(h: HowTo): string {
  return `<div class="whatifs nexts" role="region" aria-label="Dates and ballot help">
    ${nextBodyHTML(h)}
    <p class="meta">Official info: ${ext(h.official_site.url, h.official_site.name)}.</p>
  </div>`;
}
