#!/usr/bin/env node
/*
 * The guide shown inside another page (src/address.ts, src/framed.ts), checked without a browser.
 *
 *   npm run data && node tests/framed.mjs
 *
 * The app's own flows run on the real data with a page that holds nothing, so this is about what is open, what day it is
 * and what Back does, never about how it looks. The filled ballot's numbers are pinned: if new data changes them, look at
 * the ballot before changing the number.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const g = globalThis, set = (k, value) => Object.defineProperty(g, k, { configurable: true, writable: true, value });
const node = () => new Proxy(function () {}, { get: (t, k) => (k === 'dataset' ? {} : k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' ? {} : k === Symbol.toPrimitive ? () => '' : k === 'getBoundingClientRect' ? () => ({ top: 0, bottom: 0, height: 0 }) : undefined), set: () => true });
const kept = {}, sent = [], stepped = [];
set('VG_FRAMED', '?try=before&ballot=denver-co&zip=80205&open=co-amendment-85');
set('location', { search: '', pathname: 'srcdoc', origin: 'null', hostname: '', host: '', hash: '', href: 'about:srcdoc' });
set('document', { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, createElement: node, body: node(), documentElement: node(), activeElement: null, hidden: false, visibilityState: 'visible' });
set('history', { state: null, pushState: (...a) => stepped.push(a), replaceState: (...a) => stepped.push(a), back: () => stepped.push('back') });
set('HTMLInputElement', class {});
set('CSS', { escape: String });
set('localStorage', { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } });
set('getComputedStyle', () => ({ scrollPaddingTop: '78px' }));
set('window', Object.assign(g, { scrollY: 0, innerHeight: 800, scrollTo(_x, y) { g.scrollY = y; }, scrollBy() {}, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) }));
set('fetch', async (u, how) => {
  if (how && how.method && how.method !== 'GET') sent.push(u);
  const f = path.join(ROOT, 'public/data', String(u).split('/data/')[1] || 'none');
  return fs.existsSync(f) ? { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(f, 'utf8')) } : { ok: false, status: 404, json: async () => ({}) };
});

const vite = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  framed: ${name}${!ok && extra ? `  (${extra})` : ''}`); };
try {
  const load = (p) => vite.ssrLoadModule(p);
  const { S } = await load('/src/state.ts');
  const app = await load('/src/app.ts');
  const at = await load('/src/address.ts');
  const { decisionItems } = await load('/src/ballot.ts');
  const { todayISO } = await load('/src/util.ts');
  const { stripHTML } = await load('/src/views/strip.ts');
  const { shareURL } = await load('/src/views/cheat.ts');
  S.tryMode = 'before';
  await app.ensureIndex();
  const opened = () => S.view === 'ballot' && S.ui.view === 'ballot' && S.ballot?.key === 'CO|denver-co' && S.ui.row === 'co-amendment-85' && at.depth() === 0 && todayISO() === '2026-10-30';

  check('it opens on Denver, October 30, with Amendment 85 open', await app.openFilled({ place: 'denver-co', zip: '80205', open: 'co-amendment-85' }) && opened(), JSON.stringify([S.view, S.ballot?.key, S.ui.row, at.depth(), todayISO()]));
  const items = decisionItems(), done = items.filter((x) => x.done).length;
  check('the guide’s own defaults filled 7 of 56', done === 7 && items.length === 56, `${done} of ${items.length}`);
  const party = Object.entries(S.b.picks).map(([id, who]) => S.ballot.byId.get(id)?.candidates?.find((c) => c.name === who)?.party || S.ballot.byId.get(id)?.kind).sort();
  console.log(`      who they went to: ${party.join(', ')}`);
  check('the open one is left open: its sources split', !('co-amendment-85' in S.b.picks));
  check('the strip names Denver, and leads to your own ZIP and the results', /Try your own ZIP/.test(stripHTML()) && /guide:<\/b> Denver, /.test(stripHTML()) && /See how it landed/.test(stripHTML()));
  check('a link to the plan names the live guide', shareURL().startsWith('https://vote.kevinhg.com/#v1~CO~denver-co~80205~'), shareURL().slice(0, 60));

  g.scrollY = 5000;
  app.go('cheat');
  check('My plan is one step in', at.depth() === 1 && S.ui.view === 'cheat');
  app.go('ballot');
  check('and "Back to the ballot" is that step taken back, where you were', at.depth() === 0 && S.ui.view === 'ballot' && g.scrollY === 5000, `${at.depth()} ${g.scrollY}`);
  app.openReader('co-amendment-85');
  check('Full details is a step', at.depth() === 1 && !!S.ui.reader);
  at.back();
  check('Back closes it', at.depth() === 0 && !S.ui.reader);
  app.visitDay('after');
  check('the results are a step, and today', at.depth() === 1 && S.tryMode === 'after' && todayISO() !== '2026-10-30' && /Back to Oct 30/.test(stripHTML()));
  app.visitDay('before');
  check('Back to Oct 30 takes that step back', at.depth() === 0 && S.tryMode === 'before' && todayISO() === '2026-10-30');

  S.b.picks['co-amendment-85'] = 'YES';
  app.doorStep();
  app.toDoor();
  await new Promise((r) => setTimeout(r, 300));
  check('step 1 has Denver in it, with the fill on', S.view === 'setup' && S.zip === '80205' && S.door.fill && S.door.chips.papers, `${S.view} ${S.zip}`);
  check('the strip leads back to Denver’s ballot', /Back to Denver’s ballot/.test(stripHTML()));
  await app.lookZip('78704');
  await app.showBallot();
  check('another ZIP opens its own ballot, a step further in', S.ballot?.key === 'TX|austin-tx' && at.depth() === 2, `${S.ballot?.key} ${at.depth()}`);
  at.back();
  check('Back is the first page', S.view !== 'ballot' && at.depth() === 1, `${S.view} ${at.depth()}`);
  at.back();
  await new Promise((r) => setTimeout(r, 300));
  check('and Back again is Denver with the pick made there', opened() && S.b.picks['co-amendment-85'] === 'YES' && decisionItems().filter((x) => x.done).length === 8 && g.scrollY === 5000, JSON.stringify([S.view, S.ballot?.key, S.ui.row, at.depth(), g.scrollY]));

  app.visitDay('after');
  app.doorStep();
  app.leaveBallot();
  await app.openChosen(['chicago-il'], '', 'list');
  check('the strip never says your picks are beside the results on a ballot with none', !/your Oct 30 picks/.test(stripHTML()) && /This is today’s guide/.test(stripHTML()), stripHTML().slice(0, 160));
  check('a city from the list, over the results, is one more step', at.depth() === 2 && S.zip === '' && S.ballot?.key === 'IL|chicago-il', `${at.depth()} ${S.ballot?.key}`);
  at.back();
  await new Promise((r) => setTimeout(r, 300));
  check('Back from it is the results you were reading', S.view === 'ballot' && S.ballot?.key === 'CO|denver-co' && S.tryMode === 'after' && at.depth() === 1);
  app.toOpened();
  check('and the way back to the start is one tap', opened());
  S.b.picks['co-amendment-86'] = 'NO';
  app.visitDay('after');
  app.doorStep();
  app.toDoor();
  app.toOpened();
  await new Promise((r) => setTimeout(r, 300));
  check('a pick made before the results is still there after going round by step 1', opened() && S.b.picks['co-amendment-86'] === 'NO', JSON.stringify([S.view, S.ui.row, at.depth()]));

  app.visitDay('after');
  S.b.picks['co-amendment-85'] = 'YES';
  await app.openFilled();
  check('it can be put back from anywhere, picks and day too', opened() && !('co-amendment-85' in S.b.picks));
  check('the browser’s own history was never touched', !stepped.length, JSON.stringify(stepped[0]));
  const { persist } = await load('/src/state.ts');
  S.tryMode = null; persist(true); // even with no pretend day on, when the guide's own site would save
  check('nothing was saved or sent', !Object.keys(kept).length && !sent.length, Object.keys(kept).join());
} finally { await vite.close(); }
console.log(bad ? `\n${bad} failed.` : '\nAll passed.');
process.exit(bad ? 1 : 0);
