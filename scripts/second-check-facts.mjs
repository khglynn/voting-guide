/*
 * second-check-facts: which facts a new place brings, each with the pages it cites, and one hash over them.
 * Shared by scripts/second-check.mjs (which asks a second model about them) and scripts/check-data.mjs (whose
 * `second-check` rule holds a new place until a passing record's hash matches its data today). Both must gather
 * the same facts from the same data, so this file is the only copy of the rules below. No dependencies.
 *
 * A place "brings" (computed from the working tree alone, so CI gets the same answer as the builder):
 *   - its own fields that carry a URL: the county office and its phone lines (cited by `source`, or by `url`),
 *     early voting and mail facts, situations, heads-ups, and every link it hands a voter (sample ballot, lookups,
 *     district finders, its `sources` list), each a "link" fact: the page is what the field says it is;
 *   - when it votes next (its entry in data/next-elections.json): each election day and what's on it, the days to
 *     register and vote early, and its ballot lookup. An entry with no day says nothing on the page, so brings nothing;
 *   - the races and measures on its ballot that no place in GUIDE_PLACES already lists (a new state's statewide
 *     items count too): the ballot line and candidates, incumbency, scope_plain and why_it_matters, each
 *     candidate's background, own words, website and official reviews, a measure's title, summary, what yes and
 *     no mean, current law, fiscal impact, threshold and both sides' cases, and explainer links;
 *     (and, on a later election's ballot, who filed and is off it, and whose challenge is open);
 *   - endorsement rows that target one of those new items, and every row on its ballot from a source new with it
 *     (an endorser whose `geography` names the place, or its state, and no place in GUIDE_PLACES).
 * Left out on purpose: anything with no URL to check against (zip_caveats, notes, dated text, office_explainer,
 * ZIP lists), an endorsement row's `why` and `date` (our note about the pick, not the pick), rows marked
 * unreadable, League of Women Voters links (one generic page per state), and shared data a place in GUIDE_PLACES
 * already lists, which was checked when that place went in.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/* The places in the guide on Dec 21, 2026, when the second check began. These are left alone; any place not in
   this list must carry a passing, current record in data/second-checks/ (check-data's `second-check` rule). Never
   add a new place here to get it past the gate: run the check instead. */
export const GUIDE_PLACES = Object.freeze([
  'allen-tx', 'atlanta-ga', 'aurora-co', 'austin-hays-tx', 'austin-tx', 'austin-williamson-tx', 'ballwin-mo', 'baltimore-md',
  'beverly-hills-ca', 'boulder-co', 'burbank-ca', 'callicoon-ny', 'chicago-il', 'clayton-mo', 'columbia-tn', 'culver-city-ca',
  'dallas-tx', 'dana-point-ca', 'dc-ward-1', 'dc-ward-2', 'dc-ward-3', 'dc-ward-4', 'dc-ward-5', 'dc-ward-6', 'dc-ward-7',
  'dc-ward-8', 'denver-co', 'englewood-co', 'fullerton-ca', 'glendale-ca', 'houston-tx', 'lakewood-co', 'long-beach-ca',
  'los-angeles-ca', 'malibu-ca', 'mobile-al', 'mount-pleasant-tn', 'nashville-tn', 'nyc-bronx-ny', 'nyc-brooklyn-ny',
  'nyc-manhattan-ny', 'nyc-queens-ny', 'nyc-staten-island-ny', 'orlando-fl', 'pasadena-ca', 'pensacola-fl', 'pflugerville-tx',
  'philadelphia-pa', 'pittsburgh-pa', 'portland-or', 'round-rock-tx', 'san-antonio-tx', 'san-diego-ca', 'san-francisco-ca',
  'san-marcos-tx', 'santa-clarita-ca', 'santa-monica-ca', 'seattle-wa', 'st-louis-city-mo', 'tallahassee-fl', 'torrance-ca',
  'webster-groves-mo', 'west-hollywood-ca',
]);

/* A later election's places and their records sit in its own folder (data/elections/<day>/), and its day ends their ids. */
export const dayOf = (id) => (/-(\d{4}-\d{2}-\d{2})$/.exec(id || '') || [])[1] || null;
export const laterDays = (root) => { const d = path.join(root, 'data', 'elections'); return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort() : []; };
const dataDir = (day) => path.join('data', ...(day ? ['elections', day] : []));
export const recordsDir = (id) => path.join(dataDir(dayOf(id)), 'second-checks');

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v) => isStr(v) && /^https?:\/\/\S+\.\S+/i.test(v.trim());
const listOf = (j, key) => (Array.isArray(j) ? j : j && Array.isArray(j[key]) ? j[key] : j && j.id ? [j] : []);

