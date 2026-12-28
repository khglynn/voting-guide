/* My plan (the cheat sheet, "Your voting plan"): picks and notes in ballot order with seat labels,
   ranked choices in order, the plan essentials and "Save it before you go"; Print (a real print
   sheet), Copy as text, Save a link. It ends there; Pass it
   on is its own step after it. Test hooks: #cheat and #r-print tables, tr[data-cs] rows. */
import { figureHTML } from './figure';
import type { Contest, Item } from '../types';
import { S, encodeShare, isExample } from '../state';
import { SECTIONS, entriesBySection, status, decisionItems, unclaimed, isMultiJudge, isRCV, isMaybe, ranksOf, ordinal } from '../ballot';
import { esc, fmtDate, todayISO } from '../util';
import { cheatTitle, pickLabel, shortTitle } from '../model/labels';
import { nextStep, afterPolls } from '../model/plan';
import { hoursLine, nextBodyHTML, countLines } from './planstrip';
import { nextLine } from '../model/next-vote';
import { sectionTitle, areaWord } from './ledger';
import { pageURL } from '../native';

/* maybe: a pick on a race the ballot marks "Maybe on your ballot", so the sheet says "if it's on
   your ballot" instead of presenting it as certain. */
interface Line { sec: string; it: Item | null; title: string; label: string | null; note: string; unopposed: boolean; question?: boolean; q?: string; maybe?: boolean }

const rankedList = (it: Item | null): string[] => (it && it.kind === 'contest' && isRCV(it) && S.b.picks[it.id] !== 'SKIP' ? ranksOf(it.id) : []);
const rankNote = (it: Contest): string => `Ranked choice: rank up to ${it.rank_up_to}`;

const MAYBE = 'If it’s on your ballot';
/* An unanswered district question: where to find the answer, and a tap that takes you to it. */
const Q_SUB = 'Your official sample ballot shows which';
const qAct = (key: string): string => { const g = S.ballot!.groups.find((x) => x.key === key); return `Pick your ${g ? areaWord(g) : 'district'}`; };

function lines(): Line[] {
  const b = S.ballot!;
  const by = entriesBySection();
  const out: Line[] = [];
  // Races folded under "Other school districts that touch ..." stay off the sheet, as on the
  // ballot, unless you claimed one: opened the fold, or picked or noted one of them.
  const hidden = unclaimed();
  for (const [k] of SECTIONS) {
    const label = sectionTitle(k);
    for (const e of by.get(k) || []) {
      if (e.t === 'question') { out.push({ sec: label, it: null, title: e.group.office, label: null, note: '', unopposed: false, question: true, q: e.group.key }); continue; }
      if (e.t !== 'item') continue;
      const it = b.byId.get(e.id)!;
      const s = status(it);
      if (s === 'info') continue;
      const note = (S.b.notes[it.id] || '').trim();
      const unopposed = s === 'unopposed';
      const pick = unopposed ? null : pickLabel(it);
      if (hidden.has(it.id)) continue;
      out.push({ sec: label, it, title: cheatTitle(it), label: unopposed && it.kind === 'contest' ? `${it.candidates[0].name} (unopposed)` : pick, note, unopposed, maybe: !!pick && s !== 'skipped' && isMaybe(it.id) });
    }
  }
  return out;
}

export function essentials(t = todayISO()): string[] {
  const h = S.ballot!.howto;
  const step = nextStep(h, t);
  const head = step.head.map((p) => p[0]).join('');
  // While the next step is mailing your ballot, the box gives the mail steps, not the rules for a
  // voting booth you may never see (Oct 20: LA's box said "In the booth" to someone at home).
  if (step.phase === 'mail') return [head, ...step.sub];
  // The plan you carry has what the strip shows and what it folds away (UX walk, Oct 20: Orlando's
  // box had no hours, no ID rule and no Election Day): the step's own lines, the sites' hours in one
  // line where the place gives them, Election Day for anyone who misses early voting, then the ID.
  const ed = step.sub.filter((x) => /^Or vote on Election Day/.test(x));
  const id = h.id_rules.required === 'photo' ? ['Bring a photo ID.'] : [];
  const out = [head, ...step.sub.filter((x) => !ed.includes(x)), hoursLine(step), ...ed, ...id].filter(Boolean);
  const booth = h.in_the_booth;
  const rule = (v: string, yes: string, no: string) => (v === 'allowed' ? yes : v === 'prohibited' ? no : 'rules are unclear');
  // Phones "restricted": the state's own short line ("You can read your plan on your phone; don't
  // photograph your marked ballot."), not the bare word.
  const notes = `notes ${rule(booth.notes_allowed, 'are allowed', 'are not allowed')}`;
  out.push(booth.phones === 'restricted'
    ? `In the booth: ${notes}.${booth.phones_short ? ` ${booth.phones_short}` : ''}`
    : `In the booth: ${notes}; phones ${rule(booth.phones, 'are allowed', 'are not allowed')}.`);
  return out;
}

