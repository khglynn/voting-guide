#!/usr/bin/env node
/*
 * build-data: reads the research JSON in data/ and writes lazily loaded bundles to
 * public/data/:
 *   index.json          states, places, ZIP index (small, loaded first)
 *   state-{ST}.json     how to vote + statewide contests, measures, endorsers, endorsements
 *   place-{id}.json     local contests, measures, endorsers, endorsements, ballot order
 *
 * New places drop in: add data/places/{id}.json plus its contests/measures/endorsers/
 * endorsements files, then rerun. A file or record that fails validation is skipped and
 * listed in public/data/build-report.json. The build never fails on bad research data;
 * it fails only if nothing usable is left.
 *
 * A later election (Chicago's city election of Feb 23, 2027) keeps its own folder, data/elections/<its day>/, in this
 * folder's shape, so nothing written there can change a November bundle. This script runs itself once for each
 * (VG_ELECTION), which writes state-{ST}-{day}.json and place-{id}.json beside the others, and lists what it
 * wrote under `later` in index.json. A copy of the app from before that election reads past `later`.
 *
 * No dependencies. Node 18+.
 */
import fs from 'node:fs';
import { refuseNext, nextOf } from './next-votes.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { coverageOf } from './coverage.mjs';
import { refuseOutcome, outcomeOf } from './outcomes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LATER = process.env.VG_ELECTION || null; // this run's later election, by its day; null for the guide's own
const DATA = LATER ? path.join(ROOT, 'data', 'elections', LATER) : path.join(ROOT, 'data');
const TAG = LATER ? `-${LATER}` : '';
const OUT = path.join(ROOT, 'public', 'data');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'config.json'), 'utf8'));

// `commit` is the git commit Vercel built (it sets VERCEL_GIT_COMMIT_SHA during builds), so scripts/ship.sh
// can prove a preview or production is serving exactly the commit it expects. Local builds leave it null.
const report = { generated: new Date().toISOString(), commit: process.env.VERCEL_GIT_COMMIT_SHA || null, skippedFiles: [], skippedRecords: [], warnings: [], counts: {} };
const warn = (msg) => { report.warnings.push(msg); };
const skipRec = (file, id, why) => { report.skippedRecords.push({ file, id, why }); };

const LEVELS = ['federal', 'state', 'county', 'city', 'judicial', 'school', 'special_district'];
const M_LEVELS = ['state', 'county', 'city', 'school', 'special_district'];
const LEANS = ['left', 'lean_left', 'neutral', 'lean_right', 'right'];
const STATUSES = ['endorsed', 'no_position', 'not_found'];
const CONF = ['verified', 'sourced', 'unverified'];

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const str = (v) => (isStr(v) ? v.trim() : null);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const conf = (v) => (CONF.includes(v) ? v : 'unverified');
const safeUrl = (u) => (isStr(u) && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
// Research notes are not the candidate's words ("No statement collected", "Campaign site ... not opened
// for this guide", "Unopposed on the ballot. No positions collected."). Drop those sentences; drop the
// item if nothing else is left, so the card shows its empty state instead of a fake bullet.
const META = /(for this guide|this (guide|run|pass)\b|not (yet )?(collected|opened|read|reviewed)|\b(was|were) not (read|opened|reviewed)|positions? (were |was )?not collected|no positions collected|^unopposed on the ballot|^no (\d{4} )?(statements?|platform|own words|positions?|campaign|issue|questionnaire|published|stated|voters'? pamphlet|lacc?d platform)\b.*\b(found|located|reviewed|collected|exists?|submitted)?|^we found no|^none found|^not collected|^did not respond\b|(campaign site|website) (had|listed|has) no\b|has no campaign website|^no bio\b|answers were not captured|ballotpedia lists|no questionnaire response)/i;
const stripNotes = (t) => t.split(/(?<=[.;!?])\s+/).filter((x) => !META.test(x.trim()) && !/^see (his|her|their|the) /i.test(x.trim())).join(' ').trim();

/* ---------- optional ledger fields (Oct 19 data contract) ----------
   Every one is optional. A bad shape warns and drops that field; it never drops the record. */
const EVAL_KINDS = ['official_commission', 'bar_group', 'bar_poll', 'bar_committee'];
const VERDICTS = ['favorable', 'unfavorable', 'mixed', 'none'];
const pctOk = (v) => Number.isFinite(v) && v >= 0 && v <= 100;
const pct = (x) => (x && pctOk(x.yes_pct) ? { yes_pct: x.yes_pct, no_pct: pctOk(x.no_pct) ? x.no_pct : null, n: Number.isInteger(x.n) ? x.n : null } : null);
function evaluations(list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) { warn(`${where}: evaluations is not a list; dropped it`); return []; }
  const out = [];
  for (const e of list) {
    if (!e || !isStr(e.by) || !isStr(e.rating) || !VERDICTS.includes(e.verdict)) { warn(`${where}: an evaluation is missing by, rating or a valid verdict; dropped it`); continue; }
    const url = safeUrl(e.url);
    if (!url) { warn(`${where}: an evaluation by ${e.by} has no source URL; dropped it`); continue; }
    const sv = e.survey && typeof e.survey === 'object' ? {
      question: str(e.survey.question), attorneys: pct(e.survey.attorneys), non_attorneys: pct(e.survey.non_attorneys), judges: pct(e.survey.judges),
      report_url: safeUrl(e.survey.report_url), caution: str(e.survey.caution),
    } : null;
    out.push({
      by: e.by.trim(), by_short: str(e.by_short) || e.by.trim(),
      kind: EVAL_KINDS.includes(e.kind) ? e.kind : 'bar_group',
      rating: e.rating.trim(), verdict: e.verdict, vote: str(e.vote),
      survey: sv && (sv.attorneys || sv.non_attorneys || sv.judges) ? sv : null,
      vote_note: str(e.vote_note), survey_note: str(e.survey_note),
      noted_strength: str(e.noted_strength), noted_concern: str(e.noted_concern),
      url, verified_on: isDate(e.verified_on) ? e.verified_on : null, confidence: conf(e.confidence),
    });
  }
  return out;
}
const APPLIES = /^(ballot|section:(federal|state|judicial|county|city|school|special_district|measures)|item:\S+)$/;
/* until_address (a "which page are you on" note, hidden once an address lookup places the ballot), until_close (how to
   mark or bring the ballot, hidden once the polls close) and zips (shown only to a voter whose ZIP is listed) are optional. A bad one is dropped with a warning, which
   check-data blocks on, and the note then shows to everyone: a wrong field never hides a note. */
const ZIP5 = /^\d{5}$/;
function headsUp(list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) { warn(`${where}: heads_up is not a list; dropped it`); return []; }
  return list.filter((h) => {
    const ok = h && isStr(h.text) && isStr(h.applies_to) && APPLIES.test(h.applies_to.trim());
    if (!ok) warn(`${where}: a heads_up note has no text or a bad applies_to; dropped it`);
    return ok;
  }).map((h) => {
    const out = { text: h.text.trim(), applies_to: h.applies_to.trim(), source: safeUrl(h.source) };
    for (const k of ['until_address', 'until_close']) {
      if (h[k] == null) continue;
      if (typeof h[k] === 'boolean') { if (h[k]) out[k] = true; }
      else warn(`${where}: heads_up ${k} is not true or false; dropped the field`);
    }
    if (h.zips != null) {
      if (Array.isArray(h.zips) && h.zips.length && h.zips.every((z) => typeof z === 'string' && ZIP5.test(z))) out.zips = [...new Set(h.zips)];
      else warn(`${where}: heads_up zips is not a list of 5-digit ZIP strings; dropped the field`);
    }
    return out;
  });
}
function districtFinders(list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) { warn(`${where}: district_finders is not a list; dropped it`); return []; }
  return list.filter((d) => {
    const ok = d && isStr(d.office_match) && isStr(d.label) && safeUrl(d.url);
    if (!ok) warn(`${where}: a district finder needs office_match, label and an https URL; dropped it`);
    return ok;
  }).map((d) => ({ office_match: d.office_match.trim(), label: d.label.trim(), url: safeUrl(d.url) }));
}
/* A place's own early-voting window, when its county runs a different one from the state's
   (Florida counties choose their own days inside the state's range). plan.ts prefers it. */
function placeEarly(x, where) {
  if (x == null) return null;
  const ok = x && typeof x === 'object' && isDate(x.start) && isDate(x.end) && x.start <= x.end && safeUrl(x.source);
  if (!ok) { warn(`${where}: early_in_person needs start and end dates (start first) and an https source; dropped it`); return null; }
  return { start: x.start, end: x.end, hours_note: str(x.hours_note), ...optional({ hours_short: helpShort(x.hours_short, `${where} early_in_person.hours_short`) }), lookup_url: safeUrl(x.lookup_url), source: safeUrl(x.source), confidence: conf(x.confidence) };
}
/* A place's own where-to-vote tools, when its county runs them; plan.ts prefers them over the
   state's statewide lookups. */
function placeLookups(x, where) {
  if (x == null) return null;
  if (typeof x !== 'object') { warn(`${where}: lookups is not an object; dropped it`); return null; }
  const out = {};
  for (const k of ['early_in_person', 'election_day', 'election_day_waits', 'drop_box', 'tracking', 'results']) {
    if (x[k] == null) continue;
    const u = safeUrl(x[k]);
    if (u) out[k] = u; else warn(`${where}: lookups.${k} is not an http(s) URL; dropped it`);
  }
  return Object.keys(out).length ? out : null;
}
/* A place that spans counties (Austin: Travis, Williamson and Hays) keeps one set of where-to-vote links per
   county (Oct 28). `zips` are the place's ZIPs that lie wholly in that county, so a ZIP alone can pick the
   county; plan.ts uses the voter's county's links when it knows the county, and each county's, labeled, when
   it doesn't (two counties or more). */
function placeByCounty(list, p, where) {
  if (list == null) return null;
  if (!Array.isArray(list)) { warn(`${where}: by_county is not a list; dropped it`); return null; }
  const placeZips = new Set((p.zips || []).map(String));
  const out = [];
  for (const c of list) {
    const lookups = c && isStr(c.county) ? placeLookups(c.lookups, `${where} by_county ${c.county}`) : null;
    if (!lookups || !safeUrl(c.source)) { warn(`${where}: a by_county entry needs a county, lookups and an https source; dropped it`); continue; }
    const zips = (Array.isArray(c.zips) ? c.zips : []).map(String).filter((z) => {
      if (placeZips.has(z)) return true;
      warn(`${where}: by_county ${c.county} lists ZIP ${z}, which the place doesn't; dropped it`);
      return false;
    });
    const office = c.office && isStr(c.office.name)
      ? { name: c.office.name.trim(), url: safeUrl(c.office.url), phone: str(c.office.phone), ...officeLines(c.office, `${where} by_county ${c.county}`) } : null;
    // Its Election Day vote centers (Nov 3): a list built above, for this county in this place's state.
    let sites = null;
    if (c.sites != null) {
      const l = isStr(c.sites) ? siteLists.get(c.sites.trim()) : null;
      const ck = (x) => x.replace(/\s+county$/i, '').trim().toLowerCase();
      if (l && ck(l.county) === ck(c.county) && l.state === String(p.state || '').toUpperCase()) sites = `${c.sites.trim()}${TAG}`;
      else warn(`${where}: by_county ${c.county} sites "${c.sites}" names no usable data/sites list for that county; dropped it`);
    }
    // Who publishes its results page (Nov 3), only beside a results link.
    const results_source = lookups.results ? str(c.results_source) : null;
    out.push({ county: c.county.trim(), zips, lookups, source: safeUrl(c.source), confidence: conf(c.confidence), ...optional({ office, sites, results_source }) });
  }
  // One county is allowed: it names the county the place's own links belong to (San Marcos's are Hays's), so a
  // voter the address lookup puts in another county gets the state's links instead.
  return out.length ? out : null;
}
/* The Census county codes (5 digits, state then county) a place's voters all live in (Oct 29): a city that is
   its own county, like the City of St. Louis (29510) or Baltimore (24510), whose name the Census also gives the
   county beside it. An address the Census puts in another county is never this place's (geo.ts outsideOf). */
