/* Small render helpers shared by every view. */
import type { Candidate, Endorser, Lean } from '../types';
import { S, type ShelfKind } from '../state';
import { curly, esc, host } from '../util';
import { hasPaywallNote, isBlocked } from '../model/lens';
import { afterPolls, resultsLead } from '../model/plan';

/* After the polls close (Nov 5, 2026; Kevin: "People should be able to request new cities still. It'll be mostly
   results focused. But it needs, like, race information too"): the open ballot's own close, or with no ballot open,
   every covered state's (the first page's results door, mast.ts). The request surfaces (the coverage card, Request a
   city and its follow-up) then offer a city's races and how they came out, never a ballot to vote. */
export const afterClose = (): boolean => (S.ballot ? afterPolls(S.ballot.howto) : !!resultsLead(S.index?.states)?.after);

/* "Report a problem" and "Request a city" go to a Google Form in Kevin's kevin@trimm.co account (moved
   Oct 28 from a personal Gmail account; Google can't transfer a form's ownership into Workspace, so it's a
   copy with the same questions and the same five field ids). Since Oct 21 they open the shelf in the guide
   (views/shelf.ts), which posts straight into the form, and the form's script is the one queue the request
   pipeline reads; it still reads the first form too, for pages loaded before the move. The field ids were
   read from the form's own page on Oct 21 (none has a format rule, so any text goes). */
const FORM_AT = 'https://docs.google.com/forms/d/e/1FAIpQLSdXDbOT77VNmPpln7S79yoxpcuy14Z0L6KVxBgRR6QZezOqAQ';
export const FORM = {
  view: `${FORM_AT}/viewform`,
  post: `${FORM_AT}/formResponse`,
  what: 'entry.90887649',     // Which race or measure?
  where: 'entry.628621310',   // Where are you voting?
  wrong: 'entry.780704302',   // What's wrong? (the form's one required question)
  link: 'entry.1986493507',   // A link that shows the right info (optional)
  reach: 'entry.2040687555',  // Your name or a way to reach you (optional)
} as const;
export type FormField = 'what' | 'where' | 'wrong' | 'link' | 'reach';
/* The form in a new tab, prefilled: the race and the place always, anything else given. The sheet's
   fallback, "Open the form in a new tab instead", carries what you typed. */
export function formURL(what: string, where: string, more: Partial<Record<FormField, string>> = {}): string {
  const q = new URLSearchParams({ usp: 'pp_url', [FORM.what]: what, [FORM.where]: where });
  for (const k of ['wrong', 'link', 'reach'] as const) if (more[k]) q.set(FORM[k], more[k]!);
  return `${FORM.view}?${q.toString()}`;
}
/* "Where are you voting?": the ballot's places (or its state) and the ZIP. On the first page, the ZIP
   in the box. */
export function reportWhere(): string {
  const b = S.ballot;
  const zip = b && S.view === 'ballot' ? S.b.zip : S.zip;
  return [b ? b.places.map((p) => p.label).join(' / ') || b.stateName : '', zip].filter(Boolean).join(', ');
}
/* What a control needs to open the shelf (actions.ts A.shelf): its opening, and for a report the race,
   measure or source it came from (`what`, and `tag`, the item or source id the form gets after it).
   `fk` is where focus goes back when the sheet closes. */
/* `hint`: 'paywall' from a paywalled source's "Send it to us", 'blocked' from a bot-checked one's, 'follow'
   from the coverage card's "Tell me when it's in" (a follow-up to its one-tap request, shelf.ts followHTML). */
export type ShelfHint = 'paywall' | 'blocked' | 'follow' | 'paste';
export function shelfAttrs(o: { kind: ShelfKind; what?: string; tag?: string; hint?: ShelfHint; fk: string }): string {
  return ['data-act="shelf"', `data-kind="${o.kind}"`, o.what ? `data-what="${esc(o.what)}"` : '', o.tag ? `data-tag="${esc(o.tag)}"` : '',
    o.hint ? `data-hint="${o.hint}"` : '', 'aria-haspopup="dialog"', `data-fk="${esc(o.fk)}"`].filter(Boolean).join(' ');
}
/* "Report a problem" (from a row, Full details, a paywalled source) or "Request a city". */
/* The guide's one cited claim, "Voting is underway in every state" (the first page's first line, mast.ts),
   numbered 1 there and in How this guide works' Sources (shelf.ts). */