/* ---------- the data, read the way check-data reads it ---------- */
export function loadData(root, day = null) {
  const DATA = path.join(root, dataDir(day));
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const jsons = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f)) : []);
  const d = { places: new Map(), next: new Map(Object.entries((read(path.join(DATA, 'next-elections.json')) || {}).places || {})), items: new Map(), endorsers: new Map(), rows: [] };
  for (const f of jsons(path.join(DATA, 'places'))) { const p = read(f); if (p && isStr(p.id) && !d.places.has(p.id)) d.places.set(p.id, p); }
  for (const kind of ['contests', 'measures']) {
    for (const f of jsons(path.join(DATA, kind))) {
      const base = path.basename(f, '.json');
      for (const x of listOf(read(f), kind)) {
        if (!x || !isStr(x.id) || d.items.has(x.id)) continue; // the first wins, as in the build; check-data reports the duplicate
        d.items.set(x.id, { ...x, _kind: kind === 'contests' ? 'contest' : 'measure', _statewide: isStr(x.state) && base.toLowerCase().startsWith(`${x.state.toLowerCase()}-statewide`) });
      }
    }
  }
  for (const f of jsons(DATA)) {
    const base = path.basename(f);
    if (/^endorsers-/.test(base)) for (const e of listOf(read(f), 'endorsers')) { if (e && isStr(e.id) && !d.endorsers.has(e.id)) d.endorsers.set(e.id, e); }
    // Rows the Add a source lane writes (endorsements-src-<id>.json) are marked: they have that lane's own judge, its
    // sentence-on-the-page check and a data review, so they're never a city's facts (the review of #162).
    else if (/^endorsements-/.test(base)) for (const r of listOf(read(f), 'endorsements')) if (r && typeof r === 'object') d.rows.push(/^endorsements-src-/.test(base) ? { ...r, _sourceLane: true } : r);
  }
  return d;
}

/* ---------- what is new with a place ---------- */
const placeItems = (p) => [...(Array.isArray(p.contest_ids) ? p.contest_ids : []), ...(Array.isArray(p.measure_ids) ? p.measure_ids : [])].filter(isStr);

/* Everything on the place's ballot: what it lists, and its state's statewide items (the app shows those to everyone in the state). */
export function ballotOf(place, data) {
  const ids = new Set(placeItems(place).filter((id) => data.items.has(id)));
  for (const [id, x] of data.items) if (x._statewide && x.state === place.state) ids.add(id);
  return ids;
}

/* The places a place is measured against: the guide's places as of the freeze, other than itself. */
const others = (placeId, data, guide) => guide.filter((id) => id !== placeId && data.places.has(id)).map((id) => data.places.get(id));

export function newItemsOf(place, data, guide = GUIDE_PLACES) {
  const before = others(place.id, data, guide);
  const listed = new Set(before.flatMap(placeItems));
  const states = new Set(before.map((p) => p.state));
  return [...ballotOf(place, data)].filter((id) => !listed.has(id) && !(data.items.get(id)._statewide && states.has(place.state)));
}

/* An endorser new with this place: its geography names the place or its state, and no place in the guide before it. */
export function newEndorsersOf(place, data, guide = GUIDE_PLACES) {
  const before = others(place.id, data, guide);
  const reaches = (e, p) => (Array.isArray(e.geography) ? e.geography : []).some((g) => g === p.id || g === p.state);
  return new Set([...data.endorsers.values()].filter((e) => reaches(e, place) && !before.some((p) => reaches(e, p))).map((e) => e.id));
}

/* ---------- facts ---------- */
// Not facts: our bookkeeping, and fields gathered elsewhere or left out on purpose (see the header).
const META = /^(?:_.*|id|confidence|.*_confidence|verified_on|last_verified|is_quote|lwv_status|lwv_url|sites|zips|county_fips|zip_outside|applies_to|until_address)$/;
const SOURCE_KEY = /^(?:source|.*_source)$/;
const LINK_WORDS = {
  sample_ballot_url: 'the sample ballot page', early_in_person: 'where to vote early', election_day: 'where to vote on Election Day',
  election_day_waits: 'Election Day wait times', results: 'election results', drop_box: 'mail ballot drop boxes', tracking: 'mail ballot tracking',
  lookup_url: 'a lookup for this', anc_locator_url: 'a lookup for your ANC', registration_lookup_url: 'a voter registration lookup',
  sample_ballots_url: 'sample ballots', register_url: 'voter registration', check_url: 'a voter registration check', rcv_url: 'how ranked-choice voting works',
};
const scalar = (v) => v == null || ['string', 'number', 'boolean'].includes(typeof v);
const urls = (...vs) => [...new Set(vs.flat().filter(isUrl).map((u) => u.trim()))];

