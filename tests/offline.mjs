/* The offline copy (src/offline.ts, src/sw.js), in real browsers at 390px: a ballot opened once opens again with no
   signal, picks and all; two releases never mix; and the off switch leaves nothing behind.
   npm run build && node tests/offline.mjs       (tests/e2e.mjs runs it too, against a local build, so CI does)
   ENGINES=webkit   one engine; by default Chromium, then WebKit where Playwright's is installed (Safari is what
                    matters most; CI installs only Chromium)
   OFFLINE_PORT=4180   where its own server listens
   SHOTS_DIR=...    where screenshots go (default .tmp/offline-shots)
   It serves dist/ itself, answering the way Vercel does (a missing file is a 404, assets of a past release are gone),
   because "no signal" here is the server really gone, and a release is really swapped under an open phone. Each visit
   is a new browser process on the same profile, as after a phone has thrown the tab away. */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const pw = await import(process.env.PW_PATH || 'playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(process.env.SHOTS_DIR || path.join(ROOT, '.tmp', 'offline-shots'));
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.OFFLINE_PORT || 4180);
const BASE = `http://localhost:${PORT}`;
const DAY = '/?today=2026-10-19';
const NIGHT = '/?today=2026-11-04'; // the polls have closed, so ballots lead with results
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-offline-'));
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };

/* ---------- two releases ---------- */
const A = path.join(ROOT, 'dist');
if (!fs.existsSync(path.join(A, 'offline.json'))) { console.error('offline: run `npm run build` first (no dist/offline.json).'); process.exit(1); }
const release = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'offline.json'), 'utf8')).release;
/* B: another script (it signs the page), another style, and other data (Austin says so). A's own are gone from it. */
const B = path.join(TMP, 'b');
fs.cpSync(A, B, { recursive: true });
{
  let home = fs.readFileSync(path.join(B, 'index.html'), 'utf8');
  for (const [re, more] of [[/\/assets\/(index-[\w-]+)\.js/, '\n;document.documentElement.dataset.rel = "B";'], [/\/assets\/(style-[\w-]+)\.css/, '\n:root { --rel: B; }']]) {
    const [was, stem] = home.match(re);
    const now = was.replace(stem, `${stem.split('-')[0]}-RELEASEB`);
    fs.writeFileSync(path.join(B, now), fs.readFileSync(path.join(B, was), 'utf8') + more);
    fs.rmSync(path.join(B, was));
    home = home.split(was).join(now);
  }
  fs.writeFileSync(path.join(B, 'index.html'), home);
  const f = path.join(B, 'data', 'place-austin-tx.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), label: 'Austin B (Travis County)' }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-offline.mjs'), B]);
}
/* The same guide with the offline copy switched off. */
const OFF = path.join(TMP, 'off');
fs.cpSync(A, OFF, { recursive: true });
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-offline.mjs'), OFF], { env: { ...process.env, OFFLINE_COPY: 'off' } });