function placeCountyFips(list, where) {
  if (list == null) return null;
  if (!Array.isArray(list)) { warn(`${where}: county_fips is not a list; dropped it`); return null; }
  const out = list.map(String).filter((c) => {
    if (/^\d{5}$/.test(c)) return true;
    warn(`${where}: county_fips ${c} is not a 5-digit Census county code; dropped it`);
    return false;
  });
  return out.length ? out : null;
}
/* A ZIP of the place's that also reaches a town the guide doesn't cover (Oct 29: 63120 is the City of St. Louis
   and Pine Lawn, in St. Louis County), named the way the chooser says it ("Pine Lawn, in St. Louis County"). A
   ZIP listed here never opens the place by itself: the first page asks, and the outside choice opens the
   state's ballot. */
function placeZipOutside(obj, p, where) {
  if (obj == null) return null;
  if (typeof obj !== 'object' || Array.isArray(obj)) { warn(`${where}: zip_outside is not an object; dropped it`); return null; }
  const placeZips = new Set((p.zips || []).map(String));
  const out = {};
  for (const [z, name] of Object.entries(obj)) {
    if (!placeZips.has(z)) { warn(`${where}: zip_outside lists ZIP ${z}, which the place doesn't; dropped it`); continue; }
    if (!isStr(name) || name.trim().length > 80) { warn(`${where}: zip_outside ${z} needs a short name (80 characters at most); dropped it`); continue; }
    out[z] = name.trim();
  }
  return Object.keys(out).length ? out : null;
}
/* A hard look for the place's own picks that came up empty (Oct 29; Kevin: "if we can't find a bunch of sources
   and we're really looked let's say that"): the day, and the papers and groups checked, set by the run that
   looked. While none of the place's own sources has a pick, the coverage card says so instead of offering to
   look (model/coverage.ts); a local pick found later ends that by itself. */
function localPicksChecked(x, where) {
  if (x == null) return null;
  if (typeof x !== 'object' || Array.isArray(x) || !isDate(x.on)) { warn(`${where}: local_picks_checked needs an "on" date; dropped it`); return null; }
  const checked = Array.isArray(x.where) ? x.where.filter(isStr).map((w) => w.trim()) : [];
  if (!checked.length) { warn(`${where}: local_picks_checked needs "where", the papers and groups checked; dropped it`); return null; }
  return { on: x.on, where: checked };
}
/* A county's own answer to one of the state's common questions (Oct 28: Orange County's lost mail ballot,
   with its own phone line and dates), keyed by the state situation's id. plan.ts uses it when every place on
   the ballot gives the same one; the state's question and buttons stay. */
function placeSituations(list, where) {
  if (list == null) return null;
  if (!Array.isArray(list)) { warn(`${where}: situations is not a list; dropped it`); return null; }
  const out = list.filter((x) => {
    const ok = x && isStr(x.id) && (isStr(x.short) || isStr(x.answer)) && safeUrl(x.source);
    if (!ok) warn(`${where}: a place situation needs an id, a short or an answer, and an https source; dropped it`);
    return ok;
  }).map((x) => ({
    id: x.id.trim(),
    ...optional({ short: helpShort(x.short, `${where} situation ${x.id}`), answer: str(x.answer) }),
    // null is a choice: the county's answer stands alone, without the state's steps
    ...(x.steps === null ? { steps: null } : Array.isArray(x.steps) ? { steps: x.steps.filter(isStr).map((s) => s.trim()) } : {}),
    source: safeUrl(x.source), confidence: conf(x.confidence),
  }));
  return out.length ? out : null;
}
/* A county's own mail-ballot facts, where they differ from the state's (Oct 29, after the audit of the newest
   places): the City of St. Louis takes ballots back only at its own Board, not at St. Louis County's office in the
   state's list, and Orange County's replacement deadline is on its own page, not LA County's. plan.ts uses them when
   every place on the ballot gives the same ones. */
function placeMail(x, where) {
  if (x == null) return null;
  const rq = x && x.request_deadline;
  const rqOk = rq == null || (typeof rq === 'object' && (rq.date == null || isDate(rq.date)) && isStr(rq.rule) && safeUrl(rq.source));
  const opts = x && x.return_options;
  const optsOk = opts == null || (Array.isArray(opts) && opts.length && opts.every(isStr));
  if (!x || typeof x !== 'object' || !rqOk || !optsOk || (rq == null && opts == null) || !safeUrl(x.source)) {
    warn(`${where}: mail_ballot needs a request_deadline (a date or null, a rule, an https source) or return_options (a list of strings), and an https source; dropped it`);
    return null;
  }
  return {
    ...optional({ request_deadline: rq ? { date: rq.date || null, rule: rq.rule.trim(), source: safeUrl(rq.source) } : null, return_options: opts ? opts.map((o) => o.trim()) : null }),
    source: safeUrl(x.source), confidence: conf(x.confidence),
  };
}
/* A county's own Election Day opening time, a plain time ("7:00 AM"), where the state's is not one (Tennessee's
   counties each set their own). */
function placeElectionDay(x, where) {
  if (x == null) return null;
  if (!x || typeof x !== 'object' || !/^\d{1,2}:\d{2} [AP]M$/.test(String(x.polls_open || '').trim()) || !safeUrl(x.source)) {
    warn(`${where}: election_day needs polls_open as a plain time ("7:00 AM") and an https source; dropped it`);
    return null;
  }
  return { polls_open: x.polls_open.trim(), source: safeUrl(x.source), confidence: conf(x.confidence) };
}
/* The election office's phone lines, labeled ("Vote-by-mail line"), and its hours (Oct 28). */
function officeLines(o, where) {
  if (!o) return {};
  const lines = (Array.isArray(o.lines) ? o.lines : []).filter((l) => {
    const ok = l && isStr(l.label) && isStr(l.phone);
    if (!ok) warn(`${where}: an office line needs a label and a phone; dropped it`);
    return ok;
  }).map((l) => ({ label: l.label.trim(), phone: l.phone.trim(), ...optional({ hours: str(l.hours) }) }));
  return optional({ phone_label: str(o.phone_label), lines, hours: str(o.hours), source: safeUrl(o.source) });
}
const optional =(o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));
/* Common questions as quick answers (Oct 20). Each situation may carry `short` (one plain line)
   and `actions` (up to 2 official links, {label, url}); each gotcha may be {text, short} instead
   of plain text. The bundle keeps `gotchas` as plain text and puts the short lines beside it in
   `gotcha_shorts`, in the same order. scripts/check-data.mjs holds the word limits and checks
   that every action URL comes from the state file. */
function helpShort(v, where) {
  if (v == null) return null;
  if (!isStr(v) || /\n/.test(v) || v.trim().length > 200) { warn(`${where}: short is not one plain line; dropped it`); return null; }
  return v.trim();
}
function helpActions(list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) { warn(`${where}: actions is not a list; dropped it`); return []; }
  const out = [];
  for (const a of list) {
    if (!a || !isStr(a.label) || !safeUrl(a.url)) { warn(`${where}: an action needs a label and an http(s) URL; dropped it`); continue; }
    if (out.length === 2) { warn(`${where}: more than 2 actions; dropped the rest`); break; }
    out.push({ label: a.label.trim(), url: safeUrl(a.url) });
  }
  return out;
}
/* Dated text (Oct 28): text that changes on its own date, so a passed deadline can't stay written as a step to
   take. Each entry names a slot by its path in the source file ("situations.no_mail_ballot_or_lost.short",
   "gotchas.5.text", "notes", "county_election_office.hours"), the day it takes effect (`from`, the voter's local
   date) and the text from then on. The app shows the latest entry whose day has come (plan.applyDated). A path
   that names no text in the file is dropped with a warning, so a typo can't quietly do nothing. */
function srcPath(o, path) {
  let cur = o;
  const seg = path.split('.');
  for (let i = 0; i < seg.length; i++) {
    if (cur == null) return undefined;
    const k = seg[i];
    if (k === 'situations' && Array.isArray(cur.situations)) { cur = cur.situations.find((x) => x && x.id === seg[i + 1]); i++; continue; }
    cur = Array.isArray(cur) && /^\d+$/.test(k) ? cur[+k] : cur[k];
  }
  return cur;
}
/* A link can change on its date too (Oct 30: Maryland's request button, Florida's and Illinois's early voting
   buttons, Georgia's drop box links). A path to a link (its last part `url` or `..._url`, or a `lookups` entry)
   takes an http(s) URL, or "" for no link from that day (Georgia's drop boxes close with early voting); a help
   button's `url` always takes a URL, and check-data holds it to the URLs its state file already has. */
const LINK_PATH = /(?:^|\.)(?:url|[a-z_]+_url)$|(?:^|\.)lookups\.[a-z_]+$/;
const datedTextOk = (path, t) => (!LINK_PATH.test(path) ? isStr(t) : t === '' ? !/\.actions\.\d+\.url$/.test(path) : !!safeUrl(t));
function datedList(list, src, where) {
  if (list == null) return null;
  if (!Array.isArray(list)) { warn(`${where}: dated is not a list; dropped it`); return null; }
  const out = [];
  for (const x of list) {
    if (!(x && isStr(x.path) && isDate(x.from) && typeof x.text === 'string' && datedTextOk(x.path.trim(), x.text))) { warn(`${where}: a dated entry needs a path, a from date and text (for a link, a URL or "" for none); dropped it`); continue; }
    if (typeof srcPath(src, x.path.trim()) !== 'string') { warn(`${where}: dated path ${x.path} names no text in the file; dropped it`); continue; }
    out.push({ path: x.path.trim(), from: x.from, text: x.text.trim() });
  }
  return out.length ? out : null;
}
/* A state's gotchas become two lists in the bundle (gotchas, gotcha_shorts), and one without text is dropped:
   its dated paths follow ("gotchas.5.short" in the file is "gotcha_shorts.4" when an earlier one was dropped). */