function placeFacts(place) {
  const out = [];
  const about = `${place.label || place.id}, ${place.state}`;
  // Each object with something to say becomes one fact. Its citation is its own `source` (or `*_source`); failing
  // that, the nearest object above it that has one (an office's phone lines cite the office's page); failing that,
  // its own `url` (a district finder, an item in `sources`). Other URL fields are links, each its own fact.
  const walk = (node, at, inherited) => {
    if (Array.isArray(node)) { node.forEach((v, i) => { if (v && typeof v === 'object') walk(v, `${at}[${i}]`, inherited); }); return; }
    if (!node || typeof node !== 'object') return;
    const own = urls(Object.entries(node).filter(([k, v]) => SOURCE_KEY.test(k) && isUrl(v)).map(([, v]) => v));
    const says = {};
    const links = [];
    for (const [k, v] of Object.entries(node)) {
      if (META.test(k) || SOURCE_KEY.test(k)) continue;
      if (isUrl(v)) { if (k !== 'url') links.push([k, v.trim()]); continue; }
      if (scalar(v) && v !== null && v !== '') says[k] = v;
      else if (Array.isArray(v) && v.length && v.every((x) => scalar(x) && !isUrl(x))) says[k] = v;
    }
    const url = isUrl(node.url) ? node.url.trim() : null;
    // With its own source, the object is a fact and its `url` (an office's site) one more page to check it on. With
    // only a `url`, the object describes that link (a district finder, an item in `sources`, a button's label). With
    // neither, it is a fact on the page cited above it.
    const kind = own.length || !url ? 'fact' : 'link';
    const cites = own.length ? urls(own, url) : url ? [url] : inherited;
    if (at && Object.keys(says).length && cites.length) out.push({ id: `place:${place.id}/${at}`, kind, what: `${about}: ${at}`, says: kind === 'link' ? { place: about, ...says } : says, cites });
    for (const [k, u] of links) out.push({ id: `place:${place.id}/${at ? `${at}.` : ''}${k}`, kind: 'link', what: `${about}: ${at ? `${at}.` : ''}${k}`, says: { place: about, field: `${at ? `${at}.` : ''}${k}`, is: LINK_WORDS[k] || k.replace(/_/g, ' ') }, cites: [u] });
    for (const [k, v] of Object.entries(node)) if (!META.test(k) && v && typeof v === 'object') walk(v, at ? `${at}.${k}` : k, cites);
  };
  // The place's own top-level text (label, counties, ZIP notes) cites nothing, so the walk starts on its fields.
  for (const [k, v] of Object.entries(place)) {
    if (META.test(k) || ['label', 'state', 'counties', 'contest_ids', 'measure_ids', 'superseded_statewide_placeholders', 'local_picks_checked', 'dated'].includes(k)) continue;
    if (isUrl(v)) out.push({ id: `place:${place.id}/${k}`, kind: 'link', what: `${about}: ${k}`, says: { place: about, field: k, is: LINK_WORDS[k] || k.replace(/_/g, ' ') }, cites: [v.trim()] });
    else if (v && typeof v === 'object') walk(v, k, []);
  }
  return out;
}

/* When the place votes next (data/next-elections.json; the fields are atop scripts/next-votes.mjs). The day and what's
   on it are one fact, the days to register and vote early another, since those are often on the state's calendar. */
