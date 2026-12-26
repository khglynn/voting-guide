#!/usr/bin/env node
/*
 * check-data: the rules from FOUNDATION.md, as code. Run it right after `npm run data`.
 *
 * build-data.mjs is forgiving on purpose (a bad record is skipped, never fatal). That is right
 * for the live site and wrong for a gate: a skipped record is a hole in someone's ballot, and a
 * date after Nov 3 is a wrong fact. This script reads the raw JSON itself, the build's own report
 * (public/data/build-report.json, which must exist and be newer than every data file), and the
 * built bundles, and decides what blocks a deploy. Anything the build dropped blocks: a skipped
 * file or record, a candidate with no name, a place pointing at nothing, a duplicate that lost,
 * and any build warning this script does not recognize (classify new ones below, on purpose).
 * Every contest's candidate names must also arrive in the bundles exactly as the raw data has them.
 *
 *   node scripts/check-data.mjs                  # exit 1 on any ERROR above the baseline
 *   node scripts/check-data.mjs --update-baseline  # record today's counts (a person does this on purpose)
 *   node scripts/check-data.mjs --all            # print every finding, not the first 8 per rule
 *
 * Severity: ERROR blocks. WARN reports. Both are ratcheted by scripts/data-baseline.json
 * ({rule: allowed count}): the count may go down, never up. So the gate is green on day one and
 * every new problem is new. As old ones are fixed, run --update-baseline to lock the gain in.
 * No dependencies. Node 18+.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isThin } from './coverage.mjs';
import { secondCheckFindings, laterDays } from './second-check-facts.mjs';
import { registerProblem, earlyProblem } from './next-votes.mjs';
import { holdings, kept, losses } from './never-lose.mjs';

const ROOT = process.env.VG_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A later election's folder (data/elections/<day>/, the shape of data/) gets the same rules in a run of its own, started
// at the end of this one: its own day, no baseline (it starts clean), and none of what only November's has.
const LATER = process.env.VG_ELECTION || null;
const TAG = LATER ? `-${LATER}` : '';
const DATA = path.join(ROOT, 'data', ...(LATER ? ['elections', LATER] : []));
const BASELINE_FILE = process.env.BASELINE || path.join(ROOT, 'scripts', 'data-baseline.json');
const ELECTION = LATER || '2026-11-03';
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const TODAY = process.env.TODAY || new Date().toISOString().slice(0, 10);
const args = process.argv.slice(2);
const ALL = args.includes('--all');

/* ---------- findings ---------- */
const found = {}; // rule -> {sev, msgs[]}
const RULE_SEV = {};
function add(rule, sev, msg) { RULE_SEV[rule] = sev; (found[rule] ||= []).push(msg); }
const err = (rule, msg) => add(rule, 'ERROR', msg);
const warn = (rule, msg) => add(rule, 'WARN', msg);

/* ---------- helpers ---------- */
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v) => isStr(v) && /^https?:\/\/[^\s]+\.[^\s]+/i.test(v.trim());
const isoOk = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (e.name.endsWith('.json')) out.push(p);
  }
  return out.sort();
}
const rel = (f) => path.relative(DATA, f);
function load(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) { err('json-parse', `${rel(f)}: ${e.message.slice(0, 80)}`); return null; }
}
const listOf = (j, key) => (Array.isArray(j) ? j : j && Array.isArray(j[key]) ? j[key] : j && j.id ? [j] : []);

const PERSONAL_MAIL = /[\w.%+-]@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|comcast|proton|protonmail|pm)\.[a-z]/i;
const all = { contests: [], measures: [], endorsers: [], endorsements: [], places: [], states: [] };
for (const f of files(DATA)) {
  const j = load(f);
  if (j == null) continue;
  const top = rel(f).split(path.sep)[0];
  const base = path.basename(f);
  if (top === 'elections') continue; // its own run, below
  // Contacts are offices only. The message says where, never the address: CI's log is public
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (PERSONAL_MAIL.test(line)) err('personal-email', `${rel(f)}:${i + 1}: an address at a personal mail service`); });
  if (top === 'contests') listOf(j, 'contests').forEach((c) => all.contests.push({ ...c, _f: rel(f) }));
  else if (top === 'measures') listOf(j, 'measures').forEach((m) => all.measures.push({ ...m, _f: rel(f) }));
  else if (top === 'places') all.places.push({ ...j, _f: rel(f) });
  else if (top === 'states') all.states.push({ ...j, _f: rel(f) });
  else if (/^endorsers-/.test(base)) listOf(j, 'endorsers').forEach((e) => all.endorsers.push({ ...e, _f: rel(f) }));
  else if (/^endorsements-/.test(base)) listOf(j, 'endorsements').forEach((e) => all.endorsements.push({ ...e, _f: rel(f) }));
}

/* ---------- 1. the build's own complaints ---------- */
// Every warning build-data.mjs can emit, and what it means. Each one loses or bends data, so each
// blocks; a person who decides a specific one is fine records it with --update-baseline. A warning
// that matches none of these is new: it blocks until someone reads build-data.mjs and adds it here.
const BUILD_WARNINGS = [
  [/has a candidate with no name; dropped it/, 'build-dropped-candidate'],
  [/which no contests or measures file defines; dropped it/, 'build-dropped-place-item'],
  [/appears in .* and .*; kept /, 'build-duplicate-dropped'],
  [/two files disagree .*; kept /, 'build-endorsement-conflict-dropped'],
  [/couldn't match .* to a candidate; shown as text/, 'build-endorsement-unlinked'],
  [/is ranked choice with no usable rank_up_to; using /, 'build-rank-guessed'],
  [/: short ".*" isn't words from the name; used /, 'build-candidate-short'],
  [/is missing yes_means or no_means/, 'measure-means'],
  [/: short is not one plain line; dropped it|: actions is not a list; dropped it|: an action needs a label and an http\(s\) URL; dropped it|: more than 2 actions; dropped the rest|: a gotcha has no text; dropped it|: registration\.register_url(_source)? is not an http\(s\) URL; dropped it|: sample_ballot_url is not an http\(s\) URL; dropped it|: results_url is not an http\(s\) URL; dropped it|: results_source is not text; dropped it/, 'build-dropped-help'],
  [/: early_in_person\.latest_end needs .*; dropped it/, 'date-order'],
  [/: heads_up (until_address|until_close|zips) is not .*; dropped the field/, 'heads-up-field'],
  [/: by_county .* sites ".*" names no usable data\/sites list for that county; dropped it/, 'sites-link-dropped'],
  [/: official_by_sure with no certification_source URL; shown as no date/, 'results-date-unsourced'],
];
const reportFile = path.join(ROOT, 'public', 'data', `build-report${TAG}.json`);
const BUNDLES = path.join(ROOT, 'public', 'data');
let report = null;
// A report must be a real build report. Anything else (missing, unreadable, `null`, an array, missing
// lists) blocks, and everything below that depends on the report is then not trusted.
const isReport = (r) => !!r && typeof r === 'object' && !Array.isArray(r) && typeof r.generated === 'string'
  && ['skippedFiles', 'skippedRecords', 'warnings'].every((k) => Array.isArray(r[k])) && !!r.counts && typeof r.counts === 'object';
if (!fs.existsSync(reportFile)) err('build-report-missing', 'public/data/build-report.json does not exist: run `npm run data` first, then this check');
else {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(reportFile, 'utf8')); } catch (e) { err('build-report-invalid', `build-report.json is not readable JSON: ${e.message.slice(0, 80)}`); }
  if (parsed !== undefined && !isReport(parsed)) err('build-report-invalid', 'build-report.json is not a build report (it needs generated, skippedFiles, skippedRecords, warnings and counts): run `npm run data` again');
  else if (parsed !== undefined) report = parsed;
}
if (report) {
  // A report older than the data describes some other data. Compare with every input the build reads.
  // The district maps' boundaries are inputs too (.topojson beside each map's .json record).
  const topos = fs.existsSync(path.join(DATA, 'maps')) ? fs.readdirSync(path.join(DATA, 'maps')).flatMap((a) => { const d = path.join(DATA, 'maps', a); return fs.statSync(d).isDirectory() ? fs.readdirSync(d).filter((x) => x.endsWith('.topojson')).map((x) => path.join(d, x)) : []; }) : [];
  // A second-checks/ folder, November's or a later election's, is not a build input (nothing in the app reads it), so a
  // record written after the build leaves it current.
  const inputs = [...files(DATA).filter((f) => !rel(f).split(path.sep).includes('second-checks')), ...topos, path.join(ROOT, 'scripts', 'build-data.mjs'), path.join(ROOT, 'scripts', 'config.json')].filter((f) => fs.existsSync(f));
  const newest = inputs.reduce((a, f) => { const t = fs.statSync(f).mtimeMs; return t > a.t ? { t, f } : a; }, { t: 0, f: '' });
  const built = Date.parse(report.generated);
  if (!Number.isFinite(built) || newest.t > built + 1000) err('build-report-stale', `build-report.json (${report.generated}) is older than ${path.relative(ROOT, newest.f)}: run \`npm run data\` again`);
  report.skippedFiles.forEach((s) => err('build-skipped-file', `${s.file}: ${s.why}`));
  report.skippedRecords.forEach((s) => err('build-skipped-record', `${s.file} ${s.id}: ${s.why}`));
  for (const w of report.warnings) {
    const hit = BUILD_WARNINGS.find(([re]) => re.test(w));
    err(hit ? hit[1] : 'build-warning-unclassified', w);
  }
}

