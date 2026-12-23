/* A place's home between elections: when you vote next, who represents you, what passed and when it starts, then the
   ballot you filled in. Built from the ledger's own pieces (the green strip, the section bands, the rows).
   Test hooks: #home, .hm-row[data-seat], .hm-row[data-measure], [data-act="home-ballot"], #plan[data-phase]. */
import type { Measure, NextElection } from '../types';
import { S } from '../state';
import { esc, fmtDate, plural, todayISO } from '../util';
import { decisionItems, type SectionKey } from '../ballot';
import { rowTitle } from '../model/labels';
import { pickShort } from '../model/labels';
import { endedOf, figure, pct0 } from '../model/results';
import { youdCall, yearOf, seats, measures, passedOf, yesPct, firstDay, type Seat, type Year } from '../model/year';
import { sectionTitle } from './ledger';
import { ext, isOpen, sampleBallot } from './common';

/* "Sat, May 1", with the year once it isn't this one. */
export const dayOf = (iso: string, weekday = true, t = todayISO()): string => `${fmtDate(iso, { weekday })}${iso.slice(0, 4) !== t.slice(0, 4) ? `, ${iso.slice(0, 4)}` : ''}`;
const plain = (iso: string): string => fmtDate(iso, { weekday: false });

/* ---------- the strip: when you vote next ---------- */
interface Strip { head: [string, boolean][]; sub: string[]; reg: string }
export function stripOf(y: Year, t = todayISO()): Strip {
  const e = y.el;
  if (!e) return { head: [['No next election on the calendar yet.', false]], sub: ['Your state sets it. We’ll show it here.'], reg: '' };
  const lead = e.name;
  const reg = e.register_by && t <= e.register_by ? `Register by ${fmtDate(e.register_by)}.` : '';
  const early = e.early_start && e.early_end ? `Early voting runs ${plain(e.early_start)} to ${plain(e.early_end)}.` : '';
  if (y.phase === 'results') return { head: [['Results are coming in.', false]], sub: [`${lead}, ${fmtDate(e.date)}.`], reg: '' };
  if (y.phase === 'now') {
    if (t === e.date) return { head: [['Today is Election Day.', false]], sub: [`${lead}.`, e.line || ''], reg: '' };
    if (e.early_end && t > e.early_end) return { head: [['Vote on Election Day, ', false], [fmtDate(e.date), true], ['.', false]], sub: [`${lead}.`, e.line || ''], reg: '' };
    return { head: [['Early voting is open through ', false], [fmtDate(e.early_end), true], ['.', false]], sub: [`${lead}.`, e.line || '', `Or vote on Election Day, ${fmtDate(e.date)}.`], reg: '' };
  }
  if (y.phase === 'soon') return { head: e.early_start ? [['Early voting starts ', false], [fmtDate(e.early_start), true], ['.', false]] : [['Election Day is ', false], [fmtDate(e.date), true], ['.', false]], sub: [`${lead}, ${fmtDate(e.date)}.`, e.line || ''], reg };
  return { head: [['Next election day', false], [dayOf(e.date), true]], sub: [`${lead}.`, e.line || '', early], reg };
}
export function homeStripHTML(): string {
  const b = S.ballot!, y = yearOf(b), s = stripOf(y);
  const h = b.howto;
  const voting = y.phase === 'now', done = y.phase === 'results';
  // The guide's own results page is the last election's; this one's is wherever the election office puts it.
  const office = b.places.length === 1 ? b.places[0].county_election_office?.url || null : null;
  const look = done ? { url: office || h.official_site.url, label: 'Find official results' } : (h.early_in_person.lookup_url || h.election_day.lookup_url) && { url: (h.early_in_person.lookup_url || h.election_day.lookup_url)!, label: 'Find where to vote' };
  const check = h.registration.check_url, sb = sampleBallot();
  const btns = [
    (voting || done) && look ? `<a class="pbtn gold" href="${esc(look.url)}" target="_blank" rel="noopener">${look.label}</a>` : '',
    voting && sb ? `<a class="pbtn line" href="${esc(sb.url)}" target="_blank" rel="noopener">See my sample ballot</a>` : '',
    check && !done && !(voting && sb) ? `<a class="pbtn ${voting ? 'line' : 'gold'}" href="${esc(check)}" target="_blank" rel="noopener">Check my registration</a>` : '',
  ].join('');
  return `<section class="plan" id="plan" data-phase="${y.phase}" aria-labelledby="plan-h"><div class="wrap plan-in">
    <h2 class="vh" id="plan-k" tabindex="-1" data-fk="plan-k">When you vote next</h2>
    <p class="plan-h" id="plan-h">${s.head.map(([x, em]) => (em ? `<span class="d">${esc(x)}</span>` : esc(x))).join('')}</p>
    <p class="plan-sub">${esc(s.sub.filter(Boolean).join(' '))}</p>
    ${s.reg ? `<div class="plan-reg"><p>${esc(s.reg)}</p></div>` : ''}
    ${btns ? `<div class="plan-acts">${btns}</div>` : ''}
    ${y.after ? `<p class="plan-hint">After that: ${esc(dayOf(y.after.date))}, ${esc(y.after.name.charAt(0).toLowerCase() + y.after.name.slice(1))}.</p>` : ''}
  </div></section>`;
}