function datedGotchas(dated, srcGotchas) {
  if (!dated) return null;
  const at = [];
  let n = 0;
  for (const g of srcGotchas || []) at.push(isStr(g) || (g && typeof g === 'object' && isStr(g.text)) ? n++ : -1);
  return dated.map((d) => {
    const m = d.path.match(/^gotchas\.(\d+)(?:\.(text|short))?$/);
    if (!m) return d;
    const i = at[+m[1]];
    return i < 0 ? null : { ...d, path: m[2] === 'short' ? `gotcha_shorts.${i}` : `gotchas.${i}` };
  }).filter(Boolean);
}
function stateHelp(s, f) {
  if (Array.isArray(s.situations)) {
    s.situations = s.situations.map((x) => {
      if (!x || typeof x !== 'object') return x;
      const { short, actions, ...rest } = x;
      const where = `${f} situation ${x.id}`;
      return { ...rest, ...optional({ short: helpShort(short, where), actions: helpActions(actions, where) }) };
    });
  }
  if (Array.isArray(s.gotchas)) {
    const texts = [];
    const shorts = [];
    for (const g of s.gotchas) {
      if (isStr(g)) { texts.push(g); shorts.push(null); }
      else if (g && typeof g === 'object' && isStr(g.text)) { texts.push(g.text.trim()); shorts.push(helpShort(g.short, `${f} gotcha ${texts.length}`)); }
      else warn(`${f}: a gotcha has no text; dropped it`);
    }
    s.gotchas = texts;
    if (shorts.some(Boolean)) s.gotcha_shorts = shorts;
  }
  const reg = s.registration;
  for (const k of ['register_url', 'register_url_source']) {
    if (reg[k] == null) continue;
    const u = safeUrl(reg[k]);
    if (u) reg[k] = u; else { warn(`${f}: registration.${k} is not an http(s) URL; dropped it`); delete reg[k]; }
  }
  if (s.sample_ballot_url != null) {
    const u = safeUrl(s.sample_ballot_url);
    if (u) s.sample_ballot_url = u; else { warn(`${f}: sample_ballot_url is not an http(s) URL; dropped it`); delete s.sample_ballot_url; }
  }
  // The state's official results page and who publishes it (Nov 3), shown once its polls close.
  if (s.results_url != null) {
    const u = safeUrl(s.results_url);
    if (u) s.results_url = u; else { warn(`${f}: results_url is not an http(s) URL; dropped it`); delete s.results_url; }
  }
  if (s.results_source != null) {
    const n = s.results_url ? str(s.results_source) : null;
    if (n) s.results_source = n; else { if (s.results_url) warn(`${f}: results_source is not text; dropped it`); delete s.results_source; }
  }
}
function ownWordsChecked(x, where) {
  if (x == null) return null;
  if (typeof x !== 'object' || !isDate(x.on)) { warn(`${where}: own_words_checked needs an "on" date; dropped it`); return null; }
  return { on: x.on, where: Array.isArray(x.where) ? x.where.filter(isStr).map((w) => w.trim()) : [] };
}

/* ---------- file loading ---------- */
function listJson(dir) {
  const p = path.join(DATA, dir);
  if (!fs.existsSync(p)) return [];
  return fs.readdirSync(p).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f));
}
function readJson(rel, arrayKeys = []) {
  const full = path.join(DATA, rel);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(full, 'utf8')); }
  catch (e) { report.skippedFiles.push({ file: rel, why: `not valid JSON: ${e.message.slice(0, 120)}` }); return null; }
  if (Array.isArray(raw) || arrayKeys.length === 0) return raw;
  for (const k of arrayKeys) if (raw && Array.isArray(raw[k])) return raw[k];
  if (raw && typeof raw === 'object' && raw.id) return [raw];
  report.skippedFiles.push({ file: rel, why: 'expected an array of records' });
  return null;
}
const mtime = (rel) => { try { return fs.statSync(path.join(DATA, rel)).mtimeMs; } catch { return 0; } };

/* ---------- normalizers ---------- */
function partyList(p) {
  if (!isStr(p)) return [];
  return p.split(/\s*,\s*|\s*\/\s*/).map((x) => x.trim()).filter(Boolean)
    .map((x) => (/^democrat(ic)?$/i.test(x) ? 'Democratic' : /^republican$/i.test(x) ? 'Republican' : x));
}
/* A ticket for two offices ("Wes Moore and Aruna Miller", "Phil Weiser / Lesley Dahlkemper") goes by the first name on it. */
const fullCand = (name) => name.split(/ \/ | and /)[0].replace(/\s*\(.*?\)\s*/g, ' ').trim();
function shortCand(name) {
  const first = fullCand(name);
  const parts = first.replace(/,/g, '').split(/\s+/).filter((p) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(p));
  if (!parts.length) return first;
  // "Van Duyne", "De La Cruz", "St. Martin": the small words in front belong to the surname, never a first name's.
  let i = parts.length - 1;
  while (i > 1 && /^(van|von|der|den|de|del|della|di|du|la|las|le|lo|los|san|st\.?)$/i.test(parts[i - 1])) i--;
  return parts.slice(i).join(' ');
}
/* The last word of the name, unless the data gives `short` for a two-word surname (Tonia Reyes Uranga is
   "Reyes Uranga", not "Uranga"). It must be words from the name itself, or the last word stands. */
function candShort(k, where) {
  const auto = shortCand(k.name.trim());
  if (k.short == null) return auto;
  const s = isStr(k.short) ? k.short.trim().replace(/\s+/g, ' ') : '';
  if (s && ` ${fullCand(k.name).replace(/,/g, '')} `.includes(` ${s} `)) return s;
  warn(`${where}: short "${k.short}" isn't words from the name; used "${auto}"`);
  return auto;
}
/* Who filed for a race and is off its ballot, by the election office's own list: `why` is "removed" (the office took
   the name off) or "withdrawn" (they did). A name still running can't be here too. */
const OFF_WHY = ['removed', 'withdrawn'];
function offBallot(c, cands, file) {
  if (c.off_ballot == null) return null;
  if (!Array.isArray(c.off_ballot)) { warn(`${file}: ${c.id} off_ballot is not a list; dropped it`); return null; }
  return c.off_ballot.filter((x) => {
    const ok = x && isStr(x.name) && OFF_WHY.includes(x.why) && !cands.some((k) => k.name === x.name.trim());
    if (!ok) warn(`${file}: ${c.id} off_ballot needs a name that isn't running and why (removed or withdrawn); dropped it`);
    return ok;
  }).map((x) => ({ name: x.name.trim(), why: x.why }));
}
/* The districts, and the precincts inside them, a question is asked in: [{ district: "Ward 5", precincts: ["05014"] }],
   no precincts for the whole district. The district is a race's own on the same ballot (ballot.ts askedHere). */
function onlyIn(m, file) {
  if (m.only_in == null) return null;
  const ok = Array.isArray(m.only_in) && m.only_in.length && m.only_in.every((x) => x && isStr(x.district) && (x.precincts == null || (Array.isArray(x.precincts) && x.precincts.length && x.precincts.every(isStr))));
  if (!ok) { skipRec(file, m.id, 'only_in must list districts, each with an optional list of precincts'); return null; }
  return m.only_in.map((x) => ({ district: x.district.trim(), ...(x.precincts ? { precincts: x.precincts.map((p) => p.trim()) } : {}) }));
}
function normContest(c, file) {
  if (!c || !isStr(c.id)) return skipRec(file, c && c.id, 'contest missing id');
  if (!isStr(c.state)) return skipRec(file, c.id, 'contest missing state');
  if (!LEVELS.includes(c.level)) return skipRec(file, c.id, `contest has unknown level "${c.level}"`);
  if (!isStr(c.office)) return skipRec(file, c.id, 'contest missing office');
  if (!Array.isArray(c.candidates)) return skipRec(file, c.id, 'contest candidates is not a list');
  const cands = [];
  for (const k of c.candidates) {
    if (!k || !isStr(k.name)) { warn(`${file}: ${c.id} has a candidate with no name; dropped it`); continue; }
    cands.push({
      name: k.name.trim(),
      short: candShort(k, `${file}: ${c.id} / ${k.name.trim()}`),
      party: str(k.party),
      parties: partyList(k.party),
      incumbent: !!k.incumbent,
      website: safeUrl(k.website),
      website_confidence: conf(k.website_confidence),
      ...(k.challenged === true ? { challenged: true } : {}),
      background: str(k.background),
      // Research notes like "No statement collected yet" are not the candidate's words: drop them so
      // the card shows its empty state instead of a fake bullet under "In their own words".
      own_words: (Array.isArray(k.own_words) ? k.own_words : []).filter((o) => o && isStr(o.text))
        // source_label names a source whose link says nothing about it (a voter guide's PDF on Google Drive).
        .map((o) => ({ text: o.is_quote === true ? o.text.trim() : stripNotes(o.text.trim()), is_quote: !!o.is_quote, source: safeUrl(o.source), ...optional({ source_label: helpShort(o.source_label, `${file}: ${c.id} own_words.source_label`) }) }))
        .filter((o) => o.text.length > 0),
      lwv_status: str(k.lwv_status),
      lwv_url: safeUrl(k.lwv_url),
      // Optional fields are written only when present, so 3,000 candidates don't each carry empty keys.
      ...optional({
        own_words_status: k.own_words_status === 'none_found' ? 'none_found' : null,
        own_words_checked: ownWordsChecked(k.own_words_checked, `${file}: ${c.id}`),
        evaluations: evaluations(k.evaluations, `${file}: ${c.id} / ${k.name}`),
      }),
    });
  }
  // Two candidates with one last name (Kyle and Kristen Hawkins, Texas Supreme Court Place 7) would both
  // read "Hawkins" in the pick, the table head and the screen-reader text: those two get their full names.
  const shorts = cands.map((k) => k.short);
  for (const k of cands) if (shorts.filter((s) => s === k.short).length > 1) k.short = fullCand(k.name);
  const scope = str(c.scope_plain) || '';
  const voteFor = Number.isInteger(c.vote_for) && c.vote_for > 0 ? c.vote_for : 1;
  // Ranked choice only when the research says so, with the ballot's own "rank up to" number.
  const rcv = c.ranked_choice === true && !c.is_retention;
  let rankUpTo = null;
  if (rcv) {
    rankUpTo = Number.isInteger(c.rank_up_to) && c.rank_up_to >= 2 ? c.rank_up_to : null;
    if (!rankUpTo) { rankUpTo = Math.max(2, cands.length); warn(`${file}: ${c.id} is ranked choice with no usable rank_up_to; using ${rankUpTo}`); }
  }
  return {
    kind: 'contest',
    id: c.id.trim(),
    state: c.state.trim().toUpperCase(),
    level: c.level,
    office: c.office.trim(),
    district: str(c.district),
    scope_plain: scope,
    every: /^every\b/i.test(scope),
    office_explainer: str(c.office_explainer),
    why_it_matters: str(c.why_it_matters),
    vote_for: voteFor,
    ranked_choice: rcv,
    rank_up_to: rankUpTo,
    winners: Number.isInteger(c.winners) && c.winners > 0 ? c.winners : voteFor,
    rcv_how: rcv ? str(c.rcv_how) : null,
    rcv_url: rcv ? safeUrl(c.rcv_url) : null,
    incumbent: str(c.incumbent),
    open_seat: typeof c.open_seat === 'boolean' ? c.open_seat : null,
    term_years: typeof c.term_years === 'number' ? c.term_years : null,
    is_retention: !!c.is_retention,
    ...optional({ seat_label: str(c.seat_label), off_ballot: offBallot(c, cands, file) }),
    candidates: cands,
    sources: (Array.isArray(c.sources) ? c.sources : []).filter((s) => s && safeUrl(s.url)).map((s) => ({ name: str(s.name) || 'Source', url: safeUrl(s.url) })),
    confidence: conf(c.confidence),
  };
}
function normMeasure(m, file) {
  if (!m || !isStr(m.id)) return skipRec(file, m && m.id, 'measure missing id');
  if (!isStr(m.state)) return skipRec(file, m.id, 'measure missing state');
  if (!isStr(m.number)) return skipRec(file, m.id, 'measure missing number');
  if (!isStr(m.yes_means) || !isStr(m.no_means)) warn(`${file}: ${m.id} is missing yes_means or no_means`);
  const cas = (x) => (x && isStr(x.text) ? { text: x.text.trim(), source: safeUrl(x.source) } : null);
  return {
    kind: 'measure',
    id: m.id.trim(),
    state: m.state.trim().toUpperCase(),
    level: M_LEVELS.includes(m.level) ? m.level : 'state',
    jurisdiction: str(m.jurisdiction) || m.state,
    ...optional({ only_in: onlyIn(m, file) }),
    number: m.number.trim(),
    official_title: str(m.official_title),
    short_title: str(m.short_title),
    plain_summary: str(m.plain_summary),
    yes_means: str(m.yes_means),
    no_means: str(m.no_means),
    current_law: str(m.current_law),
    fiscal_impact: str(m.fiscal_impact),
    pass_threshold: str(m.pass_threshold),
    referred_by: str(m.referred_by),
    confusing_wording_note: str(m.confusing_wording_note),
    supporters_case: cas(m.supporters_case),
    opponents_case: cas(m.opponents_case),
    official_text_url: safeUrl(m.official_text_url),
    official_guide_url: safeUrl(m.official_guide_url),
    explainers: (Array.isArray(m.explainers) ? m.explainers : [])
      .filter((e) => e && isStr(e.source) && safeUrl(e.url))
      .slice(0, 3)
      .map((e) => ({ source: str(e.source), title: str(e.title), url: safeUrl(e.url) })),
    confidence: conf(m.confidence),
    links: [],
  };
}
function validState(s, file) {
  const need = [
    [isStr(s && s.state), 'state'],
    [isDate(s && s.election_date), 'election_date'],
    [s && s.official_site && safeUrl(s.official_site.url), 'official_site.url'],
    [s && s.registration && Array.isArray(s.registration.deadlines), 'registration.deadlines'],
    [s && s.mail_ballot && s.mail_ballot.return_deadline && isDate(s.mail_ballot.return_deadline.date), 'mail_ballot.return_deadline.date'],
    [s && s.election_day && isStr(s.election_day.polls_close), 'election_day.polls_close'],
    [s && s.in_the_booth, 'in_the_booth'],
  ];
  const miss = need.filter((n) => !n[0]).map((n) => n[1]);
  if (miss.length) { report.skippedFiles.push({ file, why: `state file missing ${miss.join(', ')}` }); return false; }
  return true;
}
function validPlace(p, file) {
  const miss = [];
  if (!isStr(p && p.id)) miss.push('id');
  if (!isStr(p && p.label)) miss.push('label');
  if (!isStr(p && p.state)) miss.push('state');
  if (!Array.isArray(p && p.zips)) miss.push('zips');
  if (!Array.isArray(p && p.contest_ids) && !Array.isArray(p && p.measure_ids)) miss.push('contest_ids');
  if (miss.length) { report.skippedFiles.push({ file, why: `place file missing ${miss.join(', ')}` }); return false; }
  return true;
}
function shortEndorser(name) {
  let s = name.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim().replace(/^The\s+/, '').replace(/\s+editorial boards?$/i, '')
    .replace(/\s+endorsements?$/i, '').replace(/League of Women Voters( of)?( the)?/i, 'LWV').trim();
  if (s.includes(' / ')) s = s.split(' / ')[0].trim();
  // No length cut: a cut chopped 98 names mid-phrase (four Planned Parenthood groups all read
  // "Planned Parenthood..."). The views wrap long names; the verdict column uses a shorter tag.
  return s.replace(/[,;:]$/, '');
}