/* ---------- 2. dates ---------- */
for (const s of all.states) {
  const st = s.state || s._f;
  const d = (v, what, { max = ELECTION, min = LATER ? plusDays(LATER, -120) : '2026-01-01' } = {}) => {
    if (v == null) return null;
    if (!isoOk(v)) { err('date-invalid', `${st} ${what}: "${v}" is not a real YYYY-MM-DD date`); return null; }
    if (v > max) err('date-after-election', `${st} ${what}: ${v} is after ${max}`);
    if (v < min) warn('date-oddly-early', `${st} ${what}: ${v} is before ${min}`);
    return v;
  };
  if (s.election_date !== ELECTION) err('date-election', `${st} election_date is ${s.election_date}, expected ${ELECTION}`);
  (s.registration?.deadlines || []).forEach((x, i) => d(x.date, `registration.deadlines[${i}] (${x.method})`));
  const mb = s.mail_ballot || {};
  const req = d(mb.request_deadline?.date, 'mail request deadline');
  const ret = d(mb.return_deadline?.date, 'mail return deadline');
  if (req && ret && req > ret) err('date-order', `${st}: mail request ${req} is after return ${ret}`);
  const e = s.early_in_person || {};
  const es = d(e.start, 'early voting start'), ee = d(e.end, 'early voting end');
  if (es && ee && es > ee) err('date-order', `${st}: early voting starts ${es}, ends ${ee}`);
  if (e.available === true && !es) warn('early-voting-no-start', `${st}: early voting is available but has no start date`);
  if (s.last_verified) {
    if (!isoOk(s.last_verified) || s.last_verified > TODAY) err('date-last-verified', `${st} last_verified "${s.last_verified}"`);
    else if ((new Date(TODAY) - new Date(s.last_verified)) / 864e5 > 10) warn('stale-verification', `${st} last verified ${s.last_verified}`);
  } else warn('stale-verification', `${st} has no last_verified`);
  // situations may point past the election (cure and certification deadlines); cap at year end.
  (s.situations || []).forEach((x) => { if (x.deadline != null) { if (!isoOk(x.deadline)) err('date-invalid', `${st} situation ${x.id}: "${x.deadline}"`); else if (x.deadline > (LATER ? plusDays(LATER, 60) : '2026-12-31')) warn('date-oddly-late', `${st} situation ${x.id}: ${x.deadline}`); } });
}
for (const p of all.places) if (p.last_verified && (!isoOk(p.last_verified) || p.last_verified > TODAY)) err('date-last-verified', `place ${p.id} last_verified "${p.last_verified}"`);
for (const r of all.endorsements) {
  if (r.date == null) continue;
  if (/^\d{4}-\d{2}$/.test(r.date) && isoOk(`${r.date}-01`)) { warn('date-partial', `${r.endorser_id}->${r.target_id}: "${r.date}" (month only)`); if (`${r.date}-31` > TODAY && `${r.date}-01` > TODAY) err('date-future', `${r.endorser_id}->${r.target_id}: ${r.date}`); }
  else if (!isoOk(r.date)) err('date-invalid', `${r._f} ${r.endorser_id}->${r.target_id}: "${r.date}"`);
  else if (r.date > TODAY) err('date-future', `${r._f} ${r.endorser_id}->${r.target_id}: endorsement dated ${r.date}, after today (${TODAY})`);
  else if (r.date < '2026-01-01') warn('endorsement-old', `${r.endorser_id}->${r.target_id}: dated ${r.date}`);
}

/* ---------- 3. measures: both ways to vote explained ---------- */
for (const m of all.measures) {
  const id = `${m._f} ${m.id}`;
  if (!isStr(m.yes_means)) err('measure-means', `${id}: no yes_means`);
  if (!isStr(m.no_means)) err('measure-means', `${id}: no no_means`);
  if (isStr(m.yes_means) && m.yes_means.trim() === (m.no_means || '').trim()) err('measure-means', `${id}: yes_means and no_means are identical`);
  for (const k of ['plain_summary', 'pass_threshold', 'official_text_url']) if (!isStr(m[k])) warn('measure-missing-field', `${id}: no ${k}`);
  if (m.official_text_url && !isUrl(m.official_text_url)) err('url-invalid', `${id}: official_text_url "${m.official_text_url}"`);
  if (!!m.supporters_case !== !!m.opponents_case) warn('measure-one-sided', `${id}: only one side of the case is written`);
  if (!['verified', 'sourced', 'unverified'].includes(m.confidence)) err('confidence', `${id}: confidence "${m.confidence}"`);
}