export const UNDERWAY_SRC = { url: 'https://electioninnovation.org/research/dates-for-2026-early-in-person-and-mail-voting/', name: 'Center for Election Innovation & Research' };
export const reportAttrs = (o: { city?: boolean; what?: string; tag?: string; hint?: ShelfHint; fk: string }): string =>
  shelfAttrs({ kind: o.city ? 'city' : 'report', what: o.what, tag: o.tag, hint: o.hint, fk: o.fk });

/* The two switches, the same words wherever they show (step 2, the Edit sheet, the menu, the rail). */
export const FILL = 'Fill in my ballot with their picks';
export const HIDE = 'Hide races I’ve decided';
/* The switch that leads step 2 and the Edit sheet, on to start; off turns every source off and the
   ballot's head reads "Endorsements: Off". */
export const SHOW_ENDS = 'Show endorsements';

/* Where a bug or an idea about the guide itself goes (Kevin, Dec 27: "all my sites need bug report spots"): the one
   board all his sites share, where you can see what came of it and back what others want. A plain link in a tab of its
   own, straight to the box, with which of the guide's four pages it was tapped on and nothing else: never the place, the
   ballot or the race. A wrong fact on a race still goes with that race, through the report form, which the request
   pipeline reads. */
export const BOARD_URL = 'https://next.kevinhg.com/vote';
export const boardUrl = (): string => `${BOARD_URL}/new?what=bug&amp;at=${encodeURIComponent(guidePage())}`;

/** Which page of the guide this is, as a report names it. */
export const guidePage = (): string => (S.view !== 'ballot' || !S.ballot ? 'First page' : S.ui.view === 'cheat' ? 'My plan' : S.ui.view === 'pass' ? 'Help friends vote' : 'Your ballot');

/* Kevin's name, linked to his site (the foot's first line, How this guide works), and the coffee the
   shelf's Support offers: a plain link, so nothing third-party loads (Kevin, Oct 21: Support replaces
   the foot's coffee line). */
export const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/kevinhg';
export const KEVIN_URL = 'https://kevinhg.com';
export const kevinLink = (): string => ext(KEVIN_URL, 'Kevin HG');

/* ---------- paywalled sources (Kevin, Oct 19) ----------
   A paper whose endorsements sit behind a paywall we couldn't read: the picks we only saw
   secondhand are out of the data, and a short note asks a subscriber to send the picks (or a link
   to a PDF) through the report sheet, prefilled with the source's name. The words come from the
   copy table. */
export { hasPaywallNote };
/* The sheet's "Which race or measure?" for a source's picks, so the report names the paper; its id
   goes along as the tag. */
const reportSource = (e: Endorser, label: string, fk: string, where = ''): string =>
  `<button class="linkbtn" ${reportAttrs({ what: `${e.name}: picks${where ? ` on ${where}` : ''}`, tag: e.id, hint: e.paywall === true ? 'paywall' : 'blocked', fk })}>${esc(label)}</button>`;
const PW_NOTE = 'Behind a paywall, so we couldn’t read its endorsements. Have a login? We’d love a PDF or the list.';
const PW_LINK = 'Send it to us';
/* The row's form: lower case after the source names, its or their by count. */
const PW_ROW = (n: number): string => `behind a paywall, so we couldn’t read ${n === 1 ? 'its' : 'their'} endorsements here. Have a login? We’d love a PDF or the list.`;
/* In the sources sheet, under one paywalled source. */
export function paywallSourceHTML(e: Endorser): string {
  if (!hasPaywallNote(e)) return '';
  return `<p class="pw-note">${esc(e.paywall_note || PW_NOTE)} ${reportSource(e, PW_LINK, `pw-${e.id}`)}.</p>`;
}
/* In an open row, once, when chosen paywalled sources have no readable pick there. `what` is
   the row's title for the form. */