/* What follows "Save it before you go.", worded from the state's phone rule: a tab can reload to
   "No internet" in line at the polls. Nothing once voting has closed. */
export function saveLine(t = todayISO()): string | null {
  const b = S.ballot!;
  const phase = nextStep(b.howto, t).phase;
  if (phase === 'results_counting' || phase === 'results_done') return null;
  const phones = b.howto.in_the_booth.phones;
  if (phones === 'prohibited') return 'Print it or write it down.';
  return phones === 'allowed' ? 'Print it, copy it, or take a screenshot.' : 'Print it or copy it.';
}

export function shareURL(): string {
  return `${pageURL()}#${encodeShare(S.ballot!, S.b)}`;
}

/* What's next (Nov 3, results Phase 0): once the polls close, My plan becomes the page of what still matters, the same
   body as the strip's "Dates and ballot help" fold (planstrip.nextBodyHTML): "Check or fix your ballot" first, then
   "Upcoming dates", earlier ones folded away, with when the counts become official in the box. Your picks aren't
   repeated: they're on the ballot. Print and Copy as text give the same; the save link still holds your picks. "Takes
   office" and "Measures take effect" wait for Phase 2. */
function whatsNextText(): string {
  const b = S.ballot!;
  const h = b.howto;
  const t = todayISO();
  const where = b.places.length ? b.places.map((p) => p.label).join(' or ') : b.stateName;
  const out = [`What's next: ${where}${S.b.zip ? ` ${S.b.zip}` : ''}, after the ${fmtDate(h.election_date, { weekday: false })} election.`, ...countLines(h), ''];
  const rows = h.results?.next || [];
  const up = rows.filter((r) => r.date >= t), past = rows.filter((r) => r.date < t);
  out.push('Upcoming dates:');
  for (const r of up) out.push(`${fmtDate(r.date)}: ${r.line} (${r.source})`);
  const nv = nextLine(t);
  if (nv) out.push(`${nv.when}: ${nv.lead.replace(/ is$/, '')}. ${nv.rest} (${nv.lookup?.url || nv.day.source})`);
  if (!up.length && !nv) out.push(`No more dates here we're sure of. See ${h.official_site.url}`);
  if (past.length) { out.push('', 'Earlier dates:'); for (const r of past) out.push(`${fmtDate(r.date)}: ${r.line} (${r.source})`); }
  out.push('', `Official info: ${h.official_site.url}`);
  return out.join('\n');
}
function whatsNextHTML(forPrint: boolean): string {
  const b = S.ballot!;
  const h = b.howto;
  const where = b.places.length ? b.places.map((p) => p.label).join(' or ') : b.stateName;
  return `<div class="cheat">${forPrint ? '' : '<span class="sheet-top" aria-hidden="true"></span><span class="sheet-fill" aria-hidden="true"></span><span class="sheet-bot" aria-hidden="true"></span>'}
    <div class="cheat-head"><p class="kick">${isExample() ? 'Example ballot. ' : ''}${esc(where)}${S.b.zip ? `, ${esc(S.b.zip)}` : ''}. After the ${esc(fmtDate(h.election_date, { weekday: false }))} election</p>
      ${forPrint ? '<h2 id="cs-p">What’s next</h2>' : '<div class="step cs-step"><h2 id="cs-h">What’s next</h2></div>'}
      <p class="sub">Your ballot, and the dates that still matter.</p>
      <div class="remind">${countLines(h).map((x) => `<p>${esc(x)}</p>`).join('')}</div></div>
    ${forPrint ? figureHTML(true) : ''}
    <div class="nexts nx-page">${nextBodyHTML(h, forPrint, false)}</div>
    <p class="fine cs-foot">From Kevin’s ${h.election_date.slice(0, 4)} voting guide. Official info: <span class="p-url" data-url="${esc(h.official_site.url)}">${esc(h.official_site.name)}</span>.</p>
  </div>`;
}