/* ---------- 4. contests ---------- */
const seen = new Map();
for (const c of all.contests) {
  const id = `${c._f} ${c.id}`;
  if (seen.has(c.id)) warn('duplicate-id-across-files', `${c.id} in ${seen.get(c.id)} and ${c._f}`); else seen.set(c.id, c._f);
  if (!['verified', 'sourced', 'unverified'].includes(c.confidence)) err('confidence', `${id}: confidence "${c.confidence}"`);
  if (!Array.isArray(c.candidates)) err('contest-candidates-not-list', `${id}: candidates is not a list, so the build drops the whole race`);
  else if (c.candidates.length === 0) warn('contest-no-candidates', id);
  // The build drops a nameless candidate with only a warning; here it is a hole in someone's ballot.
  (Array.isArray(c.candidates) ? c.candidates : []).forEach((k, i) => { if (!k || typeof k !== 'object' || !isStr(k.name)) err('candidate-no-name', `${id}: candidate ${i + 1} has no name, so the build drops them`); });
  if (c.ranked_choice === true) {
    if (!Number.isInteger(c.rank_up_to) || c.rank_up_to < 2) err('rcv', `${id}: ranked choice with no usable rank_up_to`);
    if (!Number.isInteger(c.winners) || c.winners < 1) warn('rcv', `${id}: ranked choice with no winners count`);
    if (!isUrl(c.rcv_url)) warn('rcv', `${id}: ranked choice with no rcv_url`);
  }
  const names = (Array.isArray(c.candidates) ? c.candidates : []).filter((k) => k && isStr(k.name)).map((k) => k.name.trim());
  if (new Set(names).size !== names.length) err('candidate-duplicate', `${id}: two candidates share a name`);
  const withWords = (c.candidates || []).filter((k) => (k.own_words || []).length);
  if (withWords.length && withWords.length < (c.candidates || []).length && (c.candidates || []).length > 1) warn('own-words-parallel', `${id}: own_words for ${withWords.length} of ${c.candidates.length} candidates`);
  const withBg = (c.candidates || []).filter((k) => isStr(k.background));
  if (withBg.length && withBg.length < (c.candidates || []).length && (c.candidates || []).length > 1) warn('background-parallel', `${id}: background for ${withBg.length} of ${c.candidates.length} candidates`);
  for (const k of c.candidates || []) {
    for (const o of k.own_words || []) if (!isUrl(o.source)) err('own-words-source', `${id} / ${k.name}: an own_words entry has no source URL`);
    if (k.website && !isUrl(k.website)) err('url-invalid', `${id} / ${k.name}: website "${k.website}"`);
  }
}

/* ---------- 5. endorsers: lean only from outside ratings, party status, or stated mission ---------- */
const LEANS = ['left', 'lean_left', 'neutral', 'lean_right', 'right'];
const OUTSIDE_OK = /\b(democrat\w*|republican|libertarian|green party)\b|allsides|ad fontes|media bias|official (state |county |local )?party|party (organization|committee|affiliate)|certified|describes itself|states? (its|their) (own )?mission|own (stated )?mission|self-describ|mission|about (us|page)|not rated|no outside rating|no (separate )?rating|nonpartisan|does not endorse/i;
const FROM_PICKS = /based on (its|their|the) (picks|endorsements|slate)|endorsement pattern|picks lean|endorses (mostly|mainly|primarily|almost only)|slate (leans|is)|(who|whom) (it|they) endorse|candidates (it|they) (back|endorse)s?/i;
const byEndorser = new Map();
for (const e of all.endorsers) {
  const id = `${e._f} ${e.id}`;
  (byEndorser.get(e.id) || byEndorser.set(e.id, []).get(e.id)).push(e);
  if (e.lean != null && !LEANS.includes(e.lean)) err('lean', `${id}: lean "${e.lean}" is not one of ${LEANS.join(', ')}`);
  if (!isStr(e.lean_basis)) err('lean-basis', `${id}: no lean_basis`);
  else {
    if (FROM_PICKS.test(e.lean_basis)) err('lean-from-picks', `${id}: lean_basis reads like a lean taken from whom they endorse: "${e.lean_basis.slice(0, 100)}"`);
    if (!OUTSIDE_OK.test(e.lean_basis)) warn('lean-basis-source', `${id}: lean_basis names no outside rating, party status or stated mission: "${e.lean_basis.slice(0, 100)}"`);
    if (e.lean && e.type === 'publication' && !/allsides|ad fontes|media bias/i.test(e.lean_basis)) warn('lean-publication-unrated', `${id}: a publication with a lean but no AllSides or Ad Fontes rating in lean_basis`);
    if (!e.lean && !/not rated|no outside rating|no (separate )?rating|not rate/i.test(e.lean_basis)) warn('lean-null-unexplained', `${id}: no lean, and lean_basis does not say it is unrated`);
  }
  if (!isUrl(e.guide_url)) warn('endorser-guide-url', `${id}: no usable guide_url`);
  // Paywalled papers (Oct 19): build-data honors only a literal true, so anything else is a typo.
  if (e.paywall != null && typeof e.paywall !== 'boolean') err('paywall-shape', `${id}: paywall must be true or false, got ${JSON.stringify(e.paywall)}`);
  if (e.paywall_note_ok != null && typeof e.paywall_note_ok !== 'boolean') err('paywall-shape', `${id}: paywall_note_ok must be true or false, got ${JSON.stringify(e.paywall_note_ok)}`);
  if (e.paywall_note != null && !isStr(e.paywall_note)) err('paywall-shape', `${id}: paywall_note must be text`);
  if (e.blocked != null && typeof e.blocked !== 'boolean') err('blocked-shape', `${id}: blocked must be true or false, got ${JSON.stringify(e.blocked)}`);
  if (e.blocked_note != null && (!isStr(e.blocked_note) || /\n/.test(e.blocked_note) || e.blocked_note.length > 200)) err('blocked-shape', `${id}: blocked_note must be one plain line of text`);
  if (e.blocked_note != null && e.blocked !== true) err('blocked-shape', `${id}: blocked_note without blocked: true`);
}
for (const [id, vs] of byEndorser) {
  const leans = [...new Set(vs.map((v) => v.lean ?? 'null'))];
  if (leans.length > 1) warn('lean-conflict', `${id}: ${vs.map((v) => `${v._f}=${v.lean}`).join(' vs ')}`);
}

/* ---------- 6. endorsements: every endorsed row has a URL; states stay distinct ---------- */
const targets = new Set([...all.contests, ...all.measures].map((x) => x.id));
const endorserIds = new Set(all.endorsers.map((e) => e.id));
const STATUS = ['endorsed', 'no_position', 'not_found'];
for (const r of all.endorsements) {
  const id = `${r._f} ${r.endorser_id}->${r.target_id}`;
  if (!STATUS.includes(r.status)) { err('endorsement-status', `${id}: status "${r.status}"`); continue; }
  if (!targets.has(r.target_id)) err('endorsement-dangling', `${id}: target does not exist`);
  if (!endorserIds.has(r.endorser_id)) warn('endorsement-dangling-endorser', `${id}: endorser id is not in any endorsers file (an alias in config.json may cover it)`);
  if (r.status === 'endorsed') {
    if (!isUrl(r.url)) err('endorsement-url', `${id}: endorsed with no URL`);
    if (!isStr(r.choice)) err('endorsement-choice', `${id}: endorsed with no choice`);
  } else if (isStr(r.choice)) err('endorsement-state-mixed', `${id}: status ${r.status} but has a choice ("${r.choice}")`);
  if (r.confidence != null && !['verified', 'sourced', 'unverified'].includes(r.confidence)) err('confidence', `${id}: confidence "${r.confidence}"`);
  // `unreadable: true` marks a not_found row whose source couldn't be read (Oct 20); build-data honors
  // only a literal true on a not_found row, so anything else is a typo.
  if (r.unreadable != null && (r.unreadable !== true || r.status !== 'not_found')) err('endorsement-unreadable-shape', `${id}: unreadable must be true and only on a not_found row, got ${JSON.stringify(r.unreadable)} on ${r.status}`);
}