export function paywallRowHTML(list: Endorser[], what: string): string {
  const pw = list.filter(hasPaywallNote);
  if (!pw.length) return '';
  const links = pw.map((e) => reportSource(e, `${PW_LINK} (${e.short})`, `pwr-${e.id}`, what)).join(', ');
  return `<p class="pw-note">${esc(pw.map((e) => e.short).join(', '))}: ${esc(PW_ROW(pw.length))} ${links}.</p>`;
}

/* ---------- sources behind a bot check (Oct 25) ----------
   The Oct 21 re-check couldn't read a few sources' pages: they show a bot check to anything that isn't a
   browser. Read like a paywall: the note says so and asks anyone who can see the picks to send them. */
const BL_NOTE = 'Its site shows a bot check to anything that isn’t a browser, so we couldn’t read its endorsements.';
const BL_ROW = (n: number): string => `${n === 1 ? 'its' : 'their'} site shows a bot check to anything that isn’t a browser, so we couldn’t read ${n === 1 ? 'its' : 'their'} endorsements here. Can you see them? We’d love the list.`;
/* Why we couldn't read a source, in one line: its own note, else the app's. */
export const unreadWhy = (e: Endorser): string => (isBlocked(e) ? e.blocked_note || BL_NOTE : e.paywall_note || PW_NOTE);
/* In the sources sheet, under a bot-checked source that has picks from an earlier read. */
export function blockedSourceHTML(e: Endorser): string {
  if (!isBlocked(e) || hasPaywallNote(e)) return '';
  return `<p class="pw-note">${esc(unreadWhy(e))} ${reportSource(e, PW_LINK, `bl-${e.id}`)}.</p>`;
}
/* "Couldn't read" in the sources sheet: the reason and "Send it to us", no switch. */
export const unreadLinkHTML = (e: Endorser): string => reportSource(e, PW_LINK, `ur-${e.id}`);
/* In an open row, once, when chosen bot-checked sources have no readable record there. */
export function blockedRowHTML(list: Endorser[], what: string): string {
  if (!list.length) return '';
  const links = list.map((e) => reportSource(e, `${PW_LINK} (${e.short})`, `blr-${e.id}`, what)).join(', ');
  return `<p class="pw-note">${esc(list.map((e) => e.short).join(', '))}: ${esc(BL_ROW(list.length))} ${links}.</p>`;
}

export const LEANS: Record<Lean, [number, string]> = {
  left: [0, 'left'], lean_left: [1, 'leans left'], neutral: [2, 'center'], lean_right: [3, 'leans right'], right: [4, 'right'],
};

/* The neutral five-step lean scale plus a word. Ink only, never red or blue; the middle step
   is round. "Not rated" is its own visible state, never a blank scale. */
export function leanHTML(lean: Lean | null, words = true, basis = ''): string {
  const word = lean ? LEANS[lean][1] : 'not rated';
  const idx = lean ? LEANS[lean][0] : -1;
  const cells = [0, 1, 2, 3, 4].map((i) => `<i class="${i === 2 ? 'mid' : ''}${i === idx ? ' on' : ''}"></i>`).join('');
  const lean_ = `<span class="lean${lean ? '' : ' unrated'}"><span class="ls" aria-hidden="true">${cells}</span>${words ? `<span class="lw">${word}</span>` : `<span class="vh">Lean: ${word}</span>`}</span>`;
  return basis ? `<span class="lean-b">${lean_}<span class="lk">${esc(basis)}</span></span>` : lean_;
}

/* How a lean was placed, in plain words: an outside rating names the rater, a party is a
   party, anything else is read from the group's own mission statement. Never from whom a
   source endorsed. Empty when there is no lean. */