const WHO = { all: 'every voter in the place, or nearly', part: 'only some of its voters', party: 'only voters registered in a party (a primary)' };
const MAIL = { will: 'ballots_are_mailed_on', may: 'first_day_ballots_may_be_mailed', starts: 'voting_by_mail_starts' };
function nextFacts(place, entry) {
  const out = [], about = `${place.label || place.id}, ${place.state}`, base = `place:${place.id}/next_vote`;
  for (const d of (entry && entry.days) || []) {
    const what = `${about}: votes next ${d.date}`, says = { place: about, election_day: d.date };
    out.push({ id: `${base}/${d.date}`, kind: 'fact', what, says: { ...says, on_the_ballot: d.what, who_votes: WHO[d.who] || d.who, ...(d.if_needed ? { only_if_a_runoff_is_needed: true } : {}) }, cites: urls(d.source) });
    const dates = {
      ...(d.register_by ? { [d.register_online ? 'last_day_to_register_by_mail' : 'last_day_to_register_in_advance']: d.register_by } : {}), ...(d.register_online ? { last_day_to_register_online: d.register_online } : {}),
      ...(d.early_start ? { [MAIL[d.mail] || 'early_voting_starts']: d.early_start } : {}), ...(d.early_end ? { early_voting_ends: d.early_end } : {}),
    };
    if (Object.keys(dates).length) out.push({ id: `${base}/${d.date}/dates`, kind: 'fact', what: `${what}: registration and early voting`, says: { ...says, ...dates }, cites: urls(d.dates_source, d.source) });
  }
  if (out.length && entry.lookup) out.push({ id: `${base}/lookup`, kind: 'link', what: `${about}: where to see the next ballot`, says: { place: about, is: entry.lookup.label }, cites: urls(entry.lookup.url) });
  return out;
}

const raceName = (x) => (x._kind === 'measure'
  ? [x.jurisdiction, x.number].filter(isStr).join(' ')
  : [x.office, x.seat_label || x.district].filter(isStr).join(', ')) + (x.state ? ` (${x.state})` : '');
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] != null && o[k] !== '').map((k) => [k, o[k]]));

function itemFacts(x) {
  const out = [];
  const race = raceName(x);
  const base = `${x._kind}:${x.id}`;
  const srcs = urls((Array.isArray(x.sources) ? x.sources : []).map((s) => (typeof s === 'string' ? s : s && s.url)));
  const add = (id, kind, what, says, cites) => { if (cites.length && Object.keys(says).length) out.push({ id, kind, what, says, cites }); };
  for (const [i, e] of (Array.isArray(x.explainers) ? x.explainers : []).entries()) if (e && isUrl(e.url)) add(`${base}/explainers[${i}]`, 'link', `${race}: explainer ${i + 1}`, { is: `an article about ${race}`, ...pick(e, ['source', 'title']) }, [e.url.trim()]);
  if (x._kind === 'contest') {
    const names = (Array.isArray(x.candidates) ? x.candidates : []).filter((k) => k && isStr(k.name)).map((k) => k.name.trim());
    add(base, 'fact', `${race}: the race and its candidates`, { ...pick(x, ['office', 'district', 'seat_label', 'jurisdiction', 'vote_for', 'is_retention']), candidates: names }, srcs);
    add(`${base}/incumbent`, 'fact', `${race}: who holds it now`, pick(x, ['incumbent', 'open_seat', 'term_years']), srcs);
    for (const k of ['scope_plain', 'why_it_matters']) if (isStr(x[k])) add(`${base}/${k}`, 'fact', `${race}: ${k}`, { [k]: x[k] }, srcs);
    if (Array.isArray(x.off_ballot) && x.off_ballot.length) add(`${base}/off_ballot`, 'fact', `${race}: filed, and off the ballot`, { off_the_ballot: x.off_ballot.map((o) => `${o.name}: ${o.why}`) }, srcs);
    if (x.ranked_choice === true) add(`${base}/ranked_choice`, 'fact', `${race}: ranked choice`, pick(x, ['ranked_choice', 'rank_up_to', 'winners']), urls(x.rcv_url, srcs));
    if (x.how_to_find_yours && isUrl(x.how_to_find_yours.url)) add(`${base}/how_to_find_yours`, 'link', `${race}: how to find yours`, { is: `a lookup for which ${x.office || 'district'} is yours`, ...pick(x.how_to_find_yours, ['label', 'text']) }, [x.how_to_find_yours.url.trim()]);
    for (const k of x.candidates || []) {
      if (!k || !isStr(k.name)) continue;
      const who = `${race}: ${k.name.trim()}`;
      const kb = `${base}/${k.name.trim()}`;
      add(kb, 'fact', `${who} (party, incumbent)`, { race, name: k.name.trim(), ...pick(k, ['party', 'incumbent']), ...(k.challenged === true ? { an_objection_to_them_is_still_open: true } : {}) }, srcs);
      if (isStr(k.background)) add(`${kb}/background`, 'fact', `${who}: background`, { name: k.name.trim(), background: k.background }, Array.isArray(k.background_sources) && k.background_sources.length ? urls(k.background_sources) : srcs);
      if (isUrl(k.website)) add(`${kb}/website`, 'link', `${who}: website`, { is: `the campaign or official website of ${k.name.trim()}, candidate for ${race}` }, [k.website.trim()]);
      (Array.isArray(k.own_words) ? k.own_words : []).forEach((o, i) => { if (o && isStr(o.text)) add(`${kb}/own_words[${i}]`, 'fact', `${who}: in their own words ${i + 1}`, { name: k.name.trim(), ...pick(o, ['text', 'is_quote', 'source_label']) }, urls(o.source)); });
      (Array.isArray(k.evaluations) ? k.evaluations : []).forEach((v, i) => {
        if (!v || typeof v !== 'object') return;
        const says = { name: k.name.trim(), ...pick(v, ['by', 'rating', 'vote', 'noted_strength', 'noted_concern']) };
        if (v.survey && typeof v.survey === 'object') says.survey = pick(v.survey, ['question', 'attorneys', 'non_attorneys']);
        add(`${kb}/evaluations[${i}]`, 'fact', `${who}: official review ${i + 1}`, says, urls(v.url, v.survey && v.survey.report_url));
      });
    }
  } else {
    const cites = urls(x.official_text_url, x.official_guide_url, srcs);
    add(base, 'fact', `${race}: the measure and its ballot title`, pick(x, ['jurisdiction', 'number', 'official_title']), cites);
    // Who is asked it, in the words a list uses ("Ward 29, precincts 4, 5"; the code 29004 is its precinct 4). A wrong one shows it to the wrong voters.
    if (Array.isArray(x.only_in)) add(`${base}/only_in`, 'fact', `${race}: where it is asked`, { ...pick(x, ['number', 'official_title']), asked_only_of_voters_in: x.only_in.map((o) => `${o.district}${o.precincts ? `, precincts ${o.precincts.map((p) => Number(p.slice(-3))).join(', ')}` : ', every precinct'}`) }, cites);
    for (const k of ['plain_summary', 'yes_means', 'no_means', 'current_law', 'fiscal_impact', 'pass_threshold', 'confusing_wording_note']) if (isStr(x[k])) add(`${base}/${k}`, 'fact', `${race}: ${k}`, { [k]: x[k] }, cites);
    for (const side of ['supporters_case', 'opponents_case']) { const c = x[side]; if (c && isStr(c.text)) add(`${base}/${side}`, 'fact', `${race}: ${side}`, { measure: race, [side]: c.text }, urls(c.source)); }
  }
  return out;
}