/* ---------- load everything ---------- */
const contests = new Map();
const measures = new Map();
const statewideFileIds = new Map(); // ST -> Set(ids) from {st}-statewide files
const itemFile = new Map();

function addItem(map, item, file) {
  if (!item) return;
  if (map.has(item.id)) {
    const prev = itemFile.get(item.id);
    // A statewide file wins over a local one for the same id.
    if (/-statewide/.test(prev)) { warn(`${item.id} appears in ${prev} and ${file}; kept ${prev}`); return; }
    warn(`${item.id} appears in ${prev} and ${file}; kept ${file}`);
  }
  map.set(item.id, item);
  itemFile.set(item.id, file);
  const m = path.basename(file).match(/^([a-z]{2})-statewide/i);
  if (m) {
    const st = m[1].toUpperCase();
    if (!statewideFileIds.has(st)) statewideFileIds.set(st, new Set());
    statewideFileIds.get(st).add(item.id);
  }
}
for (const f of listJson('contests')) {
  const arr = readJson(f, ['contests']);
  if (!arr) continue;
  for (const c of arr) addItem(contests, normContest(c, f), f);
}
for (const f of listJson('measures')) {
  const arr = readJson(f, ['measures']);
  if (!arr) continue;
  for (const m of arr) addItem(measures, normMeasure(m, f), f);
}
const item = (id) => contests.get(id) || measures.get(id);

const states = new Map();
for (const f of listJson('states')) {
  const s = readJson(f);
  if (!s || !validState(s, f)) continue;
  s.state = s.state.toUpperCase();
  s.heads_up = headsUp(s.heads_up, f);
  const dated = datedGotchas(datedList(s.dated, s, f), s.gotchas);
  stateHelp(s, f);
  // The last day any county may still vote early, where the state's window is a minimum (Florida's Nov 1):
  // after the window's end and before Election Day, or nothing.
  const ep = s.early_in_person;
  if (ep && ep.latest_end != null && !(isDate(ep.latest_end) && ep.counties_vary === 'minimum' && isDate(ep.end) && ep.end < ep.latest_end && ep.latest_end < s.election_date)) {
    warn(`${f}: early_in_person.latest_end needs counties_vary "minimum" and a date after end and before Election Day; dropped it`);
    ep.latest_end = null;
  }
  if (dated && dated.length) s.dated = dated; else delete s.dated;
  if (s.judicial_review != null) {
    const jr = s.judicial_review;
    const ok = jr && typeof jr === 'object' && ['what_the_rating_means', 'who_reviews', 'how_judges_get_here'].some((k) => isStr(jr[k]));
    if (!ok) { warn(`${f}: judicial_review has none of what_the_rating_means, who_reviews, how_judges_get_here; dropped it`); s.judicial_review = null; }
    else {
      const keep = {};
      for (const k of ['how_judges_get_here', 'who_reviews', 'what_the_rating_means', 'what_it_doesnt_mean', 'to_keep_a_judge', 'history']) keep[k] = str(jr[k]);
      keep.read_one = jr.read_one && isStr(jr.read_one.label) && safeUrl(jr.read_one.url) ? { label: jr.read_one.label.trim(), url: safeUrl(jr.read_one.url) } : null;
      keep.sources = (Array.isArray(jr.sources) ? jr.sources : []).filter((x) => x && isStr(x.name) && safeUrl(x.url)).map((x) => ({ name: x.name.trim(), url: safeUrl(x.url) }));
      s.judicial_review = keep;
    }
  }
  states.set(s.state, s);
}

/* ---------- Election Day vote centers (Nov 3) ----------
   data/sites/{id}.json: one county's official list of today's Election Day vote centers, each with its point, for
   the plan's "Closest to your address" after an address lookup (src/model/sites.ts). A place's by_county entry
   names its county's list (`sites`). Checked here: the shape, the election date (the state's), every site's name,
   address and point (inside the state's box), and names that aren't shouting or carry an em dash. A file that
   fails is skipped (check-data blocks on that). Written to public/data/sites-{id}.json (sites-{id}-{day}.json for a
   later election's), sorted by name, fetched only when the block would show. */