/* ---------- who represents you ---------- */
/* Who holds the seat today leads. Someone new waits on the line under it, with the day they start. */
function seatHTML(s: Seat): string {
  const r = s.it ? rowTitle(s.it) : { title: s.office, sub: null };
  const day = s.on ? `${s.about ? 'about ' : ''}${plain(s.on)}` : '';
  const main = s.now || s.next || 'See the count';
  const sub = s.next && s.now ? `<small class="hm-new">${esc(s.next)}${day ? ` <span class="nw">from ${esc(day)}</span>` : ''}</small>`
    : s.next ? `<small class="hm-new">${day ? `Starts ${esc(day)}` : 'Elected Nov 3'}</small>` : '';
  const inner = `<span class="hm-o">${esc(r.title)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span><span class="hm-n"><b${s.now || s.next ? '' : ' class="no"'}>${esc(main)}</b>${sub}</span>`;
  return s.id ? `<li class="hm-row" data-seat="${esc(s.id)}"><button data-act="goto" data-id="${esc(s.id)}" data-fk="hm-${esc(s.id)}">${inner}</button></li>` : `<li class="hm-row" data-seat><div>${inner}</div></li>`;
}
const band = (id: string, strip: string, title: string, sub: string): string => `<h2 class="sec-h" id="${id}"><span class="sec-hd"><span class="sec-l"><span class="sec-t">${esc(title)}</span>${sub ? `<span class="sec-sub">${esc(sub)}</span>` : ''}</span></span></h2>`.replace('sec-h"', `sec-h" data-strip="${strip}"`);
const listHTML = (gs: { sec: SectionKey; seats: Seat[] }[]): string => gs.filter((g) => g.seats.length)
  .map((g) => `<h3 class="hm-h">${esc(g.sec === 'federal' ? 'Congress' : g.sec === 'judicial' ? 'Judges' : sectionTitle(g.sec).replace(/ offices$/, ''))}</h3><ul class="hm-list">${g.seats.map(seatHTML).join('')}</ul>`).join('');
function peopleHTML(): string {
  const { groups, judges, ask } = seats();
  if (!groups.length) return '';
  const near = groups.map((g) => ({ sec: g.sec, seats: g.seats.filter(youdCall) }));
  const rest = [...groups.map((g) => ({ sec: g.sec, seats: g.seats.filter((s) => !youdCall(s)) })), { sec: 'judicial' as const, seats: judges }];
  const all = [...groups.flatMap((g) => g.seats), ...judges];
  const changing = all.filter((s) => s.next && s.now).length;
  const more = rest.reduce((n, g) => n + g.seats.length, 0);
  const open = isOpen('hm-rest');
  return `<section class="sec hm" aria-labelledby="hm-who">${band('hm-who', 'a', 'Who represents you', changing ? 'New names in green, with the day they start.' : '')}
    ${listHTML(near)}
    ${ask ? `<p class="hm-ask">${ask === 1 ? '1 more office depends' : `${ask} more offices depend`} on your address. <button class="linkbtn" data-act="addr-open" data-fk="hm-addr">Use my address</button></p>` : ''}
    ${more ? `<p class="hm-rest"><button class="mini" data-act="open" data-k="hm-rest" aria-expanded="${open}" data-fk="hm-rest">${open ? 'Hide the rest' : `Show ${more} more offices and judges`}</button></p>${open ? listHTML(rest) : ''}` : ''}
  </section>`;
}