/* ---------- 7. places ---------- */
const stateIds = new Set(all.states.map((s) => s.state));
// The Census's state codes, the first two digits of a county's: the states the guide covers.
const STATE_FIPS = { AL: '01', CA: '06', CO: '08', DC: '11', FL: '12', GA: '13', IL: '17', MD: '24', MO: '29', NY: '36', OR: '41', PA: '42', TN: '47', TX: '48', WA: '53' };
for (const p of all.places) {
  if (!stateIds.has(p.state)) err('place-state', `${p._f}: no states/${p.state}.json`);
  if (!Array.isArray(p.zips) || !p.zips.length) err('place-zips', `${p._f}: no ZIPs`);
  (p.zips || []).forEach((z) => { if (!/^\d{5}$/.test(String(z))) err('place-zips', `${p._f}: bad ZIP "${z}"`); });
  for (const id of [...(p.contest_ids || []), ...(p.measure_ids || [])]) if (!targets.has(id)) err('place-dangling', `${p._f}: lists ${id}, which no file defines`);
  const ids = [...(p.contest_ids || []), ...(p.measure_ids || [])];
  if (new Set(ids).size !== ids.length) warn('place-duplicate-ids', `${p._f}: lists an id twice`);
  // Oct 29: a city that is its own county names its Census county code, and a ZIP that also reaches a town
  // the guide doesn't cover names that town for the first page's question (build-data would drop either).
  if (p.county_fips != null && (!Array.isArray(p.county_fips) || !p.county_fips.length || p.county_fips.some((c) => !/^\d{5}$/.test(String(c))))) err('place-county-fips', `${p._f}: county_fips must be a list of 5-digit Census county codes`);
  // A code from another state would put every address in the place outside it (geo.ts outsideOf).
  else if (p.county_fips && p.county_fips.some((c) => String(c).slice(0, 2) !== STATE_FIPS[p.state])) err('place-county-fips', `${p._f}: county_fips ${p.county_fips.join(', ')} must start with ${p.state}'s code, ${STATE_FIPS[p.state] || '(add it to STATE_FIPS)'}`);
  if (p.zip_outside != null) {
    if (typeof p.zip_outside !== 'object' || Array.isArray(p.zip_outside)) err('place-zip-outside', `${p._f}: zip_outside must be an object of ZIP to name`);
    else for (const [z, name] of Object.entries(p.zip_outside)) {
      if (!(p.zips || []).map(String).includes(z)) err('place-zip-outside', `${p._f}: zip_outside lists ${z}, which isn't one of its ZIPs`);
      if (!isStr(name) || name.trim().length > 80) err('place-zip-outside', `${p._f}: zip_outside ${z} needs a short name (80 characters at most)`);
    }
  }
}
// Nov 1: a ZIP one place marks as reaching an outside town gets the split card, which tells a voter who isn't
// sure to use their address and promises their city's ballot. From the state's races, an address opens a place
// only when that place names its county codes, or the city as the Census does for its own election (geo.ts
// ballotFor), so every place on such a ZIP needs one of them (the review of #80: Los Angeles shares 90810 with
// Long Beach and had none). A later election's split ZIP is shared with November's places too (80247 is Denver's
// and Aurora's), except the cities that vote again.
const splitZips = new Set(all.places.flatMap((p) => (p.zip_outside && typeof p.zip_outside === 'object' ? Object.keys(p.zip_outside) : [])));
const again = new Set(all.places.map((p) => p.of));
const beside = LATER ? files(path.join(ROOT, 'data', 'places')).map((f) => ({ ...load(f), _f: `places/${path.basename(f)}` })).filter((p) => !again.has(p.id)) : [];
for (const p of [...all.places, ...beside]) for (const z of (p.zips || []).map(String)) {
  if (splitZips.has(z) && !(Array.isArray(p.county_fips) && p.county_fips.length) && !isStr(p.census_place)) err('place-county-fips', `${p._f}: shares ${z}, which a place marks as reaching a town outside, so it needs county_fips${p.of ? ' or census_place' : ''} for the split card's address step to open it`);
}

/* ---------- 7b. what the build wrote, bundle by bundle ----------
   Independent of the build's own warnings, so a new way of dropping data is caught even if nobody
   taught the build to mention it. Each state and place bundle is checked on its own against what the
   raw data says it must hold: its races and measures, in order, each with exactly the raw data's
   named candidates in order. A correct copy of a race in one bundle never vouches for a broken copy
   in another (Codex round 2: Englewood missing a candidate passed because Aurora's copy was fine). */