export function basisWords(e: Endorser): string {
  if (!e.lean || !e.lean_basis_kind) return '';
  if (e.lean_basis_kind === 'party') return 'from its party';
  if (e.lean_basis_kind === 'mission') return 'from its mission statement';
  // Name the rater only when the basis names exactly one and doesn't say that rater has none
  // ("no AllSides rating found; Ad Fontes rates it..."). Otherwise stay general; the full basis
  // is one tap away in See all sources.
  const b = e.lean_basis || '';
  const named = (re: RegExp, no: RegExp) => re.test(b) && !no.test(b);
  const raters = [
    named(/AllSides/i, /\bno\s+AllSides|AllSides\s+(has|had|gives)\s+no|not\s+(rated|listed)\s+(by|on)\s+AllSides|without\s+an?\s+AllSides/i) ? 'AllSides' : '',
    named(/Ad Fontes/i, /\bno\s+Ad Fontes|Ad Fontes\s+(has|had|gives)\s+no|not\s+(rated|listed)\s+(by|on)\s+Ad Fontes|without\s+an?\s+Ad Fontes/i) ? 'Ad Fontes Media' : '',
  ].filter(Boolean);
  return raters.length === 1 ? `rated by ${raters[0]}` : 'an outside media-bias rating';
}
/* The lean scale for a source, with how it was placed beneath. */
export const sourceLean = (e: Endorser, words = true): string => {
  const k = basisWords(e);
  return leanHTML(e.lean, words, k);
};

export const confLabel = (c: string | null | undefined): string =>
  c === 'unverified' ? 'Not yet confirmed' : c === 'sourced' ? 'Secondhand source' : '';

/* A link out. Only http(s) ever becomes an href (Nov 3, results Phase 1 security review): some URLs now come from
   the results Worker, which builds its file from feeds we don't control, so anything else (javascript:, data:) is
   shown as plain text. */
export const safeURL = (url: string | null | undefined): string | null => (url && /^https?:\/\//i.test(url.trim()) ? url.trim() : null);
export const ext = (url: string | null | undefined, text: string, cls = ''): string =>
  safeURL(url) ? `<a href="${esc(safeURL(url))}" target="_blank" rel="noopener"${cls ? ` class="${cls}"` : ''}>${esc(text)}</a>` : esc(text);

export const srcLink = (url: string | null | undefined): string =>
  url ? `<a class="src" href="${esc(url)}" target="_blank" rel="noopener">${esc(host(url))}</a>` : '';
/* A candidate's own words' source: its name where the data gives one (the LWV Texas voter guide is a
   PDF on Google Drive, and "drive.google.com" says nothing; UX walk, Oct 20), else its site. */
export const wordsSrc = (o: { source: string | null; source_label?: string | null }): string =>
  o.source && o.source_label ? `<a class="src" href="${esc(o.source)}" target="_blank" rel="noopener">${esc(o.source_label)}</a>` : srcLink(o.source);

/* The official place to see your exact ballot: the place file's lookup, then the state file's
   own sample_ballot_url, then any state source named like a sample ballot, then the state's
   registration lookup. */
export function sampleBallot(): { url: string; label: string } | null {
  const b = S.ballot;
  if (!b) return null;
  const p = b.places.find((x) => x.sample_ballot_url);
  if (p && p.sample_ballot_url) return { url: p.sample_ballot_url, label: 'See your official sample ballot' };
  if (b.howto.sample_ballot_url) return { url: b.howto.sample_ballot_url, label: 'See official sample ballots' };
  const src = b.howto.sources.find((s) => /sample ballot/i.test(s.name));
  if (src) return { url: src.url, label: 'See official sample ballots' };
  const look = b.howto.sources.find((s) => /voter lookup|my voter|myvote|voterview|my vote/i.test(s.name));
  if (look) return { url: look.url, label: `Look up your ballot (${host(look.url)})` };
  if (b.howto.registration.check_url) return { url: b.howto.registration.check_url, label: `Your official voter lookup (${host(b.howto.registration.check_url)})` };
  return { url: b.howto.official_site.url, label: b.howto.official_site.name };
}

/* Disclosures: the key lives in S.ui.open. */
export const isOpen = (k: string): boolean => S.ui.open.has(k);

/* ---------- no shouting ----------
   Research notes sometimes stress a word in capitals ("must be RECEIVED", "NOT in the
   district"). Kevin asked for no all caps, so those words show in lower case. Acronyms
   (USPS, DCBOE) stay, and anything inside quotation marks stays word for word, because
   quoted ballot language is printed in capitals on purpose. */
const SHOUT = new Set(('NOT ONE TWO THREE ANY YOUR ONLY MORE LESS AFTER BEFORE NOON RECEIVED ARRIVE ARRIVES POSTMARKED ' +
  'WITH NEW EVERY SIGN AND DATE MONDAY TUESDAY OCTOBER NOVEMBER PROVISIONAL APPLICATION BALLOT VOTE CENTER COUNTIES ' +
  'POLLING PLACE EVERYTHING ELSE REPEALS NOTE HAVE IMPORTANT EARLY MAIL ABSENTEE MEETS PERFORMANCE STANDARDS NEVER ' +
  'MUST CANNOT DOES WILL SUNDAY BOTH EITHER NEITHER ALSO LEGALIZED WEAR CAMPAIGN BUTTONS YES NO FOR AGAINST ' +
  'REACH WITHOUT FIRST EXPIRED REQUEST NOTARIZED AFFIDAVIT MINIMUM CONFIRMED DATES').split(' '));
/* Place names written in capitals for emphasis take title case, never lower case. */
const PROPER = new Set('ORANGE LEON ESCAMBIA CHICAGO SUBURBAN COOK COLLAR'.split(' '));
const QUOTED = /“[^”]*”|"[^"]*"|(^|[\s(])('[^']*')(?=[\s.,;:)!?]|$)/g;
/* "NO" naming the vote before a word for a stance stays as written: "Explicit NO recommendation"
   is a recommendation to vote no, and "no recommendation" would say there was none. */