const STATE_BOX = { TX: { lat: [25.8, 36.6], lng: [-106.7, -93.5] } };
const SITE_FIELDS = ['county', 'state', 'election_date', 'list_source', 'coords_source', 'fetched', 'count_official', 'sites'];
const siteLists = new Map(); // id -> the published list
// A name in capitals ("AUSTIN CITY HALL") shouts; an acronym inside a name ("Del Valle ISD") doesn't.
const shouts = (t) => !/[a-z]/.test(t) && /[A-Z]{2,}[^A-Z]*[A-Z]{2,}|[A-Z]{5,}/.test(t);
function checkSites(id, j) {
  if (!/^[a-z0-9-]+$/.test(id)) return 'the file name must be lowercase letters, digits and dashes';
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 'not an object';
  const miss = SITE_FIELDS.filter((k) => j[k] == null);
  if (miss.length) return `missing ${miss.join(', ')}`;
  if (!isStr(j.county)) return 'county must be text';
  const st = isStr(j.state) ? j.state.trim().toUpperCase() : '';
  const s = states.get(st);
  if (!s) return `state "${j.state}" has no data/states file`;
  if (j.election_date !== s.election_date) return `election_date ${j.election_date} is not ${st}'s election date (${s.election_date})`;
  if (!safeUrl(j.list_source) || !safeUrl(j.coords_source)) return 'list_source and coords_source must be http(s) URLs';
  if (!isStr(j.fetched) || !Number.isFinite(Date.parse(j.fetched))) return `fetched "${j.fetched}" is not a date and time`;
  if (!Number.isInteger(j.count_official) || j.count_official < 1) return 'count_official must be a whole number of sites';
  if (!Array.isArray(j.sites) || !j.sites.length) return 'sites must list at least one site';
  const box = STATE_BOX[st];
  if (!box) return `no bounding box for ${st} (STATE_BOX in build-data.mjs)`;
  for (const [i, x] of j.sites.entries()) {
    const at = `site ${i + 1}${x && isStr(x.name) ? ` (${x.name.trim()})` : ''}`;
    if (!x || !isStr(x.name) || !isStr(x.address)) return `${at} needs a name and an address`;
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    if (!num(x.lat) || !num(x.lng) || x.lat < box.lat[0] || x.lat > box.lat[1] || x.lng < box.lng[0] || x.lng > box.lng[1]) return `${at}: ${x.lat},${x.lng} is not a point in ${st}`;
    if (shouts(x.name)) return `${at}: the name is in capitals; write it in title case`;
    if (/[\u2014]/.test(`${x.name} ${x.address}`)) return `${at}: an em dash in the name or address`;
  }
  return null;
}
for (const f of listJson('sites')) {
  const id = path.basename(f, '.json');
  const j = readJson(f);
  if (!j) continue;
  const why = checkSites(id, j);
  if (why) { report.skippedFiles.push({ file: f, why: `Election Day sites: ${why}` }); continue; }
  const round = (v) => Math.round(v * 1e6) / 1e6;
  const sites = j.sites.map((x) => ({ name: x.name.trim(), address: x.address.trim(), lat: round(x.lat), lng: round(x.lng) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  siteLists.set(id, {
    county: j.county.trim(), state: j.state.trim().toUpperCase(), election_date: j.election_date,
    list_source: safeUrl(j.list_source), coords_source: safeUrl(j.coords_source), fetched: j.fetched, count_official: j.count_official, sites,
  });
}
/* A state's own lists (election_day.sites, county to list id), for a ballot no place names one on: a statewide-only
   ballot in a county that has one (Georgetown, Kyle), keyed on the Census's county name ("Williamson"). Each entry
   must name a list built above for that county in this state; anything else is dropped with a warning. */
const siteCounty = (x) => x.replace(/\s+county$/i, '').trim().toLowerCase();
for (const [st, s] of states) {
  const m = s.election_day && s.election_day.sites;
  if (m == null) continue;
  const keep = {};
  if (typeof m !== 'object' || Array.isArray(m)) warn(`data/states/${st}.json: election_day.sites must map a county to a data/sites list; dropped it`);
  else for (const [county, id] of Object.entries(m)) {
    const l = isStr(id) ? siteLists.get(id.trim()) : null;
    if (isStr(county) && l && siteCounty(l.county) === siteCounty(county) && l.state === st) keep[county.replace(/\s+county$/i, '').trim()] = `${id.trim()}${TAG}`;
    else warn(`data/states/${st}.json: election_day.sites ${county} "${id}" names no usable data/sites list for that county; dropped it`);
  }
  if (Object.keys(keep).length) s.election_day.sites = keep; else delete s.election_day.sites;
}

const places = new Map();
for (const f of listJson('places')) {
  const p = readJson(f);
  if (!p || !validPlace(p, f)) continue;
  const st = p.state.toUpperCase();
  if (!states.has(st)) { report.skippedFiles.push({ file: f, why: `no data/states/${st}.json, so this place can't show a plan` }); continue; }
  // A later election's place is its November place's id and the day, so saved picks and links never mix the two.
  if (LATER && !(p.id === `${p.of}${TAG}` && states.get(st).election_date === LATER)) { report.skippedFiles.push({ file: f, why: `needs "of" (the place it is the later ballot of), the id "<of>${TAG}" and a state file for ${LATER}` }); continue; }
  const ids = [...(p.contest_ids || []), ...(p.measure_ids || [])];
  const known = [];
  for (const id of ids) {
    if (item(id)) { if (!known.includes(id)) known.push(id); }
    else warn(`${f}: lists ${id}, which no contests or measures file defines; dropped it`);
  }
  places.set(p.id, {
    id: p.id, label: p.label.trim(), state: st,
    ...(LATER ? { election: LATER, of: p.of, ...optional({ election_name: str(p.election_name) }) } : {}),
    counties: Array.isArray(p.counties) ? p.counties.filter(isStr) : [],
    county_election_office: p.county_election_office && isStr(p.county_election_office.name) ? {
      name: p.county_election_office.name, url: safeUrl(p.county_election_office.url), phone: str(p.county_election_office.phone),
      ...officeLines(p.county_election_office, f),
    } : null,
    sample_ballot_url: safeUrl(p.sample_ballot_url),
    zips: p.zips.map(String).filter((z) => /^\d{5}$/.test(z)),
    zip_caveats: str(p.zip_caveats),
    notes: str(p.notes),
    county_label: str(p.county_label),
    district_finders: districtFinders(p.district_finders, f),
    heads_up: headsUp(p.heads_up, f),
    ...optional({ early_in_person: placeEarly(p.early_in_person, f), lookups: placeLookups(p.lookups, f), by_county: placeByCounty(p.by_county, p, f), situations: placeSituations(p.situations, f),
      results_source: p.lookups && safeUrl(p.lookups.results) ? str(p.results_source) : null,
      mail_ballot: placeMail(p.mail_ballot, f), election_day: placeElectionDay(p.election_day, f),
      county_fips: placeCountyFips(p.county_fips, f), census_place: str(p.census_place), zip_outside: placeZipOutside(p.zip_outside, p, f),
      local_picks_checked: localPicksChecked(p.local_picks_checked, f),
      // the official pages behind the place's own facts (its notes, office lines and answers), for the record
      sources: (Array.isArray(p.sources) ? p.sources : []).filter((x) => x && isStr(x.name) && safeUrl(x.url)).map((x) => ({ name: x.name.trim(), url: safeUrl(x.url) })),
      dated: datedList(p.dated, p, f) }),
    order: known,
    file: f,
  });
}

/* ---------- district maps ----------
   data/maps/{area}/{kind}.topojson, the boundaries (written by scripts/maps/pull.mjs), and
   {kind}.json, its record: source, dates, the places whose ballots read it, and what it settles.
   A map that fails a check here is skipped and reported like any other file; the app never asks
   for one that isn't listed. Each place bundle lists its maps (`maps`), and the boundaries are
   copied to public/data/map-{area}-{kind}.topo.json (a .json name, so the host compresses it; a later election's
   to map-{day}-{area}-{kind}, since one city's wards can carry different lines or precincts at each vote),
   fetched only after an address lookup on that ballot. In no folder of its own, like everything in public/data: when a
   file fails to load, Kevin's own count (src/stats.ts) hears how many folders deep it was, and Chicago's alone were four. */
const MAP_FIELDS = ['kind', 'name', 'title', 'places', 'source_url', 'source_org', 'fetched', 'settles', 'features'];
const placeMaps = new Map(); // place id -> [bundle entries]
const mapCopies = []; // [source path, published path]
const okRegex = (s) => { try { new RegExp(s, 'i'); return true; } catch { return false; } };
function checkMap(area, kind, meta, topo) {
  const miss = MAP_FIELDS.filter((k) => meta[k] == null);
  if (miss.length) return `missing ${miss.join(', ')}`;
  if (meta.kind !== kind) return `kind is "${meta.kind}" in a file named ${kind}`;
  if (!/^[a-z0-9-]+$/.test(kind) || !/^[a-z0-9-]+$/.test(area)) return 'area and kind must be lowercase letters, digits and dashes';
  if (!isStr(meta.name) || !isStr(meta.title) || !isStr(meta.source_org)) return 'name, title and source_org must be text';
  if (!safeUrl(meta.source_url)) return 'source_url is not an http(s) URL';
  if (!isDate(meta.fetched)) return `fetched "${meta.fetched}" is not a YYYY-MM-DD date`;
  if (meta.layer_dated != null && !isDate(meta.layer_dated)) return `layer_dated "${meta.layer_dated}" is not a YYYY-MM-DD date`;
  if (!Array.isArray(meta.places) || !meta.places.length || !meta.places.every(isStr)) return 'places must list at least one place id';
  if (!Array.isArray(meta.settles)) return 'settles must be a list of rules';
  if (!meta.settles.length && !isStr(meta.shows)) return 'settles nothing and shows nothing';
  for (const r of meta.settles) {
    if (!r || !isStr(r.office) || !okRegex(r.office)) return `a rule's office is not a usable regex: ${JSON.stringify(r)}`;
    if (r.scope != null && (!isStr(r.scope) || !okRegex(r.scope))) return `a rule's scope is not a usable regex: ${JSON.stringify(r)}`;
    if (!isStr(r.district) || !/\{\w+\}/.test(r.district)) return `a rule's district names no property to fill in: ${JSON.stringify(r)}`;
  }
  if (meta.shows != null && !isStr(meta.shows)) return 'shows must be text';
  if (meta.asks != null && !(isStr(meta.asks.district) && isStr(meta.asks.precinct))) return 'asks must name a district and a precinct';
  // The boundaries: one TopoJSON object named for the kind, one polygon per feature, each with a
  // label and every property a rule or the shows line fills in.
  if (!topo || topo.type !== 'Topology' || !Array.isArray(topo.arcs) || !topo.objects || !topo.objects[kind]) return `the .topojson has no "${kind}" object`;
  const geoms = topo.objects[kind].geometries || [];
  if (geoms.length !== meta.features) return `the record says ${meta.features} features, the map has ${geoms.length}`;
  const want = new Set(['label', ...[...meta.settles.map((r) => r.district), meta.shows || '', ...Object.values(meta.asks || {})].flatMap((t) => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))]);
  for (const g of geoms) {
    if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') return `a feature is a ${g.type}, not a polygon`;
    const p = g.properties || {};
    const gone = [...want].filter((k) => p[k] == null || String(p[k]).trim() === '');
    if (gone.length) return `feature ${p.label ?? '(no label)'} has no ${gone.join(', ')}`;
  }
  return null;
}
const MAPS_DIR = path.join(DATA, 'maps');
if (fs.existsSync(MAPS_DIR)) {
  for (const area of fs.readdirSync(MAPS_DIR).sort()) {
    if (!fs.statSync(path.join(MAPS_DIR, area)).isDirectory()) continue;
    for (const f of listJson(path.join('maps', area))) {
      const kind = path.basename(f, '.json');
      const meta = readJson(f);
      if (!meta) continue;
      const topoRel = path.join('maps', area, `${kind}.topojson`);
      let topo = null;
      try { topo = JSON.parse(fs.readFileSync(path.join(DATA, topoRel), 'utf8')); } catch (e) { report.skippedFiles.push({ file: topoRel, why: `missing or not valid JSON: ${e.message.slice(0, 120)}` }); continue; }
      const why = checkMap(area, kind, meta, topo);
      if (why) { report.skippedFiles.push({ file: f, why: `district map: ${why}` }); continue; }
      const unknown = meta.places.filter((id) => !places.has(id));
      if (unknown.length) { report.skippedFiles.push({ file: f, why: `district map names places the guide doesn't have: ${unknown.join(', ')}` }); continue; }
      const file = `map-${LATER ? `${LATER}-` : ''}${area}-${kind}.topo.json`;
      const bytes = fs.statSync(path.join(DATA, topoRel)).size;
      mapCopies.push([topoRel, file]);
      const entry = {
        kind, file, bytes, name: meta.name.trim(), title: meta.title.trim(), county: str(meta.county),
        settles: meta.settles.map((r) => ({ office: r.office, ...(r.scope ? { scope: r.scope } : {}), district: r.district })),
        ...(meta.asks ? { asks: { district: meta.asks.district, precinct: meta.asks.precinct } } : {}),
        shows: str(meta.shows), source_url: safeUrl(meta.source_url), source_org: meta.source_org.trim(),
        layer_dated: meta.layer_dated || null, fetched: meta.fetched,
      };
      for (const id of meta.places) placeMaps.set(id, [...(placeMaps.get(id) || []), entry]);
    }
  }
}

/* ---------- endorsers ---------- */
const alias = (id) => CONFIG.endorserAliases[id] || id;
const endorserVersions = new Map(); // id -> [{rec, file}]
for (const f of listJson('').filter((x) => /^endorsers-.*\.json$/.test(path.basename(x)))) {
  const arr = readJson(f, ['endorsers']);
  if (!arr) continue;
  for (const e of arr) {
    if (!e || !isStr(e.id) || !isStr(e.name)) { skipRec(f, e && e.id, 'endorser missing id or name'); continue; }
    const id = alias(e.id.trim());
    if (!endorserVersions.has(id)) endorserVersions.set(id, []);
    endorserVersions.get(id).push({ rec: e, file: f, t: mtime(f) });
  }
}
const LEAN_WORD = { left: 'Left', lean_left: 'Lean left', neutral: 'Neutral', lean_right: 'Lean right', right: 'Right' };
const endorsers = new Map();
for (const [id, vers] of endorserVersions) {
  const leanCount = {};
  for (const v of vers) if (LEANS.includes(v.rec.lean)) leanCount[v.rec.lean] = (leanCount[v.rec.lean] || 0) + 1;
  const leanKeys = Object.keys(leanCount);
  let lean = null;
  if (leanKeys.length) {
    const max = Math.max(...Object.values(leanCount));
    const top = leanKeys.filter((k) => leanCount[k] === max);
    lean = top.length === 1 ? top[0] : vers.filter((v) => top.includes(v.rec.lean)).sort((a, b) => b.t - a.t)[0].rec.lean;
  }
  const newest = [...vers].sort((a, b) => b.t - a.t)[0].rec;
  const name = CONFIG.endorserNames[id] || (vers.find((v) => v.rec.id === id) || vers[0]).rec.name.trim();
  const type = str(newest.type) || 'other';
  const dataShort = vers.map((v) => v.rec.short).find(isStr);
  endorsers.set(id, {
    id, name, short: dataShort ? dataShort.trim() : shortEndorser(name), type,
    lean,
    lean_basis: str(newest.lean_basis),
    lean_note: leanKeys.length > 1 ? `Our research passes rated this source differently: ${leanKeys.map((k) => LEAN_WORD[k]).join(' and ')}. We show ${LEAN_WORD[lean]}.` : null,
    guide_url: safeUrl(newest.guide_url),
    // SCHEMA rule: publications and nonpartisan civic groups start on; everything else is opt-in.
    // A publication whose lean comes only from its own stated mission (Knock LA) is an advocate
    // and starts off with the groups (Kevin, Oct 20; src/model/lens.ts sidedByMission).
    default_on: (type === 'publication' && !(newest.lean_basis_kind === 'mission' && ['left', 'lean_left', 'lean_right', 'right'].includes(lean))) || type === 'civic_nonpartisan',
    endorses_candidates: vers.some((v) => v.rec.endorses_candidates === true),
    endorses_measures: vers.some((v) => v.rec.endorses_measures === true),
    // Which party a party organization speaks for ("Democratic", "Working Families"), and how its
    // lean is known. Both optional; the app falls back to reading the party out of the name.
    ...optional({
      party: type === 'party' || type === 'elected_official' ? str(newest.party) : null,
      lean_basis_kind: ['outside_rating', 'party', 'mission'].includes(newest.lean_basis_kind) ? newest.lean_basis_kind : null,
      // A paper whose endorsements sit behind a paywall we couldn't read (Kevin, Oct 19): picks we
      // only saw secondhand are taken out in the data, and the app shows a note inviting a
      // subscriber to send them. Only a literal true counts; `paywall_note_ok: false` hides the
      // note, and `paywall_note` overrides the app's wording for one source.
      paywall: vers.some((v) => v.rec.paywall === true) ? true : null,
      paywall_note_ok: vers.some((v) => v.rec.paywall === true) && newest.paywall_note_ok === false ? false : null,
      paywall_note: vers.some((v) => v.rec.paywall === true) ? str(newest.paywall_note) : null,
      // A source whose site shows a bot check to anything that isn't a browser (the Oct 21 re-check
      // couldn't read it; Kevin, Oct 25). Like a paywall, only a literal true counts, and blocked_note is
      // its one line in plain words, from any file that defines it. The app lists it under "Couldn't
      // read" in the sources sheet when it has no pick on the ballot, and says "Couldn't read" on a row
      // instead of "Not checked yet".
      blocked: vers.some((v) => v.rec.blocked === true) ? true : null,
      blocked_note: vers.some((v) => v.rec.blocked === true) ? str((vers.find((v) => isStr(v.rec.blocked_note)) || { rec: {} }).rec.blocked_note) : null,
      // The places in its own `geography` (across every file that defines it), when it names any:
      // a regional source (the San Antonio Express-News, ["TX", "san-antonio-tx"]). The app reads
      // "not checked yet" on a district race only from sources whose places include the ballot's,
      // or that have none. A paper's places are its home even when it names its state too (it picks
      // statewide races from its city). A party or group that names its state speaks statewide, as
      // endorserHome below reads it (the Colorado Working Families Party, ["CO", "denver-co"]), so it
      // has none. Unknown place ids are dropped.
      home_places: (() => {
        const geo = vers.flatMap((v) => (Array.isArray(v.rec.geography) ? v.rec.geography : [])).filter(isStr).map((g) => g.trim());
        if (type !== 'publication' && geo.some((g) => /^[A-Z]{2}$/.test(g))) return null;
        return [...new Set(geo.filter((g) => places.has(g)))].sort();
      })(),
    }),
  });
}

/* ---------- endorsements ---------- */
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function nameTokens(n) {
  return norm(n.split(' / ')[0].replace(/\(.*?\)/g, ' ')).split(' ').filter((t) => t && !/^(jr|sr|ii|iii|iv)$/.test(t) && t.length > 1);
}
function matchCandidates(choice, contest) {
  const exact = contest.candidates.find((k) => k.name === choice);
  if (exact) return { names: [exact.name], note: null };
  const noteBits = [];
  const stripped = choice.replace(/\(([^)]*)\)/g, (_, x) => { noteBits.push(x.trim()); return ' '; }).trim();
  const parts = stripped.split(/\s+(?:and|or|&)\s+|\s*,\s*/i).map((p) => p.trim()).filter(Boolean);
  const names = [];
  for (const part of parts) {
    const pt = nameTokens(part);
    if (!pt.length) continue;
    const last = pt[pt.length - 1];
    let hits = contest.candidates.filter((k) => nameTokens(k.name).includes(last));
    if (hits.length > 1) hits = hits.filter((k) => nameTokens(k.name)[0] === pt[0]);
    if (hits.length === 1 && !names.includes(hits[0].name)) names.push(hits[0].name);
  }
  if (!names.length) return null;
  const isOr = /\s+or\s+/i.test(stripped);
  if (isOr) noteBits.push('either one');
  return { names, note: noteBits.join('; ') || null };
}
const ePrefer = { endorsed: 3, no_position: 2, not_found: 1 };
const endorsementByKey = new Map();
for (const f of listJson('').filter((x) => /^endorsements-.*\.json$/.test(path.basename(x)))) {
  const arr = readJson(f, ['endorsements']);
  if (!arr) continue;
  for (const r of arr) {
    if (!r || !isStr(r.endorser_id) || !isStr(r.target_id) || !STATUSES.includes(r.status)) { skipRec(f, r && `${r.endorser_id}->${r.target_id}`, 'endorsement missing endorser, target or a valid status'); continue; }
    const eid = alias(r.endorser_id.trim());
    const target = item(r.target_id.trim());
    if (!target) { skipRec(f, r.target_id, 'endorsement points at an unknown contest or measure'); continue; }
    if (!endorsers.has(eid)) { skipRec(f, eid, 'endorsement points at an unknown endorser'); continue; }
    let choices = null; let note = null;
    if (r.status === 'endorsed') {
      const raw = (r.choice || '').trim();
      if (target.kind === 'measure' || (target.is_retention && target.candidates.length <= 1)) {
        const up = raw.toUpperCase();
        if (/^(YES|FOR)\b/.test(up) && !/\bNO\b|AGAINST/.test(up.slice(3))) { choices = ['YES']; }
        else if (/^(NO|AGAINST)\b/.test(up)) { choices = ['NO']; }
        const m = raw.match(/\(([^)]*)\)/);
        if (m) note = m[1];
        if (!choices) note = raw || null;
        else if (/^yes,\s*and/i.test(raw)) note = note || raw;
      } else if (target.is_retention) {
        note = raw || null; // multi-judge retention: keep the source's words as-is
      } else {
        const m = raw ? matchCandidates(raw, target) : null;
        if (m) { choices = m.names; note = m.note; }
        else { note = raw || null; warn(`${f}: ${eid} on ${target.id}: couldn't match "${raw}" to a candidate; shown as text`); }
      }
    }
    const rec = {
      s: r.status, c: choices, note, why: str(r.why), url: safeUrl(r.url), date: str(r.date), conf: conf(r.confidence), f,
      // A "not found" whose record says the source's page couldn't be read (a paywall or an access
      // block): the app names a paywalled paper there by its paywall note, not "No endorsements
      // found". Only a literal true on a not_found row counts.
      ...(r.unreadable === true && r.status === 'not_found' ? { unreadable: true } : {}),
    };
    const key = `${eid}|${target.id}`;
    const prev = endorsementByKey.get(key);
    if (prev) {
      if (ePrefer[rec.s] < ePrefer[prev.s]) continue;
      // Same endorser, same file, different picks: an issue committee listing both campaigns (measure),
      // or a slate or ranked order (race).
      if (rec.s === 'endorsed' && prev.s === 'endorsed' && prev.f === f && rec.c && prev.c && JSON.stringify(rec.c) !== JSON.stringify(prev.c)) {
        prev.c = [...new Set([...prev.c, ...rec.c])];
        prev.why = [...new Set([prev.why, rec.why].filter(Boolean))].join(' ');
        // Both sides only makes sense for a measure. In a race, several rows from one file are a slate
        // (vote for 5) or a ranked order, so keep them in file order and don't call it both sides.
        if (target.kind === 'measure') prev.both = true;
        continue;
      }
      if (rec.s === 'endorsed' && prev.s === 'endorsed' && JSON.stringify(rec.c) !== JSON.stringify(prev.c)) warn(`${eid} on ${target.id}: two files disagree (${prev.c} vs ${rec.c}); kept ${f}`);
    }
    endorsementByKey.set(key, rec);
  }
}