if (!fs.existsSync(BUNDLES)) err('bundle-missing', 'public/data does not exist: run `npm run data` first');
else if (report) {
  const readBundle = (name) => {
    const f = path.join(BUNDLES, name);
    if (!fs.existsSync(f)) { err('bundle-missing', `${name} was not written`); return null; }
    try { const b = JSON.parse(fs.readFileSync(f, 'utf8')); if (b && typeof b === 'object') return b; } catch (e) { err('bundle-unreadable', `${name}: ${e.message.slice(0, 80)}`); return null; }
    err('bundle-unreadable', `${name}: not a bundle`); return null;
  };
  const rawById = new Map();
  for (const x of [...all.contests, ...all.measures]) if (isStr(x.id) && !rawById.has(x.id.trim())) rawById.set(x.id.trim(), x);
  const named = (x) => (Array.isArray(x.candidates) ? x.candidates : []).filter((k) => k && isStr(k.name)).map((k) => k.name.trim());
  const list = (v) => (Array.isArray(v) ? v : []);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const firstDiff = (want, got) => {
    const i = want.findIndex((x, j) => x !== got[j]);
    return i < 0 ? `has ${got.length - want.length} more than the data (${got.slice(want.length, want.length + 3).join(', ')})` : `differs at position ${i + 1}: the data has ${want[i]}, the bundle has ${got[i] ?? 'nothing'}`;
  };
  const checkItems = (where, b, wantIds) => {
    const items = list(b.items);
    const gotIds = items.map((it) => (it && it.id) || '?');
    if (!same(wantIds, gotIds)) err('bundle-items-differ', `${where}: items ${firstDiff(wantIds, gotIds)}`);
    for (const it of items) {
      const raw = it && rawById.get(it.id);
      if (!raw || raw.candidates === undefined) continue; // an unknown id is reported just above; measures have no candidates
      const want = named(raw);
      const got = list(it.candidates).map((k) => (k && k.name) || '');
      if (!same(want, got)) {
        const gone = want.filter((n) => !got.includes(n));
        err('bundle-candidates-differ', `${where} ${it.id}: the data has ${want.length} named candidates, the bundle has ${got.length}${gone.length ? ` (missing: ${gone.slice(0, 3).join(', ')})` : ' (order or names differ)'}`);
      }
    }
  };
  // State bundles: every race and measure from that state's {st}-statewide files, contests first, in file order.
  const statewide = new Map();
  for (const s of all.states) {
    const st = String(s.state || '').trim().toUpperCase();
    if (!st) continue;
    const fromFile = (x) => isStr(x.id) && path.basename(x._f).toLowerCase().startsWith(`${st.toLowerCase()}-statewide`);
    const want = [...all.contests.filter(fromFile), ...all.measures.filter(fromFile)].map((x) => x.id.trim());
    statewide.set(st, new Set(want));
    const b = readBundle(`state-${st}${TAG}.json`);
    if (!b) continue;
    if (!same(want, list(b.order))) err('bundle-order-differ', `state-${st}.json: order ${firstDiff(want, list(b.order))}`);
    checkItems(`state-${st}.json`, b, want);
  }
  // Place bundles: the place's listed races and measures that exist, in its order; items are the non-statewide ones.
  for (const p of all.places) {
    if (!isStr(p.id)) continue;
    const order = [];
    for (const id of [...list(p.contest_ids), ...list(p.measure_ids)]) if (rawById.has(id) && !order.includes(id)) order.push(id);
    const sw = statewide.get(String(p.state || '').trim().toUpperCase()) || new Set();
    const local = order.filter((id) => !sw.has(id));
    const name = `place-${p.id}.json`;
    const b = readBundle(name);
    if (!b) continue;
    if (!same(order, list(b.order))) err('bundle-order-differ', `${name}: order ${firstDiff(order, list(b.order))}`);
    if (!same(local, list(b.local))) err('bundle-order-differ', `${name}: local ${firstDiff(local, list(b.local))}`);
    checkItems(name, b, local);
  }
  const onABallot = new Set([...[...statewide.values()].flatMap((s) => [...s]), ...all.places.flatMap((p) => [...list(p.contest_ids), ...list(p.measure_ids)])]);
  for (const [id, x] of rawById) if (!onABallot.has(id)) warn('item-on-no-ballot', `${x._f} ${id}: defined, but no place lists it and it is not statewide`);
}

/* ---------- 7c. thin places (Oct 25) ----------
   A place none of whose own sources has a pick (index.json, scripts/coverage.mjs) is reported, never
   blocking, so a thin city shows in CI output. Where some of its own races also have no pick from
   anyone, the first page says so and offers to gather its endorsements (src/model/coverage.ts). */
const INDEX_FILE = path.join(BUNDLES, 'index.json');
if (fs.existsSync(INDEX_FILE)) {
  let idx = null;
  try { idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); } catch { err('bundle-unreadable', 'index.json'); }
  for (const [id, p] of Object.entries((idx && (LATER ? idx.later && idx.later.places : idx.places)) || {})) {
    if (LATER && !all.places.some((x) => x.id === id)) continue;
    if (!(p.local_sources > 0 && p.local_with_picks === 0) && !isThin(p)) continue;
    warn('place-thin', `${id}: ${p.local_sources} local sources, none with picks; ${p.local_races_with_picks} of its ${p.local_races} own races have a pick from anyone${!isThin(p) ? '' : p.local_picks_checked ? `. We looked hard for its picks on ${p.local_picks_checked.on}, so the guide says so and asks nothing.` : '. The first page offers to gather its endorsements.'}`);
  }
}

/* ---------- 8. our own words: no em dashes, no shouting ---------- */
// Our copy. Anything quoted from someone else (ballot wording, own_words quotes, names, URLs) is out of scope.
const OURS = new Set(['office_explainer', 'why_it_matters', 'scope_plain', 'plain_summary', 'yes_means', 'no_means', 'current_law', 'fiscal_impact',
  'confusing_wording_note', 'pass_threshold', 'background', 'model_plain', 'gotchas', 'answer', 'steps', 'mail_cutoff_advice', 'notes', 'zip_caveats',
  'lean_basis', 'why', 'note', 'rcv_how', 'who_gets_one', 'hours_note', 'same_day_notes', 'cure_process', 'signature_witness_rules', 'in_line_rule',
  'apparel_rule', 'phones_detail', 'notes_detail', 'still_possible_now', 'postage', 'no_id_option', 'smd_names_note', 'text', 'short', 'hours_short']);