function rowFact(r, data) {
  const e = data.endorsers.get(r.endorser_id);
  const x = data.items.get(r.target_id);
  if (!x || !isUrl(r.url) || r.unreadable === true) return null;
  const who = (e && e.name) || r.endorser_id;
  const race = raceName(x);
  const id = `endorsement:${r.endorser_id}>${r.target_id}${isStr(r.choice) ? `>${r.choice.trim()}` : ''}`;
  if (r.status === 'endorsed') return { id, kind: 'fact', what: `${who} on ${race}: ${r.choice}`, says: { endorser: who, race, picks: r.choice }, cites: [r.url.trim()] };
  if (r.status === 'no_position') return { id, kind: 'fact', what: `${who} on ${race}: took no stand`, says: { endorser: who, race, took_no_stand: true }, cites: [r.url.trim()] };
  if (r.status === 'not_found') return { id, kind: 'absence', what: `${who} on ${race}: no pick`, says: { endorser: who, race, has_no_pick_here: true }, cites: [r.url.trim()] };
  return null;
}

/* Every fact a place brings, sorted by id. Throws when the place doesn't exist. */
export function gatherFacts(placeId, data, guide = GUIDE_PLACES) {
  const place = data.places.get(placeId);
  if (!place) throw new Error(`no data/places/${placeId}.json`);
  const fresh = newItemsOf(place, data, guide);
  const freshSet = new Set(fresh);
  const sources = newEndorsersOf(place, data, guide);
  const ballot = ballotOf(place, data);
  const facts = [...placeFacts(place), ...nextFacts(place, data.next.get(placeId)), ...fresh.flatMap((id) => itemFacts(data.items.get(id)))];
  for (const r of data.rows) if (!r._sourceLane && (freshSet.has(r.target_id) || (sources.has(r.endorser_id) && ballot.has(r.target_id)))) { const f = rowFact(r, data); if (f) facts.push(f); }
  // Two rows with one id (a file repeats a row) are one fact: the first, as the build keeps it.
  const byId = new Map();
  for (const f of facts) if (!byId.has(f.id)) byId.set(f.id, f);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/* Canonical JSON: keys sorted at every level, so the hash never depends on how a file orders its fields. */
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
/* One fact's own hash (what it says and what it cites), and the hash of the whole set, which a record must match. */
export const factHash = (f) => sha(canon({ id: f.id, kind: f.kind, says: f.says, cites: f.cites })).slice(0, 16);
export const factsHash = (facts) => `sha256:${sha(canon(facts.map((f) => ({ id: f.id, kind: f.kind, says: f.says, cites: f.cites }))))}`;

/* check-data's `second-check` rule: every place not in `guide` needs a record that holds (recordProblem); a record
   for no place is reported. Returns [{sev, rule, msg}]. */
export function secondCheckFindings(root, guide = GUIDE_PLACES, day = null) {
  const out = [];
  const RECORDS_DIR = path.join(dataDir(day), 'second-checks');
  const recDir = path.join(root, RECORDS_DIR);
  const recs = fs.existsSync(recDir) ? fs.readdirSync(recDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
  const data = loadData(root, day);
  for (const id of [...data.places.keys()].filter((x) => !guide.includes(x)).sort()) {
    const run = `node scripts/second-check.mjs ${id}`;
    const f = path.join(recDir, `${id}.json`);
    if (!fs.existsSync(f)) { out.push({ sev: 'ERROR', rule: 'second-check', msg: `places/${id}: new since Dec 21, 2026 and not checked by a second model yet: run \`${run}\` and commit ${RECORDS_DIR}/${id}.json` }); continue; }
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { rec = null; }
    const why = recordProblem(rec, gatherFacts(id, data, guide), RECORDS_DIR);
    if (why) out.push({ sev: 'ERROR', rule: 'second-check', msg: `places/${id}: ${why}. Run \`${run}\`, fix what it can't confirm, and commit ${RECORDS_DIR}/${id}.json` });
  }
  for (const id of recs) if (!data.places.has(id)) out.push({ sev: 'WARN', rule: 'second-check-orphan', msg: `${RECORDS_DIR}/${id}.json: no place ${id}` });
  return out;
}

/* The places whose record passed but whose facts have changed since (a later edit to a checked city's own data):
   `second-check.mjs --stale` checks just these again, so a lane that edits data can keep the gate green in one step
   (the review of #162). A place never checked, or one whose check failed, isn't stale: it needs its builder. */
export function stalePlaces(root, guide = GUIDE_PLACES) {
  return [null, ...laterDays(root)].flatMap((day) => {
    const data = loadData(root, day);
    return [...data.places.keys()].filter((x) => !guide.includes(x)).sort().filter((id) => {
      let rec = null;
      try { rec = JSON.parse(fs.readFileSync(path.join(root, recordsDir(id), `${id}.json`), 'utf8')); } catch { return false; }
      return rec && rec.verdict === 'pass' && rec.facts_hash !== factsHash(gatherFacts(id, data, guide));
    });
  });
}

/* What check-data says about one record against the data today: null when it holds, else the reason. */
export function recordProblem(record, facts, dir = path.join('data', 'second-checks')) {
  if (!record || typeof record !== 'object') return 'the record is not readable JSON';
  const own = [record.model, ...(Array.isArray(record.facts) ? record.facts : []).map((f) => f && f.model).filter(Boolean)].find((m) => !isStr(m) || /claude|anthropic|opus|sonnet|haiku|fable/i.test(m));
  if (!isStr(record.model) || own) return `it was checked by "${own || 'no model'}", not a second model family`;
  if (record.verdict !== 'pass') {
    const n = Array.isArray(record.facts) ? record.facts.filter((f) => f && f.verdict !== 'supported').length : 0;
    return `its last check failed${n ? ` (${n} facts not confirmed: see ${dir}/${record.place}.json)` : ''}`;
  }
  if (!Array.isArray(record.facts) || record.facts.some((f) => !f || f.verdict !== 'supported')) return 'it says pass but lists a fact that is not supported';
  if (record.facts_hash !== factsHash(facts)) return `its facts have changed since it was checked on ${record.checked_on || 'an unknown day'}`;
  return null;
}