/* ---------- what passed ---------- */
const effect = (m: Measure, t = todayISO()): string => { const e = endedOf(m); return passedOf(m) && e?.starts ? (e.starts <= t ? `In effect since ${dayOf(e.starts, false)}.` : `Starts ${dayOf(e.starts, false)}.`) : ''; };
function measureHTML(m: Measure, shared: string): string {
  const r = rowTitle(m), p = passedOf(m), y = yesPct(m), e = endedOf(m);
  const when = effect(m) === shared ? '' : effect(m);
  const more = [when, p ? e?.line || '' : ''].filter(Boolean).join(' ');
  const pick = pickShort(m);
  const said = p == null ? 'Not settled here' : p ? 'Passed' : 'Didn’t pass';
  return `<li class="hm-row" data-measure="${esc(m.id)}"><button data-act="goto" data-id="${esc(m.id)}" data-fk="hm-${esc(m.id)}">
    <span class="hm-o">${esc(m.short_title || r.sub || r.title)}<small>${esc(m.number)}${more ? `. ${esc(more)}` : ''}</small></span>
    <span class="hm-n"><b class="${p === false ? 'no' : ''}">${said}</b><small>${y != null ? `${pct0(y)} yes` : ''}</small>${pick ? `<small class="hm-pick">Your pick: ${esc(pick)}</small>` : ''}</span></button></li>`;
}
function passedHTML(): string {
  const all = measures();
  if (!all.length) return '';
  const yes = all.filter((m) => passedOf(m) === true), no = all.filter((m) => passedOf(m) === false), un = all.filter((m) => passedOf(m) == null);
  const sub = [yes.length ? `${yes.length} passed` : '', no.length ? `${no.length} didn’t` : '', un.length ? `${un.length} not settled here` : ''].filter(Boolean).join(', ');
  // One date for everything that passed is said once, in the band.
  const days = new Set(yes.map((m) => effect(m)));
  const shared = yes.length > 1 && days.size === 1 ? [...days][0] : '';
  const src = [...new Set(all.map((m) => endedOf(m)?.source).filter((x): x is string => !!x))];
  return `<section class="sec hm" aria-labelledby="hm-what">${band('hm-what', 'b', 'What passed', `${sub}.${shared ? ` ${shared}` : ''}`)}
    <ul class="hm-list hm-first">${[...yes, ...un, ...no].map((m) => measureHTML(m, shared)).join('')}</ul>
    ${src.length ? `<p class="hm-src">From the official count${src.length === 1 ? '' : 's'}: ${src.map((u, i) => ext(u, src.length === 1 ? 'see it' : `document ${i + 1}`)).join(', ')}.</p>` : ''}</section>`;
}

/* ---------- the ballot you filled in ---------- */
function ballotLinkHTML(): string {
  const items = decisionItems(), n = items.filter((x) => x.done).length;
  const f = n ? figure({ kind: 'mine' }) : null;
  const line = f && f.picks ? `You picked in ${plural(f.picks, 'race')}. ${f.counts.won} of your picks won.` : `Every race, with its result.`;
  return `<section class="hm-ballot wrap"><h2 class="su-h">Your ${esc(plain(S.ballot!.howto.election_date))} ballot</h2><p>${esc(line)}</p>
    <button class="bigbtn" data-act="home-ballot" data-fk="home-ballot">Open my ballot</button></section>`;
}
export const homeHTML = (): string => `<div id="home">${peopleHTML()}${passedHTML()}${ballotLinkHTML()}</div>`;

/* ---------- your places: one line each ---------- */
export function placeLineOf(e: NextElection | undefined, t = todayISO()): { k: string; v: string; sub: string } {
  if (!e) return { k: '', v: '', sub: '' };
  const f = firstDay(e);
  if (t === e.date) return { k: 'Vote', v: 'today', sub: e.name };
  if (t >= f && e.early_end && t <= e.early_end) return { k: 'Vote early through', v: fmtDate(e.early_end), sub: e.name };
  return { k: '', v: dayOf(e.date), sub: e.name };
}