const SKIP_PARENT = new Set(['official_title']);
const ACRONYMS = new Set(fs.existsSync(path.join(ROOT, 'scripts', 'acronyms.txt')) ? fs.readFileSync(path.join(ROOT, 'scripts', 'acronyms.txt'), 'utf8').split(/\s+/).filter(Boolean) : []);
// Names of groups and offices are written in caps by their owners (ISBA, TABOR). Tokens that occur in any name-like field are allowed.
const nameTokens = new Set();
const harvest = (s) => { for (const m of String(s || '').matchAll(/[A-Z][A-Z0-9&'’-]{1,}/g)) nameTokens.add(m[0].replace(/['’]S?$/, '')); };
[...all.endorsers].forEach((e) => { harvest(e.name); harvest(e.short); e.id.toUpperCase().split('-').forEach((t) => { if (t.length > 1) nameTokens.add(t); }); });
[...all.contests, ...all.measures].forEach((x) => { harvest(x.office); harvest(x.number); harvest(x.jurisdiction); harvest(x.district); harvest(x.official_title); });
all.contests.forEach((c) => (c.candidates || []).forEach((k) => harvest(k.name)));
const STRESS = /^(NOT|ONLY|MUST|NEVER|ALWAYS|TODAY|AGAINST|FAVOR|OPPOSITION|SUPPORT|OPPOSE|EVERY|ALL|ANY|ONE|TWO|THE|AND|FOR|NEW|CITY|VOTE|RECEIVED|POSTMARKED|NOON|DEADLINE|BEFORE|AFTER|YOUR|THIS|WITH|FROM|MEETS|DOES|STANDARDS|PERFORMANCE|ELECTION|EARLY|VOTING|BALLOT|IMPORTANT|WARNING|CANNOT)$/;
function stripQuoted(s) { return s.replace(/"[^"]*"|“[^”]*”|'[^']{4,}'|‘[^’]{4,}’/g, ' '); }
// Names written in caps by their owners. Add to scripts/acronyms.txt rather than here.
const NAME_PHRASES = /\bUSA TODAY\b|\bONE (?=Northside\b|People['’]s Campaign\b)/g; // ONE Northside and ONE People's Campaign are Chicago groups
function scanCopy(text, where) {
  if (!isStr(text)) return;
  const t = stripQuoted(text).replace(NAME_PHRASES, ' ');
  if (t.includes('\u2014')) err('copy-em-dash', `${where}: "...${t.slice(Math.max(0, t.indexOf('\u2014') - 25), t.indexOf('\u2014') + 25)}..."`);
  const toks = [...t.matchAll(/(?<![\w-])[A-Z][A-Z'’]{2,}(?![\w-])/g)].map((m) => m[0].replace(/['’]S?$/, ''));
  // Shouting: an ordinary English word in caps, or three caps words in a row. YES and NO are vote words, handled in the app.
  const stress = toks.filter((w) => STRESS.test(w) && !ACRONYMS.has(w));
  const run = /\b[A-Z]{3,}(?:\s+[A-Z]{3,}){2,}\b/.test(t);
  if (stress.length || run) err('copy-shouting', `${where}: ${[...new Set(stress)].slice(0, 5).join(' ') || t.match(/\b[A-Z]{3,}(?:\s+[A-Z]{3,}){2,}\b/)[0]}`);
  // Caps we cannot place: probably a name or acronym. Review once, then add it to scripts/acronyms.txt.
  const unknown = toks.filter((w) => !STRESS.test(w) && w.length >= 4 && !ACRONYMS.has(w) && !nameTokens.has(w) && w !== 'YES');
  if (unknown.length) warn('copy-caps-unreviewed', `${where}: ${[...new Set(unknown)].slice(0, 4).join(' ')}`);
}
function walk(o, where, key, quoted) {
  if (Array.isArray(o)) return o.forEach((v, i) => walk(v, `${where}[${i}]`, key, quoted));
  if (o && typeof o === 'object') {
    const q = quoted || o.is_quote === true;
    return Object.entries(o).forEach(([k, v]) => { if (!SKIP_PARENT.has(k) && !k.startsWith('_')) walk(v, `${where}.${k}`, k, q); });
  }
  if (typeof o === 'string' && OURS.has(key) && !quoted) scanCopy(o, where);
}
all.contests.forEach((c) => walk(c, `${c._f} ${c.id}`));
all.measures.forEach((m) => walk(m, `${m._f} ${m.id}`));
all.states.forEach((s) => walk(s, `states/${s.state}`));
all.places.forEach((p) => walk(p, `places/${p.id}`));
// The first page shows these names as written ("Pine Lawn, in St. Louis County"), keyed by ZIP, so walk skips them.
all.places.forEach((p) => Object.entries(p.zip_outside && typeof p.zip_outside === 'object' ? p.zip_outside : {}).forEach(([z, name]) => scanCopy(name, `places/${p.id}.zip_outside.${z}`)));
all.endorsers.forEach((e) => walk(e, `${e._f} ${e.id}`));

/* ---------- 9. common questions: quick answers and their buttons (Oct 20) ---------- */
// A situation's short answer is one sentence of 20 words at most, a gotcha's fix 15, a place's
// hours line 20. Every button goes to a URL this state file already holds: no new links.
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
const oneSentence = (t) => !/[.!?]\s+\S/.test(String(t).replace(/\b(U\.S|St|No|Mr|Mrs|Ms|Dr|a\.m|p\.m)\./g, '$1'));
function shortOk(t, max, where) {
  if (t == null) return;
  if (!isStr(t)) return;
  if (words(t) > max) err('help-short-long', `${where}: ${words(t)} words (max ${max}): "${t.slice(0, 60)}..."`);
  if (!oneSentence(t)) warn('help-short-sentences', `${where}: more than one sentence: "${t.slice(0, 60)}..."`);
}
for (const s of all.states) {
  const st = s.state || s._f;
  const r = s.registration || {};
  if (!isUrl(r.register_url)) warn('help-register-url', `${st}: no registration.register_url`);
  const known = new Set([r.check_url, r.register_url, r.register_url_source, s.election_day?.lookup_url, s.early_in_person?.lookup_url, s.mail_ballot?.tracking_url,
    s.mail_ballot?.drop_box_lookup_url, s.official_site?.url, ...(s.sources || []).map((x) => x && x.url)].filter(isStr).map((u) => u.trim()));
  (s.situations || []).forEach((x) => {
    if (!x) return;
    const where = `${st} situation ${x.id}`;
    shortOk(x.short, 20, where);
    (Array.isArray(x.actions) ? x.actions : []).forEach((a, i) => {
      if (!a || !isStr(a.url)) return;
      if (!known.has(a.url.trim()) && a.url.trim() !== (x.source || '').trim()) err('help-action-url', `${where} action ${i + 1}: ${a.url} is not a URL this state file already holds`);
      const n = words(a.label);
      if (n < 2 || n > 5) warn('help-action-label', `${where} action ${i + 1}: "${a.label}" is ${n} words (2 to 5)`);
      scanCopy(a.label, `${where} action ${i + 1}`);
    });
  });
  (s.gotchas || []).forEach((g, i) => { if (g && typeof g === 'object') shortOk(g.short, 15, `${st} gotcha ${i + 1}`); });
  // A button's link or label dated to change (Oct 30) keeps the same rules: a URL this state file already holds, 2 to 5 words.
  (s.dated || []).forEach((d) => {
    const m = d && /^situations\.([a-z_]+)\.actions\.\d+\.(url|label)$/.exec(d.path || '');
    if (!m) return;
    const where = `${st} dated ${d.path} from ${d.from}`;
    const x = (s.situations || []).find((y) => y && y.id === m[1]);
    if (m[2] === 'url' && !known.has(String(d.text).trim()) && String(d.text).trim() !== ((x && x.source) || '').trim()) err('help-action-url', `${where}: ${d.text} is not a URL this state file already holds`);
    if (m[2] === 'label') { const n = words(d.text); if (n < 2 || n > 5) warn('help-action-label', `${where}: "${d.text}" is ${n} words (2 to 5)`); }
  });
}
all.places.forEach((p) => shortOk(p.early_in_person?.hours_short, 20, `places/${p.id} early_in_person.hours_short`));
// A county's own quick answers, and text dated to change on its own date (Oct 28), keep the same limits.
const datedShort = (d, where) => { if (d && /\.short$/.test(d.path || '')) shortOk(d.text, /^gotchas\./.test(d.path) ? 15 : 20, `${where} dated ${d.path} from ${d.from}`); };
all.states.forEach((s) => (s.dated || []).forEach((d) => datedShort(d, s.state || s._f)));
all.places.forEach((p) => {
  (p.dated || []).forEach((d) => datedShort(d, `places/${p.id}`));
  (p.situations || []).forEach((x) => x && shortOk(x.short, 20, `places/${p.id} situation ${x.id}`));
});
all.endorsements.forEach((r) => walk(r, `${r._f} ${r.endorser_id}->${r.target_id}`));

/* ---------- 10. district maps (data/maps/{area}/{kind}.json + .topojson, Oct 21) ----------
   A map settles races by rule (office, scope, and the district its features name). Every rule must
   reach a race on one of the map's places' ballots: a rule nobody reads is a lie waiting to happen.
   And every race a rule claims must be named by some feature, or the map would call that race "not
   on your ballot" for every voter, hiding it from the ones it belongs to. */
const MAPS_DIR = path.join(DATA, 'maps');
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
if (fs.existsSync(MAPS_DIR)) {
  const byId = new Map(all.contests.map((c) => [c.id, c]));
  const placeById = new Map(all.places.map((p) => [p.id, p]));
  const fill = (tpl, p) => { let ok = true; const s = tpl.replace(/\{(\w+)\}/g, (_m, k) => { if (p[k] == null || p[k] === '') ok = false; return p[k] ?? ''; }); return ok ? s : null; };
  // As model/maps.ts compares them: parentheses, case and a seat ("Precinct 1, Place 2") set aside.
  const norm = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/,?\s+(?:position|place)\s+\d+$/, '');
  for (const area of fs.readdirSync(MAPS_DIR).sort()) {
    const dir = path.join(MAPS_DIR, area);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      const where = `maps/${area}/${f}`;
      const meta = load(path.join(dir, f));
      if (!meta) continue;
      const kind = path.basename(f, '.json');
      let topo = null;
      try { topo = JSON.parse(fs.readFileSync(path.join(dir, `${kind}.topojson`), 'utf8')); } catch { err('map-unreadable', `${where}: no readable ${kind}.topojson beside it`); continue; }
      const feats = ((topo.objects || {})[kind] || {}).geometries || [];
      const ballot = (meta.places || []).flatMap((id) => (placeById.get(id)?.contest_ids || []).map((cid) => byId.get(cid)).filter(Boolean));
      for (const r of Array.isArray(meta.settles) ? meta.settles : []) {
        let o, s;
        try { o = new RegExp(r.office, 'i'); s = r.scope ? new RegExp(r.scope, 'i') : null; } catch { err('map-rule-invalid', `${where}: ${JSON.stringify(r)}`); continue; }
        const hits = [...new Map(ballot.filter((c) => o.test(c.office || '') && (!s || s.test(c.scope_plain || ''))).map((c) => [c.id, c])).values()];
        if (!hits.length) { err('map-settles-nothing', `${where}: "${r.office}"${r.scope ? ` in "${r.scope}"` : ''} matches no race on ${(meta.places || []).join(', ')}`); continue; }
        const named = new Set(feats.map((g) => fill(r.district, g.properties || {})).filter(Boolean).map(norm));
        for (const c of hits) if (!named.has(norm(c.district))) err('map-race-unreachable', `${where}: ${c.id} (${c.district}) is claimed by "${r.office}", but no feature names "${norm(c.district)}", so the map would take it off every ballot`);
      }
      if (isoOk(meta.redistricted) && isoOk(meta.layer_dated) && meta.layer_dated < meta.redistricted) warn('map-older-than-redistricting', `${where}: lines dated ${meta.layer_dated}, last redistricted ${meta.redistricted}`);
      if (isoOk(meta.fetched) && daysBetween(meta.fetched, TODAY) > 30) warn('map-fetched-long-ago', `${where}: fetched ${meta.fetched}; counties split precincts before elections, so pull it again (node scripts/maps/pull.mjs ${area})`);
    }
  }
}

/* ---------- 11. Election Day vote centers (data/sites/{id}.json, Nov 3) ----------
   build-data checks each list's shape and points and skips a bad one (blocked above as build-skipped-file). Here:
   a list shorter than the county's own count, which could leave a closer site out of "Closest to your address",
   is reported; and a place's county that names a list must name one that exists. */
const SITES_DIR = path.join(DATA, 'sites');
const siteIds = new Set(fs.existsSync(SITES_DIR) ? fs.readdirSync(SITES_DIR).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)) : []);
for (const id of siteIds) {
  const j = load(path.join(SITES_DIR, `${id}.json`));
  if (!j || !Array.isArray(j.sites)) continue;
  if (Number.isInteger(j.count_official) && j.sites.length < j.count_official) warn('sites-short-of-official', `sites/${id}.json: ${j.sites.length} sites with points, the county lists ${j.count_official}`);
  if (Number.isInteger(j.count_official) && j.sites.length > j.count_official) err('sites-more-than-official', `sites/${id}.json: ${j.sites.length} sites, more than the ${j.count_official} the county lists`);
}
all.places.forEach((p) => (p.by_county || []).forEach((c) => {
  if (c && c.sites != null && !siteIds.has(String(c.sites))) err('sites-link-missing', `places/${p.id} by_county ${c.county}: sites "${c.sites}" has no data/sites/${c.sites}.json`);
}));

