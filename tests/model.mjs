#!/usr/bin/env node
/*
 * Model tests: the contracts the views must never break, checked without a browser.
 *
 *   npm run data && node tests/model.mjs        (reads the built bundles in public/data/)
 *
 * Loads the real TypeScript modules through Vite's SSR loader (no new dependencies) and feeds
 * them the real data bundles. What it guards:
 *   - the save link: v1 and v2 formats byte for byte, the pinned pre-ranked-choice v1 link from
 *     the live site, round trips, the optional notMine field, the lens recipe (11th field) and how
 *     an older client reads it
 *   - normalizeRanks migrations, rank order, ranked races never filled by a bulk action
 *   - district filtering and the "every voter sees each seat" rule
 *   - lens membership, the verdict for every state of a lineup, the bulk fills and their undo
 * Exit code 1 if anything fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');
if (!fs.existsSync(path.join(DATA, 'index.json'))) {
  console.error('No built data. Run `npm run data` first.');
  process.exit(2);
}
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const INDEX = read('index.json');
/* Every check runs on one fixed day unless it sets its own (Nov 3): the app reads `?today=` and `?now=` from location,
   and with none it read the real clock, so once the polls closed on Election Day the checks written for a ballot still
   voting (the bar's count, My plan) failed on main. Oct 28, before Election Day, so no check depends on the time of
   day; the results phases have their own checks at explicit dates and times. The e2e pins its own date the same way. */
if (!('location' in globalThis)) Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { search: '?today=2026-10-28', origin: 'http://x', pathname: '/', hostname: 'localhost', host: 'localhost', href: 'http://x/?today=2026-10-28', hash: '' } });

const vite = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
const load = (p) => vite.ssrLoadModule(p);
const st = await load('/src/state.ts');
const bl = await load('/src/ballot.ts');
const util = await load('/src/util.ts');
const geo = await load('/src/geo.ts');
const common = await load('/src/views/common.ts');
const mods = {};
for (const m of ['lens', 'tally', 'bulk', 'judges', 'labels', 'plan', 'address', 'coverage', 'adds', 'search', 'sites']) {
  const f = path.join(ROOT, 'src', 'model', `${m}.ts`);
  if (fs.existsSync(f)) mods[m] = await load(`/src/model/${m}.ts`);
}
/* The string views the ledger paints (no DOM needed to build their HTML). */
const views = {};
for (const v of ['ledger', 'cheat', 'open', 'lens', 'mast', 'setup', 'pass', 'planstrip', 'shelf', 'coverage', 'adds']) views[v] = await load(`/src/views/${v}.ts`);
views.errors = await load('/src/errors.ts'); // not a view: the errors a problem report sends along (the shelf reads it)
views.scrub = await load('/src/scrub.ts'); // not a view: what a crash report may carry (sentry.ts runs every event through it)

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };
{
  // A crash while the page's own bundle starts up leaves that bundle unusable to anything that imports it, so the crash
  // reporter takes what it needs from errors.ts by hand (Deps) and never imports the page's code (Dec 23: it did once).
  const from = (f) => [...fs.readFileSync(path.join(ROOT, 'src', f), 'utf8').matchAll(/^(?:import|export)\b(?! type\b)[^;]*?from '([^']+)'/gm)].map((m) => m[1]);
  check('crash reports: the reporter imports nothing of the page’s', from('sentry.ts').sort().join() === './scrub,@sentry/browser' && !from('scrub.ts').length, `${from('sentry.ts')} | ${from('scrub.ts')}`);
}

/* Build a ballot the way the app does and make it the current one. */
function open(stCode, placeIds, b = null) {
  const sb = read(`state-${stCode}.json`);
  const pbs = placeIds.map((id) => read(`place-${id}.json`));
  const ballot = bl.buildBallot(sb, pbs);
  st.S.ballot = ballot;
  st.S.b = b || st.emptyBallotState('');
  return ballot;
}
/* The same, with its dated text as it reads on `day`. A check about something else compares with the file's own
   text, so it must not change with the day CI runs (Oct 30: Florida's answers switch on Nov 1 and 2); the dated
   lines have their own checks ("stale lines" in model-ledger.mjs). */
function openOn(day, stCode, placeIds) {
  const ballot = open(stCode, placeIds);
  ballot.howto = mods.plan.localHowto(ballot.stateHowto, ballot.places, ballot.county, day);
  return ballot;
}
const head = (link) => st.parseShareHead(link);

/* ---------- 0. the address lookup adds the state and ZIP the guide already knows ---------- */
{
  const w = geo.withPlace;
  check('Address: a bare street gets the state and ZIP', w('2 Main St', 'TX', '78701') === '2 Main St, TX 78701', w('2 Main St', 'TX', '78701'));
  check('Address: a street with a city gets the state and ZIP after it', w('2 Main St, Austin', 'TX', '78701') === '2 Main St, Austin, TX 78701');
  check('Address: one that ends in a ZIP is left alone', w('2 Main St, Austin, TX 78702', 'TX', '78701') === '2 Main St, Austin, TX 78702');
  check('Address: one that ends in the state gets only the ZIP', w('2 Main St Austin TX', 'TX', '78701') === '2 Main St Austin TX 78701' && w('2 Main St, Austin, Texas', 'TX', '78701') === '2 Main St, Austin, Texas 78701');
  check('Address: with no ZIP known, the state alone', w('2 Main St', 'CO', null) === '2 Main St, CO');
  check('Address: trailing commas and spaces are trimmed', w('2 Main St, ', 'CO', '80205') === '2 Main St, CO 80205');
}

/* ---------- 0b. a publication sided only by its own mission sits with the groups, off by default ---------- */
{
  const lens = await load('/src/model/lens.ts');
  const b = open('CA', ['los-angeles-ca']);
  const knock = b.endorsers.find((e) => e.id === 'knock-la');
  const ids = (k) => lens.chipMembers(b, k).map((e) => e.id);
  check('Lens: Knock LA is off by default', !!knock && knock.default_on === false, JSON.stringify(knock && { d: knock.default_on, k: knock.lean_basis_kind }));
  check('Lens: Knock LA is a progressive group, not a newspaper', ids('progressive').includes('knock-la') && !ids('papers').includes('knock-la'));
  check('Lens: papers rated from outside stay in the default', ['la-times-eb', 'sac-bee-eb'].some((id) => ids('papers').includes(id)), ids('papers').join(','));
}

/* ---------- 1. the pinned v1 link from the live site (DC Ward 1, before ranked choice) ---------- */
{
  const OLD = '#v1~DC~dc-ward-1~20010~l0g49h8j.it941rdf.3z3i9P.ik2ysP.1rq6ag1n~~l0g49T2xkIGxpbmsgbm90ZQ~';
  const h = head(OLD);
  check('old v1 link: head parses', !!h && h.v === 1 && h.st === 'DC' && h.places.join() === 'dc-ward-1' && h.zip === '20010');
  const ballot = open('DC', ['dc-ward-1']);
  const { state, dropped } = st.decodeShare(ballot, h);
  st.normalizeRanks(ballot, state);
  const n = Object.keys(state.picks).length + Object.keys(state.ranks).filter((k) => !(k in state.picks)).length;
  check('old v1 link: restores 3 picks', n === 3, `${n} picks, ${dropped} dropped: ${JSON.stringify(state.picks)} ${JSON.stringify(state.ranks)}`);
  check('old v1 link: Ward 1 pick becomes the 1st choice', (state.ranks['dc-ward-1-council'] || []).join() === 'Aparna Raj' && state.picks['dc-ward-1-council'] === 'DONE');
  check('old v1 link: Mayor pick becomes the 1st choice', (state.ranks['dc-mayor'] || []).join() === 'Rhonda Hamilton');
  check('old v1 link: Chair restores as a pick', /^Phil Mendelson/.test(state.picks['dc-council-chair'] || ''));
  check('old v1 link: at-large seat marks are cleared to rank again', !Object.keys(state.picks).some((k) => k.startsWith('dc-council-at-large|')) && !state.ranks['dc-council-at-large']);
  check('old v1 link: the note comes back', state.notes['dc-ward-1-council'] === 'Old link note' || Object.values(state.notes).includes('Old link note'), JSON.stringify(state.notes));
  check('old v1 link: notMine stays empty (no field)', state.notMine.length === 0);
}

/* ---------- 2. round trips ---------- */
function roundTrip(name, stCode, places, mutate) {
  const ballot = open(stCode, places);
  const b = st.emptyBallotState('99999');
  mutate(b, ballot);
  const link = st.encodeShare(ballot, b);
  const { state } = st.decodeShare(ballot, head(link));
  return { ballot, b, link, state };
}
{
  // Denver: picks, a measure, a skip, a note, a district answer, custom sources. No ranks: must be v1.
  const r = roundTrip('denver', 'CO', ['denver-co'], (b, ballot) => {
    const races = ballot.items.filter((i) => i.kind === 'contest' && i.candidates.length > 1 && !i.is_retention && !i.ranked_choice && i.vote_for === 1);
    b.picks[races[0].id] = races[0].candidates[1].name;
    b.picks[races[1].id] = 'SKIP';
    const m = ballot.items.find((i) => i.kind === 'measure');
    b.picks[m.id] = 'NO';
    const j = ballot.items.find((i) => i.kind === 'contest' && i.is_retention);
    b.picks[j.id] = 'YES';
    b.notes[m.id] = 'A note with ünïcode and ~tildes~ and dots.';
    if (ballot.groups[0]) b.districts[ballot.groups[0].key] = ballot.groups[0].members[1];
    b.sources = ballot.endorsers.slice(0, 3).map((e) => e.id);
  });
  check('round trip: no ranks gives a v1 link', r.link.startsWith('v1~CO~denver-co~99999~'), r.link.slice(0, 40));
  check('round trip: v1 link has exactly 8 fields', r.link.split('~').length === 8, String(r.link.split('~').length));
  check('round trip: picks come back identical', JSON.stringify(r.state.picks) === JSON.stringify(r.b.picks));
  check('round trip: notes come back identical', JSON.stringify(r.state.notes) === JSON.stringify(r.b.notes));
  check('round trip: districts come back identical', JSON.stringify(r.state.districts) === JSON.stringify(r.b.districts));
  check('round trip: sources come back identical', JSON.stringify(r.state.sources) === JSON.stringify(r.b.sources));
  // Sources off and defaults.
  const off = roundTrip('off', 'CO', ['denver-co'], (b) => { b.sources = []; });
  check('round trip: all sources off encodes as 0 and returns []', off.link.split('~')[7] === '0' && Array.isArray(off.state.sources) && off.state.sources.length === 0);
  const def = roundTrip('def', 'CO', ['denver-co'], () => {});
  check('round trip: default sources encode as empty and return null', def.link.split('~')[7] === '' && def.state.sources === null);
}
{
  // Portland: a ranking makes it v2; rank order survives.
  const r = roundTrip('portland', 'OR', ['portland-or'], (b, ballot) => {
    const g = ballot.groups.find((x) => x.key.includes('Council'));
    b.districts[g.key] = 'portland-council-3';
    b.ranks['portland-council-3'] = ['Angelita Morillo', 'Steve Novick', 'Kellie Torres'];
    b.picks['portland-council-3'] = 'DONE';
  });
  check('round trip: a ranking gives a v2 link', r.link.startsWith('v2~OR~portland-or~99999~') && r.link.split('~').length === 9);
  check('round trip: ranks come back in order', (r.state.ranks['portland-council-3'] || []).join('|') === 'Angelita Morillo|Steve Novick|Kellie Torres');
}
{
  // Multi-judge and multi-seat per-candidate keys.
  const ca = open('CA', ['los-angeles-ca']);
  const mj = ca.items.find((i) => i.kind === 'contest' && i.is_retention && i.candidates.length > 1);
  if (mj) {
    const b = st.emptyBallotState('90004');
    mj.candidates.forEach((c, i) => { b.picks[`${mj.id}|${c.name}`] = i % 2 ? 'NO' : 'YES'; });
    const { state } = st.decodeShare(ca, head(st.encodeShare(ca, b)));
    check('round trip: multi-judge per-judge picks', mj.candidates.every((c, i) => state.picks[`${mj.id}|${c.name}`] === (i % 2 ? 'NO' : 'YES')));
  } else check('round trip: multi-judge contest found on LA', false);
  const co = open('CO', ['boulder-co']);
  const ms = co.items.find((i) => i.kind === 'contest' && bl.isMultiSeat(i));
  if (ms) {
    const b = st.emptyBallotState('80302');
    ms.candidates.slice(0, 2).forEach((c) => { b.picks[`${ms.id}|${c.name}`] = 'PICK'; });
    b.picks[ms.id] = 'DONE';
    const { state } = st.decodeShare(co, head(st.encodeShare(co, b)));
    check('round trip: multi-seat marks and Done', JSON.stringify(state.picks) === JSON.stringify(b.picks));
  } else check('round trip: multi-seat contest found on Boulder', false);
}

{
  // Golden: the exact bytes today's encoder writes for a fixed state, captured 2026-10-19 from the
  // v2 site before the ledger. If this changes, every saved link people hold changes meaning.
  const ballot = open('CO', ['lakewood-co']);
  const b = st.emptyBallotState('80226');
  b.picks = { 'co-us-senate': 'Golden Name', 'co-amendment-81': 'NO', 'co-amendment-82': 'YES', 'co-retention-loewer': 'SKIP' };
  b.notes = { 'co-amendment-81': 'Golden note' };
  b.districts = { 'state|State Senate': 'co-sd-22' };
  b.sources = ['denver-post-eb', 'lwv-colorado'];
  const GOLD = 'v1~CO~lakewood-co~80226~ra8yvi07.0e8wrN.adulqY.vpldxS~my33za6t20~0e8wrR29sZGVuIG5vdGU~mlkqq.v3egq';
  const got = st.encodeShare(ballot, b);
  check('golden: the v1 link is byte for byte what v2 wrote', got === GOLD, got);
  b.notMine = [];
  check('golden: an empty notMine adds nothing to the link', st.encodeShare(ballot, b) === GOLD);
  // "Hide races I've decided" (Oct 20) is saved on this device only: the link is the same either way.
  b.hideDecided = true;
  check('golden: "Hide races I\'ve decided" adds nothing to the link', st.encodeShare(ballot, b) === GOLD);
  check('hideDecided: a link never brings it, so a new ballot from a link starts with it off', st.decodeShare(ballot, head(GOLD)).state.hideDecided === false);
}

/* ---------- 2a. the lens recipe, an 11th field (Election Day, Nov 3: "our save my plan url is sooooo long") ---------- */
{
  const same = (a, b) => (a === null || b === null ? a === b : JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort()));
  // The plain form of a link: what the encoder wrote before Nov 3 (sources as one hash each in field 8).
  const plainOf = (link, sources) => {
    const f = link.split('~');
    if (f.length < 11) return link;
    const out = [...f.slice(0, 7), sources.map((id) => util.hash(id)).join('.')];
    if (f[8] || f[9]) out.push(f[8]);
    if (f[9]) out.push(f[9]);
    return out.join('~');
  };
  // An older client reads fields by position and stops at the 10th (its decodeShare has no 11th).
  const oldRead = (ballot, link) => { const h = head(link); return st.decodeShare(ballot, { ...h, raw: h.raw.slice(0, 10) }).state; };

  // The Austin example: ZIP 78702, every district answered, 37 races decided, every source on the ballot on.
  const ballot = open('TX', ['austin-tx']);
  const b = st.emptyBallotState('78702');
  ballot.groups.forEach((g) => { b.districts[g.key] = g.members[0]; });
  const inDistrict = (id) => { const g = ballot.groups.find((x) => x.members.includes(id)); return !g || b.districts[g.key] === id; };
  for (const it of ballot.items) {
    if (Object.keys(b.picks).length >= 37) break;
    if (ballot.mayApply.has(it.id) || !inDistrict(it.id)) continue;
    if (it.kind === 'measure') b.picks[it.id] = 'YES';
    else if (it.is_retention && it.candidates.length === 1) b.picks[it.id] = 'YES';
    else if (it.candidates.length > 1 && !it.is_retention && !it.ranked_choice && it.vote_for === 1) b.picks[it.id] = it.candidates[1].name;
  }
  b.sources = ballot.endorsers.map((e) => e.id);
  const link = st.encodeShare(ballot, b);
  const before = plainOf(link, b.sources);
  const f = link.split('~');
  check(`lens recipe: the Austin example (${Object.keys(b.picks).length} picks, ${b.sources.length} sources) goes from ${before.length} to ${link.length} characters`,
    Object.keys(b.picks).length === 37 && b.sources.length > 40 && link.length < before.length * 0.65, `${before.length} -> ${link.length}`);
  check('lens recipe: written as an 11th field, sources field empty, head still v1', f[0] === 'v1' && f.length === 11 && f[7] === '' && f[10] === 'a', link.slice(-20));
  const back = st.decodeShare(ballot, head(link)).state;
  const plainBack = st.decodeShare(ballot, head(before)).state;
  check('lens recipe: the Austin link brings back every source and every pick and district', same(back.sources, b.sources)
    && JSON.stringify(back.picks) === JSON.stringify(b.picks) && JSON.stringify(back.districts) === JSON.stringify(b.districts));
  check('lens recipe: it means what the plain link means', same(back.sources, plainBack.sources) && JSON.stringify(back.picks) === JSON.stringify(plainBack.picks));
  const old = oldRead(ballot, link);
  check('lens recipe: an older client keeps every pick and district and falls back to the default lens', old.sources === null
    && JSON.stringify(old.picks) === JSON.stringify(b.picks) && JSON.stringify(old.districts) === JSON.stringify(b.districts));

  // Every chip mix, a party, one source off, one on, a few by hand: never longer, and the same sources come back.
  const def = ballot.endorsers.filter((e) => e.default_on).map((e) => e.id);
  const chip = (k) => mods.lens.chipMembers(ballot, k).map((e) => e.id);
  const keys = ['papers', 'progressive', 'conservative', 'unions'];
  const lists = [def, def.slice(1), [...def, ...chip('conservative').slice(0, 1)], ballot.endorsers.slice(0, 3).map((e) => e.id), [], null];
  for (let m = 1; m < 16; m++) lists.push([...def, ...keys.filter((_, i) => m & (1 << i)).flatMap(chip)]);
  for (const p of mods.lens.partiesOnBallot(ballot)) lists.push([...def, ...p.sources.map((e) => e.id)]);
  let longer = 0, wrong = 0, oldWrong = 0, used = 0;
  for (const sources of lists) {
    for (const withRanksAndNotMine of [false, true]) {
      const s = { ...b, sources, notMine: withRanksAndNotMine && ballot.mayApply.size ? [[...ballot.mayApply][0]] : [] };
      const l = st.encodeShare(ballot, s);
      if (l.split('~').length === 11) used++;
      if (sources && sources.length && l.length > plainOf(l, sources).length) longer++;
      const got = st.decodeShare(ballot, head(l)).state;
      if (!same(got.sources, sources) || JSON.stringify(got.picks) !== JSON.stringify(s.picks) || JSON.stringify(got.notMine) !== JSON.stringify(s.notMine)) wrong++;
      const o = oldRead(ballot, l);
      if (JSON.stringify(o.picks) !== JSON.stringify(s.picks) || JSON.stringify(o.notMine) !== JSON.stringify(s.notMine)) oldWrong++;
    }
  }
  check(`lens recipe: ${lists.length} lenses on Austin, never a longer link (recipe used ${used} times)`, longer === 0 && used > 10, String(longer));
  check('lens recipe: each lens comes back as the same sources, with the same picks and notMine', wrong === 0, String(wrong));
  check('lens recipe: an older client keeps the picks and notMine on every one', oldWrong === 0, String(oldWrong));
  check('lens recipe: no sources, the defaults and three hand picks stay the plain form', st.encodeShare(ballot, { ...b, sources: [] }).split('~')[7] === '0'
    && st.encodeShare(ballot, { ...b, sources: null }).split('~').length === 8 && st.encodeShare(ballot, { ...b, sources: ballot.endorsers.slice(0, 3).map((e) => e.id) }).split('~').length === 8);

  // What each recipe means, pinned by hand on Lakewood (the data decides the members; the grammar doesn't change).
  const lw = open('CO', ['lakewood-co']);
  const base = 'v1~CO~lakewood-co~80226~ra8yvi07~~~~~~';
  const read = (r) => st.decodeShare(lw, head(base + r)).state.sources;
  const lwDef = lw.endorsers.filter((e) => e.default_on).map((e) => e.id);
  const dp = lwDef[0], extra = lw.endorsers.find((e) => !e.default_on).id;
  check('lens recipe: "a" is every source on the ballot', same(read('a'), lw.endorsers.map((e) => e.id)));
  check('lens recipe: "d" is the defaults, "u" the Unions chip', same(read('d'), lwDef) && same(read('u'), mods.lens.chipMembers(lw, 'unions').map((e) => e.id)));
  check('lens recipe: -hash takes one out, +hash adds one', same(read(`d-${util.hash(dp)}`), lwDef.filter((id) => id !== dp)) && same(read(`d+${util.hash(extra)}`), [...lwDef, extra]));
  check('lens recipe: an unknown hash is dropped, as in the plain form', same(read(`d+zzzzz`), lwDef));
  check('lens recipe: a field it can’t read (a letter it doesn’t know) falls back to the sources field: the defaults', read('dq') === null && read('d+abc') === null && read('A') === null);
  check('lens recipe: an empty 11th field changes nothing', st.decodeShare(lw, head('v1~CO~lakewood-co~80226~ra8yvi07~~~mlkqq~~~')).state.sources.join() === 'denver-post-eb');

  // The 11th field is the link's last: a chat app that keeps the "." or ")" after a link, or a "%20", mustn't wipe the
  // lens back to the defaults (Opus review, Nov 3). Both a recipe ending in a letter and one ending in a +hash.
  const endsInHash = st.encodeShare(ballot, { ...b, sources: [...def, chip('unions')[0]] });
  const tails = ['.', ')', ',', '%20', ').', '.%20'];
  const smeared = [];
  for (const l of [link, endsInHash]) {
    const want = st.decodeShare(ballot, head(l)).state.sources;
    for (const t of tails) if (!same(st.decodeShare(ballot, head(l + t)).state.sources, want)) smeared.push(`${l.split('~')[10]}${t}`);
  }
  check('lens recipe: trailing punctuation after the link reads the same sources', /^d\+[0-9a-z]{5}$/.test(endsInHash.split('~')[10]) && smeared.length === 0, `${endsInHash.split('~')[10]} ${smeared.join(' ')}`);
}

/* ---------- a city request's code and its preview (Dec 21, model/coverage.ts) ---------- */
{
  const cv = mods.coverage;
  const mem = new Map();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); } }, setTimeout, clearTimeout } });
  try {
    // A request from before Dec 21 (the day alone) still counts, with no code.
    mem.set('vg-asked', JSON.stringify({ 'z:65806': '2026-12-20', 'p:x': 'junk', 'z:00001': '2026-12-01|abcdefghijkl' }));
    check('city request: an older one (the day alone) still counts, with no code', cv.askedOn('z:65806', '2026-12-21') === '2026-12-20' && cv.askedCode('z:65806', '2026-12-21') === null);
    cv.rememberAsk('z:65807', '2026-12-21', 'abcdefghijkl');
    const kept = JSON.parse(mem.get('vg-asked'));
    check('city request: kept as the day and the code, and what’s past its three days or unreadable is let go', kept['z:65807'] === '2026-12-21|abcdefghijkl' && !('p:x' in kept) && !('z:00001' in kept) && kept['z:65806'] === '2026-12-20', JSON.stringify(kept));
    check('city request: its day and its code read back, and both go after three days', cv.askedOn('z:65807', '2026-12-23') === '2026-12-21' && cv.askedCode('z:65807', '2026-12-23') === 'abcdefghijkl' && cv.askedCode('z:65807', '2026-12-24') === null);
    cv.rememberAsk('p:springfield-mo', '2026-12-21', 'NOT A CODE');
    check('city request: a code that isn’t 12 lowercase letters is never kept', JSON.parse(mem.get('vg-asked'))['p:springfield-mo'] === '2026-12-21');
    // The preview's branch: only gabby/city-<the ZIP asked for>, or its retry, ever opens.
    const ok = ['city-65806', 'city-65806-2', 'city-65806-9'].every((id) => cv.cityPreviewId(id, '65806') === id);
    const no = ['city-65807', 'city-65806-10', 'city-65806-1', 'src-abcdefghijkl', 'city-65806.evil.com', 'city-65806/x', '', null].every((id) => cv.cityPreviewId(id, '65806') === null) && cv.cityPreviewId('city-65806', '6580') === null;
    check('city request: a status id opens a preview only as gabby/city-<that ZIP> or its retry', ok && no);
    check('city request: the preview is that branch on the guide’s own Vercel project', cv.cityPreviewBase('city-65806-2') === 'https://voting-guide-git-gabby-city-65806-2-kevinhg.vercel.app/');
  } finally {
    if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window;
  }
}

/* The first page goes by util.ELECTION_DAY until its data arrives, so the day written there must be the data's own. */
{
  const days = [...new Set(Object.values(INDEX.states).map((x) => x.election_date))];
  check('ELECTION_DAY is the election the data is for, and BEFORE_DAY is in the week before it', days.length === 1 && days[0] === util.ELECTION_DAY && util.BEFORE_DAY < util.ELECTION_DAY && Date.parse(util.ELECTION_DAY) - Date.parse(util.BEFORE_DAY) < 7 * 864e5, days.join(' '));
}

/* ---------- 2b. saved state: a field added since a save is back-filled; the new one is kept ---------- */
{
  // A tiny localStorage for util.load and util.save (the model has no browser).
  const mem = new Map();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); } }, setTimeout, clearTimeout } });
  try {
    // A ballot saved before hideDecided existed (the live site's shape on Oct 19).
    const old = { zip: '80226', picks: { 'co-amendment-81': 'NO' }, ranks: {}, auto: {}, noAuto: [], notes: {}, districts: {}, notMine: [], sources: null, planSeen: true, offerDismissed: null, addrNote: null, party: null, ticks: [], setupDone: true };
    mem.set('vg2', JSON.stringify({ v: 1, last: { key: 'CO|lakewood-co', zip: '80226' }, prefs: st.S.prefs, ballots: { 'CO|lakewood-co': old } }));
    const back = st.savedBallot('CO|lakewood-co');
    check('hideDecided: an older save reads it as off, with every pick kept', !!back && back.hideDecided === false && back.picks['co-amendment-81'] === 'NO' && back.setupDone === true, JSON.stringify(back));
    // Turned on, it is saved with that ballot and comes back on.
    const ballot = open('CO', ['lakewood-co'], back);
    const view = st.S.view;
    st.S.view = 'ballot';
    st.S.b.hideDecided = true;
    st.persist(true);
    st.S.view = view;
    const again = st.savedBallot(ballot.key);
    check('hideDecided: turned on, it is saved with the ballot and reads back on', !!again && again.hideDecided === true && again.picks['co-amendment-81'] === 'NO', JSON.stringify(again && again.hideDecided));
    check('hideDecided: the save link from that ballot is unchanged', st.encodeShare(ballot, again) === st.encodeShare(ballot, { ...again, hideDecided: false }));
  } finally {
    if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window;
    st.S.b = st.emptyBallotState('');
  }
}

/* ---------- 3. normalizeRanks ---------- */
{
  const ballot = open('OR', ['portland-or']);
  const b = st.emptyBallotState('97214');
  b.picks['portland-council-3'] = 'Steve Novick';
  b.ranks['multnomah-chair'] = ['Nobody Real', 'Nobody Real'];
  const cleared = st.normalizeRanks(ballot, b);
  check('normalizeRanks: a pick-one choice on a ranked race becomes 1st choice', (b.ranks['portland-council-3'] || []).join() === 'Steve Novick' && b.picks['portland-council-3'] === 'DONE' && cleared === 0);
  check('normalizeRanks: unknown names drop out', !b.ranks['multnomah-chair']);
}

/* ---------- 3b. two candidates with one last name ---------- */
{
  const c = read('state-TX.json').items.find((x) => x.id === 'tx-supreme-court-place-7');
  check('candidates: the two Hawkinses in one race each show a full name', !!c && c.candidates.map((k) => k.short).join() === 'Kyle Hawkins,Kristen Hawkins');
  // The data's `short` for a two-word surname (review of #71, Nov 1): "Reyes Uranga", never "Uranga".
  const wrd = read('place-long-beach-ca.json').items.find((x) => x.id === 'wrd-division-3');
  check('candidates: a two-word surname from the data shows whole', !!wrd && wrd.candidates.find((k) => k.name === 'Tonia Reyes Uranga')?.short === 'Reyes Uranga', wrd && wrd.candidates.map((k) => k.short).join());
  const dupes = fs.readdirSync(DATA).filter((f) => /^(state|place)-.*\.json$/.test(f)).flatMap((f) => (read(f).items || [])
    .filter((x) => x.kind === 'contest' && new Set(x.candidates.map((k) => k.short)).size < x.candidates.length).map((x) => `${f} ${x.id}`));
  check('candidates: no race shows two candidates under one short name', dupes.length === 0, dupes.join(', '));
}

/* ---------- 4. districts ---------- */
{
  const ballot = open('TX', ['austin-tx']);
  const g = ballot.groups.find((x) => x.office.includes('City Council'));
  check('districts: Austin asks which council district', !!g && g.members.includes('tx-austin-council-3'));
  st.S.b.districts[g.key] = 'tx-austin-council-3';
  const ids = [...bl.entriesBySection().values()].flat().filter((e) => e.t === 'item').map((e) => e.id);
  check('districts: the answer shows District 3 and hides District 1', ids.includes('tx-austin-council-3') && !ids.includes('tx-austin-council-1'));
  st.S.b.districts[g.key] = '*';
  const all = [...bl.entriesBySection().values()].flat().filter((e) => e.t === 'item').map((e) => e.id);
  check('districts: "not sure" shows every member', g.members.every((m) => all.includes(m)));
}

/* ---------- 5. district maps (model/maps.ts, Oct 21) ---------- */
{
  const maps = await load('/src/model/maps.ts');
  const address = mods.address;
  const fc = (...features) => ({ type: 'FeatureCollection', features });
  const poly = (label, ...rings) => ({ type: 'Feature', properties: { label }, geometry: { type: 'Polygon', coordinates: rings } });
  const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  // pointIn: a square, a square with a hole, a MultiPolygon, and a map that overlaps itself.
  const unit = fc(poly('A', sq(0, 0, 1, 1)));
  check('maps: a point inside a unit square gets its label, one outside gets none', maps.pointIn(unit, 0.5, 0.5) === 'A' && maps.pointIn(unit, 1.5, 0.5) === null && maps.pointIn(unit, 0.5, -0.1) === null);
  const holed = fc(poly('H', sq(0, 0, 4, 4), sq(1, 1, 3, 3)));
  check('maps: a hole subtracts', maps.pointIn(holed, 0.5, 0.5) === 'H' && maps.pointIn(holed, 2, 2) === null && maps.pointIn(holed, 3.5, 2) === 'H');
  const multi = fc({ type: 'Feature', properties: { label: 'M' }, geometry: { type: 'MultiPolygon', coordinates: [[sq(0, 0, 1, 1)], [sq(2, 0, 3, 1)]] } });
  check('maps: a MultiPolygon answers in each of its parts, not between them', maps.pointIn(multi, 0.5, 0.5) === 'M' && maps.pointIn(multi, 2.5, 0.5) === 'M' && maps.pointIn(multi, 1.5, 0.5) === null);
  check('maps: where a map overlaps itself, it answers nothing', maps.pointIn(fc(poly('X', sq(0, 0, 2, 2)), poly('Y', sq(1, 1, 3, 3))), 1.5, 1.5) === null);
  // fromTopo: two squares sharing one arc, quantized and delta-encoded, the right one reading it backwards.
  const topo = { type: 'Topology', transform: { scale: [1, 1], translate: [0, 0] },
    arcs: [[[1, 0], [0, 1]], [[1, 1], [-1, 0], [0, -1], [1, 0]], [[1, 0], [1, 0], [0, 1], [-1, 0]]],
    objects: { t: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', arcs: [[1, 0]], properties: { label: 'L' } }, { type: 'Polygon', arcs: [[-1, 2]], properties: { label: 'R', n: 7 } }] } } };
  const tf = maps.fromTopo(topo);
  check('maps: TopoJSON decodes, shared border and all', tf.features.length === 2 && maps.pointIn(tf, 0.5, 0.5) === 'L' && maps.pointIn(tf, 1.5, 0.5) === 'R' && maps.pointIn(tf, 2.5, 0.5) === null && tf.features[1].properties.n === '7', JSON.stringify(tf.features.map((f) => f.geometry.coordinates)));
  // Two witnesses, on two squares about a kilometre wide in Austin, the line between them at lon -97.74.
  const two = fc(poly('W', sq(-97.75, 30.26, -97.74, 30.27)), poly('E', sq(-97.74, 30.26, -97.73, 30.27)));
  const at = (pt, bk) => maps.answerAt(two, { point: { lon: pt[0], lat: pt[1] }, block: bk ? { lon: bk[0], lat: bk[1] } : null });
  const deepE = [-97.735, 30.265];
  const a1 = at([-97.7451, 30.265], [-97.746, 30.2655]);
  check('maps: both witnesses in one district: that district', a1.at === 'in' && a1.props.label === 'W' && a1.by === 'both');
  const a2 = at([-97.74005, 30.265], deepE); // the address point about 5 m west of the line, its block deep in E
  check('maps: the address point at a line, its block across it: the block’s district', a2.at === 'in' && a2.props.label === 'E' && a2.by === 'block', JSON.stringify(a2));
  const a3 = at([-97.742, 30.265], deepE); // 190 m from the line, and the block says otherwise
  check('maps: the witnesses disagree away from any line: no guess', a3.at === 'near', JSON.stringify(a3));
  check('maps: one witness near a line: no guess; well inside: its district', at([-97.74005, 30.265]).at === 'near' && at([-97.745, 30.265]).at === 'in');
  check('maps: an address outside every district: out', at([-97.8, 30.265], [-97.8001, 30.2651]).at === 'out');
  check('maps: edge distance is in metres', Math.abs(maps.edgeDistance(two, -97.7405, 30.265) - 48) < 1, String(maps.edgeDistance(two, -97.7405, 30.265)));
  check('maps: a template fills from a feature, and a missing property fills nothing', maps.fillTemplate('Precinct {jp}', { jp: '5' }) === 'Precinct 5' && maps.fillTemplate('Precinct {jp}', {}) === null);
  check('maps: "Precinct 4 (unexpired term)" is Precinct 4', maps.normDistrict('Precinct 4 (unexpired term)') === maps.normDistrict('Precinct 4'));

  // setFromAddress with a fake council map, on and off.
  const ballot = open('TX', ['austin-tx']);
  const council = ballot.groups.find((x) => x.office === 'Austin City Council Member');
  const fake = { kind: 'council', file: 'map-test-council.topo.json', bytes: 1, name: 'council district', title: 'test', county: null, shows: null, source_url: 'https://example.org', source_org: 'test', layer_dated: null, fetched: '2026-10-21',
    settles: [{ office: '^Austin City Council Member$', district: 'District {label}' }] };
  const none = { cd: null, upper: null, lower: null };
  let set = address.setFromAddress(ballot, st.S.b, none, [{ meta: fake, props: { label: '3' } }]);
  check('maps: a council map answering 3 answers the council question, and the line names it', st.S.b.districts[council.key] === 'tx-austin-council-3' && st.S.b.addrSet.includes(council.key) && set.join('|') === 'Austin City Council, District 3', set.join('|'));
  set = address.setFromAddress(ballot, st.S.b, none, [{ meta: fake, props: { label: '2' } }]);
  check('maps: a district with no race this year answers "none", and the line names nothing', st.S.b.districts[council.key] === 'none' && !set.length, set.join('|'));
  // A "may apply" race, on and off: Travis's one constable race, from the precinct map's JP code.
  const pm = ballot.places[0].maps.find((m) => m.kind === 'precincts');
  // (In Travis County, as the Census says: a county's map answers only for its own county's addresses.)
  set = address.setFromAddress(ballot, st.S.b, { ...none, county: 'Travis' }, [{ meta: pm, props: { label: '1', commissioner: '4', jp: '4', sboe: '5' } }]);
  check('maps: the precinct map puts the constable race on in its precinct, with commissioner, JP and SBOE', st.S.b.mine.includes('tx-travis-constable-4') && st.S.b.mine.includes('tx-sboe-5')
    && st.S.b.districts['county|County Commissioner'] === 'tx-travis-commissioner-4' && st.S.b.districts['judicial|Justice of the Peace'] === 'tx-travis-jp-4'
    && set.join(' · ') === 'State Board of Education, District 5 · County Commissioner, Precinct 4 · Justice of the Peace, Precinct 4 · Constable, Precinct 4', set.join(' · '));
  address.setFromAddress(ballot, st.S.b, { ...none, county: 'Travis' }, [{ meta: pm, props: { label: '2', commissioner: '3', jp: '5', sboe: '10' } }]);
  check('maps: and off everywhere else', st.S.b.notMine.includes('tx-travis-constable-4') && !st.S.b.mine.includes('tx-travis-constable-4') && st.S.b.notMine.includes('tx-sboe-5') && st.S.b.districts['county|County Commissioner'] === 'none');
  // The Census puts you in Williamson County: the Travis map's county races are off without looking.
  st.S.b = st.emptyBallotState('');
  address.setFromAddress(ballot, st.S.b, { ...none, county: 'Williamson' }, []);
  check('maps: another county’s address takes a county map’s own races off, and leaves SBOE alone', st.S.b.districts['county|County Commissioner'] === 'none' && st.S.b.districts['judicial|Justice of the Peace'] === 'none' && st.S.b.notMine.includes('tx-travis-constable-4') && !st.S.b.notMine.includes('tx-sboe-5') && st.S.b.districts['city|Austin City Council Member'] === undefined);
  // A trustee map stays out of a school district the Census says isn't yours.
  st.S.b = st.emptyBallotState('');
  const dv = ballot.places[0].maps.find((m) => m.kind === 'dvisd-trustee');
  address.setFromAddress(ballot, st.S.b, { ...none, schools: ['Austin Independent School District'] }, [{ meta: dv, props: { label: '7' } }]);
  check('maps: a Del Valle trustee map can’t put an Austin ISD address in Del Valle', st.S.b.districts['school|Del Valle ISD Trustee'] === 'none', JSON.stringify(st.S.b.districts));
  // Pflugerville's commissioner question mixes Travis and Williamson races: a Travis answer settles it.
  const pf = open('TX', ['pflugerville-tx']);
  const pmap = pf.places[0].maps.find((m) => m.kind === 'precincts');
  address.setFromAddress(pf, st.S.b, { ...none, county: 'Travis' }, [{ meta: pmap, props: { label: '172', commissioner: '1', jp: '2', sboe: '5' } }]);
  check('maps: Pflugerville, Travis side: a Travis precinct answers the questions that mix both counties’ races', st.S.b.districts['county|County Commissioner'] === 'none' && st.S.b.districts['judicial|Justice of the Peace'] === 'tx-travis-jp-2', JSON.stringify(st.S.b.districts));
  st.S.b = st.emptyBallotState('');
  address.setFromAddress(pf, st.S.b, { ...none, county: 'Williamson' }, []);
  check('maps: Pflugerville, Williamson side: those mixed questions stay open (their Williamson races may be yours), the Travis constable race goes off', st.S.b.districts['county|County Commissioner'] === undefined && st.S.b.districts['judicial|Justice of the Peace'] === undefined && st.S.b.notMine.includes('tx-travis-constable-4'), JSON.stringify(st.S.b.districts));
  st.S.b = st.emptyBallotState('');
  address.setFromAddress(ballot, st.S.b, { ...none, county: 'Williamson' }, [{ meta: pm, props: { label: '1', commissioner: '4', jp: '4', sboe: '5' } }]);
  check('maps: a Travis map answering for an address the Census puts in Williamson is set aside', st.S.b.districts['county|County Commissioner'] === 'none' && !st.S.b.mine.includes('tx-sboe-5'), JSON.stringify(st.S.b.districts));

  // The shipped maps, end to end at Austin City Hall (its point and its block, as the Census gave them).
  const hall = { point: { lon: -97.746669, lat: 30.26496 }, block: { lon: -97.7472987, lat: 30.2646818 } };
  const au = open('TX', ['austin-tx']);
  const answers = au.places[0].maps.map((meta) => ({ meta, a: maps.answerAt(maps.fromTopo(JSON.parse(fs.readFileSync(path.join(DATA, meta.file), 'utf8'))), hall, { edge: maps.edgeOf(meta) }) })).filter((x) => x.a.at === 'in').map((x) => ({ meta: x.meta, props: x.a.props }));
  const by = Object.fromEntries(answers.map((x) => [x.meta.kind, x.props]));
  check('maps: City Hall on the shipped maps: council 9, AISD 5, precinct 301 (commissioner 3, JP 5, SBOE 5)', by.council?.label === '9' && by['aisd-trustee']?.label === '5' && by.precincts?.label === '301' && by.precincts.commissioner === '3' && by.precincts.jp === '5' && by.precincts.sboe === '5' && !by['dvisd-trustee'], JSON.stringify(by));
  const line = address.addrSummary(address.setFromAddress(au, st.S.b, { cd: 10, upper: 14, lower: 49, schools: ['Austin Independent School District'], county: 'Travis' }, answers));
  check('maps: City Hall’s line names every race the address put on', line === 'Set from your address: U.S. Representative, District 10 · State Representative, District 49 · State Board of Education, District 5 · Justice of the Peace, Precinct 5 · Austin City Council, District 9.', line);
  check('maps: and nothing on City Hall’s ballot still depends on the address', views.ledger.addressCount() === 0, String(views.ledger.addressCount()));
  // Correcting an address (Codex review of #17, Oct 21): a new lookup undoes what the last one settled
  // before it settles anything, so a corrected address never keeps an answer it can't give itself.
  {
    const pf2 = open('TX', ['pflugerville-tx']);
    const pm2 = pf2.places[0].maps.find((m) => m.kind === 'precincts');
    address.setFromAddress(pf2, st.S.b, { ...none, county: 'Travis' }, [{ meta: pm2, props: { label: '172', commissioner: '1', jp: '2', sboe: '5' } }]);
    const first = JSON.stringify([st.S.b.districts, st.S.b.mine]);
    address.setFromAddress(pf2, st.S.b, { ...none, county: 'Williamson' }, []);
    check('maps, corrected: Pflugerville, Travis then Williamson: the Travis answers go, the mixed questions open again, SBOE is a maybe again',
      st.S.b.districts['county|County Commissioner'] === undefined && st.S.b.districts['judicial|Justice of the Peace'] === undefined && !st.S.b.mine.includes('tx-sboe-5') && !st.S.b.notMine.includes('tx-sboe-5') && st.S.b.notMine.includes('tx-travis-constable-4'),
      `${first} then ${JSON.stringify([st.S.b.districts, st.S.b.mine, st.S.b.notMine])}`);
    // City Hall, then the same Census answer with witnesses that disagree (no map answers): council,
    // commissioner, JP and the constable race open again, Congress stays, and the box names the maps.
    const au2 = open('TX', ['austin-tx']);
    const cityHall = { cd: 10, upper: 14, lower: 49, schools: ['Austin Independent School District'], county: 'Travis' };
    address.setFromAddress(au2, st.S.b, cityHall, answers);
    address.setFromAddress(au2, st.S.b, cityHall, []);
    check('maps, corrected: City Hall, then witnesses that disagree: what the maps set opens again, what the Census set stays',
      st.S.b.districts['city|Austin City Council Member'] === undefined && st.S.b.districts['county|County Commissioner'] === undefined && st.S.b.districts['judicial|Justice of the Peace'] === undefined
      && !st.S.b.notMine.includes('tx-travis-constable-4') && !st.S.b.mine.includes('tx-sboe-5') && st.S.b.districts['federal|U.S. Representative'] === 'tx-us-house-10' && st.S.b.districts['school|Austin ISD Trustee'] === undefined,
      JSON.stringify([st.S.b.districts, st.S.b.mine, st.S.b.notMine]));
    const nearAll = au2.places[0].maps.map((meta) => ({ meta, answer: meta.kind === 'dvisd-trustee' ? { at: 'out' } : { at: 'near', why: 'line' } }));
    const notes = address.mapNotes(au2, st.S.b, cityHall, nearAll);
    check('maps, corrected: and the box names the maps it couldn’t settle', notes.join(' ') === 'Your address is right at a council district, Austin ISD trustee district and county precinct line, so we didn’t guess. Your official sample ballot shows which are yours.', notes.join(' | '));
    // The voter's own answers survive a correction: a trustee district picked by hand, and "It's on my
    // ballot" on a race the address took off, through the functions their actions call.
    st.S.b = st.emptyBallotState('');
    address.setFromAddress(au2, st.S.b, cityHall, answers);
    address.claimAnswer(st.S.b, 'school|Austin ISD Trustee', 'tx-aisd-district-4'); // A.district
    address.claimOn(st.S.b, 'tx-travis-constable-4'); // A['notmine-undo']
    address.claimOff(st.S.b, ['tx-sboe-5']); // A.notmine: the voter's own "not on my ballot"
    address.setFromAddress(au2, st.S.b, cityHall, []);
    check('maps, corrected: the voter’s own answers stay', st.S.b.districts['school|Austin ISD Trustee'] === 'tx-aisd-district-4' && !st.S.b.notMine.includes('tx-travis-constable-4') && st.S.b.notMine.includes('tx-sboe-5'), JSON.stringify([st.S.b.districts, st.S.b.notMine]));
    // The precinct line follows the same county rule as the answers.
    const hit = au2.places[0].maps.map((meta) => ({ meta, answer: meta.kind === 'precincts' ? { at: 'in', props: { label: '301', commissioner: '3', jp: '5', sboe: '5' }, by: 'both' } : { at: 'out' } }));
    st.S.b = st.emptyBallotState('');
    address.setFromAddress(au2, st.S.b, { ...cityHall, county: 'Williamson' }, address.localAnswers(hit, { ...cityHall, county: 'Williamson' }));
    check('maps: a Travis precinct the Census’s county rejects names no precinct', !address.mapNotes(au2, st.S.b, { ...cityHall, county: 'Williamson' }, hit).some((t) => /voting precinct/.test(t)) && address.localAnswers(hit, { ...cityHall, county: 'Williamson' }).length === 0);
    st.S.b = st.emptyBallotState('');
    address.setFromAddress(au2, st.S.b, cityHall, address.localAnswers(hit, cityHall));
    check('maps: and one it agrees with does', address.mapNotes(au2, st.S.b, cityHall, hit).includes('Your voting precinct: 301 (Travis County).'));
    const failedCouncil = au2.places[0].maps.map((meta) => ({ meta, answer: meta.kind === 'council' ? null : { at: 'out' } }));
    check('maps: a map that didn’t load is named while its races are open, and not once they’re answered, and the pending line comes last',
      address.mapNotes(au2, st.S.b, cityHall, failedCouncil).join(' ') === 'We couldn’t check your council district just now. Your official sample ballot shows it.'
      && (() => { st.S.b.districts['city|Austin City Council Member'] = 'tx-austin-council-1'; return !address.mapNotes(au2, st.S.b, cityHall, failedCouncil).length; })()
      && address.mapNotes(au2, st.S.b, cityHall, [], true).join('|') === address.CHECKING);
    st.S.b = st.emptyBallotState('');
  }
  // The Oct 21 adversarial review (maps-austin-review.md), findings 2 to 9.
  {
    const au3 = open('TX', ['austin-tx']);
    const cityHall = { cd: 10, upper: 14, lower: 49, schools: ['Austin Independent School District'], county: 'Travis' };
    const meta = (kind) => au3.places[0].maps.find((m) => m.kind === kind);
    // 2. A city's limits cut blocks: one witness outside the city and one inside is no guess. A county's
    // line follows blocks, so there the block's answer still stands.
    const city = fc(poly('C', sq(-97.75, 30.26, -97.74, 30.27)));
    const edgeCase = { point: { lon: -97.73995, lat: 30.265 }, block: { lon: -97.745, lat: 30.265 } }; // the point about 5 m outside, its block inside
    const farCase = { point: { lon: -97.735, lat: 30.265 }, block: { lon: -97.745, lat: 30.265 } }; // the point 480 m outside
    const c1 = maps.answerAt(city, edgeCase, { edge: 'cuts' }), c2 = maps.answerAt(city, edgeCase, { edge: 'blocks' }), c3 = maps.answerAt(city, farCase, { edge: 'cuts' });
    check('maps: at a city’s limits, a point outside with its block inside is no guess; at a county’s line the block stands', c1.at === 'near' && c1.why === 'line' && c2.at === 'in' && c2.by === 'block' && c3.at === 'near' && c3.why === 'unsure', JSON.stringify([c1, c2, c3]));
    check('maps: a map with no county is a city’s (its edge cuts blocks); a county’s follows them', maps.edgeOf(meta('council')) === 'cuts' && maps.edgeOf(meta('precincts')) === 'blocks');
    // 4. The voter's own answers stand against the maps: council 3 and SBOE "not on my ballot" by hand
    // (out of addrSet, as their actions leave them), then a City Hall lookup. "Not sure" is no answer.
    st.S.b = st.emptyBallotState('');
    address.claimAnswer(st.S.b, 'city|Austin City Council Member', 'tx-austin-council-3');
    address.claimAnswer(st.S.b, 'judicial|Justice of the Peace', '*');
    address.claimOff(st.S.b, ['tx-sboe-5']);
    address.setFromAddress(au3, st.S.b, cityHall, answers);
    check('maps: a council district and an SBOE "not on my ballot" the voter gave stand; their "Not sure" gets the map’s answer',
      st.S.b.districts['city|Austin City Council Member'] === 'tx-austin-council-3' && st.S.b.notMine.includes('tx-sboe-5') && !st.S.b.mine.includes('tx-sboe-5') && st.S.b.districts['judicial|Justice of the Peace'] === 'tx-travis-jp-5' && !st.S.b.addrSet.includes('city|Austin City Council Member'),
      JSON.stringify([st.S.b.districts, st.S.b.mine, st.S.b.notMine]));
    // 3. Williamson-side Austin: the Travis races are off, named as Travis's, and the box says whose
    // county races are the voter's.
    st.S.b = st.emptyBallotState('');
    const wil = { cd: 11, upper: 24, lower: 136, schools: ['Round Rock Independent School District'], county: 'Williamson' };
    address.setFromAddress(au3, st.S.b, wil, []);
    const stripH = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const off = stripH(views.ledger.offHTML());
    st.S.ui.open.add('off');
    const offOpen = stripH(views.ledger.offHTML());
    st.S.ui.open.delete('off');
    check('maps: Williamson-side Austin: the off list names the Travis races as Travis County’s', /Travis County Commissioner/.test(off) && /Travis County Justice of the Peace/.test(off) && !/(^|[:,] )(Justice of the Peace|County Commissioner)\b/.test(off) && /Travis County Constable/.test(offOpen), `${off} || ${offOpen}`);
    const wnotes = address.mapNotes(au3, st.S.b, wil, au3.places[0].maps.map((m) => ({ meta: m, answer: m.kind === 'council' ? { at: 'in', props: { label: '6' }, by: 'both' } : { at: 'out' } })));
    check('maps: and the box says the voter’s county races are Williamson County’s', wnotes[0] === 'Your county races are Williamson County’s. This guide lists Travis County’s; your official sample ballot shows yours.' && wnotes.length === 1, wnotes.join(' | '));
    check('maps: a Travis address gets no such line', !address.mapNotes(au3, st.S.b, cityHall, []).some((t) => /Your county races/.test(t)));
    // 5. The precinct number shows only when both witnesses agree.
    const pr = (by) => [{ meta: meta('precincts'), answer: { at: 'in', props: { label: '349', commissioner: '2', jp: '2', sboe: '5' }, by } }];
    check('maps: the voting precinct shows when both witnesses agree, not when the block alone decided', address.mapNotes(au3, st.S.b, cityHall, pr('both')).includes('Your voting precinct: 349 (Travis County).') && !address.mapNotes(au3, st.S.b, cityHall, pr('block')).some((t) => /voting precinct/.test(t)));
    // 6. Witnesses that disagree away from a line: "couldn't tell", not "right at a line".
    st.S.b = st.emptyBallotState('');
    address.setFromAddress(au3, st.S.b, cityHall, []);
    const unsureCouncil = [{ meta: meta('council'), answer: { at: 'near', why: 'unsure' } }];
    const atAisd = address.mapNotes(au3, st.S.b, cityHall, [{ meta: meta('aisd-trustee'), answer: { at: 'near', why: 'line' } }]);
    check('maps: "an Austin ISD trustee district line", not "a Austin"', atAisd.join(' ') === 'Your address is right at an Austin ISD trustee district line, so we didn’t guess. Your official sample ballot shows yours.', atAisd.join(' | '));
    check('maps: witnesses that disagree with no line near say "We couldn’t tell"', address.mapNotes(au3, st.S.b, cityHall, unsureCouncil).join(' ') === 'We couldn’t tell your council district from your address. Your official sample ballot shows it.', address.mapNotes(au3, st.S.b, cityHall, unsureCouncil).join(' | '));
    // 8. The AISD district question answered "none" (City Hall's district 5 isn't up) while the at-large
    // seat is still on the ballot: the off list calls it the district seats.
    st.S.b = st.emptyBallotState('');
    st.S.b.districts['school|Austin ISD Trustee'] = 'none';
    const offHall = stripH(views.ledger.offHTML());
    check('maps: the off list calls the AISD district question its district seats, beside the at-large seat still on the ballot', offHall === 'Not on your ballot: Austin ISD Trustee (district seats).', offHall);
    st.S.b.districts = { 'city|Austin City Council Member': 'none' };
    check('maps: an office with no other race on the ballot keeps its plain name', stripH(views.ledger.offHTML()) === 'Not on your ballot: Austin City Council Member.', stripH(views.ledger.offHTML()));
    // 9. The index lists each place's maps, so the first page can start them with the place's bundle.
    check('maps: the index names Austin’s maps', JSON.stringify(INDEX.places['austin-tx'].maps) === JSON.stringify(au3.places[0].maps.map((m) => m.file)) && !INDEX.places['san-antonio-tx'].maps);
    st.S.b = st.emptyBallotState('');
  }
  // Codex's confirming round on #17 (Oct 26): who owns an answer across a lookup's passes, and what
  // the box still warns about. The voter's changes go through the functions the actions call
  // (model/address.ts claimAnswer, claimOn, claimOff), and a lookup's passes through lookupPasses,
  // as app.ts applyGeo runs them: the Census and the quick maps first, each late map after.
  {
    const au4 = open('TX', ['austin-tx']);
    const cityHall = { cd: 10, upper: 14, lower: 49, schools: ['Austin Independent School District'], county: 'Travis' };
    const councilOnly = answers.filter((x) => x.meta.kind === 'council');
    const on = (id) => address.claimOn(st.S.b, id);
    const off = (ids) => address.claimOff(st.S.b, ids);
    const answer = (k, v) => address.claimAnswer(st.S.b, k, v);
    const passes = () => address.lookupPasses();
    const S = () => st.S.b;
    // 1. "It's on my ballot" on a race the maps took off (City Hall is in constable precinct 5, the race
    // is precinct 4's): it stays on through a late map and through a new lookup at the same address.
    st.S.b = st.emptyBallotState('');
    let pass = passes();
    pass(au4, S(), cityHall, answers);
    const offAtFirst = S().notMine.includes('tx-travis-constable-4');
    on('tx-travis-constable-4');
    pass(au4, S(), cityHall, answers);
    const afterFold = !S().notMine.includes('tx-travis-constable-4') && S().mine.includes('tx-travis-constable-4');
    address.setFromAddress(au4, S(), cityHall, answers);
    check('maps, ownership: "It’s on my ballot" on a race a map took off stays on through a later pass and a new lookup',
      offAtFirst && afterFold && !S().notMine.includes('tx-travis-constable-4') && S().mine.includes('tx-travis-constable-4') && !S().addrSet.includes('tx-travis-constable-4'),
      JSON.stringify([offAtFirst, afterFold, S().mine, S().notMine]));
    // The same for a race the Census took off: the Austin ISD at-large seat for a Round Rock ISD address.
    st.S.b = st.emptyBallotState('');
    pass = passes();
    const rr = { ...cityHall, schools: ['Round Rock Independent School District'] };
    pass(au4, S(), rr, []);
    const atLargeOff = S().notMine.includes('tx-aisd-at-large-9');
    on('tx-aisd-at-large-9');
    pass(au4, S(), rr, councilOnly);
    check('maps, ownership: "It’s on my ballot" on the at-large seat the Census took off stays on when a map folds in',
      atLargeOff && !S().notMine.includes('tx-aisd-at-large-9'), JSON.stringify([atLargeOff, S().notMine]));
    // 2. A late map after the voter changed things: the Census and the council map answer first; then
    // the voter picks Congress 11, says the state Senate race (the Census took off) and Del Valle's
    // Prop A (the school district took off) are on their ballot, and asks the council question again;
    // then the precinct and trustee maps arrive. Their changes stand; the new maps still answer theirs.
    st.S.b = st.emptyBallotState('');
    pass = passes();
    pass(au4, S(), cityHall, councilOnly);
    const firstPass = S().districts['federal|U.S. Representative'] === 'tx-us-house-10' && S().notMine.includes('tx-senate-21') && S().notMine.includes('tx-dvisd-prop-a') && S().districts['city|Austin City Council Member'] === 'tx-austin-council-9';
    answer('federal|U.S. Representative', 'tx-us-house-11');
    on('tx-senate-21');
    on('tx-dvisd-prop-a');
    answer('city|Austin City Council Member', null);
    pass(au4, S(), cityHall, answers);
    check('maps, ownership: a late map keeps what the voter changed after the first answers (Congress, a Census race, a school measure, a question asked again)',
      firstPass && S().districts['federal|U.S. Representative'] === 'tx-us-house-11' && S().mine.includes('tx-senate-21') && !S().notMine.includes('tx-senate-21')
      && S().mine.includes('tx-dvisd-prop-a') && !S().notMine.includes('tx-dvisd-prop-a') && S().districts['city|Austin City Council Member'] === undefined,
      JSON.stringify([firstPass, S().districts, S().mine, S().notMine]));
    check('maps, ownership: and the maps that arrived still answer their own races (JP 5, the constable race off)',
      S().districts['judicial|Justice of the Peace'] === 'tx-travis-jp-5' && S().notMine.includes('tx-travis-constable-4') && S().districts['federal|U.S. Representative'] === 'tx-us-house-11',
      JSON.stringify(S().districts));
    // Any claim during a lookup counts, whatever the question was before (Codex, Oct 26, the fourth
    // hole of this kind): the Census answers first with the council map still out, and the voter
    // answers the still-open council question themselves (District 3), taps Change on it, or says
    // "Not sure"; then the council map arrives saying 9. Each time the voter's choice stands.
    const openThenMap = (act) => {
      st.S.b = st.emptyBallotState('');
      const p = passes();
      p(au4, S(), cityHall, []);
      const wasOpen = S().districts['city|Austin City Council Member'] === undefined;
      act();
      p(au4, S(), cityHall, answers);
      return [wasOpen, S().districts['city|Austin City Council Member']];
    };
    const pick3 = openThenMap(() => answer('city|Austin City Council Member', 'tx-austin-council-3'));
    const change = openThenMap(() => { answer('city|Austin City Council Member', 'tx-austin-council-1'); answer('city|Austin City Council Member', null); });
    const unsure = openThenMap(() => answer('city|Austin City Council Member', '*'));
    check('maps, ownership: a claim on a question still open when the voter made it (District 3, Change, "Not sure") survives the late map',
      pick3[0] && pick3[1] === 'tx-austin-council-3' && change[0] && change[1] === undefined && unsure[0] && unsure[1] === '*',
      JSON.stringify({ pick3, change, unsure }));
    // The same for a race the lookup hadn't placed yet: "Not on my ballot" on SBOE before the precinct
    // map arrives (it would put SBOE on).
    st.S.b = st.emptyBallotState('');
    pass = passes();
    pass(au4, S(), cityHall, councilOnly);
    const sboeOpen = !S().mine.includes('tx-sboe-5') && !S().notMine.includes('tx-sboe-5');
    off(['tx-sboe-5']);
    pass(au4, S(), cityHall, answers);
    check('maps, ownership: and "Not on my ballot" on a race the lookup hadn’t placed yet survives the map that would place it',
      sboeOpen && S().notMine.includes('tx-sboe-5') && !S().mine.includes('tx-sboe-5'), JSON.stringify([sboeOpen, S().mine, S().notMine]));
    // A guess made before the lookup is still the lookup's to replace: the Census's districts are the
    // official ones, and asking is how the voter meant to find out (unchanged from before the maps).
    st.S.b = st.emptyBallotState('');
    answer('federal|U.S. Representative', 'tx-us-house-37');
    passes()(au4, S(), cityHall, []);
    check('maps, ownership: a Congress guess from before the lookup gets the Census’s answer', S().districts['federal|U.S. Representative'] === 'tx-us-house-10', JSON.stringify(S().districts));
    // "Not on my ballot" takes a race out of `mine` (and so off the ballot) whoever put it there.
    st.S.b = st.emptyBallotState('');
    passes()(au4, S(), cityHall, answers);
    off(['tx-sboe-5']);
    check('maps, ownership: "Not on my ballot" on a race the address put on takes it off, as the voter’s', S().notMine.includes('tx-sboe-5') && !S().mine.includes('tx-sboe-5') && !S().addrSet.includes('tx-sboe-5'), JSON.stringify([S().mine, S().notMine]));
    // The way back on a race in `mine`: named as the address's only when the address put it there.
    const flat = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    st.S.b = st.emptyBallotState('');
    passes()(au4, S(), cityHall, answers);
    const byAddr = views.open.openHTML(au4.byId.get('tx-sboe-5'));
    on('tx-travis-constable-4');
    const byYou = views.open.openHTML(au4.byId.get('tx-travis-constable-4'));
    check('maps, ownership: a race on your ballot keeps "Not on my ballot", saying when it was your address',
      /Your address puts it on your ballot\. Not on my ballot/.test(flat(byAddr)) && /data-act="notmine" data-id="tx-sboe-5"/.test(byAddr)
      && /On your ballot\. Not on my ballot/.test(flat(byYou)) && !/Your address puts it/.test(flat(byYou)) && !/Only on some ballots/.test(flat(byYou)),
      `${flat(byAddr).slice(0, 200)} || ${flat(byYou).slice(0, 200)}`);
    // 3. "Not sure" ('*') is no answer: the box still says which maps couldn't settle the question,
    // and the address answers what it can.
    const council = (answer1) => au4.places[0].maps.map((meta) => ({ meta, answer: meta.kind === 'council' ? answer1 : { at: 'out' } }));
    const notesFor = (res) => { st.S.b = st.emptyBallotState(''); S().districts['city|Austin City Council Member'] = '*'; address.setFromAddress(au4, S(), cityHall, address.localAnswers(res, cityHall)); return address.mapNotes(au4, S(), cityHall, res).join(' '); };
    const nFail = notesFor(council(null)), nLine = notesFor(council({ at: 'near', why: 'line' })), nUnsure = notesFor(council({ at: 'near', why: 'unsure' }));
    check('maps, ownership: with council "Not sure", a council map that didn’t load, sat at a line or couldn’t tell still says so',
      nFail === 'We couldn’t check your council district just now. Your official sample ballot shows it.'
      && nLine === 'Your address is right at a council district line, so we didn’t guess. Your official sample ballot shows yours.'
      && nUnsure === 'We couldn’t tell your council district from your address. Your official sample ballot shows it.',
      [nFail, nLine, nUnsure].join(' | '));
    st.S.b = st.emptyBallotState('');
    S().districts['school|Del Valle ISD Trustee'] = '*';
    address.setFromAddress(au4, S(), cityHall, []);
    check('maps, ownership: "Not sure" on Del Valle’s trustees, and the Census says Austin ISD: answered "none"', S().districts['school|Del Valle ISD Trustee'] === 'none', JSON.stringify(S().districts));
    st.S.b = st.emptyBallotState('');
  }
  // Williamson County (Oct 26): Round Rock, the Williamson side of Pflugerville, and Williamson-side
  // Austin, on the shipped maps at public buildings (scripts/maps/test-points.json).
  {
    const TP = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'maps', 'test-points.json'), 'utf8')).points.map((p) => [p.name, p]));
    const w = (name) => ({ point: { lon: TP[name].point[0], lat: TP[name].point[1] }, block: { lon: TP[name].block[0], lat: TP[name].block[1] } });
    const topo = new Map();
    const fcOf = (meta) => { if (!topo.has(meta.file)) topo.set(meta.file, maps.fromTopo(JSON.parse(fs.readFileSync(path.join(DATA, meta.file), 'utf8')))); return topo.get(meta.file); };
    const resultsAt = (ballot, name) => maps.ballotMaps(ballot).map(({ meta }) => ({ meta, answer: maps.answerAt(fcOf(meta), w(name), { edge: maps.edgeOf(meta) }) }));
    const lookup = (ballot, r, name) => {
      st.S.b = st.emptyBallotState('');
      const res = resultsAt(ballot, name);
      const line = address.addrSummary(address.setFromAddress(ballot, st.S.b, r, address.localAnswers(res, r)));
      return { line, notes: address.mapNotes(ballot, st.S.b, r, res), s: st.S.b };
    };
    const rr = open('TX', ['round-rock-tx']);
    const pf = open('TX', ['pflugerville-tx']);
    const au5 = open('TX', ['austin-tx']);
    const rrHall = { cd: 17, upper: 5, lower: 136, schools: ['Round Rock Independent School District'], county: 'Williamson' };
    const kinds = (ballot) => maps.ballotMaps(ballot).map(({ meta }) => meta.file.replace(/^map-|\.topo\.json$/g, '')).sort().join(' ');
    check('maps, Williamson: Round Rock and Pflugerville read both counties’ precincts and the Williamson SBOE map; Austin adds only the SBOE map',
      kinds(rr) === 'travis-county-tx-precincts williamson-county-tx-precincts williamson-county-tx-sboe' && kinds(pf) === kinds(rr)
      && kinds(au5) === 'austin-tx-council travis-county-tx-aisd-trustee travis-county-tx-dvisd-trustee travis-county-tx-precincts williamson-county-tx-sboe', `${kinds(rr)} || ${kinds(au5)}`);
    // Round Rock City Hall: voting precinct 150, commissioner and JP precinct 1, SBOE District 10.
    const a = lookup(rr, rrHall, 'Round Rock City Hall');
    check('maps, Williamson: Round Rock City Hall: JP 1 on, commissioner "none" (precinct 1 isn’t up), SBOE 5 off, and the line names the JP race',
      a.s.districts['judicial|Justice of the Peace'] === 'tx-wilco-jp-1' && a.s.districts['county|County Commissioner'] === 'none' && a.s.notMine.includes('tx-sboe-5') && /Justice of the Peace, Precinct 1\b/.test(a.line),
      JSON.stringify([a.line, a.s.districts, a.s.notMine]));
    check('maps, Williamson: and the box shows its voting precinct, with no "your county races" line', a.notes.join(' | ') === 'Your voting precinct: 150 (Williamson County).', a.notes.join(' | '));
    // A Williamson building on Pflugerville's ballot, where both counties' races are listed: the
    // Williamson map answers, the Travis races in the same questions go, and no one is told their
    // county's races are missing. Pflugerville City Hall (Travis) the other way round.
    const b = lookup(pf, rrHall, 'Williamson County Jester Annex');
    check('maps, Williamson: Pflugerville, Williamson side: JP 1 (Williamson’s), commissioner "none", SBOE 5 off, no "your county races" line',
      b.s.districts['judicial|Justice of the Peace'] === 'tx-wilco-jp-1' && b.s.districts['county|County Commissioner'] === 'none' && b.s.notMine.includes('tx-sboe-5') && !b.notes.some((t) => /Your county races/.test(t)) && b.notes.includes('Your voting precinct: 145 (Williamson County).'),
      JSON.stringify([b.s.districts, b.notes]));
    const pfHall = { cd: 10, upper: 14, lower: 50, schools: ['Pflugerville Independent School District'], county: 'Travis' };
    const c = lookup(pf, pfHall, 'Pflugerville City Hall');
    check('maps, Williamson: Pflugerville, Travis side: Travis JP 2, SBOE 5 on, and no "your county races" line now that the ballot lists both counties’',
      c.s.districts['judicial|Justice of the Peace'] === 'tx-travis-jp-2' && c.s.mine.includes('tx-sboe-5') && !c.notes.some((t) => /Your county races/.test(t)),
      JSON.stringify([c.s.districts, c.notes]));
    // Travis-side Round Rock (a Travis building stands in): SBOE from the Travis precinct, the
    // Williamson races off, and the box says whose county races these are.
    const d = lookup(rr, { ...rrHall, county: 'Travis' }, 'Canyon Vista Middle School');
    check('maps, Williamson: Round Rock, Travis side: SBOE 5 on from the Travis precinct, Williamson’s commissioner and JP "none", and the box says so',
      d.s.mine.includes('tx-sboe-5') && d.s.districts['county|County Commissioner'] === 'none' && d.s.districts['judicial|Justice of the Peace'] === 'none'
      && d.notes[0] === 'Your county races are Travis County’s. This guide lists Williamson County’s; your official sample ballot shows yours.',
      JSON.stringify([d.s.districts, d.s.mine, d.notes]));
    // A county's map answers only when the Census names that county (Codex on #23). The SBOE map
    // reaches 1.5 km past Williamson on purpose; Canyon Vista Middle School sits in Travis close to
    // the line, inside that reach, so it is the case that matters: the map has an answer there.
    const sboeMeta = maps.ballotMaps(rr).find(({ meta }) => meta.file.includes('williamson-county-tx-sboe')).meta;
    const sboeAt = maps.answerAt(fcOf(sboeMeta), w('Canyon Vista Middle School'), { edge: maps.edgeOf(sboeMeta) });
    const fromWilco = (r, name) => address.localAnswers(resultsAt(rr, name), r).filter((x) => x.meta.county === 'Williamson').map((x) => `${x.meta.kind} ${x.props.label}`);
    check('maps, Williamson county guard: the SBOE map does answer at Canyon Vista Middle School (Travis, within its 1.5 km reach), so the guard is what keeps it out',
      sboeAt.at === 'in' && sboeAt.props.label === '5', JSON.stringify(sboeAt));
    check('maps, Williamson county guard: Williamson’s maps answer for a Williamson address, and for no other county’s',
      fromWilco(rrHall, 'Round Rock City Hall').join(' ') === 'precincts 150 sboe 10' && fromWilco({ ...rrHall, county: 'Travis' }, 'Canyon Vista Middle School').length === 0, JSON.stringify([fromWilco(rrHall, 'Round Rock City Hall'), fromWilco({ ...rrHall, county: 'Travis' }, 'Canyon Vista Middle School')]));
    const noCounty = [null, undefined, '', '  '].map((county) => {
      const x = lookup(rr, { ...rrHall, county }, 'Canyon Vista Middle School');
      return { county, wilco: fromWilco({ ...rrHall, county }, 'Canyon Vista Middle School').length, sboe: x.s.mine.includes('tx-sboe-5') ? 'on' : x.s.notMine.includes('tx-sboe-5') ? 'off' : 'open', comm: x.s.districts['county|County Commissioner'], jp: x.s.districts['judicial|Justice of the Peace'], notes: x.notes.length };
    });
    check('maps, Williamson county guard: when the Census names no county, no county’s map answers: SBOE, commissioner and JP stay for the sample ballot',
      noCounty.every((x) => x.wilco === 0 && x.sboe === 'open' && x.comm === undefined && x.jp === undefined), JSON.stringify(noCounty));
    // Hays-side Austin (a Travis building stands in; the Census says Hays): the city's council map still
    // answers, every county's map is set aside, Travis's county races come off, SBOE stays open.
    const h = lookup(au5, { cd: 37, upper: 25, lower: 45, schools: ['Austin Independent School District'], county: 'Hays' }, 'Southeast Branch Library');
    check('maps, Williamson county guard: Hays-side Austin: council from the city’s map, Travis’s county races off, SBOE open, and the box says whose',
      /^tx-austin-council-\d$|^none$/.test(h.s.districts['city|Austin City Council Member'] || '') && h.s.districts['county|County Commissioner'] === 'none' && h.s.districts['judicial|Justice of the Peace'] === 'none'
      && !h.s.mine.includes('tx-sboe-5') && !h.s.notMine.includes('tx-sboe-5') && /^Your county races are Hays County’s/.test(h.notes[0] || ''),
      JSON.stringify([h.s.districts, h.s.mine, h.notes]));
    // Williamson-side Austin: the SBOE race settles now (District 5 there), Travis's county races stay off.
    const e = lookup(au5, { cd: 37, upper: 14, lower: 136, schools: ['Round Rock Independent School District'], county: 'Williamson' }, 'Spicewood Springs Branch Library');
    check('maps, Williamson: Williamson-side Austin: SBOE 5 on from the Williamson SBOE map, Travis’s county races off, and the box still says whose',
      e.s.mine.includes('tx-sboe-5') && e.s.districts['county|County Commissioner'] === 'none' && /State Board of Education, District 5/.test(e.line) && /^Your county races are Williamson County’s/.test(e.notes[0] || ''),
      JSON.stringify([e.line, e.s.districts, e.notes]));
    st.S.b = st.emptyBallotState('');
  }
  // A district's seats (Oct 26): Dallas elects two justices of the peace in each precinct ("Precinct 1,
  // Place 1" and "Place 2"), both on every ballot in that precinct, as Washington elects two
  // representatives per district ("Position 1" and "Position 2"). One answer must show both.
  {
    const da = open('TX', ['dallas-tx']);
    const jp = da.groups.find((g) => g.key === 'judicial|Justice of the Peace');
    st.S.ui.row = `q:${jp.key}`;
    const qh = views.ledger.sectionHTML('judicial', bl.entriesBySection().get('judicial') || []);
    const picks = [...qh.matchAll(/data-act="district" data-g="judicial\|Justice of the Peace" data-v="(tx-dallas-jp-[^"]+)"[^>]*><b>([^<]*)<\/b>/g)].map((m) => `${m[1]}=${m[2]}`);
    check('seats: Dallas’s JP question offers each precinct once, by its precinct, and counts 5 districts',
      picks.join(' | ') === 'tx-dallas-jp-1-1=Precinct 1 | tx-dallas-jp-2-1=Precinct 2 | tx-dallas-jp-3-1=Precinct 3 | tx-dallas-jp-4-1=Precinct 4 | tx-dallas-jp-5-1=Precinct 5' && /Dallas has 5 of these districts\./.test(qh), picks.join(' | '));
    st.S.ui.row = null;
    st.S.b.districts[jp.key] = 'tx-dallas-jp-3-1';
    const shown = (bl.entriesBySection().get('judicial') || []).filter((e) => e.t === 'item' && /dallas-jp/.test(e.id)).map((e) => e.id);
    check('seats: answering Precinct 3 shows both of its places, and no other precinct’s', shown.join(' ') === 'tx-dallas-jp-3-1 tx-dallas-jp-3-2', shown.join(' '));
    const gl = views.ledger.sectionHTML('judicial', bl.entriesBySection().get('judicial') || []).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    check('seats: and the answered question names the precinct, not one place', /Justice of the Peace: Precinct 3 Change/.test(gl), gl.slice(0, 160));
    check('seats: places of different precincts aren’t one seat',
      !bl.sameSeat(da.byId.get('tx-dallas-jp-3-1'), da.byId.get('tx-dallas-jp-4-2')) && bl.sameSeat(da.byId.get('tx-dallas-jp-3-1'), da.byId.get('tx-dallas-jp-3-2')));
    // Two offices that happen to share a seat ("At-Large Position 1" and "2" of two different boards) aren't
    // one seat either (Codex on #24: the check above compared only JP races).
    const seat = (office, district) => ({ kind: 'contest', id: `${office}|${district}`, office, district });
    check('seats: the same seat of two different offices isn’t one seat; of one office it is',
      !bl.sameSeat(seat('Board A Director', 'At-Large Position 1'), seat('Board B Director', 'At-Large Position 2'))
      && bl.sameSeat(seat('Board A Director', 'At-Large Position 1'), seat('Board A Director', 'At-Large Position 2')));
    // "Not sure" shows every race, so a question whose districts have two seats counts races (Codex on #24).
    st.S.b.districts[jp.key] = '*';
    const comm = da.groups.find((g) => g.key === 'county|County Commissioner');
    st.S.b.districts[comm.key] = '*';
    const unsure = (sec) => views.ledger.sectionHTML(sec, bl.entriesBySection().get(sec) || []).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    check('seats: "Not sure" on Dallas’s JP question says "showing all 10 races"; on its commissioner question, "showing all 2 districts"',
      /Justice of the Peace: showing all 10 races/.test(unsure('judicial')) && /County Commissioner: showing all 2 districts/.test(unsure('county')),
      `${(unsure('judicial').match(/Justice of the Peace: [^C]*/) || [''])[0]} | ${(unsure('county').match(/County Commissioner: [^C]*/) || [''])[0]}`);
    st.S.b.districts = {};
    const se = open('WA', ['seattle-wa']);
    const hd = se.groups.find((g) => /State Representative/.test(g.office));
    const a = se.byId.get(hd.members[0]);
    check('seats: Washington’s two House positions per district are still one seat', hd.members.filter((m) => bl.sameSeat(a, se.byId.get(m))).length === 1, hd.members.join(' '));
    st.S.b = st.emptyBallotState('');
  }
  // Dallas County (Oct 26): one map, the county's 791 precincts merged into 28 pieces by commissioner,
  // JP and SBOE district, settles all four county questions. At public buildings:
  {
    const TP = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'maps', 'test-points.json'), 'utf8')).points.map((p) => [p.name, p]));
    const da = open('TX', ['dallas-tx']);
    const metas = maps.ballotMaps(da).map((x) => x.meta);
    const fc = maps.fromTopo(JSON.parse(fs.readFileSync(path.join(DATA, metas[0].file), 'utf8')));
    const at = (name) => { const p = TP[name]; return [{ meta: metas[0], answer: maps.answerAt(fc, { point: { lon: p.point[0], lat: p.point[1] }, block: { lon: p.block[0], lat: p.block[1] } }, { edge: maps.edgeOf(metas[0]) }) }]; };
    const lookup = (r, name) => { st.S.b = st.emptyBallotState(''); const res = at(name); const line = address.addrSummary(address.setFromAddress(da, st.S.b, r, address.localAnswers(res, r))); return { line, notes: address.mapNotes(da, st.S.b, r, res), s: st.S.b }; };
    check('maps, Dallas: one small map', metas.length === 1 && metas[0].kind === 'county-districts' && metas[0].bytes < 40000 && fc.features.length === 28, JSON.stringify(metas.map((m) => [m.kind, m.bytes, fc.features.length])));
    const hall = lookup({ cd: 33, upper: 23, lower: 114, schools: ['Dallas Independent School District'], county: 'Dallas' }, 'Dallas City Hall');
    const jpRows = (bl.entriesBySection().get('judicial') || []).filter((e) => e.t === 'item' && /dallas-jp/.test(e.id)).map((e) => e.id);
    check('maps, Dallas: City Hall: JP Precinct 1 (both places), Constable 1, SBOE 13, commissioner "none" (precinct 3 isn’t up)',
      hall.s.districts['judicial|Justice of the Peace'] === 'tx-dallas-jp-1-1' && jpRows.join(' ') === 'tx-dallas-jp-1-1 tx-dallas-jp-1-2' && hall.s.districts['county|Constable'] === 'tx-dallas-constable-1'
      && hall.s.districts['state|Member, State Board of Education'] === 'tx-sboe-13' && hall.s.districts['county|County Commissioner'] === 'none',
      JSON.stringify([hall.s.districts, jpRows]));
    check('maps, Dallas: and the line names the precinct once, not a place', /State Board of Education, District 13 · Justice of the Peace, Precinct 1 · Constable, Precinct 1\.$/.test(hall.line) && !/Place/.test(hall.line), hall.line);
    check('maps, Dallas: nothing on City Hall’s ballot still depends on the address, and the box adds nothing', views.ledger.addressCount() === 0 && hall.notes.length === 0, `${views.ledger.addressCount()} | ${hall.notes.join(' | ')}`);
    const irving = lookup({ cd: 33, upper: 9, lower: 105, schools: ['Irving Independent School District'], county: 'Dallas' }, 'Irving City Hall');
    check('maps, Dallas: Irving City Hall: commissioner Precinct 4, JP 4', irving.s.districts['county|County Commissioner'] === 'tx-dallas-commissioner-4' && irving.s.districts['judicial|Justice of the Peace'] === 'tx-dallas-jp-4-1', JSON.stringify(irving.s.districts));
    // Collin-side Dallas: Dallas County's races aren't theirs, and the box says so; SBOE stays open.
    const collin = lookup({ cd: 4, upper: 2, lower: 70, schools: ['Plano Independent School District'], county: 'Collin' }, 'Renner Frankford Branch Library');
    check('maps, Dallas: Collin-side Dallas: Dallas County’s commissioner, JP and constable "none", SBOE open, and whose county races they are',
      collin.s.districts['county|County Commissioner'] === 'none' && collin.s.districts['judicial|Justice of the Peace'] === 'none' && collin.s.districts['county|Constable'] === 'none' && collin.s.districts['state|Member, State Board of Education'] === undefined
      && collin.notes[0] === 'Your county races are Collin County’s. This guide lists Dallas County’s; your official sample ballot shows yours.',
      JSON.stringify([collin.s.districts, collin.notes]));
    st.S.b = st.emptyBallotState('');
  }
  // Harris County (Oct 26): Houston's one map, the county's 1,224 precincts merged into 37 pieces by
  // commissioner, JP and SBOE district. Houston's JP races are each precinct's Place 2 alone.
  {
    const TP = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'maps', 'test-points.json'), 'utf8')).points.map((p) => [p.name, p]));
    const hou = open('TX', ['houston-tx']);
    const metas = maps.ballotMaps(hou).map((x) => x.meta);
    const fc = maps.fromTopo(JSON.parse(fs.readFileSync(path.join(DATA, metas[0].file), 'utf8')));
    const at = (name) => { const p = TP[name]; return [{ meta: metas[0], answer: maps.answerAt(fc, { point: { lon: p.point[0], lat: p.point[1] }, block: { lon: p.block[0], lat: p.block[1] } }, { edge: maps.edgeOf(metas[0]) }) }]; };
    const lookup = (r, name) => { st.S.b = st.emptyBallotState(''); const res = at(name); const line = address.addrSummary(address.setFromAddress(hou, st.S.b, r, address.localAnswers(res, r))); return { line, notes: address.mapNotes(hou, st.S.b, r, res), s: st.S.b }; };
    check('maps, Harris: one map, 37 pieces', metas.length === 1 && metas[0].kind === 'county-districts' && fc.features.length === 37 && metas[0].bytes < 75000, JSON.stringify(metas.map((m) => [m.kind, m.bytes, fc.features.length])));
    const hall = lookup({ cd: 18, upper: 13, lower: 147, schools: ['Houston Independent School District'], county: 'Harris' }, 'Houston City Hall');
    check('maps, Harris: City Hall: JP Precinct 1 (its Place 2), SBOE 4 (the unexpired term), commissioner "none" (precinct 1 isn’t up)',
      hall.s.districts['judicial|Justice of the Peace'] === 'tx-harris-jp-1-2' && hall.s.districts['state|Member, State Board of Education'] === 'tx-sboe-4' && hall.s.districts['county|County Commissioner'] === 'none',
      JSON.stringify(hall.s.districts));
    check('maps, Harris: the line names SBOE District 4 and JP Precinct 1, and nothing is left for the sample ballot',
      /State Board of Education, District 4 · Justice of the Peace, Precinct 1\.$/.test(hall.line) && views.ledger.addressCount() === 0 && hall.notes.length === 0, `${hall.line} | ${views.ledger.addressCount()}`);
    const pas = lookup({ cd: 9, upper: 6, lower: 144, schools: ['Pasadena Independent School District'], county: 'Harris' }, 'Pasadena City Hall');
    check('maps, Harris: Pasadena City Hall: commissioner Precinct 2, JP 2', pas.s.districts['county|County Commissioner'] === 'tx-harris-commissioner-2' && pas.s.districts['judicial|Justice of the Peace'] === 'tx-harris-jp-2-2', JSON.stringify(pas.s.districts));
    // Fort Bend-side Houston: Harris County's races aren't theirs, and the box says so; SBOE stays open.
    const fb = lookup({ cd: 18, upper: 13, lower: 27, schools: ['Fort Bend Independent School District'], county: 'Fort Bend' }, 'Missouri City City Hall');
    check('maps, Harris: Fort Bend-side: Harris County’s commissioner and JP "none", SBOE open, and whose county races they are',
      fb.s.districts['county|County Commissioner'] === 'none' && fb.s.districts['judicial|Justice of the Peace'] === 'none' && fb.s.districts['state|Member, State Board of Education'] === undefined
      && fb.notes[0] === 'Your county races are Fort Bend County’s. This guide lists Harris County’s; your official sample ballot shows yours.',
      JSON.stringify([fb.s.districts, fb.notes]));
    st.S.b = st.emptyBallotState('');
  }
  // The Census answer keeps the point and the block's interior point, for the maps only.
  const g = geo.parseCensus({ result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, AUSTIN, TX, 78701', coordinates: { x: -97.746669, y: 30.26496 }, geographies: { States: [{ STATE: '48' }], '2020 Census Blocks': [{ INTPTLAT: '+30.2646818', INTPTLON: '-097.7472987' }] } }] } })[0];
  check('maps: parseCensus keeps the point and the block’s interior point', g.point.lon === -97.746669 && g.point.lat === 30.26496 && g.block.lon === -97.7472987 && g.block.lat === 30.2646818, JSON.stringify([g.point, g.block]));
  const g0 = geo.parseCensus({ result: { addressMatches: [{ matchedAddress: 'TEST', geographies: {} }] } })[0];
  check('maps: and none when the Census sends none', g0.point === null && g0.block === null);
  st.S.b = st.emptyBallotState('');
}

/* ---------- visit counts (Oct 28): what may reach Vercel Web Analytics (src/stats.ts) ---------- */
{
  const stats = await load('/src/stats.ts');
  // Every address is cut to its origin and path: a save link's hash and ?try= never go.
  check('stats: cleanUrl drops the hash and the query', stats.cleanUrl('https://vote.kevinhg.com/?try=aunt&today=2026-11-03#v1~TX~austin-tx~78704~abc') === 'https://vote.kevinhg.com/');
  check('stats: cleanUrl passes a plain path as it is', stats.cleanUrl('https://vote.kevinhg.com/') === 'https://vote.kevinhg.com/' && stats.cleanUrl('https://voting-guide-git-analytics-kevinhg.vercel.app/') === 'https://voting-guide-git-analytics-kevinhg.vercel.app/');
  check('stats: a ZIP in the path, written or encoded, sends nothing', stats.cleanUrl('https://vote.kevinhg.com/78704') === null && stats.cleanUrl('https://vote.kevinhg.com/78%3704') === null);
  check('stats: an at sign in the path, written or encoded, sends nothing', stats.cleanUrl('https://vote.kevinhg.com/a@b.co') === null && stats.cleanUrl('https://vote.kevinhg.com/a%40b.co') === null);
  check('stats: a path that won’t decode, or an address that won’t parse, sends nothing', stats.cleanUrl('https://vote.kevinhg.com/%E0%A4%A') === null && stats.cleanUrl('not an address') === null);
  check('stats: only the path is checked: a preview host with five digits in a row still counts, and a user name goes', stats.cleanUrl('https://voting-guide-a12345bcd-kevinhg.vercel.app/?try=aunt') === 'https://voting-guide-a12345bcd-kevinhg.vercel.app/' && stats.cleanUrl('https://me@vote.kevinhg.com/') === 'https://vote.kevinhg.com/');
  const ev = { type: 'event', url: 'https://vote.kevinhg.com/?try=fresh#v2~CO~aurora-co~80010', payload: { name: 'view', data: { name: 'plan' } } };
  const sent = stats.beforeSend(ev);
  check('stats: beforeSend cuts the address and keeps the rest of the event', !!sent && sent.url === 'https://vote.kevinhg.com/' && sent.type === 'event' && sent.payload === ev.payload && ev.url.includes('#'), JSON.stringify(sent));
  check('stats: beforeSend drops an event whose address still holds a ZIP', stats.beforeSend({ type: 'pageview', url: 'https://vote.kevinhg.com/78704?x=1' }) === null);
  check('stats: it loads on the guide’s Vercel hosts only', ['vote.kevinhg.com', 'voting-guide-silk.vercel.app', 'voting-guide-git-analytics-kevinhg.vercel.app'].every(stats.onVercel)
    && !['localhost', '127.0.0.1', 'evilkevinhg.com', 'vote.kevinhg.com.example.org', 'vercel.app.example.org'].some(stats.onVercel));
  check('stats: event values are short plain tokens, never a ZIP or an at sign', stats.plainData({ state: 'TX', how: 'zip' }) && stats.plainData({ kind: 'follow_up' }) && stats.plainData({ state: 'MO' })
    && !stats.plainData({ state: '78704' }) && !stats.plainData({ state: 'TX-78704' }) && !stats.plainData({ kind: 'a@b.co' }) && !stats.plainData({ n: 5 }) && !stats.plainData({ how: 'two words' }) && !stats.plainData({ how: '' }));
  // A ballot counts by its state only (app.ts shown() sends b.st): a place, or a set of places, that only one ZIP
  // leads to would name the ZIP. Every ballot the index can open, each ZIP's places and each statewide one,
  // must count as a two-letter state the index covers with a statewide ballot (which any of its ZIPs opens).
  const ballotOf = (s, ids) => bl.buildBallot(read(`state-${s}.json`), ids.map((id) => read(`place-${id}.json`)));
  const sets = [...new Set(Object.values(INDEX.zips).map((ids) => ids.join('+')))].map((k) => k ? k.split('+') : []);
  const opens = [...sets.map((ids) => [ids.length ? INDEX.places[ids[0]].state : null, ids]), ...Object.keys(INDEX.states).map((s) => [s, []])].filter(([s]) => s);
  const odd = opens.filter(([s, ids]) => {
    const v = ballotOf(s, ids).st;
    return !(/^[A-Z]{2}$/.test(v) && INDEX.states[v] && stats.plainData({ state: v, how: 'zip' }) && ids.every((id) => INDEX.places[id].state === v));
  }).map(([s, ids]) => ids.join('+') || s);
  check('stats: every ballot the index can open counts as its state code, which has a statewide ballot of its own', opens.length > Object.keys(INDEX.states).length && odd.length === 0, JSON.stringify(odd));
  check('stats: the places one ZIP alone leads to (Ballwin, Clayton, Webster Groves) are in the index, and count as their state', ['ballwin-mo', 'clayton-mo', 'webster-groves-mo'].every((id) => Object.values(INDEX.zips).filter((ids) => ids.includes(id)).length === 1 && ballotOf('MO', [id]).st === 'MO'));
  // Torrance is wholly in Assembly District 66, so the shared LA race is on its ballot outright (its scope says "all of Torrance"), not a "may apply".
  const torr = ballotOf('CA', ['torrance-ca']);
  check('torrance: Assembly District 66 is on the ballot, not a maybe', torr.order.includes('ca-assembly-66') && !torr.mayApply.has('ca-assembly-66'));
  // The referring site, as Vercel's script may see it once startStats() has shadowed document.referrer.
  check('stats: referrerOrigin keeps the origin and drops the path and the query', stats.referrerOrigin('https://referrer.example/search?zip=78704&q=a@b.co#x') === 'https://referrer.example' && stats.referrerOrigin('http://news.example.org:8080/a/b') === 'http://news.example.org:8080' && stats.referrerOrigin('https://me:pw@referrer.example/') === 'https://referrer.example');
  check('stats: referrerOrigin gives nothing for no referrer or one that isn’t a web address', ['', 'not an address', 'about:blank', 'android-app://com.google.android.gm/', 'javascript:alert(1)', 'file:///etc/hosts', null, undefined].every((r) => stats.referrerOrigin(r) === ''));
  // Off Vercel, with no queue: nothing happens and nothing throws.
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    delete globalThis.window;
    let threw = false;
    try { stats.track('ballot', { state: 'TX', how: 'zip' }); } catch { threw = true; }
    check('stats: track with no analytics does nothing and never throws', !threw && typeof globalThis.window === 'undefined');
    globalThis.window = {};
    threw = false;
    try { stats.track('view', { name: 'plan' }); } catch { threw = true; }
    check('stats: track on a page without Vercel’s queue does nothing', !threw && !('va' in globalThis.window) && !('vaq' in globalThis.window));
    // With a queue (the package's own window.va): exactly the name and the data, and a ZIP or an at sign drops it.
    const got = [];
    globalThis.window = { va: (...a) => got.push(a) };
    stats.track('ballot', { state: 'TX', how: 'zip' });
    stats.track('request', { kind: 'city' });
    stats.track('ballot', { state: '78704', how: 'zip' });
    stats.track('share', { act: 'a@b.co' });
    check('stats: with the queue, track hands it the name and data only, and drops a ZIP or an at sign', got.length === 2
      && JSON.stringify(got) === JSON.stringify([['event', { name: 'ballot', data: { state: 'TX', how: 'zip' } }], ['event', { name: 'request', data: { kind: 'city' } }]]), JSON.stringify(got));
    globalThis.window = { va: () => { throw new Error('queue broke'); } };
    threw = false;
    try { stats.track('view', { name: 'ballot' }); } catch { threw = true; }
    check('stats: a broken queue never breaks the page', !threw);
  } finally {
    if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window;
  }
  // The promise the page makes (views/shelf.ts): the How text's privacy item and the Support shelf.
  const was = st.S.ui.report;
  st.S.ui.report = { kind: 'how', f: {}, what: '', tag: '', hint: '', along: null, state: 'edit', err: false, fk: '', back: null };
  const how = st.S.ui.report && views.shelf.shelfHTML();
  st.S.ui.report = { ...st.S.ui.report, kind: 'support' };
  const sup = views.shelf.shelfHTML();
  st.S.ui.report = was;
  // Oct 28: one fact to a sub-bullet (Kevin: "give it sub-bullets so it's easy to skim"), every one still there.
  const priv = (how.match(/<li class="how-priv"><b>Your privacy\.<\/b><ul class="how-sub">([\s\S]*?)<\/ul><\/li>/) || [])[1] || '';
  const facts = ['<li>No accounts, no ads, no cookies.</li>', 'We count visits with Vercel’s cookie-free analytics.', 'the screens you open', 'when you send a form (never what’s in it)', 'which state your ballot is for', 'the site that sent you here', 'your rough location, browser, operating system and device type',
    'Neither count ever gets your address, ZIP or picks, or which races you open.', 'Neither keeps your IP address or can tell who you are.', '<li>Your picks stay on your device unless you share your save link.</li>', '<li>An address you type goes only to the Census Bureau’s lookup, and we never keep it.</li>', '<li>If the page breaks, it sends us a crash report with no address, no picks and no IP address.</li>',
    // Kevin's own count (Dec 23): what it keeps, and for how long.
    'Kevin counts them on his own site too: which screens open, whether you gave a ZIP or opened a race, which part of the page you tap, how far you scroll and for how long', 'the town your connection is in (only the country in Europe)', 'how fast the page loads and what breaks', 'He deletes each visit after 90 days.'];
  check('stats: the How text says what is counted and what never is, one fact to a line', (priv.match(/<li>/g) || []).length === 7 && facts.every((f) => priv.includes(f)), facts.filter((f) => !priv.includes(f)).join(' | ') || priv.slice(0, 200));
  check('stats: no page says "no tracking" any more', !/no tracking/i.test(how) && !/no tracking/i.test(sup) && sup.includes('The guide is free, with no ads and no cookies.'));
}

/* ---------- a source you asked for, on your ballot before the merge (Oct 28, model/adds.ts) ----------
   The request's code, the vg-adds store (never vg2 or the link), the form script's status read strictly, and
   what a branch preview may bring: only sources the live data lacks, each record and row rebuilt the way
   build-data writes them, off for everyone else. A source this device holds survives a chip tap before its
   preview answers (the judge's reload gap). */
{
  const ad = mods.adds;
  const mem = new Map();
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); } }, setTimeout, clearTimeout } });
  const keep = { b: st.S.b, ballot: st.S.ballot, view: st.S.view, uiView: st.S.ui.view, tryMode: st.S.tryMode, index: st.S.index };
  try {
    // The code: 12 letters, every letter as likely as any other (bytes from 234 up are thrown back).
    const codes = Array.from({ length: 400 }, () => ad.newCode());
    check('adds: a request code is 12 lowercase letters, and 400 of them are all different', codes.every((c) => /^[a-z]{12}$/.test(c)) && new Set(codes).size === 400);
    let calls = 0;
    const fixed = (n) => { calls++; const a = new Uint8Array(n); a.fill(calls === 1 ? 255 : 0); if (calls === 1) { a[0] = 0; a[1] = 233; a[2] = 234; a[3] = 25; } return a; };
    check('adds: a byte from 234 up is thrown back, so there is no lean toward early letters', ad.newCode(fixed) === 'azzaaaaaaaaa', ad.newCode(() => new Uint8Array(16)));
    // The store.
    const T = Date.UTC(2026, 9, 28, 18);
    check('adds: remembered under vg-adds only, with whether a reply was asked, never the contact', ad.rememberAdd('abcdefghijkl', ' AURA ', true, T) && [...mem.keys()].join() === 'vg-adds'
      && JSON.stringify(JSON.parse(mem.get('vg-adds'))) === JSON.stringify([{ code: 'abcdefghijkl', name: 'AURA', at: T, reply: true }]), mem.get('vg-adds'));
    check('adds: a code that isn’t 12 letters is never kept', !ad.rememberAdd('ABCDEFGHIJKL', 'x', false, T) && !ad.rememberAdd('abc', 'x', false, T) && ad.readAdds(T).length === 1);
    ad.rememberAdd('bbbbbbbbbbbb', 'Second', false, T + 1000);
    check('adds: newest first', ad.readAdds(T + 2000).map((a) => a.code).join() === 'bbbbbbbbbbbb,abcdefghijkl');
    ad.updateAdd('abcdefghijkl', { st: 'ready', ids: ['aura'] }, T + 2000);
    check('adds: an update keeps the status word and the ids', JSON.stringify(ad.readAdds(T + 2000).find((a) => a.code === 'abcdefghijkl')) === JSON.stringify({ code: 'abcdefghijkl', name: 'AURA', at: T, reply: true, st: 'ready', ids: ['aura'] }));
    check('adds: the ids a device holds', [...ad.heldIds(T + 2000)].join() === 'aura');
    check('adds: gone after three days', ad.readAdds(T + 3 * 864e5 - 1).length === 2 && ad.readAdds(T + 3 * 864e5).map((a) => a.code).join() === 'bbbbbbbbbbbb' && ad.readAdds(T + 3 * 864e5 + 1000).length === 0);
    for (let i = 0; i < 7; i++) ad.rememberAdd(`cccccccccc${String.fromCharCode(97 + i)}${String.fromCharCode(97 + i)}`, `n${i}`, false, T + 5000 + i);
    check('adds: five at most, the newest kept', ad.readAdds(T + 9000).length === 5 && ad.readAdds(T + 9000)[0].code === 'ccccccccccgg');
    ad.forgetAdd('ccccccccccgg', T + 9000);
    check('adds: forgotten', !ad.readAdds(T + 9000).some((a) => a.code === 'ccccccccccgg'));
    mem.set('vg-adds', JSON.stringify({ code: 'abcdefghijkl' }));
    check('adds: anything but a list reads as none', ad.readAdds(T).length === 0);
    mem.set('vg-adds', JSON.stringify([{ code: 'abcdefghijkl', name: 'A', at: T, ids: ['ok-id', 'Bad Id', 7], st: 'nonsense', quiet: 'yes', email: 'a@b.co' }, { code: 'x', at: T }, null, 'abc']));
    const back = ad.readAdds(T);
    check('adds: a stored entry is read field by field: a bad id, state or flag drops, nothing else rides along', back.length === 1 && JSON.stringify(back[0]) === JSON.stringify({ code: 'abcdefghijkl', name: 'A', at: T, ids: ['ok-id'] }), JSON.stringify(back));
    mem.clear();
    // The status, strictly.
    check('adds: no answer, ok false or nonsense is "nothing yet"', ad.readStatus(null) === null && ad.readStatus({ ok: false }) === null && ad.readStatus('ready') === null && ad.readStatus([1]) === null);
    const rs = ad.readStatus({ ok: true, state: 'not_a_source', name: '  The   Paper ', note: 'x'.repeat(400), id: 'the-paper', extra: '<b>' });
    check('adds: a status keeps its word, a one-line name, a note cut at 200, and an id in the shape of one', rs.state === 'not_a_source' && rs.name === 'The Paper' && rs.note.length === 200 && rs.id === 'the-paper' && !('extra' in rs), JSON.stringify(rs).slice(0, 120));
    check('adds: a state the page doesn’t know is "still working", and a bad id is none', ad.readStatus({ ok: true, state: 'launching', id: '../x' }).state === null && ad.readStatus({ ok: true, state: 'ready', id: '../x' }).id === null);

    // What a preview brings: Austin's live bundle without AURA, and the real one as the preview.
    const sbx = read('state-TX.json');
    const real = read('place-austin-tx.json');
    const liveP = JSON.parse(JSON.stringify(real));
    liveP.endorsers = liveP.endorsers.filter((e) => e.id !== 'aura');
    for (const t of Object.keys(liveP.endorsements)) { delete liveP.endorsements[t].aura; if (!Object.keys(liveP.endorsements[t]).length) delete liveP.endorsements[t]; }
    const before = JSON.stringify([sbx, liveP]);
    const liveB = bl.buildBallot(sbx, [liveP]);
    const places = new Set(Object.keys(INDEX.places));
    const live = ad.idsIn([sbx, liveP]);
    const f = ad.pickNew([sbx, real], live, liveB.byId, liveB.order, places);
    const auraRows = Object.entries(real.endorsements).filter(([t, r]) => r.aura && liveB.byId.has(t));
    check('adds: a preview brings only the source the live data lacks', f.endorsers.map((e) => e.id).join() === 'aura', f.endorsers.map((e) => e.id).join());
    const ae = f.endorsers[0];
    check('adds: its record starts off for everyone, is marked as a preview, and keeps its fields', ae.default_on === false && ae.preview === true && ae.name === 'AURA' && ae.type === 'advocacy' && ae.lean === 'lean_left' && ae.lean_basis_kind === 'mission' && ae.guide_url === real.endorsers.find((e) => e.id === 'aura').guide_url && ae.home_places.join() === 'austin-hays-tx,austin-tx,austin-williamson-tx', JSON.stringify(ae).slice(0, 200));
    const same = (a, b) => ['s', 'c', 'note', 'why', 'url', 'date', 'conf'].every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));
    check('adds: every one of its rows on this ballot comes along, as the data has it', auraRows.length > 10 && Object.keys(f.rows).length === auraRows.length && auraRows.every(([t, r]) => f.rows[t] && same(f.rows[t].aura, r.aura)), `${Object.keys(f.rows).length} of ${auraRows.length}`);
    const nb = bl.buildBallot(ad.withFound(sbx, f), [liveP]);
    const realB = bl.buildBallot(sbx, [real]);
    check('adds: the ballot it builds has the source and its rows, as the real data would', nb.eById.has('aura') && nb.endorsers.some((e) => e.id === 'aura') && auraRows.every(([t]) => !!nb.ends[t].aura)
      && nb.order.join() === realB.order.join() && nb.endorsers.length === realB.endorsers.length, `${nb.endorsers.length} vs ${realB.endorsers.length}`);
    check('adds: the live bundles are left exactly as they came', JSON.stringify([sbx, liveP]) === before);
    check('adds: a source the live data already has is never taken again', ad.pickNew([sbx, real], ad.idsIn([sbx, real]), realB.byId, realB.order, places).endorsers.length === 0);
    check('adds: only the ids a request became, once it has some', ad.pickNew([sbx, real], live, liveB.byId, liveB.order, places, ['someone-else']).endorsers.length === 0 && ad.pickNew([sbx, real], live, liveB.byId, liveB.order, places, ['aura']).endorsers.length === 1);
    // Anything that doesn't check out is left out.
    const race = liveB.items.find((it) => it.kind === 'contest' && !it.is_retention && it.candidates.length > 1 && liveB.order.includes(it.id));
    const meas = liveB.items.find((it) => it.kind === 'measure' && liveB.order.includes(it.id));
    const mk = (rows, e = {}) => ({ state: 'TX', endorsers: [{ id: 'new-src', name: 'New Source', short: 'New', type: 'advocacy', lean: null, guide_url: 'https://example.org/g', default_on: true, endorses_candidates: true, endorses_measures: true, ...e }], endorsements: rows });
    const row = (o) => ({ s: 'endorsed', c: null, note: null, why: null, url: 'https://example.org/g', date: '2026-10-28', conf: 'verified', ...o });
    const got = ad.pickNew([mk({
      [race.id]: { 'new-src': row({ c: [race.candidates[0].name] }) },
      [meas.id]: { 'new-src': row({ c: ['MAYBE'] }) },
      'no-such-race': { 'new-src': row({ c: ['YES'] }) },
    }, { guide_url: 'javascript:alert(1)', onclick: 'x', default_on: true, lean_basis_kind: 'mission' })], live, liveB.byId, liveB.order, places);
    const g = got.endorsers[0];
    check('adds: a row naming a candidate on the race is kept; a measure row that isn’t YES or NO, and a race the ballot lacks, are dropped', !!got.rows[race.id] && !got.rows[meas.id] && !got.rows['no-such-race'], JSON.stringify(Object.keys(got.rows)));
    check('adds: a record is rebuilt field by field: no stray field, no script link, off for everyone, no basis kind without a lean', !!g && !('onclick' in g) && g.guide_url === null && g.default_on === false && !('lean_basis_kind' in g), JSON.stringify(g));
    check('adds: a choice that isn’t a candidate on the race drops the row', ad.cleanRow(row({ c: ['Not A Candidate'] }), race) === null && ad.cleanRow(row({ c: [race.candidates[0].name, race.candidates[0].name] }), race) === null && !!ad.cleanRow(row({ c: [race.candidates[0].name] }), race));
    check('adds: a row with a bad status, confidence or a choice on a non-pick is dropped; a bad link or date is cleared', ad.cleanRow(row({ s: 'maybe' }), race) === null && ad.cleanRow(row({ conf: 'sure' }), race) === null && ad.cleanRow(row({ s: 'not_found', c: ['YES'] }), meas) === null
      && ad.cleanRow(row({ c: ['YES'], url: 'http://example.org', date: 'Oct 28' }), meas).url === null && ad.cleanRow(row({ c: ['YES'], date: 'Oct 28' }), meas).date === null);
    check('adds: a source with no row on this ballot doesn’t count', ad.pickNew([mk({ 'no-such-race': { 'new-src': row({ c: ['YES'] }) } })], live, liveB.byId, liveB.order, places).endorsers.length === 0);
    const four = { state: 'TX', endorsers: ['n-a', 'n-b', 'n-c', 'n-d'].map((id) => ({ id, name: id, type: 'other' })), endorsements: { [race.id]: Object.fromEntries(['n-a', 'n-b', 'n-c', 'n-d'].map((id) => [id, row({ c: [race.candidates[0].name] })])) } };
    check('adds: more than three new sources (an old branch) takes none', ad.pickNew([four], live, liveB.byId, liveB.order, places).endorsers.length === 0);
    check('adds: two reads together, and without the ones now live', ad.mergeFound(f, got).endorsers.map((e) => e.id).sort().join() === 'aura,new-src' && ad.withoutIds(ad.mergeFound(f, got), new Set(['aura'])).endorsers.map((e) => e.id).join() === 'new-src' && ad.withoutIds(f, new Set(['aura'])) === null);

    // The reload gap: a held source this ballot lacks right now stays in your list through a chip tap.
    st.S.ballot = liveB; st.S.b = st.emptyBallotState('78704');
    st.S.b.sources = [...liveB.endorsers.filter((e) => e.default_on).map((e) => e.id), 'aura'];
    mods.lens.toggleChip(liveB, 'papers'); mods.lens.toggleChip(liveB, 'papers');
    check('adds: without a held request, a chip tap drops a source the ballot doesn’t have (as before)', st.S.b.sources === null, JSON.stringify(st.S.b.sources));
    mem.set('vg-adds', JSON.stringify([{ code: 'abcdefghijkl', name: 'AURA', at: Date.now(), ids: ['aura'] }]));
    st.S.b.sources = [...liveB.endorsers.filter((e) => e.default_on).map((e) => e.id), 'aura'];
    mods.lens.toggleChip(liveB, 'papers');
    const off = st.S.b.sources;
    mods.lens.toggleChip(liveB, 'papers');
    check('adds: with it held, a chip tap keeps it, off and on again', Array.isArray(off) && off.join() === 'aura' && Array.isArray(st.S.b.sources) && st.S.b.sources.includes('aura') && st.S.b.sources.length === liveB.endorsers.filter((e) => e.default_on).length + 1, `${JSON.stringify(off)} ${JSON.stringify(st.S.b.sources)}`);
    // A save link opened in the gap (the preview timed out, so the ballot lacks AURA) keeps it (Codex, Oct 28), and
    // the link itself is the same as ever.
    const gapState = { ...st.S.b, sources: [...liveB.endorsers.filter((e) => e.default_on).map((e) => e.id), 'aura'] };
    const gapLink = st.encodeShare(liveB, gapState);
    const gapBack = st.decodeShare(liveB, head(gapLink)).state.sources;
    check('adds: a save link opened before the preview answers keeps the held source', Array.isArray(gapBack) && gapBack.includes('aura') && gapBack.length === gapState.sources.length, JSON.stringify(gapBack));
    mem.set('vg-adds', '[]');
    check('adds: with nothing held, the link drops a source the ballot lacks, as before', !st.decodeShare(liveB, head(gapLink)).state.sources.includes('aura'));
    // Since Nov 3 the defaults plus one travel as the lens recipe: the held source is one +hash there, as any switch.
    check('adds: and the held source is one more hash in the link, as any switch', gapLink === st.encodeShare(liveB, gapState)
      && gapLink.split('~')[7] === '' && gapLink.split('~')[10] === `d+${util.hash('aura')}`, gapLink.split('~').slice(7).join('~'));
    mem.set('vg-adds', JSON.stringify([{ code: 'abcdefghijkl', name: 'AURA', at: Date.now(), ids: ['aura'] }]));
    // The other direction (Codex and Opus reviews of the lens recipe, Nov 3): the link made WHILE the preview is on the
    // ballot, opened in a reload gap (the ballot lacks it). A letter never covers a preview, so AURA always travels as
    // its own +hash and survives the gap; without that, "every source" or a chip folded it in and lost it for good.
    const auraH = `+${util.hash('aura')}`;
    const nbDef = nb.endorsers.filter((e) => e.default_on).map((e) => e.id);
    const nbChip = (k) => mods.lens.chipMembers(nb, k).map((e) => e.id);
    const previewCases = [['every source', nb.endorsers.map((e) => e.id)], ['Progressive', nbChip('progressive')], ['defaults + Progressive', [...nbDef, ...nbChip('progressive')]], ['defaults + AURA', [...nbDef, 'aura']]];
    const sorted = (l) => JSON.stringify([...new Set(l || [])].sort());
    const lost = previewCases.filter(([, sources]) => {
      const l = st.encodeShare(nb, { ...st.emptyBallotState('78704'), sources });
      const f = l.split('~');
      const back = st.decodeShare(liveB, head(l)).state.sources;
      return !sources.includes('aura') || f.length !== 11 || !f[10].endsWith(auraH) || !Array.isArray(back) || !back.includes('aura')
        || sorted(st.decodeShare(nb, head(l)).state.sources) !== sorted(sources);
    }).map(([n]) => n);
    check('adds: a link made with the preview on and opened in the reload gap keeps it (its own +hash in the recipe)', lost.length === 0, lost.join(', '));
    // The preview turned off: "every source but AURA" is plain "a", with no -hash to carry.
    const allButAura = st.encodeShare(nb, { ...st.emptyBallotState('78704'), sources: nb.endorsers.map((e) => e.id).filter((id) => id !== 'aura') });
    check('adds: a preview you left off needs no -hash: every other source is just "a"', allButAura.split('~')[10] === 'a' && !st.decodeShare(nb, head(allButAura)).state.sources.includes('aura'), allButAura.split('~').slice(7).join('~'));
    // A friend's "every source" link, made where AURA isn't a preview (live data without it), opened on this device,
    // which holds AURA as a preview: it doesn't switch AURA on for you.
    const friendA = st.encodeShare(liveB, { ...st.emptyBallotState('78704'), sources: liveB.endorsers.map((e) => e.id) });
    const opened = st.decodeShare(nb, head(friendA)).state.sources;
    check('adds: a friend\'s "a" link doesn\'t switch on a preview this device holds', friendA.split('~')[10] === 'a' && Array.isArray(opened) && !opened.includes('aura') && sorted(opened) === sorted(liveB.endorsers.map((e) => e.id)), JSON.stringify(opened && opened.length));
    st.S.ballot = nb;
    mods.lens.setSources(nb, st.S.b.sources.filter((id) => id !== 'aura'));
    check('adds: once the ballot has it, its own switch turns it off', !(st.S.b.sources || []).includes('aura'), JSON.stringify(st.S.b.sources));

    // "Show endorsements" back on keeps a held source too (Codex, Oct 28), and is the defaults otherwise.
    st.S.ballot = liveB;
    st.S.b.sources = ['aura'];
    const on2 = mods.lens.backOn(liveB);
    check('adds: "Show endorsements" back on, with only a held source in the list, keeps it beside the defaults', Array.isArray(on2) && on2.includes('aura') && on2.length === liveB.endorsers.filter((e) => e.default_on).length + 1, JSON.stringify(on2));
    mem.clear();
    check('adds: and with nothing held, back on is the defaults (null)', mods.lens.backOn(liveB) === null);
    // Which source a live request became: only what the requester typed decides (Codex, Oct 28).
    const es = realB.endorsers;
    check('adds: a typed name matches its source exactly, short or long', ad.typedSource('AURA', es)?.id === 'aura' && ad.typedSource('  aura ', es)?.id === 'aura');
    const chron = es.find((e) => /chronicle/i.test(e.name));
    check('adds: a typed name inside a source’s name, as whole words, matches when it’s the only one', !chron || ad.typedSource(chron.name.replace(/^The\s+/i, '').split(' ').slice(0, 2).join(' '), es)?.id === chron.id, chron ? chron.name : 'no Chronicle on this ballot');
    check('adds: a typed link matches the source whose guide is on that site', ad.typedSource('https://www.aura-atx.org/whatever', es)?.id === 'aura');
    check('adds: part of a word, or a short word, matches nothing', ad.typedSource('aur', es) === null && ad.typedSource('the', es) === null && ad.typedSource('', es) === null);
    const two = [{ ...es[0], id: 'x1', name: 'Travis County Democratic Party', short: 'Travis Dems' }, { ...es[0], id: 'x2', name: 'Texas Democratic Party', short: 'Texas Dems' }];
    check('adds: a name more than one source shares matches none', ad.typedSource('Democratic', two) === null);
    check('adds: the status’s id may choose among the ones that match, never add one', ad.typedSource('Democratic', two, 'x2')?.id === 'x2' && ad.typedSource('Democratic', two, 'aura') === null && ad.typedSource('nothing like it', es, 'aura') === null);
    check('adds: the status’s time is kept only in its own shape', ad.readStatus({ ok: true, state: 'live', at: '2026-10-28T18:00:00.000Z' }).at === '2026-10-28T18:00:00.000Z' && ad.readStatus({ ok: true, state: 'live', at: 'yesterday' }).at === null);

    // The banner: one request, its line by its status and how long it has waited.
    const va = views.adds;
    const now = Date.now();
    const A = (o) => ({ code: 'abcdefghijkl', name: 'https://www.aura-atx.org/guide', at: now - 60e3, ...o });
    va.statusOf.clear();
    check('adds banner: a link reads as its site', va.addName(A({})) === 'aura-atx.org' && va.addName(A({ name: 'x'.repeat(80) })).length === 60);
    const line = (o, s0) => { va.statusOf.clear(); if (s0) va.statusOf.set('abcdefghijkl', { state: s0, name: 'AURA', note: s0 === 'not_a_source' ? 'It’s a news story about other people’s picks.' : '', id: null }); return va.addLine(A(o), now); };
    check('adds banner: each status has its line', line({}) === 'Request sent for aura-atx.org. You can keep going.' && line({}, 'reading') === 'Reading AURA’s page.' && line({}, 'checking') === 'Checking AURA’s picks.'
      && line({}, 'held') === 'Kevin is checking AURA himself. If he adds it, it shows up here.' && line({}, 'blocked') === 'We can’t read AURA’s page. Can you paste their picks?'
      && line({}, 'not_a_source') === 'We can’t add AURA. It’s a news story about other people’s picks.' && line({ reply: true }, 'failed') === 'Couldn’t add AURA. Kevin will follow up.' && line({}, 'failed') === 'Couldn’t add AURA. Kevin will take a look.', line({}, 'held'));
    check('adds banner: after 20 minutes, still waiting says Kevin will follow up (or take a look, with no way to reach you)', line({ at: now - 20 * 60e3, reply: true }, 'checking') === 'Still waiting on AURA. Kevin will follow up.' && line({ at: now - 21 * 60e3 }) === 'Still waiting on aura-atx.org. Kevin will take a look.');
    check('adds banner: the last word saved shows before this visit reads one', line({ st: 'blocked' }) === 'We can’t read aura-atx.org’s page. Can you paste their picks?');
    check('adds banner: the newest open request speaks; a closed, folded in or live one doesn’t', ad.bannerAdd([A({ code: 'bbbbbbbbbbbb', quiet: true }), A({ code: 'cccccccccccc', ids: ['aura'] }), A({ code: 'dddddddddddd', st: 'live' }), A({})]).code === 'abcdefghijkl' && ad.bannerAdd([A({ quiet: true })]) === null);
    va.statusOf.clear();
    mem.set('vg-adds', JSON.stringify([A({ st: 'blocked', name: 'The <b>Paper</b>' })]));
    st.S.view = 'ballot'; st.S.ui.view = 'ballot'; st.S.tryMode = null;
    const bh = va.addsHTML(now);
    check('adds banner: blocked offers the paste, opening Add a source with the name as typed, escaped', /data-state="blocked"/.test(bh) && /data-act="shelf" data-kind="source" data-hint="paste"/.test(bh) && /data-src="The &lt;b&gt;Paper&lt;\/b&gt;"/.test(bh) && /data-act="adds-x"/.test(bh) && !/<b>Paper/.test(bh), bh);
    st.S.tryMode = 'fresh';
    check('adds banner: never in a "try as" scenario', va.addsHTML(now) === '');
    st.S.tryMode = null;

    // The shelf: the code goes along, word for word, for Add a source only.
    const along = { page: 'Your ballot', where: 'Austin, 78704', url: 'https://vote.kevinhg.com/', data: '2026-10-28 18:00 UTC', build: 'abc1234', device: 'x', errors: [], request: 'abcdefghijkl' };
    const src = { kind: 'source', f: { src: 'AURA', where: 'Austin, 78704', picks: '', reach: '' }, what: '', tag: '', hint: '', along, state: 'edit', err: false, fk: '', back: null };
    const sb2 = views.shelf.reportBody(src);
    check('adds shelf: Add a source sends "Request: <code>" last in Sent along, and the list shows it', views.shelf.alongLines(src).at(-1) === 'Request: abcdefghijkl' && sb2[common.FORM.wrong].endsWith('\nRequest: abcdefghijkl'), sb2[common.FORM.wrong]);
    // Since Dec 21 a one-tap city request carries its own (actions.ts cov-ask, model/coverage.ts askedCode); one with none, like
    // Request a city's typed form, sends no Request line.
    const { request: _r, ...noCode } = along;
    check('adds shelf: a city request carries its code when it has one, and no Request line when it has none', views.shelf.alongLines({ ...src, kind: 'city' }).at(-1) === 'Request: abcdefghijkl' && !views.shelf.alongLines({ ...src, kind: 'city', along: noCode }).some((l) => /^Request:/.test(l)));
    const keepRep = st.S.ui.report;
    st.S.ui.report = { ...src, hint: 'paste', prev: 'bbbbbbbbbbbb', f: { ...src.f, src: 'The Paper' } };
    const ph = views.shelf.shelfHTML();
    check('adds shelf: from the banner, the paste box comes first and open, required, with the policy beside it, the source filled in', ph.indexOf('id="rf-picks"') > 0 && ph.indexOf('id="rf-picks"') < ph.indexOf('id="rf-src"') && /id="rf-picks"[^>]*aria-required="true"/.test(ph) && ph.includes(views.shelf.PASTE_POLICY) && /id="rf-src"[^>]*value="The Paper"/.test(ph) && /data-hint="paste"/.test(ph) && views.shelf.requiredOf(st.S.ui.report) === 'picks', ph.slice(0, 200));
    st.S.ui.report = { ...src, state: 'sent', watched: true };
    check('adds shelf: sent and watched, it says it shows up here', /<b>Sent\.<\/b> If it checks out, it shows up right here\. Keep going\./.test(views.shelf.shelfHTML()), views.shelf.shelfHTML().slice(0, 160));
    st.S.ui.report = { ...src, state: 'sent' };
    check('adds shelf: sent where the device can’t watch, the plain line', /<b>Sent\.<\/b> Kevin reads every one\.<\/p>/.test(views.shelf.shelfHTML()), views.shelf.shelfHTML().slice(0, 160));
    st.S.ui.report = keepRep;
  } finally {
    if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window;
    st.S.b = keep.b; st.S.ballot = keep.ballot; st.S.view = keep.view; st.S.ui.view = keep.uiView; st.S.tryMode = keep.tryMode; st.S.index = keep.index;
  }
}

/* ---------- where to vote (Oct 28): a county's own links, answers and phone lines ----------
   Kevin: "the page for voting locations in austin we link to is confusing as hell. I know somewhere there's a
   simple google map." A place across county lines keeps each county's links: the voter's county's when a ZIP
   wholly in one county or the address lookup names it, each county's, labeled, when it can't tell. */
{
  const plan = mods.plan;
  const ps = views.planstrip;
  const TRAVIS_EARLY = 'https://www.google.com/maps/d/viewer?mid=1t_vWJgd_BRfKnJn_fQoHE25IV2i_0Jo';
  // Nov 3, Election Day: Travis, Williamson and Hays list their sites only as a map with no address search or a PDF, so
  // the button opens Vote.org's address lookup (today's sites, nearest first; 201 for Travis, the county's count), and
  // the county's live wait times sit under it.
  const TRAVIS_DAY = 'https://www.vote.org/polling-place-locator/';
  const TRAVIS_WAIT = 'https://updates.electionlink.net/widgets/travistx/2026-11-03/Election%20Day%20Voting%20Dashboard.html';
  const WILCO_WAIT = 'https://updates.electionlink.net/widgets/williamsontx/2026-11-03/Election%20Day%20Voting%20Dashboard.html';
  const WILCO_EARLY = 'https://updates.electionlink.net/widgets/williamsontx/2026-11-03/Early%20Voting%20Dashboard.html';
  const keep = { ballot: st.S.ballot, b: st.S.b, open: st.S.ui.open };
  const aus = read('place-austin-tx.json');
  check('where: Austin keeps Travis, Williamson and Hays links, Travis first', aus.by_county.map((c) => c.county).join('|') === 'Travis|Williamson|Hays');
  check('where: a ZIP wholly in Travis (78704) names Travis; a split ZIP (78729) names none', plan.voterCounty([aus], '78704', null) === 'Travis' && plan.voterCounty([aus], '78729', null) === null);
  check('where: the address lookup\u2019s county wins over the ZIP', plan.voterCounty([aus], '78704', 'Williamson') === 'Williamson');
  check('where: a place in one county is never localized by county', plan.voterCounty([read('place-dallas-tx.json')], '75201', 'Dallas') === null);
  const tx = read('state-TX.json').howto;
  let b = open('TX', ['austin-tx']);
  bl.localize(b, '78704', null);
  check('where: on a Travis ZIP, the plan\u2019s early voting and Election Day links are Travis\u2019s own (early map, Election Day map)', b.county === 'Travis' && b.howto.early_in_person.lookup_url === TRAVIS_EARLY && b.howto.election_day.lookup_url === TRAVIS_DAY && !b.howto.county_links, `${b.county} ${b.howto.early_in_person.lookup_url}`);
  const early = plan.nextStep(b.howto, '2026-10-28');
  const day = plan.nextStep(b.howto, '2026-11-03', false, 600);
  check('where: during early voting the button opens the early map, on Election Day the address lookup', early.primary.url === TRAVIS_EARLY && early.primary.look === 'early_in_person' && day.primary.url === TRAVIS_DAY && day.primary.look === 'election_day', `${early.primary.url} ${day.primary.url}`);
  check('where: the bundle keeps each county\u2019s wait-times page (Travis, Williamson; none for Hays) and a Travis ballot carries Travis\u2019s', aus.by_county.map((c) => c.lookups.election_day_waits || '-').join('|') === `${TRAVIS_WAIT}|${WILCO_WAIT}|-` && b.howto.election_day.waits_url === TRAVIS_WAIT, b.howto.election_day.waits_url);
  b = open('TX', ['austin-tx']);
  bl.localize(b, '78729', null);
  check('where: on a split ZIP, the state\u2019s lookup stays and each county\u2019s links are listed', b.county === null && b.howto.early_in_person.lookup_url === tx.early_in_person.lookup_url && (b.howto.county_links || []).map((c) => c.county).join('|') === 'Travis|Williamson|Hays');
  st.S.ui.open = new Set();
  // During early voting (pinned: the step depends on the day), when each county's early voting page differs.
  const hadLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?today=2026-10-28', origin: 'http://x', pathname: '/' } });
  const html = ps.planHTML();
  if (hadLoc) Object.defineProperty(globalThis, 'location', hadLoc); else delete globalThis.location;
  const btns = [...html.matchAll(/<a class="pbtn (gold|line)" href="([^"]+)"[^>]*data-county="([^"]+)">([^<]+)<\/a>/g)].map((m) => `${m[1]} ${m[3]} ${m[4]}`);
  check('where: a split ZIP\u2019s plan during early voting shows one labeled button per county, Travis first in gold', btns.join('|') === 'gold Travis Travis County|line Williamson Williamson County|line Hays Hays County' && /<p class="plan-cty">Find [a-z ]+ in your county:<\/p>/.test(html), btns.join('|'));
  bl.localize(b, '78729', 'Williamson');
  check('where: once the address lookup says Williamson, Williamson\u2019s links, and one button again', b.county === 'Williamson' && b.howto.early_in_person.lookup_url === WILCO_EARLY && b.howto.election_day.lookup_url === TRAVIS_DAY && b.howto.election_day.waits_url === WILCO_WAIT && !b.howto.county_links && !/data-county=/.test(ps.planHTML()));
  // The wait-times link shows only on Election Day while the polls are open (Nov 3).
  {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const at = (q) => Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: q, origin: 'http://x', pathname: '/' } });
    const waits = (html) => [...html.matchAll(/<p class="plan-hint plan-waits">(.*?)<\/p>/g)].map((m) => m[1]).join('');
    try {
      at('?today=2026-11-03&now=10:00');
      let bb = open('TX', ['austin-tx']);
      bl.localize(bb, '78702', null);
      let html = ps.planHTML();
      check('where: an Austin 78702 plan on Election Day: "Find where to vote" opens Vote.org, "See live wait times" Travis\u2019s dashboard', html.includes(`<a class="pbtn gold" href="${TRAVIS_DAY}" target="_blank" rel="noopener">Find where to vote</a>`) && waits(html) === `<a href="${TRAVIS_WAIT}" target="_blank" rel="noopener">See live wait times</a>`, waits(html));
      at('?today=2026-11-03&now=19:05');
      check('where: no wait-times link once the polls have closed', !waits(ps.planHTML()) && /Results are rolling in/.test(ps.planHTML()));
      at('?today=2026-11-02');
      check('where: no wait-times link before Election Day', !waits(ps.planHTML()));
      at('?today=2026-11-03&now=10:00');
      // Every county's Election Day button would open the same Vote.org page: one button, and each county's wait link.
      for (const zip of ['78729', '78750']) {
        bb = open('TX', ['austin-tx']);
        bl.localize(bb, zip, null);
        html = ps.planHTML();
        const where = [...html.matchAll(/<a class="pbtn gold" href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => `${m[2]} ${m[1]}`);
        check(`where: a split ZIP (${zip}) on Election Day shows one where-to-vote button, to Vote.org, and a wait-times link for Travis and Williamson`, bb.county === null && (bb.howto.county_links || []).length === 3 && !/data-county=/.test(html) && !/plan-cty/.test(html) && where.join('|') === `Find where to vote ${TRAVIS_DAY}` && waits(html) === `See live wait times: <a href="${TRAVIS_WAIT}" target="_blank" rel="noopener">Travis County</a> · <a href="${WILCO_WAIT}" target="_blank" rel="noopener">Williamson County</a>`, `${bb.county} ${where.join('|')} ${waits(html)}`);
      }
      bb = open('TX', ['san-antonio-tx']);
      check('where: San Antonio\u2019s Election Day button is Bexar County\u2019s own address map, with no second wait link', bb.howto.election_day.lookup_url === 'https://maps.bexar.org/ElectionWaitTimes/' && !waits(ps.planHTML()));
      open('TX', ['austin-williamson-tx']);
      const pub = views.pass.messages().pub || '';
      check('where: the work and school message keeps official links (Williamson\u2019s page, never Vote.org)', !/vote\.org/.test(pub) && /Find where to vote in .*: https:\/\/www\.wilcotx\.gov\/elections/.test(pub), pub);
      at('?today=2026-10-28');
      bb = open('TX', ['austin-tx']);
      bl.localize(bb, '78729', null);
      html = ps.planHTML();
      const cb = [...html.matchAll(/data-county="([^"]+)"/g)].map((m) => m[1]).join('|');
      check('where: the same split ZIP during early voting keeps a button per county (their early voting pages differ), and no wait link', cb === 'Travis|Williamson|Hays' && /Find early voting places in your county:/.test(html) && !waits(html), cb);
    } finally {
      if (had) Object.defineProperty(globalThis, 'location', had); else delete globalThis.location;
    }
  }
  // Nov 1: Lakewood's own Jefferson County mail and hours text, not the state's Denver, Adams and Arapahoe lines.
  // (The state's other mail fields keep statewide facts with a Denver aside; only these four are county-specific.)
  const lkw = open('CO', ['lakewood-co']).howto;
  const lkwText = JSON.stringify([lkw.mail_ballot.request_deadline, lkw.mail_ballot.return_options, lkw.early_in_person.hours_note, lkw.early_in_person.hours_short]);
  check('where: Lakewood’s mail and vote center text is Jefferson County’s, naming no other county', /Jefferson County/.test(lkwText) && !/Denver|Adams|Arapahoe/.test(lkwText), lkwText.slice(0, 200));
  b = open('TX', ['pflugerville-tx']);
  bl.localize(b, '78660', null);
  check('where: Pflugerville\u2019s 78660 is split, so Travis and Williamson both show', b.county === null && (b.howto.county_links || []).map((c) => c.county).join('|') === 'Travis|Williamson');
  // A county's own answer: Orange's lost mail ballot, with its own line; the state's question and buttons stay.
  // As of Oct 30: these answers switch on Nov 1 and 2 (openOn).
  const fl = read('state-FL.json').howto.situations.find((x) => x.id === 'no_mail_ballot_or_lost');
  b = openOn('2026-10-30', 'FL', ['orlando-fl']);
  const own = b.howto.situations.find((x) => x.id === 'no_mail_ballot_or_lost');
  check('where: Orlando\u2019s lost-ballot answer is Orange County\u2019s, with its vote-by-mail line', own.question === fl.question && own.actions.length === fl.actions.length && /27 sites/.test(own.answer) && own.steps.some((x) => /407-836-8683/.test(x)) && own.source === 'https://voteorangefl.gov/request-a-mail-ballot/', own.short);
  b = openOn('2026-10-30', 'FL', ['pensacola-fl']);
  check('where: Pensacola\u2019s answer stands alone (steps: null) and the state\u2019s other questions are untouched', b.howto.situations.find((x) => x.id === 'no_mail_ballot_or_lost').steps === null && JSON.stringify(b.howto.situations.find((x) => x.id === 'college_student')) === JSON.stringify(read('state-FL.json').howto.situations.find((x) => x.id === 'college_student')));
  b = openOn('2026-10-30', 'FL', []);
  check('where: a statewide Florida ballot keeps the state\u2019s answer', JSON.stringify(b.howto.situations.find((x) => x.id === 'no_mail_ballot_or_lost')) === JSON.stringify(fl));
  open('FL', ['orlando-fl']);
  st.S.ui.open = new Set(['whatif', 'bx-office']);
  const office = (ps.planHTML().match(/<p class="office">[\s\S]*?<\/p>/) || [''])[0];
  check('where: Orange\u2019s office shows its general line and its vote-by-mail line, labeled, and its hours', /General line: (<span[^>]*>)?<a[^>]*href="tel:4078362070"/.test(office) && /Vote-by-mail line: (<span[^>]*>)?<a[^>]*href="tel:4078368683"/.test(office) && /Monday to Friday, 8 AM to 5 PM/.test(office), office);
  // No quick answer or mistake's fix still asks you to act by a date that passed before Oct 28 (PR B adds dated text).
  const late = [];
  // "If you were registered by Oct 5" is a condition, not a step.
  const by = /(?<!registered\s)\b(by|before)\s+(about\s+)?((mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?Oct(ober|\.)?\s+([1-9]|1\d|2[0-7])\b/i;
  for (const s of Object.keys(INDEX.states)) {
    const h = read(`state-${s}.json`).howto;
    for (const x of h.situations || []) if (x.short && by.test(x.short)) late.push(`${s} ${x.id}: ${x.short}`);
    (h.gotcha_shorts || []).forEach((g, i) => { if (g && by.test(g)) late.push(`${s} gotcha ${i + 1}: ${g}`); });
  }
  check('where: no quick answer or mistake\u2019s fix asks you to act by a date before Oct 28', late.length === 0, late.slice(0, 4).join(' | '));
  st.S.ballot = keep.ballot; st.S.b = keep.b; st.S.ui.open = keep.open;
}

/* ---------- where to vote, part B (Oct 28): dated text, county help buttons and trackers, more counties ----------
   Text dated to change does on its own date (a passed deadline can't come back every cycle); the "If something
   goes wrong" buttons and the tracking link open the county's tools where the place has them. */
{
  const plan = mods.plan;
  const ps = views.planstrip;
  const keep = { ballot: st.S.ballot, b: st.S.b, open: st.S.ui.open };
  const tx = read('state-TX.json').howto;
  const g4 = (t) => plan.localHowto(tx, [read('place-dallas-tx.json')], null, t).gotchas[4];
  check('dated: Texas\u2019s vote-center line names the wait-time maps through Oct 30, and drops them from Oct 31', /live early voting wait times/.test(g4('2026-10-30')) && !/wait times/.test(g4('2026-10-31')) && /any polling location in your county on Election Day/.test(g4('2026-11-03')), g4('2026-10-31'));
  check('dated: the day localHowto applied it for is kept, so a page open past midnight re-applies it', plan.localHowto(tx, [], null, '2026-10-31').day === '2026-10-31');
  const nyc = read('place-nyc-brooklyn-ny.json');
  const nyNotes = (t) => plan.applyDated(nyc, nyc.dated, t).notes;
  check('dated: NYC\u2019s borough-office note lists the extended hours, then says Nov 2 is the last day, then Nov 3 is Election Day', /Extended hours/.test(nyNotes('2026-10-29')) && /Today is the last day/.test(nyNotes('2026-11-02')) && /Vote at your own poll site today/.test(nyNotes('2026-11-03')), nyNotes('2026-11-02'));
  check('dated: an entry never touches the place\u2019s ballot (only the parts a path names are copied)', plan.applyDated(nyc, nyc.dated, '2026-11-03').items === nyc.items);
  const pen = read('place-pensacola-fl.json');
  check('dated: Pensacola\u2019s drop-off note says early voting closed once it has (Nov 1)', /^Drop boxes/.test(plan.applyDated(pen, pen.dated, '2026-10-31').notes) && /^Early voting and its drop boxes closed/.test(plan.applyDated(pen, pen.dated, '2026-11-01').notes));
  // The help buttons open the county's tools where the place has them (west-mail-25, fl-10, ny-11, south-midwest-19, east-18).
  const act = (h, sid, label) => ((h.situations.find((x) => x.id === sid) || {}).actions || []).find((a) => a.label === label);
  let b = openOn('2026-10-30', 'FL', ['orlando-fl']); // before the button switches on Nov 1 ("stale lines" in model-ledger)
  check('help buttons: Orlando\u2019s "Find early voting places" opens Orange County\u2019s early voting page', act(b.howto, 'away_on_election_day', 'Find early voting places').url === 'https://voteorangefl.gov/vote-early/', JSON.stringify(act(b.howto, 'away_on_election_day', 'Find early voting places')));
  check('help buttons: Orlando\u2019s tracking link is Orange County\u2019s BallotTrax', b.howto.mail_ballot.tracking_url === 'https://floridaorangevotes.ballottrax.net/voter/' && act(b.howto, 'no_mail_ballot_or_lost', 'Track my ballot').url === 'https://floridaorangevotes.ballottrax.net/voter/');
  b = open('FL', ['tallahassee-fl']);
  check('help buttons: Tallahassee keeps the state\u2019s tracker (Leon\u2019s link is held until someone opens it)', b.howto.mail_ballot.tracking_url === read('state-FL.json').howto.mail_ballot.tracking_url);
  b = openOn('2026-10-30', 'FL', []); // before Florida's dated answers (Nov 1 and 2)
  check('help buttons: a statewide Florida ballot keeps the state\u2019s buttons', JSON.stringify(b.howto.situations) === JSON.stringify(read('state-FL.json').howto.situations));
  b = open('NY', ['nyc-queens-ny']);
  const ny = read('state-NY.json').howto;
  const nyBtns = b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /poll site/i.test(a.label));
  check('help buttons: NYC\u2019s poll-site buttons open the city\u2019s own finder', nyBtns.length > 0 && nyBtns.every((a) => a.url === 'https://findmypollsite.vote.nyc/'), JSON.stringify(nyBtns.slice(0, 2)));
  check('help buttons: NYC\u2019s tracker is the city\u2019s', b.howto.mail_ballot.tracking_url === 'https://requestballot.vote.nyc/tracking' && ny.mail_ballot.tracking_url !== b.howto.mail_ballot.tracking_url);
  b = open('DC', ['dc-ward-6']);
  const dcBtns = b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /vote center|drop box/i.test(a.label));
  check('help buttons: DC\u2019s vote center and drop box buttons open the locator, not the PDF', dcBtns.length > 0 && dcBtns.every((a) => /vote-center-locator-tool|earlyvoting\.dcboe\.org/.test(a.url)), JSON.stringify(dcBtns.slice(0, 2)));
  // More places across county lines.
  b = open('TX', ['round-rock-tx']);
  bl.localize(b, '78665', null);
  check('counties: Round Rock\u2019s 78665 is Williamson\u2019s, with Williamson\u2019s early voting dashboard', b.county === 'Williamson' && /williamsontx/.test(b.howto.early_in_person.lookup_url));
  b = open('TX', ['round-rock-tx']);
  bl.localize(b, '78664', null);
  check('counties: Round Rock\u2019s 78664 crosses into Travis, so both counties\u2019 buttons show, Williamson first', (b.howto.county_links || []).map((c) => c.county).join('|') === 'Williamson|Travis');
  b = open('CO', ['aurora-co']);
  bl.localize(b, '80011', null);
  check('counties: Aurora on a split ZIP lists Arapahoe, Adams and Douglas', (b.howto.county_links || []).map((c) => c.county).join('|') === 'Arapahoe|Adams|Douglas');
  bl.localize(b, '80011', 'Adams');
  check('counties: an Adams address gets Adams\u2019s vote centers and drop boxes', /adamscountyco\.gov/.test(b.howto.early_in_person.lookup_url) && /adamscountyco\.gov/.test(b.howto.mail_ballot.drop_box_lookup_url));
  b = open('GA', ['atlanta-ga']);
  bl.localize(b, '30318', null);
  check('counties: an Atlanta ZIP wholly in Fulton gets Fulton\u2019s early voting map', b.county === 'Fulton' && /847ca4f4304945b2872eeb3bb30891ba/.test(b.howto.early_in_person.lookup_url));
  b = open('TX', ['san-marcos-tx']);
  bl.localize(b, '78666', null);
  const smEarly = b.howto.early_in_person.lookup_url;
  bl.localize(b, '78666', 'Caldwell');
  check('counties: San Marcos uses Hays\u2019s tools, and a Caldwell address gets the state\u2019s instead', /haystx/.test(smEarly) && b.howto.early_in_person.lookup_url === tx.early_in_person.lookup_url && !b.howto.county_links, `${smEarly} / ${b.howto.early_in_person.lookup_url}`);
  // A county's own office, when the voter's county is known.
  b = open('TX', ['pflugerville-tx']);
  bl.localize(b, '78660', 'Williamson');
  st.S.ui.open = new Set(['whatif', 'bx-office']);
  const office = (ps.planHTML().match(/<p class="office">[\s\S]*?<\/p>/) || [''])[0];
  check('offices: a Williamson address in Pflugerville shows Williamson County\u2019s office', /Williamson County Elections Department/.test(office) && /512-943-1630/.test(office), office.slice(0, 200));
  // Codex on part B: a button changes only when its label fits the kind of page; a general one follows the phase.
  const dal = read('place-dallas-tx.json');
  const dallasBtn = (t) => act(plan.localHowto(tx, [dal], null, t), 'wrong_polling_place', 'Find voting places').url;
  check('help buttons: Dallas\u2019s "Find voting places" opens the early voting map through Oct 30, then the Election Day map', /views=Early-Voting/.test(dallasBtn('2026-10-28')) && /views=Election-Day/.test(dallasBtn('2026-10-31')), `${dallasBtn('2026-10-28')} / ${dallasBtn('2026-10-31')}`);
  b = open('IL', ['chicago-il']);
  const il = read('state-IL.json').howto;
  const officeBtns = b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /election office/i.test(a.label));
  check('help buttons: Chicago\u2019s "Find my election office" stays the office directory; "Track my ballot" opens Chicago\u2019s tracker', officeBtns.length > 0 && officeBtns.every((a) => il.situations.some((x) => (x.actions || []).some((y) => y.label === a.label && y.url === a.url))) && b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /track/i.test(a.label)).every((a) => a.url === 'https://chicagoelections.gov/voting/your-voter-information'), JSON.stringify(officeBtns.slice(0, 1)));
  b = open('CA', ['fullerton-ca']);
  const vc = b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /vote center/i.test(a.label));
  check('help buttons: Fullerton\u2019s "Find a vote center" opens Orange County\u2019s vote center list', vc.length > 0 && vc.every((a) => a.url === 'https://ocvote.gov/elections/vote-center-locations'), JSON.stringify(vc.slice(0, 1)));
  b = open('CA', ['san-francisco-ca']);
  check('help buttons: San Francisco\u2019s "Find a vote center" opens its City Hall voting page', b.howto.situations.flatMap((x) => x.actions || []).filter((a) => /vote center/i.test(a.label)).every((a) => a.url === 'https://www.sf.gov/vote-in-person'));
  // A county the place doesn't list gets no office card (the same rule as its links).
  b = open('TX', ['san-marcos-tx']);
  bl.localize(b, '78666', 'Caldwell');
  st.S.ui.open = new Set(['whatif', 'bx-office']);
  check('offices: a Caldwell address on San Marcos\u2019s ballot shows no Hays office', !/<p class="office">/.test(ps.planHTML()) && !/Hays County Elections Office/.test(ps.planHTML()));
  // An open page past midnight: localize (what main.ts's refresh calls) re-applies dated text on a new day.
  const had = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const on = (d) => Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: `?today=${d}`, origin: 'http://x', pathname: '/' } });
  try {
    on('2026-10-30');
    b = open('TX', ['dallas-tx']);
    bl.localize(b, '75201', null);
    const before = b.howto.gotchas[4];
    on('2026-10-31');
    bl.localize(b, '75201', null);
    check('dated: the minute refresh after midnight changes the open ballot\u2019s text (Oct 30 to Oct 31)', /wait times/.test(before) && !/wait times/.test(b.howto.gotchas[4]) && b.howto.day === '2026-10-31', b.howto.gotchas[4]);
  } finally {
    if (had) Object.defineProperty(globalThis, 'location', had); else delete globalThis.location;
  }
  st.S.ballot = keep.ballot; st.S.b = keep.b; st.S.ui.open = keep.open;
}

/* ---------- the closest Election Day sites (Nov 3) ----------
   After an address lookup this visit, the plan's Election Day step names the three vote centers nearest the
   Census's point in the voter's county (Travis, Williamson, Hays), with distances and directions. Everyone else
   sees the plan exactly as before, and nothing is fetched for them. The point never reaches a link or a save. */
{
  const sites = mods.sites;
  const ps = views.planstrip;
  // Three of Travis's real vote centers, and one made-up far one, out of order on purpose.
  const FIX = { county: 'Travis', state: 'TX', election_date: '2026-11-03', list_source: 'https://countyclerk.traviscountytx.gov/', coords_source: 'https://www.vote.org/polling-place-locator/', fetched: '2026-11-03T12:00:00Z', count_official: 4, sites: [
    { name: 'Fixture Far Site', address: 'Far Site, Austin, TX 78653', lat: 30.5, lng: -97.6 },
    { name: 'Terrazas Branch Library', address: '1105 E Cesar Chavez St, Austin, TX 78702', lat: 30.259883, lng: -97.733292 },
    { name: 'Austin City Hall', address: '301 W 2nd St, Austin, TX 78701', lat: 30.26488, lng: -97.746989 },
    { name: 'Emma S Barrientos Mexican American Cultural Center', address: '600 River St, Austin, TX 78701', lat: 30.258218, lng: -97.739836 },
  ] };
  // The Census's point for Austin City Hall (the public building tests/e2e.mjs looks up too).
  const AT = { lat: 30.26496, lon: -97.746669 };
  const near = sites.nearest(FIX.sites, AT, 3);
  check('sites: the three nearest, nearest first, the far one left out', near.map((n) => n.site.name).join('|') === 'Austin City Hall|Emma S Barrientos Mexican American Cultural Center|Terrazas Branch Library', near.map((n) => `${n.site.name} ${n.mi.toFixed(3)}`).join('|'));
  check('sites: distances as the crow flies, in miles (0.02, 0.62, 0.87)', near.map((n) => n.mi.toFixed(2)).join('|') === '0.02|0.62|0.87', near.map((n) => n.mi).join('|'));
  const f = sites.fmtMiles;
  check('sites: distance reads "0.4 mi" under 10 miles, whole miles from 10, "under 0.1 mi" at the door', f(0.44) === '0.4 mi' && f(0.62) === '0.6 mi' && f(9.94) === '9.9 mi' && f(9.96) === '10 mi' && f(12.4) === '12 mi' && f(0.02) === 'under 0.1 mi' && f(0.06) === '0.1 mi', [0.44, 9.94, 9.96, 12.4, 0.02, 0.06].map(f).join('|'));
  const dir = sites.directionsURL(FIX.sites[2]);
  check('sites: directions carry the site’s own address and nothing else', dir === 'https://www.google.com/maps/dir/?api=1&destination=301%20W%202nd%20St%2C%20Austin%2C%20TX%2078701' && !/origin|30\.26|97\.74/.test(dir), dir);
  check('sites: a list that won’t read is not kept', !sites.putSites('bad-tx', { county: 'Travis', election_date: '2026-11-03', sites: [{ name: 'X', address: 'Y', lat: 'no', lng: 0 }] }) && !sites.sitesFile('bad-tx') && !sites.putSites('bad-tx', null));
  check('sites: Austin’s three counties each name their list; San Marcos names Hays’s only', ['Travis', 'Williamson', 'Hays'].map((c) => sites.sitesIdFor([read('place-austin-tx.json')], c)).join('|') === 'travis-tx|williamson-tx|hays-tx'
    && sites.sitesIdFor([read('place-san-marcos-tx.json')], 'Hays County') === 'hays-tx' && sites.sitesIdFor([read('place-san-marcos-tx.json')], 'Caldwell') === null && sites.sitesIdFor([read('place-dallas-tx.json')], 'Dallas') === null);
  // Every list that ships: in Texas, today's date, at least one site, each with a name, an address and a point.
  for (const id of ['travis-tx', 'williamson-tx', 'hays-tx']) {
    const pth = path.join(DATA, `sites-${id}.json`);
    if (!fs.existsSync(pth)) { check(`sites: public/data/sites-${id}.json is built`, false, 'missing'); continue; }
    const l = read(`sites-${id}.json`);
    check(`sites: ${id} ships ${l.sites.length} sites for Nov 3, every one named, addressed and inside Texas`, l.election_date === '2026-11-03' && l.state === 'TX' && l.sites.length > 0
      && l.sites.every((x) => x.name.trim() && x.address.trim() && x.lat > 25.8 && x.lat < 36.6 && x.lng > -106.7 && x.lng < -93.5 && /[a-z]/.test(x.name) && !/—/.test(x.name + x.address)), `${l.sites.length} of ${l.count_official}`);
  }

  const keep = { ballot: st.S.ballot, b: st.S.b, ui: { ...st.S.ui } };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const at = (q) => Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: q, origin: 'http://x', pathname: '/' } });
  const asked = [];
  sites.onWantSites((id) => asked.push(id));
  const block = (html) => (html.match(/<div class="plan-near">[\s\S]*?<\/div>/) || [''])[0];
  const lookup = (county, point = AT) => { st.S.ui.addrCounty = county; st.S.ui.addrPoint = point; st.S.ui.addrFound = 'Test One, Austin, TX 78701'; st.S.ui.addrOpen = false; };
  const forget = () => { st.S.ui.addrCounty = null; st.S.ui.addrPoint = null; st.S.ui.addrFound = null; st.S.ui.addrOpen = false; };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // The address box after a lookup (a lookup always leaves its "Set from your address" line), and its
  // "Closest vote center" line, which shows exactly when the plan's block does.
  const headNow = () => { if (!st.S.b.addrNote) st.S.b.addrNote = 'Set from your address: a test.'; return views.ledger.ballotHeadHTML(); };
  const lineOf = (head) => (head.match(/<p class="addr-near">[\s\S]*?<\/p>/) || [''])[0];
  const flat = (t) => t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const gone = []; // [when, head]: every case the block doesn't show, the line mustn't either
  const noLine = (when, formOpen = false) => { const hd = headNow(); gone.push([when, !lineOf(hd) && (formOpen || /class="addr-found"/.test(hd))]); };
  try {
    at('?today=2026-11-03&now=12:00');
    let b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    forget();
    const plain = ps.planHTML();
    await tick();
    check('sites: no address looked up: no block, and nothing asked for', !block(plain) && !/Closest to your address/.test(plain) && asked.length === 0, asked.join(','));
    lookup('Travis');
    bl.localize(b, '78702', 'Travis');
    let html = ps.planHTML();
    await tick();
    check('sites: a lookup on Election Day with the list not here yet: nothing new shows, and Travis’s list is asked for once', !block(html) && asked.join(',') === 'travis-tx', asked.join(','));
    ps.planHTML(); await tick();
    check('sites: asked once a visit, not on every paint', asked.join(',') === 'travis-tx', asked.join(','));
    noLine('the list not here yet');
    check('sites: with the list not here yet, the address box asks for nothing more', asked.join(',') === 'travis-tx', asked.join(','));
    // A list that didn't load is asked for again after the next lookup; one still on its way never twice.
    {
      const seen = [];
      let pend = null;
      sites.onWantSites((id) => { seen.push(id); return id === 'miss-x' ? false : new Promise((r) => { pend = r; }); });
      sites.wantSites('miss-x'); sites.wantSites('slow-x'); await tick(); await tick();
      sites.wantSites('miss-x'); sites.wantSites('slow-x'); await tick();
      const before = seen.join(',');
      sites.retrySites();
      sites.wantSites('miss-x'); sites.wantSites('slow-x'); await tick(); await tick();
      check('sites: a list that didn’t load is asked again after a new lookup; one on its way is not asked twice', before === 'miss-x,slow-x' && seen.join(',') === 'miss-x,slow-x,miss-x', seen.join(','));
      if (pend) pend(true);
      sites.onWantSites((id) => asked.push(id));
    }
    sites.putSites('travis-tx', FIX);
    html = ps.planHTML();
    const rows = [...block(html).matchAll(/<li><span class="pn-name">([^<]+)<\/span><span class="pn-mi">([^<]+)<\/span><a class="pn-dir" href="([^"]+)"[^>]*data-fk="(pn-dir-\d)"[^>]*>Directions<\/a><\/li>/g)].map((m) => ({ name: m[1], mi: m[2], href: m[3].replace(/&amp;/g, '&'), fk: m[4] }));
    check('sites: once it lands: "Closest to your address:", three rows nearest first, each with its distance and Directions', /<p class="plan-near-h"[^>]*>Closest to your address:<\/p>/.test(html) && rows.map((r) => `${r.name} ${r.mi}`).join('|') === 'Austin City Hall under 0.1 mi|Emma S Barrientos Mexican American Cultural Center 0.6 mi|Terrazas Branch Library 0.9 mi', rows.map((r) => `${r.name} ${r.mi}`).join('|'));
    check('sites: each Directions link is Google Maps to that site’s address, never the voter’s point', rows.length === 3 && rows.every((r, i) => r.href === sites.directionsURL(near[i].site) && !/30\.26|97\.74|origin=/.test(r.href)) && rows.map((r) => r.fk).join(',') === 'pn-dir-0,pn-dir-1,pn-dir-2', rows.map((r) => r.href).join(' '));
    check('sites: one line under it: "You can vote at any site in Travis County."', /<p class="plan-hint plan-near-any">You can vote at any site in Travis County\.<\/p>/.test(html));
    check('sites: the "Find where to vote" button and "See live wait times" stay exactly as they were', html.replace(block(html), '').replace(/\s+/g, ' ') === plain.replace(/\s+/g, ' '), 'the plan without the block differs from the plan before the lookup');
    check('sites: the block sits under the buttons, above the wait times', html.indexOf('class="plan-acts"') < html.indexOf('class="plan-near"') && html.indexOf('class="plan-near"') < html.indexOf('plan-waits'));
    check('sites: no em dashes, nothing in capitals', !/—/.test(block(html)) && !/uppercase/.test(block(html)));
    check('sites: the block\u2019s heading takes the jump\u2019s focus (data-fk "plan-near")', /<p class="plan-near-h" id="plan-near-h" tabindex="-1" data-fk="plan-near">/.test(html));
    {
      const hd = headNow();
      const line = lineOf(hd);
      check('sites: the address box names the nearest under "Found:": "Closest vote center: Austin City Hall, under 0.1 mi. See all 3"', flat(line) === 'Closest vote center: Austin City Hall, under 0.1 mi. See all 3'
        && /<button class="linkbtn" data-act="near" data-fk="addr-near">See all 3<\/button>/.test(line), flat(line));
      check('sites: the line sits right under "Found:", above "Set from your address"', hd.indexOf('class="addr-found"') < hd.indexOf('class="addr-near"') && hd.indexOf('class="addr-near"') < hd.indexOf('class="addr-set"')
        && /<\/p><p class="addr-near">/.test(hd));
      const pt = st.S.ui.addrPoint;
      st.S.ui.addrPoint = null;
      const without = headNow();
      st.S.ui.addrPoint = pt;
      check('sites: the line is the address box\u2019s only change', hd.replace(line, '') === without && /class="addr-found"/.test(without), 'the head without the line differs from the head with no point');
      check('sites: the line carries no coordinates, no em dash and no capitals', !/30\.26|97\.74|—/.test(line) && !/[A-Z]{3,}/.test(flat(line)));
    }
    st.S.ui.addrOpen = true;
    check('sites: "Not it? Try again" (the form open) hides it', !block(ps.planHTML()));
    noLine('the form open', true);
    st.S.ui.addrOpen = false;
    check('sites: Cancel brings it back', !!block(ps.planHTML()) && !!lineOf(headNow()));
    st.S.ui.addrPoint = null;
    check('sites: a lookup with no point shows none', !block(ps.planHTML()));
    noLine('no point');
    lookup('Travis');
    const n0 = asked.length;
    at('?today=2026-11-02');
    check('sites: the day before Election Day: none', !block(ps.planHTML()));
    noLine('the day before');
    at('?today=2026-11-03&now=19:05');
    check('sites: once the polls have closed: none', !block(ps.planHTML()) && /Results are rolling in/.test(ps.planHTML()));
    noLine('the polls closed');
    at('?today=2026-11-03&now=12:00');
    b = open('TX', ['san-marcos-tx']);
    lookup('Caldwell');
    bl.localize(b, '78666', 'Caldwell');
    check('sites: a county the place names no list for (Caldwell on San Marcos’s ballot): none', !block(ps.planHTML()));
    noLine('Caldwell on San Marcos');
    b = open('TX', ['dallas-tx']);
    lookup('Dallas');
    bl.localize(b, '75201', 'Dallas');
    html = ps.planHTML();
    await tick();
    check('sites: a place with no lists (Dallas): none, and nothing more asked for', !block(html) && asked.length === n0, asked.join(','));
    noLine('Dallas');
    // A list for another election day is never used.
    sites.putSites('travis-tx', { ...FIX, election_date: '2026-11-04' });
    b = open('TX', ['austin-tx']);
    lookup('Travis');
    bl.localize(b, '78702', 'Travis');
    check('sites: a list dated for another day shows nothing', !block(ps.planHTML()));
    noLine('a list for another day');
    sites.putSites('travis-tx', FIX);
    check('sites: the address box line goes whenever the block does', gone.length === 8 && gone.every(([, ok]) => ok), gone.filter(([, ok]) => !ok).map(([w]) => w).join(', ') || String(gone.length));
    // A statewide-only ballot (no place: Georgetown, Cedar Park, Leander, Kyle, Buda) takes the state's own map,
    // keyed on the Census's county; a place's list comes first, and nothing outside the three counties.
    {
      const idx = read('index.json');
      const tx = read('state-TX.json').howto.election_day.sites;
      check('sites: Texas maps Travis, Williamson and Hays to their lists, and nothing else', JSON.stringify(tx) === JSON.stringify({ Travis: 'travis-tx', Williamson: 'williamson-tx', Hays: 'hays-tx' }), JSON.stringify(tx));
      check('sites: a statewide ballot picks the list by the Census\u2019s county ("Williamson" or "Williamson County"), none for Bexar or Dallas', ['Travis', 'Williamson', 'Hays', 'Williamson County', 'hays'].map((c) => sites.sitesIdFor([], c, tx)).join('|') === 'travis-tx|williamson-tx|hays-tx|williamson-tx|hays-tx'
        && sites.sitesIdFor([], 'Bexar', tx) === null && sites.sitesIdFor([], 'Dallas', tx) === null && sites.sitesIdFor([], '', tx) === null && sites.sitesIdFor([], 'Travis', null) === null);
      check('sites: a place\u2019s own list comes first, and the state\u2019s fills in only where none names one', sites.sitesIdFor([read('place-san-marcos-tx.json')], 'Hays', { Hays: 'other-tx' }) === 'hays-tx'
        && sites.sitesIdFor([read('place-san-marcos-tx.json')], 'Caldwell', tx) === null && sites.sitesIdFor([read('place-dallas-tx.json')], 'Dallas', tx) === null);
      const others = Object.keys(idx.states).filter((k) => k !== 'TX' && read(`state-${k}.json`).howto.election_day.sites != null);
      check('sites: no other state has lists of its own (a Williamson County, Tennessee address gets none)', others.length === 0 && sites.sitesIdFor([], 'Williamson', read('state-TN.json').howto.election_day.sites) === null, others.join(','));
      // Georgetown: a statewide Texas ballot, the Census at the Williamson County Courthouse (710 S Main St, a public building).
      const n1 = asked.length;
      sites.putSites('williamson-tx', read('sites-williamson-tx.json'));
      const sw = open('TX', []);
      bl.localize(sw, '78626', 'Williamson');
      lookup('Williamson', { lat: 30.637338, lon: -97.677113 });
      const swHtml = ps.planHTML();
      const swRows = [...block(swHtml).matchAll(/<span class="pn-name">([^<]+)<\/span><span class="pn-mi">([^<]+)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`);
      check('sites: a statewide ballot in Georgetown gets Williamson\u2019s three closest, Georgetown City Hall first', sw.places.length === 0 && swRows.join('|') === 'Georgetown City Hall 0.2 mi|Hammerlun Center for Leadership and Learning 0.4 mi|Carver Center for Families 0.8 mi'
        && /You can vote at any site in Williamson County\./.test(block(swHtml)), swRows.join('|') || 'no block');
      check('sites: and its address box says "Closest vote center: Georgetown City Hall, 0.2 mi. See all 3"', flat(lineOf(headNow())) === 'Closest vote center: Georgetown City Hall, 0.2 mi. See all 3', flat(lineOf(headNow())));
      // Codex, Nov 3: the sites close at 7 PM Central on their own. A statewide Texas ballot's step stays open until
      // El Paso's polls close (8 PM Central), and `?now=` reads one time in every zone, so these use real instants.
      {
        const RealDate = globalThis.Date;
        const atInstant = (iso) => { const T = new RealDate(iso).getTime(); globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } }; };
        const COURT = { lat: 30.637338, lon: -97.677113 };
        const seen = () => { const p = ps.planHTML(); return { block: !!block(p), line: !!lineOf(headNow()), head: flat((p.match(/<p class="plan-h"[^>]*>[\s\S]*?<\/p>/) || [''])[0]), key: ps.nearKeyNow(st.S.ballot.howto), step: ps.stepKey(st.S.ballot.howto) }; };
        try {
          at('?today=2026-11-03');
          const g = open('TX', []);
          bl.localize(g, '78626', 'Williamson');
          lookup('Williamson', COURT);
          atInstant('2026-11-04T00:59:00Z');
          const g0 = seen();
          atInstant('2026-11-04T01:05:00Z');
          const g1 = seen();
          check('sites: Georgetown statewide at 6:59 PM Central (00:59Z): the block and the line show', g0.block && g0.line && !!g0.key, JSON.stringify(g0));
          check('sites: Georgetown statewide at 7:05 PM Central (01:05Z): both gone, the statewide step unchanged ("Your local polls close at 7 PM", for El Paso)', !g1.block && !g1.line && g1.key === ''
            && g1.head === 'Today is Election Day. Your local polls close at 7 PM.' && g1.step === g0.step, JSON.stringify(g1));
          check('sites: what main.ts watches flips at 7 PM Central though the step key doesn\u2019t, so an open tab repaints', g0.key !== g1.key && g0.step === g1.step);
          const a = open('TX', ['austin-tx']);
          bl.localize(a, '78702', 'Travis');
          lookup('Travis');
          atInstant('2026-11-04T00:59:00Z');
          const a0 = seen();
          atInstant('2026-11-04T01:05:00Z');
          const a1 = seen();
          check('sites: Austin at 6:59 PM Central: the block and the line show', a0.block && a0.line, JSON.stringify(a0));
          check('sites: Austin at 7:05 PM Central: both gone, results lead', !a1.block && !a1.line && a1.key === '' && /^Results are rolling in\./.test(a1.head), JSON.stringify(a1));
        } finally {
          globalThis.Date = RealDate;
          at('?today=2026-11-03&now=12:00');
        }
        const f = sites.sitesFile('travis-tx');
        check('sites: a list is open until its own 7 PM, and a list with no zone never shows', sites.listOpen('travis-tx', f, '7:00 PM', 1139) && !sites.listOpen('travis-tx', f, '7:00 PM', 1140)
          && !sites.listOpen('nowhere-tx', f, '7:00 PM', 600) && !sites.listOpen('travis-tx', f, null, 600));
        const built = fs.readdirSync(DATA).filter((x) => /^sites-/.test(x)).map((x) => x.replace(/^sites-|\.json$/g, ''));
        check('sites: every built list has its county\u2019s time zone', built.length > 0 && built.every((id) => sites.LIST_ZONE[id]), built.filter((id) => !sites.LIST_ZONE[id]).join(',') || built.join(','));
      }
      const bx = open('TX', []);
      bl.localize(bx, '78205', 'Bexar');
      lookup('Bexar', { lat: 29.4241, lon: -98.4936 });
      const bxHtml = ps.planHTML();
      await tick();
      check('sites: a statewide ballot in Bexar: no block, no line, nothing asked for', !block(bxHtml) && !lineOf(headNow()) && asked.length === n1, asked.join(','));
      const co = open('CO', []);
      bl.localize(co, '80601', 'Adams');
      lookup('Adams', { lat: 39.8, lon: -104.8 });
      const coHtml = ps.planHTML();
      await tick();
      check('sites: a statewide ballot in another state: no block, no line, nothing asked for', !block(coHtml) && !lineOf(headNow()) && asked.length === n1, asked.join(','));
      b = open('TX', ['austin-tx']);
      lookup('Travis');
      bl.localize(b, '78702', 'Travis');
    }
    // The point never reaches the save link or saved state.
    const mem = new Map();
    const hadW = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); } }, setTimeout, clearTimeout } });
    try {
      const view = st.S.view;
      st.S.view = 'ballot';
      st.S.b.picks['tx-governor'] = st.S.b.picks['tx-governor'] || 'SKIP';
      st.persist(true);
      st.S.view = view;
      const link = st.encodeShare(b, st.S.b);
      const share = views.cheat.shareURL();
      const saved = mem.get('vg2') || '';
      const coords = /30\.26|97\.74|2649|7466|addrPoint/;
      check('sites: after a lookup, the save link, the share link and saved state carry no coordinates', !!saved && !coords.test(saved) && !coords.test(link) && !coords.test(share) && !coords.test(JSON.stringify(st.S.b)) && !('addrPoint' in st.S.b), `${saved.length} ${link}`);
    } finally {
      if (hadW) Object.defineProperty(globalThis, 'window', hadW); else delete globalThis.window;
    }
  } finally {
    if (had) Object.defineProperty(globalThis, 'location', had); else delete globalThis.location;
    sites.onWantSites(() => {});
    st.S.ballot = keep.ballot; st.S.b = keep.b; Object.assign(st.S.ui, keep.ui);
  }
}

/* ---------- results once polls close (Nov 3) ----------
   Kevin: "I want the site not to lead with 'voting has ended'; that gives a 'you missed it' vibe. Instead a 'results
   are rolling in' lead." The first page turns once the first covered state closes (7 PM Eastern), by the same
   every-zone rule as the plan, so a state still voting says when it ends; the plan strip's "Official results" opens
   the most local official page the ballot has. Checked at absolute instants, since states span zones. */
{
  const plan = mods.plan;
  const ps = views.planstrip;
  const mast = views.mast;
  const RealDate = globalThis.Date;
  const hadLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const keep = { ballot: st.S.ballot, b: st.S.b, view: st.S.view, index: st.S.index, zip: st.S.zip, tryMode: st.S.tryMode, open: st.S.ui.open };
  const at = (q) => Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: q, origin: 'http://x', pathname: '/' } });
  // The device's clock at one instant: `new Date()` and Date.now() read it; everything else is the real Date.
  const pin = (iso) => {
    const t = new RealDate(iso).getTime();
    globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } };
  };
  const I = { before: '2026-11-03T22:59:00Z', east: '2026-11-04T00:05:00Z', austin: '2026-11-04T01:05:00Z', mostly: '2026-11-04T02:05:00Z', all: '2026-11-04T04:05:00Z', next: '2026-11-04T15:00:00Z' };
  const lead = (k, t = '2026-11-03') => plan.resultsLead(INDEX.states, t, new RealDate(I[k]));
  const row = (l, stc) => l.rows.find((r) => r.st === stc);
  try {
    check('results: every covered state carries its official results page, its publisher and its poll close in the index', Object.values(INDEX.states).every((x) => /^https:\/\//.test(x.results_url || '') && x.results_source && x.polls_close), Object.entries(INDEX.states).filter(([, x]) => !x.results_url).map(([k]) => k).join(' '));
    check('results: 5:59 PM Central, before any covered state closes: no results lead', lead('before') === null);
    const e = lead('east');
    check('results: 7:05 PM Eastern: results lead, still Election Day, and since some states are still voting, nothing says your polls are past', !!e && !e.after && e.head === 'Results are rolling in.' && e.sub.join(' ') === 'Official results for each state are below. Polls are still open in some states. In line when yours close? Stay in line. You still get to vote.' && !/Already in line/.test(e.sub.join(' ')), JSON.stringify(e && e.sub));
    check('results: 7:05 PM Eastern: Georgia links its official results; Florida (panhandle on Central) still voting, in local time, with its voting information', row(e, 'GA').url === INDEX.states.GA.results_url && row(e, 'GA').source === 'Georgia Secretary of State' && !row(e, 'FL').url && row(e, 'FL').open === 'Polls close at 7 PM local time.' && row(e, 'FL').info === INDEX.states.FL.official_site.url, JSON.stringify(row(e, 'FL')));
    check('results: 7:05 PM Eastern: a still-voting state names its close in its own zone', !row(e, 'CA').url && row(e, 'CA').open === 'Polls close at 8 PM Pacific.' && row(e, 'NY').open === 'Polls close at 9 PM Eastern.' && row(e, 'CO').open === 'Polls close at 7 PM Mountain.', `${row(e, 'CA').open} | ${row(e, 'NY').open} | ${row(e, 'CO').open}`);
    check('results: a state across zones says "local time", never the zone that closes last (Austin read "7 PM Mountain" as 8 PM Central)', row(e, 'TX').open === 'Polls close at 7 PM local time.' && row(e, 'OR').open === 'Polls close at 8 PM local time.', `${row(e, 'TX').open} | ${row(e, 'OR').open}`);
    check('results: Tennessee keeps both zones from its own data', row(e, 'TN').open === 'Polls close at 7 PM Central (8 PM Eastern).', row(e, 'TN').open);
    check('results: no mail-ballot trackers while any state is still voting', e.rows.every((r) => !r.track));
    const m = lead('mostly');
    check('results: 8:05 PM Mountain: every state but the Pacific ones links its results', m.rows.filter((r) => !r.url).map((r) => r.st).sort().join(' ') === 'CA OR WA' && !m.after, m.rows.filter((r) => !r.url).map((r) => r.st).join(' '));
    const a = lead('all');
    check('results: 8:05 PM Pacific: every state links its results, and its mail-ballot tracker', a.after && a.rows.every((r) => r.url && r.track) && a.head === 'Results are rolling in.', JSON.stringify(a.rows.filter((r) => !r.url || !r.track)));
    const n = plan.resultsLead(INDEX.states, '2026-11-04', new RealDate(I.next));
    check('results: Nov 4: "still coming in", counting takes days', n.after && n.head === 'Results are still coming in.' && n.sub.join(' ') === 'Official results for each state are below. Counting can take days, especially for mail ballots.');
    // Dec 13 close-out: once every covered state is past the last of its offices' sure dates (the index's
    // results_final_by, California's Dec 11 the last), the first page says counting is over, the strip's way.
    const finals = Object.values(INDEX.states).map((s) => s.results_final_by);
    const d11 = plan.resultsLead(INDEX.states, '2026-12-11', new RealDate(I.next)), d12 = plan.resultsLead(INDEX.states, '2026-12-12', new RealDate(I.next));
    check('results: every state has a final date; Dec 11 still coming in, Dec 12 "Counting is over." with the dates passed and each state’s results', finals.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '')) && finals.sort().pop() === '2026-12-11'
      && d11.head === 'Results are still coming in.' && d12.after && d12.head === 'Counting is over.' && d12.sub.join(' ') === 'Official results for each state are below. Each election office’s date to make its results official has passed.' && d12.rows.every((r) => r.url),
      `${finals} | ${d11.head} | ${d12.head} ${d12.sub}`);
    check('results: race calls are AP only (Kevin, Nov 3), https', plan.RACE_CALLS.map((d) => d.name).join('|') === 'AP' && plan.RACE_CALLS.every((d) => /^https:\/\//.test(d.url)));
    check('results: AP’s state page for every covered state, from the registry’s template (DC is district-of-columbia)', plan.apStateURL('TX', 'Texas') === 'https://apnews.com/projects/elections-2026/texas-results/' && plan.apStateURL('DC', 'Washington, DC') === 'https://apnews.com/projects/elections-2026/district-of-columbia-results/' && plan.apStateURL('NY', 'New York') === 'https://apnews.com/projects/elections-2026/new-york-results/' && (() => { at('?today=2026-11-03&now=21:05'); open('DC', ['dc-ward-1']); return ps.planHTML().includes('href="https://apnews.com/projects/elections-2026/district-of-columbia-results/"'); })());

    // The first page at each instant, as the device sees it (Central; ?today pins the device's date).
    st.S.index = INDEX; st.S.view = 'door'; st.S.ballot = null; st.S.zip = ''; st.S.tryMode = null;
    const door = (k, today = '2026-11-03') => { at(`?today=${today}`); pin(I[k]); try { return mast.mastHTML(); } finally { globalThis.Date = RealDate; } };
    at('?today=2026-11-03&now=10:00');
    const morning = mast.mastHTML();
    const d0 = door('before');
    check('door: before the first close it is exactly the plan page it was this morning', d0 === morning && /data-door="plan"/.test(d0) && /Quickly make your voting plan\./.test(d0) && !/Results are/.test(d0));
    const d1 = door('east');
    check('door: 7:05 PM Eastern leads with results, then the ballot lookup, then each state (GPT copy pass)', /data-door="results"/.test(d1) && /<h1 class="place res-h">Results are rolling in\.<\/h1>/.test(d1) && /id="zip"/.test(d1) && /class="bigbtn" data-act="setup-done"/.test(d1) && d1.indexOf('id="zip"') < d1.indexOf('res-list') && /Official results by state/.test(d1) && !/Quickly make your voting plan/.test(d1));
    check('door: 7:05 PM Eastern: Georgia is a results link; California says when its polls close and links its voting information', d1.includes(`<a class="res-st" href="${INDEX.states.GA.results_url}" target="_blank" rel="noopener">Georgia</a>`) && d1.includes(`<span class="res-st">California</span><span class="res-src">Polls close at 8 PM Pacific. <a href="${INDEX.states.CA.official_site.url}" target="_blank" rel="noopener">Voting information</a></span>`));
    check('door: 7:05 PM Eastern: Texas says "7 PM local time" and the sub says polls are still open in some states', /<span class="res-st">Texas<\/span><span class="res-src">Polls close at 7 PM local time\./.test(d1) && /Polls are still open in some states\./.test(d1) && !/Already in line/.test(d1));
    // "Show my ballot" fills only when the first page shows the fill switch: on while some state is voting, off once
    // every one has closed and the page hides it (a new voter's ballot got newspaper picks they never saw offered).
    const fillsAt = (k) => { st.S.door.fill = true; pin(I[k]); try { return mast.doorFills(); } finally { globalThis.Date = RealDate; } };
    const keepFill = st.S.door.fill;
    try {
      check('door: the fill runs at 7:05 PM Eastern (switch shown) and not at 8:05 PM Pacific (switch hidden)', fillsAt('east') === true && fillsAt('all') === false);
    } finally { st.S.door.fill = keepFill; }
    check('door: AP’s race calls show once, under the list, said to be AP’s', (d1.match(/class="res-calls"/g) || []).length === 1 && d1.includes(`<a href="${plan.RACE_CALLS[0].url}" target="_blank" rel="noopener">AP’s race calls</a>. AP reports who it expects to win. Election offices publish the counts.`) && !/Decision Desk/.test(d1) && d1.indexOf('res-calls') > d1.indexOf('res-list'));
    const d3 = door('all');
    // Once the last covered state closes (8 PM Pacific): ballot lookup first, then each state's results and tracker.
    // Tonight's promise matches tonight's page: links and your saved picks, no counts (GPT copy pass, Nov 3).
    check('door: 8:05 PM Pacific: "See how your ballot landed.", its ticks, the ZIP sheet and Show my ballot', /data-door="after"/.test(d3) && /<p class="dateline">Polls have closed\. Results are rolling in\.<\/p>/.test(d3) && /<h1 class="place">See how your ballot landed\.<\/h1>/.test(d3) && ['Plain English', 'Official results for your city', 'Your picks beside them'].every((t) => d3.includes(`</i>${t}</li>`)) && !/Find your election results|Links to your election office/.test(d3) && /id="zip"/.test(d3) && /class="bigbtn" data-act="setup-done"/.test(d3), d3.slice(0, 600));
    check('door: 8:05 PM Pacific: step 2 folds away (no sources or fill switches), and each state’s results follow the sheet, with no mail-ballot tracker (Kevin, Nov 4)', !/id="setup"|data-part="picks"|Pick by endorsements|voting plan/i.test(d3) && !/class="res-track"|Track your mail ballot/.test(d3) && d3.indexOf('res-list') > d3.indexOf('setup-done') && /Official results by state/.test(d3) && !/Already in line/.test(d3));
    const d4 = door('next', '2026-11-04');
    check('door: Nov 4: "Results are still coming in."', /Results are still coming in\./.test(d4) && /Counting can take days/.test(d4) && /data-door="after"/.test(d4));
    check('door: copy has no em dashes', ![d1, d3, d4].some((x) => /—/.test(x.replace(/<[^>]+>/g, ''))));

    // The plan strip once the polls close: one line on when the county posts, the results buttons each naming its office,
    // "Track your mail ballot", AP's race calls (GPT copy pass, Nov 3).
    st.S.ui.open = new Set();
    let b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    check('strip: Austin 78702 is still Election Day at 7:05 PM Eastern, and results at 7:05 PM Central', plan.nextStep(b.howto, '2026-11-03', false, new RealDate(I.east)).phase === 'election_day' && plan.nextStep(b.howto, '2026-11-03', false, new RealDate(I.austin)).phase === 'results_counting');
    at('?today=2026-11-03&now=19:05');
    const travisRes = read('place-austin-tx.json').by_county.find((c) => c.county === 'Travis').lookups.results;
    let h = ps.planHTML();
    const travisLine = 'Travis County posts early and mail votes first. No first update time announced.';
    check('strip: county known (78702, Travis): head, the in-line line, Travis County’s one wait line, then "Travis County results"', h.includes(`<a class="pbtn gold" href="${travisRes}" target="_blank" rel="noopener" data-fk="plan-results">Travis County results</a>`) && /<p class="plan-sub">Already in line\? Stay in line\. You still get to vote\.<\/p><p class="plan-sub plan-note">Travis County posts early and mail votes first\. No first update time announced\.<\/p>/.test(h) && !/Official results are below|Source:/.test(h) && h.indexOf('plan-note') < h.indexOf('plan-results'), h.slice(h.indexOf('plan-h'), h.indexOf('plan-h') + 700));
    check('strip: "Track your mail ballot" after the results, AP’s race calls after it, no registration check after the polls close', /data-fk="plan-track">Track your mail ballot<\/a>/.test(h) && h.indexOf('plan-results') < h.indexOf('plan-track') && h.indexOf('plan-track') < h.indexOf('plan-calls') && (h.match(/class="plan-hint plan-calls"/g) || []).length === 1 && !/Check my registration/.test(h));
    at('?today=2026-11-03&now=20:30');
    check('strip: "Already in line?" only in the first hour after the close', !/Already in line/.test(ps.planHTML()) && /Travis County posts early/.test(ps.planHTML()));
    at('?today=2026-11-03&now=19:05');
    b = open('TX', ['austin-tx']);
    bl.localize(b, '78729', null);
    h = ps.planHTML();
    const ctyBtns = (hx) => [...hx.matchAll(/<a class="pbtn (?:gold|line)" href="([^"]+)"[^>]*data-county="([^"]+)">([^<]+)<\/a>/g)].map((x) => [x[1], x[3]]);
    let cb = ctyBtns(h);
    check('strip: across county lines, county unknown (78729): one named button per county, no generic button, no wait line', cb.map((x) => x[1]).join('|') === 'Travis County results|Williamson County results|Hays County results' && !h.includes(`href="${INDEX.states.TX.results_url}"`) && !/plan-note/.test(h) && /data-fk="plan-results" data-county="Travis"/.test(h), cb.map((x) => x[1]).join('|'));
    // A county with no results page of its own tonight (Atlanta's Fulton) opens the state's, labeled as the state's: a lone
    // "DeKalb County" pointed most of Atlanta at the wrong county (review, Nov 3). Aurora's Douglas has its own for Nov 3.
    open('GA', ['atlanta-ga']);
    bl.localize(st.S.ballot, '30306', null);
    cb = ctyBtns(ps.planHTML());
    check('strip: Atlanta 30306, county unknown: Fulton opens Georgia’s page, labeled as the state’s, and DeKalb its own', st.S.ballot.county == null && JSON.stringify(cb) === JSON.stringify([[INDEX.states.GA.results_url, 'Fulton County, on Georgia’s page'], [read('place-atlanta-ga.json').by_county.find((c) => c.county === 'DeKalb').lookups.results, 'DeKalb County results']]), JSON.stringify(cb));
    open('CO', ['aurora-co']);
    bl.localize(st.S.ballot, '80012', null);
    cb = ctyBtns(ps.planHTML());
    check('strip: Aurora 80012, county unknown: Arapahoe, Adams and Douglas each open their own county’s page', cb.map((x) => x[1]).join('|') === 'Arapahoe County results|Adams County results|Douglas County results' && cb.every(([u]) => u !== INDEX.states.CO.results_url) && cb[2][0] === 'https://results.enr.clarityelections.com/CO/Douglas/127427/', JSON.stringify(cb));
    // No "register and vote today" under the results, in any state that offers it.
    const regAt = (q) => { at(q); return Object.keys(INDEX.states).filter((stc) => { open(stc, []); bl.localize(st.S.ballot, null, null); return /class="plan-reg"|Not registered\?/.test(ps.planHTML()); }); };
    const regNoon = regAt('?today=2026-11-03&now=12:00'), regAfter = regAt('?today=2026-11-03&now=23:30');
    check('strip: after the polls close, no registration alert in any state (CA, CO, DC, IL, MD, WA said "register in person and vote today")', ['CA', 'CO', 'WA'].every((x) => regNoon.includes(x)) && regAfter.length === 0, `noon: ${regNoon.join(' ')} | after: ${regAfter.join(' ')}`);
    at('?today=2026-11-03&now=19:05');
    open('TX', ['dallas-tx']);
    bl.localize(st.S.ballot, '75201', null);
    const dallasRes = read('place-dallas-tx.json').lookups.results;
    check('strip: a one-county place (Dallas): "Dallas County results"', ps.planHTML().includes(`href="${dallasRes}" target="_blank" rel="noopener" data-fk="plan-results">Dallas County results</a>`));
    open('TX', []);
    bl.localize(st.S.ballot, '79901', null);
    h = ps.planHTML();
    check('strip: a statewide ballot: "Texas results", and the state’s wait line', h.includes(`href="${INDEX.states.TX.results_url}" target="_blank" rel="noopener" data-fk="plan-results">Texas results</a>`) && /County sites may update sooner\. Check your county for local races\./.test(h) && !/data-county=/.test(h));
    at('?today=2026-11-04');
    open('TX', ['dallas-tx']);
    bl.localize(st.S.ballot, '75201', null);
    h = ps.planHTML();
    check('strip: Nov 4: "Results are still coming in.", counting takes days, no "tonight" line', /<p class="plan-h" id="plan-h">Results are still coming in\.<\/p>/.test(h) && /<p class="plan-sub">Counting can take days, especially for mail ballots\.<\/p>/.test(h) && !/plan-note/.test(h) && /Dallas County results<\/a>/.test(h));
    at('?today=2026-11-03&now=18:59');
    h = ps.planHTML();
    check('strip: a minute before close, the Election Day step is as it was (no results, registration check kept)', /Today is Election Day/.test(h) && !/plan-results/.test(h) && !/plan-calls/.test(h));

    // ---------- results Phase 0 (Nov 3): phases, the registry's lines and dates, the fold, the bar, What's next ----------
    // Every covered ballot (each state alone and each place) turns to results_counting a minute after its own close, in
    // its own zone's minutes (?now=), and not a minute before.
    const flips = [];
    for (const stc of Object.keys(INDEX.states)) {
      for (const ids of [[], ...INDEX.states[stc].places.map((id) => [id])]) {
        const bx = open(stc, ids);
        const close = plan.clockMinutes(bx.howto.election_day.polls_close);
        const before = plan.nextStep(bx.howto, '2026-11-03', false, close - 1).phase, after = plan.nextStep(bx.howto, '2026-11-03', false, close + 1).phase;
        if (before === 'results_counting' || after !== 'results_counting') flips.push(`${stc}:${ids[0] || '-'} ${before}/${after}`);
      }
    }
    check('phase: every covered ballot is results_counting a minute after its close and not a minute before', flips.length === 0, flips.slice(0, 6).join(' '));
    b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    const sAt = (t, now = null) => plan.nextStep(b.howto, t, false, now);
    let sx = sAt('2026-11-03', 19 * 60 + 5);
    check('phase: Austin 78702 (Travis) at 7:05 PM: "Results are rolling in." and Travis County’s one wait line', sx.phase === 'results_counting' && sx.head[0][0] === 'Results are rolling in.' && JSON.stringify(sx.notes) === JSON.stringify([travisLine]) && b.howto.results.sources.map((r) => r.id).join(' ') === 'travis-tx results-TX', JSON.stringify(sx.notes));
    check('phase: the official-by dates read as deadlines, never as done', JSON.stringify(plan.officialLines(b.howto, '2026-11-04')) === JSON.stringify(['Travis County makes its results official by Nov 17.', 'Texas makes statewide results official by Dec 7.']), JSON.stringify(plan.officialLines(b.howto, '2026-11-04')));
    sx = sAt('2026-11-04');
    check('phase: Nov 4: still counting, "Results are still coming in.", no "tonight" wait lines', sx.phase === 'results_counting' && sx.head[0][0] === 'Results are still coming in.' && JSON.stringify(sx.notes) === '[]', JSON.stringify(sx.notes));
    check('phase: Nov 20, past Travis’s deadline: still counting, and "check your election office" in its place', sAt('2026-11-20').phase === 'results_counting' && JSON.stringify(plan.officialLines(b.howto, '2026-11-20')) === JSON.stringify(['Texas makes statewide results official by Dec 7.', 'Official results: check your election office.']), JSON.stringify(plan.officialLines(b.howto, '2026-11-20')));
    sx = sAt('2026-12-07');
    check('phase: Dec 7, Texas’s own date: still counting', sx.phase === 'results_counting' && sx.head[0][0] === 'Results are still coming in.', sx.phase);
    sx = sAt('2026-12-08');
    check('phase: Dec 8, past every sure date: "Counting is over.", the dates passed, never "official" from a passed date; the button is still the official results, and the fold says to check the election office',
      sx.phase === 'results_done' && sx.head[0][0] === 'Counting is over.' && JSON.stringify(sx.sub) === JSON.stringify(['Each election office’s date to make its results official has passed.']) && !/official\./i.test(sx.head[0][0])
      && sx.primary.label === 'Official results'
      && JSON.stringify(plan.officialLines(b.howto, '2026-12-08')) === JSON.stringify(['Official results: check your election office.']), JSON.stringify(sx));
    {
      // Every ballot is past its dates by Dec 13 (Dec 13 close-out: each office's date sure, from its certification or
      // the law's deadline); on Dec 8, Oregon's Dec 10 date keeps Portland counting while Atlanta's (Nov 20) has passed.
      const over = (stc, ids, zip, t = '2026-12-13') => { const x = open(stc, ids); if (zip) bl.localize(x, zip, null); return plan.nextStep(x.howto, t).phase; };
      const tx13 = [over('TX', ['austin-tx']), over('TX', ['austin-tx'], '78702'), over('TX', ['dallas-tx']), over('TX', ['san-antonio-tx']), over('TX', [])];
      const rest = [over('GA', ['atlanta-ga']), over('PA', []), over('OR', ['portland-or']), over('IL', ['chicago-il']), over('TN', ['nashville-tn'])];
      const dec8 = [over('GA', ['atlanta-ga'], null, '2026-12-08'), over('OR', ['portland-or'], null, '2026-12-08')];
      check('phase: Dec 13: Austin, Dallas, San Antonio, statewide Texas, Atlanta, Pennsylvania, Portland, Chicago and Nashville say counting is over; on Dec 8 Portland still counts', tx13.every((p) => p === 'results_done') && rest.every((p) => p === 'results_done') && dec8.join() === 'results_done,results_counting', `${tx13} | ${rest} | ${dec8}`);
    }
    // When a place votes next (Dec 23): its own entry, never the state's calendar. The wording is checked on made-up
    // entries, so the real ones can change with the calendar.
    {
      const nv = await load('/src/model/next-vote.ts');
      const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'next-elections.json'), 'utf8')).places;
      const { refuseNext, nextOf, registerProblem, earlyProblem } = await import(path.join(ROOT, 'scripts', 'next-votes.mjs'));
      const line = (ballot, t) => { st.S.ballot = ballot; const n = nv.nextLine(t); return n ? `${n.lead} ${n.when}. ${n.rest}` : null; };
      const src = { source: 'https://a.b/', confidence: 'verified' }, day = (date, what, over = {}) => ({ date, what, who: 'all', ...src, ...over });
      // A ballot over places with these days, in a state with same-day registration (Illinois) or without (Texas).
      const made = (t, places, stc = 'TX') => line({ ...open(stc, []), places: places.map((days) => ({ next_vote: nextOf({ checked: '2026-12-23', days }) })) }, t);
      const real = Object.keys(INDEX.places).map((id) => [id, rows[id], line(open(INDEX.places[id].state, [id]), rows[id]?.checked || '2026-12-23')]);
      check('next vote: each place’s page says its own day, or nothing when it has none or no entry yet, and every entry holds what it must', real.every(([, e, s]) => (e ? !refuseNext(e) && !!s === e.days.length > 0 : s === null)), real.filter(([, e, s]) => !!s !== !!(e && e.days.length)).map(([id]) => id).join(' '));
      check('next vote: a statewide ballot says nothing, and neither does a place with no entry', Object.keys(INDEX.states).every((s) => line(open(s, []), '2026-12-23') === null) && line({ ...open('TX', []), places: [{}] }, '2026-12-23') === null);
      const city = [day('2027-02-23', 'mayor and every ward’s alder', { register_by: '2027-01-26' }), day('2027-04-06', 'it’s for races no one won outright on Feb 23', { if_needed: true })];
      check('next vote: the day, what’s on it and the day to register by, which goes once it has passed', made('2026-12-23', [city]) === 'You vote next Tue, Feb 23, 2027. Mayor and every ward’s alder. Register by Jan 26.' && !/Register/.test(made('2027-01-27', [city])), made('2026-12-23', [city]));
      // Illinois closes mail, then online, and registers people where they vote through Election Day (the gate's review
      // of #172: Chicago's line said "by Jan 26, or in person after that", with twelve days of online sign-ups left).
      const says = (t, days, stc) => made(t, [days], stc).split('alder. ')[1] || '', split = [day('2027-02-23', 'every ward’s alder', { register_by: '2027-01-26', register_online: '2027-02-07' })], one = [day('2027-02-23', 'every ward’s alder', { register_by: '2027-01-26' })];
      const told = [says('2027-01-26', split, 'IL'), says('2027-01-27', split, 'IL'), says('2027-02-07', split, 'IL'), says('2027-02-08', split, 'IL'), says('2027-02-23', split, 'IL'), says('2027-01-26', split), says('2027-01-27', split), says('2027-02-08', split), says('2027-01-26', one, 'IL'), says('2027-01-27', one, 'IL')];
      check('next vote: each way to register says its own last day, only while it’s open, and a state that registers people where they vote keeps saying so', told.join('|') === ['Register by mail by Jan 26, online by Feb 7, or in person when you vote.', 'Register online by Feb 7, or in person when you vote.', 'Register online by Feb 7, or in person when you vote.', 'You can still register in person when you vote.', 'You can still register in person when you vote.', 'Register by mail by Jan 26, or online by Feb 7.', 'Register online by Feb 7.', '', 'Register by Jan 26, or in person when you vote.', 'You can still register in person when you vote.'].join('|'), told.join('|'));
      const how = (s) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'states', `${s}.json`), 'utf8'));
      const wrong = Object.entries(rows).flatMap(([id, e]) => e.days.map((d) => [id, d.date, INDEX.places[id] && registerProblem(d, how(INDEX.places[id].state))])).filter(([, , w]) => w);
      check('next vote: every place’s days to register by fit its state’s own rules', !wrong.length, wrong.map((w) => w.join(' ')).join('; '));
      const [il, tx] = [how('IL'), how('TX')];
      check('next vote: one day where the state closes mail and online apart is refused, and so is a day that isn’t the state’s count', /add register_online/.test(registerProblem(one[0], il)) && registerProblem(split[0], il) === null && /online registration closes 28 days/.test(registerProblem({ ...split[0], register_online: '2027-01-26' }, il)) && registerProblem(day('2027-11-02', 'x', { register_by: '2027-10-04' }), tx) === null && /mail registration closes 8 days/.test(registerProblem(day('2027-11-02', 'x', { register_by: '2027-10-25' }), tx)) && registerProblem(day('2027-11-02', 'x'), il) === null);
      check('next vote: a runoff waits for the election before it, and then only "may" happen', made('2027-02-23', [city]) === 'You vote today. Mayor and every ward’s alder.' && made('2027-02-24', [city]) === 'There may be a runoff Tue, Apr 6. It’s for races no one won outright on Feb 23.' && made('2027-04-07', [city]) === null, made('2027-02-24', [city]));
      const district = day('2027-08-03', 'the primary for city council districts', { who: 'part', register_by: '2027-07-26' }), fall = day('2027-11-02', 'city council', { register_by: '2027-10-25' });
      check('next vote: a day only some of a city votes says so, comes second to one everyone votes, and keeps its own day to register by', made('2026-12-23', [[district]]).startsWith('Some voters here vote next Tue, Aug 3, 2027. The primary for city council districts.') && made('2026-12-23', [[district, fall]]) === 'You vote next Tue, Nov 2, 2027. City council. Register by Oct 25. Some voters here also vote Aug 3: the primary for city council districts. Register by Jul 26.' && made('2027-07-27', [[district, fall]]).endsWith('city council districts.'), made('2026-12-23', [[district, fall]]));
      const primary = day('2027-05-18', 'the Democratic and Republican primaries for mayor', { who: 'party', register_by: '2027-05-03' });
      check('next vote: a party primary never says "you vote": it says who picks, and the day everyone votes', made('2026-12-23', [[primary, fall]]) === 'The next election is Tue, May 18, 2027. The Democratic and Republican primaries for mayor. Only voters registered in a party pick its candidates. Everyone votes Nov 2. Register by May 3.' && made('2027-05-19', [[primary, fall]]).startsWith('You vote next Tue, Nov 2.'), made('2026-12-23', [[primary, fall]]));
      // Texas's early voting ends the day before from Nov 2, 2027 (SB 2753), and four days before until then.
      const ends = (date, early_end, state = 'TX') => earlyProblem({ date, early_end }, state), texas = Object.entries(rows).flatMap(([id, e]) => (/-tx$/.test(id) ? e.days : []).map((d) => earlyProblem(d, 'TX')));
      check('next vote: Texas’s early voting ends the day before from Nov 2, 2027 by SB 2753, and the old rule’s Friday is refused from then', !texas.some(Boolean) && ends('2027-11-02', '2027-11-01') === null && /SB 2753/.test(ends('2027-11-02', '2027-10-29')) && ends('2027-05-01', '2027-04-27') === null && /four days before/.test(ends('2027-05-01', '2027-04-30')) && ends('2027-04-06', '2027-04-04', 'DC') === null, texas.filter(Boolean).join('; '));
      // Two places that vote the same day: only what's true of both is said.
      const early = { early_start: '2027-10-21', early_end: '2027-11-01' }, late = day('2027-11-02', 'city council', { register_by: '2027-10-04', ...early });
      check('next vote: over two places, a day to register or to vote early that isn’t both’s goes unsaid, and what is both’s stays', made('2026-12-23', [[late], [late]]).endsWith('City council. Early voting starts Oct 21. Register by Oct 4.') && made('2026-12-23', [[late], [{ ...late, register_by: '2027-10-05' }]]).endsWith('City council. Early voting starts Oct 21.') && made('2026-12-23', [[late], [fall]]).endsWith('2027. City council.') && made('2026-12-23', [[late], [{ ...late, who: 'party' }]]) === null, made('2026-12-23', [[late], [fall]]));
      const link = { label: 'Your ballot', url: 'https://a.b/ballot' }, looks = (...ls) => { st.S.ballot = { ...open('TX', []), places: ls.map((lookup) => ({ next_vote: { days: [late], ...(lookup ? { lookup } : {}) } })) }; return nv.nextLine('2026-12-23').lookup; };
      check('next vote: a ballot lookup shows only when every place on the ballot has that one', looks(link)?.url === link.url && looks(link, { ...link })?.url === link.url && looks(link, null) === null && looks(null, link) === null && looks(link, { ...link, url: 'https://a.b/other' }) === null);
      check('next vote: a ballot over places whose next days differ says nothing; the same day with different races says it varies', made('2026-12-23', [[fall], city]) === null && made('2026-12-23', [[fall], [day('2027-11-02', 'mayor')]]).startsWith('You vote next Tue, Nov 2, 2027. What’s on it depends on where you live.'));
      const mail = (m, t) => made(t, [[day('2027-11-02', 'city council', { early_start: '2027-10-01', mail: m })]]);
      check('next vote: by mail, "can go out" where the calendar says ballots may be sent, and never "under way" on that day alone', /Ballots go out by mail Oct 1\./.test(mail('will', '2027-09-01')) && /Voting by mail is under way\./.test(mail('will', '2027-10-01')) && /Ballots can go out by mail from Oct 1\./.test(mail('may', '2027-09-01')) && /Ballots can go out by mail now\./.test(mail('may', '2027-10-01')), mail('may', '2027-10-01'));
      const bad = (over) => refuseNext({ checked: '2026-12-23', days: [{ ...city[0], ...over }] });
      check('next vote: a bad entry is refused: no source, a day that isn’t real, no word on who votes, a deadline after the election, nothing known and no reason', bad({}) === null && [bad({ source: 'the paper' }), bad({ date: '2027-02-30' }), bad({ who: 'some' }), bad({ register_by: '2027-03-01' }), bad({ register_online: '2027-03-01' }), bad({ register_by: undefined, register_online: '2027-02-07' }), bad({ dates_source: 'the state' }), bad({ early_end: '2027-02-22' }), bad({ early_start: '2027-02-22', early_end: '2027-02-08' }), refuseNext({ checked: '2026-12-23', days: [] }), refuseNext({ days: city })].every((x) => typeof x === 'string'));
      const strip = (t, days) => { at(`?today=${t}&now=12:00`); const x = open('IL', ['chicago-il']); st.S.ballot = { ...x, places: x.places.map((p) => ({ ...p, next_vote: nextOf({ days }) })) }; return views.planstrip.planHTML().includes('class="plan-next"'); };
      const shown = [strip('2026-12-23', city), strip('2026-11-04', city), strip('2026-10-30', city), strip('2026-12-23', [])];
      check('next vote: on the ballot once counting is over, never before the election or while it’s counted, and never empty', shown.join() === 'true,false,false,false', shown.join());
      st.S.ballot = b = open('TX', ['austin-tx']); bl.localize(b, '78702', null);
    }
    // A date the registry isn't sure of names no date and never ends the count (every office's date is sure since Dec
    // 13, so the check makes Georgia's unsure).
    const ga = open('GA', ['atlanta-ga']);
    bl.localize(ga, '30306', null);
    ga.howto.results.sources = ga.howto.results.sources.map((r) => ({ ...r, official_by_sure: false }));
    check('phase: a ballot whose dates the registry isn’t sure of names no date', plan.nextStep(ga.howto, '2027-01-15').phase === 'results_counting' && plan.officialLines(ga.howto, '2026-11-04').join(' ') === 'Counts can change until the election office makes results official.', plan.officialLines(ga.howto, '2026-11-04').join(' '));
    const pdx = open('OR', ['portland-or']);
    check('phase: Portland: Multnomah’s date and Oregon’s', plan.officialLines(pdx.howto, '2026-11-04').join(' ') === 'Multnomah County makes its results official by Nov 30. Oregon makes statewide results official by Dec 10.', plan.officialLines(pdx.howto, '2026-11-04').join(' '));
    const txs = open('TX', []);
    const txRow = txs.howto.results.sources[0];
    check('phase: statewide Texas: the state’s wait line and its own date', JSON.stringify(plan.nextStep(txs.howto, '2026-11-03', false, 21 * 60).notes) === JSON.stringify([txRow.wait_line]) && plan.officialLines(txs.howto, '2026-11-04').join(' ') === 'Texas makes results official by Dec 7.', plan.officialLines(txs.howto, '2026-11-04').join(' '));
    const wl = Object.keys(INDEX.states).flatMap((stc) => read(`state-${stc}.json`).howto.results.sources);
    const allRows = [...wl, ...Object.keys(INDEX.places).flatMap((id) => read(`place-${id}.json`).results.sources)];
    check('data: every state has its results row; every wait line short, with no "called", "won", "certif" or "canvass", and a zone beside any time', wl.length === Object.keys(INDEX.states).length && allRows.every((r) => r.wait_line.split(/\s+/).length < 25 && !/\b(called|won)\b|certif|canvass/i.test(r.wait_line) && /^https:\/\//.test(r.results_url) && (!/\d(:\d\d)? ?[AP]M/.test(r.wait_line) || /(Eastern|Central|Mountain|Pacific)/.test(r.wait_line))), allRows.filter((r) => /\d(:\d\d)? ?[AP]M/.test(r.wait_line) && !/(Eastern|Central|Mountain|Pacific)/.test(r.wait_line)).map((r) => r.id).join(' '));
    check('data: every place reads at least one results row (DC’s wards read DC’s state row), and every row has a short label', Object.keys(INDEX.places).every((id) => read(`place-${id}.json`).results.sources.length || INDEX.places[id].state === 'DC') && allRows.every((r) => r.label && r.label.length < 25));
    check('data: dates are dated, sourced and never computed or tentative, in plain words', Object.keys(INDEX.states).every((stc) => read(`state-${stc}.json`).howto.results.next.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && /^https?:\/\//.test(r.source) && ['verified', 'sourced'].includes(r.confidence) && !/certif|canvass|provisionally/i.test(r.line))));

    // The strip's fold after the close: "Dates and ballot help".
    at('?today=2026-11-03&now=19:05');
    b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    st.S.ui.open = new Set();
    h = ps.planHTML();
    check('strip: after the close, AP’s Texas page said to be AP’s, no "I already voted", the fold named "Dates and ballot help"', h.includes('<a href="https://apnews.com/projects/elections-2026/texas-results/" target="_blank" rel="noopener" data-fk="plan-ap">AP’s race calls</a>. AP reports who it expects to win. Election offices publish the counts.') && !/Decision Desk/.test(h) && !/data-fk="voted"/.test(h) && /Dates and ballot <span class="nw">help/.test(h) && !/Dates, ID, and if you moved|What happens next/.test(h));
    st.S.ui.open = new Set(['whatif']);
    h = ps.planHTML();
    check('fold: the deadlines, then "Check or fix your ballot" (the three questions and the office), then upcoming dates with sources, and no search', /aria-label="Dates and ballot help"/.test(h) && /Travis County makes its results official by Nov 17\./.test(h) && h.indexOf('Check or fix your ballot') < h.indexOf('Upcoming dates') && /<button class="pd-s" data-act="open" data-k="nx-[a-z0-9]+" aria-expanded="false"[^>]*><span>Mail postmarked Nov 3 due 5 PM<\/span>/.test(h) && /data-k="wi-check_ballot_counted"/.test(h) && /data-k="wi-signature_problem"/.test(h) && /data-k="wi-provisional_ballot"/.test(h) && /Your election office/.test(h) && !/id="wi-q"/.test(h) && !/class="passed"/.test(h));
    check('fold: a Travis voter’s list leaves out Hays County’s own date; an unknown county keeps it', !/Hays County makes results official/.test(h) && (() => { const bb = open('TX', ['austin-tx']); bl.localize(bb, '78729', null); return /Hays County makes results official/.test(ps.planHTML()); })());
    at('?today=2026-11-10');
    b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    h = ps.planHTML();
    check('fold: Nov 10: past dates fold under "Earlier dates", none marked "passed"', /data-k="nx-earlier"[^>]*>Earlier dates<\/button>/.test(h) && !h.includes('Mail postmarked Nov 3 due 5 PM') && !/class="passed"/.test(h));
    at('?today=2026-11-03&now=19:05');
    b = open('TX', ['pflugerville-tx']);
    bl.localize(b, '78660', null);
    st.S.ui.open = new Set();
    const pf = [...ps.planHTML().matchAll(/data-county="([^"]+)">([^<]+)<\/a>/g)].map((x) => x[2]);
    check('strip: Pflugerville, county unknown: a named button each for Travis and Williamson counties', st.S.ballot.county == null && pf.join('|') === 'Travis County results|Williamson County results', `${st.S.ballot.county} ${pf.join('|')}`);
    // The bar, the menu, the endcap, What's next, Share the guide and How after the close.
    b = open('TX', ['austin-tx']);
    bl.localize(b, '78702', null);
    st.S.ui.view = 'ballot';
    const bar = views.ledger.barHTML();
    check('bar: after the close, "≡ On this ballot" with no count, What’s next on the right (still [data-act="cheat"]), and data-results', /data-results/.test(bar) && /<span class="bar-txt">On this ballot<\/span>/.test(bar) && /data-act="cheat" data-fk="bar-cheat">What’s next<\/button>/.test(bar) && !/ of \d|decided/.test(bar), bar);
    check('endcap and menu: What’s next, and "More election dates and ballot help."', /More election dates and ballot help\./.test(views.ledger.ballotHTML()) && /data-fk="endcap-cheat">What’s next<\/button>/.test(views.ledger.ballotHTML()) && /What’s next/.test(views.ledger.menuHTML('toc')));
    const wn = views.cheat.cheatHTML(false), wnp = views.cheat.cheatHTML(true), wnt = views.cheat.cheatText();
    check('What’s next: "Check or fix your ballot" first, then upcoming dates; print and copy-as-text carry the dates and the deadlines', /<h2 id="cs-h">What’s next<\/h2>/.test(wn) && /<h2 id="cs-p">What’s next<\/h2>/.test(wnp) && wn.indexOf('Check or fix your ballot') < wn.indexOf('Upcoming dates') && wn.includes('Mail postmarked Nov 3 due 5 PM') && wnp.replace(/<[^>]+>/g, '').includes('Mail ballots postmarked by 7 PM Nov 3 count if they arrive by 5 PM Nov 4.') && [wn, wnp].every((x) => x.includes('Travis County makes its results official by Nov 17.')) && /^What's next: Austin/.test(wnt) && wnt.includes('Mail ballots postmarked by 7 PM Nov 3 count if they arrive by 5 PM Nov 4.') && wnt.includes('Texas makes statewide results official by Dec 7.') && !/data-act=/.test(wnp), wnt.slice(0, 300));
    st.S.ui.view = 'pass';
    const ph2 = views.pass.passHTML(), m2 = views.pass.messages();
    check('Share the guide: the friends message links the guide and promises only links and saved picks, never a save link; the groups one election-office links only', /<h2 id="pass-h"[^>]*>Share the guide<\/h2>/.test(ph2) && /Send friends the results links\./.test(ph2) && /Election-office links only, for sharing with your group\./.test(ph2) && m2.fam === 'Find election results: https://vote.kevinhg.com/\nOpen your ballot for links to your election office and your saved picks.' && views.pass.shareData(m2.fam).title === 'Find election results.' && m2.pub.startsWith('Election results for Texas are coming in.') && !/kevinhg\.com/.test(m2.pub) && m2.pub.includes(INDEX.states.TX.results_url) && !/Good spots to post/.test(ph2), m2.fam);
    st.S.ui.view = 'ballot';
    const keepRep = st.S.ui.report;
    st.S.ui.report = { kind: 'how', f: {}, what: '', tag: '', hint: '', along: null, state: 'edit', err: false, fk: '', back: null };
    const how2 = views.shelf.shelfHTML();
    st.S.ui.report = keepRep;
    check('How: tonight’s Results line, and official results links in place of the registration check', /<b>Results\.<\/b> Results links open election offices’ own pages\. Their counts can change until they make results official\. We never call a race\./.test(how2) && /Official results: /.test(how2) && !/Check your registration/.test(how2));
    check('results copy: no em dashes in what the strip, fold and pages say', ![ps.planHTML(), wn, ph2, how2].some((x) => /—/.test(x.replace(/<[^>]+>/g, ''))));
  } finally {
    globalThis.Date = RealDate;
    if (hadLoc) Object.defineProperty(globalThis, 'location', hadLoc); else delete globalThis.location;
    st.S.ballot = keep.ballot; st.S.b = keep.b; st.S.view = keep.view; st.S.index = keep.index; st.S.zip = keep.zip; st.S.tryMode = keep.tryMode; st.S.ui.open = keep.open;
  }
}

/* ---------- results on the rows (Nov 3, results Phase 1) ----------
   The results Worker's file on the ballot: each row's column, the open row's count, the figure's counts with and
   without picks, races across counties, links, a source that's down, a failed fetch keeping the last good file, and a
   test file ignored. Fixtures in tests/fixtures/results/ (every count made up; ids and names real). */
{
  const rm = await load('/src/model/results.ts');
  const rl = await load('/src/results.ts');
  const led = views.ledger, op = views.open, fig = await load('/src/views/figure.ts');
  const FX = (s) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'results', `${s}.json`), 'utf8'));
  const hadLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const hadFetch = globalThis.fetch;
  const keep = { ballot: st.S.ballot, b: st.S.b, view: st.S.view };
  const at = (q) => Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: q, origin: 'http://x', pathname: '/', hostname: 'localhost' } });
  const txt = (h) => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  // A row's column as words: main, sub, your pick (the model's own, so a link column reads as its office's name).
  const col = (id) => { const c = led.resColOf(st.S.ballot.byId.get(id)); return c ? [c.main, c.sub, c.area, c.pick].filter(Boolean).join(' ') : ''; };
  /* A ballot with the district questions answered for the races named, so they're rows. */
  // These checks are the feed's rules on made-up counts, so the guide's own official endings (data/outcomes/) come
  // off the ballot's items; `ended: true` keeps them, for the endings' own checks below.
  const withRows = (stc, places, ids, { ended = false } = {}) => {
    const b = open(stc, places);
    if (!ended) for (const [id, it] of b.byId) if (it.outcome) { const { outcome, ...rest } = it; b.byId.set(id, rest); b.items[b.items.indexOf(it)] = rest; }
    for (const id of ids) { const g = b.groupOf[id]; if (g) st.S.b.districts[g] = id; }
    return b;
  };
  const useFile = (stc, f) => { rm.resetResults(stc); rm.R.file = f; };
  const isMaybeId = (id) => bl.isMaybe(id);
  try {
    {
      // Dec 23: Austin's District 1 read "Goodwin 34%, official" off November's count after Misael Ramos won its Dec 12
      // runoff, and Austin's propositions showed Travis County's votes only. data/outcomes/ holds the official
      // endings; the page shows them over the feed from the day each was made official, and what the feed says before it.
      at('?today=2026-12-23&now=12:00');
      st.S.view = 'ballot';
      const b = withRows('TX', ['austin-tx'], ['tx-austin-council-1'], { ended: true });
      const D1 = b.byId.get('tx-austin-council-1'), A = b.byId.get('tx-austin-prop-a'), D = b.byId.get('tx-austin-prop-d');
      const live = FX('TX');
      const nov = { source: 'travis-tx', status: 'official', reporting: '27 of 37 precincts reporting', updated: '2026-11-11T04:00:37.000Z', url: 'https://results.enr.clarityelections.com/TX/Travis/127492/', total_votes: 20312, final: null,
        candidates: [{ name: 'Amber K. Goodwin', votes: 10191, pct: 50.17 }, { name: 'Misael Ramos', votes: 10121, pct: 49.83 }] };
      live.items[D1.id] = nov;
      useFile('TX', live);
      const p = st.S.b.picks;
      p[D1.id] = 'Amber K. Goodwin'; p[A.id] = 'YES';
      const o1 = txt(op.resultsHTML(D1, rm.resultOf(D1))), oa = op.resultsHTML(A, rm.resultOf(A));
      check('official endings: a runoff’s winner over November’s leader, in the row, the open row and against your pick', col(D1.id) === 'Ramos 57% runoff · official Your pick: Goodwin' && rm.compare(D1, rm.resultOf(D1)) === 'lost'
        && /^Official\. Ramos won\./.test(o1) && /Misael Ramos 3,468 56\.8%/.test(o1) && /No one got more than half the vote on Nov 3, so the top two went to a runoff on Dec 12\. Made official Dec 21\. See the official count/.test(o1) && !/10,191|Travis County last posted/.test(o1), `${col(D1.id)} | ${o1}`);
      // A day that's only when the count was posted or due never reads as the day it was certified (Dec 23 review).
      D1.outcome.as_of = true;
      const oAs = txt(op.resultsHTML(D1, rm.resultOf(D1)));
      check('official endings: a count whose certification day no page gives says "as of", never "Made official"', /The official count as of Dec 21\. See the official count/.test(oAs) && !/Made official/.test(oAs), oAs);
      delete D1.outcome.as_of;
      check('official endings: a city measure shows the whole city’s votes, not one county’s', col(A.id) === 'Passed Yes 61% · official Your pick: Yes' && /^Did not pass Yes 36% · official/.test(col(D.id)) && rm.compare(A, rm.resultOf(A)) === 'won'
        && /222,003/.test(oa) && /142,337/.test(oa) && /href="https:\/\/services\.austintexas\.gov\/edims\/document\.cfm\?id=486401"/.test(oa) && !/crosses county lines|Travis/.test(oa), `${col(A.id)} | ${col(D.id)} | ${txt(oa)}`);
      rm.R.file = null; rm.R.failed = true;
      check('official endings: they show even when the results file can’t be read', /^Ramos 57%/.test(col(D1.id)) && /^Passed/.test(col(A.id)), col(D1.id));
      useFile('TX', live);
      at('?today=2026-12-20&now=12:00');
      check('official endings: before the day it was made official, the feed’s own count', /^Goodwin 50% official/.test(col(D1.id)), col(D1.id));
      const files = fs.readdirSync(path.join(ROOT, 'data', 'outcomes'));
      const all = files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'outcomes', f), 'utf8')).rows);
      const built = new Map(fs.readdirSync(path.join(ROOT, 'public', 'data')).filter((x) => /^(state|place)-.*\.json$/.test(x)).flatMap((x) => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', x), 'utf8')).items.filter((i) => i.outcome).map((i) => [i.id, i])));
      check('official endings: every state has its file, and every row of data/outcomes/ reaches a bundle', Object.keys(read('index.json').states).every((s) => files.includes(`${s}.json`)) && files.every((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'outcomes', f), 'utf8')).confidence === 'verified') && all.length > 1000 && all.every((r) => built.has(r.id)), all.filter((r) => !built.has(r.id)).map((r) => r.id).join(', '));
      // The bar the page prints beside the count (55%, 60%, two-thirds): "Passed" never stands on a share short of it, nor
      // "Did not pass" on one past it (the build only refuses a pass on fewer yes than no). A rule barOf can't read has no side.
      const offBar = (i) => { const o = i.outcome, side = i.kind === 'measure' && o.for != null ? rm.sideOf(i, { measure: { yes: o.for, no: o.against } }) : null; return o.passed ? side === 'no' : side === 'yes'; };
      const m85 = built.get('co-amendment-85'), high = [...built.values()].filter((i) => i.kind === 'measure' && i.outcome.for != null && rm.thresholdOf(i, {}) > 50);
      check('official endings: every measure passed or failed by the bar the page prints for it', ![...built.values()].some(offBar) && high.length >= 10 && offBar({ ...m85, outcome: { ...m85.outcome, passed: true } }), `${[...built.values()].filter(offBar).map((i) => i.id).join(', ')} | ${high.length} above half`);
      const { refuseOutcome } = await import(path.join(ROOT, 'scripts', 'outcomes.mjs'));
      const row = (id, over = {}) => ({ ...all.find((r) => r.id === id), ...over });
      const bare = (it, over = {}) => ({ ...it, outcome: undefined, ...over });
      const refused = [[row(D1.id, { winners: ['Amber K. Goodwin'] }), bare(D1)], [row(D1.id, { votes: { 'Misael Ramos': 3468, 'A. Goodwin': 2641 } }), bare(D1)], [row(D1.id, { votes: undefined }), bare(D1)],
        [row(D1.id, { source: null }), bare(D1)], [row(D1.id, { official_on: '2026-12-41' }), bare(D1)], [row(D1.id, { as_of: 'yes' }), bare(D1)], [row(D1.id, { runoff: '2026-12-31' }), bare(D1)], [row(D1.id), D1], [row(D1.id), undefined],
        [row(D1.id, { final_round: { 'Amber K. Goodwin': 9, 'Misael Ramos': 8 } }), bare(D1, { ranked_choice: true })], [row(D1.id, { other: 5000 }), bare(D1, { ranked_choice: true })], [row(D1.id), bare(D1, { winners: 3 })], [row(D1.id, { votes: undefined, unopposed: true }), bare(D1)], [row(D1.id, { parts: [{ name: 'Travis', source: 'https://a.b/' }] }), bare(D1)], [row(A.id, { no_totals: true }), bare(A)], [row(A.id, { note: { text: 'No source', source: null } }), bare(A)], [row(A.id, { passed: undefined }), bare(A)], [row(D.id, { passed: true }), bare(D)], [row(A.id, { options: ['Option 1'] }), bare(A)], [row(A.id, { options: ['Option 1', 'Option 2'], passed: false }), bare(A)], [row(D1.id, { options: ['Option 1', 'Option 2'] }), bare(D1)]];
      check('official endings: a row with the wrong winner, name, date or source, too few winners, a last round someone else led or left out, or "unopposed" beside a rival, is refused', refuseOutcome(row(D1.id), bare(D1)) === null && refuseOutcome(row(A.id), bare(A)) === null && refused.every(([r, it]) => !!refuseOutcome(r, it)),
        refused.map(([r, it], i) => (refuseOutcome(r, it) ? '' : i)).filter((x) => x !== '').join(', '));
      at('?today=2026-12-23&now=12:00');
      check('official endings: the menu says some numbers come from the official documents, only when a race shows one', /(Some races show their|Every race here shows its) final official count\. Open (the race|one) for its document\./.test(txt(led.menuHTML('toc'))) && (at('?today=2026-11-10&now=12:00'), !/final official count/.test(txt(led.menuHTML('toc')))));
      delete p[D1.id]; delete p[A.id];
    }
    {
      // The final pass over all 15 states (Dec 23): every kind of ending, on real ballots, with no results file read.
      const ended = (s, places, ids = []) => { const b = withRows(s, places, ids, { ended: true }); rm.resetResults(s); rm.R.none = true; return (id) => b.byId.get(id); };
      const openRow = (it) => txt(op.resultsHTML(it, rm.resultOf(it)));
      at('?today=2026-12-23&now=12:00');
      let it = ended('CA', ['dana-point-ca'], ['ca-assembly-74'])('ca-assembly-74');
      st.S.b.picks[it.id] = 'Laurie Davies';
      check('official endings: Assembly 74, where one county’s leader lost: the winner of the whole district', /^Farias 5\d% official$/.test(col(it.id).replace(/ Your pick.*/, '')) && /Official\. Farias won\./.test(openRow(it)) && !/county lines|Orange County/.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      it = ended('CO', ['lakewood-co'])('jeffco-schools-5a');
      check('official endings: Jeffco’s school measure passed in its recount', /^Passed Yes 50\.\d{1,2}% · official$/.test(col(it.id)) && !/50\.0+%/.test(col(it.id)) && /It passed\./.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      let get = ended('CO', ['aurora-co'], ['arapahoe-county-judges']);
      it = get('arapahoe-county-judges');
      st.S.b.picks[`${it.id}|Colleen Clark`] = 'NO';
      check('official endings: a line of judges, each with their own count and what you marked', col(it.id) === 'All 3 stay official' && /All 3 judges stay\./.test(openRow(it)) && /Colleen Clark You: remove 137,687 66\.2%/.test(openRow(it)) && /Judge Keep Keep %/.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      const lost = { ...it, outcome: { ...it.outcome, judges: it.outcome.judges.map((j, i) => (i ? j : { ...j, passed: false, for: 9, against: 11 })) } };
      check('official endings: a judge voted out is named, never folded into "stay"', rm.resCol(lost, rm.resultOf(lost)).main === '2 of 3 stay' && /Christina Marie Apostoli does not stay\. The other 2 do\./.test(openRow(lost)), openRow(lost));
      it = get('co-amendment-85');
      check('official endings: more yes than no, short of its bar, did not pass', /^Did not pass Yes 51% · needs 55% · official$/.test(col(it.id)) && /It did not pass\. It needed 55% yes\./.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      get = ended('CA', ['san-francisco-ca'], ['sf-supervisor-10', 'sf-supervisor-6']);
      it = get('sf-supervisor-10');
      check('official endings: ranked choice says who won the last round, by how much, over the first round’s table', /^Ellington 65% final round · official$/.test(col(it.id)) && /Ellington won in the last round, 12,020 to 6,573 for Brookter\. The table shows the first round\./.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      it = get('sf-supervisor-6');
      check('official endings: ranked choice decided in its first round has no last round to tell', /^Dorsey 79% official$/.test(col(it.id)) && /Dorsey won with more than half of the votes in the first round\./.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      it = ended('FL', ['orlando-fl'], ['fl-us-house-10'])('fl-us-house-10');
      check('official endings: no opponent, so no votes, and no table of zeros', col(it.id) === 'Frost no opponent · official' && /Frost had no opponent, so there were no votes to count\./.test(openRow(it)) && !/<table/.test(op.resultsHTML(it, rm.resultOf(it))) && rm.compareNames(it, rm.resultOf(it), ['Maxwell Frost']) === 'won', `${col(it.id)} | ${openRow(it)}`);
      it = ended('TX', ['san-antonio-tx'])('tx-scucisd-prop-a');
      check('official endings: an office that gave no totals still says how it ended, over one county’s losing share', col(it.id) === 'Passed official' && /It passed\. The office’s notice gives no totals\./.test(openRow(it)) && /See the official notice/.test(openRow(it)) && !/<table/.test(op.resultsHTML(it, rm.resultOf(it))) && rm.compareNames(it, rm.resultOf(it), ['NO']) === 'lost', `${col(it.id)} | ${openRow(it)}`);
      it = ended('TX', ['austin-tx'])('tx-aisd-at-large-9');
      check('official endings: what the count alone doesn’t say is said, with its source', /Mathai won\./.test(openRow(it)) && /Cynthia Soliz conceded before the runoff, so Pamela Mathai takes the seat\. Source/.test(openRow(it)) && /austinisd\.org/.test(op.resultsHTML(it, rm.resultOf(it))), openRow(it));
      it = ended('TX', ['dallas-tx'])('tx-dallas-uncontested-judges');
      check('official endings: a box that elects every judge in it either way has a share, never "so far" and never a winner', /^Vote for All 69% official$/.test(col(it.id)) && /^Official\. Vote for All got 69%\. /.test(openRow(it)) && !/so far|won\b/.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      it = ended('OR', ['portland-or'])('wmswcd-zone-5');
      check('official endings: a district three counties count names all three', /^Riggsby 73% official$/.test(col(it.id)) && /Three offices count this race, and these are their three official counts added together\. Multnomah County’s count.*, Washington County’s count.* and Columbia County’s count/.test(openRow(it)), `${col(it.id)} | ${openRow(it)}`);
      it = ended('CO', ['boulder-co'])('boulder-county-201');
      st.S.b.picks[it.id] = 'YES';
      check('official endings: a choice between two options names the one that got more votes, never "passed"', /^Option 2 52% · official/.test(col(it.id)) && /Option 2 got more votes\./.test(openRow(it)) && /Option 1: five districts .*69,991 47\.9%/.test(openRow(it)) && /Option 2: three districts, two countywide seats 76,103 52\.1%/.test(openRow(it)) && !/pass(ed)?\b\.? /i.test(openRow(it).replace(/Question 200 passed too/, '')) && rm.compareNames(it, rm.resultOf(it), ['YES']) === 'lost', `${col(it.id)} | ${openRow(it)}`);
      const said = [rm.resCol(it, rm.resultOf(it)).pick, rm.dotLine(it, null)]; st.S.b.picks[it.id] = 'NO'; said.push(rm.resCol(it, rm.resultOf(it)).pick, rm.dotLine(it, null));
      check('official endings: a pick beside a choice between two options is named by its option, never "Yes" or "No"', said[0] === 'Your pick: Option 1' && / · your pick Option 1$/.test(said[1]) && said[2] === 'Your pick' && / · your pick Option 2$/.test(said[3]), said.join(' | '));
      delete st.S.b.picks[it.id];
      it = ended('NY', ['callicoon-ny'])('delaware-town-council-vacancy');
      check('official endings: a seat no one was on the ballot for names the write-in who won it', /^Mullally 86% · ?official$|^Mullally 86% official$/.test(col(it.id)) && /Mullally won\./.test(openRow(it)) && /Other names and write-ins 15 14\.4%/.test(openRow(it)) && /No one was on the ballot for this seat/.test(openRow(it)) && !/depend on your exact address/.test(op.openHTML(it)), `${col(it.id)} | ${openRow(it)}`);
      get = ended('IL', ['chicago-il']);
      const cook = st.S.ballot.items.find((x) => x.outcome?.parts?.[0].name === 'Chicago'), judge = st.S.ballot.items.find((x) => x.outcome?.needs);
      check('official endings: Cook County’s two offices are both named, and the sum is said to be one', /Two offices count this race, and these are their two official counts added together\. Chicago’s count.* Suburban Cook County’s count/.test(openRow(cook)), openRow(cook));
      it = get('il-chicago-south-works-quantum-spending-advisory');
      check('official endings: one question three precincts each counted is said to be that, with one link to the document that holds them all', /^Did not pass Yes 22% · official$/.test(col(it.id)) && /Three precincts each voted on this question separately, and these are their three official counts added together\. See the official count/.test(openRow(it)) && (op.resultsHTML(it, rm.resultOf(it)).match(/<a /g) || []).length === 1, `${col(it.id)} | ${openRow(it)}`);
      check('official endings: an Illinois judge’s 60% bar is beside the share', /^Stays Keep \d\d(\.\d)?% · needs 60% · official$/.test(col(judge.id)), col(judge.id));
      const f = rm.figure(null), foot = txt(led.footResHTML()), menu = txt(led.menuHTML('toc'));
      check('official endings: a state with no results file still leads with its certified counts, says which races aren’t here, and offers nothing to refresh', f.word === 'Official' && f.posted > 70 && f.links > 0 && /(races with no count here are on the offices’ own pages|One race with no count here is on its office’s own page)\./.test(f.explain) && /^Official · final counts$/.test(foot) && /Official Final counts/.test(menu) && !/Refresh/.test(foot + menu) && (await load('/src/views/planstrip.ts')).freshHTML() === '', `${f.word} ${f.posted}/${f.total} ${f.explain} | ${foot} | ${menu.slice(0, 160)}`);
      const strip = async () => { const ps = await load('/src/views/planstrip.ts'), h = st.S.ballot.howto; return ps.doneStep(h, (await load('/src/model/plan.ts')).nextStep(h)).sub[0]; };
      const ilSub = await strip();
      {
        const ps = await load('/src/views/planstrip.ts'), fg = await load('/src/views/figure.ts');
        rm.R.none = false; // the first read still out
        const fig = fg.figureHTML(), sub = await strip();
        check('official endings: while the first read is out, no word for the whole ballot that could change when it lands', rm.resultsWaiting() && /^<div id="vz" hidden>/.test(fig) && !/counts here are official|official results\./.test(sub) && /^Checking results…$/.test(txt(led.footResHTML())), `${fig.slice(0, 80)} | ${sub}`);
        rm.R.failed = true; // and failed
        const ft = txt(led.footResHTML()), mn = txt(led.menuHTML('toc')), fr = txt(ps.freshHTML()), fx = txt(fg.figureHTML());
        check('official endings: a first read that fails says so and keeps Refresh, beside the certified counts', /^Couldn’t check just now/.test(ft) && /Official Couldn’t check just now Refresh/.test(mn) && /^Couldn’t check the election office’s results just now\. Refresh$/.test(fr) && /Couldn’t check the election offices just now\. A race with no count here may have one on its office’s page\./.test(fx), `${ft} | ${mn.slice(0, 90)} | ${fr} | ${fx.slice(-200)}`);
        rm.R.failed = false; rm.R.none = true;
      }
      const shorts = (s, id) => read(`state-${s}.json`).items.find((x) => x.id === id).candidates.map((c) => c.short);
      check('names: a ticket goes by the name on top of it, and a surname keeps its small words', shorts('IL', 'il-governor').includes('Pritzker') && shorts('MD', 'md-governor').includes('Moore') && shorts('DC', 'dc-mayor').includes('Lewis George') && read('place-dallas-tx.json').items.some((x) => (x.candidates || []).some((c) => c.name === 'Beth Van Duyne' && c.short === 'Van Duyne')), shorts('MD', 'md-governor').join());
      ended('WA', ['seattle-wa']);
      check('official endings: the strip calls them the official results only when every race is here', (await strip()) === 'These are the official results.' && ilSub === 'The counts here are official. The rest are on the election offices’ own pages.', ilSub);
      const waAsk = rl.wanted();
      ended('IL', ['chicago-il']);
      check('official endings: a ballot whose every race has ended asks no office for more; one with a gap still does', waAsk === null && rl.wanted() === 'IL' && rm.resultsWaiting() === false, `${waAsk} ${rl.wanted()}`);
      at('?today=2026-11-04&now=12:00');
      check('official endings: none shows before the day it was made official', st.S.ballot.items.every((x) => !rm.outcomeOf(x)), '');
    }
    at('?today=2026-11-03&now=21:42');
    st.S.view = 'ballot';
    const tx = FX('TX');
    check('results: the fixture files read, a wrong state or a fractional vote doesn’t', ['TX', 'CO', 'OR', 'NY'].every((s) => rm.readable(FX(s), s)) && !rm.readable(tx, 'CO') && !rm.readable({ ...tx, items: { x: { ...tx.items['tx-us-house-37'], candidates: [{ name: 'A', votes: 1.5, pct: 1 }] } } }, 'TX') && !rm.readable({ ...tx, election: '2024-11-05' }, 'TX'));
    const ids = ['tx-us-house-37', 'tx-house-49', 'tx-sboe-5', 'tx-senate-21', 'tx-austin-council-5'];
    withRows('TX', ['austin-tx'], ids);
    useFile('TX', tx);
    const p = st.S.b.picks;
    Object.assign(p, { 'tx-us-house-37': 'Lauren B. Peña', 'tx-house-49': 'Montserrat Garibay', 'tx-sboe-5': 'Allison Bush', 'tx-senate-21': 'Judith Zaffirini', 'tx-austin-council-5': 'Ryan Alter', 'tx-us-senate': 'James Talarico', 'tx-austin-prop-a': 'YES', 'tx-austin-prop-b': 'YES', 'tx-austin-prop-c': 'YES' });
    {
      // Every URL in the file is untrusted (the Worker builds it from county feeds): a slice with a javascript: url makes
      // the file unreadable, and should one reach a link anyway, ext() shows it as text, never as an href.
      const bad = JSON.parse(JSON.stringify(tx));
      bad.items['tx-austin-prop-a'].slices[1].url = 'javascript:alert(1)';
      const sneaky = op.resultsHTML(st.S.ballot.byId.get('tx-austin-prop-a'), bad.items['tx-austin-prop-a']);
      check('results: a javascript: url in a slice makes the file unreadable, and never renders as a link', !rm.readable(bad, 'TX') && !/href="javascript:/i.test(sneaky) && /Williamson County results/.test(txt(sneaky)) && common.ext('javascript:alert(1)', 'x') === 'x' && common.ext('https://a.b/', 'x').includes('href="https://a.b/"'), sneaky.slice(0, 200));
    }
    check('results column: counting, the leader and share, the status word, your pick', col('tx-us-house-37') === 'Casar 71% counting Your pick: Peña', col('tx-us-house-37'));
    check('results column: complete is "unofficial", and "won" never shows in a row', col('tx-house-49') === 'Garibay 60% unofficial Your pick' && !st.S.ballot.items.some((it) => /\bwon\b/i.test(col(it.id))), col('tx-house-49'));
    check('results column: nothing posted says so in one line, no pick stacked under it', col('tx-sboe-5') === 'Not posted yet', col('tx-sboe-5'));
    check('results column: link_only and unmatched are the office’s page, named for it, with no pick under it', col('tx-us-senate') === 'Texas results' && col('tx-aisd-at-large-9') === 'Travis County results' && led.resColOf(st.S.ballot.byId.get('tx-aisd-at-large-9')).url === rm.R.file.items['tx-aisd-at-large-9'].url, col('tx-aisd-at-large-9'));
    {
      // The link is a real link beside the row's button (never inside it), https only.
      const rh = led.rowHTML(st.S.ballot.byId.get('tx-aisd-at-large-9'));
      const btn = rh.slice(rh.indexOf('<button class="row-hd"'), rh.indexOf('</button>', rh.indexOf('<button class="row-hd"')));
      check('results row: a link column is an <a> to the office after the row’s button, not inside it', /class="row[^"]* has-go"/.test(rh) && /<\/button><a class="vd-go" href="https:\/\/results\.enr\.clarityelections\.com\/TX\/Travis\/127500\/" target="_blank" rel="noopener"/.test(rh) && !/<a /.test(btn), rh.slice(0, 300));
    }
    check('results column: a measure once complete says Passed over the share and "unofficial"', col('tx-austin-prop-b') === 'Passed Yes 64% · unofficial Your pick: Yes', col('tx-austin-prop-b'));
    check('results column: a measure behind shows the side ahead', col('tx-austin-prop-c') === 'No 59% counting Your pick: Yes', col('tx-austin-prop-c'));
    check('results column: a race across counties names the county whose count it shows, never a sum, never "unofficial" while a slice counts', col('tx-austin-prop-a') === 'Yes 56% counting Travis votes only Your pick' && col('tx-acc-trustee-1') === 'Walker 56% counting Travis votes only', `${col('tx-austin-prop-a')} | ${col('tx-acc-trustee-1')}`);
    check('results column: a tie names both', col('tx-senate-21') === 'Tied: Dahlberg, Zaffirini counting Your pick: Zaffirini', col('tx-senate-21'));
    check('results column: an item the file doesn’t hold is the office’s page once the polls close, never the sources’ tally', col('tx-3rd-coa-chief') === 'Travis County results' && led.resColOf(st.S.ballot.byId.get('tx-3rd-coa-chief')).kind === 'link' && !/vd (agree|split|done)/.test(led.rowHTML(st.S.ballot.byId.get('tx-3rd-coa-chief'))));
    const ob = (id) => txt(op.resultsHTML(st.S.ballot.byId.get(id), rm.R.file.items[id]));
    check('results open row: counting says "is ahead so far", the table ticks your pick, the office’s time and words, its link', /^Counting\. Casar is ahead so far\./.test(ob('tx-us-house-37')) && /Peña .*Your pick/.test(ob('tx-us-house-37')) && /Travis County last posted 9:35 PM CT\. “128 of 186 vote centers reporting\.” Travis County results/.test(ob('tx-us-house-37')) && !/\bwon\b/.test(ob('tx-us-house-37')), ob('tx-us-house-37'));
    {
      // Kevin, Nov 21 ("51 yes"): once an office's certification date has passed and its page still never says
      // official or complete (Dallas and Bexar finished but kept "Unofficial Results"; NYC's page is election night's),
      // a race reads as its last posted count: no "counting" weeks on, no winner, and the office's own mark still wins.
      const keepF = rm.R.file;
      const dated = JSON.parse(JSON.stringify(keepF));
      // Williamson's date set late on purpose: with none in the file, the guide's own sure date (Nov 14) would stand in.
      dated.sources = dated.sources.map((x) => (x.id === 'travis-tx' ? { ...x, certify_by: '2026-11-17' } : x.id === 'williamson-tx' ? { ...x, certify_by: '2026-12-31' } : x));
      rm.R.file = dated;
      const before = col('tx-us-house-37');
      at('?today=2026-11-17&now=12:00');
      const onTheDay = col('tx-us-house-37');
      at('?today=2026-11-21&now=12:00');
      const v = rm.resultOf(st.S.ballot.byId.get('tx-us-house-37'));
      const obp = txt(op.resultsHTML(st.S.ballot.byId.get('tx-us-house-37'), v));
      check('results, past certification: a counting race reads "last posted count" in the column, the open row says why and names no winner; before or on the date it is still counting',
        before === 'Casar 71% counting Your pick: Peña' && onTheDay === before && v.status === 'posted' && col('tx-us-house-37') === 'Casar 71% last posted count Your pick: Peña'
        && /^Last posted count\. Casar is ahead in it\. The certification date has passed, and this guide hasn’t seen the office mark this count official\./.test(obp) && !/\bwon\b|Official\./.test(obp), `${col('tx-us-house-37')} | ${obp.slice(0, 200)}`);
      check('results, past certification: the office’s own complete or official mark still wins', col('tx-house-49') === 'Garibay 60% unofficial Your pick' && rm.resultOf(st.S.ballot.byId.get('tx-house-49')).status === 'complete', col('tx-house-49'));
      check('results, past certification: a measure reads "in it", never "passed"', /^No 59% last posted count/.test(col('tx-austin-prop-c')) && /is ahead in it\./.test(txt(op.resultsHTML(st.S.ballot.byId.get('tx-austin-prop-c'), rm.resultOf(st.S.ballot.byId.get('tx-austin-prop-c'))))) , col('tx-austin-prop-c'));
      // A race across counties, as the fetcher writes it: an office's races share its status, so Travis finished is a
      // Travis office marked complete (review, Nov 21: a county that finished must never hold the race back).
      const accOpen = () => txt(op.resultsHTML(st.S.ballot.byId.get('tx-acc-trustee-1'), rm.resultOf(st.S.ballot.byId.get('tx-acc-trustee-1'))));
      const travisDone = (x) => (x.id === 'travis-tx' ? { ...x, status: 'complete' } : x);
      rm.R.file = { ...dated, sources: dated.sources.map(travisDone) };
      const accOne = col('tx-acc-trustee-1'), accOneOpen = accOpen();
      rm.R.file = { ...dated, sources: dated.sources.map((x) => travisDone(x.id === 'williamson-tx' ? { ...x, certify_by: '2026-11-17' } : x)) };
      const accBoth = col('tx-acc-trustee-1'), accBothOpen = accOpen();
      rm.R.file = dated;
      check('results, past certification: a race across counties stays counting while one county’s date hasn’t passed; once it has, the race settles though the other county already finished, and each slice keeps its own word',
        accOne === 'Walker 56% counting Travis votes only' && /Williamson County: [^.]*\(counting\)/.test(accOneOpen)
        && accBoth === 'Walker 56% last posted count Travis votes only' && /Travis County: [^.]*\(unofficial\)/.test(accBothOpen) && /Williamson County: [^.]*\(last posted count\)/.test(accBothOpen)
        && /^Last posted count\. In Travis County’s count, Walker is ahead\. The certification dates have passed, and this guide hasn’t seen the offices mark these counts official\./.test(accBothOpen),
        `${accOne} | ${accBoth} | ${accBothOpen.slice(0, 300)}`);
      // Kevin, Dec 11 ("61 yes"): a race reaching a county this guide never reads (Hays for Austin's Prop A) settles once
      // every county we read is past its date, as the count from the counties we read; a missing county we do read
      // (nothing posted for the race) still keeps it counting.
      const pa = st.S.ballot.byId.get('tx-austin-prop-a');
      const paOpen = () => txt(op.resultsHTML(pa, rm.resultOf(pa)));
      const paOne = col('tx-austin-prop-a');
      rm.R.file = { ...dated, sources: dated.sources.map((x) => (x.id === 'williamson-tx' ? { ...x, certify_by: '2026-11-17' } : x)) };
      const paBoth = col('tx-austin-prop-a'), paBothOpen = paOpen(), paV = rm.resultOf(pa);
      // Williamson read but with nothing for the race: it holds the race back while its office could still post, and
      // not once its date has passed (nothing more is coming from it).
      const noWilco = (f) => { const x = JSON.parse(JSON.stringify(f)); x.items['tx-austin-prop-a'].slices = x.items['tx-austin-prop-a'].slices.filter((s) => s.county !== 'Williamson'); x.items['tx-austin-prop-a'].missing = ['Hays', 'Williamson']; return x; };
      rm.R.file = noWilco(dated);
      const paWilcoOut = col('tx-austin-prop-a');
      rm.R.file = noWilco({ ...dated, sources: dated.sources.map((x) => (x.id === 'williamson-tx' ? { ...x, certify_by: '2026-11-17' } : x)) });
      const paWilcoDone = col('tx-austin-prop-a');
      // Every county we hold marked its count complete, but neither date has passed: it keeps counting (review, PR #159).
      const early = JSON.parse(JSON.stringify(dated));
      early.sources = early.sources.map((x) => (x.id === 'travis-tx' || x.id === 'williamson-tx' ? { ...x, certify_by: '2026-12-31' } : x));
      early.items['tx-austin-prop-a'].slices.forEach((s) => { s.status = 'complete'; });
      rm.R.file = early;
      const paEarly = col('tx-austin-prop-a');
      rm.R.file = dated;
      check('results, past certification: a race reaching a county we never read settles once every county we read is past its date, and says it is those counties’ count; a missing county whose office could still post keeps it counting',
        paOne === 'Yes 56% counting Travis votes only Your pick' && paV.status === 'posted' && rm.partOnly(paV) && paBoth === 'Yes 56% last posted count Travis votes only Your pick'
        && /^Last posted count\. In Travis County’s count, yes is ahead\. This is the count from the counties this guide has for this race, and their certification dates have passed\. The rest of the race isn’t in this guide’s results\./.test(paBothOpen)
        && /Hays County: not in this guide’s results/.test(paBothOpen) && !/\bpassed\.|It passed|Official\./.test(paBothOpen.replace('dates have passed.', ''))
        && paWilcoOut === 'Yes 56% counting Travis votes only Your pick' && paWilcoDone === 'Yes 56% last posted count Travis votes only Your pick' && paEarly === 'Yes 56% counting Travis votes only Your pick',
        `${paOne} | ${paBoth} | ${paWilcoOut} | ${paWilcoDone} | ${paEarly} | ${paBothOpen.slice(0, 300)}`);
      check('results, past certification: the figure never says more than its weakest race (links and counts still out keep it "Counting")', rm.figure().word === 'Counting', rm.figure().word);
      // An office we can't reach: its numbers are our last read, not its last post, so it is never a last posted count.
      // Before its date it stays counting; past it (Dec 13: Florida's state file, NYC's old site), the race is a link to
      // the office's own page, and the office's line says where the official results are.
      rm.R.file = { ...dated, sources: dated.sources.map((x) => (x.id === 'travis-tx' ? { ...x, failing_since: '2026-11-10T00:00:00Z' } : x)) };
      at('?today=2026-11-16&now=12:00');
      const darkBefore = col('tx-us-house-37');
      at('?today=2026-11-21&now=12:00');
      const darkAfter = led.resColOf(st.S.ballot.byId.get('tx-us-house-37'));
      const darkLine = rm.ballotSources().some((x) => x.id === 'travis-tx') || /Couldn’t reach/.test(views.planstrip.planHTML() + views.ledger.menuHTML('toc')) ? 'still named' : '';
      check('results, past certification: never a last posted count for an office we can’t reach; counting before its date, its own page past it',
        darkBefore === 'Casar 71% counting Your pick: Peña' && darkAfter.kind === 'link' && darkAfter.main === 'Travis County results' && /^https:\/\//.test(darkAfter.url)
        && rm.resultOf(st.S.ballot.byId.get('tx-us-house-37')).status === 'link_only' && darkLine === '',
        `${darkBefore} | ${JSON.stringify(darkAfter)} | ${darkLine}`);
      {
        // An office the file gives no date (Georgia's file, last built Nov 20, carries none): the guide's own sure date stands in
        // (Dec 13: Atlanta's Fulton races said "counting" a month after Fulton certified on Nov 9).
        const keepB = st.S.ballot, keepBS = st.S.b, keepSt = rm.R.st, keepFile = rm.R.file;
        const atl = open('GA', ['atlanta-ga']);
        const race = atl.items.find((x) => x.kind === 'contest' && x.candidates.length >= 2 && !bl.isMultiJudge(x) && !bl.isRCV(x) && !bl.isMultiSeat(x));
        const [a, z] = race.candidates;
        rm.resetResults('GA');
        rm.R.file = { state: 'GA', election: '2026-11-03', generated: '2026-11-10T00:00:00Z', sources: [{ id: 'fulton-ga', name: 'Fulton County', status: 'counting', certify_by: null, failing_since: null, updated: null, fetched: null, reporting: null, labels: [] }],
          items: { [race.id]: { source: 'fulton-ga', status: 'counting', reporting: null, updated: null, url: 'https://www.fultonelections.com', final: null, candidates: [{ name: a.name, votes: 60, pct: 60 }, { name: z.name, votes: 40, pct: 40 }], total_votes: 100 } } };
        at('?today=2026-11-09&now=12:00');
        const onDate = rm.resultOf(race)?.status;
        at('?today=2026-11-10&now=12:00');
        const after = rm.resultOf(race)?.status;
        const guide = atl.howto.results.sources.find((x) => x.id === 'fulton-ga');
        check('results, past certification: with no date in the file, the guide’s own sure date for the office settles it (Fulton, Nov 9)', guide?.official_by === '2026-11-09' && guide.official_by_sure && onDate === 'counting' && after === 'posted', `${onDate} | ${after} | ${JSON.stringify(guide)}`);
        st.S.ballot = keepB; st.S.b = keepBS; rm.R.st = keepSt; rm.R.file = keepFile;
        at('?today=2026-11-21&now=12:00');
      }
      // A file can't claim the page's own word.
      check('results, past certification: "posted" is the page’s word, never a file’s', !rm.readable({ ...tx, items: { x: { ...tx.items['tx-us-house-37'], status: 'posted' } } }, 'TX'));
      // The strip's head (Dec 13, decision 2026-12-11-results-strip-head): past every sure date on the ballot it says
      // counting is over, and that the dates passed, never "official" on a date alone; only when every race on the
      // ballot has a count its office marked official does it say these are the official results.
      const stripOf = () => { const p = views.planstrip.planHTML(); return `${txt((p.match(/<p class="plan-h"[^>]*>[\s\S]*?<\/p>/) || [''])[0])} | ${txt((p.match(/<p class="plan-sub">[\s\S]*?<\/p>/) || [''])[0])}`; };
      // Both counties' offices past their dates, as the live file has them; the fixture's links and its one race with
      // nothing posted stay as they are.
      const bothDated = { ...dated, sources: dated.sources.map((x) => (x.id === 'williamson-tx' ? { ...x, certify_by: '2026-11-17' } : x)) };
      rm.R.file = bothDated;
      at('?today=2026-12-07&now=12:00');
      const onTexasDate = stripOf(), wordOnDate = rm.figure(null).word;
      at('?today=2026-12-08&now=12:00');
      const pastAll = stripOf(), fig = rm.figure(null);
      // An office we can't reach keeps a count open: the summary says Counting, and the strip says so with it.
      rm.R.file = { ...bothDated, sources: bothDated.sources.map((x) => (x.id === 'travis-tx' ? { ...x, failing_since: '2026-11-20T00:00:00Z' } : x)) };
      const unreachable = stripOf(), unreachableWord = rm.figure(null).word;
      check('strip, counting over: past every date the summary under it says "Last posted counts", links and races with nothing posted included, never "Counting"; an office we can’t reach keeps both counting',
        wordOnDate === 'Counting' && fig.word === 'Last posted counts' && fig.links > 0 && /Races with no count here are on the offices’ own pages\.$/.test(fig.explain)
        && unreachableWord === 'Counting' && unreachable === 'Results are still coming in. | Counting can take days, especially for mail ballots.',
        `${wordOnDate} | ${fig.word}: ${fig.explain} | ${unreachableWord} ${unreachable}`);
      const allOfficial = JSON.parse(JSON.stringify(dated));
      allOfficial.sources = allOfficial.sources.map((x) => ({ ...x, status: 'official' }));
      for (const x of bl.pageWalk()) if (!x.question && !x.folded) allOfficial.items[x.key] = { source: 'travis-tx', status: 'official', reporting: null, updated: null, url: 'https://example.org/', final: null, measure: { yes: 2, no: 1 } };
      rm.R.file = allOfficial;
      const official = stripOf(), officialWord = rm.figure(null).word;
      at('?today=2026-11-20&now=12:00');
      const officialEarly = stripOf();
      // Every race settled as its office's last posted count before the guide's own Texas date (Dec 7): the summary says
      // "Last posted counts", so the strip says counting is over with it.
      const allPosted = JSON.parse(JSON.stringify(allOfficial));
      allPosted.sources = dated.sources.map((x) => ({ ...x, certify_by: '2026-11-17' }));
      for (const r of Object.values(allPosted.items)) if (r.source === 'travis-tx') r.status = 'counting';
      rm.R.file = allPosted;
      at('?today=2026-11-21&now=12:00');
      const postedEarly = stripOf(), postedWord = rm.figure(null).word;
      rm.R.file = dated;
      check('strip, counting over: on Texas’s Dec 7 date still coming in; past it "Counting is over." and the dates passed, never "official"; every race official says so, and every race a last posted count says counting is over, even before the guide’s dates',
        onTexasDate === 'Results are still coming in. | Counting can take days, especially for mail ballots.'
        && pastAll === 'Counting is over. | Each election office’s date to make its results official has passed.' && !/official\.|final/i.test(pastAll.split('|')[0])
        && officialWord === 'Official' && official === 'Counting is over. | These are the official results.' && officialEarly === official
        && postedWord === 'Last posted counts' && postedEarly === pastAll,
        `${onTexasDate} || ${pastAll} || ${officialWord} ${official} || ${officialEarly} || ${postedWord} ${postedEarly}`);
      rm.R.file = keepF;
      at('?today=2026-11-03&now=21:42');
    }
    check('results open row: "won" only with the file’s final', /^Unofficial\. Garibay won\./.test(ob('tx-house-49')) && /^Unofficial\. It passed\./.test(ob('tx-austin-prop-b')), ob('tx-house-49'));
    check('results open row: a race across counties: one county’s count, each slice with its own time, the county we don’t hold named', /^Counting\. In Travis County’s count, yes is ahead so far\./.test(ob('tx-austin-prop-a')) && /Travis County: Yes 56% \(counting\), last posted 9:35 PM CT/.test(ob('tx-austin-prop-a')) && /Williamson County: Yes 40%/.test(ob('tx-austin-prop-a')) && /Hays County: not in this guide’s results/.test(ob('tx-austin-prop-a')) && !/100,000|59,000/.test(ob('tx-austin-prop-a')), ob('tx-austin-prop-a'));
    check('results open row: unmatched says why in plain words, then the office’s page', /^Travis County lists this race under another name, so we link to its count instead\. Travis County results/.test(ob('tx-aisd-at-large-9')), ob('tx-aisd-at-large-9'));
    {
      // The office's own note on a race (a feed cut off at an earlier update) shows as written; nothing posted gives the
      // office's expected time.
      const it37 = st.S.ballot.byId.get('tx-us-house-37');
      const noted = txt(op.resultsHTML(it37, { ...rm.R.file.items['tx-us-house-37'], note: 'The Texas Secretary of State’s page was cut off at its latest update, so these numbers are from its 10:00 PM update.' }));
      const wait = txt(op.resultsHTML(st.S.ballot.byId.get('tx-sboe-5'), rm.R.file.items['tx-sboe-5']));
      const wl = (st.S.ballot.howto.results.sources.find((x) => x.id === rm.R.file.items['tx-sboe-5'].source) || {}).wait_line || '';
      check('results open row: the office’s note shows as written; nothing posted gives when the office says it posts', /were cut off|was cut off at its latest update, so these numbers are from its 10:00 PM update\./.test(noted) && /^Not posted yet\./.test(wait) && (!wl || wait.includes(wl)), `${noted.slice(0, 80)} | ${wait.slice(0, 120)}`);
    }
    const html37 = op.resultsHTML(st.S.ballot.byId.get('tx-us-house-37'), rm.R.file.items['tx-us-house-37']);
    check('results open row: AP’s race calls under federal and statewide races, its race page where checked, never on a measure', html37.includes('href="https://apnews.com/projects/elections-2026/texas-us-house-results/"') && op.resultsHTML(st.S.ballot.byId.get('tx-us-senate'), rm.R.file.items['tx-us-senate']).includes('texas-us-senate-results/') && !/apnews/.test(op.resultsHTML(st.S.ballot.byId.get('tx-austin-prop-b'), rm.R.file.items['tx-austin-prop-b'])));
    st.S.ui.row = 'tx-us-house-37';
    const openRow = op.openHTML(st.S.ballot.byId.get('tx-us-house-37'));
    const openPending = op.openHTML(st.S.ballot.byId.get('tx-sboe-5'));
    check('results open row: "Endorsement sources" folded once the race has numbers, open while it has none', /data-k="es-tx-us-house-37" aria-expanded="false"/.test(openRow) && !/class="rs-was"/.test(openRow) && /data-k="es-tx-sboe-5" aria-expanded="true"/.test(openPending) && /class="rs-was"/.test(openPending));
    st.S.ui.row = null;
    const f = rm.figure();
    // Kevin, Nov 5: "ahead behind and not compared are confusing af". The headline speaks about the pick: winning, losing,
    // can't tell yet (numbers in, no honest answer: here a tie and Austin's Prop A, whose counties lean different ways),
    // not posted here (nothing yet, or the office's own site).
    check('results figure: your picks counted in plain words (won, losing, can’t tell yet, not posted here), the other races apart', f.sel && f.sel.kind === 'mine' && rm.countLine(f) === 'Your 9 picks: 2 won · 3 losing · 2 can’t tell yet · 2 not posted here' && f.others > 0, `${rm.countLine(f)}`);
    check('results figure: Counting; why some can’t be told, one line each (a tie, counties leaning different ways); the open row still says the race crosses county lines', f.word === 'Counting' && f.notes.includes('A tie at the top: we can’t tell yet.') && f.notes.includes('Races across county lines: we can’t tell while the counties’ counts lean different ways.') && /This race crosses county lines/.test(txt(op.resultsHTML(st.S.ballot.byId.get('tx-austin-prop-a'), rm.R.file.items['tx-austin-prop-a']))), f.notes.join(' | '));
    {
      // A race across counties (Nov 5: every Austin prop read "not compared" while it was passing): compared by which way
      // every county count we hold leans, the race's main county among them; never won or lost.
      const keepF = rm.R.file;
      const pa = st.S.ballot.byId.get('tx-austin-prop-a'), acc = st.S.ballot.byId.get('tx-acc-trustee-1');
      const cmp = (it, names) => rm.compareNames(it, rm.resultOf(it), names);
      const W = 'Dana Walker', G = 'Gloria Gonzales-Dholakia';
      const differ = [cmp(pa, ['YES']), cmp(pa, ['NO']), cmp(acc, [W]), cmp(acc, [G])].join(' ');
      const f2 = JSON.parse(JSON.stringify(keepF));
      f2.items['tx-austin-prop-a'].slices[1].measure = { yes: 1800, no: 1200, yes_pct: 60 };
      f2.items['tx-acc-trustee-1'].slices[1].candidates = [{ name: W, votes: 3000, pct: 60 }, { name: G, votes: 2000, pct: 40 }];
      rm.R.file = f2;
      const agree = [cmp(pa, ['YES']), cmp(pa, ['NO']), cmp(acc, [W]), cmp(acc, [G])].join(' ');
      // Every county complete and agreeing is still a lean, never "won": a county's count is never the race's final.
      f2.items['tx-acc-trustee-1'].slices.forEach((s) => { s.status = 'complete'; });
      const done = cmp(acc, [W]);
      // The main county (the Worker's own source) without numbers: a smaller county never speaks for the race.
      f2.items['tx-austin-prop-a'].slices[0] = { ...f2.items['tx-austin-prop-a'].slices[0], status: 'pending', measure: { yes: 0, no: 0, yes_pct: 0 } };
      const noMain = cmp(pa, ['YES']);
      // The card says why in that race's own words: waiting on the main county, never "lean different ways" (PR #144
      // review: one reason for every cross-county "can't tell" put that line on ballots where it was false).
      const mainNotes = rm.figure().notes;
      // A county's count without a bar of its own keeps the race's: both counties under a 60% bar is losing for Yes.
      const f3 = JSON.parse(JSON.stringify(keepF));
      f3.items['tx-austin-prop-a'].measure.threshold = 60;
      f3.items['tx-austin-prop-a'].slices[1].measure = { yes: 1700, no: 1300, yes_pct: 56.67 };
      rm.R.file = f3;
      const bar60 = cmp(pa, ['YES']);
      rm.R.file = keepF;
      check('results: a race across counties: "can’t tell" while its counties lean different ways; winning or losing once every county count we hold agrees; never won; never without its main county', differ === 'nc nc nc nc' && agree === 'ahead behind ahead behind' && done === 'ahead' && noMain === 'nc', `${differ} | ${agree} | ${done} | ${noMain}`);
      check('results: a race across counties without its main county says that, not "lean different ways"; a county keeps the race’s bar to pass', mainNotes.includes('Races across county lines: we can’t tell until the biggest county in the race posts here.') && !mainNotes.some((n) => /lean different ways/.test(n)) && bar60 === 'behind', `${mainNotes.join(' | ')} | ${bar60}`);
      // Gate review, PR #144 round 1: only where the counties we hold carry the race. A district held as Travis's slice
      // with "other counties" missing (Senate 21, SBOE 5, the 37th), or ACC with Hays, Bastrop and "other counties"
      // missing, is part of a count: can't tell, and the card says so. A city's own race missing a corner of the city
      // ("other counties" for Austin's council 5) still compares, as do Austin's props with Hays missing (above).
      const one = (id, missing) => {
        const x = keepF.items[id];
        return { ...x, slices: [{ source: x.source, county: 'Travis', status: x.status, reporting: x.reporting, updated: x.updated, url: x.url, total_votes: x.total_votes, candidates: x.candidates }], missing };
      };
      const f4 = JSON.parse(JSON.stringify(f2));
      f4.items['tx-us-house-37'] = one('tx-us-house-37', ['other counties']);
      f4.items['tx-austin-council-5'] = one('tx-austin-council-5', ['other counties']);
      f4.items['tx-acc-trustee-1'].missing = ['Hays', 'Bastrop', 'other counties'];
      rm.R.file = f4;
      const h37 = st.S.ballot.byId.get('tx-us-house-37'), c5 = st.S.ballot.byId.get('tx-austin-council-5');
      const part = [cmp(h37, ['Greg Casar']), cmp(h37, ['Lauren B. Peña']), cmp(acc, [W])].join(' ');
      const city = [cmp(c5, ['Liz Brink']), cmp(c5, ['Ryan Alter'])].join(' ');
      const partNotes = rm.figure().notes;
      // A county whose own count can't lean, tied at the top or right at the bar, is said as that, never as leaning apart.
      const f5 = JSON.parse(JSON.stringify(keepF));
      f5.items['tx-austin-prop-a'].slices[1].measure = { yes: 1500, no: 1500, yes_pct: 50 };
      f5.items['tx-acc-trustee-1'].slices[1].candidates = [{ name: W, votes: 2500, pct: 50 }, { name: G, votes: 2500, pct: 50 }];
      rm.R.file = f5;
      const evenNotes = rm.figure().notes;
      const even = [cmp(pa, ['YES']), cmp(acc, [W])].join(' ');
      rm.R.file = keepF;
      check('results: a district held as one county with "other counties" missing, or ACC missing Hays and Bastrop, can’t be told and says it’s part of a count; a city’s own race missing a corner still compares', part === 'nc nc nc' && city === 'ahead behind' && partNotes.includes('Races where we have only some counties’ counts: we can’t tell from part of a race.') && !partNotes.some((n) => /lean different ways/.test(n)), `${part} | ${city} | ${partNotes.join(' | ')}`);
      check('results: a county tied or right at the bar is said as a tie or the bar, never as counties leaning different ways', even === 'nc nc' && evenNotes.includes('A tie at the top: we can’t tell yet.') && evenNotes.includes('A measure right at its bar to pass: we can’t tell yet.') && !evenNotes.some((n) => /lean different ways/.test(n)), `${even} | ${evenNotes.join(' | ')}`);
    }
    const fh = fig.figureHTML();
    check('results card: status word and one sentence, "Compare with" with Your picks chosen first, the count as headline, the key above the dots, no offices or times', /Offices are still counting\. Numbers may change\./.test(txt(fh)) && /<p class="cmp-l" id="cmp-l">Compare with<\/p>/.test(fh) && /data-act="cmp" data-k="mine" aria-pressed="true"/.test(fh) && fh.indexOf('data-k="mine"') < fh.indexOf('data-k="papers"') && fh.indexOf('vz-head') < fh.indexOf('vz-key') && fh.indexOf('vz-key') < fh.indexOf('vz-fig') && /class="d up"/.test(fh) && /class="d down"/.test(fh) && /class="d wq"/.test(fh) && /class="d wp"/.test(fh) && !/We checked|updated|posted \d|Where these numbers come from/.test(txt(fh)) && /data-act="goto" data-q="/.test(fh) && !/cmp-take/.test(fh), txt(fh).slice(0, 300));
    {
      // The key names only the marks this ballot has, in words about the pick: "Won" alone when nothing is still winning.
      const key = txt(fh.match(/<p class="vz-key">[\s\S]*?<\/p>/)?.[0] || '');
      check('results card: the key is the marks on this ballot in plain words, never "ahead", "behind" or "not compared"', key === 'Won Losing Can’t tell yet Not posted here You didn’t pick' && !/ahead|behind|compared/i.test(txt(fh)), key);
    }
    {
      // Compare with a group (DESIGN-OVERNIGHT-2 section 1): never changes your picks; counts the races its sources agree
      // on by the fill rule (GROUP_RULE, one constant); no "Make these my picks" while you have picks; tapping it again
      // clears it.
      const before = JSON.stringify(st.S.b.picks);
      const key = ['papers', 'progressive', 'conservative', 'unions'].find((k) => rm.figure({ kind: 'group', key: k }).picks > 0);
      st.S.ui.cmp = key;
      const fg = rm.figure(), hg = fig.figureHTML();
      check('results card: a group chosen counts the races its sources agree on, changes no pick, and offers no overwrite while you have picks', rm.GROUP_RULE === 'agree' && !!key && fg.sel.kind === 'group' && /^Picks from [a-z ]+ in \d+ races?: /.test(rm.countLine(fg)) && JSON.stringify(st.S.b.picks) === before && new RegExp(`data-k="${key}" aria-pressed="true"`).test(hg) && /data-k="mine" aria-pressed="false"/.test(hg) && !/cmp-take/.test(hg), `${key} | ${rm.countLine(fg)}`);
      // lensNames by the fill rule: a race the group splits on is 'split', never compared.
      const anySplit = st.S.ballot.items.some((it) => rm.lensNames(it, { kind: 'group', key }) === 'split');
      check('results card: a race a group splits on is listed as split, never compared', !anySplit || (rm.figure().splits > 0 && /Their picks differ in \d+ more races?\./.test(rm.splitLine(rm.figure()))), String(rm.figure().splits));
      st.S.ui.cmp = null;
      check('results card: nothing chosen is "where races stand", with your picks still there to choose', rm.cmpSel() === null && /class="vz vz-stand"/.test(fig.figureHTML()) && /data-k="mine" aria-pressed="false"/.test(fig.figureHTML()) && !/cmp-own/.test(fig.figureHTML()));
      st.S.ui.cmp = undefined;
    }
    {
      // Codex: a source that's down keeps its numbers on the page, so its last good read still counts in "We checked".
      const down = tx.sources.map((x) => (/williamson/i.test(x.id) ? { ...x, failing_since: '2026-11-04T03:50:00Z' } : x));
      check('results: "We checked" stays at the oldest read even when that office is down now', rm.checkedAt(down.filter((x) => ['travis-tx', 'williamson-tx'].includes(x.id) || /travis|williamson/i.test(x.id))) === rm.checkedAt(tx.sources.filter((x) => /travis|williamson/i.test(x.id))), rm.checkedAt(down));
    }
    st.S.b.picks = {};
    {
      // No picks: Your picks isn't offered, "Or make your own picks" is; a group chosen offers "Make these my picks".
      st.S.ui.cmp = undefined;
      const h0 = fig.figureHTML();
      const key = ['papers', 'progressive', 'conservative', 'unions'].find((k) => rm.figure({ kind: 'group', key: k }).picks > 0);
      st.S.ui.cmp = key;
      const h1 = fig.figureHTML();
      check('results card, no picks: no "Your picks" chip, "Or make your own picks" opens the Edit sheet; a group chosen offers "Make these my picks"', !/data-k="mine"/.test(h0) && /data-act="picks" data-fk="cmp-own">Or make your own picks/.test(h0) && /data-act="cmp-take"[^>]*>Make these my picks/.test(h1) && /Fills (these \d+ races|\d+ of these \d+ races|this race)\. You can undo it\./.test(h1), txt(h1).slice(0, 200));
      // A party: its candidates in partisan races, never a pick of yours.
      const party = ((await load('/src/model/lens.ts')).partiesOnBallot(st.S.ballot)[0] || {}).party;
      st.S.ui.cmp = party ? `party:${party}` : undefined;
      check('results card: a party chosen compares its candidates and changes nothing', !party || (rm.cmpSel().kind === 'party' && (rm.figure().picks === 0 || new RegExp(`^${party} Party candidates in \\d+ races?: `).test(rm.countLine(rm.figure()))) && Object.keys(st.S.b.picks).length === 0), party ? rm.countLine(rm.figure()) : 'no party');
      st.S.ui.cmp = undefined;
    }
    const f0 = rm.figure();
    {
      // No picks (a friend's city): where races stand, as a list grouped like the ballot, in place of the dots.
      const h0 = fig.figureHTML(), t0 = txt(h0);
      check('results figure: no picks: no gold, no dots, a list of where races stand grouped like the ballot, each line the row’s own words', f0.picks === 0 && rm.countLine(f0) === '' && /class="vz vz-stand"/.test(h0) && !/class="d /.test(h0) && /<div class="st-sec" data-sec="federal">/.test(h0) && /U\.S\. Representative District 37 Casar 71% counting/.test(t0) && /<a href="https:[^"]+" target="_blank" rel="noopener" class="st-go">/.test(h0) && /data-act="goto" data-id="tx-us-house-37"/.test(h0), t0.slice(0, 400));
      check('results figure: no picks: a long section lists its first three, then jumps to the rest', (() => { const secs = f0.rows.filter((r) => r.dots.length > 3); return !secs.length || secs.every((r) => new RegExp(`data-fk="st-more-${r.sec}">${r.dots.length - 3} more race`).test(h0)); })());
    }
    check('results: a source that’s down says so and when its numbers are from', rm.sourceLines(tx.sources).includes('Couldn’t reach Harris County. Showing its 9:12 PM CT numbers.'), rm.sourceLines(tx.sources).join(' | '));
    check('results: a link-only source whose read failed isn’t "couldn’t reach" (its rows are links), and a source’s banner words are quoted', rm.sourceLines([{ id: 'b', name: 'Bexar County', url: 'https://x.y/', updated: null, status: 'link_only', reporting: null, fetched: null, failing_since: '2026-11-04T01:35:00Z' }]).length === 0 && !rm.sourceDown({ status: 'link_only', failing_since: 'x' }) && rm.sourceLines([{ id: 'd', name: 'Dallas County', url: 'https://x.y/', updated: '2026-11-04T00:50:31Z', status: 'counting', reporting: null, fetched: '2026-11-04T01:51:00Z', labels: ['Early Voting Totals Only'] }])[0] === 'Dallas County last posted 6:50 PM CT. “Early Voting Totals Only.”', rm.sourceLines([{ id: 'd', name: 'Dallas County', url: 'https://x.y/', updated: '2026-11-04T00:50:31Z', status: 'counting', reporting: null, fetched: '2026-11-04T01:51:00Z', labels: ['Early Voting Totals Only'] }]).join('|'));
    check('results: the strip’s freshness line: one time, the oldest read among the sources, never a newer one, and Refresh', /We checked 9:41 PM CT\. Refresh/.test(txt(views.planstrip.planHTML())), txt(views.planstrip.freshHTML()));
    {
      // The bar's results line and the results-first menu (overnight).
      const fi = rm.footInfo();
      const bar = txt(led.footResHTML());
      const fhtml = led.footResHTML();
      check('results bar: one line: the status word, the voter’s county office with its own progress words (filler dropped), its own update time, a Refresh icon; the line opens the menu at its sources', fi.kind === 'res' && fi.word === 'Counting' && fi.who === 'Travis' && fi.prog === '128 of 186 vote centers' && fi.progShort === '128 of 186' && /^9:35 PM( CT)?$/.test(fi.at) && /<button class="fr-line" data-act="res-src" data-fk="bar-res"/.test(fhtml) && /<button class="fr-rf" data-act="results-refresh" data-fk="bar-refresh" aria-label="Refresh results">/.test(fhtml) && /^Counting · Travis 128 of 186 vote centers/.test(bar) && /· last posted 9:35 PM( CT)?$/.test(bar), bar);
      check('results bar: progress words lose only their filler, never become a number the office didn’t print', rm.shortProgress('Polling Locations Reporting: 27%') === '27% of polling places' && rm.shortProgress('Polling Locations Reporting: 27%', true) === '27% of polling places' && rm.shortProgress('128 of 186 Vote Centers Reporting') === '128 of 186 vote centers' && rm.shortProgress('0/201 Vote Centers Reporting') === '0 of 201 vote centers' && rm.shortProgress('144 of 144 precincts counted') === '144 of 144 precincts counted' && rm.shortProgress('744 of 806 precincts reporting', true) === '744 of 806' && rm.shortProgress('Total Ballots Counted: 118,836') === 'Total Ballots Counted: 118,836', rm.shortProgress('0/201 Vote Centers Reporting'));
      const menu = led.menuHTML('toc'), mt = txt(menu);
      check('results menu: results first: the word, when we checked, Refresh, each source’s words and time, the offices’ pages, each section’s posted count; no Next up or Quick picks', /^Counting We checked 9:41 PM CT Refresh Federal offices Numbers for 1 of 2/.test(mt) && /Austin Numbers for all/.test(mt) && /Where these numbers come from Travis County Results “128 of 186 vote centers reporting” · Last posted 9:35 PM CT · We checked 9:42 PM/.test(mt) && /id="toc-src"/.test(menu) && /Hays County results/.test(mt) && mt.indexOf('Federal offices') < mt.indexOf('Where these numbers come from') && /data-act="jump" data-to="federal"/.test(menu) && !/data-act="next"|Quick picks|data-act="only"/.test(menu) && /What’s next/.test(mt), mt.slice(0, 300));
      // Opus review, Nov 4 (9): after the close "Hide races I've decided" hides nothing, so every picked race shows its
      // count; the saved switch is untouched, and the menu no longer offers it.
      st.S.b.hideDecided = true;
      const hid = led.ballotHTML();
      check('results: after the close "Hide races I’ve decided" hides no row (the saved switch stays), and the menu doesn’t offer it', !rm.hideDecidedNow() && st.S.b.hideDecided === true && /id="i-tx-us-house-37"/.test(hid) && /id="i-tx-house-49"/.test(hid) && !/data-act="only"/.test(led.menuHTML('toc')) && !/decided/.test(txt(hid.match(/<section[^>]*data-sec="federal"[\s\S]*?<\/h2>/)?.[0] || '')));
      st.S.b.hideDecided = false;
      // A section made only of district questions says what to do, and a question counts as a race without numbers.
      const qsec = led.menuHTML('toc');
      check('results menu: a section of only district questions says "Pick your district"; a question counts as a race without numbers', /Travis County Pick your district/.test(txt(qsec)) && /Federal offices Numbers for 1 of 2/.test(txt(qsec)), txt(qsec).slice(0, 400));
      // The question's "show all" names what it does after the close: each district's count.
      const g0 = st.S.ballot.groups.find((g) => !st.S.b.districts[g.key]);
      if (g0) { st.S.ui.row = `q:${g0.key}`; const qh = txt(led.ballotHTML()); st.S.ui.row = null; check('results: an open district question offers "Show all N" with each one’s count after the close', /Show all \d+ See each one’s count/.test(qh), (qh.match(/Show all[^.]{0,80}/) || [''])[0]); }
    }
    {
      // The coordinator's ask (overnight): a banner that counts can contradict the numbers, so it's never quoted.
      const lab = (labels) => rm.labelWords({ id: 'x', name: 'X', url: 'https://x.y/', updated: null, status: 'counting', reporting: null, fetched: null, labels });
      check('results: a banner label with a count in it is never quoted (Travis’s 0/201, Williamson’s template X of X), the rest once', lab(['Unofficial Results 0/201 Vote Centers Reporting']) === '' && lab(['Unofficial Results', 'UNOFFICIAL RESULTS X of X Vote Centers Completely Reported']) === ' “Unofficial Results.”' && lab(['Unofficial Results', 'unofficial results']) === ' “Unofficial Results.”' && lab(['Early Voting Totals Only', '12 of 40 precincts']) === ' “Early Voting Totals Only.”', lab(['Unofficial Results', 'UNOFFICIAL RESULTS X of X Vote Centers Completely Reported']));
      // A race across counties shows the voter's county's slice even when the Worker's pick is another county (Kevin's
      // 9:09 PM screenshot: ACC trustee read "Williamson County count" on an Austin ballot). A whole-race count is never
      // swapped for a county's piece.
      const acc = JSON.parse(JSON.stringify(rm.R.file.items['tx-acc-trustee-1']));
      const tSl = acc.slices.find((x) => /travis/i.test(x.county)), wSl = acc.slices.find((x) => /williamson/i.test(x.county));
      if (tSl && wSl) {
        const asW = { ...acc, source: wSl.source, candidates: wSl.candidates, status: acc.status, url: wSl.url };
        const v = rm.viewOf(asW);
        const whole = { ...acc, source: 'results-TX', slices: acc.slices };
        check('results: a race across counties shows the voter’s county (Travis on an Austin ballot) over the Worker’s pick; a whole-race count stays whole', v.source === tSl.source && JSON.stringify(v.candidates) === JSON.stringify(tSl.candidates) && rm.shownCounty(v) === 'Travis County' && rm.viewOf(whole) === whole, `${v.source} | ${rm.shownCounty(v)}`);
        // Opus review, Nov 4 (1): the voter's county finished counting while another county still counts: the race stays
        // "counting" in the column, the open row and the figure, never "Unofficial."
        const mixed = { ...asW, status: 'counting', slices: acc.slices.map((x) => (x === tSl ? { ...x, status: 'complete' } : { ...x, status: 'counting' })) };
        const vm = rm.viewOf(mixed);
        const accIt = st.S.ballot.byId.get('tx-acc-trustee-1');
        check('results: a county that finished never makes a race across counties read "Unofficial" while another county counts', vm.status === 'counting' && rm.resOpen(accIt, vm).word === 'Counting.' && rm.resCol(accIt, vm).sub === 'counting' && rm.resCol(accIt, vm).area === 'Travis votes only', `${vm.status} | ${rm.resOpen(accIt, vm).word} | ${rm.resCol(accIt, vm).sub}`);
      }
      {
        // Opus review, Nov 4 (2): an office's progress is its own `reporting` or nothing, never one race's words.
        const wsrc = { id: 'williamson-tx', name: 'Williamson County', url: 'https://x.y/', updated: '2026-11-04T03:10:00Z', status: 'counting', reporting: null, fetched: '2026-11-04T03:41:00Z' };
        check('results: an office’s progress is its own words only, never a race’s', rm.progressOf(wsrc) === '' && rm.progressOf({ ...wsrc, reporting: '40 of 96 vote centers reporting.' }) === '40 of 96 vote centers reporting' && !/“/.test(rm.sourceLines([wsrc])[0]), rm.sourceLines([wsrc])[0]);
      }
      {
        // Opus review, Nov 4 (3, 4, 7): the Texas SOS down and Travis giving no words: the bar never speaks for Bexar
        // (one slice of State Senate 21), names the offices behind the rows with their own update times, and the voter's
        // county's time is always there.
        const keepF = rm.R.file;
        const f3 = JSON.parse(JSON.stringify(keepF));
        f3.sources = f3.sources.map((x) => (x.id === 'travis-tx' ? { ...x, reporting: null } : /^results-TX/.test(x.id) ? { ...x, failing_since: '2026-11-04T03:30:00Z' } : x));
        f3.sources.push({ id: 'bexar-tx', name: 'Bexar County', url: 'https://results.enr.clarityelections.com/TX/Bexar/1/', updated: '2026-11-04T04:22:00Z', status: 'counting', reporting: '7 of 7 precincts reporting', fetched: '2026-11-04T04:22:30Z' });
        const sd = f3.items['tx-senate-21'];
        if (sd) sd.slices = [{ source: sd.source, county: 'Travis', status: 'counting', reporting: null, updated: sd.updated, url: sd.url, candidates: sd.candidates }, { source: 'bexar-tx', county: 'Bexar', status: 'counting', reporting: '7 of 7 precincts reporting', updated: '2026-11-04T04:22:00Z', url: 'https://results.enr.clarityelections.com/TX/Bexar/1/', candidates: sd.candidates }];
        rm.R.file = f3;
        const fb = rm.footInfo();
        const bt = txt(led.footResHTML());
        check('results bar: never speaks for a county that only holds a slice (Bexar on Austin), never quotes a race’s words as an office’s; with no office giving words, the voter’s county and its own time', !!sd && fb.who === 'Travis' && /^9:35 PM( CT)?$/.test(fb.at) && !fb.prog && !/Bexar|7 of 7/.test(bt), bt);
        // The state office speaks when the voter's county gives no words and the state does.
        f3.sources = f3.sources.map((x) => (/^results-TX/.test(x.id) ? { ...x, status: 'counting', failing_since: undefined, reporting: 'Polling Locations Reporting: 27%' } : x));
        const sos = f3.sources.find((x) => /^results-TX/.test(x.id));
        if (sos) f3.items['tx-us-house-37'] = { ...f3.items['tx-us-house-37'], source: sos.id }; // the state's numbers on a row here
        const fs2 = rm.footInfo();
        check('results bar: the state office’s own words when the voter’s county gives none', fs2.who === 'Texas' && fs2.prog === '27% of polling places', `${fs2.who} ${fs2.prog}`);
        rm.R.file = keepF;
      }
      if (!(tSl && wSl)) check('results: the ACC fixture has Travis and Williamson slices', false);
    }
    // A failed fetch keeps the last good file; a test file is ignored without ?results=test.
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await rl.loadResults(true);
    check('results: a failed fetch keeps the last good file and says so', rm.R.file === tx && rm.R.failed === true && /Couldn’t check just now/.test(txt(views.planstrip.freshHTML())) && col('tx-us-house-37').startsWith('Casar 71%'));
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ...tx, items: 'nope' }) });
    await rl.loadResults(true);
    check('results: an unreadable file keeps the last good one too', rm.R.file === tx && rm.R.failed === true);
    {
      // Codex round 1: a slower read overtaken by Refresh never replaces the newer file; a 404 after a good file is a
      // failed read, not "no results".
      const newer = { ...tx, generated: '2026-11-04T03:50:00Z' };
      let release;
      const slow = new Promise((res) => { release = res; });
      globalThis.fetch = async () => { await slow; return { ok: true, status: 200, json: async () => tx }; };
      rm.R.file = null; rm.R.failed = false;
      const first = rl.loadResults();
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => newer });
      await rl.loadResults(true);
      release();
      await first;
      check('results: a slower read that started first never replaces the newer file', rm.R.file === newer, rm.R.file && rm.R.file.generated);
      globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
      await rl.loadResults(true);
      check('results: a 404 after a good file keeps the numbers and says it couldn’t check', rm.R.file === newer && rm.R.failed && !rm.R.none && /Couldn’t check just now/.test(txt(views.planstrip.freshHTML())));
      rm.R.file = tx; rm.R.failed = false;
    }
    rm.resetResults('TX');
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ...tx, test: true }) });
    await rl.loadResults(true);
    check('results: a file marked test is ignored without ?results=test', rm.R.file === null && !rm.resultsOn());
    at('?today=2026-11-03&now=21:42&results=test');
    await rl.loadResults(true);
    check('results: …and read with it', !!rm.R.file && rm.resultsOn());
    at('?today=2026-11-03&now=18:00');
    check('results: nothing shows before the polls close', !rm.resultsOn() && led.resColHTML(st.S.ballot.byId.get('tx-us-house-37')) === null);
    at('?today=2026-11-03&now=21:42');
    // Lakewood: a 55% amendment and a retention judge.
    withRows('CO', ['lakewood-co'], []);
    useFile('CO', FX('CO'));
    check('results column: a measure with a bar above half shows it ("needs 55% to pass")', col('co-amendment-81') === 'Yes 53% needs 55% to pass · counting', col('co-amendment-81'));
    check('results column: retention reads "Keep the judge"', col('co-retention-hood') === 'Keep the judge: 72% counting', col('co-retention-hood'));
    st.S.b.picks['co-amendment-81'] = 'YES';
    check('results figure: 53% yes against a 55% bar is behind for a yes pick', rm.compare(st.S.ballot.byId.get('co-amendment-81'), rm.R.file.items['co-amendment-81']) === 'behind');
    {
      // Codex round 1: a measure exactly at its bar, by whole counts; a plain-majority tie; a rule that isn't a share of yes and no.
      const it81 = st.S.ballot.byId.get('co-amendment-81');
      const at = { source: 'results-CO', status: 'counting', reporting: null, updated: null, url: 'https://x.y/', measure: { yes: 55, no: 45, yes_pct: 55, threshold: 55 }, final: null };
      check('results: 55 of 100 against a 55% bar is "right at" it, never ahead and never "even"', rm.sideOf(it81, at) === 'at' && rm.compare(it81, at) === 'nc' && /^Counting\. Yes is right at the 55% it needs so far\.$/.test(`${rm.resOpen(it81, at).word} ${rm.resOpen(it81, at).line}`), rm.resOpen(it81, at).line);
      const nn = st.S.ballot.byId.get('co-proposition-nn');
      const even = { ...at, measure: { yes: 50, no: 50, yes_pct: 50, threshold: null } };
      check('results: a plain majority split evenly reads "even so far"', rm.resOpen(nn, even).line === 'Yes and no are even so far.', rm.resOpen(nn, even).line);
      const tn = { ...nn, pass_threshold: 'more yes votes than no votes, and more yes votes than half of all the votes cast for governor' };
      check('results: a rule beyond yes and no (Tennessee) is never compared or called ahead', rm.barOf(tn, even) === null && rm.sideOf(tn, { ...even, measure: { yes: 70, no: 30, yes_pct: 70, threshold: null } }) === null && txt(rm.resCol(tn, { ...even, measure: { yes: 70, no: 30, yes_pct: 70, threshold: null } }).main) === 'Yes 70%' && /Passing takes more than a share of yes and no/.test(rm.resOpen(tn, { ...even, measure: { yes: 70, no: 30, yes_pct: 70, threshold: null } }).line));
    }
    {
      // The adversarial pass (Nov 3): a bar above half never reads "no is ahead" while yes leads no; near the bar, one
      // decimal cut down; a final keeps its bar; a judge "Stays"; a name not in the guide that could lead names no leader.
      const it81 = st.S.ballot.byId.get('co-amendment-81');
      const r81 = rm.R.file.items['co-amendment-81'];
      check('results: Yes 53% against a 55% bar reads "short of the 55% it needs", never "no is ahead"', rm.resOpen(it81, r81).line === 'Yes is short of the 55% it needs so far.', rm.resOpen(it81, r81).line);
      const near = { ...r81, measure: { yes: 596, no: 404, yes_pct: 59.6, threshold: 60 } };
      const fin = { ...r81, status: 'complete', final: { passed: false }, measure: { yes: 5496, no: 4504, yes_pct: 54.96, threshold: 55 } };
      check('results: near its bar the share isn’t rounded up across it, and a final keeps the bar', rm.resCol(it81, near).main === 'Yes 59.6%' && rm.resCol(it81, fin).main === 'Did not pass' && rm.resCol(it81, fin).sub === 'Yes 54.9% · needs 55% · unofficial' && /It needed 55% yes\./.test(rm.resOpen(it81, fin).line), `${rm.resCol(it81, near).main} | ${rm.resCol(it81, fin).sub}`);
      const hood = st.S.ballot.byId.get('co-retention-hood');
      check('results: a retained judge reads "Stays" in the column', rm.resCol(hood, { ...rm.R.file.items['co-retention-hood'], status: 'complete', final: { passed: true } }).main === 'Stays');
      const sher = st.S.ballot.byId.get('jefferson-sheriff');
      const big = { ...rm.R.file.items['jefferson-sheriff'], total_votes: 600000, unmatched: ['Someone Big'] };
      st.S.b.picks['jefferson-sheriff'] = 'Randall Doizaki';
      check('results: a name not in the guide that could be leading: no leader named, no comparison', rm.resCol(sher, big).main === 'Jefferson County results' && rm.resCol(sher, big).kind === 'link' && rm.compare(sher, big) === 'nc' && /isn’t in this guide, so we don’t say who’s ahead/.test(rm.resOpen(sher, big).line), rm.resCol(sher, big).main);
      delete st.S.b.picks['jefferson-sheriff'];
      check('results figure: "Counting" while any race on the ballot isn’t in the file, even when every count read is complete', (() => { const f2 = JSON.parse(JSON.stringify(rm.R.file)); for (const v of Object.values(f2.items)) { v.status = 'complete'; } const keepF = rm.R.file; rm.R.file = f2; const w = rm.figure().word; rm.R.file = keepF; return w === 'Counting'; })());
    }
    // Portland: ranked choice stays "First choices only" and is never compared before the final round.
    withRows('OR', ['portland-or'], []);
    useFile('OR', FX('OR'));
    st.S.b.ranks['multnomah-chair'] = ['Shannon Singleton', 'Julia Brim-Edwards', 'Sharon Meieran'];
    check('results column: ranked choice: first choices only', col('multnomah-chair') === 'Singleton 38% First choices only Your pick: 1. Singleton +2', col('multnomah-chair'));
    {
      const ch = st.S.ballot.byId.get('multnomah-chair');
      const fin = { ...rm.R.file.items['multnomah-chair'], status: 'complete', final: { winners: ['Julia Brim-Edwards'] } };
      check('results: ranked choice once the file names the winner: the column names them without "won", the table stays first choices', rm.resCol(ch, fin).main === 'Brim-Edwards' && rm.resCol(ch, fin).sub === 'final round · unofficial' && /won after the final round\. The table shows first choices\./.test(rm.resOpen(ch, fin).line) && /<th scope="col">First choices<\/th>/.test(op.resultsHTML(ch, fin)));
    }
    {
      // PR #139 review (2): a group's agreed first choice in a ranked race counts, never compared, as for a party or you.
      const tl = await load('/src/model/tally.ts'), lm = await load('/src/model/lens.ts');
      const rcv = st.S.ballot.items.filter((it) => it.kind === 'contest' && bl.isRCV(it));
      let hit = null;
      for (const it of rcv) for (const c of lm.CHIPS) { const ag = tl.agreed(tl.lineup(it, lm.chipMembers(st.S.ballot, c.key))); if (Array.isArray(ag) && ag.length === 1 && !bl.isMaybe(it.id)) hit = hit || { it, key: c.key }; }
      const ok = !hit || (JSON.stringify(rm.lensNames(hit.it, { kind: 'group', key: hit.key })) !== 'null' && rm.compareNames(hit.it, rm.R.file.items[hit.it.id] || null, rm.lensNames(hit.it, { kind: 'group', key: hit.key })) === 'nc');
      check('results card: a group’s agreed first choice in a ranked race counts and is never compared before the final round', ok, hit ? `${hit.it.id} ${hit.key}` : 'no group agrees on a ranked race in this fixture');
    }
    check('results figure: ranked choice isn’t compared before the final round, and says why', rm.compare(st.S.ballot.byId.get('multnomah-chair'), rm.R.file.items['multnomah-chair']) === 'nc' && rm.figure().notes.some((n) => /Ranked choice: we can’t tell until the final round/.test(n)));
    // Manhattan: every row a link, nothing posted.
    withRows('NY', ['nyc-manhattan-ny'], []);
    useFile('NY', FX('NY'));
    check('results: Manhattan, link only: rows are the city’s page, one line and the offices’ pages instead of the figure, no Refresh', col('nyc-proposal-1') === 'New York City results' && rm.figure().allLinks && /^The NYC Board of Elections posts results for your races on its own site\. Your picks stay here\. New York City results/.test(txt(fig.figureHTML())) && views.planstrip.freshHTML() === '' && rm.footInfo().kind === 'links' && /New York City results/.test(txt(led.footResHTML())), txt(fig.figureHTML()));
    {
      // A state with no file at all (California tonight): every row the office's page, a line and the pages on top, the
      // bar's line the voter's office. Before the first read: "Checking…", never a guess.
      rm.resetResults('NY'); rm.R.none = true;
      check('results: no file for the state: rows are the offices’ pages, never the sources’ tally', col('nyc-proposal-1') === 'New York City results' && /has no counts for these races yet/.test(txt(fig.figureHTML())) && rm.footInfo().kind === 'links', `${col('nyc-proposal-1')} | ${txt(fig.figureHTML())}`);
      rm.resetResults('NY');
      check('results: before the first read, rows say "Checking…" and the bar does too', col('nyc-proposal-1') === 'Checking…' && /Checking results…/.test(txt(led.footResHTML())));
      useFile('NY', FX('NY'));
    }
    {
      // Opus review, Nov 4 (8): What's next's dates: each line's source arrow rides with its last word, never alone.
      const nb = views.planstrip.nextBodyHTML(st.S.ballot.howto);
      check('results: What’s next dates keep each source arrow on the line with its last word', !/ <a class="pd-src"/.test(nb) && (!/pd-src/.test(nb) || /<span class="pd-end">[^<\s]+&nbsp;<a class="pd-src"/.test(nb)), nb.slice(0, 300));
    }
    {
      // What's next dates (DESIGN-OVERNIGHT-2 section 4): grouped by date, a range as a range, short labels opening the
      // full sentence and its source; the printed page keeps full sentences.
      withRows('TX', ['austin-tx'], []);
      const nb = views.planstrip.nextBodyHTML(st.S.ballot.howto);
      const nbt = txt(nb);
      check('results: What’s next dates grouped, a range shown as a range, short labels with the full sentence a tap away', /Nov 6 to 17/.test(nbt) && /Nov 21 to Dec 7/.test(nbt) && /Mon, Nov 9 Overseas, military ballots sent by Nov 3 Fix an ID or signature problem/.test(nbt) && !/Overseas and military ballots sent by Nov 3/.test(nbt) && /aria-expanded="false"/.test(nb), nbt.slice(0, 300));
      const k = (nb.match(/data-k="(nx-[a-z0-9]+)"[^>]*><span>Overseas, military ballots sent by Nov 3/) || [])[1];
      if (k) st.S.ui.open.add(k);
      const nb2 = txt(views.planstrip.nextBodyHTML(st.S.ballot.howto));
      if (k) st.S.ui.open.delete(k);
      check('results: a date’s short label opens its full sentence and source', !!k && /Overseas and military ballots sent by Nov 3 count if they arrive by Nov 9\./.test(nb2), nb2.slice(0, 200));
      withRows('NY', ['nyc-manhattan-ny'], []);
      useFile('NY', FX('NY'));
    }
    {
      // Codex, Nov 4: the comparison and the fill share one agreement rule: a group without a pick (a board split) makes
      // the race split, never "agreed"; and "Make these my picks" waits for a ballot with no choice of yours at all.
      const tally = await load('/src/model/tally.ts');
      const g1 = { label: 'No', choices: ['NO'], sources: [{ id: 'a' }] }, g2 = { label: 'Noted', choices: [], sources: [{ id: 'b' }] };
      check('results: one agreement rule: a group with no pick beside a group with one is split', tally.agreed({ groups: [g1, g2], both: [] }) === 'split' && JSON.stringify(tally.agreed({ groups: [g1], both: [] })) === '["NO"]' && tally.agreed({ groups: [g2], both: [] }) === null && tally.agreed({ groups: [], both: [] }) === null);
      const keepB = st.S.b;
      st.S.b = { ...keepB, picks: {}, ranks: { 'multnomah-chair': ['Shannon Singleton'] } };
      check('results: a ranking started counts as a choice of yours, so "Make these my picks" isn’t offered', rm.anyChoice() && !rm.anyPick());
      st.S.b = keepB;
    }
    {
      // PR #139 review. (1) The footer keeps the day of an update that isn't from today where the polls are.
      withRows('TX', ['austin-tx'], ['tx-us-house-37']);
      useFile('TX', FX('TX'));
      at('?today=2026-11-05&now=10:00');
      check('results bar: an update from another day keeps its day, never reads as today’s', /^Nov 3, 9:35 PM( CT)?$/.test(rm.footInfo().at), rm.footInfo().at);
      at('?today=2026-11-03&now=21:42');
      // (8, from the footer lens) An office we can't reach keeps "Can't reach" through every fit step.
      const fd = JSON.parse(JSON.stringify(FX('TX')));
      fd.sources = fd.sources.map((x) => (x.id === 'travis-tx' ? { ...x, failing_since: '2026-11-04T03:20:00Z' } : x));
      rm.R.file = fd;
      const dh = led.footResHTML();
      check('results bar: an office that’s down keeps "Can’t reach" on the line; only its old time can drop', /<span class="fr-dn">[^<]*<\/i>Can’t reach Travis<\/span>|class="fr-dn"><i class="fr-d" aria-hidden="true"> · <\/i>Can’t reach Travis/.test(dh) && /class="fr-at dn"/.test(dh), dh.slice(0, 300));
      useFile('TX', FX('TX'));
      // (2, 4) A group's pick follows the party's rules in ranked and multi-seat races, and never counts a maybe row.
      const ch = st.S.ballot.byId.get('tx-us-house-37');
      // (10) Compare with starts over on each ballot.
      st.S.ui.cmp = 'papers'; st.S.ui.open.add('cmp-party'); st.S.ui.takeWas = { sources: null, party: null };
      rm.resetCompare();
      check('results card: Compare with starts over on each ballot (Your picks again whenever it has some); resetUI calls it', st.S.ui.cmp === undefined && !st.S.ui.open.has('cmp-party') && st.S.ui.takeWas === null && /resetCompare\(\);/.test(fs.readFileSync(path.join(ROOT, 'src', 'app.ts'), 'utf8')));
      // (6) After the close the menu carries the endorsement line ("Endorsements · Newspapers and guides"), the head doesn't.
      check('results menu: the Endorsements row lives in the menu after the close, not in the ballot head', /data-act="picks" data-fk="toc-picks"><span class="nv-t">Endorsements<\/span><span class="nv-n">[^<]+<\/span>/.test(led.menuHTML('toc')) && !/class="picks-line"/.test(led.ballotHeadHTML()));
      check('results card: a maybe row counts for no group or party, only for you', st.S.ballot.items.filter((it) => isMaybeId(it.id)).every((it) => rm.lensNames(it, { kind: 'group', key: 'papers' }) === null && rm.lensNames(it, { kind: 'party', party: 'Democratic' }) === null) && !!ch);
    }
    {
      // Rule 9 as amended Nov 4: where the state's own site turns us away, a county's count may carry a statewide race.
      // That share shows only on a ballot in that county (its places' counties, or the address lookup's county); every
      // other ballot shows the race as the state's own page, as for any race we can't read, and the figure, the no-picks
      // list, the menu and the bar agree with the row. A statewide race with the state's own count, and a race across
      // county lines that isn't statewide, are unchanged.
      at('?today=2026-11-03&now=21:42');
      const ca = FX('CA'), pa = FX('PA');
      const keepCounty = st.S.ui.addrCounty;
      const it = (id) => st.S.ballot.byId.get(id);
      const stateUrl = () => (st.S.ballot.howto.results.sources.find((x) => x.kind === 'state') || {}).results_url;
      check('results: the California and Pennsylvania county-share fixtures read', rm.readable(ca, 'CA') && rm.readable(pa, 'PA'));
      // Los Angeles: Los Angeles County's share, named, never the whole race, never compared; the open row points the
      // counties we don't hold at California's page.
      withRows('CA', ['los-angeles-ca'], []);
      useFile('CA', ca);
      st.S.ui.addrCounty = null;
      st.S.b.picks['ca-governor'] = 'Xavier Becerra';
      const laOpen = op.resultsHTML(it('ca-governor'), rm.resultOf(it('ca-governor')));
      check('results: a statewide race held only as Los Angeles County’s share shows that share on a Los Angeles ballot, named, never compared', col('ca-governor') === 'Becerra 64% counting Los Angeles votes only Your pick' && col('ca-prop-1') === 'Yes 58% counting Los Angeles votes only' && rm.sharesOnly(it('ca-governor'), ca.items['ca-governor']) && rm.compare(it('ca-governor'), rm.resultOf(it('ca-governor'))) === 'nc' && rm.ballotSources().some((x) => x.id === 'los-angeles-county-ca'), `${col('ca-governor')} | ${col('ca-prop-1')}`);
      check('results: a pick on a statewide race shown as Los Angeles’s share: "can’t tell", and the card says it’s part of a count, never that counties lean different ways', rm.figure().notes.includes('Races where we have only some counties’ counts: we can’t tell from part of a race.') && !rm.figure().notes.some((n) => /lean different ways/.test(n)), rm.figure().notes.join(' | '));
      check('results open row: on a ballot showing a county’s share of a statewide race, the counties we don’t hold point at the state’s page', /^Counting\. In Los Angeles County’s count, Becerra is ahead so far\./.test(txt(laOpen)) && /Other counties: not in this guide’s results\. The statewide count is on California’s page\. California results/.test(txt(laOpen)) && laOpen.includes(`href="${stateUrl()}"`), txt(laOpen).slice(-260));
      const boeOpen = txt(op.resultsHTML(it('ca-boe-3'), ca.items['ca-boe-3']));
      check('results open row: a race across county lines that isn’t statewide says the other counties post their own counts, no state link', /Other counties: not in this guide’s results\. Their election offices post their own counts\./.test(boeOpen) && !/statewide count|California results/.test(boeOpen), boeOpen.slice(-200));
      st.S.ui.addrCounty = 'Orange';
      check('results: the address lookup’s county wins: an Orange County address on a Los Angeles ballot gets the state’s page', col('ca-governor') === 'California results', col('ca-governor'));
      st.S.ui.addrCounty = null;
      // San Diego, Dana Point and San Francisco: not Los Angeles County's voters, so the state's own page, as for a race we
      // can't read; never "Los Angeles votes only".
      for (const place of ['san-diego-ca', 'dana-point-ca', 'san-francisco-ca']) {
        withRows('CA', [place], place === 'san-diego-ca' ? ['sd-city-council-2'] : []);
        useFile('CA', ca);
        const c = led.resColOf(it('ca-governor')), v = rm.resultOf(it('ca-governor'));
        check(`results: ${place}: a statewide race held only as another county’s share is a link to the state’s page`, col('ca-governor') === 'California results' && c.kind === 'link' && c.url === stateUrl() && /^https:\/\//.test(c.url) && v.status === 'link_only' && v.source === 'results-CA' && col('ca-prop-1') === 'California results' && !st.S.ballot.items.some((x) => /Los Angeles/.test(col(x.id))), `${col('ca-governor')} | ${c.url}`);
      }
      {
        // San Diego, row by row: the open row, the no-picks list, the figure, the menu and the bar all say what the row says.
        withRows('CA', ['san-diego-ca'], ['sd-city-council-2']);
        useFile('CA', ca);
        const gov = it('ca-governor');
        // The open row's results part (its folded endorsements below may name the Los Angeles Times; that's not a count).
        const oh = txt(op.resultsHTML(gov, rm.resultOf(gov)));
        st.S.ui.row = 'ca-governor';
        const ob = op.openHTML(gov);
        st.S.ui.row = null;
        const f = rm.figure(), dotOf = (id) => f.rows.flatMap((r) => r.dots).find((d) => d.id === id);
        const h = fig.figureHTML(), menu = txt(led.menuHTML('toc')), bar = txt(led.footResHTML());
        check('results: San Diego, no picks: the open row, the list of where races stand, the figure and the dot line all read as the state’s page', /^This race’s count is on California’s page\. California results/.test(oh) && !/Los Angeles|64%/.test(oh) && ob.includes('data-res="link"') && ob.includes(`href="${stateUrl()}"`) && dotOf('ca-governor').kind === 'ln' && !dotOf('ca-governor').posted && f.posted === 1 && f.links > 0 && h.includes(`href="${stateUrl()}" target="_blank" rel="noopener" class="st-go">California results</a>`) && !/Los Angeles/.test(txt(h)) && rm.dotLine(gov) === 'California results', `${oh.slice(0, 160)} | ${rm.dotLine(gov)}`);
        check('results: San Diego: the menu and the bar never name Los Angeles County, whose share this ballot doesn’t show; California’s refusal is said', !rm.ballotSources().some((x) => x.id === 'los-angeles-county-ca') && !/Los Angeles/.test(menu) && !/Los Angeles/.test(bar) && rm.footInfo().who === 'San Diego' && rm.sourceLines().includes('California Secretary of State isn’t letting us read its results. See its own page.') && /California offices On office sites/.test(menu), `${menu.slice(0, 300)} | ${bar}`);
        st.S.b.picks['ca-governor'] = 'Xavier Becerra';
        check('results: San Diego, a pick on it: never compared, the dot line keeps the state’s page', rm.compare(gov, rm.resultOf(gov)) === 'nc' && rm.figure().counts.nc === 1 && rm.dotLine(gov) === 'California results · your pick Becerra', rm.dotLine(gov));
        // A statewide count of the state's own stays whole on any ballot; a race across county lines that isn't statewide
        // (Board of Equalization District 3) keeps Los Angeles County's share as before.
        const whole = { source: 'results-CA', status: 'counting', reporting: null, updated: null, url: 'https://electionresults.sos.ca.gov/', total_votes: 100, candidates: [{ name: 'Xavier Becerra', votes: 60, pct: 60 }, { name: 'Steve Hilton', votes: 40, pct: 40 }], final: null };
        const wholeOver = { ...whole, slices: ca.items['ca-governor'].slices, missing: ['other counties'] };
        check('results: a statewide race with the state’s own count, and a local race across county lines, are unchanged', rm.viewFor(gov, whole) === whole && rm.viewFor(gov, wholeOver) === wholeOver && !rm.sharesOnly(it('ca-boe-3'), ca.items['ca-boe-3']) && rm.viewFor(it('ca-boe-3'), ca.items['ca-boe-3']).source === 'los-angeles-county-ca');
      }
      {
        // A statewide-only California ballot: the state's page, until an address lookup puts the voter in Los Angeles County.
        withRows('CA', [], []);
        useFile('CA', ca);
        const before = col('ca-governor');
        st.S.ui.addrCounty = 'Los Angeles';
        const after = col('ca-governor');
        st.S.ui.addrCounty = null;
        check('results: a statewide-only ballot: the state’s page, and Los Angeles County’s share once the address lookup puts the voter there', before === 'California results' && after === 'Becerra 64% counting Los Angeles votes only', `${before} | ${after}`);
      }
      // Pennsylvania's governor, carried by Philadelphia and Allegheny: each county's own share on its own ballot.
      withRows('PA', ['philadelphia-pa'], []);
      useFile('PA', pa);
      const phl = { col: col('pa-governor'), src: rm.resultOf(it('pa-governor')).source };
      withRows('PA', ['pittsburgh-pa'], []);
      useFile('PA', pa);
      const pgh = { col: col('pa-governor'), src: rm.resultOf(it('pa-governor')).source, line: txt(op.resultsHTML(it('pa-governor'), rm.resultOf(it('pa-governor')))), who: rm.footInfo().who };
      withRows('PA', [], []);
      useFile('PA', pa);
      const pas = col('pa-governor');
      check('results: Pennsylvania’s governor: Philadelphia’s share on Philadelphia, Allegheny’s on Pittsburgh, the state’s page on a statewide-only ballot', phl.col === 'Shapiro 78% counting Philadelphia votes only' && phl.src === 'philadelphia-pa' && pgh.col === 'Shapiro 61% counting Allegheny votes only' && pgh.src === 'allegheny-pa' && /^Counting\. In Allegheny County’s count, Shapiro is ahead so far\./.test(pgh.line) && /Philadelphia County: Shapiro 78%/.test(pgh.line) && pgh.who === 'Allegheny' && pas === 'Pennsylvania results', `${phl.col} | ${pgh.col} | ${pas} | ${pgh.who}`);
      st.S.ui.addrCounty = keepCounty;
    }
    check('results copy: no em dashes, no all caps', !/—/.test(txt(fig.figureHTML()) + txt(views.planstrip.freshHTML())));
  } finally {
    globalThis.fetch = hadFetch;
    if (hadLoc) Object.defineProperty(globalThis, 'location', hadLoc); else delete globalThis.location;
    rm.resetResults();
    st.S.ballot = keep.ballot; st.S.b = keep.b; st.S.view = keep.view;
  }
}

/* ---------- the results Worker's file, as the page reads it (Dec 24, 2026) ----------
   The Worker (results-worker/, deployed apart from the site) writes the file and the page reads it, each by its own copy
   of the rules, and the page sets the whole file aside over one word or number it doesn't know: every race then says the
   offices couldn't be checked, on every phone. So the Worker's own builder makes each state's file here, from its real
   maps with made-up votes, at each stage a count goes through, and the page must take every one of them. */
{
  const worker = (f) => import(path.join(ROOT, 'results-worker', 'src', f));
  const [{ MAPS }, { buildStateFile }, { validateResultsFile }, rm] = [await worker('maps.gen.js'), await worker('merge.js'), await worker('schema.js'), await load('/src/model/results.ts')];
  const guide = new Map(fs.readdirSync(DATA).filter((f) => /^(state|place)-.*\.json$/.test(f)).flatMap((f) => read(f).items.map((i) => [i.id, i])));
  const night = '2026-11-04T05:00:00.000Z', weeks = '2026-12-10T12:00:00.000Z';
  const stages = {
    'nothing read yet': [night, () => ({ checked: true })],
    'zeros': [night, (m) => ({ checked: true, record: { fetched: night, read: made(m, 0) } })],
    'counting': [night, (m) => ({ checked: true, record: { fetched: night, read: made(m, 100) } })],
    'complete': [weeks, (m) => ({ checked: true, record: { fetched: weeks, read: { ...made(m, 100), source_status: m.complete_marker?.flag } } })],
    'official': [weeks, (m) => ({ checked: true, record: { fetched: weeks, read: { ...made(m, 100), official: true } } })],
    'an office that stopped answering': [night, (m) => ({ checked: true, sched: { failing_since: night }, record: { fetched: night, read: made(m, 100) } })],
    'an office that refuses us': [night, () => ({ checked: true, sched: { stopped: 'refused' } })],
    'an office not checked yet': [night, (m) => ({ checked: false, record: { fetched: night, read: made(m, 100) } })],
  };
  const made = (m, n) => ({ source_updated: night, reporting: '1 of 2 precincts reporting', contests: (m.contests || []).map((c) => ({ feed_id: String(c.feed_id), feed_name: c.feed_name, reporting: null, choices: Object.keys(c.choices || {}).map((name, i) => ({ name, votes: n * (i + 1) })) })) });
  const refused = [], strangers = new Set(), said = new Set();
  let files = 0;
  for (const state of new Set(MAPS.map((m) => m.state))) {
    const maps = MAPS.filter((m) => m.state === state);
    for (const [stage, [now, srcOf]] of Object.entries(stages)) {
      const f = JSON.parse(JSON.stringify(buildStateFile({ state, maps, srcs: Object.fromEntries(maps.map((m) => [m.id, srcOf(m)])), mode: 'public', now })));
      files++;
      const own = validateResultsFile(f);
      if (own.length || !rm.readable(f, state)) refused.push(`${state}, ${stage}: ${own[0] || 'the page can’t read it'}`);
      for (const [id, x] of Object.entries(f.items)) {
        said.add(x.status);
        const it = guide.get(id), names = new Set(it?.kind === 'contest' ? it.candidates.map((c) => c.name) : []);
        if (!it) strangers.add(id); else for (const c of x.candidates || []) if (!names.has(c.name)) strangers.add(`${id}: ${c.name}`);
      }
    }
  }
  check(`results file: the page reads every file the Worker can build (${files}: each state, from first zeros to official)`, files >= 50 && ['pending', 'counting', 'complete', 'official', 'link_only'].every((x) => said.has(x)) && !refused.length, `${refused.slice(0, 4).join(' | ')} [${[...said]}]`);
  check('results file: every race and candidate it names is the guide’s own, by the same spelling', !strangers.size, [...strangers].slice(0, 6).join(' | '));
}

/* ---------- a ZIP on the edge of a city that votes again (the review of #178, Dec 25) ----------
   60707 is Chicago's and Elmwood Park's, and only Chicago votes on Feb 23. The voter says "I'm not sure", so the state's
   races open: the card names both towns, and the address it asks for settles which. The later ballot here is made up from
   November's Chicago, so this runs with no later election on file. */
{
  const el = await load('/src/model/elections.ts'), mc = await load('/src/model/coverage.ts');
  const nov = 'chicago-il', feb = 'chicago-il-2027-02-23', zip = '60707', day = '2026-12-25';
  const idx = JSON.parse(JSON.stringify(INDEX));
  const { county_fips, zip_outside, ...city } = idx.places[nov];
  idx.later = { states: {}, places: { [feb]: { ...city, election: '2027-02-23', of: nov, census_place: 'Chicago', zip_outside: { [zip]: 'Elmwood Park, or another suburb' } } }, zips: { [zip]: [feb], 60614: [feb] } };
  el.withLater(idx);
  const il = bl.buildBallot(read('state-IL.json'), []);
  const card = (away = [], t = day) => mc.ballotCoverage(il, idx, zip, t, away);
  check('City’s edge: not sure which town, the card says the ZIP is split and never "in the guide now"', card().state === 'none' && card().shared?.places.join() === 'Chicago' && card().shared.outside === 'Elmwood Park, or another suburb', JSON.stringify(card()));
  check('City’s edge: a voter who isn’t in the city is offered theirs instead, whichever election they said it on', [[feb], [nov], [nov, feb]].every((away) => card(away).state === 'none' && !card(away).shared && card(away).ask?.key === `z:${zip}`), JSON.stringify(card([nov])));
  check('City’s edge: a ZIP only the later election lists still has its city', (() => { const x = JSON.parse(JSON.stringify(idx)); delete x.zips['60614']; return mc.ballotCoverage(il, x, '60614', day).state === 'landed'; })());
  check('City’s edge: with two cities on the ZIP, not being in the one that marks it split never makes the other "in the guide now"', (() => {
    const x = JSON.parse(JSON.stringify(idx)); x.zips[zip] = ['chicago-il', 'aurora-co'];
    const c = mc.ballotCoverage(il, x, zip, day, [feb]);
    return c.state === 'none' && c.shared?.places.join() === 'Aurora' && mc.ballotCoverage(il, x, zip, day, [feb, 'aurora-co']).shared === null;
  })());
  const at = (place) => ({ matched: '', state: 'IL', county: 'Cook', countyId: '17031', countyName: 'Cook County', place, cd: null, upper: null, lower: null, zip });
  const from = (here, t = day, was = false) => el.lookupIndex(idx, here, was, t);
  const goes = (here, place, t, was) => JSON.stringify(geo.ballotFor(from(here, t, was), here, at(place)));
  check('City’s edge: on the state’s races, an address in the city opens its next election, by the city’s name alone', !idx.places[feb].county_fips && goes([], 'Chicago') === JSON.stringify({ to: [feb], out: false }), goes([], 'Chicago'));
  check('City’s edge: an address in the suburb stays on the state’s races', goes([], 'Elmwood Park') === 'null' && goes([], null) === 'null', goes([], 'Elmwood Park'));
  check('City’s edge: on the city’s ballot, the suburb’s address moves to the state’s races', goes([feb], 'Elmwood Park') === JSON.stringify({ to: [], out: true }), goes([feb], 'Elmwood Park'));
  check('City’s edge: on November’s ballot, an address stays with November’s', goes([nov], 'Chicago') === 'null' && !!from([nov]).places[nov] && !from([nov]).places[feb]);
  check('City’s edge: before November’s vote, or looking back at it, the state’s races read November’s', from([], '2026-10-28').zips[zip].join() === nov && from([], day, true).zips[zip].join() === nov && card([], '2026-10-28').shared === null);
}

/* ---------- an election after November's (Dec 25, 2026: Chicago's Feb 23 city election, data/elections/<day>/) ----------
   Its ballot is a place of its own, beside November's. What names a ballot (a save link, a saved ballot) always opens that
   one; what names where you live opens the election that is current. With no later election on file, nothing to test. */
if (INDEX.later) {
  const el = await load('/src/model/elections.ts');
  const nov = 'chicago-il', feb = 'chicago-il-2027-02-23';
  const raw = () => JSON.parse(JSON.stringify(INDEX));
  const idx = el.withLater(raw());
  const kept = { ballot: st.S.ballot, b: st.S.b };
  check('Later: November’s index names no later place, so an older copy of the app reads what it always did', !INDEX.places[feb] && !!INDEX.later.places[feb] && !Object.values(INDEX.zips).flat().includes(feb));
  check('Later: every id opens its own ballot, November’s and February’s', !!idx.places[nov] && !!idx.places[feb] && idx.places[feb].of === nov && idx.places[feb].election === '2027-02-23');
  const zip = '60614';
  const at = (here, was, t) => (el.lookupIndex(idx, here, was, t).zips[zip] || []).join();
  check('Later: a Chicago ZIP opens February before and on the day, and stays there after it', ['2026-12-25', '2027-02-23', '2027-02-24', '2027-06-01'].every((t) => at(null, false, t) === feb), ['2026-12-25', '2027-02-23', '2027-02-24'].map((t) => at(null, false, t)).join(' '));
  check('Later: through November’s Election Day, a ZIP opens November’s and nothing later is offered', at(null, false, '2026-10-28') === nov && at(null, false, '2026-11-03') === nov && at(null, false, '2026-11-04') === feb && !el.ahead(idx, '2026-11-03').length);
  check('Later: on an open ballot, a ZIP or an address reads that ballot’s own election', at([nov], false, '2026-12-25') === nov && at([feb], false, '2026-12-25') === feb);
  check('Later: the guide as it was before November’s election opens November’s', at(null, true, '2026-12-25') === nov);
  check('Later: every other city opens the ballot it had', ['austin-tx', 'los-angeles-ca', 'washington-dc'].filter((id) => INDEX.places[id]).every((id) => el.currentId(idx, id, false, '2026-12-25') === id && !!el.lookupIndex(idx, null, false, '2026-12-25').places[id]));
  check('Later: every ZIP November had still opens a ballot', Object.keys(INDEX.zips).every((z) => (el.lookupIndex(idx, null, false, '2026-12-25').zips[z] || []).length > 0));
  check('Later: a city on the list opens its current ballot', el.currentId(idx, nov, false, '2026-12-25') === feb && el.currentId(idx, nov, true, '2026-12-25') === nov);
  check('Later: the first page offers an election until its day is over', el.ahead(idx, '2027-02-23').some((x) => x.id === feb) && !el.ahead(idx, '2027-02-24').some((x) => x.id === feb));
  check('Later: two elections never share a ballot', el.oneElection([feb, nov], '2027-02-24').join() === feb && el.oneElection([nov, feb], '2027-02-24').join() === nov);
  check('Later: "I’m not sure" on a ZIP two cities share opens the election still ahead', el.oneElection(['aurora-co', 'denver-co-2027-04-06'], '2027-04-06').join() === 'denver-co-2027-04-06' && el.oneElection(['aurora-co', 'denver-co'], '2026-12-25').join() === 'aurora-co,denver-co' && !el.oneElection([]).length);
  check('Later: the state’s file is that day’s', el.stateFile('IL', [feb]) === 'state-IL-2027-02-23.json' && el.stateFile('IL', [nov]) === 'state-IL.json' && el.stateFile('IL', []) === 'state-IL.json');
  // Two later elections for one city: the next one ahead, then the last one past.
  const two = raw();
  two.later.places['chicago-il-2027-04-06'] = { ...two.later.places[feb], election: '2027-04-06' };
  two.later.zips[zip] = [feb, 'chicago-il-2027-04-06'];
  const t2 = el.withLater(two);
  check('Later: a runoff takes the city’s ZIPs the day after the first vote', ['2027-02-23', '2027-02-24', '2027-04-07'].map((t) => el.lookupIndex(t2, null, false, t).zips[zip].join()).join(' ') === `${feb} chicago-il-2027-04-06 chicago-il-2027-04-06`);

  const openLater = () => {
    const ballot = bl.buildBallot(read('state-IL-2027-02-23.json'), [read(`place-${feb}.json`)]);
    st.S.ballot = ballot; st.S.b = st.emptyBallotState('');
    return ballot;
  };
  const b = openLater();
  const wards = b.items.filter((i) => i.kind === 'contest' && /^Ward \d+\b/.test(i.district || ''));
  const police = b.items.filter((i) => i.kind === 'contest' && /police/i.test(i.office));
  check('Feb 23: mayor, clerk, treasurer, 50 wards and 22 police district councils, and nothing of November’s', wards.length === 50 && police.length === 22 && b.items.filter((i) => i.kind === 'contest').length === 75 && !Object.values(read(`place-${nov}.json`).items).some((x) => b.byId.has(x.id)), `${wards.length} ${police.length} ${b.items.length}`);
  const cited = (i) => (i.kind === 'measure' ? /^https:/.test(i.official_text_url || '') : (i.sources || []).length > 0);
  check('Feb 23: every contest and question names its source', b.items.every(cited), b.items.filter((i) => !cited(i)).map((i) => i.id).slice(0, 4).join());
  const partied = b.endorsers.filter((e) => e.type === 'party');
  check('Feb 23: no candidate runs under a party, so "A party" isn’t offered, though a ward’s Democrats made a pick', partied.some((e) => e.id === 'dems-45' && mods.lens.picksOnBallot(b, e.id) > 0) && mods.lens.partiesOnBallot(b).length === 0 && partied.every((e) => mods.lens.chipOf(e) === null), partied.map((e) => e.id).join());
  check('Feb 23: the deadlines are Illinois’s for this vote', b.howto.election_date === '2027-02-23');

  // The questions only some wards or precincts are asked.
  const qs = b.items.filter((i) => i.only_in);
  const some = qs.find((q) => q.only_in.some((x) => x.precincts)), whole = qs.find((q) => q.only_in.some((x) => !x.precincts));
  const num = (d) => (/\d+/.exec(d || '') || [])[0];
  const wardOf = (d) => wards.find((w) => num(w.district) === num(d));
  const gk = b.groupOf[wards[0].id];
  const listed = () => [...bl.entriesBySection().values()].flat();
  check('Asked: with no ward yet, the questions wait in one line', qs.length > 0 && qs.every((q) => bl.askedHere(q) === 'unknown') && listed().filter((e) => e.t === 'asked').length === 1 && listed().find((e) => e.t === 'asked').ids.length === qs.length);
  if (some) {
    const row = some.only_in.find((x) => x.precincts); const w = wardOf(row.district);
    st.S.b.districts = { [gk]: w.id };
    check('Asked: the ward alone leaves a precinct’s question a maybe', bl.askedHere(some) === 'maybe' && bl.isMaybe(some.id) && !listed().some((e) => e.t === 'asked'));
    st.S.b.asked = `${w.id}|${row.precincts[0]}`;
    check('Asked: an address in the precinct is asked it', bl.askedHere(some) === 'yes' && !bl.isMaybe(some.id) && listed().some((e) => e.id === some.id));
    st.S.b.asked = `${w.id}|00000`;
    check('Asked: an address in another precinct isn’t', bl.askedHere(some) === 'no' && !listed().some((e) => e.id === some.id));
    st.S.b.mine = [some.id];
    check('Asked: the voter’s own "It’s on my ballot" stands over the address', bl.askedHere(some) === 'yes');
    st.S.b.mine = []; st.S.b.notMine = [some.id]; st.S.b.asked = `${w.id}|${row.precincts[0]}`;
    check('Asked: and so does "Not on my ballot"', bl.askedHere(some) === 'no' && listed().some((e) => e.t === 'notmine' && e.id === some.id));
    const other = wards.find((x) => !some.only_in.some((y) => num(y.district) === num(x.district)));
    st.S.b.notMine = []; st.S.b.districts = { [gk]: other.id };
    check('Asked: another ward picked by hand leaves the old precinct behind', bl.askedHere(some) === 'no');
    st.S.b.districts = { [gk]: 'none' };
    check('Asked: a voter in none of the wards is asked none', qs.every((q) => bl.askedHere(q) === 'no'));
  }
  if (whole) { openLater(); st.S.b.districts = { [gk]: wardOf(whole.only_in.find((x) => !x.precincts).district).id }; check('Asked: a question the whole ward is asked needs no precinct', bl.askedHere(whole) === 'yes'); }

  // A name that comes off the ballot after someone picked it.
  const c0 = JSON.parse(JSON.stringify(b.items.find((i) => i.kind === 'contest' && i.candidates.length > 2)));
  const [x, y, z] = c0.candidates.map((c) => c.name);
  c0.off_ballot = [{ name: x, why: 'removed' }];
  const s1 = st.emptyBallotState(''); s1.picks[c0.id] = x; s1.auto[c0.id] = ['a'];
  const s2 = st.emptyBallotState(''); s2.picks[c0.id] = y;
  const s3 = st.emptyBallotState(''); s3.picks[`${c0.id}|${x}`] = true; s3.picks[`${c0.id}|${y}`] = true; s3.picks[c0.id] = 'DONE';
  const s4 = st.emptyBallotState(''); s4.ranks[c0.id] = [z, x, y];
  const off = { items: [c0] };
  check('Off the ballot: the pick goes, and says whose it was', st.dropOff(off, s1).join() === x && !s1.picks[c0.id] && !s1.auto[c0.id]);
  check('Off the ballot: another pick stays', !st.dropOff(off, s2).length && s2.picks[c0.id] === y);
  check('Off the ballot: one of several picks goes, the rest stay, and the race is open again', st.dropOff(off, s3).join() === x && !s3.picks[`${c0.id}|${x}`] && s3.picks[`${c0.id}|${y}`] === true && !s3.picks[c0.id]);
  check('Off the ballot: a ranking closes up around the name', st.dropOff(off, s4).join() === x && s4.ranks[c0.id].join() === [z, y].join());
  // A ranked race read the way the app reads a saved ballot, where unknown names drop out too.
  const ranked = { items: [{ ...c0, ranked_choice: true, candidates: c0.candidates.filter((c) => c.name !== x) }] };
  const s5 = st.emptyBallotState(''); s5.ranks[c0.id] = [z, x, y]; s5.picks[c0.id] = 'DONE';
  const s6 = st.emptyBallotState(''); s6.ranks[c0.id] = [x]; s6.picks[c0.id] = 'DONE';
  check('Off the ballot: a saved ranking says whose name went, and keeps the rest', st.settleSaved(ranked, s5).gone.join() === x && s5.ranks[c0.id].join() === [z, y].join());
  check('Off the ballot: a ranking of only that name leaves the race open', st.settleSaved(ranked, s6).gone.join() === x && !s6.ranks[c0.id] && !s6.picks[c0.id]);

  // A city's own election is only its voters'.
  const chi = idx.places[feb];
  const addr = (place, countyId = '17031') => ({ countyId, place });
  check('Address: in Chicago is inside; Elmwood Park, or no town, is outside', !geo.outsideOf(chi, addr('Chicago')) && geo.outsideOf(chi, addr('Elmwood Park')) && geo.outsideOf(chi, addr(null)), JSON.stringify(chi.census_place));
  check('Address: November’s Chicago ballot still takes all of its county', !geo.outsideOf(idx.places[nov], addr('Elmwood Park')));

  // A save link says which ballot it is.
  openLater(); st.S.b.picks[wards[0].id] = wards[0].candidates[0].name;
  const h = head(st.encodeShare(st.S.ballot, st.S.b));
  const back = st.decodeShare(st.S.ballot, h);
  check('Later: a save link opens the election it was saved from, picks and all', h.places.join() === feb && back.state.picks[wards[0].id] === wards[0].candidates[0].name && !back.dropped, JSON.stringify(h.places));
  // The day after: the live counts are November's, so its rows lead to the office instead of waiting on a file that never comes.
  const rm = await load('/src/model/results.ts');
  const loc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { ...globalThis.location, search: '?today=2027-02-24' } });
  const view = st.S.view; rm.resetResults(); openLater(); st.S.view = 'ballot';
  const cols = st.S.ballot.items.map((i) => rm.noResCol(i));
  check('Later: the day after, a row leads to the city’s count and never waits', !rm.resultsWaiting() && cols.every((c) => c && c.kind === 'link' && /^https:/.test(c.url)), JSON.stringify(cols[0]));
  Object.defineProperty(globalThis, 'location', loc);
  st.S.view = view; rm.resetResults();
  st.S.ballot = kept.ballot; st.S.b = kept.b;
}

/* ---------- the example ballot (?try=example, src/model/example.ts): whose picks it shows ---------- */
{
  const { EXAMPLE, fillExample } = await load('/src/model/example.ts');
  const { FILL_SOURCES } = await load('/src/model/tally.ts');
  const kept = { ballot: st.S.ballot, b: st.S.b, view: st.S.view, tryMode: st.S.tryMode };
  const b = open(EXAMPLE.st, [EXAMPLE.place]);
  st.S.view = 'ballot'; st.S.tryMode = 'example';
  fillExample();
  const ids = [...new Set(Object.keys(st.S.b.picks).map((k) => k.split('|')[0]))];
  check('Example: every question an address answers has an answer on this ballot, and its name is the ballot’s', b.groups.length === Object.keys(EXAMPLE.districts).length
    && b.groups.every((g) => g.members.includes(EXAMPLE.districts[g.key])) && [...EXAMPLE.mine, ...EXAMPLE.notMine].every((id) => b.byId.has(id)) && views.mast.placeName(b) === EXAMPLE.name, b.groups.map((g) => g.key).join());
  check('Example: every pick is one of the guide’s own two fills, never one by hand', ids.length > 0 && ids.every((id) => { const w = st.S.b.auto[id] || ''; return w.startsWith(FILL_SOURCES) || (w === 'Filled in from the judges’ review' && b.byId.get(id).is_retention); }), JSON.stringify(st.S.b.auto));
  check('Example: the sources are the defaults, newspapers and nonpartisan guides only', st.S.b.sources === null && !st.S.b.party && b.endorsers.filter((e) => e.default_on).every((e) => mods.lens.chipOf(e) === 'papers'));
  // Pinned: if new data changes these, look at the ballot (its names must not all be one party's) before changing the numbers.
  const items = bl.decisionItems(), parties = ids.map((id) => b.byId.get(id)).filter((it) => it.kind === 'contest' && !it.is_retention).map((it) => it.candidates.find((c) => c.name === st.S.b.picks[it.id]).party);
  check('Example: 30 of 53 decided, for candidates of both parties', items.filter((x) => x.done).length === 30 && items.length === 53 && new Set(parties).size === 2, `${items.filter((x) => x.done).length} of ${items.length}, ${parties.join()}`);
  check('Example: the page says whose picks they are, and offers no save link', /This is an example,.*The picks are nobody’s: they follow newspapers and nonpartisan guides where they agree, and the official reviews of judges\./.test(views.mast.mastHTML().replace(/<[^>]+>/g, '')) && !/save-open/.test(views.cheat.cheatSectionHTML()) && /save-open/.test((st.S.tryMode = null, views.cheat.cheatSectionHTML())));
  st.S.ballot = kept.ballot; st.S.b = kept.b; st.S.view = kept.view; st.S.tryMode = kept.tryMode;
}

/* ---------- extension points: run when the ledger's model modules exist ---------- */
const extra = path.join(ROOT, 'tests', 'model-ledger.mjs');
if (fs.existsSync(extra)) {
  const { run } = await import(extra);
  await run({ st, bl, util, geo, common, mods, views, open, head, read, INDEX, check });
}

await vite.close();

/* The second check's own suite (tests/second-check.mjs: what a new place brings, the gate, whole runs against a fake
   model), run from here so CI and ship.sh, which call this file, run it too (Dec 21, 2026). */
{
  const { spawnSync } = await import('node:child_process');
  const sc = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'second-check.mjs')], { encoding: 'utf8' });
  const lines = `${sc.stdout}${sc.stderr}`.split('\n');
  check(`second check: ${(lines.find((l) => /^second-check tests:/.test(l)) || 'its suite did not finish').replace(/^second-check tests: /, '')}`, sc.status === 0, lines.filter((l) => /^FAIL/.test(l)).slice(0, 5).join(' | '));
}

/* The guide inside another page (tests/framed.mjs), run from here for the same reason. */
{
  const { spawnSync } = await import('node:child_process');
  const fr = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'framed.mjs')], { encoding: 'utf8' });
  const lines = `${fr.stdout}${fr.stderr}`.split('\n');
  check(`framed: ${lines.filter((l) => /^PASS/.test(l)).length} checks of the guide inside another page`, fr.status === 0, lines.filter((l) => /^FAIL/.test(l)).slice(0, 5).join(' | ') || 'its suite did not finish');
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} model checks passed.`);
process.exit(failed.length ? 1 : 0);