export function cheatText(): string {
  const b = S.ballot!;
  if (afterPolls(b.howto)) return whatsNextText();
  const where = b.places.length ? b.places.map((p) => p.label).join(' or ') : b.stateName;
  const out = [`My ballot: ${where}${S.b.zip ? ` ${S.b.zip}` : ''}. Election Day ${fmtDate(b.howto.election_date)}.`, ...essentials(), ''];
  let sec = '';
  for (const l of lines()) {
    if (l.unopposed) continue;
    if (l.sec !== sec) { sec = l.sec; out.push(`${sec}:`); }
    const it = l.it;
    const ranks = rankedList(it);
    if (ranks.length) {
      out.push(`${l.title} (${rankNote(it as Contest).toLowerCase()})${l.maybe ? ` (${MAYBE.toLowerCase()})` : ''}:`);
      ranks.forEach((n, i) => out.push(`  ${ordinal(i + 1)}: ${n}`));
      if (l.note) out.push(`  Note: ${l.note}`);
      continue;
    }
    if (l.question) { out.push(`${l.title}: ____ (${Q_SUB.toLowerCase()})`); continue; }
    const short = it && it.kind === 'measure' && it.short_title ? ` (${shortTitle(it)})` : '';
    out.push(`${l.title}${short}: ${l.label || '____'}${l.maybe ? ` (${MAYBE.toLowerCase()})` : ''}`);
    if (it && it.kind === 'contest' && isMultiJudge(it)) {
      it.candidates.forEach((c) => { const v = S.b.picks[`${it.id}|${c.name}`]; out.push(`  ${c.name}: ${v === 'YES' ? 'Yes' : v === 'NO' ? 'No' : '____'}`); });
    }
    if (l.note) out.push(`  Note: ${l.note}`);
  }
  out.push('', `Official info: ${b.howto.official_site.url}`);
  return out.join('\n');
}

function tableHTML(forPrint: boolean): string {
  let sec = '';
  const rows: string[] = [];
  const blank = '<span class="screen-only">Not decided</span><span class="print-only">________________</span>';
  for (const l of lines()) {
    if (l.unopposed && !forPrint) continue;
    if (l.sec !== sec) { sec = l.sec; rows.push(`<tr class="cs-sec"><th colspan="2" scope="colgroup">${esc(sec)}</th></tr>`); }
    if (l.question) {
      // The line goes back to the ballot with that question open, like every other line.
      const qgo = forPrint ? '' : ` data-act="goto" data-q="${esc(l.q!)}"`;
      rows.push(`<tr class="cs-q"${qgo}><th scope="row">${esc(l.title)}<span class="cs-sub">${Q_SUB}</span>${qgo ? `<button class="cs-go"${qgo}>${qAct(l.q!)}<span class="vh"> for ${esc(l.title)}</span></button>` : ''}</th><td class="undecided">${forPrint ? '________________' : qAct(l.q!)}</td></tr>`);
      continue;
    }
    const it = l.it;
    const go = it && !forPrint ? ` data-act="goto" data-id="${esc(it.id)}"` : '';
    const ranks = rankedList(it);
    // The title stays a plain text node (tests read it that way). The whole line is the tap
    // target; the "Change" button stays for keyboards and screen readers, shown only on focus.
    const short = it && it.kind === 'measure' && it.short_title ? `<span class="cs-sub">${esc(shortTitle(it))}</span>` : '';
    const maybe = l.maybe ? `<span class="cs-sub cs-if">${MAYBE}</span>` : '';
    const title = (extra = '') => `<th scope="row">${esc(l.title)}${short}${extra}${l.note ? `<span class="cs-note">Note: ${esc(l.note)}</span>` : ''}${go ? `<button class="cs-go"${go}>Change<span class="vh"> ${esc(l.title)}</span></button>` : ''}</th>`;
    if (it && it.kind === 'contest' && isRCV(it) && (ranks.length || !l.label)) {
      const body = ranks.length ? `<ol class="cs-ranks">${ranks.map((n, i) => `<li><span class="cs-rk">${ordinal(i + 1)}</span> ${esc(n)}</li>`).join('')}</ol>` : blank;
      rows.push(`<tr data-cs="${esc(it.id)}"${go}>${title(`<span class="cs-sub">${esc(rankNote(it))}</span>`)}<td class="${ranks.length ? '' : 'undecided'}">${body}${maybe}</td></tr>`);
      continue;
    }
    const multi = !!it && it.kind === 'contest' && isMultiJudge(it);
    const sub = it && it.kind === 'contest' && multi ? `<ul class="cs-judges">${it.candidates.map((c) => { const v = S.b.picks[`${it.id}|${c.name}`]; return `<li>${esc(c.name)}: <strong>${v === 'YES' ? 'Yes' : v === 'NO' ? 'No' : '<span class="print-only">____</span><span class="screen-only">not decided</span>'}</strong></li>`; }).join('')}</ul>` : '';
    rows.push(`<tr${it ? ` data-cs="${esc(it.id)}"` : ''}${go}>${title()}<td class="${l.label ? '' : 'undecided'}">${l.label ? esc(l.label) : blank}${maybe}${sub}</td></tr>`);
  }
  return `<table class="cs-table"><tbody>${rows.join('')}</tbody></table>`;
}