/* ---------- results sources (Nov 3, Phase 0 of the results view) ----------
   data/results-sources.json says where each state and county posts official results (build-data validates each row).
   Every state needs its own row; every place needs a row for at least one of its counties (DC's wards read DC's
   state row, since DC has no counties); a county the place lists with no row is reported (San Marcos's small parts
   of Caldwell and Guadalupe); and a county row no place reads is an error, since it would never show. A place's own
   results button (`lookups.results`, by_county too) that differs from its row's results_url is reported, so the
   two copies are checked by a person; on a later election it's an error, since a button copied from November's place
   opens November's page (Chicago's did; the review of #179). */
{
  const rf = path.join(DATA, 'results-sources.json');
  const rows = fs.existsSync(rf) ? ((load(rf) || {}).sources || []) : [];
  if (!rows.length) err('results-sources-missing', 'data/results-sources.json is missing or has no sources');
  const ckR = (x) => String(x).replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+county$/i, '').trim().toLowerCase();
  if (!LATER) for (const s of all.states) if (s.state && !rows.some((r) => r.kind === 'state' && r.state === s.state)) err('results-state-missing', `${s.state}: no state row in data/results-sources.json`);
  const read = new Set();
  for (const p of all.places) {
    const cty = rows.filter((r) => r.kind === 'county' && r.state === p.state);
    if (!cty.length) continue;
    const mine = (p.counties || []).map((c) => [c, cty.filter((r) => (r.counties || []).some((x) => ckR(x) === ckR(c)))]);
    mine.forEach(([, rs]) => rs.forEach((r) => read.add(r.id)));
    if (!mine.some(([, rs]) => rs.length)) err('results-place-missing', `places/${p.id}: none of its counties (${(p.counties || []).join(', ')}) has a row in data/results-sources.json`);
    else mine.filter(([, rs]) => !rs.length).forEach(([c]) => warn('results-county-missing', `places/${p.id}: county "${c}" has no row in data/results-sources.json; the state's page stands in`));
    const own = [[null, p.lookups && p.lookups.results], ...(p.by_county || []).map((c) => [c.county, c.lookups && c.lookups.results])];
    for (const [c, u] of own) {
      if (!u) continue;
      const rs = c ? cty.filter((r) => (r.counties || []).some((x) => ckR(x) === ckR(c))) : mine.flatMap(([, x]) => x);
      if (rs.length && !rs.some((r) => r.results_url === u)) (LATER ? err : warn)('results-url-differs', `places/${p.id}${c ? ` ${c}` : ''}: results button ${u} differs from data/results-sources.json (${rs.map((r) => r.results_url).join(', ')})`);
    }
  }
  for (const r of rows) if (r.kind === 'county' && !read.has(r.id)) err('results-row-unread', `results-sources ${r.id}: no place reads this county row (counties ${(r.counties || []).join(', ') || 'missing'})`);
}

/* ---------- a later election's own rules (Dec 25, 2026) ----------
   Who is on the ballot has to add up: a place names the November place it follows, a name is never both running and off,
   and a question asked in only some districts names races on that ballot, since the page works out who gets it from the
   voter's own ward (ballot.ts askedHere): one that names a ward with no race would never show to anyone. */