/* ---------- linked (dueling) measures ---------- */
function linkGroups() {
  const groups = CONFIG.measureLinks.map((g) => g.filter((id) => measures.has(id)));
  const byNumber = new Map();
  for (const m of measures.values()) {
    const num = m.number.replace(/^(proposition|prop\.?|amendment|measure|question|initiative)\s+/i, '').trim().toUpperCase();
    byNumber.set(`${m.state}|${m.jurisdiction}|${num}`, m.id);
  }
  for (const m of measures.values()) {
    const text = [m.plain_summary, m.confusing_wording_note, m.current_law].filter(Boolean).join(' ');
    const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => /conflict|cancel|nullif|more yes votes/i.test(s));
    const found = new Set();
    for (const s of sentences) {
      for (const mm of s.matchAll(/\b(?:Prop(?:osition)?\.?|Amendment|Measure|Question|Initiative)\s+([A-Z0-9]{1,4})\b/g)) {
        const id = byNumber.get(`${m.state}|${m.jurisdiction}|${mm[1].toUpperCase()}`);
        if (id && id !== m.id) found.add(id);
      }
    }
    if (found.size) groups.push([m.id, ...found]);
  }
  // merge overlapping groups
  const merged = [];
  for (const g of groups) {
    const hit = merged.find((x) => g.some((id) => x.has(id)));
    if (hit) g.forEach((id) => hit.add(id)); else merged.push(new Set(g));
  }
  for (const set of merged) {
    if (set.size < 2) continue;
    for (const id of set) measures.get(id).links = [...set].filter((x) => x !== id);
  }
  return merged.filter((s) => s.size > 1).map((s) => [...s]);
}
report.linkedMeasures = linkGroups();