const NO_STANCE = /^\s+(?:recommendations?|positions?|endorsements?|stands?|stances?|picks?|choices?|opinions?)\b/i;
export function deshout(text: string): string {
  // NO is the one two-letter word on the list ("A NO vote means..."), so it needs its own check.
  if (!text || !/[A-Z]{3}|\bNO\b/.test(text)) return text;
  const fix = (seg: string, atStart: boolean) => seg.replace(/\b[A-Z]{2,}\b/g, (w, i: number) => {
    if ((!SHOUT.has(w) && !PROPER.has(w)) || seg[i - 1] === '-' || seg[i + w.length] === '-') return w;
    if (w === 'NO' && NO_STANCE.test(seg.slice(i + 2))) return w;
    const lower = w.toLowerCase();
    if (PROPER.has(w)) return lower.charAt(0).toUpperCase() + lower.slice(1);
    const before = seg.slice(0, i);
    const start = (atStart && /^\s*$/.test(before)) || /[.!?:]\s+$/.test(before);
    return start ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  });
  let out = '';
  let last = 0;
  for (const m of text.matchAll(QUOTED)) {
    const at = m.index! + (m[2] ? m[1].length : 0);
    const q = m[2] || m[0];
    out += fix(text.slice(last, at), last === 0) + q;
    last = at + q.length;
  }
  return out + fix(text.slice(last), last === 0);
}
export const escP = (s: string | null | undefined): string => esc(curly(deshout(s || '')));
/* A candidate's own words as they gave them, in quote marks unless they hold some already; or our paraphrase. */
export const wordsHTML = (o: Candidate['own_words'][number]): string => (!o.is_quote ? escP(o.text) : /["“”]/.test(o.text) ? esc(curly(o.text)) : `“${esc(curly(o.text))}”`);

/* ---------- skimmable prose ----------
   Long research prose is split for display only: into sentences, into a lead plus "More",
   or into bullets. Nothing is reworded, so every fact, date and URL stays as written. */
const ABBR = /(?:\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Mon|Tues?|Wed|Thur?s?|Fri|Sat|Sun|St|Ave|Blvd|Rd|Dr|Hwy|Ste|Bldg|No|Nos|Pct|Mr|Mrs|Ms|Jr|Sr|Inc|Co|Corp|Dept|vs|approx|Gov|Sen|Rep|Lt|Ft|Mt|Gen|Prof|Hon|Rev|Art|Sec|Ch|Stat|Rev|Reg)\.|(?:^|[\s(])[A-Z]\.|\b(?:e\.g|i\.e|a\.m|p\.m|U\.S)\.)$/;
export function sentences(text: string): string[] {
  const s = String(text || '').trim();
  if (!s) return [];
  const parts = s.replace(/([.!?][)"”’']?)\s+(?=[A-Z0-9"“‘(])/g, '$1\u0000').split('\u0000');
  const out: string[] = [];
  for (const p of parts) {
    if (out.length && ABBR.test(out[out.length - 1])) out[out.length - 1] += ` ${p}`;
    else out.push(p);
  }
  return out;
}
export const wordCount = (s: string | null | undefined): number => (s ? s.trim().split(/\s+/).filter(Boolean).length : 0);

/* The first sentence or two (up to `max` words), and the rest. */
export function leadRest(text: string, max = 30): [string, string] {
  const ss = sentences(text);
  if (!ss.length) return ['', ''];
  let n = wordCount(ss[0]);
  let i = 1;
  while (i < ss.length && n + wordCount(ss[i]) <= max) { n += wordCount(ss[i]); i++; }
  return [ss.slice(0, i).join(' '), ss.slice(i).join(' ')];
}

/* A paragraph that shows its lead and tucks the rest behind an inline "More". */
export function clampP(key: string, text: string | null | undefined, max = 30, cls = ''): string {
  if (!text) return '';
  const [lead, rest] = leadRest(text, max);
  const c = cls ? ` class="${cls}"` : '';
  if (!rest) return `<p${c}>${escP(text)}</p>`;
  const open = isOpen(key);
  return `<p${c}>${escP(lead)}${open ? ` ${escP(rest)}` : ''} <button class="more" data-act="open" data-k="${esc(key)}" aria-expanded="${open}">${open ? 'Less' : 'More'}</button></p>`;
}

/* One sentence per bullet. A sentence like "You qualify if you: a; b; or c." becomes an
   intro with its own sub-list. With `lead`, each bullet's first sentence is bold. */
function listify(s: string): string {
  const m = s.match(/^(.{0,160}?):\s+(.+)$/);
  if (m) {
    const segs = m[2].split(/;\s+/);
    if (segs.length >= 3) return `${escP(m[1])}:<ul>${segs.map((x) => `<li>${escP(x.replace(/;$/, ''))}</li>`).join('')}</ul>`;
  }
  return escP(s);
}
export function bulletsHTML(text: string | null | undefined, cls = 'bul'): string {
  const ss = sentences(text || '');
  if (!ss.length) return '';
  return `<ul class="${cls}">${ss.map((s) => `<li>${listify(s)}</li>`).join('')}</ul>`;
}
export function leadBulletsHTML(items: string[], cls = 'bul bul-lead'): string {
  if (!items.length) return '';
  return `<ul class="${cls}">${items.map((t) => {
    const ss = sentences(t);
    return `<li><strong>${escP(ss[0] || t)}</strong>${ss.length > 1 ? ` <span class="bul-rest">${escP(ss.slice(1).join(' '))}</span>` : ''}</li>`;
  }).join('')}</ul>`;
}

/* Each phone number in a string like "512-238-VOTE (8683)" becomes a tel: link. */
const KEYPAD: Record<string, string> = { A: '2', B: '2', C: '2', D: '3', E: '3', F: '3', G: '4', H: '4', I: '4', J: '5', K: '5', L: '5', M: '6', N: '6', O: '6', P: '7', Q: '7', R: '7', S: '7', T: '8', U: '8', V: '8', W: '9', X: '9', Y: '9', Z: '9' };
const PHONE_RE = /(?:\+?1[-\s.]?)?\(?\d{3}\)?[-\s.]?\d{3}[-\s.]?[0-9A-Z]{4}(?:\s\(\d{4}\))?/g;
export function telHTML(phone: string | null | undefined): string {
  if (!phone) return '';
  let out = '';
  let last = 0;
  for (const m of phone.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\s\(\d{4}\)$/, '').replace(/[A-Z]/g, (c) => KEYPAD[c] || '').replace(/\D/g, '');
    out += esc(phone.slice(last, m.index)) + `<a href="tel:${digits}">${esc(m[0])}</a>`;
    last = m.index! + m[0].length;
  }
  return `<span class="phone">${out}${esc(phone.slice(last))}</span>`;
}