/* ---------- the server ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
let site = A;
let hold = () => false; // paths that never answer: a signal too weak to finish
let drop = () => false; // paths whose connection dies
let seen = [];
let server = null;
const sockets = new Set();
const answer = (req, res) => {
  const p = decodeURIComponent(new URL(req.url, BASE).pathname);
  seen.push(p);
  if (hold(p)) return;
  if (drop(p)) { req.socket.destroy(); return; }
  const m = p.match(/^\/results\/2026-11-03\/([A-Z]{2})\.json$/);
  const file = m ? path.join(ROOT, 'tests', 'fixtures', 'results', `${m[1]}.json`) : [path.join(site, p === '/' ? 'index.html' : p), path.join(site, `${p}.html`)].find((f) => f.startsWith(site) && fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file || !fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('<h1>Page not found</h1>'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain', 'Cache-Control': p.startsWith('/data/') ? 'public, max-age=300, must-revalidate' : 'public, max-age=0, must-revalidate', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  res.end(fs.readFileSync(file));
};
async function signal(on) {
  if (on && !server) {
    server = http.createServer(answer);
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((ok, no) => { server.once('error', no); server.listen(PORT, ok); });
  } else if (!on && server) {
    const s = server; server = null;
    const closed = new Promise((ok) => { s.close(ok); });
    for (const x of sockets) x.destroy();
    await closed;
  }
}
const reset = async () => { site = A; hold = drop = () => false; await signal(true); };

/* ---------- a phone ---------- */
async function phone(engine, name) {
  const dir = path.join(TMP, `${engine}-${name}`);
  let ctx = null;
  return {
    async shut() { if (ctx) await ctx.close(); ctx = null; },
    /* A cold open: a new browser process on this phone's profile. */
    async open(url = DAY, init = null) {
      await this.shut();
      ctx = await pw[engine].launchPersistentContext(dir, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
      // Nothing leaves this machine: the site under test is the only host.
      await ctx.route((u) => u.origin !== BASE, (r) => r.abort());
      if (init) await ctx.addInitScript(init);
      const page = ctx.pages()[0] || await ctx.newPage();
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      await page.goto(BASE + url, { timeout: 30_000 });
      return page;
    },
  };
}
const text = async (page, sel) => ((await page.textContent(sel, { timeout: 1000 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
const tap = async (page, sel) => { const l = page.locator(sel).first(); await l.scrollIntoViewIfNeeded(); await l.tap(); await page.waitForTimeout(200); };
const ballot = (page, ms = 15_000) => page.waitForSelector('#plan', { timeout: ms }).then(() => true, () => false);
const place = (page) => text(page, '.mast .place');
const line = (page) => text(page, '.offline');
/* A ballot from the first page, by its ZIP, with nothing filled in for you. */
async function byZip(page, zip) {
  if (await page.$('[data-act="change-place"]')) await tap(page, '[data-act="change-place"]');
  await page.fill('#zip', zip);
  await page.waitForSelector('.door-place, .zip-err', { timeout: 15_000 });
  if (await page.$('.zip-err')) return false;
  if ((await page.getAttribute('#setup [data-act="setup-fill"]', 'aria-checked').catch(() => null)) === 'true') await tap(page, '#setup [data-act="setup-fill"]');
  await tap(page, '[data-act="setup-done"]');
  return ballot(page);
}
/* What the caches hold: a finished copy's release and paths, and every cache's name. */
const store = (page) => page.evaluate(async () => {
  const names = await caches.keys();
  const out = { names, release: '', paths: [], all: [] };
  for (const n of names) {
    const c = await caches.open(n);
    const keys = (await c.keys()).map((r) => r.url.replace(location.origin, ''));
    out.all.push(...keys);
    if (n.startsWith('vg-copy-') && await c.match('/offline.json')) { out.release = n.slice(8); out.paths = keys; }
  }
  return out;
});
/* The copy is saved: this release, with these files. */
async function savedCopy(page, rel, files = []) {
  let s = null;
  for (let i = 0; i < 100; i++) {
    s = await store(page);
    if (s.release === rel && s.names.filter((n) => n.startsWith('vg-copy-')).length === 1 && files.every((f) => s.paths.includes(f)) && await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active)) return s;
    await page.waitForTimeout(150);
  }
  console.log(`  no finished copy of ${rel}: ${JSON.stringify({ names: s.names, release: s.release, n: s.paths.length })}`);
  return null;
}
/* Neither a worker nor a cache. */
const bare = (page) => page.evaluate(async () => !(await navigator.serviceWorker.getRegistrations()).length && !(await caches.keys()).length);
const picks = (page) => page.evaluate(() => { const b = JSON.parse(localStorage.getItem('vg2') || '{"ballots":{}}').ballots; return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.picks])); });
const TX = ['/data/state-TX.json', '/data/place-austin-tx.json'];
const CO = ['/data/state-CO.json', '/data/place-denver-co.json'];
const measureOf = (id) => JSON.parse(fs.readFileSync(path.join(A, 'data', `place-${id}.json`), 'utf8')).items.find((i) => i.kind === 'measure').id;
const M = measureOf('austin-tx');
const showsPick = (page) => page.evaluate((id) => { const r = document.getElementById(`i-${id}`); return !!r && !r.hasAttribute('data-undecided') && /Yes/.test(r.textContent); }, M);
const COPY_LINE = /^No signal\. This is the copy saved on your (phone|computer)\.$/;

async function run(engine) {
  const is = (name, ok, extra) => check(`${engine}: ${name}`, ok, extra);
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${engine}-${name}.png`) });

  /* ---------- one ballot, then no signal ---------- */
  await reset();
  const p1 = await phone(engine, 'one');
  let page = await p1.open();
  await page.waitForSelector('#zip');
  await page.waitForTimeout(1500);
  is('the first page saves nothing and starts no worker', !(await store(page)).names.length && !seen.includes('/sw.js') && !seen.includes('/offline.json'));
  is('a first ballot opens', await byZip(page, '78704'));
  await tap(page, `#i-${M} > [data-act="row"]`);
  await tap(page, `#i-${M} [data-act="pick"][data-v="YES"]`);
  const s1 = await savedCopy(page, release(A), TX);
  is('the ballot is saved on the phone, one whole release', !!s1);
  is('only the guide’s own files are in it, and only this ballot’s data', !!s1 && s1.all.every((f) => /^\/(assets\/|paper\/|favicon|data\/|offline\.json$|$)/.test(f)) && s1.paths.filter((f) => /state-|place-/.test(f)).sort().join() === [...TX].sort().join(), s1 && s1.all.join(' '));
  is('no line about the copy while there’s a signal', !(await page.$('.offline')));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  const looked = await page.evaluate(() => document.querySelector('#plan').textContent);
  await shot(page, '1-online');
  await p1.shut();

  await signal(false);
  const at = Date.now();
  page = await p1.open();
  is('no signal, cold: the ballot opens', await ballot(page) && /^Austin/.test(await place(page)), await place(page));
  console.log(`  ${engine}: it took ${Date.now() - at} ms from a closed browser`);
  is('no signal: the pick is there', await showsPick(page));
  is('no signal: one calm line says it’s the copy', COPY_LINE.test(await line(page)), await line(page));
  is('no signal: the plan reads as it did', (await page.evaluate(() => document.querySelector('#plan').textContent)) === looked);
  await page.evaluate(() => document.fonts.ready);
  const faces = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')));
  is('no signal: in its own type, on its own paper', faces.includes('Archivo') && faces.includes('Source Serif 4') && await page.evaluate(() => new Promise((res) => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = '/paper/plan-top.webp'; })), faces.join());
  await shot(page, '2-offline-ballot');
  await page.evaluate((id) => document.getElementById(`i-${id}`).scrollIntoView({ block: 'center' }), M);
  await page.waitForTimeout(400);
  await shot(page, '3-offline-pick');
  await tap(page, '[data-fk="bar-cheat"]');
  is('no signal: My plan opens, with the pick on the cheat sheet', /Yes/.test(await text(page, '#r-cheat')) && await page.isVisible('#r-cheat'));
  await page.waitForTimeout(500);
  await shot(page, '4-offline-plan');
  await tap(page, '[data-fk="bar-back"]');

  /* ---------- what was never opened ---------- */
  is('never opened: it says so kindly', !(await byZip(page, '98101')) && /^That ballot isn’t saved on your (phone|computer) yet\. Open it once when you have a signal, and it will be here after that\.$/.test(await text(page, '.zip-err')), await text(page, '.zip-err'));
  is('never opened: the saved ballot is still one tap away', /Austin ballot is saved/.test(await text(page, '.door-saved')));
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, '5-offline-never-opened');
  await tap(page, '[data-act="saved-open"]');
  is('never opened: and it opens', await ballot(page) && await showsPick(page));
  is('no signal: nothing threw', !page.errors.length, page.errors.join(' | '));
  // The example ballot (?try=example) is never saved, so with no signal it doesn't promise to be here next time.
  const example = await page.context().newPage();
  await example.goto(`${BASE}/?try=example`, { timeout: 30_000 });
  await example.waitForSelector('.zip-err', { timeout: 15_000 }).catch(() => {});
  is('no signal: the example says it isn’t here, and never that it will be', /^That ballot isn’t on your (phone|computer)\. Open it when you have a signal\.$/.test(await text(example, '.zip-err')) && !(await example.$('#zip')), await text(example, '.zip-err'));
  await example.close();

  // The signal comes back while the page is open: that ballot can now be had.
  await signal(true);
  await byZip(page, '98101').catch(() => false);
  await page.waitForFunction(() => /Seattle/.test(document.querySelector('.door-place, .mast .place')?.textContent || ''), null, { timeout: 20_000 }).catch(() => {});
  is('back online: the ballot that wasn’t saved opens, on today’s page', /Seattle/.test(await text(page, '.door-place, .mast .place')) && !(await page.evaluate(() => document.documentElement.dataset.kept)), await text(page, '.front'));

  /* ---------- a second place ---------- */
  page = await p1.open();
  await ballot(page);
  await byZip(page, '80205');
  is('a second place joins the copy, beside the first', !!(await savedCopy(page, release(A), [...TX, ...CO])));
  await p1.shut();
  await signal(false);
  page = await p1.open();
  is('no signal: the last ballot opened is the second place', await ballot(page) && /^Denver/.test(await place(page)), await place(page));
  is('no signal: the first opens from its ZIP, with its pick', await byZip(page, '78704') && /^Austin/.test(await place(page)) && await showsPick(page), await text(page, '.zip-err'));

  /* ---------- a new release ---------- */
  await signal(true);
  site = B;
  page = await p1.open();
  is('a new release: the next open is the new one, script and data', await ballot(page) && (await page.evaluate(() => document.documentElement.dataset.rel)) === 'B' && /^Austin B/.test(await place(page)) && !(await page.$('.offline')), await place(page));
  is('a new release: the pick came along', await showsPick(page));
  const sB = await savedCopy(page, release(B), [...TX, ...CO]);
  is('a new release: its copy replaces the old, both ballots in it, nothing of the old left', !!sB && !sB.all.some((f) => /\/assets\/(index|style)-(?!RELEASEB)/.test(f) && !fs.existsSync(path.join(B, f))), sB && sB.names.join());
  await p1.shut();
  await signal(false);
  page = await p1.open();
  is('a new release: with no signal it’s the new one, whole', await ballot(page) && (await page.evaluate(() => `${document.documentElement.dataset.rel} ${getComputedStyle(document.documentElement).getPropertyValue('--rel').trim()}`)) === 'B B' && /^Austin B/.test(await place(page)) && await showsPick(page), await place(page));

  /* ---------- a release that only half arrives ---------- */
  await reset();
  const p2 = await phone(engine, 'half');
  page = await p2.open();
  await byZip(page, '78704');
  await savedCopy(page, release(A), TX);
  const whole = async (name) => is(name, await ballot(page) && !(await page.evaluate(() => document.documentElement.dataset.rel)) && /^Austin$/.test((await place(page)).replace(/ \(.*/, '')) && COPY_LINE.test(await line(page)), `${await place(page)} / ${await line(page)}`);
  await p2.shut();
  site = B;
  drop = (p) => p.startsWith('/assets/');
  page = await p2.open();
  await whole('the new page came but not its script: the old copy opens, whole');
  await p2.shut();
  drop = (p) => p.startsWith('/data/') || p === '/offline.json';
  page = await p2.open();
  await page.waitForSelector('.offline', { timeout: 15_000 }).catch(() => {});
  await whole('the new page and script came but not the data: the old copy opens, whole');
  is('and its address is clean', !/saved/.test(page.url()), page.url());
  await p2.shut();
  drop = () => false;
  hold = () => true;
  const t = Date.now();
  page = await p2.open();
  await whole('a signal too weak to answer: the copy opens');
  is('within a few seconds', Date.now() - t < 9000, `${Date.now() - t} ms`);
  // The signal comes back: the new guide is saved, then offered, and never swapped in under the voter.
  hold = () => false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('[data-act="latest"]', { timeout: 40_000 }).catch(() => {});
  is('the signal is back: the page stays, and offers the new guide', /^You’re back online\. Open the latest guide$/.test(await line(page)) && !(await page.evaluate(() => document.documentElement.dataset.rel)), await line(page));
  await shot(page, '6-back-online');
  await tap(page, '[data-act="latest"]').catch(() => {});
  await page.waitForFunction(() => document.documentElement.dataset.rel === 'B' && document.querySelector('#plan'), null, { timeout: 15_000 }).catch(() => {});
  is('and a tap opens it', /^Austin B/.test(await place(page)) && !(await page.$('.offline')), await place(page));

  /* ---------- a signal that comes and goes ---------- */
  await reset();
  const p5 = await phone(engine, 'flicker');
  page = await p5.open();
  await byZip(page, '78704');
  await byZip(page, '80205');
  await savedCopy(page, release(A), [...TX, ...CO]);
  await p5.shut();
  drop = (p) => p.startsWith('/data/') || p === '/offline.json';
  page = await p5.open(`${DAY}&place=austin-tx`);
  await page.waitForSelector('.offline', { timeout: 15_000 }).catch(() => {});
  is('a city page’s button on a signal too weak for the data: the copy opens with that city found, not at the last ballot', await page.waitForFunction(() => /Austin/.test(document.querySelector('.door-place')?.textContent || ''), null, { timeout: 15_000 }).then(() => true, () => false) && COPY_LINE.test(await line(page)), `${await text(page, '.door-place')} / ${await line(page)}`);
  await p5.shut();
  drop = () => false;
  await signal(false);
  page = await p5.open();
  await ballot(page);
  site = B;
  await signal(true);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('[data-act="latest"]', { timeout: 40_000 }).catch(() => {});
  await signal(false);
  const from = await place(page), to = /^Austin/.test(from) ? ['80205', /^Denver/] : ['78704', /^Austin B/];
  await byZip(page, to[0]).catch(() => false);
  await page.waitForFunction(() => document.documentElement.dataset.rel === 'B' && document.querySelector('#plan'), null, { timeout: 15_000 }).catch(() => {});
  is('the signal came back, saved a new release and went again: the other saved ballot still opens, from the new copy', to[1].test(await place(page)) && !!(await page.evaluate(() => document.documentElement.dataset.kept)), `${from} to ${await place(page)} / ${await text(page, '.zip-err')}`);
  await signal(true);
  await p5.shut();

  /* ---------- the last results ---------- */
  await reset();
  const p3 = await phone(engine, 'results');
  page = await p3.open(NIGHT);
  await byZip(page, '78704');
  await page.waitForFunction(() => /%/.test(document.querySelector('#r-ballot')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {});
  const counts = (pg) => pg.evaluate(() => (document.querySelector('#r-ballot').textContent.match(/\d+(\.\d+)?%/g) || []).join());
  const had = await counts(page);
  is('results: they show online', had.length > 0);
  await savedCopy(page, release(A), TX);
  is('results: kept apart from the copy, one file a state', (await store(page)).all.filter((f) => f.startsWith('/results/')).join() === '/results/TX');
  await p3.shut();
  await signal(false);
  page = await p3.open(NIGHT);
  await ballot(page);
  await page.waitForFunction(() => /%/.test(document.querySelector('#r-ballot')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {});
  is('results: with no signal, the last ones seen, the same numbers', had.length > 0 && (await counts(page)) === had);
  is('results: and it says they weren’t checked just now', /These are the last numbers we read\./.test(await text(page, '#app')));
  await shot(page, '7-offline-results');

  /* ---------- the pages for search engines ---------- */
  await signal(true);
  seen = [];
  page = await p3.open('/austin-tx');
  is('a page for search engines comes from the network, as it is', seen.includes('/austin-tx') && /^Austin/.test(await text(page, 'h1')) && !(await page.evaluate(() => document.documentElement.dataset.kept)) && !(await store(page)).all.some((f) => /austin-tx$/.test(f)));

  /* ---------- the off switch ---------- */
  site = OFF;
  page = await p3.open(DAY);
  await ballot(page);
  for (let i = 0; i < 100 && !(await bare(page)); i++) await page.waitForTimeout(150);
  is('switched off: the next open leaves no worker and no copy', await bare(page), `${JSON.stringify((await store(page)).names)} ${await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => [r.installing, r.waiting, r.active].map((w) => w && w.state).join()).join(' ; '))}`);
  is('switched off: the guide opens and the picks stay', /^Austin/.test(await place(page)) && 'TX|austin-tx' in await picks(page));
  await p3.shut();
  page = await p3.open(DAY);
  await ballot(page);
  await page.waitForTimeout(1500);
  is('switched off: it stays off', await bare(page));
  await p3.shut();
  page = await p3.open(NIGHT);
  await ballot(page);
  await page.waitForFunction(() => /%/.test(document.querySelector('#r-ballot')?.textContent || ''), null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(800);
  // WebKit, closed this soon after, can come back with the worker it had just dropped (about half the runs, Dec 28); the page
  // drops it again, as it does for a phone that missed the first time.
  for (let i = 0; i < 100 && !(await bare(page)); i++) await page.waitForTimeout(150);
  is('switched off: results show, and none are kept', (await counts(page)).length > 0 && await bare(page), JSON.stringify((await store(page)).names));

  /* ---------- the iPhone app ---------- */
  await p3.shut();
  await reset();
  seen = [];
  const p4 = await phone(engine, 'app');
  page = await p4.open(DAY, 'Object.defineProperty(window, "webkit", { value: { messageHandlers: { kevinhg: { postMessage() {} } } } });');
  await byZip(page, '78704');
  await page.waitForTimeout(2000);
  is('in the iPhone app none of it runs, and nothing complains', !(await store(page)).names.length && !seen.includes('/sw.js') && !seen.includes('/offline.json') && !page.errors.length, page.errors.join(' | '));
  for (const p of [p1, p2, p3, p4, p5]) await p.shut();
}

try {
  for (const engine of (process.env.ENGINES || 'chromium,webkit').split(',')) {
    if (!fs.existsSync(pw[engine].executablePath()) && !process.env.ENGINES) {
      if (engine === 'webkit') { console.log('SKIP  webkit isn’t installed here (npx playwright install webkit)'); continue; }
    }
    await run(engine);
  }
} finally {
  await signal(false);
  fs.rmSync(TMP, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\noffline tests: ${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