export function cheatHTML(forPrint = false): string {
  const b = S.ballot!;
  if (afterPolls(b.howto)) return whatsNextHTML(forPrint);
  // The bar's own count (the one rule in ballot.ts), so the sheet and the bar never give two
  // totals for one ballot.
  const all = decisionItems();
  const done = all.filter((i) => i.done).length;
  const where = b.places.length ? b.places.map((p) => p.label).join(' or ') : b.stateName;
  const save = forPrint ? null : saveLine();
  // On screen the sheet is paper torn off a pad: a rendered top and a fill that continues its light.
  return `<div class="cheat">${forPrint ? '' : '<span class="sheet-top" aria-hidden="true"></span><span class="sheet-fill" aria-hidden="true"></span><span class="sheet-bot" aria-hidden="true"></span>'}
    <div class="cheat-head"><p class="kick">${esc(where)}${S.b.zip ? `, ${esc(S.b.zip)}` : ''}. Election Day ${esc(fmtDate(b.howto.election_date))}</p>
      ${forPrint ? '<h2 id="cs-p">Your voting plan</h2>' : '<div class="step cs-step"><span class="step-n" aria-hidden="true">4</span><h2 id="cs-h">Your voting plan</h2></div>'}
      <p class="sub">${done} of ${all.length} decided.${forPrint ? ' Blank lines are yours to fill in.' : ' Tap any line to change it.'}</p>
      <div class="remind">${essentials().map((x) => `<p>${esc(x)}</p>`).join('')}</div>
      ${save ? `<p class="notice save-go"><b>Save it before you go.</b> ${esc(save)}</p>` : ''}</div>
    ${tableHTML(forPrint)}
    <p class="fine cs-foot">From Kevin’s ${b.howto.election_date.slice(0, 4)} voting guide.${b.howto.last_verified ? ` Checked ${esc(fmtDate(b.howto.last_verified, { weekday: false }))}.` : ''} Official info: <span class="p-url" data-url="${esc(b.howto.official_site.url)}">${esc(b.howto.official_site.name)}</span>.</p>
  </div>`;
}

export function cheatSectionHTML(): string {
  const url = S.ui.saveOpen ? shareURL() : '';
  const body = `My voting picks: ${url}`;
  return `<section class="cheat-wrap wrap" id="cheat" aria-labelledby="cs-h">
    <button class="back" data-act="view" data-v="ballot" data-fk="cs-back">Back to the ballot</button>
    ${cheatHTML(false)}
    <div class="cheat-acts screen-only">
      <button class="cbtn dark" data-act="print" data-fk="cs-print">Print</button>
      <button class="cbtn" data-act="copy" data-fk="cs-copy">Copy as text</button>
      ${isExample() ? '' : `<button class="cbtn wide" data-act="save-open" aria-expanded="${S.ui.saveOpen}" data-fk="cs-save">Save a link to my picks</button>`}
    </div>
    ${S.ui.copyFallback ? `<label class="small screen-only" for="cf">Copy didn’t work here. Select this text and copy it.</label><textarea class="copy-fallback screen-only" id="cf" readonly>${esc(S.ui.copyFallback)}</textarea>` : ''}
    ${S.ui.saveOpen ? `<div class="save screen-only">
      <p class="small">This link holds your picks and notes. Open it on any device to get them back. <b>No account needed.</b> Anyone with the link can see your picks.</p>
      <input class="save-url" readonly value="${esc(url)}" aria-label="Your save link" data-fk="save-url">
      <div class="row-btns"><button class="mini dark" data-act="copy-link">Copy link</button>
        <a class="mini" href="sms:?&body=${encodeURIComponent(body)}">Text it to me</a>
        <a class="mini" href="mailto:?subject=${encodeURIComponent('My voting picks')}&body=${encodeURIComponent(body)}">Email it to me</a></div>
      <p class="fine">Text and email open your phone’s apps, if it has them. Copy always works.${S.tryMode ? '' : ' Your picks also save on this device.'}</p>
    </div>` : ''}
    ${afterPolls(S.ballot!.howto) ? `<div class="next-step screen-only"><p><b>Next:</b> send friends the results links.</p>
      <button class="bigbtn" data-act="view" data-v="pass" data-fk="cs-pass">Share the guide</button></div>` : S.tryMode === 'before' ? `<div class="next-step screen-only"><p><b>Next:</b> see how your ballot landed.</p>
      <button class="bigbtn" data-act="see-landed" data-fk="cs-landed">See how it landed</button></div>` : `<div class="next-step screen-only"><p><b>Next:</b> help your friends and family make a plan.</p>
      <button class="bigbtn" data-act="view" data-v="pass" data-fk="cs-pass">Help friends vote</button></div>`}
  </section>`;
}