/* ---------- bundles ---------- */
/* Where a source speaks, from its own `geography` (state codes and/or place ids, across every
   file that defines it). A state code means statewide. A source with only place ids is local to
   those places: an Orlando county party's picks on Florida's statewide races belong on Orlando
   ballots, not on Tallahassee's or Pensacola's. A source with no geography counts as statewide. */
const endorserHome = new Map(); // eid -> null (statewide) | Set(placeIds)
for (const [id, vers] of endorserVersions) {
  const geo = vers.flatMap((v) => (Array.isArray(v.rec.geography) ? v.rec.geography : [])).filter(isStr).map((g) => g.trim());
  if (!geo.length || geo.some((g) => /^[A-Z]{2}$/.test(g))) { endorserHome.set(id, null); continue; }
  endorserHome.set(id, new Set(geo.filter((g) => places.has(g))));
}
const allStatewide = new Set([...statewideFileIds.values()].flatMap((s) => [...s]));
report.localSources = [...endorserHome].filter(([, h]) => h).length;
/* A bundle's rows: every row on its items, except that a local source's rows on statewide items go
   only to its home places' bundles (placeId), never to the state bundle. */
function bundleFor(ids, placeId = null) {
  const items = ids.map(item).filter(Boolean);
  const idSet = new Set(items.map((i) => i.id));
  const extra = placeId ? new Set((places.get(placeId)?.order || []).filter((id) => allStatewide.has(id))) : new Set();
  const ends = {};
  const used = new Set();
  for (const [key, rec] of endorsementByKey) {
    const [eid, tid] = key.split('|');
    const home = endorserHome.get(eid);
    if (idSet.has(tid)) { if (!placeId && home) continue; }
    else if (!(extra.has(tid) && home && home.has(placeId))) continue;
    const { f: _file, ...clean } = rec;
    (ends[tid] = ends[tid] || {})[eid] = clean;
    used.add(eid);
  }
  return { items, endorsements: ends, endorsers: [...used].map((id) => endorsers.get(id)) };
}
if (!LATER) fs.rmSync(OUT, { recursive: true, force: true });
/* ---------- results (Nov 3, Phase 0 of the results view: links only) ----------
   data/results-sources.json is the workbench registry of where each state and county posts official results,
   copied in with three fields of the site's (its `note` says which). A row must have an id, a state, a kind
   (state or county), a name, an https results_url, a wait line (the sentence a voter reads: under 25 words, never
   "called" or "won", since the guide calls nothing), a certification_date (a date or a plain rule) and a
   confidence; a bad row is skipped and blocks the deploy (check-data). Each state bundle carries its state row
   and each place bundle the county rows for its counties, as `results.sources`. Wait lines and dates are shown as
   the data says them, never computed.
   data/whats-next.json's `after_election` rows are the dated steps after Election Day: only rows marked verified
   or sourced, whose `when` is a date (or "Between date and date") the registry didn't compute, estimate or mark
   tentative; the rest stay out, counted in the report. State rows go to the state bundle (`results.next`); county
   and city rows to the places whose counties they name, or to every place in the state when they speak for all
   its counties. */
const RES_KINDS = ['state', 'county'];
const realDate = (v) => isDate(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const cKey = (x) => String(x).replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+county$/i, '').trim().toLowerCase();
const confOf = (v) => { const w = isStr(v) ? v.trim().split(/[\s(;,]/)[0].toLowerCase() : ''; return CONF.includes(w) ? w : 'unverified'; };
const resultsRows = [];
if (!fs.existsSync(path.join(DATA, 'results-sources.json'))) skipRec('results-sources.json', '(file)', 'data/results-sources.json is missing');
else {
  const j = readJson('results-sources.json');
  if (!j || !Array.isArray(j.sources) || !j.sources.length) skipRec('results-sources.json', '(file)', 'needs a non-empty `sources` list');
  for (const r of (j && Array.isArray(j.sources) ? j.sources : [])) {
    const id = r && str(r.id);
    const bad = (why) => skipRec('results-sources.json', id || '(no id)', why);
    if (!id || !isStr(r.state) || !RES_KINDS.includes(r.kind) || !isStr(r.name)) { bad('needs id, state, kind (state or county) and name'); continue; }
    const url = isStr(r.results_url) && /^https:\/\/\S+$/.test(r.results_url.trim()) ? r.results_url.trim() : null;
    if (!url) { bad('results_url is not an https URL'); continue; }
    const wl = str(r.wait_line);
    if (!wl || wl.split(/\s+/).length >= 25) { bad('wait_line is missing or 25 words or more'); continue; }
    if (/\b(called|won)\b/i.test(wl) || /\u2014/.test(wl)) { bad('wait_line says called or won, or has an em dash'); continue; }
    if (!isStr(r.certification_date)) { bad('certification_date is missing (a date or a plain rule)'); continue; }
    if (r.official_by != null && !realDate(r.official_by)) { bad('official_by is not a real YYYY-MM-DD date'); continue; }
    // The first http(s) address in the source text (Colorado's starts "C.R.S. 1-10-105 ..."), else none.
    const cert = (String(r.certification_source || '').match(/https?:\/\/[^\s;,)]+/) || [null])[0];
    if (r.official_by_sure === true && !cert) warn(`results-sources ${id}: official_by_sure with no certification_source URL; shown as no date`);
    if (!isStr(r.confidence)) { bad('confidence is missing'); continue; }
    const counties = r.kind === 'county' ? (Array.isArray(r.counties) ? r.counties.filter(isStr).map((c) => c.trim()) : []) : null;
    if (r.kind === 'county' && !counties.length) { bad('a county row needs `counties`, spelled as the place files spell them'); continue; }
    resultsRows.push({
      id, state: r.state.trim().toUpperCase(), kind: r.kind, name: r.name.trim(), ...(str(r.label) ? { label: str(r.label) } : {}), results_url: url, wait_line: wl,
      certification_date: r.certification_date.trim(), certification_source: cert,
      // A sure date needs its source: without one it still turns the phase never, and shows as no date (Codex, Nov 3).
      official_by: r.official_by || null, official_by_sure: !!(r.official_by && r.official_by_sure === true && cert), confidence: confOf(r.confidence),
      ...(counties ? { counties } : {}),
    });
  }
}
const resultsOfState = (st) => resultsRows.filter((r) => r.state === st && r.kind === 'state');
/* The last of a state's sure dates to make results official, across its own office and every county office the guide
   reads there; null while any has no sure date. The first page says counting is over once each state's has passed
   (plan.resultsLead, Dec 13), by the same dates a ballot's strip uses (plan.countOver). */
const finalBy = (st) => {
  const rs = resultsRows.filter((r) => r.state === st);
  return rs.length && rs.every((r) => r.official_by_sure) ? rs.map((r) => r.official_by).sort().pop() : null;
};
const resultsOfPlace = (p) => {
  const ks = new Set((p.counties || []).map(cKey));
  return resultsRows.filter((r) => r.state === p.state && r.kind === 'county' && r.counties.some((c) => ks.has(cKey(c))));
};
const WHEN = /^(\d{4}-\d{2}-\d{2})\b|^Between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})\b/;
const SOFT = /comput|calculat|tentative|planned|about|estimat|expect|unverified|conflict|likely|if needed/i;
const nextRows = [];
report.whatsNext = { kept: 0, left_out: 0 };
if (!fs.existsSync(path.join(DATA, 'whats-next.json'))) LATER || skipRec('whats-next.json', '(file)', 'data/whats-next.json is missing');
else {
  const j = readJson('whats-next.json');
  if (!j || !Array.isArray(j.rows) || !j.rows.length) skipRec('whats-next.json', '(file)', 'needs a non-empty `rows` list');
  for (const r of (j && Array.isArray(j.rows) ? j.rows : [])) {
    if (!r || r.kind !== 'after_election') continue;
    const m = isStr(r.when) ? r.when.trim().match(WHEN) : null;
    // A date the research wrote wrong (2026-99-99) is a hole, not a judgment call: it blocks (check-data).
    if (m && ![m[1], m[2], m[3]].filter(Boolean).every(realDate)) { skipRec('whats-next.json', `${r.state} ${String(r.line || '').slice(0, 40)}`, `when "${r.when}" is not a real date`); continue; }
    const line = str(r.line);
    // The first address of several ("https://… ; https://…"), without the mark that parts them: "…/faqs," opened a 404.
    const source = isStr(r.source) ? safeUrl(r.source.trim().split(/\s+/)[0].replace(/[;,]+$/, '')) : null;
    const ok = ['verified', 'sourced'].includes(String(r.confidence).trim()) && m && !SOFT.test(r.when) && line && !/\u2014/.test(line) && source && isStr(r.state) && ['state', 'county', 'city'].includes(r.level);
    if (!ok) { report.whatsNext.left_out++; continue; }
    report.whatsNext.kept++;
    const date = m[1] || m[3];
    // `short` (Nov 4): What's next's label, seven words or fewer, no em dash; a bad one is dropped (the full line shows)
    // and reported, never fatal.
    let short = str(r.short);
    if (short && (short.split(/\s+/).length > 7 || /\u2014/.test(short) || /[A-Z]{3,}/.test(short.replace(/\b(ID|SOS|DC|NYC|USPS)\b/g, '')))) { skipRec('whats-next.json', `${r.state} short "${short}"`, 'short is over seven words, has an em dash or all caps; the full line shows'); short = null; }
    nextRows.push({ state: r.state.trim().toUpperCase(), level: r.level, jurisdiction: str(r.jurisdiction) || '', date, ...(m[2] ? { from: m[2] } : {}), line, ...(short ? { short } : {}), source, confidence: r.confidence.trim() });
  }
}
// The counties the guide knows in each state, so a county row's jurisdiction can name the ones it speaks for.
const knownCounties = new Map();
for (const [, p] of places) for (const c of p.counties || []) { const k = cKey(c); if (!k) continue; if (!knownCounties.has(p.state)) knownCounties.set(p.state, new Set()); knownCounties.get(p.state).add(k); }
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesIn = (st, text) => [...(knownCounties.get(st) || [])].filter((k) => new RegExp(`(^|[^a-z])${escRe(k)}([^a-z]|$)`, 'i').test(text));
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const nextOfState = (st) => nextRows.filter((r) => r.state === st && r.level === 'state').sort(byDate);
const nextOfPlace = (p) => {
  const ks = new Set((p.counties || []).map(cKey));
  // `counties`: the counties a row names, so a ballot whose voter's county is known can leave out another county's
  // dates (Hays's canvass on a Travis voter's Austin ballot). Absent: the row speaks for every county.
  return nextRows.flatMap((r) => {
    if (r.state !== p.state || r.level === 'state') return [];
    const head = r.jurisdiction.replace(/\s*\(.*?\)\s*/g, ' ');
    if (/\b(all|every|each)\b|\bcounties\b/i.test(head)) return [r];
    const named = namesIn(p.state, head);
    if (!named.length) return [r];
    const mine = (p.counties || []).filter((c) => named.includes(cKey(c))).map((c) => c.replace(/\s*\(.*?\)\s*/g, ' ').trim());
    return mine.length ? [{ ...r, counties: mine }] : [];
  }).sort(byDate);
};