if (LATER) {
  const bare = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const p of all.places) {
    if (p.id !== `${p.of}${TAG}` || !fs.existsSync(path.join(ROOT, 'data', 'places', `${p.of}.json`))) err('later-place', `${p._f}: its id must be "<of>${TAG}", for a place in data/places`);
    if (!isStr(p.census_place)) warn('later-census-place', `${p._f}: no census_place, so a suburb's address on a shared ZIP gets this city's ballot`);
    const on = all.contests.filter((c) => (p.contest_ids || []).includes(c.id));
    const districts = new Set(on.map((c) => bare(c.district)).filter(Boolean));
    for (const m of all.measures.filter((x) => (p.measure_ids || []).includes(x.id) && x.only_in)) for (const x of m.only_in) if (!districts.has(bare(x.district))) err('asked-nowhere', `${m._f} ${m.id}: only_in names "${x.district}", which no race on ${p.id} is for`);
  }
  for (const c of all.contests) for (const o of c.off_ballot || []) if ((c.candidates || []).some((k) => k.name === o.name)) err('off-and-on', `${c._f} ${c.id}: ${o.name} is both running and off the ballot`);
}

/* ---------- when each place votes next (Dec 23) ----------
   data/next-elections.json (the shape: scripts/next-votes.mjs; build-data refuses a bad entry, which is an error here).
   A wrong day could cost someone their vote, so a day that isn't one those elections fall on (a Tuesday, a Saturday in
   Texas, a Thursday in Tennessee) is an error, and so is a day to register by that the state's own rules don't bear
   out (registerProblem: Illinois closes mail and online on different days) or an end to early voting that isn't Texas
   law's on that day (earlyProblem: it changes on Nov 2, 2027). A place with no entry says nothing on the
   page, and is reported, as is one whose last day has passed or that no one has looked at in 90 days: cities call
   special elections all year. */
if (!LATER) {
  const nf = path.join(DATA, 'next-elections.json'), entries = (fs.existsSync(nf) && (load(nf) || {}).places) || {};
  for (const p of all.places) {
    const e = entries[p.id];
    if (!e) { warn('next-vote-missing', `places/${p.id}: no entry in data/next-elections.json, so the page can't say when it votes next`); continue; }
    for (const d of e.days || []) {
      const wd = isoOk(d.date) ? new Date(`${d.date}T00:00:00Z`).getUTCDay() : null;
      if (wd !== null && !(wd === 2 || (p.state === 'TX' && wd === 6) || (p.state === 'TN' && wd === 4))) err('next-vote-weekday', `${p.id} ${d.date}: not a day elections fall on there`);
      const how = all.states.find((s) => s.state === p.state), bad = how && registerProblem(d, how);
      if (bad) err('next-vote-register', `${p.id} ${d.date}: ${bad}`);
      const early = earlyProblem(d, p.state);
      if (early) err('next-vote-early', `${p.id} ${d.date}: ${early}`);
    }
    if ((e.days || []).length && e.days.every((d) => d.date < TODAY)) warn('next-vote-past', `${p.id}: every day in data/next-elections.json has passed; find the next one`);
    if (isoOk(e.checked) && daysBetween(e.checked, TODAY) > 90) warn('next-vote-old', `${p.id}: last looked at ${e.checked}; look again for a special election or a moved date`);
  }
}

/* ---------- 12. the second check (Dec 21, 2026) ----------
   Kevin, Dec 13: a new place "goes to everyone after a second model checks it against those pages". A place not in
   GUIDE_PLACES (scripts/second-check-facts.mjs, the guide's places on Dec 21) needs data/second-checks/<id>.json from
   scripts/second-check.mjs whose verdict is pass, by a model that isn't Claude, and whose fact hash matches the facts
   the place brings today, so any edit to them after the check needs the check again. Places already in the guide are
   left alone. A record for a place that doesn't exist is reported. */
for (const x of secondCheckFindings(ROOT, undefined, LATER)) (x.sev === 'ERROR' ? err : warn)(x.rule, x.msg);

/* ---------- 13. what people already saved (Dec 24, 2026) ----------
   Saved picks and save links point at ids and names in the data, and the page drops one it can't find without a word.
   scripts/never-lose.json lists every one of them; losing one blocks (scripts/never-lose.mjs says what to do). */
if (!LATER && report && fs.existsSync(INDEX_FILE) && !found['bundle-missing'] && !found['bundle-unreadable']) {
  const { lost, fresh } = losses(kept(ROOT), holdings(ROOT));
  for (const l of lost) err('saved-pick-lost', l);
  if (fresh) warn('saved-pick-unlisted', `${fresh} new (places, races or sources) since scripts/never-lose.json was written: \`node scripts/never-lose.mjs --update\` protects them too (not in an Add a source pull request)`);
}

/* ---------- report with the ratchet ---------- */
// WARN rules ratchet by count. ERROR rules ratchet by exact finding, so fixing one old problem
// cannot hide a new one. {counts: {rule: n}, keys: {rule: [finding, ...]}}
const baseline = !LATER && fs.existsSync(BASELINE_FILE) ? JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) : { counts: {}, keys: {} };
if (args.includes('--update-baseline')) {
  const next = { counts: {}, keys: {} };
  for (const [r, m] of Object.entries(found).sort()) { if (RULE_SEV[r] === 'ERROR') next.keys[r] = [...m].sort(); else next.counts[r] = m.length; }
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(next, null, 1) + '\n');
  console.log(`check-data: baseline written (${Object.keys(next.counts).length} warning rules by count, ${Object.keys(next.keys).length} error rules by finding).`);
  process.exit(0);
}
let blocked = 0;
for (const [rule, msgs] of Object.entries(found).sort()) {
  const sev = RULE_SEV[rule];
  const known = new Set((baseline.keys || {})[rule] || []);
  const fresh = sev === 'ERROR' ? msgs.filter((m) => !known.has(m)) : msgs.length > ((baseline.counts || {})[rule] ?? 0) ? msgs : [];
  if (fresh.length && sev === 'ERROR') blocked++;
  const tag = fresh.length ? (sev === 'ERROR' ? 'ERROR' : 'WARN ') : 'known';
  console.log(`${tag}  ${rule}: ${msgs.length}${fresh.length && sev === 'ERROR' ? ` (${fresh.length} new)` : ''}`);
  if (fresh.length || ALL) for (const m of (ALL ? msgs : fresh).slice(0, ALL ? 1e9 : 8)) console.log(`        ${m}`);
  if (!ALL && fresh.length > 8) console.log(`        ... ${fresh.length - 8} more (--all)`);
}
for (const rule of new Set([...Object.keys(baseline.counts || {}), ...Object.keys(baseline.keys || {})])) if (!found[rule]) console.log(`fixed  ${rule}: now zero (run --update-baseline to lock it in)`);
console.log(`check-data${LATER ? ` (${LATER})` : ''}: ${all.contests.length} contests, ${all.measures.length} measures, ${all.endorsers.length} endorsers, ${all.endorsements.length} endorsements, ${all.places.length} places, ${all.states.length} states. ${blocked ? `${blocked} error rules have new findings.` : 'No new errors.'}`);
// The later elections, each in its own run; one that fails fails this.
let later = 0;
if (!LATER) for (const day of laterDays(ROOT)) {
  console.log('');
  try { execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { env: { ...process.env, VG_ELECTION: day }, stdio: 'inherit' }); } catch { later++; }
}
process.exit(blocked || later ? 1 : 0);