/* ---------- official endings (Dec 23) ----------
   data/outcomes/<ST>.json: how each race and measure ended, from the office that certified it. Each row goes on its own
   item as `outcome`; model/results.ts shows it over the results feed from `official_on`. A row outcomes.mjs refuses is
   skipped and blocks the deploy (check-data). */
const ENDS = path.join(DATA, 'outcomes');
const endFiles = fs.existsSync(ENDS) ? fs.readdirSync(ENDS).filter((f) => f.endsWith('.json')).sort() : [];
if (!endFiles.length && !LATER) skipRec('outcomes', '(folder)', 'data/outcomes has no files');
for (const f of endFiles) {
  const rel = `outcomes/${f}`;
  const j = readJson(rel);
  if (!j || !Array.isArray(j.rows)) { skipRec(rel, '(file)', 'needs a `rows` list'); continue; }
  if (j.confidence !== 'verified') { skipRec(rel, '(file)', 'needs confidence "verified"'); continue; }
  for (const r of j.rows) {
    const it = r && item(r.id);
    const bad = it && it.state !== f.slice(0, 2) ? 'is in another state’s file' : refuseOutcome(r || {}, it);
    if (bad) { skipRec(rel, (r && r.id) || '(no id)', bad); continue; }
    it.outcome = outcomeOf(r, it);
  }
}

/* ---------- when each place votes next (Dec 23): data/next-elections.json, scripts/next-votes.mjs ---------- */
const nextVotes = new Map();
if (!LATER) {
  const j = fs.existsSync(path.join(DATA, 'next-elections.json')) ? readJson('next-elections.json') : null;
  if (!j || !j.places) skipRec('next-elections.json', '(file)', 'is missing, or has no `places`');
  for (const [id, e] of Object.entries((j && j.places) || {})) {
    const bad = !places.has(id) ? 'is not a place in the guide' : refuseNext(e);
    if (bad) skipRec('next-elections.json', id, bad); else nextVotes.set(id, nextOf(e));
  }
}

fs.mkdirSync(OUT, { recursive: true });
const write = (name, obj) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj)); return fs.statSync(path.join(OUT, name)).size; };

const index = { generated: report.generated, states: {}, places: {}, zips: {} };
const sizes = {};
const stateBundles = new Map();
for (const [st, s] of states) {
  const ids = [...(statewideFileIds.get(st) || [])];
  // keep file order: contests first then measures as they appear
  const ordered = [...contests.values(), ...measures.values()].filter((i) => ids.includes(i.id)).map((i) => i.id);
  const b = bundleFor(ordered);
  // Where phones are "restricted", My plan prints the state's one-line rule (phones_short), if it is one plain line.
  if (s.in_the_booth && s.in_the_booth.phones_short != null) s.in_the_booth.phones_short = helpShort(s.in_the_booth.phones_short, `${st} in_the_booth.phones_short`);
  // The state's own results row and statewide dates ride on its howto, where plan.localHowto adds the ballot's counties'.
  s.results = { sources: resultsOfState(st), next: nextOfState(st) };
  const bundle = { state: st, name: CONFIG.stateNames[st] || st, howto: s, order: ordered, ...b };
  sizes[`state-${st}${TAG}.json`] = write(`state-${st}${TAG}.json`, bundle);
  stateBundles.set(st, bundle);
  // How many sources a statewide-only ballot has, how many made picks, and when it was last checked
  // (scripts/coverage.mjs): the first page says so in plain words.
  index.states[st] = {
    name: CONFIG.stateNames[st] || st,
    as_of: s.last_verified || null,
    election_date: s.election_date,
    official_site: s.official_site,
    places: [],
    // The first page's results lead (Nov 3): when each state's polls close, its official results page, and its
    // mail-ballot tracker (shown once every state has closed).
    polls_close: s.election_day.polls_close,
    ...optional({ results_url: s.results_url, results_source: s.results_source, mail_tracking_url: safeUrl(s.mail_ballot && s.mail_ballot.tracking_url), results_final_by: finalBy(st) }),
    ...coverageOf(bundle, []),
  };
}
for (const [id, p] of places) {
  const sw = statewideFileIds.get(p.state) || new Set();
  const local = p.order.filter((x) => !sw.has(x));
  const b = bundleFor(local, id);
  const pm = placeMaps.get(id) || [];
  const bundle = { ...p, file: undefined, local, ...b, ...(pm.length ? { maps: pm } : {}), results: { sources: resultsOfPlace(p), next: nextOfPlace(p) }, ...(nextVotes.has(id) ? { next_vote: nextVotes.get(id) } : {}) };
  sizes[`place-${id}.json`] = write(`place-${id}.json`, bundle);
  // The place's map files too, so an address typed on the first page can start them loading as soon
  // as the Census names the place, beside its bundle. And the same coverage numbers for this place's
  // ballot (statewide races included), plus its own races and how many of them have any pick: a place
  // none of whose own sources has picks reads as thin.
  // county_fips and zip_outside too, so the first page can rule a place out of an address, or ask about a ZIP
  // that reaches past it, before any bundle loads (geo.ts settleAddress, app.ts lookZip). local_picks_checked
  // beside the coverage it speaks for (model/coverage.ts).
  index.places[id] = { label: p.label, state: p.state, counties: p.counties, local_count: local.length, ...(pm.length ? { maps: pm.map((m) => m.file) } : {}),
    ...optional({ election: p.election, of: p.of, election_name: p.election_name, census_place: p.census_place, county_fips: p.county_fips, zip_outside: p.zip_outside, local_picks_checked: p.local_picks_checked }), ...coverageOf(stateBundles.get(p.state), [bundle], id) };
  index.states[p.state].places.push(id);
  for (const z of p.zips) {
    (index.zips[z] = index.zips[z] || []);
    if (!index.zips[z].includes(id)) index.zips[z].push(id);
  }
}
/* The parties the guide covers, for the first page's "A party" before a ZIP: each party whose own
   organization has an endorsement in the data. A ballot then offers only the parties on it. */
const partiesCovered = new Set();
for (const [key, rec] of endorsementByKey) {
  const e = endorsers.get(key.split('|')[0]);
  if (rec.s === 'endorsed' && e && e.type === 'party' && isStr(e.party)) partiesCovered.add(e.party.trim());
}
index.parties = [...partiesCovered].sort();
/* The later elections, each by its own run of this script: its places and ZIPs join the index under `later`, never
   among November's (model/elections.ts reads them). `states` there are keyed by the state and the day. */
const LATERS = path.join(DATA, 'elections');
const laterDays = !LATER && fs.existsSync(LATERS) ? fs.readdirSync(LATERS).filter((d) => isDate(d)).sort() : [];
for (const day of laterDays) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, VG_ELECTION: day }, stdio: 'inherit' });
  const part = path.join(OUT, `index-${day}.json`);
  const one = JSON.parse(fs.readFileSync(part, 'utf8'));
  fs.rmSync(part);
  index.later = index.later || { states: {}, places: {}, zips: {} };
  for (const [st, s] of Object.entries(one.states)) index.later.states[`${st}-${day}`] = s;
  Object.assign(index.later.places, one.places);
  for (const [z, ids] of Object.entries(one.zips)) index.later.zips[z] = [...(index.later.zips[z] || []), ...ids];
  const lost = Object.values(one.places).filter((p) => !places.has(p.of)).map((p) => p.of);
  if (lost.length) skipRec(`elections/${day}`, lost.join(', '), 'is the later ballot of a place the guide doesn’t have');
}
report.later = laterDays;
sizes[`index${TAG}.json`] = write(`index${TAG}.json`, index);
// Optional: "Pass it on" ways to get involved and the texting study, from the data track.
if (fs.existsSync(path.join(DATA, 'get-involved.json'))) {
  const gi = readJson('get-involved.json');
  if (gi && typeof gi === 'object' && !Array.isArray(gi)) { sizes['get-involved.json'] = write('get-involved.json', gi); index.involved = true; write('index.json', index); }
  else warn('get-involved.json is not an object; skipped it');
}

// The district maps, each once however many places read it.
for (const [from, to] of mapCopies) {
  fs.copyFileSync(path.join(DATA, from), path.join(OUT, to));
  sizes[to] = fs.statSync(path.join(OUT, to)).size;
}
// Each county's Election Day vote centers, fetched only when the plan's closest-sites block would show.
for (const [id, l] of siteLists) {
  sizes[`sites-${id}${TAG}.json`] = write(`sites-${id}${TAG}.json`, l);
}
// What each place's ballot reads after a lookup, and its total, for the size budget (about 150 KB a place).
report.maps = Object.fromEntries([...placeMaps].map(([id, ms]) => [id, { maps: ms.map((m) => m.file), bytes: ms.reduce((a, m) => a + m.bytes, 0) }]));

report.counts = {
  states: states.size, places: places.size, contests: contests.size, measures: measures.size,
  endorsers: endorsers.size, endorsements: endorsementByKey.size, zips: Object.keys(index.zips).length,
  results: resultsRows.length, whats_next: nextRows.length,
  maps: mapCopies.length, sites: Object.fromEntries([...siteLists].map(([id, l]) => [id, { listed: l.sites.length, official: l.count_official }])),
};
report.sizes = sizes;
fs.writeFileSync(path.join(OUT, `build-report${TAG}.json`), JSON.stringify(report, null, 2));

/* ---------- console summary ---------- */
const kb = (n) => `${(n / 1024).toFixed(0)}KB`;
// The sites count is per list in the report; the summary says how many sites in how many lists.
const countLine = ([k, v]) => (k === 'sites' ? `${Object.values(v).reduce((a, x) => a + x.listed, 0)} sites in ${Object.keys(v).length} lists` : `${v} ${k}`);
console.log(`build-data${LATER ? ` (${LATER})` : ''}: ${Object.entries(report.counts).map(countLine).join(', ')}`);
console.log(`  bundles: ${Object.entries(sizes).map(([k, v]) => `${k} ${kb(v)}`).join(', ')}`);
console.log(`  linked measures: ${report.linkedMeasures.map((g) => g.join(' + ')).join('; ') || 'none'}`);
if (Object.keys(report.maps).length) console.log(`  district maps: ${Object.entries(report.maps).map(([id, m]) => `${id} ${m.maps.length} (${kb(m.bytes)})`).join(', ')}`);
if (report.skippedFiles.length) { console.log(`  SKIPPED FILES (${report.skippedFiles.length}):`); report.skippedFiles.forEach((s) => console.log(`    ${s.file}: ${s.why}`)); }
if (report.skippedRecords.length) console.log(`  skipped records: ${report.skippedRecords.length} (see public/data/build-report.json)`);
if (report.warnings.length) console.log(`  warnings: ${report.warnings.length} (see public/data/build-report.json)`);
if (states.size === 0) { console.error('build-data: no usable state files. Failing.'); process.exit(1); }
