/* End-to-end pass at 380px, using the repo's own playwright (npm ci, then npx playwright install chromium).
   BASE=http://localhost:4173 node tests/e2e.mjs        (vite preview must be running)
   BASE=https://<deploy>.vercel.app node tests/e2e.mjs  (a Vercel preview or production)
   SHOTS_DIR=...   where screenshots go (default .tmp/e2e-shots, gitignored; shots/ holds the committed reference set)
   VERCEL_AUTOMATION_BYPASS_SECRET=...  only if Deployment Protection is on for the deployment under test
   SENTRY_E2E=1   the crash-report checks fail, rather than skip, when the build has no VITE_SENTRY_DSN (CI
                  and scripts/ship.sh set it and build with a test DSN; Vercel's builds carry the real one)
   Exits non-zero on any failed check or console error.

   Rewritten Oct 19 2026 for the ledger. The model contracts (link formats, restore results,
   rank order, district filtering, bulk fills) are also checked without a browser in
   tests/model.mjs; this file checks that the screens and taps carry them. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loud, onlyFoot, OWN, told } from './loud.mjs';
import { uncounted } from './uncounted.mjs';
const { chromium } = await import(process.env.PW_PATH || 'playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(process.env.SHOTS_DIR || path.join(ROOT, '.tmp', 'e2e-shots'));
fs.mkdirSync(SHOTS, { recursive: true });
const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
const TODAY = process.env.TODAY || '2026-10-19';
const W = 380;
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
/* The copy pass (Oct 19): the paywall note's words, from the copy table. */
const PW_NOTE_RE = /behind a paywall, so we couldn’t read/i;

/* Sentry's ingest, the real DSN's host or the test one's (o0.ingest.us.sentry.io). */
const isSentry = (u) => /(^|\.)sentry\.io$/i.test(u.hostname);

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok, extra }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`); };

/* The offline copy (tests/offline.mjs), the page as the iPhone app opens it (tests/app.mjs), the guide once its
   election is over (tests/after.mjs), the next one's ballot (tests/later.mjs) and your place after a reload
   (tests/reload.mjs): suites of their own, on the build in dist/, so only on a local run. The three that drive one
   page at a time go beside the checks below, one after another. The other two open several pages at once, which took
   frames from the motion checks when they ran beside them (Dec 31), so they wait until these are done. The end of this
   file reads what each said. */
const SUITES = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) ? [
  { name: 'offline', file: 'offline.mjs', beside: true },
  { name: 'the iPhone app', file: 'app.mjs' },
  { name: 'after the election', file: 'after.mjs', beside: true },
  { name: 'the election after it', file: 'later.mjs' },
  { name: 'a reload keeps your place', file: 'reload.mjs', beside: true },
] : [];
let suite = null;
// Stopped or crashed, this leaves no suite running (and holding its port).
process.on('exit', () => suite?.kill());
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => process.exit(code));
const runSuite = ({ file }) => new Promise((done) => {
  const t0 = Date.now();
  let out = '', err = '';
  suite = spawn(process.execPath, [path.join(ROOT, 'tests', file)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SHOTS_DIR: path.join(SHOTS, 'offline') } });
  suite.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  suite.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  suite.on('error', (e) => { err += `\n${e}\n`; });
  suite.on('close', (status, signal) => done({ status, out: `${out}\n${err}${signal ? `\nError: stopped by ${signal}` : ''}`, secs: Math.round((Date.now() - t0) / 1000) }));
});
const ran = new Map();
const beside = (async () => { for (const s of SUITES.filter((x) => x.beside)) ran.set(s, await runSuite(s)); })();

const browser = await chromium.launch();
async function newPage(opts = {}) {
  // No service worker in any check here (src/sw.js): a request one answers never reaches page.route. The offline
  // copy has its own checks (tests/offline.mjs).
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: W, height: 820 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, ...opts });
  // The bypass header goes only to the site under test, never to the Census lookup.
  if (BYPASS) await ctx.route((u) => u.origin === new URL(BASE).origin, (route) => route.continue({ headers: { ...route.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
  // Nothing a check does may land in Kevin's form: its response sheet is the pipeline's queue. The report
  // sheet's own checks catch the post with page.route, which comes before this.
  await ctx.route('https://docs.google.com/forms/**/formResponse*', (route) => route.abort());
  // Nor in Kevin's Sentry: a check that throws on purpose must never file a crash report there. The crash
  // report checks catch the envelopes with page.route (catchCrash), which comes before this.
  await ctx.route(isSentry, (route) => route.abort());
  // Nor in either count of visits. The visit-count checks answer for both themselves.
  await uncounted(ctx);
  // Nor Kevin's form script's request status, nor a request's branch preview (src/model/adds.ts): the checks that
  // read them answer with fixtures (fakeAdds), which come before this.
  await ctx.route('https://script.google.com/macros/**', (route) => route.abort());
  await ctx.route(/^https:\/\/voting-guide-git-src-[a-z]{12}-kevinhg\.vercel\.app\//, (route) => route.abort());
  await ctx.route(/^https:\/\/voting-guide-git-gabby-city-\d{5}(-\d)?-kevinhg\.vercel\.app\//, (route) => route.abort());
  // Nor the live results Worker (src/results.ts, Nov 3): every page reads a results file once its polls close, so each
  // gets one marked `test`, which the page ignores. The results checks serve tests/fixtures/results/ with page.route.
  await ctx.route((u) => /^\/results\/2026-11-03\/[A-Z]{2}\.json$/.test(u.pathname), (route) => {
    const st = route.request().url().match(/([A-Z]{2})\.json/)[1];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ election: '2026-11-03', state: st, generated: '2026-11-04T00:00:00Z', test: true, sources: [], items: {} }) });
  });
  const page = await ctx.newPage();
  page.errors = [];
  // Only our own origin counts: another site's trouble is not a bug in the guide.
  page.on('console', (m) => { if (m.type() === 'error' && (!m.location().url || m.location().url.startsWith(new URL(BASE).origin))) page.errors.push(m.text()); });
  page.on('pageerror', (e) => page.errors.push(e.message));
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
/* A tap. An element redrawn under it (the page repainting as a lookup or the network answers) is tried again,
   twice at most: two production runs after #36 crashed here on "not attached" and "not stable" (Oct 28), with
   every check passing up to the crash. Anything else still fails at once. */
const tap = async (page, sel) => {
  for (let i = 0; ; i++) {
    try { const l = page.locator(sel).first(); await l.scrollIntoViewIfNeeded(); await l.tap(); break; } catch (e) {
      if (i >= 2 || !/not attached|not stable/.test(String(e))) throw e;
      console.log(`RETRY  ${sel}: ${String(e).split('\n')[0]}`);
      await page.waitForTimeout(300);
    }
  }
  await page.waitForTimeout(140);
};
/* The first page: steps 1 and 2 together. A complete ZIP looks itself up as it's typed. */
async function openZip(page, zip, query = '') {
  await page.goto(`${BASE}/?today=${TODAY}${query}`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', zip);
}
/* The fill switch starts on for a new ballot (Kevin, Oct 20). Checks that aren't about the fill turn it
   off first, so they see the ballot as it always was. */
const FILL_SW = '#setup [data-act="setup-fill"]';
async function fillOff(page) {
  // A "try as" ballot, and one whose election is over, have no such switch: nothing to turn off.
  if (!(await turnsUp(page, FILL_SW))) return;
  // A ZIP still looking itself up repaints step 2 when it lands, which can swap the switch out from under
  // a tap (CI, Oct 20): try again until it reads off.
  for (let i = 0; i < 4; i++) {
    if ((await page.getAttribute(FILL_SW, 'aria-checked').catch(() => null)) !== 'true') return;
    await tap(page, FILL_SW).catch(() => page.waitForTimeout(200));
  }
}
/* "Show my ballot", with both switches off, shows the ballot as it always was (it waits for the
   ZIP's lookup itself). A ballot already showing needs nothing. */
async function plainSetup(page) {
  await fillOff(page);
  await tap(page, '[data-act="setup-done"]');
}
async function throughSetup(page) {
  await page.waitForSelector('#plan, [data-act="setup-done"]', { timeout: 15000 });
  if (!(await page.$('#plan'))) await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
}
async function openBallot(page, zip, query = '') {
  await openZip(page, zip, query);
  await throughSetup(page);
  await page.waitForTimeout(150);
}
/* The ballot's Edit sheet ("Endorsements: ... · Edit"): step 2's controls. Its Done (data-fk sheet-x) applies
   the two switches. */
async function edit(page) { await tap(page, '[data-act="picks"]'); await page.waitForSelector('.sheet-panel.picks'); }
async function editFill(page) {
  await edit(page);
  await tap(page, '.sheet-panel [data-act="setup-fill"]');
  const n = Number(((await text(page, '.sheet-panel [data-act="setup-fill"] small')).match(/^(\d+)/) || [])[1] || 0);
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  return n;
}
/* The menu: a sheet the bar's "☰ N of M" opens, and from 1180px a rail in the left margin too. */
async function menu(page) { await tap(page, '.foot [data-act="toc"]'); await page.waitForSelector('.sheet-panel.toc'); }
/* The menu's "Next up": the rail's where it shows, else the sheet's. */
async function next(page) {
  if (await page.$('.rail [data-act="next"]')) { await tap(page, '.rail [data-act="next"]'); return; }
  await menu(page);
  await tap(page, '.sheet-panel [data-act="next"]');
}
const focusedFk = (page) => page.evaluate(() => document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fk || '' : '');
const linkHere = (url) => url.replace(/^https?:\/\/[^/]+/, BASE).replace('/#', `/?today=${TODAY}#`);
/* The words of something that should be there, or on its way: it gets Playwright's whole 30 seconds to come, then reads
   as ''. For something that should not be there, use turnsUp, or the check sits out all 30 just to pass. */
const text = async (page, sel) => ((await page.textContent(sel).catch((e) => {
  if (e.name === 'TimeoutError') console.log(`WAITED  30 seconds for ${sel}, which never came. If it is meant to be absent, ask turnsUp instead.`);
  return '';
})) || '').replace(/\s+/g, ' ').trim();
/* Something that should not be there: looks for it for LOOK milliseconds, so one that comes late is still caught, and
   hands back what it says ('' when it never came). With `re`, only words that match count. The page raises a toast in
   the same breath as the change it is about, and a toast that has faded keeps its words, so two seconds after the page
   has settled is a long look. */
const LOOK = 2000;
async function turnsUp(page, sel, re = null) {
  try {
    const seen = await page.waitForFunction(([q, src, flags]) => {
      for (const el of document.querySelectorAll(q)) {
        const words = el.textContent.replace(/\s+/g, ' ').trim();
        if (src === null || new RegExp(src, flags).test(words)) return words || '(there, with no words)';
      }
      return false;
    }, [sel, re && re.source, re ? re.flags : ''], { timeout: LOOK });
    return await seen.jsonValue();
  } catch (e) {
    if (e.name === 'TimeoutError') return '';
    throw e;
  }
}
/* Step 2's one line (Kevin, Oct 28): its link opens the sources sheet, which holds the counts now. */
const ONE_LINE = 'Pick a group above, or choose individual sources.';
/* The top of the sources sheet, opened from step 2's link (or the Edit sheet's): its counts and date, and
   whose picks; then Escape back. */
async function sheetTop(page, scope = '#setup') {
  await tap(page, `${scope} [data-fk="cov-src"]`);
  await page.waitForSelector('.sheet-panel .s-cov');
  const top = { cov: await text(page, '.sheet-panel .s-cov'), mine: await text(page, '.sheet-panel .s-mine') };
  await page.keyboard.press('Escape');
  await settle(page);
  return top;
}
/* Motion (Oct 20): a jump glides for about a third of a second and a sheet slides away in a fifth;
   under "Hide races I've decided" a decided row waits a beat (data-beat), then folds away.
   Wait until the page has stopped scrolling and nothing is on its way out. */
const settle = (page) => page.evaluate(() => new Promise((res) => {
  let last = -1, same = 0;
  const t0 = performance.now();
  const f = () => {
    const y = window.scrollY;
    same = y === last && !document.querySelector('.sheet-ghost, .ob-gone, .row-gone, .sec-gone, [data-beat]') ? same + 1 : 0;
    last = y;
    if (same >= 4 || performance.now() - t0 > 4000) res(); else requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}));
/* Open a row (an item id, or "q:<group key>") by tapping its header. */
async function openRow(page, id) {
  const sel = id.startsWith('q:') ? `.row[data-q="${id.slice(2)}"]` : `#i-${id}`;
  if (!(await page.$(`${sel}.is-open`))) await tap(page, `${sel} > [data-act="row"]`);
}
/* A finished section folds to one band; tap it to open it again. */
async function unfold(page, sec) {
  if (await page.$(`#sec-${sec}.folded`)) await tap(page, `#sec-${sec} [data-act="sec"]`);
}
/* No visible block in the plan strip runs past about 40 words. */
async function planWalls(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('#plan p, #plan li').forEach((el) => {
      if (!el.getClientRects().length) return;
      const n = el.innerText.trim().split(/\s+/).filter(Boolean).length;
      if (n > 40) out.push(`${n}w: ${el.innerText.trim().slice(0, 60)}`);
    });
    return out;
  });
}
/* Kevin: no all caps. Nothing visible may use text-transform: uppercase. */
async function upperCased(page) {
  return page.evaluate(() => [...document.querySelectorAll('body *')]
    .filter((el) => el.getClientRects().length && getComputedStyle(el).textTransform === 'uppercase' && el.textContent.trim())
    .map((el) => `${el.tagName.toLowerCase()}.${el.className}: ${el.textContent.trim().slice(0, 30)}`).slice(0, 5));
}
const noSideScroll = async (page, label) => {
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  check(`${label}: no sideways page scroll at ${W}px`, w <= W, `scrollWidth ${w}`);
};
const noErrors = (page, label) => check(`${label}: no console errors`, page.errors.length === 0, page.errors.slice(0, 3).join(' | '));
const small44 = (page, scope) => page.$$eval(`${scope} button`, (els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && r.height < 43.5; }).map((e) => `${e.dataset.act || e.className}:${Math.round(e.getBoundingClientRect().height)}`));
/* The report sheet (Oct 21) posts into Kevin's Google Form. Its checks catch the post here, so nothing is
   ever sent: `fail` makes the next one fail like a dropped connection, holdNext() keeps the next one out
   until release() (held past 15 seconds, the page gives up on it, and answering it then just fails
   quietly here). */
const FORM_IDS = ['entry.90887649', 'entry.628621310', 'entry.780704302', 'entry.1986493507', 'entry.2040687555'];
async function catchForm(page) {
  const c = { list: [], fail: false, hold: null, release: () => {} };
  c.holdNext = () => { c.hold = new Promise((res) => { c.release = res; }); };
  await page.route('https://docs.google.com/forms/**/formResponse*', async (route) => {
    c.list.push(new URLSearchParams(route.request().postData() || ''));
    if (c.hold) { await c.hold; c.hold = null; }
    try {
      if (c.fail) await route.abort('internetdisconnected');
      else await route.fulfill({ status: 200, contentType: 'text/html', body: '' });
    } catch { /* the page already gave up on it */ }
  });
  return c;
}
const rfVals = (page) => page.$$eval('.sheet-panel.shelf [data-rf]', (els) => Object.fromEntries(els.map((e) => [e.dataset.rf, e.value])));
const SEND = '.sheet-panel.shelf button[type="submit"]';
/* The shelf's "We'll send along" list, as it reads. */
const alongOf = (page) => page.$$eval('.sheet-panel.shelf .rp-along li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
// The report form for the page as a whole: in How this guide works since Dec 27, when the foot's own link became the board's.
const openReport = async (page, foot = '#r-trust', press = (s) => tap(page, s)) => {
  await press(`${foot} [data-fk="help-how"]`);
  await page.waitForSelector('.sheet-panel.shelf[data-kind="how"]');
  await press('.sheet-panel.shelf [data-fk="how-report"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
};
/* What a post carries, decoded, to look for anything that must never go along. */
const postText = (p) => [...p.values()].join('\n');

/* ---------- the front door ---------- */
const SETUP = '[data-act="setup-done"]';
/* What a lookup in Congress District 6 and Senate District 28 sets on Aurora's ballot (the mocks below). */
const AURORA_SET = 'Set from your address: U.S. House of Representatives, District 6 · Regent of the University of Colorado, District 6.';
const savedVG = (page) => page.evaluate(() => localStorage.getItem('vg2'));
/* After an address lookup on a ballot with district maps: the Census's answers, then every map folded in. */
async function mapsSettled(page, timeout = 10000) {
  await page.waitForSelector('.addrbox .addr-set', { timeout }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.addrbox [data-pending]'), null, { timeout }).catch(() => {});
  await page.waitForTimeout(100);
}
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await shot(page, '00-start');
  await page.fill('#zip', '802');
  await tap(page, SETUP);
  check('Start: a short ZIP says what is wrong', /5 digits/.test(await text(page, '.zip-err')) && (await focusedFk(page)) === 'zip', `${await text(page, '.zip-err')} / ${await focusedFk(page)}`);
  await page.fill('#zip', '8020');
  check('Start: typing again takes the message away', !(await page.$('.zip-err')));
  await noSideScroll(page, 'Start');
  noErrors(page, 'Start');
  await ctx.close();
}

/* ---------- the first page (Oct 20, round 3): steps 1 and 2 together from the start ---------- */
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => /\d+ cities/.test(document.querySelector('[data-fk="browse"]')?.textContent || ''), null, { timeout: 15000 });
  await shot(page, '00b-first-page');
  check('First page: the kicker says voting is underway, with Election Day from the data, its source a superscript 1', (await text(page, '.front .dateline')) === 'Voting is underway in every state.1 Election Day is Tue, Nov 3.'
    && (await page.getAttribute('.front .dateline sup.cite a', 'href')) === 'https://electioninnovation.org/research/dates-for-2026-early-in-person-and-mail-voting/' && (await page.getAttribute('.front .dateline sup.cite a', 'aria-label')) === 'Source 1: Center for Election Innovation & Research', await text(page, '.front .dateline'));
  check('First page: the headline is Kevin’s line', (await text(page, '.front h1')) === 'Quickly make your voting plan.');
  const ticks = await page.$$eval('.ticks li', (els) => els.map((e) => e.textContent.trim()));
  check('First page: three ticked lines', ticks.join('|') === 'Plain English|Full local details|Pick by endorsements or party', ticks.join('|'));
  check('First page: steps 1 and 2 show together before any ZIP, with one "Show my ballot" and no Next', (await text(page, 'label[for="zip"]')) === '1Where do you vote?' && (await text(page, '#su-h')) === '2Pick by endorsements or party'
    && (await text(page, SETUP)) === 'Show my ballot' && (await page.$$('.front button.bigbtn')).length === 1 && !(await page.$('form[data-form="zip"] button')), `${await text(page, 'label[for="zip"]')} | ${await text(page, '#su-h')}`);
  check('First page: steps 1 and 2 sit on the pad’s sheet, with "Show my ballot" at its foot', !!(await page.$('.pad.door > .sheet-top')) && !!(await page.$('.pad.door #zip')) && !!(await page.$('.pad.door #su-h')) && !!(await page.$(`.pad.door > ${SETUP}`)));
  const pressed = (k) => page.getAttribute(`#setup [data-act="chip"][data-k="${k}"]`, 'aria-pressed');
  check('First page: before a ZIP, Newspapers and guides is on, the groups and unions off, no party, no counts', (await pressed('papers')) === 'true' && (await pressed('progressive')) === 'false' && (await pressed('conservative')) === 'false' && (await pressed('unions')) === 'false'
    && (await text(page, '#setup [data-fk="chip-party"]')) === 'A party' && !(await page.$('.su-src')));
  check('First page: the switches read "Fill in my ballot with their picks" (on to start) and "Hide races I’ve decided" (off)', (await text(page, '[data-act="setup-fill"] b')) === 'Fill in my ballot with their picks' && (await text(page, '[data-act="setup-only"] b')) === 'Hide races I’ve decided'
    && (await page.getAttribute('[data-act="setup-fill"]', 'aria-checked')) === 'true' && (await page.getAttribute('[data-act="setup-only"]', 'aria-checked')) === 'false');
  check('First page: before a ZIP, the fill switch says what it does', (await text(page, '[data-act="setup-fill"] small')) === 'Fills the races where they agree. Races where picks split stay open.', await text(page, '[data-act="setup-fill"] small'));
  check('First page: "Use my address for a more exact ballot", on one line at phone width', (await text(page, '.front [data-act="addr-open"]')) === 'Use my address for a more exact ballot'
    && (await page.$eval('.front [data-act="addr-open"]', (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; })) === 1, await text(page, '.front [data-act="addr-open"]'));
  const fine = await page.$$eval('.front .door-foot .foot-line', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  const cities = new Set(Object.entries(await page.evaluate(() => fetch('/data/index.json').then((r) => r.json()).then((i) => i.places))).map(([id, p]) => (p.state === 'DC' ? 'DC' : /^nyc-/.test(id) ? 'NYC' : /^austin-(williamson-|hays-)?tx$/.test(id) ? 'Austin' : id))).size;
  check('First page: the small print is two lines: the cities, then the four things you can do (Kevin, Oct 21 evening: Support takes the coffee line\'s place)', fine.length === 2 && fine[0] === `Covers ${cities} cities where Kevin HG’s friends live.` && fine[1] === 'How this guide works · Bug or idea? · Request a city · Support', `${fine.join(' / ')} (index says ${cities})`);
  check('First page: Kevin HG links to kevinhg.com, and Bug or idea? to his board, the two links out in the small print', (await text(page, '.door-foot .fine a[href="https://kevinhg.com"]')) === 'Kevin HG' && (await text(page, '.door-foot .fine a[href="https://next.kevinhg.com/vote/new?what=bug&at=First%20page"][target="_blank"]')) === 'Bug or idea?' && (await page.$$('.door-foot .fine a')).length === 2);
  const doorKinds = await page.$$eval('.door-foot .fine [data-act="shelf"]', (els) => els.map((e) => `${e.dataset.fk}=${e.dataset.kind}`));
  check('First page: the city count and three of the four links each open the shelf (Oct 21)', doorKinds.join('|') === 'browse=cities|help-how=how|help-city=city|help-support=support', doorKinds.join('|'));
  check('First page: nothing in all caps', (await upperCased(page)).length === 0);
  const pile = await page.$eval('.pile', async (p) => {
    const img = p.querySelector('img'); img.loading = 'eager'; await img.decode().catch(() => {});
    const b = p.getBoundingClientRect(), i = img.getBoundingClientRect();
    // The bottom row the band shows, read from the image: how many of the columns on screen are bare desk.
    const k = img.naturalWidth / i.width, c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const y = Math.floor((b.bottom - i.top) * k) - 1, x0 = Math.max(0, Math.round((b.left - i.left) * k)), x1 = Math.min(c.width, Math.round((b.right - i.left) * k));
    const row = g.getImageData(x0, y, x1 - x0, 1).data; let bare = 0; for (let x = 0; x < x1 - x0; x++) if (row[x * 4 + 3] < 200) bare++;
    return { band: Math.round(b.bottom + scrollY), page: document.documentElement.scrollHeight, bare, cols: x1 - x0 };
  });
  check('First page: the paper states sit on the bottom edge and run off it, with no desk under them', pile.band === pile.page && pile.cols > 1000 && pile.bare === 0, JSON.stringify(pile));
  await noSideScroll(page, 'First page');
  await tap(page, '[data-fk="browse"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="cities"]');
  check('First page: the city count opens the list of places in the shelf', (await page.$$('.sheet-panel.shelf .browse-list [data-act="choose-place"]')).length > 30 && (await text(page, '.sheet-panel.shelf #sh-h')) === 'Cities in the guide' && (await text(page, '.sheet-panel.shelf .sh-lede')) === 'Pick a place to open its ballot.');
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('First page: Close takes the list away, focus back on the count', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'browse', await focusedFk(page));

  // Choices before a ZIP: a chip, a party from every party the guide covers, the fill switch.
  await tap(page, '#setup [data-act="chip"][data-k="progressive"]');
  check('Before a ZIP: a chip turns on', (await pressed('progressive')) === 'true');
  await tap(page, '#setup [data-fk="chip-party"]');
  const pre = await page.$$eval('#setup [data-act="party-set"]', (els) => els.map((e) => e.dataset.p));
  const covered = await page.evaluate(() => fetch('/data/index.json').then((r) => r.json()).then((i) => i.parties));
  check('Before a ZIP: "A party" lists the parties the guide covers', pre.length > 2 && JSON.stringify(pre) === JSON.stringify(covered) && pre.includes('Working Families') && pre.includes('Republican'), pre.join(', '));
  await tap(page, '#setup [data-act="party-set"][data-p="Working Families"]');
  check('Before a ZIP: a party turns on', (await text(page, '#setup [data-fk="chip-party"]')) === 'Working Families Party' && (await page.getAttribute('#setup [data-fk="chip-party"]', 'aria-pressed')) === 'true');
  check('Before a ZIP: the fill switch is on', (await page.getAttribute('[data-act="setup-fill"]', 'aria-checked')) === 'true');
  check('Before a ZIP: nothing is saved', (await savedVG(page)) === null);

  // The fifth digit finds the place and the counts; the choices carry over.
  await page.locator('#zip').focus();
  await page.fill('#zip', '7870');
  check('Four digits: no place yet', !(await page.$('.door-place')) && !(await page.$('.su-src')));
  await page.keyboard.type('4');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  await shot(page, '00c-steps-1-2');
  check('Five digits: the place shows under the ZIP box', (await text(page, '.door-place')) === 'Austin, Texas · 78704' && !(await page.$('.door-place [data-act]')), await text(page, '.door-place'));
  check('Five digits: and step 2’s one line, to every source', (await text(page, '#setup .su-src')) === ONE_LINE && !!(await page.$('#setup .su-src [data-fk="cov-src"]')), await text(page, '#setup .su-src'));
  // On a phone the number pad steps aside once the ZIP finds its ballot, so step 2 and "Show my ballot" show.
  check('Five digits: on a touch screen the keypad drops and focus goes on to step 2', (await focusedFk(page)) === 'su-h' && (await page.inputValue('#zip')) === '78704', String(await focusedFk(page)));
  check('Five digits: the chips chosen before carry over', (await pressed('papers')) === 'true' && (await pressed('progressive')) === 'true' && (await page.getAttribute('[data-act="setup-fill"]', 'aria-checked')) === 'true');
  check('Five digits: a party this ballot doesn’t have drops out, quietly', (await text(page, '#setup [data-fk="chip-party"]')) === 'A party' && !(await page.$('.zip-err')));
  check('Five digits: the fill switch counts the races where they agree', /^\d+ races? where they agree( \(\d+ from just one source\))?\. Races where picks split stay open\.$/.test(await text(page, '[data-act="setup-fill"] small')), await text(page, '[data-act="setup-fill"] small'));
  await tap(page, '#setup [data-fk="chip-party"]');
  const post = await page.$$eval('#setup [data-act="party-set"]', (els) => els.map((e) => e.dataset.p));
  check('After the ZIP: "A party" lists only the parties on this ballot', post.includes('Republican') && !post.includes('Working Families'), post.join(', '));
  await tap(page, '#setup [data-act="party-set"][data-p="Republican"]');
  check('After the ZIP: with a party, the fill line counts its candidates first', /^(\d+ from the Republican Party( and \d+ where your other sources agree)?|\d+ where your other sources agree)\.$/.test(await text(page, '[data-act="setup-fill"] small')) && (await text(page, '#setup [data-fk="chip-party"]')) === 'Republican Party', await text(page, '[data-act="setup-fill"] small'));
  await tap(page, '#setup [data-act="party-off"]');
  check('After the ZIP: tapping the party again turns it off', (await text(page, '#setup [data-fk="chip-party"]')) === 'A party');
  // The fill line repaints in place (the coverage count lives in the sources sheet since Oct 28).
  // With Unions: since the labor councils left Progressive (Nov 3), Progressive off happens to leave Austin's count at 20.
  const cov1 = await text(page, '[data-act="setup-fill"] small');
  await tap(page, '#setup [data-act="chip"][data-k="unions"]');
  const cov2 = await text(page, '[data-act="setup-fill"] small');
  check('After the ZIP: a chip changes the counts in place', (await pressed('unions')) === 'true' && (await pressed('progressive')) === 'true' && cov2 !== cov1, `${cov1} -> ${cov2}`);
  await tap(page, '#setup [data-act="chip"][data-k="unions"]');
  check('After the ZIP: nothing is saved yet', (await savedVG(page)) === null);
  check('After the ZIP: nothing in all caps', (await upperCased(page)).length === 0);
  await noSideScroll(page, 'Steps 1 and 2');
  // Editing the ZIP takes the place and the counts back; the choices stay.
  await page.fill('#zip', '7870');
  check('Editing the ZIP: the place and the line go', !(await page.$('.door-place')) && !(await page.$('.su-src')) && (await pressed('progressive')) === 'true');
  await page.fill('#zip', '78704');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  await tap(page, '[data-act="setup-fill"]');
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('"Show my ballot": the ballot, nothing filled with the switch off', /^0 of \d+ decided$/.test(await text(page, '.bar-txt')) && !(await page.$('.toast:not([hidden])')), await text(page, '.bar-txt'));
  check('"Show my ballot": the sources chosen on the first page', (await text(page, '.picks-line span')) === 'Endorsements: Newspapers and guides, progressive groups', await text(page, '.picks-line span'));
  check('"Show my ballot": the ballot is saved once it shows', /austin-tx/.test((await savedVG(page)) || ''));
  check('The foot: two quiet lines, the first page’s, with Kevin HG and his board the two links out (Kevin, Oct 21 and Dec 27)', (await page.$$eval('#r-trust .foot-line', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).join(' / ') === `Covers ${cities} cities where Kevin HG’s friends live. / How this guide works · Bug or idea? · Request a city · Support`
    && (await text(page, '#r-trust .foot-line a[href="https://kevinhg.com"]')) === 'Kevin HG' && (await page.$$('#r-trust .foot-line a')).length === 2 && !(await page.$('#app .how-bd, #app .browse-list')), await text(page, '#r-trust'));
  const footKinds = await page.$$eval('#r-trust [data-act="shelf"]', (els) => els.map((e) => `${e.dataset.fk}=${e.dataset.kind}:${e.getAttribute('aria-haspopup')}`));
  check('The foot: the city count and three of its links each open the shelf, as a dialog', footKinds.join('|') === 'browse=cities:dialog|help-how=how:dialog|help-city=city:dialog|help-support=support:dialog', footKinds.join('|'));
  check('The bar: the gold line runs along its bottom edge', (await page.$eval('.foot', (e) => e.lastElementChild && e.lastElementChild.className)) === 'bar');
  // How this guide works: the shelf, its text, and "When we last checked each state’s rules" opening inside it.
  await tap(page, '#r-trust [data-fk="help-how"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="how"]');
  await settle(page);
  check('How this guide works: opens the shelf, titled, the page behind out of reach', (await text(page, '.sheet-panel.shelf #sh-h')) === 'How this guide works' && (await text(page, '.sheet-panel.shelf [data-fk="sheet-x"]')) === 'Close' && (await focusedFk(page)) === 'sheet-x' && !!(await page.$('#app[inert]')), await focusedFk(page));
  check('How this guide works: opens "Built for family and friends.", since the foot names Kevin (Oct 21)', /^Built for family and friends\. It never tells you how to vote\./.test(await text(page, '.sheet-panel.shelf .how-bd > p:first-child')), await text(page, '.sheet-panel.shelf .how-bd > p:first-child'));
  // Kevin, Oct 28: the privacy promise in sub-bullets, Report a problem a link, the sources numbered, the end grouped.
  check('How this guide works: the source for "Voting is underway in every state" is number 1 in its Sources', (await text(page, '.sheet-panel.shelf .how-src > li#src-1')) === '“Voting is underway in every state”: Center for Election Innovation & Research' && !!(await page.$('.sheet-panel.shelf .how-src a[href="https://electioninnovation.org/research/dates-for-2026-early-in-person-and-mail-voting/"]')), await text(page, '.sheet-panel.shelf .how-src'));
  check('How this guide works: the privacy promise is seven short lines under its lead', (await page.$$('.sheet-panel.shelf .how-priv > .how-sub > li')).length === 7 && (await text(page, '.sheet-panel.shelf .how-priv > b')) === 'Your privacy.' && (await text(page, '.sheet-panel.shelf .how-priv > .how-sub > li:first-child')) === 'No accounts, no ads, no cookies.', await text(page, '.sheet-panel.shelf .how-priv'));
  // Kevin, Oct 28: "we add a 2 and 3 to sources so it doesn't look so sparse": 2 is when each state was checked,
  // opening in place, 3 the sources sheet.
  check('How this guide works: the end goes official links, the numbered sources, then the build date and the maker', (await page.$$eval('.sheet-panel.shelf .how-end > *', (els) => els.map((e) => e.querySelector('.how-h')?.textContent || e.className))).join(' | ') === 'Official voting info for Texas | Sources | fine'
    && (await page.$$eval('.sheet-panel.shelf .how-src > li', (els) => els.map((e) => e.id))).join() === 'src-1,src-2,src-3'
    && (await text(page, '.sheet-panel.shelf #src-2')) === 'When we last checked each state’s rules, with links to their official sites.' && (await text(page, '.sheet-panel.shelf #src-3')) === 'Every source on your ballot. Choose whose picks you see.'
    && /^Data built \d{4}-\d{2}-\d{2}\. Made by Kevin HG\. Not affiliated/.test(await text(page, '.sheet-panel.shelf .how-end > .fine')), await text(page, '.sheet-panel.shelf .how-end'));
  check('How this guide works: its text scrolls inside the sheet', await page.$eval('.sheet-panel.shelf .sheet-bd', (e) => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY === 'auto'));
  await tap(page, '.sheet-panel.shelf [data-fk="asof"]');
  await settle(page);
  check('How this guide works: "When we last checked each state’s rules" opens inside the shelf, focus kept on it', (await page.getAttribute('.sheet-panel.shelf [data-fk="asof"]', 'aria-expanded')) === 'true' && (await page.$$('.sheet-panel.shelf .asof li')).length >= 10
    && (await focusedFk(page)) === 'asof' && (await text(page, '.sheet-panel.shelf #sh-h')) === 'How this guide works' && !(await page.$('#app .asof')), await focusedFk(page));
  await tap(page, '.sheet-panel.shelf [data-fk="asof"]');
  await settle(page);
  check('How this guide works: and closes it again, in the shelf', (await page.getAttribute('.sheet-panel.shelf [data-fk="asof"]', 'aria-expanded')) === 'false' && !(await page.$('.sheet-panel.shelf .asof')));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('How this guide works: Close takes the shelf away, focus back on its link', !(await page.$('.sheet-panel')) && !(await page.$('#app[inert]')) && (await focusedFk(page)) === 'help-how', await focusedFk(page));
  // Its Report a problem is a link now (Kevin, Oct 28): the report form takes the shelf's place, and Cancel goes
  // back to the foot's link.
  await tap(page, '#r-trust [data-fk="help-how"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="how"]');
  await tap(page, '.sheet-panel.shelf [data-fk="how-report"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  check('How this guide works: Report a problem opens the report form', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Report a problem' && !(await page.$('.sheet-panel.shelf .how-bd')));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('How this guide works: Cancel there closes it, focus back on the foot’s How link', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'help-how', await focusedFk(page));
  // Source 3 opens the sources sheet in the shelf's place; Done goes back to the foot's link.
  await tap(page, '#r-trust [data-fk="help-how"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="how"]');
  await tap(page, '.sheet-panel.shelf [data-fk="how-src"]');
  await page.waitForSelector('.sheet-panel.srcs .s-cov');
  check('How this guide works: source 3 opens Every source on your ballot', (await text(page, '.sheet-panel #sh-h')) === 'Every source on your ballot' && !(await page.$('.sheet-panel.shelf')));
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  check('How this guide works: Done there closes it, focus back on the foot’s How link', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'help-how', await focusedFk(page));
  // Support: a few words and the coffee as a plain link in a new tab; nothing from Buy Me a Coffee loads.
  await tap(page, '#r-trust [data-fk="help-support"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="support"]');
  const coffee = await page.$eval('.sheet-panel.shelf a.bigbtn', (a) => [a.textContent.trim(), a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')].join('|'));
  check('Support: "Buy Kevin a coffee", a plain link to Buy Me a Coffee in a new tab, rel=noopener', coffee === 'Buy Kevin a coffee|https://buymeacoffee.com/kevinhg|_blank|noopener' && (await text(page, '.sheet-panel.shelf #sh-h')) === 'Support the guide' && !(await page.$('tip-jar')), coffee);
  check('Support: nothing third-party loads for it', !(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /buymeacoffee/.test(r.name)))) && !(await page.$('.sheet-panel.shelf script, .sheet-panel.shelf iframe')));
  check('Support: then "Or send the guide to a friend."', (await text(page, '.sheet-panel.shelf .sp-share')) === 'Or send the guide to a friend.' && (await page.$$('.sheet-panel.shelf .sp a, .sheet-panel.shelf .sp button')).length === 2);
  await tap(page, '.sheet-panel.shelf [data-act="shelf-share"]');
  await page.waitForSelector('#pass');
  await settle(page);
  check('Support: from a ballot, "send the guide to a friend" opens Help friends vote, the shelf gone, focus on its Share the guide', !(await page.$('.sheet-panel')) && !!(await page.$('#pass')) && (await focusedFk(page)) === 'bar-share', await focusedFk(page));
  await page.goBack();
  await page.waitForSelector('#plan');
  await settle(page);
  // The menu names Report a problem and How this guide works too, both opening the shelf.
  await menu(page);
  check('The menu: "Report a problem", then "How this guide works", both opening the shelf', (await page.$eval('.sheet-panel .nv-end', (ul) => [...ul.querySelectorAll('button')].map((b) => `${b.querySelector('.nv-t').textContent}=${b.dataset.act}:${b.dataset.kind}`).join('|'))) === 'Report a problem=shelf:report|How this guide works=shelf:how');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  // Texas's governor race: three names and four write-ins read as the grid, the write-ins folded under it (Kevin, Oct 21).
  await tap(page, '#i-tx-governor .row-hd');
  await settle(page);
  check('Governor (TX): the grid, with the write-ins folded under it', !!(await page.$('#i-tx-governor .grid.c3')) && /^\d+ write-in candidates:/.test(await text(page, '#i-tx-governor .wi-fold')) && (await page.$$('#i-tx-governor .clist > li')).length === 1, await text(page, '#i-tx-governor .wi-fold'));
  await tap(page, '#i-tx-governor .row-hd');
  await settle(page);
  // "Lookup can't find you?" under Check my registration opens the plan's details at that question (Kevin, Oct 20: friends read a failed search as being purged).
  await tap(page, '[data-fk="plan-cant-find"]');
  await settle(page);
  check('Plan: "Try your name these ways" opens the details at "The lookup can’t find me", with Texas’s own no-match words', (await page.getAttribute('[data-fk="wi-lookup_cant_find"]', 'aria-expanded')) === 'true' && (await focusedFk(page)) === 'wi-lookup_cant_find' && /exactly as registered/.test(await text(page, '.whatifs')) && !!(await page.$('.whatifs a[href="https://goelect.txelections.civixapps.com/ivis-mvp-ui/#/login"]')), (await text(page, '.wi-short')).slice(0, 80));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  await settle(page);
  await page.goBack();
  await page.waitForSelector('#zip');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('Back from the ballot: the first page, with the ZIP and its place again', !(await page.$('#plan')) && !(await page.$('.foot')) && (await page.inputValue('#zip')) === '78704' && (await text(page, '.door-place')) === 'Austin, Texas · 78704');
  check('Back from the ballot: step 2 shows that ballot’s own sources', (await pressed('progressive')) === 'true');
  await page.locator('#zip').press('Enter');
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Enter in the ZIP box: shows the ballot once the ZIP has found it', !!(await page.$('#plan')) && !(await page.$('#zip')));
  noErrors(page, 'First page');
  await ctx.close();
}
{
  // Dark mode: the sheet stays light paper, as My plan's does, so its ink and controls stay dark.
  const { ctx, page } = await newPage({ colorScheme: 'dark' });
  await openZip(page, '78704');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  const ink = await page.evaluate(() => [getComputedStyle(document.querySelector('.pad.door')).color, getComputedStyle(document.querySelector('.pad.door .su-src')).color, getComputedStyle(document.getElementById('zip')).backgroundColor, getComputedStyle(document.body).color]);
  check('First page in dark mode: the sheet keeps dark ink and a light ZIP box on its light paper', ink[0] === 'rgb(31, 38, 35)' && ink[1] === 'rgb(74, 82, 77)' && ink[2] === 'rgb(247, 243, 232)' && ink[3] !== ink[0], ink.join(' | '));
  await shot(page, '00d-steps-1-2-dark');
  noErrors(page, 'First page in dark mode');
  await ctx.close();
}
{
  // A city from the list of places: its place line with no ZIP (the box empties), and the shelf goes.
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '802');
  await tap(page, '[data-fk="browse"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="cities"]');
  await tap(page, '.sheet-panel.shelf .browse-list [data-act="choose-place"][data-ids="denver-co"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  await settle(page);
  check('A city from the list: its place line, the ZIP box emptied, the shelf gone, focus on step 2', (await text(page, '.door-place')) === 'Denver, Colorado' && (await page.inputValue('#zip')) === '' && !(await page.$('.sheet-panel, .browse-list')) && (await focusedFk(page)) === 'su-h' && !!(await page.$('.su-src')),
    `${await text(page, '.door-place')} / ${await page.inputValue('#zip')} / ${await focusedFk(page)}`);
  await throughSetup(page);
  check('A city from the list: "Show my ballot" opens it', /Denver/.test(await text(page, '.place')));
  noErrors(page, 'A city from the list');
  await ctx.close();
}
{
  // From a ballot the foot's city count opens the same list (Kevin, Oct 21: "33 cities lost its link and it
  // should use the same shelf"). A place picked there starts over at the first page the way Change does:
  // the ballot you left is saved and offered there, and a reload stays on the first page.
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item][data-undecided]').dataset.item);
  await openRow(page, id);
  await page.locator(`#i-${id} [data-act="pick"][data-v="YES"]`).first().tap();
  await page.waitForTimeout(400);
  await tap(page, '#r-trust [data-fk="browse"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="cities"]');
  check('City list from a ballot: the foot’s count opens it, saying the open ballot stays saved', (await text(page, '.sheet-panel.shelf .sh-lede')) === 'Pick a place to open its ballot. The one you have open stays saved.', await text(page, '.sheet-panel.shelf .sh-lede'));
  await tap(page, '.sheet-panel.shelf [data-act="choose-place"][data-ids="austin-tx"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  await settle(page);
  check('City list from a ballot: the place opens on the first page, the ballot you left offered there', (await text(page, '.door-place')) === 'Austin, Texas' && !(await page.$('#plan, .sheet-panel')) && /^Your Denver ballot is saved, 1 race decided\./.test(await text(page, '.door-saved')), `${await text(page, '.door-place')} | ${await text(page, '.door-saved')}`);
  await page.reload();
  await page.waitForSelector('#zip');
  await page.waitForTimeout(300);
  check('City list from a ballot: a reload stays on the first page, as after Change', !(await page.$('#plan')) && /saved/.test(await text(page, '.door-saved')), await text(page, '.door-saved'));
  noErrors(page, 'City list from a ballot');
  await ctx.close();
}
{
  // "Change" (the ballot's masthead) goes back the way Back does, so the first page never sits in
  // history twice and one more Back leaves the site.
  const { ctx, page } = await newPage();
  await openZip(page, '78704');
  await throughSetup(page);
  const depth = await page.evaluate(() => history.length);
  for (let i = 0; i < 2; i++) {
    await tap(page, '.mast [data-act="change-place"]');
    await page.waitForSelector('.door-place', { timeout: 15000 });
    if (!i) check('Change: back to the first page, ZIP still in the box', (await page.inputValue('#zip')) === '78704' && (await page.evaluate(() => history.state && history.state.vg)) === 'start');
    await plainSetup(page);
    await page.waitForSelector('#plan', { timeout: 15000 });
  }
  check('Change: the first page is in history once, however often you change', (await page.evaluate(() => history.length)) === depth, `${depth} then ${await page.evaluate(() => history.length)}`);
  noErrors(page, 'Change');
  await ctx.close();
}
{
  // Back or Change from a ballot with picks: the first page says it's saved and opens it in one tap,
  // and so does the next visit (UX walk, Oct 20: forgetting it made the picks look gone).
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item][data-undecided]').dataset.item);
  await openRow(page, id);
  await page.locator(`#i-${id} [data-act="pick"][data-v="YES"]`).first().tap();
  await page.waitForTimeout(400);
  await tap(page, '.mast [data-act="change-place"]');
  await page.waitForSelector('#zip');
  check('Change: the first page says the ballot is saved, with a way back', /^Your Denver ballot is saved, 1 race decided\./.test(await text(page, '.door-saved')) && !!(await page.$('.door-saved [data-act="saved-open"]')), await text(page, '.door-saved'));
  await page.reload();
  await page.waitForSelector('#zip');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('Next visit: the first page again, its ZIP in the box and the saved ballot offered', !(await page.$('#plan')) && (await page.inputValue('#zip')) === '80205' && /saved/.test(await text(page, '.door-saved')), await text(page, '.door-saved'));
  await tap(page, '[data-act="saved-open"]');
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Open my ballot: the ballot as you left it', (await page.getAttribute(`#i-${id}`, 'data-undecided')) === null && !(await page.$('.door-saved')));
  await page.goBack();
  await page.waitForSelector('#zip');
  check('Open my ballot: Back returns to the first page', !(await page.$('#plan')));
  noErrors(page, 'Saved ballot on the first page');
  await ctx.close();
}
{
  // The fill switch fills, Undo undoes; then a reload, a save link and ?try all skip the first page.
  const { ctx, page } = await newPage();
  await openZip(page, '78704');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  const n = Number(((await text(page, '[data-act="setup-fill"] small')).match(/^(\d+)/) || [])[1] || 0);
  check('Step 2: the fill switch is on for a new ballot', (await page.getAttribute('[data-act="setup-fill"]', 'aria-checked')) === 'true' && n > 0, String(n));
  await tap(page, '[data-act="setup-only"]');
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const bar = await text(page, '.bar-txt');
  check('Step 2 fill: "Show my ballot" fills the races where your sources agree', bar.startsWith(`${n} of `), `${bar} (switch said ${n})`);
  // The ballot's own line says it once; a toast on top of it said the same thing twice (UX walk, Oct 20).
  check('Step 2 fill: no toast on top of the ballot\'s line', !(await page.$('.toast')));
  check('Step 2 fill: the ballot says "N filled in from your sources. Undo"', (await text(page, '.filled')) === `${n} filled in from your sources. Undo`, await text(page, '.filled'));
  check('Step 2: "Hide races I’ve decided" turns the filter on, so no decided row shows', !(await page.$('.ledger .row[data-item]:not([data-undecided])')));
  await menu(page);
  check('Step 2: the menu’s "Hide races I’ve decided" switch shows it on', (await page.getAttribute('.sheet-panel [data-act="only"]', 'aria-checked')) === 'true');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await tap(page, '.filled [data-act="undo-bulk"]');
  check('Step 2 fill: Undo takes every filled pick back', /^0 of /.test(await text(page, '.bar-txt')), await text(page, '.bar-txt'));
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Reload: the ballot opens straight away, no first page', !!(await page.$('#plan')) && !(await page.$('#zip')));
  await tap(page, '[data-act="cheat"]');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  check('Save link: a fresh device opens the ballot, no first page', !!(await fresh.page.$('#plan')) && !(await fresh.page.$('#zip')));
  noErrors(fresh.page, 'Save link skips the first page');
  await fresh.ctx.close();
  const demo = await newPage();
  await openZip(demo.page, '78704', '&try=fresh');
  check('Try as: the first page asks only where you vote', !(await demo.page.$('#su-h')) && !(await demo.page.$('[data-act="setup-fill"]')));
  await throughSetup(demo.page);
  check('Try as: "Show my ballot" opens the scenario', !!(await demo.page.$('#plan')) && /^0 of /.test(await text(demo.page, '.bar-txt')));
  noErrors(demo.page, 'Try as');
  await demo.ctx.close();
  noErrors(page, 'Step 2 fill');
  await ctx.close();
}
{
  // "Hide races I've decided" sticks (Kevin, Oct 20: "I closed the page, I reopened the page, and
  // they were showing all the races again"). It is saved with the ballot on this device, never in
  // the save link.
  const { ctx, page } = await newPage();
  await openZip(page, '80205');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  await tap(page, '[data-act="setup-only"]');
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const [id, id2] = await page.evaluate(() => [...document.querySelectorAll('#sec-measures .row[data-item][data-undecided]')].slice(0, 2).map((r) => r.dataset.item));
  await openRow(page, id);
  await tap(page, `#i-${id} [data-act="pick"][data-v="YES"]`);
  await openRow(page, id2);
  await settle(page);
  check('Hide races sticks: a decided row leaves the page', !(await page.$(`#i-${id}`)) && !!(await page.$(`#i-${id2}.is-open`)));
  const saved = JSON.parse((await savedVG(page)) || '{}');
  check('Hide races sticks: saved with the ballot', Object.values(saved.ballots || {}).some((b) => b.hideDecided === true), JSON.stringify(Object.values(saved.ballots || {}).map((b) => b.hideDecided)));
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Hide races sticks: after a reload the decided row is still hidden', !(await page.$(`#i-${id}`)) && !(await page.$('.ledger .row[data-item]:not([data-undecided])')) && /^1 of /.test(await text(page, '.bar-txt')), await text(page, '.bar-txt'));
  await menu(page);
  check('Hide races sticks: after a reload the menu\'s switch is on', (await page.getAttribute('.sheet-panel [data-act="only"]', 'aria-checked')) === 'true');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await edit(page);
  check('Hide races sticks: and so is the Edit sheet\'s', (await page.getAttribute('.sheet-panel [data-act="setup-only"]', 'aria-checked')) === 'true');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  // A save link opened on this device keeps this device's setting; on a fresh device it starts off.
  await tap(page, '.foot [data-act="cheat"]');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  check('Hide races sticks: the save link carries no new field', /^[^#]*#v[12]~CO~denver-co~80205~[^~]*~[^~]*~[^~]*~[^~]*$/.test(link), link.replace(/^[^#]*/, ''));
  await page.goto(linkHere(link));
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Hide races sticks: your own save link on this device keeps it on', !(await page.$(`#i-${id}`)));
  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  await fresh.page.waitForTimeout(150);
  check('Hide races sticks: on a fresh device the link opens with it off', !!(await fresh.page.$(`#i-${id}`)));
  noErrors(fresh.page, 'Hide races sticks, fresh device');
  await fresh.ctx.close();
  // Turned off from the menu, it stays off after a reload too.
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Hide races sticks: turned off in the menu, it stays off after a reload', !!(await page.$(`#i-${id}`)));
  noErrors(page, 'Hide races sticks');
  await ctx.close();
}

/* ---------- Denver 80205: the plan strip, the lens, rows, picks, fills, the save link ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await shot(page, '01-denver-top');
  await noSideScroll(page, 'Denver');
  check('Denver: masthead names the place, then where, the ZIP and Change', /Denver/.test(await text(page, '.place')) && /· 80205 · Change$/.test(await text(page, '.where')) && !!(await page.$('.where [data-act="change-place"]')), await text(page, '.where'));
  check('Denver: the ballot is step 3, "Your ballot", above whose picks show', (await text(page, '#ballot-h')) === '3Your ballot' && (await text(page, '#ballot-h .step-n')) === '3'
    && (await page.evaluate(() => { const h = document.getElementById('ballot-h').getBoundingClientRect(); const p = document.querySelector('.picks-line').getBoundingClientRect(); return h.height > 10 && h.bottom <= p.top; })), await text(page, '#ballot-h'));
  check('Denver: a mail state’s plan says nothing about a photo ID', !/photo ID/.test(await text(page, '#plan')));
  const head = await text(page, '.plan-h');
  check('Denver: plan strip leads with the next step and its date, never a countdown', /^Mail your ballot by Mon, Oct 26\.$/.test(head) && !/days? (left|until)/i.test(await text(page, '#plan')), head);
  check('Denver: plan paragraphs stay under 40 words', (await planWalls(page)).length === 0, (await planWalls(page)).join(' | '));
  check('Denver: "Am I registered?" goes to the official lookup', /^https?:/.test((await page.getAttribute('.plan .pbtn.line', 'href')) || ''));
  check('Denver: nothing in all caps', (await upperCased(page)).length === 0, (await upperCased(page)).join(' | '));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  const wiHeads = await page.$$eval('.whatifs .wi-h', (els) => els.map((e) => e.textContent.trim()));
  check('Denver: the dates and ID toggle opens dates and ID first, then gotchas, then what to do', wiHeads.join('|') === 'Dates, ID and voting rules|Gotchas in Colorado|If something goes wrong' && /In the booth/.test(await text(page, '.whatifs')), wiHeads.join('|'));
  await tap(page, '[data-act="open"][data-k="whatif"]');

  // Whose picks you see (flow, Oct 20): one line at the top of the ballot; Edit opens step 2's
  // controls in a sheet, with every source and the party list a tap further in.
  const fk = () => page.evaluate(() => document.activeElement && document.activeElement.dataset.fk);
  check('Denver: no "Show endorsements from" block, chip bar or fill buttons on the ballot', !(await page.$('#lens')) && !(await page.$('#lensbar')) && !(await page.$('.pfm')) && !(await page.$('#r-ballot [data-act="chip"]')));
  check('Denver: the ballot says whose picks show, with Edit', (await text(page, '.picks-line span')) === 'Endorsements: Newspapers and guides' && (await text(page, '.picks-line [data-act="picks"]')) === 'Edit', await text(page, '.picks-line'));
  await edit(page);
  check('Denver: Edit opens step 2’s controls, Newspapers and guides on, both switches off', (await text(page, '.sheet-panel #sh-h')) === 'Pick by endorsements or party' && (await page.getAttribute('.sheet-panel [data-act="chip"][data-k="papers"]', 'aria-pressed')) === 'true'
    && (await page.getAttribute('.sheet-panel [data-act="setup-fill"]', 'aria-checked')) === 'false' && (await page.getAttribute('.sheet-panel [data-act="setup-only"]', 'aria-checked')) === 'false');
  check('Denver: the Edit sheet takes focus', (await fk()) === 'sheet-x');
  const cov1 = await text(page, '.sheet-panel [data-act="setup-fill"] small');
  await tap(page, '.sheet-panel [data-act="chip"][data-k="progressive"]');
  const cov2 = await text(page, '.sheet-panel [data-act="setup-fill"] small');
  check('Denver: turning on Progressive groups changes the fill line in the sheet, which says step 2’s one line', cov1 !== cov2 && (await text(page, '.sheet-panel .su-src')) === ONE_LINE && !(await page.$('.sheet-panel [data-fk="chip-more"]')), `${cov1} -> ${cov2}`);
  await tap(page, '.sheet-panel [data-act="chip"][data-k="progressive"]');
  check('Denver: and off again', (await text(page, '.sheet-panel [data-act="setup-fill"] small')) === cov1);
  await tap(page, '.sheet-panel [data-act="sheet"][data-s="sources"]');
  await page.waitForSelector('.sheet-panel .sgrp');
  check('Denver: choose individual sources lists every source by lean, each with why its lean', (await page.$$('.sgrp')).length >= 2 && /Why this lean/.test(await text(page, '.sheet-panel')));
  check('Denver: the sheet moves focus to its close button', (await fk()) === 'sheet-x');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Denver: Escape goes back to the Edit sheet, focus on choose individual sources', !!(await page.$('.sheet-panel.picks')) && (await fk()) === 'cov-src', await fk());
  await tap(page, '.sheet-panel [data-act="sheet"][data-s="party"]');
  await page.waitForSelector('.sheet-panel [data-act="party-set"]');
  await tap(page, '.sheet-panel [data-act="party-set"]');
  check('Denver: a party from the party list comes back to the Edit sheet, turned on', !!(await page.$('.sheet-panel.picks')) && (await page.getAttribute('.sheet-panel [data-fk="chip-party"]', 'aria-pressed')) === 'true' && / Party$/.test(await text(page, '.sheet-panel [data-fk="chip-party"]')));
  await tap(page, '.sheet-panel [data-act="party-off"]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Denver: Escape closes the Edit sheet, focus back on Edit', !(await page.$('.sheet-panel')) && (await fk()) === 'picks-edit', await fk());
  check('Denver: the line still says Newspapers and guides', (await text(page, '.picks-line span')) === 'Endorsements: Newspapers and guides', await text(page, '.picks-line span'));

  // A race: open it, see your sources, pick, and the row closes with your pick in gold.
  const raceId = await page.evaluate(() => { const r = document.querySelector('.row[data-item]:has(.vd.agree)'); return r && r.dataset.item; });
  check('Denver: some row shows sources that agree', !!raceId);
  if (raceId) {
    await openRow(page, raceId);
    await shot(page, '02-denver-race-open');
    check('Denver: the open race shows your sources side by side', !!(await page.$(`#i-${raceId} .grid`)) || !!(await page.$(`#i-${raceId} .clist`)));
    check('Denver: the open race has Report a problem, for that race', (await page.getAttribute(`#i-${raceId} [data-act="shelf"][data-kind="report"]`, 'data-tag')) === raceId);
    await tap(page, `#i-${raceId} [data-act="pick"]`);
    check('Denver: a pick closes the row and shows your pick in gold', !(await page.$(`#i-${raceId}.is-open`)) && !!(await page.$(`#i-${raceId} .vd.done`)) && !(await page.$(`#i-${raceId}[data-undecided]`)));
  }
  const mId = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item]').dataset.item);
  await openRow(page, mId);
  check('Denver: a measure says what a yes and a no vote mean', /A yes vote means/.test(await text(page, `#i-${mId} .means`)) && /A no vote means/.test(await text(page, `#i-${mId} .means`)));
  await tap(page, `#i-${mId} [data-act="pick"][data-v="NO"]`);
  check('Denver: the measure row shows No', (await text(page, `#i-${mId} .vd .m`)).endsWith('No'));
  await openRow(page, mId);
  await tap(page, `#i-${mId} [data-act="note"]`);
  await page.fill(`textarea[data-note="${mId}"]`, 'Read the Blue Book first');
  await page.locator(`textarea[data-note="${mId}"]`).blur();
  await page.waitForTimeout(300);

  await page.evaluate(() => window.scrollTo(0, 0));
  await next(page);
  check('Denver: Next up opens an undecided row', !!(await page.$('.row.is-open[data-undecided]')));

  // "Fill in my ballot with their picks" from the Edit sheet: fills on Done, says so, and undoes as one batch.
  const before = await text(page, '.bar-txt');
  const n = await editFill(page);
  check('Denver: the Edit sheet’s fill switch has races to fill on the default lens', n > 0, String(n));
  if (n) {
    const t = await text(page, '.toast');
    check('Denver: Done fills them and says how many, with Undo', new RegExp(`^Filled ${n} picks? where your sources agree`).test(t) && !!(await page.$('.toast [data-act="undo-bulk"]')), t);
    check('Denver: the ballot says "N filled in from your sources. Undo"', (await text(page, '.filled')) === `${n} filled in from your sources. Undo`, await text(page, '.filled'));
    check('Denver: the bar counts the filled picks', (await text(page, '.bar-txt')) !== before);
    await tap(page, '.filled [data-act="undo-bulk"]');
    check('Denver: Undo puts every pick back, and the line goes', (await text(page, '.bar-txt')) === before && !(await page.$('.filled')), `${before} vs ${await text(page, '.bar-txt')}`);
  }

  await tap(page, '[data-act="cheat"]');
  await page.waitForSelector('#cheat');
  check('Denver: the cheat sheet keeps the note', /Read the Blue Book first/.test(await text(page, '#cheat')));
  check('Denver: the cheat sheet ends, then offers Help friends vote as its own step', !(await page.$('#pass')) && !!(await page.$('#cheat [data-act="view"][data-v="pass"]')));
  check('My plan: ends with the same foot as the ballot', (await text(page, '#r-trust [data-fk="help-how"]')) === 'How this guide works' && (await page.getAttribute('#r-trust [data-fk="help-support"]', 'data-kind')) === 'support' && /^Covers \d+ cities where Kevin HG’s friends live\.$/.test(await text(page, '#r-trust .foot-line')), await text(page, '#r-trust .foot-line'));
  check('My plan: Bug or idea? says it was tapped on My plan, and nothing about the ballot', (await page.getAttribute('#r-trust [data-fk="help-board"]', 'href')) === 'https://next.kevinhg.com/vote/new?what=bug&at=My%20plan', await page.getAttribute('#r-trust [data-fk="help-board"]', 'href'));
  await openReport(page);
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  check('My plan: its Report a problem sends along that it came from My plan', (await alongOf(page))[0] === 'Page: My plan', (await alongOf(page)).join(' | '));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  await page.emulateMedia({ media: 'print' });
  const vis = await page.evaluate(() => ({ app: getComputedStyle(document.getElementById('app')).display, print: getComputedStyle(document.getElementById('r-print')).display, rows: document.querySelectorAll('#r-print tbody tr').length }));
  check('Denver: print shows only the cheat sheet', vis.app === 'none' && vis.print !== 'none' && vis.rows > 10, JSON.stringify(vis));
  check('Denver: print has nothing in all caps', (await upperCased(page)).length === 0);
  await page.emulateMedia({ media: 'screen' });
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  check('Denver: save link is v1 for a ballot with no rankings, under 2,000 characters', /#v1~CO~denver-co~80205~/.test(link) && link.length < 2000, `${link.length} chars`);
  const decided = await text(page, '.cheat-head .sub');
  await page.goBack();
  await page.waitForTimeout(300);
  check('Denver: the phone’s Back button returns from the cheat sheet to the ballot', !!(await page.$('#plan')) && !(await page.$('#cheat')));
  noErrors(page, 'Denver');

  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  await fresh.page.waitForTimeout(300);
  // On a device that had nothing for this ballot, a link's picks come with a plain banner (it may
  // be a friend's), not a silent "your pick".
  check('Denver link: a fresh device says where the picks came from', /This link brought \d+ picks? for Denver/.test(await text(fresh.page, '#r-restore')) && !!(await fresh.page.$('[data-act="shared-fresh"]')), await text(fresh.page, '#r-restore'));
  await tap(fresh.page, '[data-act="shared-keep"]');
  check('Denver link: "Use the link’s picks" clears the banner and keeps the picks', !(await fresh.page.$('[data-act="shared-fresh"]')));
  // A "Your source is in" link with a share link's picks behind it: the source goes on once the banner is answered.
  const withOn = await newPage();
  await withOn.page.goto(linkHere(link).replace('#', '&on=kim-monson-guide#'));
  await withOn.page.waitForSelector('[data-act="shared-keep"]', { timeout: 15000 });
  const early = await turnsUp(withOn.page, '.toast', /is on\./);
  check('?on= with a shared link: nothing switches while the banner asks', !early, early);
  await tap(withOn.page, '[data-act="shared-keep"]');
  const monson = Object.values(JSON.parse((await savedVG(withOn.page)) || '{"ballots":{}}').ballots || {}).some((b) => Array.isArray(b.sources) && b.sources.includes('kim-monson-guide'));
  check('?on= with a shared link: answering the banner switches it on, and the toast says both', monson && /^Using the picks from your link\. .* is on\. Its picks show beside your races\.$/.test(await text(withOn.page, '.toast')), await text(withOn.page, '.toast'));
  await withOn.ctx.close();
  await tap(fresh.page, '[data-act="cheat"]');
  check('Denver link: the same decided count and the note come back', (await text(fresh.page, '.cheat-head .sub')) === decided && /Read the Blue Book first/.test(await text(fresh.page, '#cheat')));
  noErrors(fresh.page, 'Denver link');
  await fresh.ctx.close();

  // Same device, different picks in the link: ask before overwriting.
  const [h, ...rest] = link.split('#');
  const fields = rest.join('#').split('~');
  fields[4] = fields[4].replace(/N(\.|$)/, 'Y$1');
  await page.goto(linkHere(`${h}#${fields.join('~')}`));
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(250);
  check('Denver: a link with different picks asks first', !!(await page.$('[data-act="restore-yes"]')));
  // The same with ?on=: "Keep mine" answers the prompt, then the source goes on.
  await page.goto(linkHere(`${h}#${fields.join('~')}`).replace('#', '&on=kim-monson-guide#'));
  await page.waitForSelector('[data-act="restore-no"]', { timeout: 15000 });
  await tap(page, '[data-act="restore-no"]');
  check('?on= with a restore prompt: keeping this device\'s picks still switches it on', /^Kept the picks on this device\. .* is on\./.test(await text(page, '.toast')) && Object.values(JSON.parse((await savedVG(page)) || '{"ballots":{}}').ballots || {}).some((b) => Array.isArray(b.sources) && b.sources.includes('kim-monson-guide')), await text(page, '.toast'));
  await ctx.close();
}

/* ---------- Austin 78702: district questions, unopposed fold, booth rules ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78702');
  await noSideScroll(page, 'Austin');
  check('Austin: Texas on Oct 19 says early voting starts today', (await text(page, '.plan-h')) === 'Early voting starts today, Oct 19.', await text(page, '.plan-h'));
  check('Austin: its date stays on the page (the results figure\'s .d once made it a 13px dot and cut it off)', await page.$eval('.plan-h .d', (e) => e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().width > 40));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  check('Austin: booth rules say notes allowed, phones not allowed', /notes allowed, phones not allowed/i.test(await text(page, '.whatifs')));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  const key = await page.evaluate(() => [...document.querySelectorAll('.row[data-q]')].map((r) => r.dataset.q).find((k) => /City Council/.test(k)));
  check('Austin: asks which council district is yours', !!key);
  await openRow(page, `q:${key}`);
  await shot(page, '04-austin-question');
  // UX review: write-ins fold into one line in a long race (U.S. Senate has four).
  await openRow(page, 'tx-us-senate');
  check('Austin: the U.S. Senate row folds its 4 write-ins into one line', /4 write-in candidates/.test(await text(page, '#i-tx-us-senate .wi-fold')) && !/refers readers to VOTE411/.test(await text(page, '#i-tx-us-senate')), await text(page, '#i-tx-us-senate .wi-fold'));
  await openRow(page, `q:${key}`);
  const finders = await page.$$eval(`.row[data-q="${key}"] .dq-help a`, (as) => as.map((a) => a.textContent));
  check('Austin: the council question links every county’s finder (Travis, Williamson, Hays)', ['Travis', 'Williamson', 'Hays'].every((c) => finders.some((t) => t.includes(c))), finders.join(' | '));
  await tap(page, `.row[data-q="${key}"] [data-act="district"][data-v="tx-austin-council-3"]`);
  check('Austin: District 3 shows, opened; District 1 hides', !!(await page.$('#i-tx-austin-council-3.is-open')) && !(await page.$('#i-tx-austin-council-1')));
  check('Austin: the open race says which district you chose', /You said you’re in District 3/.test(await text(page, '#i-tx-austin-council-3 .ob')));
  const unopp = await text(page, '#sec-judicial .unopp .disc');
  check('Austin: unopposed races fold into one line', /^\d+ unopposed races?\. Nothing to decide\./.test(unopp), unopp);
  await tap(page, '#sec-judicial .unopp .disc');
  check('Austin: the line opens to the list', (await page.$$('#sec-judicial .unopp-list li')).length > 1);
  noErrors(page, 'Austin');
  await ctx.close();
}

/* ---------- the ballot top (flow, Oct 20): the place, the next step, whose picks, the address ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  await page.evaluate(() => document.fonts.ready);
  await shot(page, '03b-austin-top');
  // Austin spans three counties, so the line names just the state; a one-county place names its county.
  check('Ballot top: the place, then where, the ZIP and Change', (await text(page, '.mast .place')) === 'Austin' && (await text(page, '.mast .where')) === 'Texas · 78704 · Change', await text(page, '.mast .where'));
  check('Ballot top: the election office left the masthead', !(await page.$('.mast .office')) && !/Your election office/.test(await text(page, '.mast')));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  check('Ballot top: "Your election office" is in the plan’s details', /Your election office/.test(await text(page, '.whatifs')));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  check('Ballot top: in Austin (Travis, Williamson and Hays) the next step names no one county\'s hours, then says to bring a photo ID', !/Travis County sites/.test(await text(page, '.plan-sub')) && /in your county\..*Bring a photo ID\.$/.test(await text(page, '.plan-sub')), await text(page, '.plan-sub'));
  const box = await text(page, '.addrbox > p');
  // Austin's district maps cover every one of them now (Oct 21), so the address finds them all.
  check('Ballot top: the address box says how many races depend on your address, and what the address can do', /^(\d+) races depend on your address\. Your address can find all \1\.$/.test(box), box);
  check('Ballot top: with "Use my address" and "Official sample ballot"', (await text(page, '.addrbox [data-act="addr-open"]')) === 'Use my address' && (await text(page, '.addrbox a')) === 'Official sample ballot' && /^https:/.test((await page.getAttribute('.addrbox a', 'href')) || ''));
  check('Ballot top: the old head lines are gone', !/in the same order as your ballot/.test(await text(page, '#r-ballot')) && !(await page.$('.bhead .sb')));
  await tap(page, '.addrbox [data-act="addr-open"]');
  check('Ballot top: "Use my address" opens the form in the box', !!(await page.$('.addrbox form[data-form="addr"]')) && await page.evaluate(() => document.activeElement && document.activeElement.id === 'addr-in'));
  // A ZIP alone in the box (a friend's report, Oct 28): no lookup, and a line that says the ballot is fine.
  let zipAsked = 0;
  await page.route('https://geocoding.geo.census.gov/**', (route) => { zipAsked++; return route.abort(); });
  await page.fill('#addr-in', '78744');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForTimeout(300);
  const zipMsg = await text(page, '.addrbox');
  check('Ballot top: a ZIP alone in the address box says the ballot is ready and asks for a street, with no lookup', zipAsked === 0 && /Your ballot is ready from your ZIP\. Add your street address to find your exact districts\./.test(zipMsg), `${zipAsked} asks | ${zipMsg}`);
  await page.unroute('https://geocoding.geo.census.gov/**');
  check('Ballot top: nothing in all caps', (await upperCased(page)).length === 0);
  await noSideScroll(page, 'Ballot top');
  noErrors(page, 'Ballot top');
  await ctx.close();
}

/* ---------- every "go check" gets a button (flow, Oct 20) ---------- */
{
  const { ctx, page } = await newPage();
  let asked = 0;
  await page.route('https://geocoding.geo.census.gov/**', (route) => { asked++; return route.abort(); });
  await openBallot(page, '78704');
  // "Only on some ballots": the address (a state Senate race, so the Census can settle it), the sample ballot, "It's not on my ballot".
  await openRow(page, 'tx-senate-21');
  const may = await page.$$eval('#i-tx-senate-21 .may .may-acts > *', (els) => els.map((e) => e.textContent.trim()));
  check('Maybe box: Check with my address, Official sample ballot, It’s not on my ballot', may.join('|') === 'Check with my address|Official sample ballot|It’s not on my ballot', may.join('|'));
  check('Maybe box: the sample ballot is an official link', /^https:/.test((await page.getAttribute('#i-tx-senate-21 .may a', 'href')) || ''));
  await shot(page, '04b-maybe-box');
  await tap(page, '#i-tx-senate-21 .may [data-act="addr-open"]');
  check('Maybe box: Check with my address opens the address form, focused', !!(await page.$('.addrbox form[data-form="addr"]')) && await page.evaluate(() => document.activeElement && document.activeElement.id === 'addr-in'));
  // The Census doesn't answer: Try again, or pick them yourself.
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('[data-act="addr-retry"]', { timeout: 8000 }).catch(() => {});
  check('Lookup down: one line, then Try again and Pick them myself', (await text(page, 'form[data-form="addr"] [role="status"]')) === 'The Census lookup didn’t answer.' && (await page.$$eval('.addrbox .addr-next button', (els) => els.map((e) => e.textContent.trim()))).join('|') === 'Try again|Pick them myself', await text(page, '.addrbox'));
  await shot(page, '04c-lookup-down');
  const before = asked;
  await tap(page, '[data-act="addr-retry"]');
  await page.waitForSelector('[data-act="addr-retry"]', { timeout: 8000 }).catch(() => {});
  check('Lookup down: Try again asks the Census again with what you typed', asked > before && (await page.inputValue('#addr-in')) === 'a test lookup', `${before} then ${asked}`);
  const firstQ = await page.evaluate(() => document.querySelector('.ledger .row[data-q]').dataset.q);
  await tap(page, '[data-act="addr-pick"]');
  check('Lookup down: Pick them myself closes the form and opens the first district question', !(await page.$('form[data-form="addr"]')) && !!(await page.$(`.row[data-q="${firstQ}"].is-open`)), firstQ);
  // A district question has a last answer for a district you're not in.
  const dv = await page.evaluate(() => [...document.querySelectorAll('.row[data-q]')].map((r) => r.dataset.q).find((k) => /Del Valle/.test(k)));
  await openRow(page, `q:${dv}`);
  const last = await page.$$eval(`.row[data-q="${dv}"] .opts .opt`, (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()).pop());
  check('District question: the last answer is "I’m not in Del Valle ISD"', last === 'I’m not in Del Valle ISD', last);
  const m0 = Number(((await text(page, '.bar-txt')).match(/of (\d+)/) || [])[1]);
  await tap(page, `.row[data-q="${dv}"] [data-act="district"][data-v="none"]`);
  // Kevin, Oct 20: what isn't on your ballot leaves its section for one line at the bottom.
  check('District question: "I’m not in Del Valle ISD" moves it to "Not on your ballot" at the bottom and off the count', !/Del Valle ISD Trustee/.test(await text(page, '#sec-school')) && /^Not on your ballot: .*Del Valle ISD Trustee/.test(await text(page, '#off .disc')) && Number(((await text(page, '.bar-txt')).match(/of (\d+)/) || [])[1]) === m0 - 1, await text(page, '#off .disc'));
  check('District question: a toast says where it went', /Moved to “Not on your ballot” at the bottom/.test(await text(page, '.toast')), await text(page, '.toast'));
  await tap(page, '#off [data-act="open"][data-k="off"]');
  check('Not on your ballot: opened, it lists the race with "It’s on my ballot"', /It’s on my ballot/.test(await text(page, `#off [data-act="district-change"][data-g="${dv}"]`)));
  await tap(page, `#off [data-act="district-change"][data-g="${dv}"]`);
  check('Not on your ballot: "It’s on my ballot" asks the question again in its section', !!(await page.$(`#sec-school .row[data-q="${dv}"]`)) && !(await page.$(`#off [data-g="${dv}"]`)));
  await tap(page, `.row[data-q="${dv}"] [data-act="district"][data-v="none"]`).catch(async () => { await openRow(page, `q:${dv}`); await tap(page, `.row[data-q="${dv}"] [data-act="district"][data-v="none"]`); });
  const council = await page.evaluate(() => [...document.querySelectorAll('.row[data-q]')].map((r) => r.dataset.q).find((k) => /City Council/.test(k)));
  await openRow(page, `q:${council}`);
  check('District question: with no one district to name, "Not in any of these"', (await text(page, `.row[data-q="${council}"] [data-act="district"][data-v="none"]`)) === 'Not in any of these');
  // "It's not on my ballot" hides the race.
  await openRow(page, 'tx-senate-21');
  await tap(page, '#i-tx-senate-21 [data-act="notmine"]:not([data-all])');
  check('Maybe box: It’s not on my ballot moves the race to the list at the bottom', !(await page.$('#i-tx-senate-21')) && !!(await page.$('#off-tx-senate-21')), await text(page, '#off .disc'));
  check('Go check: nothing in all caps', (await upperCased(page)).length === 0);
  await noSideScroll(page, 'Go check');
  page.errors = page.errors.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e));
  noErrors(page, 'Go check');
  await ctx.close();
}
// The address box after a lookup that works (Kevin, Oct 20: "it should show you what's up"): what
// the Census found, with "Not it? Try again"; what it set; what's left for the sample ballot, which
// leads now that "Use my address" has answered all it can. Census is answered here, with a made-up
// address. A reload keeps what was set and never the address.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST ONE, AUSTIN, TX, 78704', geographies: {
    States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: '37' }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2024 State Legislative Districts - Lower': [{ BASENAME: '49' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openBallot(page, '78704');
  const before = await text(page, '.addrbox .addr-n');
  check('Address box before a lookup: "{n} races depend on your address." and how many the address finds', /^(\d+) races depend on your address\. Your address can find all \1\./.test(before), before);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.addrbox .addr-found', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(200);
  check('Address box after a lookup: "Found:" and the Census’s address, tidied, with Not it? Try again', (await text(page, '.addrbox .addr-found')) === 'Found: Test One, Austin, TX 78704 Not it? Try again', await text(page, '.addrbox .addr-found'));
  check('Address box after a lookup: focus lands on what was found', (await focusedFk(page)) === 'addr-found', await focusedFk(page));
  const setLine = 'Set from your address: U.S. Representative, District 37 · State Representative, District 49.';
  check('Address box after a lookup: what it set, by office', (await text(page, '.addrbox .addr-set')) === setLine, await text(page, '.addrbox .addr-set'));
  const left = await text(page, '.addrbox .addr-n');
  const nLeft = Number((left.match(/^(\d+)/) || [])[1]);
  // This made-up match carries no point, so Austin's district maps had nothing to check and their races
  // are left; the line doesn't blame the lookup for races it covers (the maps' own test is below).
  check('Address box after a lookup: the rest counted for the sample ballot', /^\d+ races need your official sample ballot\.$/.test(left) && nLeft < Number((before.match(/^(\d+)/) || [])[1]) && !/depend on your address/.test(left), `${before} then ${left}`);
  const btns = await page.$$eval('.addrbox .row-btns > *', (els) => els.map((e) => `${e.textContent.trim()}${e.classList.contains('dark') ? ' (dark)' : ''}`));
  check('Address box after a lookup: the sample ballot leads', btns.join('|') === 'Official sample ballot (dark)', btns.join('|'));
  check('Address box after a lookup: no question left offers Use my address', !(await page.$('.ledger [data-act="addr-open"]')));
  const said = await turnsUp(page, '.toast', /address/i);
  check('Address box after a lookup: no toast, and nothing in the masthead', !said && !/Set from|districts/i.test(await text(page, '.mast')), `${said} | ${await text(page, '.mast')}`);
  await shot(page, '04d-address-found');
  // Not it? Try again: the form, with what was typed; Cancel brings the result back.
  await tap(page, '.addrbox [data-act="addr-again"]');
  check('Address box: Not it? Try again reopens the form with what you typed, focused', !!(await page.$('.addrbox form[data-form="addr"]')) && (await page.inputValue('#addr-in')) === 'a test lookup' && await page.evaluate(() => document.activeElement && document.activeElement.id === 'addr-in'));
  await tap(page, '.addrbox [data-act="addr-close"]');
  check('Address box: Cancel brings back what was found', (await text(page, '.addrbox .addr-found')) === 'Found: Test One, Austin, TX 78704 Not it? Try again' && (await focusedFk(page)) === 'addr-again', await focusedFk(page));
  // A reload: what was set stays; the address doesn't, anywhere.
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  const street = /test one|a test lookup/i;
  const stored = (await savedVG(page)) || '';
  check('Address after a reload: what was set stays in the box, the address is gone', (await text(page, '.addrbox .addr-set')) === setLine && !(await page.$('.addr-found')) && !street.test(await text(page, 'body')), await text(page, '.addrbox'));
  check('Address after a reload: never in saved state, the page’s address or its history', !street.test(stored) && /Set from your address/.test(stored) && !street.test(page.url()) && !street.test(JSON.stringify(await page.evaluate(() => history.state))), page.url());
  noErrors(page, 'Address box after a lookup');
  await ctx.close();
}
// District maps, Austin first (Oct 21): the Census answers with Austin City Hall's point and its
// block's interior point (a made-up address line; the points are the public building's), and the
// city's and county's maps settle council, trustee, commissioner, JP, constable and SBOE. The maps load
// only after the lookup, and one that fails changes nothing but says so.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, AUSTIN, TX, 78701', coordinates: { x: -97.746669, y: 30.26496 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Travis' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '120th Congressional Districts': [{ BASENAME: '10' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '49' }],
    'Unified School Districts': [{ NAME: 'Austin Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+30.2646818', INTPTLON: '-097.7472987' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  const mapsAsked = [];
  page.on('request', (r) => { if (/\/data\/map-/.test(r.url())) mapsAsked.push(r.url()); });
  await openBallot(page, '78701');
  check('Maps: none load before a lookup', mapsAsked.length === 0, mapsAsked.join(' '));
  const before = await text(page, '.addrbox .addr-n');
  check('Maps: before a lookup, the address finds every race that depends on it', /^(\d+) races depend on your address\. Your address can find all \1\.$/.test(before), before);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(page);
  const set = await text(page, '.addrbox .addr-set');
  check('Maps: City Hall: "Set from your address" names the council seat and the county races', set === 'Set from your address: U.S. Representative, District 10 · State Representative, District 49 · State Board of Education, District 5 · Justice of the Peace, Precinct 5 · Austin City Council, District 9.', set);
  check('Maps: City Hall: the voting precinct, for this visit', (await text(page, '.addrbox .addr-map')) === 'Your voting precinct: 301 (Travis County).', await text(page, '.addrbox .addr-map'));
  check('Maps: City Hall: nothing left for the sample ballot', !(await page.$('.addrbox .addr-n')), await text(page, '.addrbox'));
  const council = await text(page, '.gline:has([data-g="city|Austin City Council Member"]) .gl-t');
  check('Maps: the council question is answered: District 9', council === 'Austin City Council Member: District 9', council);
  await page.waitForTimeout(400);
  const saved = JSON.parse((await savedVG(page)) || '{}');
  const d = Object.values(saved.ballots || saved).find((x) => x && x.districts && x.districts['city|Austin City Council Member'])?.districts || {};
  check('Maps: commissioner and AISD trustee answered "none" (City Hall is in neither precinct 2 or 4, nor trustee district 1, 4, 6 or 7), JP answered 5', d['county|County Commissioner'] === 'none' && d['school|Austin ISD Trustee'] === 'none' && d['judicial|Justice of the Peace'] === 'tx-travis-jp-5' && d['city|Austin City Council Member'] === 'tx-austin-council-9', JSON.stringify(d));
  // Austin's five: the council, Travis's precincts and two trustee maps, and Williamson's SBOE map (Oct 26).
  check('Maps: they loaded after the lookup, each once', mapsAsked.length === 5 && new Set(mapsAsked).size === 5, mapsAsked.join(' '));
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Maps: after a reload, what was set stays and the precinct line (this visit only) goes', (await text(page, '.addrbox .addr-set')) === set && !(await page.$('.addrbox .addr-map')), await text(page, '.addrbox'));
  noErrors(page, 'Maps at City Hall');
  await ctx.close();
  // A map that won't load: the others still answer, and the box says which one it couldn't check.
  const two = await newPage();
  await two.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await two.page.route('**/data/map-travis-county-tx-precincts.topo.json', (route) => route.fulfill({ status: 503, body: 'down' }));
  await openBallot(two.page, '78701');
  await tap(two.page, '.addrbox [data-act="addr-open"]');
  await two.page.fill('#addr-in', 'a test lookup');
  await two.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(two.page);
  const set2 = await text(two.page, '.addrbox .addr-set');
  check('Maps: with the precinct map down, the council map still answers', /Austin City Council, District 9/.test(set2) && !/Justice of the Peace/.test(set2), set2);
  check('Maps: and the box says what it couldn’t check', (await text(two.page, '.addrbox .addr-map')) === 'We couldn’t check your county precinct just now. Your official sample ballot shows it.' && /^\d+ races? needs? your official sample ballot/.test(await text(two.page, '.addrbox .addr-n')), await text(two.page, '.addrbox'));
  two.page.errors = two.page.errors.filter((e) => !/Failed to load resource|503/.test(e));
  noErrors(two.page, 'Maps with one down');
  await two.ctx.close();
  // Witnesses that disagree away from any line (a block the lines cut through): the maps don't guess.
  // Made up: City Hall's point with the Carver Branch Library's block, across town. It comes as a
  // correction ("Not it? Try again") after City Hall itself, so what City Hall set has to go.
  const three = await newPage();
  const split = JSON.parse(JSON.stringify(answer));
  split.result.addressMatches[0].geographies['2020 Census Blocks'] = [{ INTPTLAT: '+30.2702525', INTPTLON: '-097.7223505' }];
  let reply = answer;
  await three.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(reply)})` });
  });
  await openBallot(three.page, '78701');
  await tap(three.page, '.addrbox [data-act="addr-open"]');
  await three.page.fill('#addr-in', 'a test lookup');
  await three.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(three.page);
  check('Maps, corrected: first City Hall', /Austin City Council, District 9/.test(await text(three.page, '.addrbox .addr-set')), await text(three.page, '.addrbox .addr-set'));
  reply = split;
  await tap(three.page, '.addrbox [data-act="addr-again"]');
  await three.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await three.page.waitForFunction(() => !/Austin City Council/.test(document.querySelector('.addrbox .addr-set')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  await mapsSettled(three.page);
  const set3 = await text(three.page, '.addrbox .addr-set');
  check('Maps, corrected: witnesses that disagree settle nothing from the maps, and keep nothing from City Hall', set3 === 'Set from your address: U.S. Representative, District 10 · State Representative, District 49.', set3);
  await three.page.waitForTimeout(300);
  const saved3 = JSON.parse((await savedVG(three.page)) || '{}');
  const s3 = Object.values(saved3.ballots || {}).find((x) => x && x.districts && x.districts['federal|U.S. Representative']) || {};
  check('Maps, corrected: the council, commissioner and JP questions are open again, the constable race a maybe again', s3.districts && s3.districts['city|Austin City Council Member'] === undefined && s3.districts['county|County Commissioner'] === undefined && s3.districts['judicial|Justice of the Peace'] === undefined && !(s3.notMine || []).includes('tx-travis-constable-4'), JSON.stringify([s3.districts, s3.notMine]));
  check('Maps, corrected: and the box says it couldn’t tell (the witnesses disagree with no line near the address)', (await text(three.page, '.addrbox .addr-map')) === 'We couldn’t tell your council district, Austin ISD trustee district and county precinct from your address. Your official sample ballot shows them.', await text(three.page, '.addrbox .addr-map'));
  noErrors(three.page, 'Maps at a line');
  await three.ctx.close();
  // A map that hangs (Codex review of #17): the Census's answers and the quick maps show at once, the
  // stuck one gives up after a few seconds, and the next lookup asks for it again and gets it.
  const four = await newPage();
  await four.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  const PRECINCTS = '**/data/map-travis-county-tx-precincts.topo.json';
  let asks = 0;
  four.page.on('request', (r) => { if (/precincts\.topo\.json/.test(r.url())) asks++; });
  await four.page.route(PRECINCTS, () => { /* never answers */ });
  await openBallot(four.page, '78701');
  await tap(four.page, '.addrbox [data-act="addr-open"]');
  await four.page.fill('#addr-in', 'a test lookup');
  const t0 = Date.now();
  await four.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await four.page.waitForFunction(() => /Austin City Council, District 9/.test(document.querySelector('.addrbox .addr-set')?.textContent || ''), null, { timeout: 4000 }).catch(() => {});
  const quick = Date.now() - t0;
  const set4 = await text(four.page, '.addrbox .addr-set');
  check('Maps, one hanging: Congress and the council show at once, before the stuck map gives up', /^Set from your address: U\.S\. Representative, District 10 · State Representative, District 49 · Austin City Council, District 9\.$/.test(set4) && quick < 4000, `${quick}ms: ${set4}`);
  check('Maps, one hanging: the box says it is still checking, and doesn’t send the precinct’s races to the sample ballot yet', !!(await four.page.$('.addrbox [data-pending]')) && !(await four.page.$('.addrbox .addr-n')), await text(four.page, '.addrbox'));
  await mapsSettled(four.page, 12000);
  check('Maps, one hanging: it gives up and says so', (await text(four.page, '.addrbox .addr-map')) === 'We couldn’t check your county precinct just now. Your official sample ballot shows it.', await text(four.page, '.addrbox .addr-map'));
  await four.page.unroute(PRECINCTS);
  await tap(four.page, '.addrbox [data-act="addr-again"]');
  await four.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await four.page.waitForFunction(() => /Justice of the Peace/.test(document.querySelector('.addrbox .addr-set')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  await mapsSettled(four.page);
  check('Maps, one hanging: the next lookup asks again and gets it', asks === 2 && (await text(four.page, '.addrbox .addr-map')) === 'Your voting precinct: 301 (Travis County).' && /Justice of the Peace, Precinct 5/.test(await text(four.page, '.addrbox .addr-set')), `${asks} asks | ${await text(four.page, '.addrbox')}`);
  four.page.errors = four.page.errors.filter((e) => !/Failed to load resource|abort/i.test(e));
  noErrors(four.page, 'Maps with one hanging');
  await four.ctx.close();
  // A late map after the voter changed things (Codex's confirming round, Oct 26): the Census and the
  // quick maps answer (Congress 10, JP 5, SBOE on); while the Del Valle map is still out, the voter
  // picks Congress 11, takes SBOE off with "Not on my ballot" and puts back the state Senate race the
  // Census took off; then the Del Valle map arrives. Its pass undoes none of it. (The voter's taps
  // have to land before the app gives up on a map, 6 s; the check says so if they didn't.)
  const six = await newPage();
  await six.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  let releaseDv = () => {};
  const dvGate = new Promise((res) => { releaseDv = res; });
  await six.page.route('**/data/map-travis-county-tx-dvisd-trustee.topo.json', async (route) => { await dvGate; return route.continue().catch(() => {}); });
  const CD = 'federal|U.S. Representative';
  const vg6 = async () => Object.values(JSON.parse((await savedVG(six.page)) || '{}').ballots || {}).find((x) => x && x.districts && x.districts[CD]) || {};
  await openBallot(six.page, '78701');
  await tap(six.page, '.addrbox [data-act="addr-open"]');
  await six.page.fill('#addr-in', 'a test lookup');
  await six.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await six.page.waitForFunction(() => /Justice of the Peace, Precinct 5/.test(document.querySelector('.addrbox .addr-set')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  await openRow(six.page, 'tx-us-house-10');
  await tap(six.page, `#i-tx-us-house-10 [data-act="district-change"][data-g="${CD}"]`);
  await tap(six.page, `.row[data-q="${CD}"] [data-act="district"][data-v="tx-us-house-11"]`);
  await openRow(six.page, 'tx-sboe-5');
  const sboeLine = await text(six.page, '#i-tx-sboe-5 .ob-meta');
  await tap(six.page, '#i-tx-sboe-5 [data-act="notmine"]');
  await tap(six.page, '#off [data-act="open"][data-k="off"]');
  await tap(six.page, '#off-tx-senate-21 [data-act="notmine-undo"]');
  const stillOut = !!(await six.page.$('.addrbox [data-pending]'));
  releaseDv();
  await mapsSettled(six.page);
  await six.page.waitForTimeout(250);
  const s6 = await vg6();
  check('Maps, a late map: a race the address put on says so, with "Not on my ballot"', sboeLine === 'Your address puts it on your ballot. Not on my ballot', sboeLine);
  check('Maps, a late map: Congress 11, SBOE off and the Senate race back, all made while a map was still out, survive its pass',
    stillOut && s6.districts[CD] === 'tx-us-house-11' && (s6.notMine || []).includes('tx-sboe-5') && !(s6.mine || []).includes('tx-sboe-5') && (s6.mine || []).includes('tx-senate-21') && !(s6.notMine || []).includes('tx-senate-21')
      && s6.districts['judicial|Justice of the Peace'] === 'tx-travis-jp-5' && !!(await six.page.$('#off-tx-sboe-5')) && !!(await six.page.$('#i-tx-senate-21')),
    `${stillOut ? '' : 'the map was no longer out when the taps finished, so this ran no late pass: '}${JSON.stringify([s6.districts, s6.mine, s6.notMine])}`);
  await openRow(six.page, 'tx-senate-21');
  check('Maps, a late map: the race put back shows as on your ballot, with the way back and no maybe box', (await text(six.page, '#i-tx-senate-21 .ob-meta')) === 'On your ballot. Not on my ballot' && !(await six.page.$('#i-tx-senate-21 .may')), await text(six.page, '#i-tx-senate-21 .ob-meta'));
  six.page.errors = six.page.errors.filter((e) => !/Failed to load resource|abort/i.test(e));
  noErrors(six.page, 'Maps with one held back');
  await six.ctx.close();
  // From the first page, the maps start as soon as the Census names the place, beside its bundle
  // (Oct 21 review): with the bundle slowed down, a map is already on its way before it arrives.
  const five = await newPage();
  await five.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  let mapAt = 0, bundleAt = 0;
  five.page.on('request', (r) => { if (/\/data\/map-/.test(r.url()) && !mapAt) mapAt = Date.now(); });
  await five.page.route('**/data/place-austin-tx.json', async (route) => { await new Promise((res) => setTimeout(res, 1500)); bundleAt = Date.now(); return route.continue(); });
  await five.page.goto(`${BASE}/?today=${TODAY}`);
  await five.page.waitForSelector('#zip');
  await tap(five.page, '.front [data-act="addr-open"]');
  await five.page.fill('#addr-in', 'a test lookup');
  await five.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await five.page.waitForSelector('.door-place', { timeout: 15000 }).catch(() => {});
  check('Maps, first page: a map starts loading before the place’s bundle arrives', mapAt > 0 && bundleAt > 0 && mapAt < bundleAt, `map ${mapAt ? mapAt - bundleAt : 'never'} ms after the bundle`);
  noErrors(five.page, 'Maps from the first page');
  await five.ctx.close();
}
// Williamson County (Oct 26): Round Rock, with the Census mocked at Round Rock City Hall's point and
// its block (the districts are the ones the Census gives the building), settles the county races
// from Williamson's precinct map and SBOE from the Legislative Council's plan.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, ROUND ROCK, TX, 78664', coordinates: { x: -97.677488, y: 30.508886 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Williamson' }], 'Incorporated Places': [{ BASENAME: 'Round Rock' }], '120th Congressional Districts': [{ BASENAME: '17' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '5' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '136' }],
    'Unified School Districts': [{ NAME: 'Round Rock Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+30.5085455', INTPTLON: '-097.6770501' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  const mapsAsked = [];
  page.on('request', (r) => { if (/\/data\/map-/.test(r.url())) mapsAsked.push(r.url().replace(/^.*\/data\/map-/, '')); });
  await openBallot(page, '78664');
  const before = await text(page, '.addrbox .addr-n');
  check('Round Rock maps: before a lookup, the address can find every race that depends on it', /^(\d+) races depend on your address\. Your address can find all \1\.$/.test(before), before);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(page);
  const set = await text(page, '.addrbox .addr-set');
  check('Round Rock maps: City Hall: "Set from your address" names Williamson’s JP Precinct 1 beside the Census’s races', /^Set from your address: U\.S\. Representative, District 17 · State Senator, District 5 · State Representative, District 136 · .*Justice of the Peace, Precinct 1\.$/.test(set), set);
  check('Round Rock maps: City Hall: its voting precinct, from Williamson’s map', (await text(page, '.addrbox .addr-map')) === 'Your voting precinct: 150 (Williamson County).', await text(page, '.addrbox .addr-map'));
  check('Round Rock maps: City Hall: nothing left for the sample ballot', !(await page.$('.addrbox .addr-n')), await text(page, '.addrbox'));
  await page.waitForTimeout(300);
  const saved = JSON.parse((await savedVG(page)) || '{}');
  const s = Object.values(saved.ballots || {}).find((x) => x && x.districts && x.districts['judicial|Justice of the Peace']) || {};
  check('Round Rock maps: JP answered Precinct 1, commissioner "none" (precinct 1 isn’t up), SBOE 5 off (City Hall is in District 10)',
    s.districts && s.districts['judicial|Justice of the Peace'] === 'tx-wilco-jp-1' && s.districts['county|County Commissioner'] === 'none' && (s.notMine || []).includes('tx-sboe-5'), JSON.stringify([s.districts, s.notMine]));
  check('Round Rock maps: the three maps Round Rock reads loaded after the lookup, each once', mapsAsked.length === 3 && new Set(mapsAsked).size === 3 && mapsAsked.every((u) => /^(travis|williamson)-county-tx-/.test(u)), mapsAsked.join(' '));
  noErrors(page, 'Round Rock maps');
  await ctx.close();
}
// Dallas County (Oct 26): one map, the county's precincts merged by district, settles commissioner,
// JP (both places of a precinct), constable and SBOE. The Census is mocked at Dallas City Hall's
// point and block, with the districts the Census gives the building.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, DALLAS, TX, 75201', coordinates: { x: -96.795839, y: 32.776661 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Dallas' }], 'Incorporated Places': [{ BASENAME: 'Dallas' }], '120th Congressional Districts': [{ BASENAME: '33' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '23' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '114' }],
    'Unified School Districts': [{ NAME: 'Dallas Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+32.7761397', INTPTLON: '-096.7955378' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  const mapsAsked = [];
  page.on('request', (r) => { if (/\/data\/map-/.test(r.url())) mapsAsked.push(r.url().replace(/^.*\/data\/map-/, '')); });
  await openBallot(page, '75201');
  const before = await text(page, '.addrbox .addr-n');
  check('Dallas maps: before a lookup, the address can find every race that depends on it', /^(\d+) races depend on your address\. Your address can find all \1\.$/.test(before), before);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(page);
  const set = await text(page, '.addrbox .addr-set');
  check('Dallas maps: City Hall: "Set from your address" names SBOE 13, JP Precinct 1 and Constable Precinct 1', /· State Board of Education, District 13 · Justice of the Peace, Precinct 1 · Constable, Precinct 1\.$/.test(set) && !/Place/.test(set), set);
  check('Dallas maps: City Hall: nothing left for the sample ballot, and the box adds nothing', !(await page.$('.addrbox .addr-n')) && !(await page.$('.addrbox .addr-map')), await text(page, '.addrbox'));
  check('Dallas maps: both of Precinct 1’s JP places are on the ballot, no other precinct’s', !!(await page.$('#i-tx-dallas-jp-1-1')) && !!(await page.$('#i-tx-dallas-jp-1-2')) && !(await page.$('#i-tx-dallas-jp-2-1')));
  await page.waitForTimeout(300);
  const saved = JSON.parse((await savedVG(page)) || '{}');
  const s = Object.values(saved.ballots || {}).find((x) => x && x.districts && x.districts['judicial|Justice of the Peace']) || {};
  check('Dallas maps: commissioner "none" (precinct 3 isn’t up), constable 1, SBOE 13', s.districts && s.districts['county|County Commissioner'] === 'none' && s.districts['county|Constable'] === 'tx-dallas-constable-1' && s.districts['state|Member, State Board of Education'] === 'tx-sboe-13', JSON.stringify(s.districts));
  check('Dallas maps: one map, loaded once after the lookup', mapsAsked.join(' ') === 'dallas-county-tx-county-districts.topo.json', mapsAsked.join(' '));
  noErrors(page, 'Dallas maps');
  await ctx.close();
}
// Harris County (Oct 26): Houston's one map settles commissioner, JP (each precinct's Place 2) and
// SBOE. The Census is mocked at Houston City Hall's point and block, with its real Census districts.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, HOUSTON, TX, 77002', coordinates: { x: -95.369483, y: 29.760724 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Harris' }], 'Incorporated Places': [{ BASENAME: 'Houston' }], '120th Congressional Districts': [{ BASENAME: '18' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '13' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '147' }],
    'Unified School Districts': [{ NAME: 'Houston Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+29.7599317', INTPTLON: '-095.3689337' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  const mapsAsked = [];
  page.on('request', (r) => { if (/\/data\/map-/.test(r.url())) mapsAsked.push(r.url().replace(/^.*\/data\/map-/, '')); });
  await openBallot(page, '77002');
  const before = await text(page, '.addrbox .addr-n');
  check('Houston maps: before a lookup, the address can find every race that depends on it', /^(\d+) races depend on your address\. Your address can find all \1\.$/.test(before), before);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await mapsSettled(page);
  const set = await text(page, '.addrbox .addr-set');
  check('Houston maps: City Hall: "Set from your address" names SBOE 4 and JP Precinct 1', /· State Board of Education, District 4 · Justice of the Peace, Precinct 1\.$/.test(set), set);
  check('Houston maps: City Hall: nothing left for the sample ballot, and the box adds nothing', !(await page.$('.addrbox .addr-n')) && !(await page.$('.addrbox .addr-map')), await text(page, '.addrbox'));
  await page.waitForTimeout(300);
  const saved = JSON.parse((await savedVG(page)) || '{}');
  const s = Object.values(saved.ballots || {}).find((x) => x && x.districts && x.districts['judicial|Justice of the Peace']) || {};
  check('Houston maps: JP 1’s Place 2, SBOE 4, commissioner "none" (precinct 1 isn’t up)', s.districts && s.districts['judicial|Justice of the Peace'] === 'tx-harris-jp-1-2' && s.districts['state|Member, State Board of Education'] === 'tx-sboe-4' && s.districts['county|County Commissioner'] === 'none', JSON.stringify(s.districts));
  check('Houston maps: one map, loaded once after the lookup', mapsAsked.join(' ') === 'harris-county-tx-county-districts.topo.json', mapsAsked.join(' '));
  noErrors(page, 'Houston maps');
  await ctx.close();
}
// Statewide Florida (Miami): the only races that depend on your address are appeals judges, which
// the Census can't settle, so the box leads with the sample ballot; from the first page, the lookup
// shows what it found under the place line, and the box says the sample ballot shows the rest.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST TWO, MIAMI, FL, 33101', geographies: {
    States: [{ STATE: '12' }], 'Incorporated Places': [{ BASENAME: 'Miami' }], 'ZIP Code Tabulation Areas': [{ ZCTA5: '33101' }],
    '119th Congressional Districts': [{ BASENAME: '24' }], '2024 State Legislative Districts - Upper': [{ BASENAME: '38' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openBallot(page, '33101');
  const btns = await page.$$eval('.addrbox .row-btns > *', (els) => els.map((e) => `${e.textContent.trim()}${e.classList.contains('dark') ? ' (dark)' : ''}`));
  // Statewide-only (Kevin, Oct 25): the coverage card under the masthead owns the one dark button; the address
  // box keeps its own job, its sample ballot an outline.
  check('Statewide Florida: the card says your city’s races aren’t in, and the address box offers the sample ballot as an outline', (await text(page, '#r-restore .cov-card .cov-lead')) === 'Your city’s races aren’t in the guide yet.' && /races? depends? on your address\. Your official sample ballot shows which are yours\.$/.test(await text(page, '.addrbox .addr-n')) && btns.join('|') === 'Official sample ballot', `${await text(page, '.addrbox .addr-n')} | ${btns.join('|')}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await tap(page, '.front [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('Statewide Florida from the first page: what was found shows under the place line', (await text(page, '.door-found')) === 'Found: Test Two, Miami, FL 33101 Not it? Try again' && !(await page.$('.front [data-act="addr-open"]')), await text(page, '.door-found'));
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const fbtns = await page.$$eval('.addrbox .row-btns > *', (els) => els.map((e) => `${e.textContent.trim()}${e.classList.contains('dark') ? ' (dark)' : ''}`));
  check('Statewide Florida: nothing here turns on Congress, so the box sends you to the sample ballot', /^\d+ races? needs? your official sample ballot\./.test(await text(page, '.addrbox .addr-n')) && !(await page.$('.addrbox .addr-set')) && fbtns.join('|') === 'Official sample ballot', `${await text(page, '.addrbox')} | ${fbtns.join('|')}`);
  check('Statewide Florida: the box still shows what was found', (await text(page, '.addrbox .addr-found')) === 'Found: Test Two, Miami, FL 33101 Not it? Try again', await text(page, '.addrbox .addr-found'));
  noErrors(page, 'Statewide Florida address');
  await ctx.close();
}
{
  // A ballot that won't load: Try again, with the ZIP still in the box. Then the guide's data itself.
  const { ctx, page } = await newPage();
  await page.route('**/data/place-austin-tx.json', (route) => route.fulfill({ status: 503, body: 'down' }));
  await openZip(page, '78704');
  await page.waitForSelector('[data-act="retry"]', { timeout: 15000 });
  check('Load error: says so, with Try again and the ZIP in the box', /couldn’t load that ballot/.test(await text(page, '.zip-err')) && (await text(page, '[data-act="retry"]')) === 'Try again' && (await page.inputValue('#zip')) === '78704');
  await page.unroute('**/data/place-austin-tx.json');
  await tap(page, '[data-act="retry"]');
  await page.waitForSelector('.door-place', { timeout: 15000 }).catch(() => {});
  check('Load error: Try again finds the same place', /Austin, Texas · 78704/.test(await text(page, '.door-place')), await text(page, '.door-place'));
  await ctx.close();
  const two = await newPage();
  await two.page.route('**/data/index.json', (route) => route.fulfill({ status: 503, body: 'down' }));
  await two.page.goto(`${BASE}/?today=${TODAY}`);
  await two.page.waitForSelector('[data-act="retry"]', { timeout: 15000 });
  check('Load error: the guide’s data down on the first visit, with Try again', /couldn’t reach the guide’s data/.test(await text(two.page, '.zip-err')));
  await two.page.unroute('**/data/index.json');
  await tap(two.page, '[data-act="retry"]');
  await two.page.waitForFunction(() => !document.querySelector('.zip-err') && /\d+ cities/.test(document.querySelector('[data-fk="browse"]')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  check('Load error: Try again loads the first page', !(await two.page.$('.zip-err')) && !!(await two.page.$('[data-fk="browse"]')));
  await two.ctx.close();
}
{
  // The registration alert gets a button (the state's register page comes with the data track; mocked here).
  const { ctx, page } = await newPage();
  await page.route('**/data/state-CO.json', async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    j.howto.registration.register_url = 'https://vote.gov/register/colorado';
    return route.fulfill({ response: r, json: j });
  });
  await openBallot(page, '80205');
  check('Registration alert: "Register now" to the state’s register page', /^Not registered\?/.test(await text(page, '.plan-reg p')) && (await text(page, '.plan-reg a')) === 'Register now' && (await page.getAttribute('.plan-reg a', 'href')) === 'https://vote.gov/register/colorado', await text(page, '.plan-reg'));
  noErrors(page, 'Registration alert');
  await ctx.close();
}

/* ---------- My plan (flow, Oct 20): the cheat sheet, renamed, with "Save it before you go" ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  const endcap = await page.$$eval('.endcap > *', (els) => els.map((e) => e.textContent.trim()));
  check('Ballot end: "That’s your whole ballot. Next, save your plan." with "Open my plan"', endcap.join('|') === 'That’s your whole ballot.|Next, save your plan.|Open my plan', endcap.join('|'));
  await tap(page, '.endcap [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await page.evaluate(() => document.fonts.ready);
  await shot(page, '05b-my-plan');
  check('My plan: titled "Your voting plan", numbered 4 like the first page’s steps', (await text(page, '#cs-h')) === 'Your voting plan' && (await text(page, '.cs-step .step-n')) === '4' && (await page.getAttribute('.cs-step .step-n', 'aria-hidden')) === 'true', await text(page, '.cs-step'));
  check('My plan: Texas says save it, and print it or write it down', (await text(page, '#cheat .save-go')) === 'Save it before you go. Print it or write it down.', await text(page, '#cheat .save-go'));
  check('My plan: in person, the reminder keeps the booth line', /In the booth:/.test(await text(page, '#cheat .remind')));
  check('My plan: the print sheet has the title but no save line', /Your voting plan/.test(await text(page, '#r-print')) && !(await page.$('#r-print .save-go')));
  check('My plan: nothing in all caps', (await upperCased(page)).length === 0);
  noErrors(page, 'My plan');
  await ctx.close();
  const la = await newPage();
  await openBallot(la.page, '90012');
  await tap(la.page, '.foot [data-act="cheat"]');
  await la.page.waitForSelector('#cheat');
  const rem = await la.page.$$eval('#cheat .remind p', (els) => els.map((e) => e.textContent.trim()));
  check('My plan in a mail state: the reminder leads with the mail steps, no booth line', /^Mail your ballot by/.test(rem[0] || '') && !rem.some((x) => /In the booth/.test(x)), rem.join(' | '));
  check('My plan in California: "Print it, copy it, or take a screenshot."', (await text(la.page, '#cheat .save-go')) === 'Save it before you go. Print it, copy it, or take a screenshot.');
  noErrors(la.page, 'My plan in a mail state');
  await la.ctx.close();
}

/* ---------- the share page (flow, Oct 20): Share the guide, a public post, early voting sites ---------- */
{
  // A phone with a share sheet (stubbed: it records what it was handed).
  const { ctx, page } = await newPage();
  await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__shared = d; } }); });
  await openBallot(page, '78702');
  await tap(page, '.foot [data-act="cheat"]');
  await tap(page, '.foot [data-act="view"][data-v="pass"]');
  await page.waitForSelector('#pass');
  check('Share page: the same foot sits above the crowd', (await text(page, '#pass .trust [data-fk="help-how"]')) === 'How this guide works' && (await page.$eval('#pass .trust', (e) => e.nextElementSibling && e.nextElementSibling.className)) === 'crowd' && !(await page.$('#r-trust .trust')));
  await shot(page, '10b-share');
  check('Share page: the lede asks you to make the message your own', (await text(page, '#pass .lede')) === 'Copy a message, make it your own, and send it. Ask each person to text three more.', await text(page, '#pass .lede'));
  // Kevin, Oct 28: "let's have the green button be 'share the guide' and the left go back one step to not two".
  check('Share page: "Share the guide" is the bar’s green button, and the page has no second one', (await text(page, '.foot .fcta[data-act="share-guide"]')) === 'Share the guide' && !(await page.$('#pass [data-act="share-guide"]')));
  check('Share page: the left button and the top link go back one step, to My plan', (await text(page, '.foot .ftog')) === 'Back to my plan' && (await page.getAttribute('.foot .ftog', 'data-v')) === 'cheat' && (await text(page, '#pass [data-fk="pass-back"]')) === 'Back to my plan' && (await page.getAttribute('#pass [data-fk="pass-back"]', 'data-v')) === 'cheat');
  await tap(page, '[data-act="share-guide"]');
  const shared = await page.evaluate(() => window.__shared || null);
  const fam = await text(page, '#msg-fam');
  check('Share the guide: the share sheet gets the friends message, with the guide as its link', !!shared && shared.url === 'https://vote.kevinhg.com/' && shared.title === 'Quickly make your voting plan.' && /^Got a plan to vote\? Here’s a guide to help you sort through your ballot\./.test(shared.text) && !shared.text.includes('https://') && /text three people/.test(shared.text), JSON.stringify(shared));
  check('Share page: a public post goes with the friends message, official links with work, school and neighborhood groups', (await text(page, '#pass .msgs.fam h4')) === 'For friends, family and public posts' && (await text(page, '#pass .msgs.pub h4')) === 'For work, school and neighborhood groups' && fam.includes('https://vote.kevinhg.com/'));
  const order = await page.$$eval('#pass .checks [data-act="tick"]', (els) => els.map((e) => e.dataset.k));
  check('Share page: the spots to post follow the two messages, a public post third', order.join() === 'family,friends,post,school,work,hood', order.join());
  const spots = await page.evaluate(() => { const ul = document.querySelector('#pass .checks'); const h = ul.previousElementSibling; return [h.tagName, h.textContent.trim()]; });
  check('Share page: "Good spots to post", with no line under it', spots.join() === 'H3,Good spots to post' && !/Saved on this device/.test(await text(page, '#pass')), spots.join());
  // The crowd (Kevin, Oct 20: "Too much space above the people's heads"): crowd.webp's heads start
  // at row 144 of 480, so the box starts just above them; every head stays whole.
  const crowd = await page.evaluate(() => {
    const el = document.querySelector('#pass .crowd'); const c = el.getBoundingClientRect();
    const img = c.height * (parseFloat(getComputedStyle(el).backgroundSize.split(' ')[1]) / 100);
    const heads = c.bottom - img + img * 144 / 480;
    const words = Math.max(...[...document.querySelectorAll('#pass .wrap *')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().bottom));
    return { gap: Math.round(heads - words), whole: Math.round(heads - c.top), img: Math.round(img) };
  });
  check('Share page: the crowd sits close under the last words, every head whole', crowd.gap > 16 && crowd.gap <= 40 && crowd.whole >= 0 && crowd.img >= 180, JSON.stringify(crowd));
  const pub = await text(page, '#msg-pub');
  check('Share page: during early voting the work message links the early voting sites, not Election Day’s', /Find early voting places: https:\/\/www\.votetexas\.gov\/voting\/where\.html/.test(pub) && !pub.includes(new URL(BASE).host), pub);
  noErrors(page, 'Share the guide');
  await ctx.close();
  // No share sheet (most desktops): the message is copied instead.
  const two = await newPage();
  await two.page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } });
  });
  await openBallot(two.page, '78702');
  await tap(two.page, '#plan [data-act="view"][data-v="pass"]');
  await tap(two.page, '[data-act="share-guide"]');
  await two.page.waitForSelector('.toast:not([hidden])', { timeout: 3000 }).catch(() => {});
  const copied = await two.page.evaluate(() => window.__copied || '');
  check('Share the guide with no share sheet: copies the friends message and says so', /^I just voted! Got a plan to vote\? Here’s a guide to help you sort through your ballot: https:\/\/vote\.kevinhg\.com\/\n\nIf you’ve already voted/.test(copied), copied.slice(0, 80));
  check('Share the guide with no share sheet: the toast says copied', /^Copied\. Paste it into your group chat\./.test(await text(two.page, '.toast')), await text(two.page, '.toast'));
  noErrors(two.page, 'Share the guide, copied');
  await two.ctx.close();
  // Orlando's county opened early voting on Oct 19: its own early voting page, not its polling-place finder.
  const orl = await newPage();
  await openBallot(orl.page, '32801');
  await tap(orl.page, '.foot [data-act="cheat"]');
  await tap(orl.page, '.foot [data-act="view"][data-v="pass"]');
  const op = await text(orl.page, '#msg-pub');
  check('Share page: Orlando’s work message links Orange County’s early voting sites', /Find early voting places in Orlando: https:\/\/voteorangefl\.gov\/vote-early\//.test(op) && !/find-your-polling-place/.test(op), op);
  await orl.ctx.close();
}

/* ---------- what you carry away, and what stays on the phone (Dec 24): the plan's Copy, Copy link, Text and Email each hand
   over the picks on the screen; the work message stays the work message; a pick made and one cleared just before the page
   closes are both kept ---------- */
{
  const { ctx, page } = await newPage();
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } }); });
  const copiedBy = async (sel) => { await page.evaluate(() => { window.__copied = null; }); await tap(page, sel); await page.waitForFunction(() => window.__copied !== null, null, { timeout: 3000 }).catch(() => {}); return (await page.evaluate(() => window.__copied)) || ''; };
  await openBallot(page, '80202');
  const pickOn = async (id, v) => { await tap(page, `#i-${id} [data-act="row"]`); await tap(page, `#i-${id} [data-act="pick"][data-v="${v}"]`); };
  await pickOn('co-amendment-81', 'NO');
  await pickOn('co-amendment-82', 'YES');
  await tap(page, '#i-co-amendment-81 [data-act="row"]');
  // The next tap and the page closing land inside the quarter second the save waits for.
  await page.evaluate(() => { document.querySelector('#i-co-amendment-81 [data-act="clear"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); location.href = 'about:blank'; });
  await page.waitForURL('about:blank');
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const kept = await page.evaluate(() => ['81', '82'].map((n) => document.getElementById(`i-co-amendment-${n}`)?.hasAttribute('data-undecided')));
  check('Closed right after a tap: the pick cleared is cleared, the one made before it is kept', kept.join() === 'true,false', kept.join());
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  const plan = await copiedBy('[data-act="copy"]');
  check('My plan, Copy as text: the picks on the screen, and blanks for the rest', /^My ballot: Denver 80202\./.test(plan) && /^Amendment 82[^\n]*: Yes$/m.test(plan) && /^Amendment 81[^\n]*: ____$/m.test(plan), plan.slice(0, 300));
  await tap(page, '[data-act="save-open"]');
  const link = await copiedBy('[data-act="copy-link"]');
  const hrefs = await page.$$eval('.save a[href]', (as) => as.map((a) => decodeURIComponent(a.getAttribute('href'))));
  check('My plan: Copy link, Text it to me and Email it to me all carry the link on the screen', /#v[12]~CO~denver-co~80202~/.test(link) && link === (await page.inputValue('.save-url')) && /^sms:/.test(hrefs[0]) && /^mailto:/.test(hrefs[1]) && hrefs.every((h) => h.endsWith(link)), `${link} | ${hrefs.join(' | ')}`);
  await tap(page, '#cheat [data-act="view"][data-v="pass"]');
  await page.waitForSelector('#pass');
  const [fam, pub] = [await copiedBy('[data-act="copy-msg"][data-k="fam"]'), await copiedBy('[data-act="copy-msg"][data-k="pub"]')];
  const shows = async (sel) => (await text(page, sel)).replace(/\s+/g, ' ');
  check('Share page: each Copy button copies the message above it, and only the friends one names this guide', fam.replace(/\s+/g, ' ').trim() === await shows('#msg-fam') && pub.replace(/\s+/g, ' ').trim() === await shows('#msg-pub') && fam.includes('vote.kevinhg.com') && !!pub && !pub.includes('kevinhg.com'), `${fam.slice(0, 160)} || ${pub.slice(0, 160)}`);
  noErrors(page, 'What you carry away');
  await ctx.close();
}
/* ---------- a phone that blocks storage (a private window, cookies off): nothing can be saved, and everything still works ---------- */
{
  const { ctx, page } = await newPage();
  await page.addInitScript(() => { for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } }); });
  await openBallot(page, '80202');
  await tap(page, '#i-co-amendment-81 [data-act="row"]');
  await tap(page, '#i-co-amendment-81 [data-act="pick"][data-v="NO"]');
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  check('Storage blocked: a ballot opens, takes a pick, and the plan and its link carry it', /Amendment 81[^|]*No/.test(await page.$$eval('#cheat tbody tr', (rs) => rs.map((r) => r.textContent.replace(/\s+/g, ' ')).join(' | '))) && !!link.split('~')[4], link);
  noErrors(page, 'Storage blocked');
  await ctx.close();
}

/* ---------- resume (flow, Oct 20): "Welcome back" on a started ballot, once per visit ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  check('Resume: not on a first visit', !(await page.$('.resume')));
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item]').dataset.item);
  await openRow(page, id);
  await tap(page, `#i-${id} [data-act="pick"][data-v="YES"]`);
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForSelector('#plan');
  const m = Number(((await text(page, '.bar-txt')).match(/of (\d+)/) || [])[1]);
  await shot(page, '03c-resume');
  check('Resume: a started ballot says "Welcome back. You’ve decided 1 of M."', (await text(page, '.resume #rs-h')) === `Welcome back. You’ve decided 1 of ${m}.`, await text(page, '.resume'));
  check('Resume: above the plan, with "Pick up where I left off" and a small close', await page.evaluate(() => document.querySelector('.resume').getBoundingClientRect().bottom <= document.getElementById('plan').getBoundingClientRect().top)
    && (await text(page, '.resume [data-act="next"]')) === 'Pick up where I left off' && (await page.getAttribute('.resume [data-act="resume-x"]', 'aria-label')) === 'Close');
  const first = await page.evaluate(() => { const r = document.querySelector('.ledger .row[data-undecided]'); return r && (r.dataset.item ? `i-${r.dataset.item}` : r.id); });
  await tap(page, '.resume [data-act="next"]');
  const opened = await page.$$eval('.ledger .row.is-open', (els) => els.map((e) => e.id));
  check('Resume: "Pick up where I left off" opens the first thing left, and the line goes', !(await page.$('.resume')) && opened.length === 1 && opened[0] === first, `${opened.join()} vs ${first}`);
  await page.reload();
  await page.waitForSelector('.resume');
  await tap(page, '.resume [data-act="resume-x"]');
  check('Resume: the close takes it away, focus on to the plan', !(await page.$('.resume')) && (await focusedFk(page)) === 'plan-k', await focusedFk(page));
  await page.reload();
  await page.waitForSelector('.resume');
  await tap(page, `#i-${id} > [data-act="row"]`);
  check('Resume: any other tap takes it away too, and does what it says', !(await page.$('.resume')) && !!(await page.$(`#i-${id}.is-open`)));
  await tap(page, '.foot [data-act="cheat"]');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  noErrors(page, 'Resume');
  await ctx.close();
  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan');
  check('Resume: a save link never says "Welcome back"', !(await fresh.page.$('.resume')));
  await fresh.ctx.close();
}

/* ---------- the shelf's two forms (Kevin, Oct 21: "much cleaner forms that don't feel overwhelming") ----------
   Report a problem asks for a note and an optional way back; Request a city for the city, its ZIP and a way
   back. The page collects the rest and shows it under "We'll send along" before it goes. Both post into
   Kevin's Google Form, whose response sheet is the pipeline's queue. The post is caught (catchForm), never
   sent. What must never go along: the address typed in the address box (or the one the Census found), and
   anything from the page's hash, where a save link carries picks. */
{
  const { ctx, page } = await newPage();
  const posts = await catchForm(page);
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST ONE, AUSTIN, TX, 78704', geographies: {
    States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: '37' }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2024 State Legislative Districts - Lower': [{ BASENAME: '49' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openBallot(page, '78704');
  // An address typed and looked up first, and a save link's hash in the page's address.
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', '12 Testing Lane');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.addrbox .addr-found', { timeout: 8000 });
  await page.evaluate(() => history.replaceState(history.state, '', `${location.pathname}${location.search}#v1~TX~austin-tx~78704~zz9pick`));
  const NEVER = /testing lane|test one|zz9pick|v1~/i;
  // Report a problem for the page as a whole, from How this guide works: one line, a note, a way back, and the list of what goes along.
  await openReport(page);
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  await settle(page);
  let v = await rfVals(page);
  check('Report a problem: one line, then just a note and a way back', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Report a problem' && (await text(page, '.sheet-panel.shelf .rp-intro')) === 'Tell Kevin what’s off. A sentence is plenty.' && JSON.stringify(v) === '{"wrong":"","reach":""}', JSON.stringify(v));
  check('Report a problem: its two questions in the guide’s words, the way back marked optional', (await page.$$eval('.sheet-panel.shelf .rp-f label', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).join('|') === 'What’s wrong?|Want a reply? optional'
    && (await text(page, '#rf-reach-h')) === 'An email or phone, only if you’d like one back.' && (await page.getAttribute('#rf-wrong', 'aria-required')) === 'true' && !(await page.getAttribute('#rf-reach', 'aria-required')));
  const along = await alongOf(page);
  // Kevin, Oct 28: folded, and called something clearer ("what'll be sent"); what's posted doesn't change.
  check('Report a problem: "What’ll be sent", folded shut at the foot, names the page, the place and ZIP, the page’s address with the build, the data date, and the browser', (await text(page, 'details.rp-along > summary')) === 'What’ll be sent' && (await page.getAttribute('details.rp-along', 'open')) === null && !(await page.isVisible('.rp-along li')) && along.length === 5 && along[0] === 'Page: Your ballot' && along[1] === 'Place: Austin, 78704'
    && new RegExp(`^Page link: ${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\?today=${TODAY} \\(build ([0-9a-f]{7}|dev)\\)$`).test(along[2]) && /^Data built: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/.test(along[3]) && /^Browser: .+, 380px wide$/.test(along[4])
    && !/Add anything else/.test(await text(page, '.sheet-panel.shelf')), along.join(' | '));
  check('Report a problem: the list never shows the address or the page’s hash', !NEVER.test(await text(page, '.sheet-panel.shelf')), await text(page, '.rp-along'));
  check('Report a problem: one fine line says where it goes', (await text(page, '.sheet-panel.shelf .rp-fine')) === 'Your request goes to Kevin’s Google Form. Nothing you type here is saved in the guide.');
  check('Report a problem: a touch lands on Cancel, not in a box, so no keyboard jumps over the sheet', (await focusedFk(page)) === 'sheet-x' && (await text(page, '.sheet-panel.shelf [data-fk="sheet-x"]')) === 'Cancel', await focusedFk(page));
  await tap(page, 'details.rp-along > summary');
  check('Report a problem: tapped, What’ll be sent opens to its list', (await page.getAttribute('details.rp-along', 'open')) !== null && (await page.isVisible('.rp-along li')));
  await tap(page, 'details.rp-along > summary');
  check('Report a problem: and folds shut again', (await page.getAttribute('details.rp-along', 'open')) === null);
  check('Report a problem: the page behind is out of reach', !!(await page.$('#app[inert]')));
  // Send with the one required box empty: nothing goes, and it says so at the box.
  await tap(page, SEND);
  check('Report a problem: Send with "What’s wrong?" empty sends nothing and says so at the box', posts.list.length === 0 && (await text(page, '#rf-err')) === 'Say what’s wrong first.' && (await page.getAttribute('#rf-wrong', 'aria-invalid')) === 'true' && (await focusedFk(page)) === 'rf-wrong', await focusedFk(page));
  await page.fill('#rf-wrong', 'Sunday early voting hours look off.');
  const altWrong = new URL((await page.getAttribute('.sheet-panel.shelf a[data-rp-alt]', 'href')) || 'about:blank').searchParams.get('entry.780704302') || '';
  check('Report a problem: typing takes the line away, and the new-tab link carries your note and the list', !(await page.$('#rf-err')) && (await text(page, '.sheet-panel.shelf a[data-rp-alt]')) === 'Open the form in a new tab instead'
    && altWrong === `Sunday early voting hours look off.\n\nSent along:\n${along.join('\n')}`, altWrong.replace(/\n/g, ' / '));
  // While it's out, the button says so and sending again does nothing. (Enter in a box is the other way
  // to send; a tap would wait for the button, which reads as off.)
  posts.holdNext();
  await tap(page, SEND);
  check('Report a problem: while sending, the button reads Sending... and is off', (await text(page, SEND)) === 'Sending...' && (await page.getAttribute(SEND, 'aria-disabled')) === 'true');
  // Typing while it's out can't be lost when "Sent" takes the form's place: the fields are read-only
  // until it settles (Codex, Oct 21).
  await page.focus('#rf-reach');
  await page.keyboard.type('Ask for Sam');
  check('Report a problem: while sending, the fields are read-only, so nothing typed then is lost', (await page.$$eval('.sheet-panel.shelf [data-rf]', (els) => els.every((e) => e.readOnly))) && (await page.inputValue('#rf-reach')) === '' && (await focusedFk(page)) === 'rf-reach', `${await page.inputValue('#rf-reach')} ${await focusedFk(page)}`);
  await page.press('#rf-reach', 'Enter');
  await page.waitForTimeout(150);
  posts.release();
  await page.waitForSelector('.rp-sent');
  const p = posts.list[0];
  check('Report a problem: one post, with all five of the form’s ids: the page, the place, your note with the list under it, the page’s address with the build', posts.list.length === 1 && FORM_IDS.every((k) => p.has(k)) && p.get('entry.90887649') === 'Your ballot' && p.get('entry.628621310') === 'Austin, 78704'
    && p.get('entry.780704302') === `Sunday early voting hours look off.\n\nSent along:\n${along.join('\n')}` && (p.get('entry.1986493507') || '').startsWith(`${BASE}/?today=${TODAY} (build `) && p.get('entry.2040687555') === '', `${posts.list.length}: ${p}`);
  check('Report a problem: every value the page filled in is on the list as it was posted (Codex, Oct 21)', along.includes(`Page: ${p.get('entry.90887649')}`) && along.includes(`Place: ${p.get('entry.628621310')}`) && along.includes(`Page link: ${p.get('entry.1986493507')}`), along.join(' | '));
  check('Report a problem: the post never carries the address typed, the address found, or the save link’s hash', !NEVER.test(postText(p)), postText(p).replace(/\n/g, ' / '));
  check('Report a problem: Sent, in place, with Done', (await text(page, '.rp-sent p')) === 'Sent. Kevin reads every one.' && (await focusedFk(page)) === 'report-done' && !(await page.$('.sheet-panel.shelf form')) && (await text(page, '.sheet-panel.shelf [data-fk="sheet-x"]')) === 'Close', await text(page, '.rp-sent'));
  check('Report a problem: nothing typed is saved in the guide or in its link', !/Sunday early voting/.test((await savedVG(page)) || '') && !/Sunday/.test(await page.evaluate(() => decodeURIComponent(location.href))));
  await tap(page, '[data-fk="report-done"]');
  await settle(page);
  check('Report a problem: Done closes it, focus back on the foot’s How link', !(await page.$('.sheet-panel.shelf')) && !(await page.$('#app[inert]')) && (await focusedFk(page)) === 'help-how', await focusedFk(page));
  // Request a city: which city (required), the ZIP and a way back (both optional), and a shorter list.
  await tap(page, '#r-trust [data-fk="help-city"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="city"]');
  v = await rfVals(page);
  check('Request a city: one line, which city, the ballot’s ZIP and a way back, the last two marked optional', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Request a city' && (await text(page, '.sheet-panel.shelf .rp-intro')) === 'Tell Kevin which city to add next.' && v.city === '' && v.zip === '78704' && v.reach === '' && Object.keys(v).length === 3
    && (await page.$$eval('.sheet-panel.shelf .rp-f label', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).join('|') === 'Which city or town?|ZIP optional|Want to hear when it’s up? optional', JSON.stringify(v));
  const cityAlong = await alongOf(page);
  check('Request a city: a shorter list: the page, the place, the page’s address and the data date', cityAlong.length === 4 && cityAlong[0] === 'Page: Your ballot' && cityAlong[1] === 'Place: Austin, 78704' && /^Page link: /.test(cityAlong[2]) && /^Data built: /.test(cityAlong[3]), cityAlong.join(' | '));
  await tap(page, SEND);
  check('Request a city: Send with no city sends nothing and says so', posts.list.length === 1 && (await text(page, '#rf-err')) === 'Type the city first.', await text(page, '#rf-err'));
  await page.fill('#rf-city', 'Round Rock');
  await page.fill('#rf-zip', '78664x');
  check('Request a city: the ZIP takes digits only', (await page.inputValue('#rf-zip')) === '78664', await page.inputValue('#rf-zip'));
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  const c = posts.list[1];
  check('Request a city: posts as the city form always has, the city after "Please add ", the list under it', !!c && FORM_IDS.every((k) => c.has(k)) && c.get('entry.90887649') === 'Please add my city' && c.get('entry.628621310') === '78664'
    && c.get('entry.780704302') === `Please add Round Rock\n\nSent along:\n${cityAlong.join('\n')}` && cityAlong.includes(`Page link: ${c.get('entry.1986493507')}`) && !NEVER.test(postText(c)), c ? c.toString() : 'no post');
  await page.keyboard.press('Escape');
  await settle(page);
  check('Request a city: Escape closes it', !(await page.$('.sheet-panel.shelf')) && (await focusedFk(page)) === 'help-city', await focusedFk(page));
  // The menu's Report a problem takes the menu's place, as Quick picks does; closing goes back to the bar.
  await menu(page);
  await tap(page, '.sheet-panel button.nv-report');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  check('Report a problem from the menu: in the menu’s place, for the ballot page', (await alongOf(page))[0] === 'Page: Your ballot' && !(await page.$('.sheet-panel.toc')));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('Report a problem from the menu: Cancel goes back to the bar’s menu button', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'bar-menu', await focusedFk(page));
  // An open row's Report a problem names the race in the list, and sends its id after it.
  await openRow(page, 'tx-governor');
  const RP = '#i-tx-governor [data-act="shelf"][data-kind="report"]';
  const title = await page.getAttribute(RP, 'data-what');
  await tap(page, RP);
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  const rowAlong = await alongOf(page);
  check('Report a problem from a row: the list names that race with its record id', !!title && !/\[/.test(title) && rowAlong.includes(`About: ${title} [tx-governor]`), rowAlong.join(' | '));
  await page.fill('#rf-wrong', 'A candidate is missing.');
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  check('Report a problem from a row: sends the race with its id after it, as the list showed it', posts.list[2]?.get('entry.90887649') === `${title} [tx-governor]` && rowAlong.includes(`About: ${posts.list[2]?.get('entry.90887649')}`) && posts.list[2]?.get('entry.780704302').includes(`\nAbout: ${title} [tx-governor]\n`), posts.list[2]?.get('entry.90887649'));
  await tap(page, '[data-fk="report-done"]');
  await settle(page);
  check('Report a problem from a row: Done goes back to the row’s Report a problem', (await focusedFk(page)) === 'rp-tx-governor', await focusedFk(page));
  // Full details: the shelf comes up over it; Full details waits behind, inert, and is there again after.
  await tap(page, '#i-tx-governor [data-act="reader"]');
  await page.waitForSelector('.reader');
  await tap(page, '.reader [data-act="shelf"][data-kind="report"]');
  await page.waitForSelector('.sheet-panel.shelf');
  await settle(page);
  const rdAlong = await alongOf(page);
  check('Report a problem from Full details: opens on top, Full details inert behind it, the list saying where it came from', !!(await page.$('#r-sheet > .reader[inert]')) && rdAlong[0] === 'Page: Your ballot, Full details' && rdAlong.includes(`About: ${title} [tx-governor]`)
    && await page.evaluate(() => { const s = document.querySelector('.sheet-panel.shelf'); const r = s.getBoundingClientRect(); return document.elementFromPoint(r.left + 24, r.top + 24)?.closest('.sheet-panel.shelf') === s; }), rdAlong.join(' | '));
  await page.focus('#rf-reach');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  check('Report a problem: Tab stays in the shelf over Full details', await page.evaluate(() => !!document.activeElement?.closest('.sheet-panel.shelf')));
  // A failed send says so and offers the form in a new tab with what you typed; then it can try again.
  await page.fill('#rf-wrong', 'One write-in is missing.');
  posts.fail = true;
  await tap(page, SEND);
  await page.waitForSelector('.rp-fail');
  const alt = new URL((await page.getAttribute('.rp-fail a', 'href')) || 'about:blank');
  check('Report a problem: a send that fails says so, with the form in a new tab carrying what you typed', (await text(page, '.rp-fail')) === 'That didn’t send. Open the form in a new tab instead.' && /^One write-in is missing\.\n\nSent along:\n/.test(alt.searchParams.get('entry.780704302') || '') && alt.searchParams.get('entry.90887649') === `${title} [tx-governor]`
    && (await text(page, SEND)) === 'Send' && (await focusedFk(page)) === 'report-send', `${await text(page, '.rp-fail')} | ${alt.search}`);
  check('Report a problem: after a failed send the fields can be edited again', await page.$$eval('.sheet-panel.shelf [data-rf]', (els) => els.length === 2 && els.every((e) => !e.readOnly)));
  // No answer in 15 seconds: it may have arrived, so the sheet says it couldn't confirm, not that it failed.
  posts.fail = false;
  posts.holdNext();
  await tap(page, SEND);
  await page.waitForFunction(() => /Couldn’t confirm/.test(document.querySelector('.rp-fail')?.textContent || ''), null, { timeout: 25000 });
  check('Report a problem: no answer in 15 seconds says it couldn’t confirm it sent, offering the form in a new tab', (await text(page, '.rp-fail')) === 'Couldn’t confirm it sent. Open the form in a new tab instead.' && (await text(page, SEND)) === 'Send'
    && await page.$$eval('.sheet-panel.shelf [data-rf]', (els) => els.every((e) => !e.readOnly)), await text(page, '.rp-fail'));
  posts.release();
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  check('Report a problem: it can try again', posts.list.length === 6 && posts.list[5].get('entry.90887649') === `${title} [tx-governor]`, posts.list.at(-1)?.get('entry.90887649'));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('Report a problem: closing it leaves Full details as it was, back at its Report a problem', !!(await page.$('#r-sheet > .reader:not([inert])')) && !(await page.$('.sheet-panel.shelf')) && (await focusedFk(page)) === 'rd-rp-tx-governor', await focusedFk(page));
  await tap(page, '[data-act="reader-close"]');
  await settle(page);
  // An error the page caught goes along, last, its URL without query or hash (errors.ts), even when the query
  // holds an apostrophe (Codex, Oct 21: "12 O'Test Lane" kept its tail).
  await page.evaluate(() => { setTimeout(() => { throw new Error("A test error, on purpose: https://example.test/p?address=12%20O'Test%20Lane#v1~zz9pick"); }, 0); });
  await page.waitForTimeout(100);
  page.errors = page.errors.filter((e) => !/on purpose/.test(e));
  await openReport(page);
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  const errAlong = await alongOf(page);
  check('Report a problem: the last error the page caught goes along, its URL cut at the query', /^Error the page caught: Error: A test error, on purpose: https:\/\/example\.test\/p( \(.*\))? at \d{2}:\d{2}$/.test(errAlong.at(-1) || '') && !NEVER.test(errAlong.join('\n')) && !/Lane|address=/.test(errAlong.join('\n')), errAlong.at(-1));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  await noSideScroll(page, 'Report a problem');
  noErrors(page, 'Report a problem');
  await ctx.close();
}
/* The first page: the forms before there is any ballot, and with a ZIP in the box; Support's share there is
   the guide's own link. A mouse lands in the box to type in. */
{
  const { ctx, page } = await newPage();
  await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__shared = d; } }); });
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await openReport(page, '.door-foot', (s) => page.click(s));
  await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
  await settle(page);
  let a = await alongOf(page);
  check('Report a problem on the first page: opens before any ballot, for the first page, a mouse landing in "What’s wrong?"', a[0] === 'Page: First page' && !a.some((l) => /^Place:/.test(l)) && (await focusedFk(page)) === 'rf-wrong', `${a.join(' | ')} ${await focusedFk(page)}`);
  await page.keyboard.press('Escape');
  await settle(page);
  await page.fill('#zip', '78704');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  await openReport(page, '.door-foot');
  await page.waitForSelector('.sheet-panel.shelf');
  a = await alongOf(page);
  check('Report a problem on the first page: with a ZIP, the place and the ZIP', a[0] === 'Page: First page' && a[1] === 'Place: Austin, 78704', a.join(' | '));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  await tap(page, '.door-foot [data-fk="help-city"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="city"]');
  check('Request a city on the first page: the ZIP in the box', (await page.inputValue('#rf-zip')) === '78704');
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('Request a city on the first page: Cancel, and the first page is as you left it', (await page.inputValue('#zip')) === '78704' && !(await page.$('.sheet-panel')) && !!(await page.$('.door-place')));
  await tap(page, '.door-foot [data-fk="help-support"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="support"]');
  await tap(page, '.sheet-panel.shelf [data-act="shelf-share"]');
  await page.waitForTimeout(200);
  const shared = await page.evaluate(() => window.__shared || null);
  check('Support on the first page: "send the guide to a friend" shares the guide’s own link', !!shared && shared.url === 'https://vote.kevinhg.com/', JSON.stringify(shared));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  noErrors(page, 'The shelf on the first page');
  await ctx.close();
}

/* ---------- the bar and the menu (flow, Oct 20) ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  const acts = await page.$$eval('.foot button', (els) => els.map((e) => e.dataset.act));
  check('Bar: two buttons, the menu and My plan', acts.join() === 'toc,cheat' && (await text(page, '.foot [data-act="cheat"]')) === 'My plan', acts.join());
  const bar = await text(page, '.bar-txt');
  const [n0, m0] = (bar.match(/^(\d+) of (\d+) decided$/) || []).slice(1).map(Number);
  const shown = await page.evaluate(() => { const c = document.querySelector('.menu-btn').cloneNode(true); c.querySelectorAll('.vh').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); });
  check('Bar: the menu button shows "N of M"; its .bar-txt reads "N of M decided"', n0 === 0 && m0 > 0 && shown === `0 of ${m0}` && !!(await page.$('.menu-btn svg.burger')), `${shown} / ${bar}`);
  check('Bar: no rail on a phone', !(await page.$('.rail')));
  await menu(page);
  await shot(page, '08-menu');
  check('Menu: "Your ballot" with Close, focus on Close', (await text(page, '.sheet-panel #sh-h')) === 'Your ballot' && (await text(page, '.sheet-panel [data-fk="sheet-x"]')) === 'Close' && (await focusedFk(page)) === 'sheet-x');
  const order = await page.$$eval('.sheet-panel .sheet-bd button', (els) => els.map((e) => `${e.dataset.act}${e.dataset.to ? `:${e.dataset.to}` : ''}`));
  check('Menu: Next up first, then your next step and Quick picks, then the switch right above the sections', order.slice(0, 5).join() === 'next,jump:plan,picks,only,jump:federal', order.slice(0, 5).join());
  check('Menu: the switch reads "Hide races I’ve decided"', (await text(page, '.sheet-panel [data-act="only"]')) === 'Hide races I’ve decided', await text(page, '.sheet-panel [data-act="only"]'));
  const rows = await page.$$eval('.sheet-panel .nv', (els) => els.map((e) => [e.querySelector('.nv-t').textContent.trim(), e.querySelector('.nv-n').textContent.trim()]));
  const names = rows.map((r) => r[0]);
  check('Menu: your next step, Quick picks, each section on the page, My plan, Report a problem, then How this guide works', names[0] === 'Your next step' && names[1] === 'Quick picks' && names.slice(-3).join() === 'My plan,Report a problem,How this guide works'
    && JSON.stringify(names.slice(2, -3)) === JSON.stringify(await page.$$eval('.ledger .sec .sec-t', (els) => els.map((e) => e.textContent.trim()))), names.join(' | '));
  const left = rows.reduce((n, [, r]) => n + Number((r.match(/^(\d+) left$/) || [])[1] || 0), 0);
  check('Menu: what each section has left adds up to the bar', left === m0 - n0 && rows.every(([, r]) => r === '' || r === 'Done' || /^\d+ left$/.test(r)), `${left} vs ${m0 - n0}`);
  const first = await page.evaluate(() => { const r = document.querySelector('.ledger .row[data-undecided]'); return r && (r.dataset.item || `q:${r.dataset.q}`); });
  check('Menu: "Next up" names the first thing left on the page', (await page.getAttribute('.sheet-panel [data-act="next"]', 'data-k')) === first && /^Next up: \S/.test(await text(page, '.sheet-panel [data-act="next"]')), `${await page.getAttribute('.sheet-panel [data-act="next"]', 'data-k')} vs ${first}`);
  await tap(page, '.sheet-panel [data-act="jump"][data-to="measures"]');
  await settle(page);
  const top = await page.evaluate(() => Math.round(document.getElementById('sec-measures').getBoundingClientRect().top));
  check('Menu: a section row closes the menu, brings its band to the top and focuses it', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'sec-measures' && top >= 0 && top < 60, `top ${top}, focus ${await focusedFk(page)}`);
  await menu(page);
  await tap(page, '.sheet-panel [data-act="jump"][data-to="plan"]');
  await settle(page);
  check('Menu: "Your next step" goes back to the plan', (await focusedFk(page)) === 'plan-k' && (await page.evaluate(() => Math.round(document.getElementById('plan').getBoundingClientRect().top))) < 60);
  await menu(page);
  await tap(page, '.sheet-panel [data-act="shelf"][data-kind="how"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="how"]');
  check('Menu: "How this guide works" opens the shelf in the menu’s place', !(await page.$('.sheet-panel.toc')) && (await text(page, '.sheet-panel.shelf #sh-h')) === 'How this guide works' && !!(await page.$('.sheet-panel.shelf .how-bd')));
  await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
  await settle(page);
  check('Menu: closing How this guide works goes back to the bar’s menu button', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'bar-menu', await focusedFk(page));
  await menu(page);
  await tap(page, '.sheet-panel [data-act="picks"]');
  check('Menu: "Quick picks" opens the Edit sheet', !!(await page.$('.sheet-panel.picks')));
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  check('Menu: closing the Edit sheet hands focus back to the menu button', (await focusedFk(page)) === 'bar-menu', await focusedFk(page));
  await menu(page);
  const k = await page.getAttribute('.sheet-panel [data-act="next"]', 'data-k');
  await tap(page, '.sheet-panel [data-act="next"]');
  const opened = await page.$$eval('.ledger .row.is-open', (els) => els.map((e) => e.dataset.item || `q:${e.dataset.q}`));
  check('Menu: "Next up" opens the race it names, and only that one', opened.length === 1 && opened[0] === k, `${opened.join()} vs ${k}`);
  await menu(page);
  check('Menu: then it names the next one after it', (await page.getAttribute('.sheet-panel [data-act="next"]', 'data-k')) !== k);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Menu: Escape closes it, focus back on the menu button', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'bar-menu');
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  check('Bar on the cheat sheet: Back to the ballot and Help friends vote', (await text(page, '.foot')) === 'Back to the ballot Help friends vote', await text(page, '.foot'));
  await tap(page, '.foot [data-act="view"][data-v="pass"]');
  check('Bar on Help friends vote: Back to my plan and Share the guide', (await text(page, '.foot')) === 'Back to my plan Share the guide', await text(page, '.foot'));
  await tap(page, '.foot .ftog');
  await page.waitForSelector('#cheat');
  check('Bar on Help friends vote: its left button goes back one step, to My plan', !!(await page.$('#cheat')) && !(await page.$('#pass')) && (await text(page, '.foot')) === 'Back to the ballot Help friends vote');
  check('Menu: nothing in all caps', (await upperCased(page)).length === 0);
  noErrors(page, 'Bar and menu');
  await ctx.close();
}
{
  // Under "Hide races I've decided" a finished section is just its band, folded, with Show (that's
  // where its races went): the menu says "Done", and jumping there opens it with its decided rows,
  // the filter still on. ("Try as aunt" decides everything but the measures.)
  const { ctx, page } = await newPage();
  await openBallot(page, '78704', '&try=aunt');
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  check('Menu: the switch turns "Hide races I’ve decided" on', (await page.getAttribute('.sheet-panel [data-act="only"]', 'aria-checked')) === 'true');
  check('Menu: a finished section reads "Done"', (await text(page, '.sheet-panel [data-to="federal"] .nv-n')) === 'Done');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  check('Menu: closed, the ballot shows only what’s left, a finished section as its band', !!(await page.$('#sec-federal.folded')) && !(await page.$('#sec-federal .row')) && !(await page.$('.ledger .row[data-item]:not([data-undecided])')));
  check('Menu: that band reads "2 of 2 decided" with Show', (await text(page, '#sec-federal .sec-r')) === '2 of 2 decided Show' && (await text(page, '#sec-federal .sec-count')) === '2 of 2 decided', await text(page, '#sec-federal .sec-r'));
  await menu(page);
  await tap(page, '.sheet-panel [data-act="jump"][data-to="federal"]');
  await settle(page);
  check('Menu: jumping to it opens it with its decided rows, focused', !(await page.$('#sec-federal.folded')) && (await focusedFk(page)) === 'sec-federal' && !!(await page.$('#sec-federal .row[data-item]:not([data-undecided])')) && (await text(page, '#sec-federal .sec-r')) === '2 of 2 decided Hide', await text(page, '#sec-federal .sec-r'));
  check('Menu: the other finished sections stay folded', !!(await page.$('#sec-state.folded')) && !(await page.$('#sec-state .row')));
  await menu(page);
  check('Menu: and the filter is still on', (await page.getAttribute('.sheet-panel [data-act="only"]', 'aria-checked')) === 'true');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  // A finished band's count, and the band itself, open and close it.
  await tap(page, '#sec-federal [data-act="sec-count"]');
  await settle(page);
  check('Counts: under the filter, "Hide" folds a finished section back to its band', !!(await page.$('#sec-federal.folded')) && !(await page.$('#sec-federal .row')) && (await text(page, '#sec-federal .sec-r')) === '2 of 2 decided Show', await text(page, '#sec-federal .sec-r'));
  await page.locator('#sec-state [data-act="sec-count"]').scrollIntoViewIfNeeded();
  const band0 = await page.$eval('#sec-state > .sec-h', (e) => e.getBoundingClientRect().top);
  await tap(page, '#sec-state [data-act="sec-count"]');
  await settle(page);
  const band1 = await page.$eval('#sec-state > .sec-h', (e) => e.getBoundingClientRect().top);
  check('Counts: "Show" on a finished band opens it with its decided rows, the band where it was', !(await page.$('#sec-state.folded')) && (await page.$$('#sec-state .row[data-item]')).length >= 2 && Math.abs(band1 - band0) <= 1, `${band0} then ${band1}`);
  await tap(page, '#sec-judicial [data-act="sec"]');
  await settle(page);
  check('Counts: under the filter, a finished band itself opens the same way', !(await page.$('#sec-judicial.folded')) && !!(await page.$('#sec-judicial .row[data-item]:not([data-undecided])')) && (await text(page, '#sec-judicial .sec-edit')) === 'Hide', await text(page, '#sec-judicial .sec-r'));
  const cb = await page.$eval('#sec-state [data-act="sec-count"]', (e) => e.getBoundingClientRect().height);
  check('Counts: the count is a full-height tap target', cb >= 44, String(cb));
  noErrors(page, 'Menu under the filter');
  await ctx.close();
}
{
  // From 1180px the menu stands as a rail in the left margin, clear of the ballot.
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 900 }, isMobile: false, deviceScaleFactor: 1 });
  await openBallot(page, '78704');
  await shot(page, '09-rail-1280');
  const r = await page.evaluate(() => { const a = document.querySelector('.rail').getBoundingClientRect(); const l = document.querySelector('.ledger').getBoundingClientRect(); const sh = document.querySelector('.sec-h').getBoundingClientRect(); return { left: a.left, right: a.right, col: l.left, band: sh.left, vis: getComputedStyle(document.querySelector('.rail')).display }; });
  check('Rail: at 1280px it stands in the left margin, clear of the bands', r.vis !== 'none' && r.left >= 0 && r.right <= r.band - 8, JSON.stringify(r));
  check('Rail: Next up, the switch and the rows, with no header', !!(await page.$('.rail [data-act="next"]')) && !!(await page.$('.rail [data-act="only"]')) && (await page.$$('.rail .nv')).length >= 5 && !(await page.$('.rail [data-act="sheet-close"]')));
  const before = await text(page, '.bar-txt');
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item][data-undecided]').dataset.item);
  const leftOf = async () => text(page, '.rail [data-to="measures"] .nv-n');
  const l0 = await leftOf();
  await page.locator(`#i-${id} > [data-act="row"]`).click();
  await page.locator(`#i-${id} [data-act="pick"]`).first().click();
  await page.waitForTimeout(150);
  check('Rail: a pick updates its counts with the bar', (await leftOf()) !== l0 && (await text(page, '.bar-txt')) !== before, `${l0} -> ${await leftOf()}`);
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForTimeout(200);
  check('Rail: under 1180px it goes, the bar’s menu stays', !(await page.$('.rail')) && !!(await page.$('.foot [data-act="toc"]')));
  noErrors(page, 'Rail');
  await ctx.close();
}

/* ---------- motion (Kevin, Oct 20: "opening a shelf and closing it again ... feels cruddy") ----------
   A tapped header stays where it is while its panel grows open beneath it and folds back up into it;
   a pick draws its tick and settles the verdict in gold; jumps glide and mark where they land. With
   prefers-reduced-motion everything lands at once. Measured every frame, at 380px. */
const film = (page, sel, ms = 520) => page.evaluate(([sel, ms]) => {
  window.__film = [];
  const t0 = performance.now();
  const f = () => {
    const r = document.querySelector(sel);
    const p = r && r.querySelector('.ink path');
    if (r) { const b = r.getBoundingClientRect(); window.__film.push([b.top, b.height, p ? parseFloat(getComputedStyle(p).strokeDashoffset) : null, window.scrollY]); }
    if (performance.now() - t0 < ms) requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}, [sel, ms]);
const reel = async (page) => { await page.waitForTimeout(600); return page.evaluate(() => window.__film); };
const drift = (frames, y) => Math.max(...frames.map(([t]) => Math.abs(t - y)));
const topOf = (page, sel) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().top, sel);
const placeAt = (page, sel, y) => page.evaluate(([s, y]) => window.scrollBy(0, document.querySelector(s).getBoundingClientRect().top - y), [sel, y]);
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  const ids = await page.evaluate(() => [...document.querySelectorAll('#sec-state .row[data-item][data-undecided]')].map((r) => r.dataset.item));
  const a = ids[1], b = ids[3];
  const B = `#i-${b}`;
  await placeAt(page, B, 300);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  let f = await reel(page);
  const h0 = f[0][1], h1 = f[f.length - 1][1];
  const between = (fr) => fr.filter(([, h]) => h > h0 + 4 && h < h1 - 4).length;
  check('Motion: opening a row, its header stays put (within 2px) as the panel grows open beneath it', drift(f, 300) <= 2 && h1 > h0 + 100 && between(f) >= 3, `drift ${drift(f, 300).toFixed(1)}px, ${Math.round(h0)} to ${Math.round(h1)}px over ${between(f)} frames`);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  f = await reel(page);
  check('Motion: closing it, the header stays put and the panel folds up into it, then is gone', drift(f, 300) <= 2 && Math.abs(f[f.length - 1][1] - h0) <= 1 && between(f) >= 2 && !(await page.$('.ob-gone')), `drift ${drift(f, 300).toFixed(1)}px, ${between(f)} frames between`);
  // Tapped low on the screen, a header whose panel would open mostly out of sight glides up to the
  // top as the panel grows (review, Oct 20: at 700px only 16px of the panel showed).
  await placeAt(page, B, 640);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  f = await reel(page);
  const lowEnd = f[f.length - 1][0];
  const lowSteps = new Set(f.map(([t]) => Math.round(t))).size;
  check('Motion: a header tapped low on the screen glides up to the top as its panel grows', !!(await page.$(`${B}.is-open`)) && lowEnd >= 0 && lowEnd <= 8 && lowSteps >= 5 && between(f) >= 3, `640px to ${Math.round(lowEnd)}px over ${lowSteps} positions`);
  await page.locator(`${B} > [data-act="row"]`).tap();
  await settle(page);
  // A row open above it: that one closes at once and the page makes up the difference in the same frame.
  await openRow(page, a);
  await settle(page);
  await placeAt(page, B, 420);
  const above = await page.evaluate((id) => document.getElementById(`i-${id}`).getBoundingClientRect().height, a);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  f = await reel(page);
  check('Motion: with a row open above, opening this one closes that one and still leaves this header where it was', above > 150 && drift(f, 420) <= 2 && !(await page.$(`#i-${a}.is-open`)) && !!(await page.$(`${B}.is-open`)), `drift ${drift(f, 420).toFixed(1)}px, the open row above was ${Math.round(above)}px`);
  // A pick closes the row: the header stays put, the pen tick draws itself, the verdict settles in gold.
  const pickAt = await page.evaluate((s) => document.querySelector(`${s} [data-act="pick"]`).getBoundingClientRect().top - document.querySelector(s).getBoundingClientRect().top, B);
  const y = Math.max(20, Math.min(300, 560 - pickAt));
  await placeAt(page, B, y);
  await film(page, B);
  await page.locator(`${B} [data-act="pick"]`).first().tap();
  f = await reel(page);
  const ink = f.map(([, , o]) => o).filter((o) => o !== null);
  check('Motion: a pick closes the row with its header in place, focus on it', drift(f, y) <= 2 && !!(await page.$(`${B}:not(.is-open) .vd.done`)) && !(await page.$('.ob-gone')) && (await focusedFk(page)) === `row-${b}`, `drift ${drift(f, y).toFixed(1)}px, focus ${await focusedFk(page)}`);
  await page.waitForTimeout(300);
  check('Motion: the tick draws itself in the box, then the drawn one steps aside for the printed one', ink.length >= 3 && ink[0] > 10 && ink.some((o) => o > 1 && o < ink[0] - 1) && ink[ink.length - 1] < 1 && !(await page.$(`${B} .ink`)) && !!(await page.$(`${B}.is-done`)), ink.map((o) => Math.round(o)).join(','));
  // A pick made below a header that scrolled off the top: the row comes down into view as the panel folds.
  const c = await page.evaluate(() => { const r = [...document.querySelectorAll('.ledger .row[data-item][data-undecided]')].find((x) => x.closest('#sec-measures')); return r && r.dataset.item; });
  const C = `#i-${c}`;
  await openRow(page, c);
  await settle(page);
  const yes = await page.evaluate((s) => document.querySelector(`${s} [data-act="pick"][data-v="YES"]`).getBoundingClientRect().top - document.querySelector(s).getBoundingClientRect().top, C);
  await placeAt(page, C, Math.min(-40, 560 - yes));
  const off = await topOf(page, C);
  await page.locator(`${C} [data-act="pick"][data-v="YES"]`).tap();
  await settle(page);
  const back = await topOf(page, C);
  check('Motion: a pick below a header scrolled out of view brings the decided row back into view', off < 0 && back >= 0 && back <= 820 * 0.4 + 4, `header at ${Math.round(off)}px, then ${Math.round(back)}px`);
  // Jumps glide (no teleport to the end) and mark where they land.
  await page.evaluate(() => window.scrollTo(0, 0));
  await menu(page);
  await page.evaluate(() => { window.__ys = []; const t0 = performance.now(); const f = () => { window.__ys.push(window.scrollY); if (performance.now() - t0 < 700) requestAnimationFrame(f); }; requestAnimationFrame(f); });
  const sheetFrames = await page.evaluate(() => getComputedStyle(document.querySelector('.sheet-panel')).transform);
  await tap(page, '.sheet-panel [data-act="jump"][data-to="judicial"]');
  await settle(page);
  const ys = await page.evaluate(() => window.__ys);
  const steps = new Set(ys.map((v) => Math.round(v))).size;
  check('Motion: a menu row glides to its band and marks it', steps >= 5 && Math.abs(await topOf(page, '#sec-judicial')) <= 2 && !!(await page.$('#sec-judicial.land')), `${steps} scroll positions, band at ${Math.round(await topOf(page, '#sec-judicial'))}px`);
  check('Motion: the menu sheet slid away, nothing left behind', !(await page.$('.sheet-panel')) && !(await page.$('.sheet-ghost')), sheetFrames);
  await next(page);
  await settle(page);
  const up = await page.evaluate(() => { const r = document.querySelector('.ledger .row.is-open'); return r ? [Math.round(r.getBoundingClientRect().top), r.classList.contains('land')] : null; });
  check('Motion: Next up glides to its row, near the top, and marks it', !!up && up[0] >= 0 && up[0] <= 8 && up[1], JSON.stringify(up));
  // The shelf slides up from the bottom of the screen, and away again (Kevin, Oct 21: "open a shelf from the bottom").
  await film(page, '.sheet-panel.shelf');
  await page.locator('#r-trust [data-fk="help-how"]').tap();
  f = await reel(page);
  const tops = [...new Set(f.map(([t]) => Math.round(t)))];
  check('Motion: the shelf slides up from the bottom of the screen', f.length > 3 && tops.length >= 3 && f[0][0] > f[f.length - 1][0] + 40, tops.join(','));
  await page.locator('.sheet-panel.shelf [data-fk="sheet-x"]').tap();
  await settle(page);
  check('Motion: and slides away, nothing left behind', !(await page.$('.sheet-panel, .sheet-ghost')));
  check('Motion: nothing in all caps', (await upperCased(page)).length === 0);
  noErrors(page, 'Motion');
  await ctx.close();
}
{
  // prefers-reduced-motion: the same end states, at once.
  const { ctx, page } = await newPage({ reducedMotion: 'reduce' });
  await openBallot(page, '80205');
  const b = await page.evaluate(() => [...document.querySelectorAll('#sec-state .row[data-item][data-undecided]')][3].dataset.item);
  const B = `#i-${b}`;
  await placeAt(page, B, 300);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  let f = await reel(page);
  const hs = [...new Set(f.map(([, h]) => Math.round(h)))];
  check('Reduced motion: a row opens at once, header in place', hs.length <= 2 && drift(f, 300) <= 2 && !!(await page.$(`${B}.is-open`)), `heights ${hs.join(', ')}`);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  f = await reel(page);
  check('Reduced motion: and closes at once, nothing folding away', [...new Set(f.map(([, h]) => Math.round(h)))].length <= 2 && drift(f, 300) <= 2 && !(await page.$('.ob-gone')));
  await placeAt(page, B, 640);
  await film(page, B);
  await page.locator(`${B} > [data-act="row"]`).tap();
  f = await reel(page);
  check('Reduced motion: a header tapped low on the screen is at the top at once, open', !!(await page.$(`${B}.is-open`)) && new Set(f.map(([t]) => Math.round(t))).size <= 2 && f[f.length - 1][0] >= 0 && f[f.length - 1][0] <= 8, [...new Set(f.map(([t]) => Math.round(t)))].join(', '));
  await page.locator(`${B} > [data-act="row"]`).tap();
  await openRow(page, b);
  await page.locator(`${B} [data-act="pick"]`).first().tap();
  check('Reduced motion: a pick shows its tick and gold at once, nothing drawn', !!(await page.$(`${B} .vd.done`)) && !(await page.$(`${B} .ink`)) && !(await page.$(`${B}.flash`)) && !(await page.$('.ob-gone')));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('.foot [data-act="toc"]').tap();
  const t = await page.evaluate(() => getComputedStyle(document.querySelector('.sheet-panel')).transform);
  await page.evaluate(() => { window.__ys = []; const t0 = performance.now(); const f = () => { window.__ys.push(window.scrollY); if (performance.now() - t0 < 500) requestAnimationFrame(f); }; requestAnimationFrame(f); });
  await page.locator('.sheet-panel [data-act="jump"][data-to="judicial"]').tap();
  await page.waitForTimeout(550);
  const ys = await page.evaluate(() => window.__ys);
  check('Reduced motion: the menu is up at once and its jump lands at once, sheet gone, no mark', t === 'none' && new Set(ys.map((v) => Math.round(v))).size <= 2 && Math.abs(await topOf(page, '#sec-judicial')) <= 2 && !(await page.$('.sheet-panel, .sheet-ghost, .land')), `${t}, ${new Set(ys.map((v) => Math.round(v))).size} positions`);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await film(page, '.sheet-panel.shelf');
  await page.locator('#r-trust [data-fk="help-how"]').tap();
  f = await reel(page);
  check('Reduced motion: the shelf is up at once', f.length > 3 && new Set(f.map(([t]) => Math.round(t))).size === 1 && !!(await page.$('.sheet-panel.shelf .how-bd')), [...new Set(f.map(([t]) => Math.round(t)))].join(', '));
  await page.locator('.sheet-panel.shelf [data-fk="sheet-x"]').tap();
  noErrors(page, 'Reduced motion');
  await ctx.close();
}

/* ---------- the page keeps its place (review, Oct 20) ----------
   A row or a fold repainted at the top of the screen leaves what you tapped where it was. The
   browser's own scroll anchoring is off: a repaint took its anchor away, and it then followed
   something far below, throwing the page hundreds or thousands of pixels. Raw touch taps here, so
   Playwright scrolls nothing into view first. */
const touchAt = async (page, sel) => {
  const b = await page.locator(sel).first().boundingBox();
  await page.touchscreen.tap(b.x + Math.min(30, b.width / 2), b.y + b.height / 2);
  await page.waitForTimeout(140);
};
{
  const { ctx, page } = await newPage();
  await openZip(page, '20001');
  await page.waitForSelector('[data-act="choose-place"]');
  await tap(page, '[data-act="choose-place"][data-fk="cp-unsure"]');
  await throughSetup(page);
  const openRowNow = () => page.evaluate(() => { const r = document.querySelector('.ledger .row.is-open'); return r ? [r.dataset.item, r.getBoundingClientRect().top] : null; });
  await next(page);
  await settle(page);
  const first = await openRowNow();
  await tap(page, `#i-${first[0]} [data-act="skip"]`);
  await settle(page);
  await next(page);
  await settle(page);
  const [id, y0] = await openRowNow();
  await touchAt(page, `#i-${id} [data-act="pick"]`);
  await settle(page);
  const y1 = await topOf(page, `#i-${id}`);
  check('Place: Next up to the Shadow Senator, then a pick, leaves its header where it was (within 2px)', first[0] === 'dc-delegate' && id === 'dc-shadow-senator' && y0 <= 8 && Math.abs(y1 - y0) <= 2 && !!(await page.$(`#i-${id}:not(.is-open) .vd.done`)), `${first[0]}, then ${id} at ${Math.round(y0)}px, then ${Math.round(y1)}px`);
  noErrors(page, 'Place 20001');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  const q = await page.evaluate(() => document.querySelector('.ledger .row[data-q]').id);
  const Q = `#${q}`;
  for (const y of [4, 60]) {
    await placeAt(page, Q, 300);
    await touchAt(page, `${Q} > .row-hd`);
    await settle(page);
    await placeAt(page, Q, y);
    const y0 = await topOf(page, Q);
    await touchAt(page, `${Q} > .row-hd`);
    await settle(page);
    const y1 = await topOf(page, Q);
    check(`Place: closing the district question by its header at ${y}px leaves the header there`, !(await page.$(`${Q}.is-open`)) && Math.abs(y1 - y0) <= 2, `${Math.round(y0)}px, then ${Math.round(y1)}px`);
  }
  noErrors(page, 'Place 80205');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await openBallot(page, '60614');
  const G = '[data-act="grp"][data-g="judicial|Circuit Court of Cook County"]';
  await placeAt(page, G, 4);
  const g0 = await topOf(page, G);
  await touchAt(page, G);
  await settle(page);
  const g1 = await topOf(page, G);
  check('Place: opening the Cook County court group near the top leaves its button there', (await page.getAttribute(G, 'aria-expanded')) === 'true' && Math.abs(g1 - g0) <= 2, `${Math.round(g0)}px, then ${Math.round(g1)}px`);
  const U = '#sec-judicial [data-act="open"][data-k="unopp-judicial"]';
  await placeAt(page, U, 4);
  const u0 = await topOf(page, U);
  await touchAt(page, U);
  await settle(page);
  const u1 = await topOf(page, U);
  check('Place: opening the unopposed races near the top leaves their button there', !!(await page.$(`${U}[aria-expanded="true"]`)) && Math.abs(u1 - u0) <= 2, `${Math.round(u0)}px, then ${Math.round(u1)}px`);
  noErrors(page, 'Place 60614');
  await ctx.close();
}

/* ---------- "Show endorsements" (Kevin, Oct 20): a switch that leads step 2, on to start. Off, every row
   shows just the choices and the controls that only matter with endorsements step aside ---------- */
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  const ends = (p = page, where = '#setup') => p.getAttribute(`${where} [data-act="ends"]`, 'aria-checked');
  const leads = (where) => page.$eval(where, (s) => { const sw = s.querySelector('[data-act="ends"]'); const rest = s.querySelectorAll('[data-act="chip"], [data-act="setup-fill"], [data-act="setup-only"]');
    return !!sw && [...rest].every((e) => !!(sw.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)); });
  check('Show endorsements: a switch in step 2 that reads "Show endorsements", on to start, ahead of the chips and the other switches', (await ends()) === 'true' && (await page.getAttribute('#setup [data-act="ends"]', 'role')) === 'switch'
    && (await text(page, '#setup [data-act="ends"] b')) === 'Show endorsements' && (await leads('#setup')) && (await page.getAttribute('#setup [data-act="chip"][data-k="papers"]', 'aria-pressed')) === 'true', await text(page, '#setup [data-act="ends"]'));
  await tap(page, '#setup [data-act="ends"]');
  check('Show endorsements: off, the chips, "A party" and the fill switch step aside, and "Hide races I’ve decided" stays', (await ends()) === 'false' && !(await page.$('#setup .su-chips, #setup [data-act="chip"], #setup [data-fk="chip-party"], #setup [data-act="setup-fill"]')) && !!(await page.$('#setup [data-act="setup-only"]')));
  await page.fill('#zip', '80205');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('Show endorsements: with the ZIP found, still off, and no line to the sources', (await ends()) === 'false' && !(await page.$('#setup .su-src')));
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Show endorsements off: the ballot says "Endorsements: Off"', (await text(page, '.picks-line span')) === 'Endorsements: Off', await text(page, '.picks-line span'));
  const vds = await page.$$eval('.ledger .row[data-item][data-undecided]:not(.is-info) .vd', (els) => els.map((e) => [e.className, e.textContent.trim()]));
  const blank = vds.filter(([c, t]) => /\bblank\b/.test(c) && t === '');
  const words = vds.filter(([c]) => !/\b(blank|review)\b/.test(c));
  check('Show endorsements off: the verdict column is empty and quiet on every undecided row (judges keep their official review)', blank.length > 20 && words.length === 0, `${blank.length} empty, others: ${words.slice(0, 3).map(([, t]) => t).join(' | ')}`);
  const race = await page.evaluate(() => { const r = [...document.querySelectorAll('#sec-state .row[data-item][data-undecided]')][0]; return r && r.dataset.item; });
  const R = `#i-${race}`;
  await openRow(page, race);
  await shot(page, '12-no-endorsements-row');
  const n = await page.$$eval(`${R} .clist [data-act="pick"]`, (els) => els.length);
  check('Show endorsements off: an open race is the candidates with Pick, their words in full, no grid, no source lines, no other sources', n >= 2 && !!(await page.$(`${R} .clist.full`)) && !(await page.$(`${R} .grid, ${R} .none-line, ${R} .gridnote, ${R} .others-wrap, ${R} .by`)) && !!(await page.$(`${R} .ob-acts`)), `${n} candidates`);
  await edit(page);
  check('Show endorsements: the Edit sheet leads with it, off, with no chips and no fill switch', (await ends(page, '.sheet-panel')) === 'false' && (await leads('.sheet-panel .sheet-bd'))
    && !(await page.$('.sheet-panel .su-chips, .sheet-panel [data-act="chip"], .sheet-panel [data-act="setup-fill"]')) && !!(await page.$('.sheet-panel [data-act="setup-only"]')));
  await tap(page, '.sheet-panel [data-act="ends"]');
  check('Show endorsements: on again, newspapers and guides are back with the fill switch', (await ends(page, '.sheet-panel')) === 'true' && (await page.getAttribute('.sheet-panel [data-act="chip"][data-k="papers"]', 'aria-pressed')) === 'true' && !!(await page.$('.sheet-panel [data-act="setup-fill"]')));
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  // With no grid to read, the candidates' own words show in full (UX walk, Oct 20), so height no longer tells
  // the two apart: the grid coming back does.
  check('Show endorsements: the same open race has its sources back, words clamped again', !!(await page.$(`${R} .grid, ${R} .none-line`)) && !(await page.$(`${R} .clist.full`)));
  await edit(page);
  await tap(page, '.sheet-panel [data-act="ends"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  await page.locator(`${R} [data-act="pick"]`).first().tap();
  await page.waitForTimeout(400);
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  check('Show endorsements off: the save link carries it as an empty source list', link.split('#')[1].split('~')[7] === '0', link.split('#')[1].split('~')[7]);
  noErrors(page, 'Show endorsements');
  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  await fresh.page.waitForTimeout(250);
  if (await fresh.page.$('[data-act="shared-keep"]')) await tap(fresh.page, '[data-act="shared-keep"]');
  await edit(fresh.page);
  check('Show endorsements: off comes back from the save link', (await text(fresh.page, '.picks-line span')) === 'Endorsements: Off' && (await ends(fresh.page, '.sheet-panel')) === 'false', await text(fresh.page, '.picks-line span'));
  noErrors(fresh.page, 'Show endorsements link');
  await fresh.ctx.close();
  await ctx.close();
}

/* "Show endorsements" on the first page with a ballot that has choices of its own (review, Oct 20):
   the switch shows the ballot's choice, so a tap turns that over; and the next new ZIP takes what the
   page showed. With it off, the chips aren't there at all. */
{
  const { ctx, page } = await newPage();
  const none = async () => ((await page.getAttribute('#setup [data-act="ends"]', 'aria-checked')) === 'true' ? 'false' : 'true');
  const papers = async () => ((await page.$('#setup [data-act="chip"][data-k="papers"]')) ? page.getAttribute('#setup [data-act="chip"][data-k="papers"]', 'aria-pressed') : 'hidden');
  await openBallot(page, '80205');
  await edit(page);
  await tap(page, '.sheet-panel [data-act="ends"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  await tap(page, '[data-act="change-place"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('Show endorsements, back on the first page: the switch shows the ballot\'s choice', (await none()) === 'true' && (await papers()) === 'hidden');
  await page.fill('#zip', '78704');
  await page.waitForFunction(() => /Austin/.test(document.querySelector('.door-place')?.textContent || ''), null, { timeout: 15000 });
  check('Show endorsements: a new ZIP from there keeps what the page showed', (await none()) === 'true' && (await papers()) === 'hidden', `${await none()} ${await papers()}`);
  await page.fill('#zip', '80205');
  await page.waitForFunction(() => /Denver/.test(document.querySelector('.door-place')?.textContent || ''), null, { timeout: 15000 });
  await tap(page, '#setup [data-act="ends"]');
  check('Show endorsements: on a saved ballot\'s first page, one tap turns it on and the newspapers come back', (await none()) === 'false' && (await papers()) === 'true', `${await none()} ${await papers()}`);
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Show endorsements: and the ballot shows the newspapers\' picks', /Newspapers and guides/.test(await text(page, '.picks-line span')), await text(page, '.picks-line span'));
  // The other way: turned off before the ZIP, then a ZIP whose saved ballot uses the newspapers.
  await tap(page, '[data-act="change-place"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  await page.fill('#zip', '');
  await page.waitForFunction(() => !document.querySelector('.door-place'));
  if ((await none()) !== 'true') await tap(page, '#setup [data-act="ends"]');
  await page.fill('#zip', '80205');
  await page.waitForFunction(() => /Denver/.test(document.querySelector('.door-place')?.textContent || ''), null, { timeout: 15000 });
  const shown = await none();
  await tap(page, '#setup [data-act="ends"]');
  check('Show endorsements: off before a ZIP whose ballot uses the newspapers, the switch shows on, and one tap turns it off', shown === 'false' && (await none()) === 'true' && (await papers()) === 'hidden', `${shown}, then ${await none()} ${await papers()}`);
  noErrors(page, 'Show endorsements, first page');
  await ctx.close();
}

/* ---------- common questions: quick answers with buttons (Kevin, Oct 20) ----------
   "They should be quick answers with things that you can do." An opened question shows one
   short line and its buttons; the full answer, steps and source wait behind "More". Each common
   mistake is one line, its full text behind its own "More". */
for (const [zip, label, id, btn, href, full] of [
  ['78702', 'Austin', 'not_registered', 'Register for next time', /^https:\/\/vote\.gov\/register\/texas$/, /the Texas deadline was October 5/],
  // Oct 28 (west-mail-25): LA's vote center button opens LA County's own locator, not the statewide form.
  ['90004', 'Los Angeles', 'not_registered', 'Find a vote center', /^https:\/\/locator\.lavote\.gov\/locations\/vc\?culture=en$/, /RegisterToVote\.ca\.gov/],
]) {
  const { ctx, page } = await newPage();
  await openBallot(page, zip);
  await tap(page, '[data-act="open"][data-k="whatif"]');
  await tap(page, `[data-act="open"][data-k="wi-${id}"]`);
  const a = `.wi-a:has(.wi-short)`;
  const short = await text(page, `${a} .wi-short`);
  check(`${label}: "I'm not registered" opens to one short line`, short.length > 0 && short.split(/\s+/).length <= 20 && !full.test(await text(page, a)), short);
  const acts = await page.$$eval(`${a} .wi-acts a`, (els) => els.map((e) => ({ t: e.textContent.trim(), href: e.getAttribute('href'), blank: e.target === '_blank', h: e.getBoundingClientRect().height })));
  check(`${label}: with one or two official buttons, "${btn}" among them`, acts.length >= 1 && acts.length <= 2 && acts.every((x) => /^https:\/\//.test(x.href) && x.blank) && acts.some((x) => x.t === btn && href.test(x.href)), JSON.stringify(acts));
  check(`${label}: the buttons are big enough to tap`, acts.every((x) => x.h >= 44), acts.map((x) => Math.round(x.h)).join(','));
  await shot(page, `05-${label.toLowerCase().replace(/\s+/g, '-')}-quick-answer`);
  await tap(page, `[data-act="open"][data-k="wim-${id}"]`);
  check(`${label}: "More" shows the full answer, the steps and the source`, full.test(await text(page, `${a} .wi-full`)) && !!(await page.$(`${a} .wi-full ol li`)) && !!(await page.$(`${a} .wi-full .src`)) && (await page.getAttribute(`[data-k="wim-${id}"]`, 'aria-expanded')) === 'true');
  const tips = await page.$$eval('.whatifs .gotchas li.g-short', (els) => els.map((e) => e.firstChild.textContent.trim()));
  check(`${label}: each common mistake is one short line`, tips.length >= 5 && tips.every((t) => t.split(/\s+/).length <= 15), tips.join(' | '));
  const before = await text(page, '.whatifs .gotchas li.g-short:first-child');
  await tap(page, '.whatifs .gotchas [data-act="open"][data-k="gm-0"]');
  const after = await text(page, '.whatifs .gotchas li.g-short:first-child .pd-x');
  check(`${label}: a mistake's "More" shows its full text`, after.length > before.length, after.slice(0, 80));
  check(`${label}: nothing in all caps in the panel`, (await upperCased(page)).length === 0, (await upperCased(page)).join(' | '));
  await noSideScroll(page, `${label} common questions`);
  noErrors(page, `${label} common questions`);
  await ctx.close();
}

{
  // Codex, Oct 26: a sheet that takes its own opener away (the source count goes with the last source) sends
  // focus to "Show endorsements" instead of losing it.
  const { ctx, page } = await newPage();
  await openZip(page, '60601');
  await page.waitForSelector('#setup [data-fk="cov-src"]', { timeout: 15000 });
  await fillOff(page);
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel #sh-h');
  await tap(page, '.sheet-panel [data-act="src-none"]');
  check('Sources: Turn all off takes the line away behind the sheet', !(await page.$('#setup [data-fk="cov-src"]')));
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  check('Sources: after Turn all off, Done puts focus on Show endorsements', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'ends', await focusedFk(page));
  // On again, then every switch off one at a time, then Escape.
  await tap(page, '#setup [data-act="ends"]');
  await page.waitForSelector('#setup [data-fk="cov-src"]', { timeout: 15000 });
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel #sh-h');
  for (let n = 0; n < 80; n++) {
    const id = await page.evaluate(() => document.querySelector('.sheet-panel [data-act="src"][aria-checked="true"]')?.dataset.id || '');
    if (!id) break;
    await tap(page, `.sheet-panel [data-fk="tg-${id}"]`);
  }
  // The last one off by hand is choosing again: the chips and the line stay (Oct 28), so focus goes back to the line.
  check('Sources: the last switch off by hand keeps the chips and the line behind the sheet', !(await page.$('.sheet-panel [data-act="src"][aria-checked="true"]')) && !!(await page.$('#setup [data-fk="cov-src"]')) && !!(await page.$('#setup [data-act="chip"]')));
  await page.keyboard.press('Escape');
  await settle(page);
  check('Sources: then Escape puts focus back on the line', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'cov-src', await focusedFk(page));
  // The ballot's Edit sheet: its count opens the sheet over it; Turn all off, then Done goes back to the Edit
  // sheet with focus on its own "Show endorsements".
  await tap(page, '#setup [data-act="ends"]');
  await page.waitForSelector('#setup [data-fk="cov-src"]', { timeout: 15000 });
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await edit(page);
  await tap(page, '.sheet-panel.picks [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel:not(.picks) #sh-h');
  await tap(page, '.sheet-panel [data-act="src-none"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  check('Sources: from the Edit sheet, Turn all off then Done goes back there, focus on its Show endorsements', !!(await page.$('.sheet-panel.picks')) && (await focusedFk(page)) === 'ends' && !!(await page.evaluate(() => document.activeElement?.closest('.sheet-panel.picks'))), await focusedFk(page));
  noErrors(page, 'Sources focus');
  await ctx.close();
}

/* ---------- coverage (Oct 25, then the copy pass): one card that owns the action, quiet lines elsewhere ----------
   Kevin: "St. Louis doesn't have very many sources and I don't think the site should pretend we can show
   picks if we haven't fully scraped for that one yet." After his phone test: "It reads as a standard header,
   not a callout that you should wait ... the main CTA being open sample ballot... it's just kind of
   confounding." Spec: coverage-copy-pass.md. The counts come from index.json (build-data). */
const INDEX_JSON = await (await fetch(`${BASE}/data/index.json`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} })).json();
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/* A card's text with its paragraphs and buttons apart (textContent runs them together). */
const partsText = (page, sel) => page.$$eval(`${sel} > *`, (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ')).catch(() => '');
const darkIn = (page, sel) => page.$$eval(`${sel} .mini.dark`, (els) => els.filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()));
{
  // A covered place: no card, and every count names its scope.
  const { ctx, page } = await newPage();
  await openZip(page, '60601');
  await page.waitForSelector('.su-src', { timeout: 15000 });
  const p = INDEX_JSON.places['chicago-il'];
  check('Coverage: Chicago’s step 2 says one line, inside step 2, with no button and no card', (await text(page, '#setup .su-src')) === ONE_LINE && !!(await page.$('#setup .su-stat > .su-src:only-child')) && !(await page.$('.cov-card')) && !(await page.$('#setup .su-stat .mini')), await text(page, '#setup .su-src'));
  const top = await sheetTop(page);
  check('Coverage: its sources sheet says how many sources on its ballot, how many picked, and when, then whose picks', top.cov === `${p.sources} sources on Chicago’s ballot, ${p.with_picks} with picks. Last checked ${day(p.checked)}.` && /^Your sources have picks in \d+ of your \d+ races\.$/.test(top.mine), `${top.cov} / ${top.mine}`);
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Coverage: the ballot’s head says it for the ballot, under the picks line, no button', (await text(page, '.bhead .picks-line + .picks-cov')) === `${p.sources} sources on your ballot, ${p.with_picks} with picks. Last checked ${day(p.checked)}.` && !(await page.$('.bhead .picks-cov .mini')) && !(await page.$('.cov-card')), await text(page, '.bhead .picks-cov'));
  noErrors(page, 'Coverage Chicago');
  await ctx.close();
}
{
  // Springfield (65806): a ZIP in Missouri the guide has no city for, so the statewide races (St. Louis City, Kevin's first case, was this test until Oct 29, when it got its own ballot).
  const { ctx, page } = await newPage();
  const posts = await catchForm(page);
  // An address typed and found first, and a save link's hash in the page's address: neither may go along
  // with the one tap, the same rule the report flow keeps (Codex, Oct 26).
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST ONE, SPRINGFIELD, MO, 65806', geographies: {
    States: [{ STATE: '29' }], 'Incorporated Places': [{ BASENAME: 'Springfield' }], 'ZIP Code Tabulation Areas': [{ ZCTA5: '65806' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openZip(page, '65806');
  await page.waitForSelector('#door .cov-card', { timeout: 15000 });
  const mo = INDEX_JSON.states.MO;
  check('Springfield: the place line says statewide races only', (await text(page, '.door-place')) === 'Missouri, statewide races only · 65806', await text(page, '.door-place'));
  check('Springfield: a gold card in step 1 leads with what’s missing, then what’s here and what isn’t', (await partsText(page, '#door .cov-card')) === `Your city’s races aren’t in the guide yet. Here now: Missouri’s statewide races, with picks from ${mo.with_picks} of ${mo.sources} sources. Not here yet: races for your city, county and districts. Ask Kevin to add my city One tap. It sends Kevin your ZIP and nothing about you. It usually takes about a day. Voting before then? Your official sample ballot lists every race.`
    && !!(await page.$('#door .cov-card.notice.strong')) && !!(await page.$('.door-where .door-place + .cov-card')), await partsText(page, '#door .cov-card'));
  check('Springfield: its button is the one dark one, and the sample ballot is a link in a sentence', (await darkIn(page, '#door .cov-card')).join('|') === 'Ask Kevin to add my city' && /^https:/.test((await page.getAttribute('#door .cov-card .cov-sb a', 'href')) || ''));
  const moTop = await sheetTop(page);
  check('Springfield: step 2 says its one line with no button, and the sources sheet says it quietly, scoped to the statewide races', (await text(page, '#setup .su-src')) === ONE_LINE && !(await page.$('#setup .su-stat .mini'))
    && /^Your sources have picks in \d+ of the \d+ statewide races here\.$/.test(moTop.mine) && moTop.cov === `${mo.sources} sources for Missouri’s statewide races, ${mo.with_picks} with picks. Last checked ${day(mo.checked)}.`, `${moTop.cov} / ${moTop.mine}`);
  await tap(page, '.front [data-act="addr-open"]');
  await page.fill('#addr-in', '12 Testing Lane');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-found', { timeout: 15000 });
  await page.waitForSelector('#door .cov-card', { timeout: 15000 });
  await page.evaluate(() => history.replaceState(history.state, '', `${location.pathname}${location.search}#v1~MO~-~65806~zz9pick`));
  const NEVER = /testing lane|test one|zz9pick|v1~/i;
  // A send that fails says so under the button, with the form in a new tab, and the button stays.
  posts.fail = true;
  await tap(page, '#door [data-act="cov-ask"]');
  await page.waitForSelector('#door .cov-card .rp-fail', { timeout: 15000 });
  check('Springfield: a send that fails says so, with the form in a new tab, and Ask Kevin again', /^That didn’t send\. Open the form in a new tab instead\.$/.test(await text(page, '#door .cov-card .rp-fail')) && /viewform\?/.test((await page.getAttribute('#door .cov-card a[data-rp-alt]', 'href')) || '') && !!(await page.$('#door [data-act="cov-ask"]')), await text(page, '#door .cov-card'));
  posts.fail = false;
  await tap(page, '#door [data-act="cov-ask"]');
  await page.waitForSelector('#door .cov-card[role="status"]', { timeout: 15000 });
  const p = posts.list[posts.list.length - 1];
  check('Springfield: one tap posts the five answers, nothing typed', posts.list.length === 2 && FORM_IDS.every((k) => p.has(k)) && p.get('entry.90887649') === 'Please add my city' && p.get('entry.628621310') === 'Missouri, 65806'
    && /^Please add the city for ZIP 65806 in Missouri \(one-tap from the page\)\n\nSent along:\nPage: First page\nPlace: Missouri, 65806\nPage link: /.test(p.get('entry.780704302')) && p.get('entry.2040687555') === '' && !/Browser:/.test(p.get('entry.780704302')), p ? p.toString() : 'no post');
  const sent = postText(p);
  check('Springfield: the one tap never carries the address typed or found, the save link’s hash, any contact, or any query but the test date', !NEVER.test(sent) && p.get('entry.2040687555') === '' && !/#/.test(sent)
    && [...sent.matchAll(/\?([^\s)]*)/g)].every((m) => /^today=\d{4}-\d{2}-\d{2}$/.test(m[1])) && !/@|\(\d{3}\)|\d{3}-\d{4}/.test(sent.replace(/\d{4}-\d{2}-\d{2}/g, '')), sent.replace(/\n/g, ' / '));
  check('Springfield: then the card keeps its slot and gold: a tick, "Request sent.", the day, an outline Tell me when it’s in', (await partsText(page, '#door .cov-card')) === 'Request sent. Kevin is adding your city. You asked today. It usually takes about a day, so check back tomorrow. Until then, you can pick your statewide races below. Voting before then? Your official sample ballot lists every race. Tell me when it’s in'
    && !!(await page.$('#door .cov-card.notice.strong .cov-tick')) && (await darkIn(page, '#door .cov-card')).length === 0, await partsText(page, '#door .cov-card'));
  check('Springfield: focus moves to the card’s lead, which a screen reader hears', (await focusedFk(page)) === 'cov-lead', await focusedFk(page));
  const moAsked = (await sheetTop(page)).cov;
  check('Springfield: the sources sheet’s quiet line adds the day', moAsked.endsWith('You asked for your city’s races today.'), moAsked);
  const asked = await page.evaluate(() => [localStorage.getItem('vg-asked'), localStorage.getItem('vg2')]);
  const askCode = (p.get('entry.780704302').match(/\nRequest: ([a-z]{12})$/) || [])[1];
  check('Springfield: remembered on this device under its own key with the day and the code the post ends with, not in the saved ballots', !!askCode && new RegExp(`"z:65806":"\\d{4}-\\d{2}-\\d{2}\\|${askCode}"`).test(asked[0] || '') && !/65806/.test(asked[1] || ''), asked.join(' | '));
  // "Tell me when it's in": the request shown as text, an email or phone the one field, a follow-up row.
  await tap(page, '#door [data-fk="cov-hear"]');
  await page.waitForSelector('.sheet-panel.shelf[data-hint="follow"]');
  check('Springfield: Tell me when it’s in opens its own sheet, the request as text, an email or phone the one required field', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Tell me when it’s in'
    && (await text(page, '.sheet-panel.shelf .rp-req')) === 'Your request: your city’s races, for ZIP 65806 in Missouri. Sent today.' && JSON.stringify(await rfVals(page)) === '{"reach":""}' && (await page.getAttribute('#rf-reach', 'aria-required')) === 'true'
    && (await text(page, '.rp-intro')) === 'Your request is in. Leave an email or phone number and Kevin will tell you when your city’s races are in the guide.' && (await text(page, SEND)) === 'Tell me when it’s in', `${JSON.stringify(await rfVals(page))} ${await text(page, '.rp-req')}`);
  await tap(page, SEND);
  check('Springfield: it asks for the email or phone first', (await text(page, '#rf-err')) === 'Type an email or phone first.' && posts.list.length === 2);
  await page.fill('#rf-reach', 'friend@example.org');
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  const f = posts.list[posts.list.length - 1];
  check('Springfield: it posts a follow-up, never a second "Please add my city"', posts.list.length === 3 && FORM_IDS.every((k) => f.has(k)) && f.get('entry.90887649') === 'Follow-up: tell me when it’s in' && f.get('entry.628621310') === 'Missouri, 65806'
    && f.get('entry.780704302').startsWith(`Tell me when the city for ZIP 65806 is in. Follow-up to the one-tap request from ${day(TODAY)}.\n\nSent along:\n`) && f.get('entry.2040687555') === 'friend@example.org' && !/Please add/.test(postText(f)) && !NEVER.test(postText(f)), f ? f.toString() : 'no post');
  check('Springfield: sent, "Got it." and the email never shown back', (await text(page, '.rp-sent p')) === 'Got it. Kevin will tell you when it’s in.' && !/friend@example/.test(await text(page, '.sheet-panel.shelf')));
  await tap(page, '[data-fk="report-done"]');
  await settle(page);
  // A reload keeps it on this device (without the test's save-link hash, which would open that ballot instead).
  await page.evaluate(() => history.replaceState(history.state, '', `${location.pathname}${location.search}`));
  await page.reload();
  await page.waitForSelector('#zip');
  await page.fill('#zip', '65806');
  await page.waitForSelector('#door .cov-card', { timeout: 15000 });
  check('Springfield: after a reload, the card still says Request sent', (await text(page, '#door .cov-card .cov-lead')) === 'Request sent. Kevin is adding your city.', await text(page, '#door .cov-card'));
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  check('Springfield: on the ballot the card sits under the masthead, above the next step', (await text(page, '#r-restore .cov-card .cov-lead')) === 'Request sent. Kevin is adding your city.' && (await text(page, '#r-restore .cov-card .row-btns')) === 'Tell me when it’s in', await text(page, '#r-restore'));
  check('Springfield: the head’s quiet line says statewide races only and the day, and no sample ballot is dark', (await text(page, '.bhead .picks-cov')).startsWith('Statewide races only: ') && (await text(page, '.bhead .picks-cov')).endsWith('You asked for your city’s races today.')
    && !(await page.$$eval('a.mini.dark', (els) => els.some((e) => /sample ballot/i.test(e.textContent)))), await text(page, '.bhead .picks-cov'));
  check('Springfield: nothing posted on its own after that', posts.list.length === 3);
  await noSideScroll(page, 'Springfield');
  noErrors(page, 'Springfield');
  await ctx.close();
}
// A thin place: none of its own sources has picks and some of its races have none from anyone (model/coverage.ts).
// Whichever place that is in today's data (Pensacola on Oct 25), through a ZIP that is only that place's. One we
// already looked hard for (local_picks_checked) asks nothing: LOOKED, below. Both blocks visit on the day after the
// place's newest row date, and a thin place's card goes once the polls close (Nov 5, views/coverage.ts cardShows), so
// only a place whose visit day falls before its Election Day is picked: a row dated Nov 3 or later would put the visit
// after the close, where no card shows (the review of #143).
const visitDay = (p) => new Date(Date.parse(`${p.checked}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
const beforeElection = (p) => !!p.checked && visitDay(p) < (INDEX_JSON.states[p.state]?.election_date || '');
const thinPlaces = (looked) => Object.entries(INDEX_JSON.places).filter(([, p]) => p.local_with_picks === 0 && p.local_races_with_picks < p.local_races && !!p.local_picks_checked === looked)
  .map(([id, p]) => ({ id, p, zip: Object.entries(INDEX_JSON.zips).find(([, ids]) => ids.length === 1 && ids[0] === id)?.[0] })).find((x) => x.zip && x.p.state !== 'DC' && beforeElection(x.p));
const THIN = thinPlaces(false);
const LOOKED = thinPlaces(true);
{
  // Pressing Go on a phone (what most phones do with a ZIP) lands on the ballot: the card's lead is on the first
  // screen, and it holds the only dark button there.
  for (const zip of ['65806', THIN ? THIN.zip : null].filter(Boolean)) {
    const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
    await openZip(page, zip);
    // Wait for the ZIP's lookup to land first (its card shows in step 1). On a touch screen a lookup that
    // lands moves focus from the ZIP box to step 2's heading (app.ts dropKeypad, so the keyboard drops), and
    // press() is a focus and then a key: on CI's slower runner the lookup landed between the two, the Enter
    // went to the heading and no ballot opened (Oct 26). A person can't hit that: with focus off the box the
    // keyboard is gone, and a Go pressed before the lookup lands submits as usual.
    await page.waitForSelector('#door .cov-card', { timeout: 15000 });
    await page.press('#zip', 'Enter');
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForTimeout(200);
    const lead = await page.evaluate(() => { const r = document.querySelector('#r-restore .cov-card .cov-lead')?.getBoundingClientRect(); return r ? r.bottom : null; });
    const darks = await page.$$eval('#r-restore .mini.dark, #r-plan .mini.dark, .bhead .mini.dark', (els) => els.filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()));
    check(`Go on a phone (${zip}): the card’s lead is on the first screen, and its button is the only dark one up top`, lead !== null && lead < 844 && darks.length === 1 && /^Ask Kevin to /.test(darks[0]), `${lead} | ${darks.join('|')}`);
    noErrors(page, `Go on a phone (${zip})`);
    await ctx.close();
  }
}
{
  if (!THIN) check('Thin place: none in today’s data, so nothing to show', true);
  else {
    const thin = THIN;
    const name = thin.p.label.replace(/\s*\(.*\)$/, '');
    const gap = thin.p.local_races - thin.p.local_races_with_picks;
    const { ctx, page } = await newPage();
    const posts = await catchForm(page);
    // On the day after the data's newest date: the e2e's usual Oct 19 comes before the re-check's rows, and a
    // request "sent" before the data's date reads as answered (model/coverage.ts), which no real device sees.
    const after = visitDay(thin.p);
    // Two days or less before Election Day the card says he may not finish in time (model/coverage.ts, late). Rows
    // re-checked on Nov 1 put this visit on Nov 2, so from then on the late words are the right ones.
    const elect = INDEX_JSON.states[thin.p.state]?.election_date;
    const late = !!elect && Math.round((Date.parse(`${elect}T00:00:00Z`) - Date.parse(`${after}T00:00:00Z`)) / 864e5) <= 2;
    await page.goto(`${BASE}/?today=${after}`);
    await page.waitForSelector('#zip');
    await page.fill('#zip', thin.zip);
    await page.waitForSelector('#door .cov-card', { timeout: 15000 });
    check(`Thin place (${name}): the card says its own groups’ picks aren’t in, that picks from across the state are, and the gap`, (await text(page, '#door .cov-card .cov-lead')) === `${name}’s local picks aren’t in yet.`
      && (await text(page, '#door .cov-card .cov-miss')) === `Not here yet: picks from ${name}’s own paper and groups. ${gap} of your ${thin.p.local_races} local races ${gap === 1 ? 'has' : 'have'} no picks from anyone.` && /^Here now: every race on your ballot, with picks from newspapers and groups across /.test(await text(page, '#door .cov-card .cov-here'))
      && (await darkIn(page, '#door .cov-card')).join() === 'Ask Kevin to look for local picks', await text(page, '#door .cov-card'));
    const thinTop = (await sheetTop(page)).cov;
    check(`Thin place (${name}): step 2 says its one line, and the sources sheet says whose picks are missing, quietly`, (await text(page, '#setup .su-src')) === ONE_LINE && new RegExp(`^\\d+ sources, \\d+ with picks, none from ${name}’s own paper and groups\\. Last checked [A-Z][a-z]{2} \\d+\\.$`).test(thinTop) && !(await page.$('#setup .su-stat .mini')), thinTop);
    await page.evaluate(() => history.replaceState(history.state, '', `${location.pathname}${location.search}#v1~FL~x~00000~zz9pick`));
    await tap(page, '#door [data-act="cov-ask"]');
    await page.waitForSelector('#door .cov-card[role="status"]', { timeout: 15000 });
    const p = posts.list[0];
    check(`Thin place (${name}): one tap posts "Gather endorsements", the place and ZIP, nothing typed`, posts.list.length === 1 && FORM_IDS.every((k) => p.has(k)) && p.get('entry.90887649') === `Gather endorsements: ${name}` && p.get('entry.628621310') === `${thin.p.label}, ${thin.zip}`
      && p.get('entry.780704302').startsWith(`Please gather local endorsements for ${name} (one-tap from the page)\n\nSent along:\nPage: First page\n`) && p.get('entry.2040687555') === '', p ? p.toString() : 'no post');
    check(`Thin place (${name}): the one tap never carries the save link’s hash, any contact, or any query but the test date`, !/zz9pick|v1~|#/.test(postText(p)) && [...postText(p).matchAll(/\?([^\s)]*)/g)].every((m) => /^today=\d{4}-\d{2}-\d{2}$/.test(m[1])), postText(p).replace(/\n/g, ' / '));
    check(`Thin place (${name}): asked, the card says Kevin is looking, ${late ? 'that he may not finish before you vote' : 'that he may not find any'}, never minutes`, (await text(page, '#door .cov-card .cov-lead')) === `Request sent. Kevin is looking for ${name}’s local picks.`
      && (await text(page, '#door .cov-card .cov-here')) === (late ? 'You asked today. He may not finish before you vote.' : 'You asked today. It usually takes about a day. He may not find any, since some groups don’t endorse.') && !/minute/.test(await text(page, '#door')), await text(page, '#door .cov-card'));
    await page.evaluate(() => history.replaceState(history.state, '', `${location.pathname}${location.search}`));
    await plainSetup(page);
    await page.waitForSelector('#plan', { timeout: 15000 });
    check(`Thin place (${name}): the head says it quietly with the day, under the picks line, no button`, (await text(page, '.bhead .picks-cov')).endsWith('You asked for local picks today.') && !(await page.$('.bhead .picks-cov .mini')), await text(page, '.bhead .picks-cov'));
    await tap(page, '#r-restore [data-fk="cov-hear"]');
    await page.waitForSelector('.sheet-panel.shelf[data-hint="follow"]');
    check(`Thin place (${name}): Tell me what he finds opens its sheet with the request as text`, (await text(page, '.sheet-panel.shelf #sh-h')) === 'Tell me what he finds' && (await text(page, '.sheet-panel.shelf .rp-req')) === `Your request: local picks for ${name}, ZIP ${thin.zip}. Sent today.`, await text(page, '.sheet-panel.shelf .rp-req'));
    noErrors(page, `Thin place (${name})`);
    await ctx.close();
  }
}
// Kevin, Oct 29: once we've looked hard for a place's own picks, the card says so instead of asking. Nashville was
// the first place marked, and its first local pick made it full the same day, as it should. With no marked thin
// place in the data, the unmarked one above stands in, marked through its index entry for this page only.
{
  const looked = LOOKED || (THIN && { ...THIN, p: { ...THIN.p, local_picks_checked: { on: THIN.p.checked, where: ['Paper A', 'Weekly B'] } } });
  if (!looked) check('Looked hard: no thin place in today’s data, so nothing to show', true);
  else {
    const name = looked.p.label.replace(/\s*\(.*\)$/, '');
    const { ctx, page } = await newPage();
    if (!LOOKED) {
      const idx = { ...INDEX_JSON, places: { ...INDEX_JSON.places, [looked.id]: looked.p } };
      await page.route((u) => u.pathname.endsWith('/data/index.json'), (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(idx) }));
    }
    const after = visitDay(looked.p);
    await page.goto(`${BASE}/?today=${after}`);
    await page.waitForSelector('#zip');
    await page.fill('#zip', looked.zip);
    await page.waitForSelector('#door .cov-card', { timeout: 15000 });
    check(`Looked hard (${name}): the card says we looked, when and where, with no one-tap and no dark button`, (await text(page, '#door .cov-card .cov-lead')) === `We looked hard for ${name}’s local picks.`
      && /^On [A-Z][a-z]{2} \d+ we checked .+\. None of them had picks we could find\.$/.test(await text(page, '#door .cov-card .cov-here'))
      && !(await page.$('#door [data-act="cov-ask"]')) && (await darkIn(page, '#door .cov-card')).length === 0, await text(page, '#door .cov-card'));
    await plainSetup(page);
    await page.waitForSelector('#plan', { timeout: 15000 });
    check(`Looked hard (${name}): on the ballot the card keeps its slot, and the head adds the day`, (await text(page, '#r-restore .cov-card .cov-lead')) === `We looked hard for ${name}’s local picks.`
      && /We looked hard on [A-Z][a-z]{2} \d+\./.test(await text(page, '.bhead .picks-cov')), await text(page, '.bhead .picks-cov'));
    await tap(page, '#r-restore [data-fk="cov-add"]');
    await page.waitForSelector('.sheet-panel.shelf[data-kind="source"] #rf-src', { timeout: 5000 });
    check(`Looked hard (${name}): Add a source opens its form`, !!(await page.$('.sheet-panel.shelf[data-kind="source"] #rf-src')));
    noErrors(page, `Looked hard (${name})`);
    await ctx.close();
  }
}

/* ---------- a "Your source is in" reply switches that source on (Oct 28) ----------
   The workbench's vg source ends a friend's request with a link to ?on=<the source's id>. Once a ballot that has
   it shows, it is switched on, a toast says so, and the address bar loses the ?on= so a reload doesn't redo it. */
{
  const id = 'aura'; // an issue group on Austin's ballot, off to start
  const sourcesOf = async (page) => Object.values(JSON.parse((await savedVG(page)) || '{"ballots":{}}').ballots || {}).map((b) => b.sources);
  const { ctx, page } = await newPage();
  await openBallot(page, '78704', `&on=${id}`);
  const toastSaid = await text(page, '.toast');
  const srcs = await sourcesOf(page);
  check('?on=: once the ballot shows, the source is on and a toast says so', /^AURA is on\. Its picks show beside your races\.$|is on\. Its picks show beside your races\./.test(toastSaid) && srcs.some((x) => Array.isArray(x) && x.includes(id)), `${toastSaid} | ${JSON.stringify(srcs).slice(0, 160)}`);
  check('?on=: the link leaves the address bar', !/[?&]on=/.test(page.url()), page.url());
  check('?on=: the defaults stay on beside it', srcs.some((x) => Array.isArray(x) && x.length > 1));
  await ctx.close();
  // A source this ballot doesn't have changes nothing and says nothing.
  const b = await newPage();
  await openBallot(b.page, '78704', '&on=no-such-source');
  const said = await turnsUp(b.page, '.toast', /is on\./);
  check('?on=: a source not on this ballot changes nothing', !said && (await sourcesOf(b.page)).every((x) => x === null), `${said} ${JSON.stringify(await sourcesOf(b.page))}`.trim());
  await b.ctx.close();
}

/* ---------- a city you asked for, while it's checked (Dec 21, src/model/coverage.ts cityPreviewId) ----------
   Kevin's plan of Dec 13: "the asker sees it marked as being checked, and it goes to everyone after a second model
   checks it against those pages". The form script's status and the city build's branch preview are fixtures: a
   Springfield, Missouri cut from Ballwin's bundle, on gabby/city-65806's preview only. A reload reads the status
   again (the page reads it once per load, and when the tab comes back at most once a minute). */
{
  const getJ = async (f) => (await fetch(`${BASE}/data/${f}`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} })).json();
  const CORS = { 'access-control-allow-origin': '*' };
  const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
  const realIndex = await getJ('index.json');
  const sprBundle = { ...(await getJ('place-ballwin-mo.json')), id: 'springfield-mo', label: 'Springfield' };
  const { maps: _m, ...sprEntry } = realIndex.places['ballwin-mo'];
  const previewIndex = { ...realIndex, places: { ...realIndex.places, 'springfield-mo': { ...sprEntry, label: 'Springfield' } }, zips: { ...realIndex.zips, 65806: ['springfield-mo'] } };
  const { ctx, page } = await newPage();
  const posts = await catchForm(page);
  const c = { st: null, codes: [], previewAsked: 0, liveAsked: 0 };
  await page.route('https://script.google.com/macros/**', (route) => {
    c.codes.push(new URL(route.request().url()).searchParams.get('status'));
    return json(route, c.st ? { ok: true, at: '2026-10-19T18:00:00.000Z', ...c.st } : { ok: false });
  });
  await page.route(/^https:\/\/voting-guide-git-gabby-city-65806-kevinhg\.vercel\.app\//, async (route) => {
    c.previewAsked++;
    const f = new URL(route.request().url()).pathname.replace(/^\/data\//, '');
    return json(route, f === 'index.json' ? previewIndex : f === 'place-springfield-mo.json' ? sprBundle : await getJ(f));
  });
  await page.route(`${BASE}/data/place-springfield-mo.json`, (route) => { c.liveAsked++; return route.fulfill({ status: 404, body: '' }); });
  const card = () => partsText(page, '#r-restore .cov-card');
  const reloadBallot = async () => { await page.reload(); await page.waitForSelector('#plan', { timeout: 15000 }); await page.waitForTimeout(400); };
  await openBallot(page, '65806');
  const cities = await text(page, '[data-fk="browse"]');
  c.st = { state: 'checking', name: 'Springfield' };
  await tap(page, '#r-restore [data-act="cov-ask"]');
  await page.waitForSelector('#r-restore .cov-card[role="status"]', { timeout: 15000 });
  const p = posts.list[posts.list.length - 1];
  const code = ((p ? p.get('entry.780704302') : '').match(/\nRequest: ([a-z]{12})$/) || [])[1];
  const kept = await page.evaluate(() => localStorage.getItem('vg-asked') || '');
  check('City preview: the one tap sends a request code, and this device keeps it with the day, never in vg2', !!code && kept.includes(`"z:65806":"`) && kept.includes(`|${code}"`) && !(await savedVG(page)).includes(code), `${kept} / ${p ? p.get('entry.780704302').slice(-40) : 'no post'}`);
  await page.waitForFunction(() => /being added/.test(document.querySelector('#r-restore .cov-card')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  check('City preview: being built, the card says so, by the request’s own code', c.codes.includes(code) && /^Request sent\. Your city is being added\. You asked today\. It’s built from official election pages, then checked a second time before anyone sees it\. Until then, your statewide races are below\. Tell me when it’s in$/.test(await card()), await card());
  // A ready answer naming another ZIP's branch opens nothing.
  c.st = { state: 'ready', id: 'city-65807', name: 'Springfield' };
  await reloadBallot();
  check('City preview: a ready status for another ZIP’s branch offers nothing', /^Request sent\. Your city is being added\./.test(await card()) && !(await page.$('[data-act="city-preview"]')) && c.previewAsked === 0, await card());
  c.st = { state: 'ready', id: 'city-65806', name: 'Springfield' };
  // Back by way of the first page, the next visit: Change, a reload there, then Show my ballot (the review of #162:
  // only a reload on the ballot read the status before).
  await tap(page, '[data-act="change-place"]');
  await page.waitForSelector('#zip', { timeout: 15000 });
  await page.reload();
  await page.waitForSelector('[data-act="setup-done"]', { timeout: 15000 });
  await tap(page, '[data-act="setup-done"]');
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForSelector('#r-restore [data-act="city-preview"]', { timeout: 15000 }).catch(() => {});
  check('City preview: back through the first page’s Show my ballot, the card already offers it', !!(await page.$('#r-restore [data-act="city-preview"]')), await card());
  check('City preview: ready, the card says only you can see it for now, with one dark button', (await card()) === 'Your city’s ballot is ready for you to see. Only you can see it for now. A second model has checked it against the official election pages, and everyone gets it after one last check. Open my city’s ballot'
    && (await darkIn(page, '#r-restore .cov-card')).join('|') === 'Open my city’s ballot', await card());
  await tap(page, '[data-act="city-preview"]');
  await page.waitForSelector('#r-restore .city-preview', { timeout: 15000 });
  check('City preview: it opens from the preview, marked as still being checked', (await text(page, '#r-restore .city-preview')) === 'You’re seeing Springfield before everyone else. A second model has checked it against the official election pages. Everyone gets it after one last check.'
    && c.previewAsked >= 3 && c.liveAsked === 0 && !(await page.$('#r-restore .cov-card')), await text(page, '#r-restore'));
  check('City preview: its own races are on the ballot (Ballwin’s, under Springfield’s name here)', !!(await page.$('#i-stlco-county-executive')));
  check('City preview: the guide’s city count doesn’t count it yet', (await text(page, '[data-fk="browse"]')) === cities, `${cities} / ${await text(page, '[data-fk="browse"]')}`);
  check('City preview: saved like any ballot, under its own key', JSON.stringify(Object.keys(JSON.parse((await savedVG(page)) || '{"ballots":{}}').ballots || {})).includes('MO|springfield-mo'));
  // Change, then the first page's "Open my ballot" (shown once something is decided): it opens from the preview
  // again, never the live guide (the review of #162).
  await tap(page, '#i-mo-prop-a [data-act="row"]');
  await page.locator('#i-mo-prop-a [data-act="pick"][data-v="YES"]').first().tap();
  await settle(page);
  await tap(page, '[data-act="change-place"]');
  await page.waitForSelector('.door-saved [data-act="saved-open"]', { timeout: 15000 });
  await tap(page, '.door-saved [data-act="saved-open"]');
  await page.waitForSelector('#r-restore .city-preview', { timeout: 15000 });
  check('City preview: Change, then Open my ballot, opens it from the preview again', c.liveAsked === 0 && !(await page.$('.load-err, [data-act="retry"]')), `${c.liveAsked} live asks`);
  // A reload opens what everyone sees, where the card offers it again.
  await reloadBallot();
  check('City preview: after a reload, the statewide races again, and the card offers it again', !(await page.$('.city-preview')) && !!(await page.$('#r-restore [data-act="city-preview"]')), await card());
  c.st = { state: 'held', name: 'Springfield', note: 'Over the day’s cap' };
  await reloadBallot();
  check('City preview: left for Kevin, the card says he’ll look himself', /^Request sent\. Kevin will look at it himself\. You asked today\./.test(await card()), await card());
  await ctx.close();
}

/* ---------- a source you asked for shows up in place (Oct 28, src/model/adds.ts) ----------
   Kevin: "load with a banner saying when it's ready and then without losing any other work or steps they've
   started moving through and then show their source". The form script's status and the request's branch
   preview are fixtures here (fakeAdds): live Austin without AURA (an issue group, off to start), and the
   preview with it. A check runs at once when the tab comes back (poke), so nothing waits 20 seconds. */
{
  const getJ = async (f) => (await fetch(`${BASE}/data/${f}`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} })).json();
  const realAustin = await getJ('place-austin-tx.json');
  /* Austin's bundle without some sources: the live one, before the merge. */
  const without = (ids) => {
    const b = JSON.parse(JSON.stringify(realAustin));
    b.endorsers = b.endorsers.filter((e) => !ids.includes(e.id));
    for (const t of Object.keys(b.endorsements)) { for (const id of ids) delete b.endorsements[t][id]; if (!Object.keys(b.endorsements[t]).length) delete b.endorsements[t]; }
    return b;
  };
  /* Another source that starts off with picks on Austin's ballot: a branch cut before it left the guide would still
     carry it, and it must never come along with AURA. */
  const other = realAustin.endorsers.find((e) => !e.default_on && e.id !== 'aura' && Object.values(realAustin.endorsements).some((r) => r[e.id] && r[e.id].s === 'endorsed'));
  const realIndex = await getJ('index.json');
  const CORS = { 'access-control-allow-origin': '*' };
  const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
  /* status: code -> {state, name, note}; up: the preview answers; slow: ms before it does; live: the site's own
     Austin bundle has AURA (the merge landed); bump: the site's index.json says a newer build. */
  async function fakeAdds(page, drop = ['aura']) {
    const c = { status: {}, up: false, slow: 0, live: false, bump: false, statusAsked: 0, previewAsked: 0 };
    const liveAustin = without(drop);
    await page.route(`${BASE}/data/place-austin-tx.json`, (route) => json(route, c.live ? realAustin : liveAustin));
    await page.route(`${BASE}/data/index.json`, (route) => json(route, c.bump ? { ...realIndex, generated: '2026-10-28T23:59:00.000Z' } : realIndex));
    await page.route('https://script.google.com/macros/**', (route) => {
      c.statusAsked++;
      const s = c.status[new URL(route.request().url()).searchParams.get('status')];
      return json(route, s ? { ok: true, at: '2026-10-28T18:00:00.000Z', ...s } : { ok: false });
    });
    await page.route(/^https:\/\/voting-guide-git-src-[a-z]{12}-kevinhg\.vercel\.app\//, async (route) => {
      c.previewAsked++;
      if (!c.up) return route.abort('failed'); // the real one 404s without CORS, which a page sees as a failed fetch
      if (c.slow) await new Promise((r) => setTimeout(r, c.slow));
      const f = new URL(route.request().url()).pathname.replace(/^\/data\//, '');
      try { return await json(route, f === 'place-austin-tx.json' ? realAustin : await getJ(f)); } catch { /* the page gave up on it */ }
    });
    return c;
  }
  const poke = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const adds = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('vg-adds') || '[]'));
  const austinSaved = async (page) => (JSON.parse((await savedVG(page)) || '{"ballots":{}}').ballots || {})['TX|austin-tx'] || {};
  /* What's on the page right now, without waiting for it to appear (text() waits for its selector). */
  const now$ = (page, sel) => page.evaluate((q) => (document.querySelector(q)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
  const banner = (page) => now$(page, '#r-restore .adds p');
  const toastIs = (page, re, ms = 6000) => page.waitForFunction((src) => new RegExp(src).test((document.querySelector('.toast.show') || {}).textContent || ''), re.source, { timeout: ms }).then(() => true).catch(() => false);
  /* One request already sent from this device, seeded before the page loads (only once, so a reload keeps
     what the page wrote). */
  const seed = (page, o) => page.addInitScript((a) => { if (!localStorage.getItem('vg-adds')) localStorage.setItem('vg-adds', JSON.stringify([{ ...a, at: Date.now() - (a.ago || 60000) }])); }, o);
  const ON = /^AURA is on\. Only you see it for now\.$/;

  // 1. Sent from the shelf, shown in place, with a pick, an open row and the page where they were.
  {
    const { ctx, page } = await newPage();
    const posts = await catchForm(page);
    const c = await fakeAdds(page);
    await openBallot(page, '78704');
    await tap(page, '#i-tx-austin-prop-b [data-act="row"]');
    await tap(page, '#i-tx-austin-prop-b [data-act="pick"][data-v="YES"]');
    await settle(page);
    await openRow(page, 'tx-austin-prop-a');
    await settle(page);
    check('Add in place: to start, AURA isn’t on Austin’s ballot', !/AURA/.test(await now$(page, '#i-tx-austin-prop-a')));
    // Add a source lives in the sources sheet since Oct 28: Edit, choose individual sources, Add a source.
    await edit(page);
    await tap(page, '.sheet-panel.picks [data-fk="cov-src"]');
    await tap(page, '.sheet-panel [data-fk="src-add"]');
    await page.waitForSelector('.sheet-panel.shelf[data-kind="source"]');
    const along = await alongOf(page);
    const code = (along.at(-1).match(/^Request: ([a-z]{12})$/) || [])[1];
    check('Add in place: "What’ll be sent" ends with the request’s code, 12 letters', !!code, along.join(' | '));
    await page.fill('#rf-src', 'AURA');
    await tap(page, SEND);
    await page.waitForSelector('.rp-sent');
    const p = posts.list[0];
    check('Add in place: the post carries the same code, word for word', !!p && p.get('entry.780704302').endsWith(`\nRequest: ${code}`), p ? p.get('entry.780704302').slice(-80) : 'no post');
    check('Add in place: sent, it says it shows up right here, no time promise', (await text(page, '.rp-sent p')) === 'Sent. If it checks out, it shows up right here. Keep going.', await text(page, '.rp-sent p'));
    const kept = await adds(page);
    check('Add in place: this device keeps the code and the name under vg-adds, never in vg2', kept.length === 1 && kept[0].code === code && kept[0].name === 'AURA' && Object.keys(kept[0]).sort().join() === 'at,code,name' && !(await savedVG(page)).includes(code), JSON.stringify(kept));
    await tap(page, '[data-fk="report-done"]');
    await settle(page);
    // Done on the sources sheet goes back to the Edit sheet, and its Done closes it.
    await tap(page, '.sheet-panel:not(.picks) [data-fk="sheet-x"]');
    await settle(page);
    await tap(page, '.sheet-panel.picks [data-fk="sheet-x"]');
    await settle(page);
    check('Add in place: the banner says the request is in, in one line', (await banner(page)) === 'Request sent for AURA. You can keep going.' && c.statusAsked >= 1, `${await banner(page)} (${c.statusAsked})`);
    c.status[code] = { state: 'checking', name: 'AURA' };
    await poke(page);
    await page.waitForFunction(() => /Checking AURA/.test(document.querySelector('#r-restore .adds')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    check('Add in place: being checked, the banner says so', (await banner(page)) === 'Checking AURA’s picks.', await banner(page));
    // Ready while the menu is open: it waits.
    const rowTop0 = await page.evaluate(() => document.getElementById('i-tx-austin-prop-a').getBoundingClientRect().top);
    await menu(page);
    c.status[code] = { state: 'ready', name: 'AURA', id: 'aura' };
    c.up = true;
    await poke(page);
    await until(() => c.previewAsked >= 2, 5000);
    await page.waitForTimeout(1500);
    check('Add in place: ready, the preview is read, but nothing moves while a sheet is open', c.previewAsked >= 2 && !/AURA is on/.test(await now$(page, '.toast')) && !(await austinSaved(page)).sources?.includes?.('aura'), `${c.previewAsked} ${await now$(page, '.toast')}`);
    await page.keyboard.press('Escape');
    const landed = await toastIs(page, ON);
    await settle(page);
    check('Add in place: the sheet closed, AURA goes on, and the toast says only you see it for now', landed, await now$(page, '.toast'));
    const saved = await austinSaved(page);
    check('Add in place: switched on for you, saved with your ballot', Array.isArray(saved.sources) && saved.sources.includes('aura'), JSON.stringify(saved.sources));
    check('Add in place: the pick made before it is still there', saved.picks && saved.picks['tx-austin-prop-b'] === 'YES' && !!(await page.$('#i-tx-austin-prop-b:not([data-undecided])')), JSON.stringify(saved.picks));
    const rowTop1 = await page.evaluate(() => document.getElementById('i-tx-austin-prop-a').getBoundingClientRect().top);
    check('Add in place: the open row is still open, where it was, and now shows AURA', !!(await page.$('#i-tx-austin-prop-a.is-open')) && /AURA/.test(await now$(page, '#i-tx-austin-prop-a')) && Math.abs(rowTop1 - rowTop0) < 40, `${rowTop0} -> ${rowTop1}`);
    check('Add in place: the banner is gone, and the request remembers the source it became', !(await page.$('#r-restore .adds')) && JSON.stringify((await adds(page))[0].ids) === '["aura"]');
    await edit(page);
    await tap(page, '.sheet-panel.picks [data-fk="cov-src"]');
    await page.waitForSelector('.sheet-panel [data-fk="tg-aura"]');
    check('Add in place: the sources sheet has it on, and says only you see it until it’s checked', (await page.getAttribute('.sheet-panel [data-fk="tg-aura"]', 'aria-checked')) === 'true'
      && /New\. Only you see it until it’s checked\./.test(await page.evaluate(() => document.querySelector('.sheet-panel [data-fk="tg-aura"]').closest('.srow').textContent)));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await settle(page);

    // 2. The reload gap: the preview is slow after a reload, and a chip tapped meanwhile keeps AURA yours.
    c.slow = 4000;
    const asked = c.previewAsked;
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await openRow(page, 'tx-austin-prop-a');
    check('Add in place: a slow preview never holds up the ballot after a reload', !/AURA/.test(await now$(page, '#i-tx-austin-prop-a')));
    await edit(page);
    await tap(page, '.sheet-panel.picks [data-act="chip"][data-k="papers"]');
    await tap(page, '.sheet-panel.picks [data-act="chip"][data-k="papers"]');
    await tap(page, '.sheet-panel.picks [data-fk="sheet-x"]');
    await settle(page);
    check('Add in place: a chip tapped before the preview answers keeps AURA in your list', ((await austinSaved(page)).sources || []).includes('aura'), JSON.stringify((await austinSaved(page)).sources));
    await page.waitForFunction(() => /AURA/.test(document.getElementById('i-tx-austin-prop-a')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    check('Add in place: then it comes back on, quietly', /AURA/.test(await now$(page, '#i-tx-austin-prop-a')) && c.previewAsked > asked && !/is on/.test(await now$(page, '.toast')), await now$(page, '.toast'));
    // Your own save link, opened while the preview is slow again, keeps it too (Codex, Oct 28).
    await tap(page, '.foot [data-act="cheat"]');
    await page.waitForSelector('#cheat');
    await tap(page, '[data-act="save-open"]');
    const ownLink = await page.inputValue('.save-url');
    await page.goto(linkHere(ownLink));
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForTimeout(300);
    check('Add in place: your own save link, opened before the preview answers, keeps AURA in your list', ((await austinSaved(page)).sources || []).includes('aura'), JSON.stringify((await austinSaved(page)).sources));
    await openRow(page, 'tx-austin-prop-a');
    await page.waitForFunction(() => /AURA/.test(document.getElementById('i-tx-austin-prop-a')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
    check('Add in place: and once the preview answers, it shows again', /AURA/.test(await now$(page, '#i-tx-austin-prop-a')));
    // A quick preview: it's there from the first paint.
    c.slow = 0;
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await openRow(page, 'tx-austin-prop-a');
    check('Add in place: with a quick preview, it’s on from the first paint after a reload', /AURA/.test(await now$(page, '#i-tx-austin-prop-a')) && !/is on/.test(await now$(page, '.toast')));
    // Three days on, the request is gone, and so is the source on this device.
    await page.evaluate(() => { const a = JSON.parse(localStorage.getItem('vg-adds')); a[0].at -= 3 * 864e5; localStorage.setItem('vg-adds', JSON.stringify(a)); });
    const before = c.previewAsked;
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await openRow(page, 'tx-austin-prop-a');
    await page.waitForTimeout(500);
    check('Add in place: after three days the request expires: no preview read, no AURA, no banner', c.previewAsked === before && !/AURA/.test(await now$(page, '#i-tx-austin-prop-a')) && !(await page.$('#r-restore .adds')) && (await adds(page)).length === 0, `${c.previewAsked - before}`);
    await noSideScroll(page, 'Add in place');
    noErrors(page, 'Add in place');
    await ctx.close();
  }

  // 3. It waits for an address lookup, its late maps included, and keeps what the lookup found.
  {
    const { ctx, page } = await newPage();
    const c = await fakeAdds(page, ['aura', other.id]);
    await seed(page, { code: 'aaaaaaaaaaaa', name: 'AURA' });
    c.status.aaaaaaaaaaaa = { state: 'checking', name: 'AURA' };
    let release = () => {};
    const held = new Promise((r) => { release = r; });
    await page.route('https://geocoding.geo.census.gov/**', async (route) => {
      await held;
      const cb = new URL(route.request().url()).searchParams.get('callback');
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify({ result: { addressMatches: [{ matchedAddress: 'TEST ONE, AUSTIN, TX, 78704', coordinates: { x: -97.7431, y: 30.2672 }, geographies: {
        States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: '37' }],
        '2024 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2024 State Legislative Districts - Lower': [{ BASENAME: '49' }] } }] } })})` });
    });
    await openBallot(page, '78704');
    check('Add in place, lookup: a request sent earlier shows its banner on the ballot', (await banner(page)) === 'Checking AURA’s picks.', await banner(page));
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', 'a test lookup');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
    c.status.aaaaaaaaaaaa = { state: 'ready', name: 'AURA' };
    c.up = true;
    await poke(page);
    await until(() => c.previewAsked >= 2, 5000);
    await page.waitForTimeout(1500);
    check('Add in place, lookup: nothing moves while the Census is looking', !/AURA is on/.test(await now$(page, '.toast')) && !((await austinSaved(page)).sources || []).includes('aura'), await now$(page, '.toast'));
    release();
    const landed = await toastIs(page, ON, 10000);
    await mapsSettled(page);
    check('Add in place, lookup: once the lookup and its maps are in, AURA goes on', landed, await now$(page, '.toast'));
    check('Add in place, lookup: and the lookup’s results stay: Found, and what it set', /^Found: Test One, Austin, TX 78704/.test(await text(page, '.addrbox .addr-found')) && /^Set from your address: /.test(await text(page, '.addrbox .addr-set')), await text(page, '.addrbox'));
    await edit(page);
    await tap(page, '.sheet-panel.picks [data-fk="cov-src"]');
    await page.waitForSelector('.sheet-panel [data-fk="tg-aura"]');
    check(`Add in place, lookup: another source the branch carries (${other.id}) never comes along`, !(await page.$(`.sheet-panel [data-fk="tg-${other.id}"]`)));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    noErrors(page, 'Add in place, lookup');
    await ctx.close();
  }

  // 4. It waits for a restore prompt, and goes on once it's answered.
  {
    const { ctx, page } = await newPage();
    const c = await fakeAdds(page);
    await openBallot(page, '78704');
    await tap(page, '#i-tx-austin-prop-b [data-act="row"]');
    await tap(page, '#i-tx-austin-prop-b [data-act="pick"][data-v="YES"]');
    await settle(page);
    await tap(page, '.foot [data-act="cheat"]');
    await page.waitForSelector('#cheat');
    await tap(page, '[data-act="save-open"]');
    const link = await page.inputValue('.save-url');
    await page.goBack();
    await page.waitForSelector('#plan');
    await tap(page, '#i-tx-austin-prop-b [data-act="row"]').catch(() => {});
    await openRow(page, 'tx-austin-prop-b');
    await tap(page, '#i-tx-austin-prop-b [data-act="pick"][data-v="NO"]');
    await settle(page);
    await page.evaluate(() => localStorage.setItem('vg-adds', JSON.stringify([{ code: 'bbbbbbbbbbbb', name: 'AURA', at: Date.now() - 60000 }])));
    c.status.bbbbbbbbbbbb = { state: 'ready', name: 'AURA' };
    c.up = true;
    await page.goto(linkHere(link));
    await page.waitForSelector('[data-act="restore-no"]', { timeout: 15000 });
    await until(() => c.previewAsked >= 2, 5000);
    await page.waitForTimeout(1500);
    check('Add in place, restore: nothing moves while the link’s question is open', !!(await page.$('[data-act="restore-no"]')) && !/AURA is on/.test(await now$(page, '.toast')), await now$(page, '.toast'));
    await tap(page, '[data-act="restore-no"]');
    const landed = await toastIs(page, ON);
    check('Add in place, restore: answered, AURA goes on, and the picks kept are this device’s', landed && (await austinSaved(page)).picks['tx-austin-prop-b'] === 'NO', `${await now$(page, '.toast')} ${JSON.stringify((await austinSaved(page)).picks)}`);
    noErrors(page, 'Add in place, restore');
    await ctx.close();
  }

  // 5. Blocked: one tap to paste their picks, as a new request.
  {
    const { ctx, page } = await newPage();
    const posts = await catchForm(page);
    const c = await fakeAdds(page);
    await seed(page, { code: 'cccccccccccc', name: 'Test Paper', reply: true });
    c.status.cccccccccccc = { state: 'blocked', name: 'Test Paper', note: 'Their picks are behind a login.' };
    await openBallot(page, '78704');
    await page.waitForFunction(() => document.querySelector('#r-restore .adds')?.dataset.state === 'blocked', null, { timeout: 5000 }).catch(() => {});
    check('Add in place, blocked: the banner asks for a paste, with one button', (await banner(page)) === 'We can’t read Test Paper’s page. Can you paste their picks?' && (await text(page, '#r-restore .adds [data-fk="adds-paste"]')) === 'Paste their picks', await banner(page));
    await tap(page, '#r-restore [data-fk="adds-paste"]');
    await page.waitForSelector('.sheet-panel.shelf[data-hint="paste"]');
    const order = await page.$$eval('.sheet-panel.shelf [data-rf]', (els) => els.map((e) => e.dataset.rf));
    check('Add in place, blocked: Add a source opens with the paste box first and the source filled in', order[0] === 'picks' && (await page.inputValue('#rf-src')) === 'Test Paper' && (await text(page, '.sheet-panel.shelf .rp-intro')) === 'We can’t read their page. Paste their picks here.', order.join());
    check('Add in place, blocked: beside the box, what happens to a paste', /We use what you paste only to read their picks\. We never post their writing, and the guide links to their page\./.test(await text(page, '#rf-picks-h')), await text(page, '#rf-picks-h'));
    await tap(page, SEND);
    check('Add in place, blocked: it asks for the paste first', (await text(page, '#rf-err')) === 'Paste their picks first.' && posts.list.length === 0);
    await page.fill('#rf-picks', 'Governor: A. Person\nProp A: Yes');
    await tap(page, SEND);
    await page.waitForSelector('.rp-sent');
    const p = posts.list[0];
    const code = ((p && p.get('entry.780704302').match(/\nRequest: ([a-z]{12})$/)) || [])[1];
    check('Add in place, blocked: the paste goes as a new request, with a new code', !!p && p.get('entry.90887649') === 'Add source: Test Paper' && /^Governor: A\. Person\nProp A: Yes\n\nSent along:\n/.test(p.get('entry.780704302')) && !!code && code !== 'cccccccccccc', p ? p.get('entry.780704302') : 'no post');
    const now = await adds(page);
    check('Add in place, blocked: the new request takes the blocked one’s place', now.length === 1 && now[0].code === code, JSON.stringify(now));
    await tap(page, '[data-fk="report-done"]');
    await settle(page);
    check('Add in place, blocked: and the banner follows the new one', (await banner(page)) === 'Request sent for Test Paper. You can keep going.', await banner(page));
    noErrors(page, 'Add in place, blocked');
    await ctx.close();
  }

  // 6. Not a source, closed for good; and a long wait.
  {
    const { ctx, page } = await newPage();
    const c = await fakeAdds(page);
    await seed(page, { code: 'dddddddddddd', name: 'https://example.org/story' });
    c.status.dddddddddddd = { state: 'not_a_source', name: 'Example News', note: 'It’s a news story about other people’s picks.' };
    await openBallot(page, '78704');
    await page.waitForFunction(() => document.querySelector('#r-restore .adds')?.dataset.state === 'not_a_source', null, { timeout: 5000 }).catch(() => {});
    check('Add in place, not a source: the banner says why, in the pipeline’s plain words', (await banner(page)) === 'We can’t add Example News. It’s a news story about other people’s picks.', await banner(page));
    await tap(page, '#r-restore [data-act="adds-x"]');
    check('Add in place, not a source: closed, it’s gone, and focus goes to the next step', !(await page.$('#r-restore .adds')) && (await focusedFk(page)) === 'plan-k', await focusedFk(page));
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForTimeout(400);
    check('Add in place, not a source: and stays gone after a reload', !(await page.$('#r-restore .adds')));
    await page.evaluate(() => localStorage.setItem('vg-adds', JSON.stringify([{ code: 'eeeeeeeeeeee', name: 'AURA', at: Date.now() - 21 * 60000 }])));
    c.status.eeeeeeeeeeee = { state: 'checking', name: 'AURA' };
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForFunction(() => /Still waiting/.test(document.querySelector('#r-restore .adds')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    check('Add in place, a long wait: after 20 minutes, Kevin will take a look (no way to reach you was left)', (await banner(page)) === 'Still waiting on AURA. Kevin will take a look.', await banner(page));
    noErrors(page, 'Add in place, not a source');
    await ctx.close();
  }

  // 7. Live before this device saw it ready (the phone was away): once the site has the new build, AURA goes on.
  {
    const { ctx, page } = await newPage();
    const c = await fakeAdds(page);
    await seed(page, { code: 'ffffffffffff', name: 'aura' });
    c.status.ffffffffffff = { state: 'checking', name: 'AURA' };
    await openBallot(page, '78704');
    c.status.ffffffffffff = { state: 'live', name: 'AURA', id: 'aura' };
    c.live = true;
    c.bump = true;
    await poke(page);
    const landed = await toastIs(page, /^AURA is on\. Its picks show beside your races\.$/, 8000);
    check('Add in place, live: read fresh from the new build, AURA goes on, with the usual words', landed && ((await austinSaved(page)).sources || []).includes('aura') && (await adds(page)).length === 0 && c.previewAsked === 0, `${await now$(page, '.toast')} ${c.previewAsked}`);
    noErrors(page, 'Add in place, live');
    await ctx.close();
  }
}

/* ---------- every source in reach from the first page (Oct 25) ----------
   Kevin: "show a count and a way to expand to see all sources and then individually check and uncheck within
   that list ... also show what sources we tried but couldn't access ... and then the option to add their own
   source". */
{
  const { ctx, page } = await newPage();
  const posts = await catchForm(page);
  await openZip(page, '60601');
  await page.waitForSelector('#setup [data-fk="cov-src"]', { timeout: 15000 });
  await fillOff(page);
  const papersOn = () => page.evaluate(() => { const c = document.querySelector('#setup [data-act="chip"][data-k="papers"]'); return c ? `${c.getAttribute('aria-pressed')}${c.classList.contains('some') ? ' some' : ''}` : ''; });
  check('Sources: before, Newspapers and guides is on', (await papersOn()) === 'true');
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel #sh-h');
  check('Sources: choose individual sources opens "Every source on your ballot" on the first page', (await text(page, '.sheet-panel #sh-h')) === 'Every source on your ballot' && !!(await page.$('#app[inert]')));
  check('Sources: over the list it says what’s on to start', (await text(page, '.sheet-panel .s-legend')) === 'On by default: newspapers and nonpartisan guides. Tap a switch to turn one on or off.');
  // Turn off one newspaper that has picks here (a chip reads only the sources with picks): its switch flips,
  // and the chip behind the sheet follows ("some").
  const paper = await page.evaluate(() => [...document.querySelectorAll('.sheet-panel .sgrp:not(.unread) .srow')]
    .filter((r) => /Endorsed in \d+/.test(r.querySelector('.s-d')?.textContent || '') && r.querySelector('[data-act="src"][aria-checked="true"]'))
    .map((r) => r.querySelector('[data-act="src"]').dataset.id)[0]);
  await tap(page, `.sheet-panel [data-fk="tg-${paper}"]`);
  check('Sources: a switch turns one source off', (await page.getAttribute(`.sheet-panel [data-fk="tg-${paper}"]`, 'aria-checked')) === 'false', paper);
  check('Sources: and the chip behind the sheet follows', (await papersOn()) === 'true some', await papersOn());
  await tap(page, `.sheet-panel [data-fk="tg-${paper}"]`);
  check('Sources: on again, the chip is whole again', (await papersOn()) === 'true' && (await page.getAttribute(`.sheet-panel [data-fk="tg-${paper}"]`, 'aria-checked')) === 'true');
  // "Couldn't read": paywalled or bot-checked sources with nothing here, no switches.
  const unread = await page.$$eval('.sheet-panel .sgrp.unread .srow', (els) => els.map((e) => e.dataset.unread));
  check('Sources: "Couldn’t read (N)" lists the paywalled and bot-checked sources, Crain’s and the Sierra Club among them', (await text(page, '.sheet-panel .sgrp.unread h3')) === `Couldn’t read (${unread.length})` && ['crains-chicago-eb', 'sierra-club-il'].every((id) => unread.includes(id)), unread.join());
  check('Sources: with no switches, each with its reason and Send it to us', !(await page.$('.sheet-panel .sgrp.unread .tg')) && (await page.$$('.sheet-panel .sgrp.unread [data-act="shelf"]')).length === unread.length && /bot check/.test(await text(page, '.sheet-panel .sgrp.unread')));
  // Add a source, over the sheet: a link and a pasted list go in as the form's five answers.
  await tap(page, '.sheet-panel [data-fk="src-add"]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="source"]');
  check('Sources: Add a source opens its form, where you vote filled in', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Add a source' && (await page.inputValue('#rf-where')) === 'Chicago, 60601' && (await page.inputValue('#rf-src')) === '');
  // Kevin, Oct 28: one line to start, short labels, and the paste box folded under "Paste in their picks".
  const srcLabels = await page.$$eval('.sheet-panel.shelf .rp-f > label, .sheet-panel.shelf .rp-fold-b', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  check('Sources: the form reads one line, then Which source, Where you vote, Paste in their picks and Want a reply', (await text(page, '.sheet-panel.shelf .rp-intro')) === 'Tell Kevin which source to add.'
    && srcLabels.join(' | ') === 'Which source? | Where you vote optional | Paste in their picks optional | Want a reply? optional', `${await text(page, '.sheet-panel.shelf .rp-intro')} / ${srcLabels.join(' | ')}`);
  check('Sources: the paste box starts folded', !(await page.$('#rf-picks')) && (await page.getAttribute('[data-fk="rf-picks-b"]', 'aria-expanded')) === 'false');
  await tap(page, SEND);
  check('Sources: it asks for the source first', /Type its name or a link first\./.test(await text(page, '#rf-err')) && posts.list.length === 0);
  await page.fill('#rf-src', 'https://example.org/our-guide');
  await tap(page, '[data-fk="rf-picks-b"]');
  await page.waitForSelector('#rf-picks');
  check('Sources: Paste in their picks opens the box in place, with its hint and what happens to a paste, the source still typed', (await page.getAttribute('[data-fk="rf-picks-b"]', 'aria-expanded')) === 'true'
    && (await text(page, '#rf-picks-h')) === 'Behind a login? Copy their endorsement list and paste it here. We use what you paste only to read their picks. We never post their writing, and the guide links to their page.' && (await page.inputValue('#rf-src')) === 'https://example.org/our-guide' && (await focusedFk(page)) === 'rf-picks-b', await focusedFk(page));
  await page.fill('#rf-picks', 'Mayor: A. Person\nProp 1: Yes');
  // Folded again before Send, the pasted picks still go (Codex, PR #30): the payload check below pins it.
  await tap(page, '[data-fk="rf-picks-b"]');
  await page.waitForSelector('#rf-picks', { state: 'detached' });
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  const p = posts.list[0];
  check('Sources: Add a source posts the five answers, the pasted picks in What’s wrong', posts.list.length === 1 && FORM_IDS.every((k) => p.has(k)) && p.get('entry.90887649') === 'Add source: https://example.org/our-guide' && p.get('entry.1986493507') === 'https://example.org/our-guide'
    && p.get('entry.628621310') === 'Chicago, 60601' && /^Mayor: A\. Person\nProp 1: Yes\n\nSent along:\nPage: First page\n/.test(p.get('entry.780704302')), p ? p.toString() : 'no post');
  check('Sources: sent, it says it shows up right here (this device watches for it, model/adds.ts)', (await text(page, '.rp-sent p')) === 'Sent. If it checks out, it shows up right here. Keep going.', await text(page, '.rp-sent p'));
  await tap(page, '[data-fk="report-done"]');
  await settle(page);
  check('Sources: Done goes back to the sources sheet', (await text(page, '.sheet-panel #sh-h')) === 'Every source on your ballot');
  await tap(page, `.sheet-panel [data-fk="tg-${paper}"]`);
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  check('Sources: Done closes it, back on step 2 at the count, the chip as the switches left it', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'cov-src' && (await papersOn()) === 'true some', `${await focusedFk(page)} ${await papersOn()}`);
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await edit(page);
  check('Sources: the ballot keeps that choice, and the Edit sheet has the same one line', /some newspapers and guides/i.test(await text(page, '.picks-line')) && !!(await page.$('.sheet-panel.picks [data-fk="cov-src"]')) && (await text(page, '.sheet-panel.picks .su-src')) === ONE_LINE, await text(page, '.picks-line'));
  await noSideScroll(page, 'Sources');
  noErrors(page, 'Sources');
  await ctx.close();
}

/* ---------- one line in step 2, and a sources sheet you can search and pick groups in (Oct 28) ----------
   Kevin: "this footer text here is repetative and it should say like 'Select a group of recs above or pick by
   individual sources' and we can put last checked inside the shelf and add a search to the shelf plus an
   unselect all and options to select groups inside that shelf". */
{
  const { ctx, page } = await newPage();
  await openZip(page, '78702');
  await page.waitForSelector('#setup [data-fk="cov-src"]', { timeout: 15000 });
  await fillOff(page);
  check('Sheet: step 2 says one line under the chips, no counts, no date, no Add a source', (await text(page, '#setup .su-src')) === ONE_LINE && !!(await page.$('#setup .su-chips + .su-stat > .su-src:only-child'))
    && !/Last checked|with picks|Your sources have picks/.test(await text(page, '#setup')) && !(await page.$('#setup [data-kind="source"]')), await text(page, '#setup .su-src'));
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel .s-cov');
  const rowsShown = () => page.$$eval('.sheet-panel .srow .s-n', (els) => els.map((e) => e.textContent.trim()));
  const all = await rowsShown();
  check('Sheet: its top says the counts and the date, then the group chips, then whose picks', /^\d+ sources on Austin’s ballot, \d+ with picks\. Last checked [A-Z][a-z]{2} \d+\.$/.test(await text(page, '.sheet-panel .s-cov'))
    && /^Your sources have picks in \d+ of your \d+ races\.$/.test(await text(page, '.sheet-panel .s-mine')) && !!(await page.$('.sheet-panel .s-cov + .s-chips + .s-mine'))
    && (await page.getAttribute('.sheet-panel [data-fk="s-chip-papers"]', 'aria-pressed')) === 'true', `${await text(page, '.sheet-panel .s-cov')} / ${await text(page, '.sheet-panel .s-mine')}`);
  check('Sheet: then Reset and Turn all off, then the search, empty, its Clear hidden', !!(await page.$('.sheet-panel .s-top [data-act="src-default"] + [data-act="src-none"]')) && !!(await page.$('.sheet-panel .s-top + .s-find #src-q')) && (await page.inputValue('#src-q')) === '' && !(await page.isVisible('.sheet-panel [data-act="src-q-x"]')));
  // A group picked inside the sheet: its sources' switches turn on, the chip behind the sheet follows, focus stays.
  const onCount = () => page.$$eval('.sheet-panel [data-act="src"][aria-checked="true"]', (els) => els.length);
  const on0 = await onCount();
  await tap(page, '.sheet-panel [data-fk="s-chip-progressive"]');
  check('Sheet: a group picked inside it turns its sources on, and step 2’s chip behind it follows', (await page.getAttribute('.sheet-panel [data-fk="s-chip-progressive"]', 'aria-pressed')) === 'true' && (await onCount()) > on0
    && (await page.getAttribute('#setup [data-act="chip"][data-k="progressive"]', 'aria-pressed')) === 'true' && !!(await page.evaluate(() => document.activeElement?.closest('.sheet-panel'))), `${on0} -> ${await onCount()}, ${await focusedFk(page)}`);
  // With a keyboard: off again, and focus stays on the sheet's own chip, not step 2's behind it (inert).
  await page.waitForTimeout(700);
  await page.focus('.sheet-panel [data-fk="s-chip-progressive"]');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  check('Sheet: and off again, with a keyboard, focus still on the sheet’s chip', (await onCount()) === on0 && (await page.getAttribute('#setup [data-act="chip"][data-k="progressive"]', 'aria-pressed')) === 'false'
    && (await focusedFk(page)) === 's-chip-progressive' && !!(await page.evaluate(() => document.activeElement?.closest('.sheet-panel'))), await focusedFk(page));
  // The search: filters as you type, by name, keeps the box and its caret, and the sheet keeps its height.
  const h0 = await page.evaluate(() => document.querySelector('.sheet-panel').getBoundingClientRect().height);
  await page.locator('#src-q').tap();
  await page.locator('#src-q').pressSequentially('chron', { delay: 20 });
  await page.waitForTimeout(100);
  const chron = await rowsShown();
  check('Sheet: typing filters the list to the names that match, as you type', chron.length >= 2 && chron.length < all.length && chron.every((n) => /chron/i.test(n)) && (await focusedFk(page)) === 'src-q' && (await page.inputValue('#src-q')) === 'chron', chron.join(' | '));
  check('Sheet: while searching, each group counts its matches, the how-it-works lines step aside, and Clear shows', /^\d+ of \d+ match$/.test(await text(page, '.sheet-panel .sgrp .s-ct')) && !(await page.$('.sheet-panel .s-legend')) && (await page.isVisible('.sheet-panel [data-act="src-q-x"]')));
  // A switch tapped while searching keeps the search.
  const hit = await page.$eval('.sheet-panel .srow [data-act="src"]', (e) => [e.dataset.id, e.getAttribute('aria-checked')]);
  await tap(page, `.sheet-panel [data-fk="tg-${hit[0]}"]`);
  check('Sheet: a switch tapped while searching flips, and the search stays', (await page.getAttribute(`.sheet-panel [data-fk="tg-${hit[0]}"]`, 'aria-checked')) !== hit[1] && (await page.inputValue('#src-q')) === 'chron' && (await rowsShown()).join() === chron.join());
  await tap(page, `.sheet-panel [data-fk="tg-${hit[0]}"]`);
  await page.fill('#src-q', 'chronicle austin');
  check('Sheet: words match in any order', (await rowsShown()).join() === 'The Austin Chronicle editorial board', (await rowsShown()).join(' | '));
  await page.fill('#src-q', 'zzzz');
  await page.waitForTimeout(900);
  const h1 = await page.evaluate(() => document.querySelector('.sheet-panel').getBoundingClientRect().height);
  check('Sheet: no match says so plainly, with Add a source right under it, and a screen reader hears it', (await text(page, '.sheet-panel .s-none')) === 'No sources match “zzzz”.' && !(await page.$('.sheet-panel .sgrp')) && (await page.isVisible('.sheet-panel .s-add [data-fk="src-add"]'))
    && (await text(page, '#sr-live')) === 'No sources match.', `${await text(page, '.sheet-panel .s-none')} / ${await text(page, '#sr-live')}`);
  check('Sheet: and it keeps its height as matches come and go', Math.abs(h1 - h0) < 2, `${h0} vs ${h1}`);
  await tap(page, '.sheet-panel [data-act="src-q-x"]');
  check('Sheet: Clear empties the box, brings the whole list and its lines back, and leaves you in the box', (await page.inputValue('#src-q')) === '' && (await rowsShown()).length === all.length && !!(await page.$('.sheet-panel .s-legend')) && (await focusedFk(page)) === 'src-q' && !(await page.isVisible('.sheet-panel [data-act="src-q-x"]')));
  // The box stays in view as the list scrolls under it.
  await page.evaluate(() => { const bd = document.querySelector('.sheet-panel .sheet-bd'); bd.scrollTop = bd.scrollHeight; });
  await page.waitForTimeout(100);
  const stuck = await page.evaluate(() => { const bd = document.querySelector('.sheet-panel .sheet-bd').getBoundingClientRect(); const f = document.querySelector('.sheet-panel .s-find').getBoundingClientRect(); return f.top >= bd.top - 1 && f.bottom <= bd.top + 90; });
  check('Sheet: scrolled to the end, the search box is still at the top', stuck);
  // Typing from down there brings the first match up under the box.
  await page.locator('#src-q').tap();
  await page.locator('#src-q').pressSequentially('chron', { delay: 20 });
  await page.waitForTimeout(100);
  const under = await page.evaluate(() => { const f = document.querySelector('.sheet-panel .s-find').getBoundingClientRect(); const r = document.querySelector('.sheet-panel .srow').getBoundingClientRect(); return r.top >= f.bottom - 1 && r.top < f.bottom + 120; });
  check('Sheet: typing after a scroll puts the first match right under the box', under);
  // Enter (the phone's Search key) drops the keyboard and keeps the matches; Escape in the box clears it first.
  await page.keyboard.press('Enter');
  check('Sheet: Enter leaves the box and keeps the matches', (await focusedFk(page)) !== 'src-q' && (await rowsShown()).join() === chron.join(), await focusedFk(page));
  await page.locator('#src-q').focus();
  await page.keyboard.press('Escape');
  check('Sheet: Escape in the box clears it and keeps the sheet open', (await page.inputValue('#src-q')) === '' && !!(await page.$('.sheet-panel #src-q')) && (await rowsShown()).length === all.length);
  await page.keyboard.press('Escape');
  await settle(page);
  check('Sheet: Escape again closes it, focus back on the line', !(await page.$('.sheet-panel')) && (await focusedFk(page)) === 'cov-src', await focusedFk(page));
  // Opened again, the search starts empty.
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.fill('#src-q', 'chron');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  await tap(page, '#setup [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel #src-q');
  check('Sheet: opened again, the search starts empty', (await page.inputValue('#src-q')) === '' && (await rowsShown()).length === all.length);
  await shot(page, '35-sources-sheet');
  await noSideScroll(page, 'Sheet');
  await page.keyboard.press('Escape');
  await settle(page);
  // From the ballot's Edit sheet: a group picked in the sources sheet, then Done, is on in the Edit sheet too.
  await tap(page, SETUP);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await edit(page);
  check('Sheet: the Edit sheet says the same one line, with no See all sources chip', (await text(page, '.sheet-panel.picks .su-src')) === ONE_LINE && !(await page.$('.sheet-panel.picks .all-src')));
  await tap(page, '.sheet-panel.picks [data-fk="cov-src"]');
  await page.waitForSelector('.sheet-panel:not(.picks) .s-chips');
  if (await page.$('.sheet-panel [data-fk="s-chip-conservative"]')) {
    await tap(page, '.sheet-panel [data-fk="s-chip-conservative"]');
    await tap(page, '.sheet-panel [data-fk="sheet-x"]');
    await settle(page);
    check('Sheet: a group picked there is on in the Edit sheet once you’re back', !!(await page.$('.sheet-panel.picks')) && (await page.getAttribute('.sheet-panel.picks [data-act="chip"][data-k="conservative"]', 'aria-pressed')) === 'true' && (await focusedFk(page)) === 'cov-src', await focusedFk(page));
  } else check('Sheet: Austin has a Conservative groups chip', false);
  noErrors(page, 'Sheet');
  await ctx.close();
}

/* ---------- the dates, ID and what-ifs search (Oct 28) ----------
   Kevin: "since we're adding search to the sources list, can we add it to the gotchas section too? ... I don't
   care about search approach, just don't want folks to not find what they're looking for because of some small
   mismatch". The same matcher as the sources sheet (model/search.ts). */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '32801');
  await tap(page, '[data-fk="whatif"]');
  await page.waitForSelector('#plan #wi-q');
  const asked = () => page.$$eval('#plan .wi-found .wi-rq', (els) => els.map((e) => e.textContent.trim()));
  const qs0 = await page.$$eval('#plan .wi-q', (els) => els.length);
  check('What-ifs search: a box leads the panel, empty, its Clear hidden, the questions as always', (await page.inputValue('#wi-q')) === '' && !(await page.isVisible('#plan [data-act="wi-q-x"]')) && qs0 > 10 && (await page.getAttribute('#wi-q', 'placeholder')) === 'Search: lost ballot, ID, moved…', String(qs0));
  await page.locator('#wi-q').tap();
  await page.locator('#wi-q').pressSequentially('absentee', { delay: 20 });
  await page.waitForTimeout(100);
  const ab = await asked();
  check('What-ifs search: an everyday word finds the data’s word, as you type: "absentee" finds the mail-ballot answers, open', ab.includes('My mail ballot never came, or I lost it.') && !ab.includes('I’m in line when polls close.') && (await focusedFk(page)) === 'wi-q' && (await page.isVisible('#plan [data-act="wi-q-x"]')) && !(await page.$('#plan .wi-q')), ab.join(' | '));
  await page.fill('#wi-q', 'provisonal');
  check('What-ifs search: a typo still finds it: "provisonal"', (await asked()).some((q) => /provisional ballot\?$/.test(q)), (await asked()).join(' | '));
  await page.fill('#wi-q', 'my ballot never came');
  check('What-ifs search: a whole question in your own words finds its answer', (await asked()).join(' | ') === 'My mail ballot never came, or I lost it.', (await asked()).join(' | '));
  // A "More" inside the results opens its full answer, and the search stays.
  await tap(page, '#plan .wi-found [data-k="wim-no_mail_ballot_or_lost"]');
  check('What-ifs search: More in a result opens its full answer, the search kept', !!(await page.$('#plan .wi-found .wi-full')) && (await page.inputValue('#wi-q')) === 'my ballot never came');
  await page.fill('#wi-q', 'felony');
  await page.waitForTimeout(900);
  check('What-ifs search: no match says so plainly and names the election office, its phone a link, and a screen reader hears it', /^No answers match “felony”\. Contact your election office: Orange County Supervisor of Elections · 407-836-2070\.$/.test(await text(page, '#plan .wi-none')) && !!(await page.$('#plan .wi-none a[href^="tel:"]')) && (await text(page, '#sr-live')) === 'No answers match.', `${await text(page, '#plan .wi-none')} / ${await text(page, '#sr-live')}`);
  await tap(page, '#plan [data-act="wi-q-x"]');
  check('What-ifs search: Clear brings every question back, the box empty, you still in it', (await page.inputValue('#wi-q')) === '' && (await page.$$eval('#plan .wi-q', (els) => els.length)) === qs0 && (await focusedFk(page)) === 'wi-q' && !(await page.isVisible('#plan [data-act="wi-q-x"]')));
  await page.fill('#wi-q', 'moved');
  await page.locator('#wi-q').focus();
  await page.keyboard.press('Escape');
  check('What-ifs search: Escape in the box clears it', (await page.inputValue('#wi-q')) === '' && (await page.$$eval('#plan .wi-q', (els) => els.length)) === qs0);
  await page.fill('#wi-q', 'moved');
  await page.keyboard.press('Enter');
  check('What-ifs search: Enter leaves the box and keeps the answers', (await focusedFk(page)) !== 'wi-q' && (await asked()).length > 0);
  await tap(page, '[data-fk="whatif"]');
  await tap(page, '[data-fk="whatif"]');
  await page.waitForSelector('#plan #wi-q');
  check('What-ifs search: closed and opened again, it starts empty', (await page.inputValue('#wi-q')) === '' && (await page.$$eval('#plan .wi-q', (els) => els.length)) === qs0);
  await shot(page, '36-whatifs-search');
  await noSideScroll(page, 'What-ifs search');
  noErrors(page, 'What-ifs search');
  await ctx.close();
}

/* ---------- visit counts (Oct 28, src/stats.ts) ----------
   Off Vercel's hosts the page loads no script and counts nothing. Here a stubbed window.va (the package's
   own queue, which track() hands every event) stands in, so the checks see exactly what the page would
   queue: a ballot shown sends its state and how, each screen a view, a save link "made"; never the ZIP. */
{
  const { ctx, page } = await newPage();
  await page.addInitScript(() => { window.__va = []; window.va = (...a) => { window.__va.push(JSON.parse(JSON.stringify(a))); }; });
  const asked = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/_vercel/insights/')) asked.push(r.url()); });
  await openZip(page, '78704');
  await throughSetup(page);
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await tap(page, '[data-act="save-open"]');
  await page.waitForSelector('.save-url');
  await page.goBack();
  await page.waitForSelector('#plan');
  await page.waitForTimeout(300);
  const va = await page.evaluate(() => window.__va);
  const events = va.filter((a) => a[0] === 'event').map((a) => a[1]);
  const ballots = events.filter((e) => e.name === 'ballot');
  check('Visit counts: a ballot shown queues one ballot event, with only its state and how', ballots.length === 1 && Object.keys(ballots[0].data).sort().join() === 'how,state' && ballots[0].data.state === 'TX' && ballots[0].data.how === 'zip', JSON.stringify(ballots));
  const screens = events.filter((e) => e.name === 'view').map((e) => e.data.name).join(' > ');
  check('Visit counts: each screen shown queues a view, Back included', screens === 'start > ballot > plan > ballot', screens);
  check('Visit counts: making a save link queues share made, never the link', events.filter((e) => e.name === 'share').map((e) => JSON.stringify(e.data)).join() === '{"act":"made"}');
  check('Visit counts: no event carries the ZIP, five digits in a row or an at sign, only a name and its data', !/\d{5}|@/.test(JSON.stringify(events)) && events.every((e) => Object.keys(e).join() === 'name,data')
    && va.every((a) => a[0] === 'event' || a[0] === 'beforeSend'), JSON.stringify(va));
  const vercelBase = /(^|\.)(vercel\.app|kevinhg\.com)$/.test(new URL(BASE).hostname);
  check('Visit counts: Vercel’s script is asked for only on Vercel’s hosts', vercelBase ? asked.length > 0 : asked.length === 0 && !(await page.$('script[src*="_vercel/insights"]')), asked.join());
  noErrors(page, 'Visit counts');
  // A ballot that won't load (a save link pasted into this tab, its state's file down) leaves you on the first
  // page, and that screen counts like any other (app.ts loadBallot). After noErrors: the 503 logs an error.
  await page.route('**/data/state-CO.json', (route) => route.fulfill({ status: 503, body: 'down' }));
  await page.evaluate(() => { location.hash = '#v1~CO~denver-co~-'; });
  await page.waitForSelector('[data-act="retry"]', { timeout: 15000 });
  const failedViews = (await page.evaluate(() => window.__va)).filter((a) => a[0] === 'event' && a[1].name === 'view').map((a) => a[1].data.name).join(' > ');
  check('Visit counts: a ballot that won’t load counts the first page it leaves you on', failedViews === 'start > ballot > plan > ballot > start', failedViews);
  await ctx.close();
}
/* The whole path, served as vote.kevinhg.com: Playwright answers every request to that host from the server
   under test (nothing reaches the real site), and a stand-in for Vercel's script records what the package
   hands it. So this runs the host check, the idle load, inject() with our beforeSend, the events that
   waited for the script (a returning ballot and a save link both open during boot), and the referrer the
   script would send (__vaSent, built as Vercel's script builds it). */
{
  const HOST = 'https://vote.kevinhg.com';
  const FAKE = `(() => {
    const q = window.vaq || [];
    let before = null;
    window.__vaSeen = [];
    window.__vaSent = [];
    window.__vaSdk = document.currentScript ? document.currentScript.dataset.sdkn : '';
    /* What Vercel's script sends, built the way it does (va.vercel-scripts.com/v1/script.js, Oct 28): beforeSend
       first, then document.referrer read as it sends, kept whole as r whenever it isn't this host. */
    const send = (type, p) => {
      const e = before ? before({ type, url: location.href, payload: p }) : { url: location.href };
      if (!e) return;
      const ref = document.referrer;
      window.__vaSent.push({ type, o: e.url, ...(ref.includes(location.host) ? {} : { r: ref }), ...(p ? { en: p.name, ed: p.data } : {}) });
    };
    window.va = (t, p) => {
      if (t === 'beforeSend') { before = p; return; }
      window.__vaSeen.push(JSON.parse(JSON.stringify([t, p])));
      if (t === 'event') send('event', p);
    };
    q.forEach(([t, p]) => window.va(t, p));
    send('pageview');
    window.__vaCut = (url) => (before ? before({ type: 'pageview', url }) : 'no beforeSend');
  })();`;
  const { ctx, page } = await newPage();
  await ctx.route('https://gabby.kevinhg.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: OWN }));
  await ctx.route(`${HOST}/**`, async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith('/_vercel/insights/')) return route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE });
    // A request still out when the block closes its context can't be answered then (CI, Oct 28: "Fetch response
    // has been disposed" ended the whole run after every check had passed).
    try {
      const r = await ctx.request.get(`${BASE}${u.pathname}${u.search}`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} });
      return await route.fulfill({ response: r });
    } catch { /* the context closed meanwhile */ }
  });
  page.on('console', (m) => { if (m.type() === 'error' && (m.location().url || '').startsWith(HOST)) page.errors.push(m.text()); });
  const seen = () => page.evaluate(() => window.__vaSeen || []);
  const ballotsOf = async () => (await seen()).filter(([t, e]) => t === 'event' && e.name === 'ballot').map(([, e]) => e.data);
  await page.goto(`${HOST}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await page.waitForFunction(() => !!window.__vaCut, null, { timeout: 15000 });
  check('Visit counts, on vote.kevinhg.com: once idle, the package adds Vercel’s script in production mode', !!(await page.$('script[src="/_vercel/insights/script.js"]')) && (await page.evaluate(() => [window.__vaSdk, window.vam].join())) === '@vercel/analytics,production', await page.evaluate(() => [window.__vaSdk, window.vam].join()));
  const cut = await page.evaluate(() => [window.__vaCut('https://vote.kevinhg.com/?try=aunt&today=2026-11-03#v1~TX~austin-tx~78704~x'), window.__vaCut('https://vote.kevinhg.com/78704'), window.__vaCut('https://vote.kevinhg.com/me@example.org')]);
  check('Visit counts, on vote.kevinhg.com: its beforeSend cuts the address to the path, and drops one with a ZIP or an at sign', JSON.stringify(cut) === '[{"type":"pageview","url":"https://vote.kevinhg.com/"},null,null]', JSON.stringify(cut));
  // Kevin's own count: with the quiet parts emptied, the page never changes with the ballot (loud.mjs).
  const door = await loud(page);
  await page.fill('#zip', '78704');
  await page.waitForSelector('.door-place');
  check('Kevin’s own count: the first page with a place found is, outside its quiet parts, the first page', onlyFoot(door) && (await loud(page)) === door, await loud(page));
  await throughSetup(page);
  await page.waitForFunction(() => (window.__vaSeen || []).some(([t, e]) => t === 'event' && e.name === 'ballot'), null, { timeout: 5000 }).catch(() => {});
  check('Kevin’s own count: loaded once idle, as the voting guide, asking for no words and no places on the ballot', JSON.stringify(await page.evaluate(() => window.__own && [window.__own.app, window.__own.private])) === '["vote","all"]');
  check('Kevin’s own count: a ZIP and the ballot are told as fixed words, with no ZIP, place or state', (await told(page)) === 'screen:  > step: Gave a ZIP > screen: The ballot > step: Saw their ballot', await told(page));
  const bare = await loud(page);
  check('Kevin’s own count: outside its quiet parts the ballot is only its foot', onlyFoot(bare), bare);
  await tap(page, '.ledger .row [data-act="row"]');
  await page.waitForSelector('.row.is-open');
  check('Kevin’s own count: a race opened is one step, never which', (await told(page)).endsWith(' > step: Saw their ballot > step: Opened a race') && (await loud(page)) === bare, `${await told(page)} ${await loud(page)}`);
  check('Visit counts, on vote.kevinhg.com: "Show my ballot" counts the ballot, how zip', JSON.stringify(await ballotsOf()) === '[{"state":"TX","how":"zip"}]', JSON.stringify(await ballotsOf()));
  await tap(page, '.foot [data-act="cheat"]');
  await tap(page, '[data-act="save-open"]');
  const link = (await page.inputValue('.save-url')).replace(/^https?:\/\/[^/]+/, HOST).replace('/#', `/?today=${TODAY}&from=link#`);
  // A reload reopens this device's ballot during boot, before the page is idle: the event waits for the script.
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForFunction(() => (window.__vaSeen || []).some(([t, e]) => t === 'event' && e.name === 'ballot'), null, { timeout: 15000 }).catch(() => {});
  check('Kevin’s own count: a saved ballot opened during boot is told once the script is there', (await told(page)) === 'screen: The ballot > step: Saw their ballot', await told(page));
  check('Visit counts, on vote.kevinhg.com: a returning ballot opened during boot is counted once, after the script loads', JSON.stringify(await ballotsOf()) === '[{"state":"TX","how":"returning"}]', JSON.stringify(await ballotsOf()));
  // A save link opened fresh: shared, and the link counted as opened, never its picks or its ZIP.
  await page.goto(link);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForFunction(() => (window.__vaSeen || []).some(([t, e]) => t === 'event' && e.name === 'share'), null, { timeout: 15000 }).catch(() => {});
  const all = await seen();
  check('Visit counts, on vote.kevinhg.com: a save link counts as shared and opened', JSON.stringify(await ballotsOf()) === '[{"state":"TX","how":"shared"}]' && all.filter(([, e]) => e.name === 'share').map(([, e]) => e.data.act).join() === 'opened', JSON.stringify(all));
  check('Visit counts, on vote.kevinhg.com: nothing handed to Vercel holds a ZIP, five digits in a row or an at sign', all.length > 0 && !/\d{5}|@/.test(JSON.stringify(all)) && /78704/.test(link), JSON.stringify(all));
  // Sent here by a link whose own address holds a ZIP (the linking site decides how much of it the browser passes
  // on, and Playwright passes it whole): Vercel's script reads document.referrer as it sends, after beforeSend, so
  // the page may only ever show it the origin (stats.ts startStats).
  await page.goto(`${HOST}/?today=${TODAY}`, { referer: 'https://referrer.example/search?zip=78704' });
  await page.waitForFunction(() => (window.__vaSent || []).some((x) => x.type === 'pageview'), null, { timeout: 15000 }).catch(() => {});
  const sent = await page.evaluate(() => window.__vaSent || []);
  const refRead = await page.evaluate(() => document.referrer);
  check('Visit counts, on vote.kevinhg.com: a referrer with a path and a query reaches Vercel as its origin only', sent.length > 0 && refRead === 'https://referrer.example'
    && sent.every((x) => !('r' in x) || x.r === 'https://referrer.example') && sent.some((x) => x.r === 'https://referrer.example'), JSON.stringify({ refRead, sent }));
  check('Visit counts, on vote.kevinhg.com: nothing sent after that referrer holds its ZIP', !JSON.stringify(sent).includes('78704') && sent.every((x) => !/\d{5}|@/.test(JSON.stringify(x))), JSON.stringify(sent));
  noErrors(page, 'Visit counts on vote.kevinhg.com');
  await ctx.close();
}

/* ---------- statewide-only, uncovered, shared ZIPs ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '99201');
  await noSideScroll(page, 'Spokane');
  // Kevin, Oct 25 ("this double button stack ... we shouldn't do that here or elsewhere"): one notice, the coverage
  // card under the masthead, with the one dark button; the sample ballot is a link in its sentence.
  check('Spokane: the card says your city’s races aren’t in, with Washington’s statewide races here', (await text(page, '#r-restore .cov-card.statewide-note .cov-lead')) === 'Your city’s races aren’t in the guide yet.' && /^Here now: Washington’s statewide races/.test(await text(page, '#r-restore .cov-card .cov-here')));
  check('Spokane: its one button is the one-tap request, the screen’s only dark button up top', (await page.$$eval('.statewide-note .row-btns > *', (els) => els.map((e) => e.textContent.trim()))).join('|') === 'Ask Kevin to add my city'
    && (await page.$$eval('#r-restore .mini.dark, .bhead .mini.dark', (els) => els.length)) === 1 && !(await page.$('.bhead .statewide-note')));
  check('Spokane: the sample ballot link is the state lookup, not one county\'s PDF', /^https:\/\/voter\.votewa\.gov\//.test((await page.getAttribute('.statewide-note .cov-sb a[href^="http"]', 'href')) || ''));
  check('Spokane: no city or county sections', !(await page.$('.sec[data-sec="city"], .sec[data-sec="county"]')));
  noErrors(page, 'Spokane');
  await ctx.close();
}
{
  // A fresh browser each time: a saved ballot would open instead of the ZIP box.
  const { ctx, page } = await newPage();
  await openZip(page, '02139');
  await page.waitForSelector('.notice');
  check('Uncovered: names Vote.gov', /Vote\.gov/.test(await text(page, '.notice')));
  check('Uncovered: the notice sits under the ZIP box, step 2 stays with no counts', !!(await page.$('.door .door-where .notice')) && !!(await page.$('#su-h')) && !(await page.$('.su-src')) && !(await page.$('.door-place')));
  await tap(page, SETUP);
  check('Uncovered: "Show my ballot" stays on the first page', !(await page.$('#plan')) && (await focusedFk(page)) === 'zip');
  // Kevin, Oct 25: say what they get (Vote.gov) and what they can ask for, with no "Ask Kevin" (the sheet names him).
  check('Uncovered: what they get and one action, "Ask for my city"', /^We don’t cover Massachusetts yet\. Vote\.gov has official info for every state\. Ask for my city$/.test(await text(page, '.notice')) && (await page.getAttribute('.notice [data-ask-kevin]', 'data-kind')) === 'city' && !/Ask Kevin/.test(await text(page, '.notice')), await text(page, '.notice'));
  // Ask for my city opens Request a city on the first page, before there is any ballot, with the ZIP from the box.
  const posts = await catchForm(page);
  await tap(page, '.notice [data-ask-kevin]');
  await page.waitForSelector('.sheet-panel.shelf[data-kind="city"]');
  check('Uncovered: Ask for my city opens Request a city with the ZIP from the box', (await text(page, '.sheet-panel.shelf #sh-h')) === 'Request a city' && (await page.inputValue('#rf-zip')) === '02139' && !!(await page.$('#app[inert]')));
  await page.fill('#rf-city', 'Cambridge');
  await tap(page, SEND);
  await page.waitForSelector('.rp-sent');
  const p0 = posts.list[0];
  check('Uncovered: the request goes in with the ZIP and "Please add Cambridge"', posts.list.length === 1 && FORM_IDS.every((k) => p0.has(k)) && p0.get('entry.628621310') === '02139' && /^Please add Cambridge\n\nSent along:\nPage: First page\n/.test(p0.get('entry.780704302')) && p0.get('entry.90887649') === 'Please add my city', p0 ? p0.toString() : 'no post');
  await tap(page, '[data-fk="report-done"]');
  await settle(page);
  check('Uncovered: Done closes it, back on the first page at Ask for my city', !(await page.$('.sheet-panel.shelf')) && (await focusedFk(page)) === 'ask-kevin', await focusedFk(page));
  noErrors(page, 'Uncovered');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await openZip(page, '80247');
  await page.waitForSelector('[data-act="choose-place"]');
  check('80247: asks which place, with "I’m not sure"', (await page.$$('[data-act="choose-place"]')).length === 3 && /I’m not sure/.test(await text(page, '.choose')));
  check('80247: offers the address lookup to pick', !!(await page.$('.choose [data-act="addr-open"]')));
  check('80247: the place question sits under the ZIP box, step 2 beside it with no counts yet', !!(await page.$('.door .door-where .choose')) && !!(await page.$('#su-h')) && !(await page.$('.su-src')));
  await tap(page, SETUP);
  check('80247: "Show my ballot" before a pick goes to the first place to pick', (await focusedFk(page)) === 'cp-aurora-co' && !(await page.$('#plan')), await focusedFk(page));
  await tap(page, '[data-act="choose-place"][data-ids="aurora-co"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('80247: the place picked shows under the ZIP box, with Change, and step 2 counts it', (await text(page, '.door-place span')) === 'Aurora, Colorado · 80247' && !!(await page.$('.door-place [data-act="rechoose"]')) && !!(await page.$('.su-src')), await text(page, '.door-place'));
  await tap(page, '.door-place [data-act="rechoose"]');
  check('80247: Change asks again', (await page.$$('[data-act="choose-place"]')).length === 3 && !(await page.$('.door-place')) && (await focusedFk(page)) === 'cp-aurora-co');
  await tap(page, '[data-act="choose-place"][data-ids="aurora-co+denver-co"]');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  check('80247 not sure: the place line names both', (await text(page, '.door-place span')) === 'Aurora or Denver, Colorado · 80247', await text(page, '.door-place span'));
  await throughSetup(page);
  check('80247 not sure: both places, items marked "Only in"', /Aurora or Denver/.test(await text(page, '.place')) && (await page.$$('.tag')).length > 10);
  await noSideScroll(page, '80247 not sure');
  noErrors(page, '80247');
  await ctx.close();
}

/* ---------- DC 20001, not sure which ward: the city up top, the wards under it ---------- */
{
  const { ctx, page } = await newPage();
  await openZip(page, '20001');
  await page.waitForSelector('[data-act="choose-place"]');
  check('20001: asks which ward, not which city', /covers \d+ wards\. Pick yours/.test(await text(page, '.choose')));
  await tap(page, '[data-act="choose-place"][data-fk="cp-unsure"]');
  await throughSetup(page);
  check('20001 not sure: the headline is "Washington, DC" with the wards under it', (await text(page, '.place')) === 'Washington, DC' && /^Ward \d+(, \d+)* or \d+$/.test(await text(page, '.where-note')), `${await text(page, '.place')} | ${await text(page, '.where-note')}`);
  noErrors(page, '20001');
  await ctx.close();
}

/* ---------- Houston 77002: numbered seats every voter sees are not a question ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '77002');
  await noSideScroll(page, 'Houston');
  check('Houston: Klein ISD positions are not a district question', !(await page.$('.row[data-q*="Klein ISD"]')));
  if (await page.$('#sec-school .unopp .disc[aria-expanded="false"]')) await tap(page, '#sec-school .unopp .disc');
  check('Houston: other school districts’ races fold into one line', /Other school districts that touch Houston/.test(await text(page, '#sec-school .grp.oth')));
  if (await page.$('#sec-school .grp.oth [data-act="grp"][aria-expanded="false"]')) await tap(page, '#sec-school .grp.oth [data-act="grp"]');
  check('Houston: both Klein ISD positions are on the ballot', !!(await page.$('#i-tx-kleinisd-trustee-1')) && !!(await page.$('#i-tx-kleinisd-trustee-2')));
  await openRow(page, 'tx-kleinisd-trustee-1');
  check('Houston: a "May apply" race can hide every seat that shares its scope', !!(await page.$('#i-tx-kleinisd-trustee-1 [data-act="notmine"][data-all="1"]')));
  await tap(page, '#i-tx-kleinisd-trustee-1 [data-act="notmine"][data-all="1"]');
  check('Houston: both Klein ISD seats leave the ballot for "Not on your ballot"', !(await page.$('#i-tx-kleinisd-trustee-1')) && !(await page.$('#i-tx-kleinisd-trustee-2')) && /Klein ISD Trustee/.test(await text(page, '#off .disc')), await text(page, '#off .disc'));
  await tap(page, '[data-act="cheat"]');
  await tap(page, '[data-act="save-open"]');
  const link = await page.inputValue('.save-url');
  check('Houston: "Not on my ballot" travels in the save link', link.split('~').length === 10, `${link.split('~').length} fields`);
  const fresh = await newPage();
  await fresh.page.goto(linkHere(link));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  check('Houston link: those races come back in "Not on your ballot"', !(await fresh.page.$('#i-tx-kleinisd-trustee-1')) && /Klein ISD Trustee/.test(await text(fresh.page, '#off .disc')), await text(fresh.page, '#off .disc'));
  await fresh.ctx.close();
  noErrors(page, 'Houston');
  await ctx.close();
}

/* ---------- the newest places' labels (audit, Oct 29) ----------
   All of Orange County is in Board of Equalization District 4, so it's on every Dana Point ballot, never a maybe.
   Columbia's mayor stays a maybe in the app (ZIP 38401 reaches outside city limits), and its page says why. */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '92629');
  const boe = await text(page, '#i-ca-boe-4');
  check('Dana Point: BOE District 4 is on the ballot, not "Maybe on your ballot"', !!boe && !/Maybe on your ballot/.test(boe), boe.slice(0, 120));
  check('Dana Point: U.S. House and State Senate ask which district (precinct 41818 is CD-49 and SD-38)', !!(await page.$('[data-q*="U.S. Representative"]')) && !!(await page.$('[data-q*="State Senator"]')));
  noErrors(page, 'Dana Point');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await openBallot(page, '38401');
  const mayor = await text(page, '#i-columbia-tn-mayor');
  check('Columbia: the mayor\'s race is still a maybe in the app (38401 reaches past city limits)', /Maybe on your ballot/.test(mayor), mayor.slice(0, 120));
  await page.goto(`${BASE}/columbia-tn`);
  const pg = await text(page, 'body');
  check('Columbia page: the city\'s own races say "Only inside city limits", never "Only in parts of Columbia"', /Only inside city limits/.test(pg) && !/Only in parts of Columbia/.test(pg));
  noErrors(page, 'Columbia');
  await ctx.close();
}

/* ---------- ranked choice: Portland 97214, City Council District 3 (3 winners, rank up to 6) ---------- */
const panelNames = (page, card) => page.$$eval(`${card} .rank-row .rank-nm`, (els) => els.map((e) => e.textContent.replace(/^\s*\d+(st|nd|rd|th):\s*/, '').trim()));
{
  const { ctx, page } = await newPage();
  await openBallot(page, '97214');
  await noSideScroll(page, 'Portland');
  await edit(page);
  await tap(page, '.sheet-panel [data-act="sheet"][data-s="sources"]');
  await page.waitForSelector('.sheet-panel .sgrp');
  const pw = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.sheet-panel .srow')].find((r) => r.querySelector('.pw-note'));
    if (!row) return null;
    const a = row.querySelector('.pw-note [data-act="shelf"][data-kind="report"]');
    return { name: row.querySelector('.s-n').textContent.trim(), note: row.querySelector('.pw-note').textContent.replace(/\s+/g, ' ').trim(), what: a ? a.dataset.what : '', fk: a ? a.dataset.fk : '' };
  });
  check('Portland: a paywalled paper in See all sources carries the note, with "Send it to us" naming it', !!pw && PW_NOTE_RE.test(pw.note) && pw.what.includes(pw.name), pw ? `${pw.name}: ${pw.note}` : 'no paywalled source on this ballot');
  if (pw) {
    // It opens the report sheet over all sources, asking for the picks, and Cancel goes back there.
    await tap(page, `.sheet-panel [data-fk="${pw.fk}"]`);
    await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
    check('Portland: Send it to us opens Report a problem, naming the paper and asking for its picks', (await alongOf(page)).some((l) => l.startsWith(`About: ${pw.name}: picks [`)) && (await text(page, '.sheet-panel.shelf .rp-intro')) === 'Have a login? Send Kevin their picks.' && (await text(page, 'label[for="rf-wrong"]')) === 'Their picks, or a link to a PDF', (await alongOf(page)).join(' | '));
    await tap(page, '.sheet-panel.shelf [data-fk="sheet-x"]');
    await page.waitForSelector('.sheet-panel .sgrp');
    check('Portland: Cancel goes back to all sources, at Send it to us', !(await page.$('.sheet-panel.shelf')) && (await focusedFk(page)) === pw.fk, await focusedFk(page));
  }
  await tap(page, '[data-act="sheet-close"][data-fk="sheet-x"]');
  await tap(page, '[data-act="sheet-close"][data-fk="sheet-x"]');
  const key = await page.evaluate(() => [...document.querySelectorAll('.row[data-q]')].map((r) => r.dataset.q).find((k) => /Portland City Council/.test(k)));
  check('Portland: asks which council district', !!key);
  await openRow(page, `q:${key}`);
  await tap(page, `.row[data-q="${key}"] [data-act="district"][data-v="portland-council-3"]`);
  const card = '#i-portland-council-3';
  check('Portland: District 3 race shows, District 4 hides', !!(await page.$(card)) && !(await page.$('#i-portland-council-4')));
  await openRow(page, 'portland-council-3');
  const head = await text(page, `${card} .rcv`);
  check('Portland: header says rank up to 6, three people win', head.includes('Ranked choice: rank up to 6.') && head.includes('Three people win.'), head.slice(0, 90));
  check('Portland: header links the official count rules', ((await page.getAttribute(`${card} .rcv a`, 'href')) || '').includes('multco.us'));
  check('Portland: no "mark up to" wording on a ranked race', !/mark up to/i.test(await text(page, card)));
  check('Portland: no em dashes in the ranked race', !/—/.test(await text(page, card)));
  // The Oregonian's ranked District 3 pick is in since Oct 25 (read in full on the 21st; written by hand), so the
  // race shows it rather than a paywall note.
  check('Portland: the race shows the Oregonian\u2019s ranked pick, no paywall note', /Oregonian/.test(await text(page, card)) && !(await page.$(`${card} .pw-note`)), (await text(page, card)).slice(0, 120));
  // The Oregonian's Measure 26-267 pick is in since Nov 2 (its editorial was read in full on Oct 21), so that row
  // shows the pick and no paywall note.
  await openRow(page, 'portland-26-267');
  const mcard = '#i-portland-26-267';
  check('Portland: the measure shows the Oregonian’s pick, no paywall note', /Oregonian/.test(await text(page, mcard)) && !(await page.$(`${mcard} .pw-note`)), (await text(page, mcard)).slice(0, 120));
  // Paywalled papers (Kevin, Oct 19): where the Oregonian's pick was only seen secondhand (the U.S. Senate race
  // still is), the row says once why, with a link that opens the report form naming the paper and the race.
  await openRow(page, 'or-us-senate');
  const scard = '#i-or-us-senate';
  const pwRow = await page.evaluate((c) => { const n = document.querySelector(`${c} .pw-note`); return n ? { n: document.querySelectorAll(`${c} .pw-note`).length, note: n.textContent.replace(/\s+/g, ' ').trim(), what: (n.querySelector('[data-act="shelf"][data-kind="report"]') || { dataset: {} }).dataset.what || '' } : null; }, scard);
  check('Portland: the Senate race notes the paywalled Oregonian once, with Send it to us naming the paper and the race', !!pwRow && pwRow.n === 1 && /Oregonian/.test(pwRow.note) && PW_NOTE_RE.test(pwRow.note) && /Oregonian.*: picks on .*Senat/.test(pwRow.what), pwRow ? `${pwRow.note} | ${pwRow.what}` : 'no note');
  await openRow(page, 'portland-council-3');
  await tap(page, `${card} [data-act="rank"][data-v="Steve Novick"]`);
  await tap(page, `${card} [data-act="rank"][data-v="Tiffany Koyama Lane"]`);
  const nextLabel = await text(page, `${card} [data-act="rank"][data-v="Kellie Torres"]`);
  check('Portland: an unranked candidate offers the next rank', nextLabel === 'Rank Torres 3rd', nextLabel);
  await tap(page, `${card} [data-act="rank"][data-v="Kellie Torres"]`);
  let order = await panelNames(page, card);
  check('Portland: three taps rank three candidates in order', order.join('|') === 'Steve Novick|Tiffany Koyama Lane|Kellie Torres', order.join(' | '));
  check('Portland: a ranked candidate shows their rank', (await text(page, `${card} [data-act="rank"][data-v="Tiffany Koyama Lane"]`)).startsWith('Your 2nd: Koyama Lane'));
  check('Portland: the row stays open while ranking', !!(await page.$(`${card}.is-open[data-undecided]`)));
  await shot(page, '05-portland-ranking');
  await tap(page, `${card} [data-act="rank"][data-v="Tiffany Koyama Lane"]`);
  order = await panelNames(page, card);
  check('Portland: removing the 2nd renumbers the rest', order.join('|') === 'Steve Novick|Kellie Torres', order.join(' | '));
  await tap(page, `${card} [data-act="rank"][data-v="Angelita Morillo"]`);
  await page.focus(`${card} [data-act="rup"][data-v="Angelita Morillo"]`);
  await page.waitForTimeout(700); // the tap handler ignores a click right after a touch tap
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  order = await panelNames(page, card);
  const focused = await page.evaluate(() => { const a = document.activeElement; return a && a.dataset ? `${a.dataset.act}:${a.dataset.v}` : ''; });
  check('Portland: Move up works from the keyboard', order.join('|') === 'Steve Novick|Angelita Morillo|Kellie Torres', order.join(' | '));
  check('Portland: focus follows the moved row', focused === 'rup:Angelita Morillo', focused);
  await tap(page, `${card} [data-act="rup"][data-v="Angelita Morillo"]`);
  order = await panelNames(page, card);
  check('Portland: Move up to 1st', order.join('|') === 'Angelita Morillo|Steve Novick|Kellie Torres', order.join(' | '));
  const tiny = await small44(page, `${card} .rank-panel`);
  check('Portland: ranking controls are at least 44px', tiny.length === 0, tiny.join(', '));
  await tap(page, `${card} [data-act="note"]`);
  await page.fill('textarea[data-note="portland-council-3"]', 'Check the OPB explainer');
  await page.locator('textarea[data-note="portland-council-3"]').blur();
  await page.waitForTimeout(300);
  await tap(page, `${card} [data-act="rdone"]`);
  check('Portland: Done ranking finishes the city section, which folds to one band naming the pick', !!(await page.$('#sec-city.folded')) && /1\. Morillo \+2/.test(await text(page, '#sec-city .sec-sub')), await text(page, '#sec-city .sec-sub'));
  await unfold(page, 'city');
  check('Portland: opened again, the row shows the 1st choice in gold', !(await page.$(`${card}.is-open`)) && (await text(page, `${card} .vd .m`)).endsWith('1. Morillo +2'), await text(page, `${card} .vd .m`));
  await edit(page);
  for (const k of ['progressive', 'conservative']) if (await page.$(`.sheet-panel [data-act="chip"][data-k="${k}"][aria-pressed="false"]`)) await tap(page, `.sheet-panel [data-act="chip"][data-k="${k}"]`);
  await tap(page, '.sheet-panel [data-act="setup-fill"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  check('Portland: "use their picks" never fills a ranked race', !!(await page.$('#i-multnomah-chair[data-undecided]')));
  await tap(page, '[data-act="cheat"]');
  const cs = await page.$$eval('#cheat tr[data-cs="portland-council-3"] .cs-ranks li', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  check('Portland: cheat sheet shows the ranks in order', cs.join('|') === '1st Angelita Morillo|2nd Steve Novick|3rd Kellie Torres', cs.join(' | '));
  check('Portland: cheat sheet notes the rank limit and keeps the note', /Ranked choice: rank up to 6/.test(await text(page, '#cheat tr[data-cs="portland-council-3"]')) && /Check the OPB explainer/.test(await text(page, '#cheat')));
  await page.emulateMedia({ media: 'print' });
  check('Portland: print lists the ranks too', (await page.$$('#r-print tr[data-cs="portland-council-3"] .cs-ranks li')).length === 3);
  await page.emulateMedia({ media: 'screen' });
  await tap(page, '[data-act="save-open"]');
  const url = await page.inputValue('.save-url');
  check('Portland: save link is v2 when it holds a ranking', /#v2~OR~portland-or~97214~/.test(url) && url.length < 2000, `${url.length} chars`);
  check('Portland: no all caps', (await upperCased(page)).length === 0);
  noErrors(page, 'Portland');
  const fresh = await newPage();
  await fresh.page.goto(linkHere(url));
  await fresh.page.waitForSelector('#plan', { timeout: 15000 });
  await fresh.page.waitForTimeout(300);
  await unfold(fresh.page, 'city');
  await openRow(fresh.page, 'portland-council-3');
  order = await panelNames(fresh.page, card);
  check('Portland link: the ranking comes back in order', order.join('|') === 'Angelita Morillo|Steve Novick|Kellie Torres', order.join(' | '));
  await tap(fresh.page, '[data-act="cheat"]');
  check('Portland link: the note comes back', /Check the OPB explainer/.test(await text(fresh.page, '#cheat')));
  noErrors(fresh.page, 'Portland link');
  await fresh.ctx.close();
  // "Change" on a cheat-sheet line goes back to that row, opened, even inside a folded section.
  await tap(page, '#cheat tr[data-cs="portland-council-3"]');
  check('Portland: Change on the cheat sheet reopens that row on the ballot', !!(await page.$('#i-portland-council-3.is-open')) && !(await page.$('#cheat')));
  await ctx.close();
}

/* ---------- ranked choice: DC Ward 1 (20010), four candidates, rank up to 5 ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '20010');
  await noSideScroll(page, 'DC Ward 1');
  const card = '#i-dc-ward-1-council';
  await openRow(page, 'dc-ward-1-council');
  const head = await text(page, `${card} .rcv`);
  check('DC Ward 1: header says rank up to 5, one person wins', head.includes('Ranked choice: rank up to 5.') && head.includes('One person wins.'), head.slice(0, 80));
  check('DC Ward 1: says the ballot adds a write-in line', /write-in/.test(await text(page, `${card} .rank-empty`)));
  const names = await page.$$eval(`${card} [data-act="rank"]`, (els) => els.map((e) => e.dataset.v));
  check('DC Ward 1: four candidates to rank', names.length === 4, names.join(', '));
  for (const nm of names) await tap(page, `${card} [data-act="rank"][data-v="${nm}"]`);
  check('DC Ward 1: all four ranked in tap order', (await panelNames(page, card)).join('|') === names.join('|'));
  check('DC Ward 1: a full ranking stays open to reorder', /All 4 ranked\./.test(await text(page, `${card} .rank-panel`)) && !!(await page.$(`${card} [data-act="rdone"]`)));
  await tap(page, `${card} [data-act="rdone"]`);
  await openRow(page, 'dc-council-at-large');
  const al = await text(page, '#i-dc-council-at-large .rcv');
  check('DC at-large: ranked, two win, your ballot counts once', al.includes('rank up to 5.') && al.includes('Two people win.') && al.includes('Your ballot counts once'), al.slice(0, 120));
  await openRow(page, 'dc-council-chair');
  check('DC Ward 1: council chair stays pick-one', !(await page.$('#i-dc-council-chair .rcv')) && !!(await page.$('#i-dc-council-chair [data-act="pick"]')));
  noErrors(page, 'DC Ward 1');
  await ctx.close();
}

/* ---------- an old v1 link, saved from the live guide before ranked choice ---------- */
{
  const OLD = '#v1~DC~dc-ward-1~20010~l0g49h8j.it941rdf.3z3i9P.ik2ysP.1rq6ag1n~~l0g49T2xkIGxpbmsgbm90ZQ~';
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${TODAY}${OLD}`);
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(300);
  check('Old v1 link: brings back 3 picks, with the shared-link banner', /This link brought 3 picks/.test(await text(page, '#r-restore')), await text(page, '#r-restore'));
  check('Old v1 link: Ward 1 pick comes back as the 1st choice', (await text(page, '#i-dc-ward-1-council .vd .m')).endsWith('1. Raj'), await text(page, '#i-dc-ward-1-council .vd .m'));
  check('Old v1 link: Mayor pick comes back as the 1st choice', (await text(page, '#i-dc-mayor .vd .m')).endsWith('1. Hamilton'), await text(page, '#i-dc-mayor .vd .m'));
  check('Old v1 link: Chair restores as before', (await text(page, '#i-dc-council-chair .vd .m')).endsWith('Mendelson'), await text(page, '#i-dc-council-chair .vd .m'));
  check('Old v1 link: at-large seat marks reopen the race to rank', !!(await page.$('#i-dc-council-at-large[data-undecided]')));
  await tap(page, '[data-act="cheat"]');
  check('Old v1 link: the note comes back', /Old link note/.test(await text(page, '#cheat')));
  await tap(page, '[data-act="view"][data-v="ballot"]');
  await tap(page, '[data-act="shared-fresh"]');
  check('Shared link: "Start fresh" clears the shared picks', /^0 of/.test(await text(page, '.bar-txt')) && !(await page.$('[data-act="shared-fresh"]')), await text(page, '.bar-txt'));
  noErrors(page, 'Old v1 link');
  await ctx.close();
}

/* ---------- judges, Full details, Help your friends vote ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80226');
  const jId = await page.evaluate(() => document.querySelector('#sec-judicial .row[data-item]').dataset.item);
  await openRow(page, jId);
  check('Lakewood: a judge row offers Keep and Remove', !!(await page.$(`#i-${jId} [data-act="pick"][data-v="YES"]`)) && /Keep/.test(await text(page, `#i-${jId} .duo`)));
  await tap(page, `#i-${jId} [data-act="pick"][data-v="YES"]`);
  check('Lakewood: keeping a judge reads "Keep" in the row', (await text(page, `#i-${jId} .vd .m`)).endsWith('Keep'));
  const rId = await page.evaluate(() => document.querySelector('#sec-federal .row[data-item]').dataset.item);
  await openRow(page, rId);
  await tap(page, `#i-${rId} [data-act="reader"]`);
  check('Lakewood: Full details opens with the candidates in their own words', !!(await page.$('.reader')) && /in their own words/i.test(await text(page, '.reader')));
  await shot(page, '06-lakewood-reader');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Lakewood: Escape closes the Full details and returns focus', !(await page.$('.reader')) && await page.evaluate((id) => document.activeElement && document.activeElement.dataset.fk === `rd-${id}`, rId));
  await tap(page, '#plan [data-act="view"][data-v="pass"]');
  const pub = await text(page, '#msg-pub');
  check('Help friends vote: "I already voted" says thank you', /You voted\. Thank you\./.test(await text(page, '#pass')));
  check('Help friends vote: the public message uses official links, never this guide', /(Official election info|Check your registration): https?:\/\//.test(pub) && !pub.includes(new URL(BASE).host), pub.slice(0, 80));
  check('Help friends vote: Colorado’s registration and official links are the same URL, given once', (pub.match(/govotecolorado\.gov/g) || []).length === 1, pub);
  check('Help friends vote: the public message never carries the county office line', !/Local election office/.test(pub), pub);
  check('Help friends vote: the public message leads with Election Day and the mail rule', /^Election Day in Colorado is Tue, Nov 3\. Ballots must be in by 7 PM Tue, Nov 3\./.test(pub), pub.slice(0, 120));
  check('Help friends vote: no "12 people" arithmetic', !/12 people/.test(await text(page, '#pass')));
  // Florida counties set their own early-voting days: a county ballot gives its county's window,
  // and a statewide-only ballot calls the state's dates a minimum (Codex round 4).
  {
    // A judge whose chosen paywalled papers have no readable pick still gets the paywall note
    // once (Codex, copy pass review): Ballwin's Missouri Supreme Court retention.
    const bw = await newPage();
    await openBallot(bw.page, '63011');
    await openRow(bw.page, 'mo-retention-wilson');
    check('Ballwin: a retention row names its paywalled papers with the note', /behind a paywall/.test(await text(bw.page, '#i-mo-retention-wilson')));
    await bw.ctx.close();
  }
  for (const [zip, re, label] of [
    ['32801', /Early voting in Orange County runs Mon, Oct 19 through Sun, Nov 1\./, "Help friends vote: Orlando gives Orange County's early-voting window"],
    ['32052', /Every Florida county offers early voting Sat, Oct 24 through Sat, Oct 31\. Some counties start earlier or finish later/, "Help friends vote: a statewide Florida ballot calls Oct 24 to 31 the counties' minimum"],
    ['60614', /Early voting dates vary by county and run through Mon, Nov 2; check yours\./, "Help friends vote: Illinois says early voting dates vary by county (no statewide start)"],
  ]) {
    const fl = await newPage();
    await openBallot(fl.page, zip);
    await tap(fl.page, '#plan [data-act="view"][data-v="pass"]');
    const msg = await text(fl.page, '#msg-pub');
    check(label, re.test(msg), msg.slice(0, 200));
    await fl.ctx.close();
  }
  check('Help friends vote: having voted, the friends message starts "I just voted!"', /^I just voted!/.test(await text(page, '#msg-fam')));
  check('Help friends vote: the texting study shows, with its caveats one tap away', /Outvote/.test(await text(page, '#pass')) && !!(await page.$('#pass [data-k="study-more"]')));
  check('Help friends vote: partisan groups sit beside "examples, not recommendations"', /not recommendations/.test(await text(page, '#pass .ways')) && /Progressive groups/.test(await text(page, '#pass .ways')) && /Conservative groups/.test(await text(page, '#pass .ways')));
  // The guide's address since Oct 19: the friends message shares it whatever host the page is
  // on (a preview, the old vercel.app address, localhost).
  const fam = await text(page, '#msg-fam');
  check('Help friends vote: the friends message shares the guide at https://vote.kevinhg.com/', fam.includes('https://vote.kevinhg.com/') && (new URL(BASE).host === 'vote.kevinhg.com' || !fam.includes(new URL(BASE).host)), fam.slice(0, 200));
  check('Help friends vote: no relative "today" in a message someone reads later', !/\btoday\b|\btomorrow\b/i.test(pub));
  await tap(page, '[data-act="tick"][data-k="family"]');
  check('Help friends vote: a spot to post ticks', (await page.getAttribute('[data-act="tick"][data-k="family"]', 'aria-pressed')) === 'true');
  noErrors(page, 'Lakewood');
  await ctx.close();
}
for (const [day, want] of [['2026-11-03', /^Today is Election Day\. Polls close at 7 PM\.$/], ['2026-11-04', /^Results are still coming in\.$/]]) {
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=${day}&now=10:00`);
  await page.fill('#zip', '80226');
  await throughSetup(page);
  check(`Plan on ${day}: ${want}`, want.test(await text(page, '.plan-h')), await text(page, '.plan-h'));
  await ctx.close();
}
{
  const { ctx, page } = await newPage({ colorScheme: 'dark' });
  await openBallot(page, '80226');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('Dark mode: the page goes dark', bg === 'rgb(22, 29, 26)', bg);
  await noSideScroll(page, 'Dark mode');
  await shot(page, '07-dark');
  // My plan stays light paper in dark mode: its save line takes no dark fill, so its dark ink reads.
  await tap(page, '.foot [data-act="cheat"]');
  const sg = await page.$eval('#cheat .save-go', (e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
  check('Dark mode: My plan’s save line is dark ink on the sheet, no dark fill', sg[0] === 'rgba(0, 0, 0, 0)' && sg[1] === 'rgb(31, 38, 35)', sg.join(' / '));
  await ctx.close();
}
{
  // ?try= never touches the real saved picks.
  const { ctx, page } = await newPage();
  await openBallot(page, '80226');
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item]').dataset.item);
  await openRow(page, id);
  await tap(page, `#i-${id} [data-act="pick"][data-v="YES"]`);
  await page.waitForTimeout(400);
  const saved = await page.evaluate(() => localStorage.getItem('vg2'));
  await openBallot(page, '80226', '&try=aunt');
  check('Try as: shows the scenario banner', /Nothing here is saved/.test(await text(page, '.trybar')));
  check('Try as: the aunt has most rows decided', Number((await text(page, '.bar-txt')).split(' ')[0]) > 20, await text(page, '.bar-txt'));
  await page.waitForTimeout(400);
  check('Try as: the real saved picks are untouched', (await page.evaluate(() => localStorage.getItem('vg2'))) === saved);
  noErrors(page, 'Try as');
  await ctx.close();
}

/* ---------- Help your friends vote in Washington: statewide links only, never King County's page ---------- */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '99201');
  await tap(page, '#plan [data-act="view"][data-v="pass"]');
  await page.waitForSelector('#msg-pub');
  const pub = await text(page, '#msg-pub');
  check('Spokane: the public message never carries King County’s lookup page', !/kingcounty\.gov/.test(pub) && /votewa\.gov/.test(pub), pub);
  noErrors(page, 'Spokane pass');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78702');
  await tap(page, '#plan [data-act="view"][data-v="pass"]');
  await page.waitForSelector('#msg-pub');
  const pub = await text(page, '#msg-pub');
  check('Austin: the public message says Election Day and the early-voting dates', /Election Day in Texas is Tue, Nov 3\./.test(pub) && /Early voting (in Austin )?runs Mon, Oct 19 through Fri, Oct 30\./.test(pub), pub.slice(0, 140));
  // Step 5 goes back one step, to My plan, and My plan back to the ballot (Kevin, Oct 28).
  await tap(page, '.foot .ftog');
  await page.waitForSelector('#cheat');
  await tap(page, '[data-act="view"][data-v="ballot"]');
  const oth = await text(page, '#sec-school .grp.oth');
  check('Austin: other school districts’ races fold into one line', /Other school districts that touch Austin/.test(oth) && !(await page.$('#sec-school [data-fold]')), oth.slice(0, 120));
  const barM = async () => Number(((await text(page, '.bar-txt')).match(/of (\d+)/) || [])[1]);
  const m0 = await barM();
  await tap(page, '#sec-school .grp.oth [data-act="grp"]');
  const shown = (await page.$$('#sec-school [data-fold]')).length;
  check('Austin: opening the line lists them, with "None of these are on my ballot"', shown >= 3 && !!(await page.$('[data-act="notmine-oth"]')), String(shown));
  // Counting (Oct 20): the fold's races count only once you claim them, and opening it does.
  check('Austin: opening the fold adds its races to the bar\'s count', (await barM()) === m0 + shown, `${m0} then ${await barM()} with ${shown} shown`);
  await tap(page, '[data-act="notmine-oth"]');
  check('Austin: "None of these" moves them all to "Not on your ballot" and the line goes', !(await page.$('#sec-school .grp.oth')) && /^Not on your ballot: /.test(await text(page, '#off .disc')), await text(page, '#off .disc'));
  check('Austin: and the bar\'s count drops back', (await barM()) === m0, `${m0} vs ${await barM()}`);
  noErrors(page, 'Austin pass and fold');
  await ctx.close();
}

/* ---------- Codex round 1 fixes, each checked in a real browser ---------- */
// #5: the key dates keep their fine print, and Orlando uses Orange County's own early voting.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '32801');
  const head = await text(page, '.plan-h');
  check('Orlando: on Oct 19 early voting starts today (Orange County opens Oct 19)', /^Early voting starts today, Oct 19\.$/.test(head), head);
  check('Orlando: the early voting button goes to Orange County', /voteorangefl\.gov/.test((await page.getAttribute('.plan .pbtn.gold', 'href')) || ''));
  check('Orlando: under it, Orange County\'s hours and the photo ID, and nothing else', (await text(page, '.plan-sub')) === 'Orange County sites are open 8 AM to 8 PM every day. Bring a photo ID.', await text(page, '.plan-sub'));
  await tap(page, '[data-act="open"][data-k="whatif"]');
  await tap(page, '[data-act="open"][data-k="bx-dates"]');
  const n = (await page.$$('.pdates .pd-more')).length;
  check('Orlando: key dates offer their details', n >= 3, String(n));
  await tap(page, '.pdates [data-act="open"][data-k="kd-eps"]');
  const eps = await text(page, '.pdates .pd-x');
  check('Orlando: early voting details name Orange County’s hours, in normal case', /Orange County/.test(eps) && /8:00 AM to 8:00 PM/.test(eps) && !/\b[A-Z]{4,}\b/.test(eps.replace(/\b(AM|PM)\b/g, '')), eps.slice(0, 120));
  check('Orlando: the details button says it is open', (await page.getAttribute('.pdates [data-k="kd-eps"]', 'aria-expanded')) === 'true');
  check('Orlando: the key dates show early voting ending Nov 1', /Nov 1/.test(await text(page, '.pdates')));
  noErrors(page, 'Orlando');
  await ctx.close();
}
// UX re-walk: Amendment 87's open row is one conflict box and a two-line official title; grid
// cells keep the lean dots and word, with how it was placed one tap away.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80226');
  await openRow(page, 'co-amendment-87');
  const boxes = await page.$$eval('#i-co-amendment-87 .heads', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  check('A87: no separate "Read with" box when the heads-up names Prop 136', !boxes.some((t) => /^Read with/.test(t)) && boxes.some((t) => /Heads up:.*Read with Proposition 136/.test(t)), boxes.join(' || ').slice(0, 200));
  check('A87: the official title is clamped, with "Read the full ballot wording"', !!(await page.$('#i-co-amendment-87 .ot.two')) && /Read the full ballot wording/.test(await text(page, '#i-co-amendment-87 .ot-more')));
  check('A87: no lean-basis words inside the grid', !(await page.$('#i-co-amendment-87 .grid .lk')) && !!(await page.$('#i-co-amendment-87 .grid .lean-tap')));
  await tap(page, '#i-co-amendment-87 .grid .lean-tap');
  check('A87: tapping a lean says how it was placed', /rated by|party|mission|outside media-bias|not rated/.test(await text(page, '.toast')), await text(page, '.toast'));
  noErrors(page, 'A87');
  await ctx.close();
}
// UX re-walk: a Chicago judge's open row has one wording and every group by full name, one tap away.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '60601');
  // "Read these first" jumps to Judge Smith (7 of 14 groups say don't keep) and opens her row.
  const go = await page.evaluate(() => { const bt = [...document.querySelectorAll('.readfirst [data-act="goto"]')].find((x) => x.textContent.trim() === 'Smith'); return bt && bt.dataset.id; });
  if (go) { await tap(page, `.readfirst [data-act="goto"][data-id="${go}"]`); await page.waitForTimeout(200); }
  const id = go;
  check('Chicago: a judge row reads "say don’t keep"', !!id && /say don’t keep/.test(await text(page, `#i-${id} .vd`)), id && await text(page, `#i-${id} .vd`));
  if (id) {
    await openRow(page, id);
    const line = await text(page, `#i-${id} .finding .q`);
    check('Chicago: the open row says "say don’t keep" too, with no acronyms', /say don’t keep/.test(line) && !/\b[A-Z]{3,}\b/.test(line), line);
    await tap(page, `#i-${id} .finding [data-act="open"]`);
    check('Chicago: "See each group" lists the groups by full name', (await page.$$(`#i-${id} .eg li`)).length > 5 && /Association|Bar/.test(await text(page, `#i-${id} .eg`)));
  }
  noErrors(page, 'Chicago judge');
  await ctx.close();
}
// Codex r2 (r1 #3): confirming a filled pick by hand, even with the same value, survives Undo.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80226');
  await editFill(page);
  const filled = await page.evaluate(() => { const r = [...document.querySelectorAll('#sec-measures .row[data-item]')].find((x) => /From your sources/.test(x.textContent)); return r ? { id: r.dataset.item, v: /Yes\s*$/.test(r.querySelector('.vd .m').textContent) ? 'YES' : 'NO' } : null; });
  check('Undo after a hand edit: a measure was filled', !!filled);
  if (filled) {
    await openRow(page, filled.id);
    await tap(page, `#i-${filled.id} [data-act="pick"][data-v="${filled.v}"]`);
    await tap(page, '.toast [data-act="undo-bulk"]').catch(() => {});
    const still = await text(page, `#i-${filled.id} .vd .m`);
    check('Undo after a hand edit: the pick you confirmed by hand stays', new RegExp(filled.v === 'YES' ? 'Yes$' : 'No$').test(still) && !/From your sources/.test(await text(page, `#i-${filled.id}`)), still);
  }
  noErrors(page, 'Undo after a hand edit');
  await ctx.close();
}
// #12: after the polls close on Election Day.
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=2026-11-03&now=19:05`);
  await page.fill('#zip', '77002');
  await throughSetup(page);
  const head = await text(page, '.plan-h');
  check('Houston 7:05 PM on Election Day: results lead, stay in line', head === 'Results are rolling in.' && /Already in line\? Stay in line\./.test(await text(page, '.plan-sub')), head);
  noErrors(page, 'Polls closed');
  await ctx.close();
}
// Results Phase 0 (Nov 3): the strip, the fold, the bar and What's next after the close; Pflugerville's two counties;
// the first page once the last covered state has closed.
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=2026-11-03&now=19:05`);
  await page.fill('#zip', '78702');
  await throughSetup(page);
  const strip = await text(page, '.plan-in');
  check('Results: Austin 78702 at 7:05 PM: Official results opens Travis County’s page, AP links Texas, its one wait line and named button show, no "I already voted"', (await page.getAttribute('[data-fk="plan-results"]', 'href')) === 'https://results.enr.clarityelections.com/TX/Travis/127492/' && (await page.getAttribute('[data-fk="plan-ap"]', 'href')) === 'https://apnews.com/projects/elections-2026/texas-results/' && /Travis County posts early and mail votes first\. No first update time announced\./.test(strip) && /Travis County results/.test(strip) && !/Official results are below/.test(strip) && !(await page.$('[data-fk="voted"]')), strip.slice(0, 240));
  await tap(page, '[data-fk="whatif"]');
  await page.waitForSelector('.nexts');
  const fold = await text(page, '.nexts');
  check('Results: the fold is Dates and ballot help: the deadlines, Check or fix your ballot, upcoming dates with sources, the office, no search', /Dates and ballot help/.test(await text(page, '[data-fk="whatif"]')) && /Travis County makes its results official by Nov 17\./.test(fold) && /Mail postmarked Nov 3 due 5 PM/.test(fold) && /Check or fix your ballot/.test(fold) && /Your election office/.test(fold) && !(await page.$('#wi-q')) && !/Hays County makes results official/.test(fold), fold.slice(0, 200));
  const bar = await text(page, '.foot-in');
  // No numbers for this ballot (the default test file is ignored): the bar's results line is the county's own page.
  check('Results: the bar says On this ballot and What’s next, with no count, and carries data-results; its results line is Travis County’s page', !!(await page.$('.foot[data-results]')) && /^On this ballot What’s next$/.test(bar) && !(await page.$('.foot .bar')) && (await page.getAttribute('.foot-res a', 'href')) === 'https://results.enr.clarityelections.com/TX/Travis/127492/' && (await text(page, '.foot-res')) === 'Travis County results', `${bar} | ${await text(page, '.foot-res')}`);
  await noSideScroll(page, 'Results strip');
  await tap(page, '.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  check('Results: What’s next opens the dated list, and its next step is Share the guide', (await text(page, '#cs-h')) === 'What’s next' && /Mail postmarked Nov 3 due 5 PM/.test(await text(page, '#cheat')) && /Share the guide/.test(await text(page, '[data-fk="cs-pass"]')));
  await tap(page, '[data-fk="cs-pass"]');
  await page.waitForSelector('#pass');
  check('Results: Share the guide: the friends message links the guide, never a save link', (await text(page, '#pass-h')) === 'Share the guide' && /^Find election results: https:\/\/vote\.kevinhg\.com\//.test(await text(page, '#msg-fam')) && !/#v\d~/.test(await text(page, '#msg-fam')));
  noErrors(page, 'Results strip');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=2026-11-03&now=19:05`);
  await page.fill('#zip', '78660');
  await throughSetup(page);
  const ctys = await page.$$eval('.plan-ctys a', (as) => as.map((a) => a.textContent.trim()));
  check('Results: Pflugerville 78660, county unknown: a named results button for Travis County and one for Williamson County', ctys.join('|') === 'Travis County results|Williamson County results', ctys.join('|'));
  noErrors(page, 'Results Pflugerville');
  await ctx.close();
}
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  await page.clock.install({ time: new Date('2026-11-04T04:05:00Z') });
  await page.goto(`${BASE}/?today=2026-11-03`);
  await page.waitForSelector('[data-door="after"]');
  const door = await text(page, '.front');
  check('Results: the first page after the last close: "See how your ballot landed.", its ticks, no step 2, each state’s results under the ZIP', /Polls have closed\. Results are rolling in\./.test(door) && (await text(page, 'h1.place')) === 'See how your ballot landed.' && /Official results for your city/.test(door) && !(await page.$('#setup')) && !!(await page.$('#zip')) && (await page.$$('.res-row')).length === 15, door.slice(0, 200));
  // Kevin, Nov 4: "let's not show the track ballot links on the first page". The tracker lives on What's next.
  check('Results: the first page after the last close has no mail-ballot tracker links', !(await page.$('.res-track')) && !/Track (your|my) (mail )?ballot/i.test(door), door.slice(0, 200));
  await page.fill('#zip', '78702');
  await tap(page, '[data-act="setup-done"]');
  await page.waitForSelector('#plan');
  const filled = await page.evaluate(() => { try { const s = JSON.parse(localStorage.getItem('vg2') || '{}'); return JSON.stringify(s).includes('"picks":{"'); } catch { return null; } });
  check('Results: a new ballot after the last close goes straight to the ballot with nothing filled in', filled === false, String(filled));
  await noSideScroll(page, 'Results first page');
  noErrors(page, 'Results first page');
  await ctx.close();
}
// Results Phase 1 (Nov 3): the Worker's file on the rows, served from tests/fixtures/results/. The column, the open row,
// the figure, Refresh, a failed fetch keeping the last numbers, and a reload that loses no pick.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  const FX = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'results', 'TX.json'), 'utf8');
  let reads = 0, busted = 0, fail = false;
  // A row's column, its lines joined by a space ("Casar 71% counting Your pick: Peña"), or its office link's words.
  const vd = (id) => page.$$eval(`#i-${id} .vd > span, #i-${id} > .vd-go`, (els) => els.map((e) => e.textContent.trim()).filter(Boolean).join(' ')).catch(() => '');
  await page.route((u) => u.pathname === '/results/2026-11-03/TX.json', (route) => {
    reads++;
    if (/[?&]t=\d/.test(route.request().url())) busted++;
    return fail ? route.fulfill({ status: 503, body: 'down' }) : route.fulfill({ status: 200, contentType: 'application/json', body: FX });
  });
  await page.goto(`${BASE}/?today=2026-11-03&now=21:42`);
  await page.fill('#zip', '78704');
  await throughSetup(page);
  await page.waitForSelector('#vz .vz-st', { timeout: 8000 }).catch(() => {});
  const head = await text(page, '#vz');
  // No picks yet, so the summary is the list of where races stand (the dots and their key come with the first pick).
  const order = await page.evaluate(() => { const v = document.querySelector('#vz'); const l = v && v.querySelector('.st'); return !!l && !document.querySelector('.bhead .picks-line'); });
  check('Results rows: the summary under "Your ballot": status word, its line, where races stand; the endorsement line moves to the menu after the close', /^Counting/.test(head) && /Offices are still counting/.test(head) && order && reads >= 1, head.slice(0, 160));
  check('Results rows: the strip: "We checked" with the oldest of the offices’ reads, and Refresh', /We checked 9:41 PM CT\. Refresh/.test(await text(page, '#plan')), await text(page, '.plan-fresh'));
  check('Results rows: the bar’s results line: one line, the status word, Travis’s own progress words and update time, a Refresh icon', /^Counting · Travis 128 of 186 vote centers/.test(await text(page, '.foot-res .fr-line')) && /9:35 PM$/.test(await text(page, '.foot-res .fr-line')) && !!(await page.$('.foot-res .fr-rf[aria-label="Refresh results"]')) && /^On this ballot What’s next$/.test(await text(page, '.foot-in')) && (await page.evaluate(() => { const l = document.querySelector('.foot-res .fr-line'); return !!l && l.scrollWidth <= l.clientWidth + 1 && l.getBoundingClientRect().height < 44; })), await text(page, '.foot-res'));
  // No picks yet: where races stand, as a list, in place of the dots.
  check('Results rows: no picks: the summary is a list of where races stand, grouped like the ballot, no dots', !!(await page.$('#vz .st .st-sec[data-sec="federal"]')) && !(await page.$('#vz .d')) && /Casar 71%|Texas results/.test(await text(page, '#vz .st')), (await text(page, '#vz .st')).slice(0, 160));
  // A row the file doesn't hold, after the close: the office's page, never the sources' tally.
  check('Results rows: a race the file doesn’t hold is a link to its office, never the sources’ tally', !!(await page.$('#i-tx-3rd-coa-chief > a.vd-go[href^="https://"]')) && !(await page.$('#i-tx-3rd-coa-chief .vd.agree, #i-tx-3rd-coa-chief .vd.split')), await vd('tx-3rd-coa-chief'));
  // U.S. House 37: answer the district question, then the row shows the count.
  await tap(page, 'li.is-q:has-text("U.S. Representative") .row-hd');
  await tap(page, '[data-fk="d-tx-us-house-37"]');
  await page.waitForSelector('#i-tx-us-house-37');
  check('Results rows: the column: leader and share over "counting"', (await vd('tx-us-house-37')) === 'Casar 71% counting', await vd('tx-us-house-37'));
  check('Results rows: link_only is a real link to the office, beside the row’s button, and complete says Passed', (await vd('tx-us-senate')) === 'Texas results' && (await page.getAttribute('#i-tx-us-senate > a.vd-go', 'href') || '').startsWith('https://') && !(await page.$('#i-tx-us-senate .row-hd a')) && (await vd('tx-austin-prop-b')) === 'Passed Yes 64% · unofficial', `${await vd('tx-us-senate')} | ${await vd('tx-austin-prop-b')}`);
  // The link is only its words (Opus review, Nov 4): narrower than the column, and the column's empty part opens the row.
  {
    const box = await page.evaluate(() => { const a = document.querySelector('#i-tx-us-senate > a.vd-go'); const c = document.querySelector('#i-tx-us-senate .row-hd > .vd'); if (!a || !c) return null; const ra = a.getBoundingClientRect(), rc = c.getBoundingClientRect(); return { aw: ra.width, ah: ra.height, cw: rc.width, ch: rc.height, cx: rc.left + 4, cy: rc.bottom - 4, hit: document.elementFromPoint(rc.left + 4, rc.bottom - 4)?.closest('a.vd-go') ? 'link' : 'row' }; });
    check('Results rows: the office link is a smaller target than its column, and the column’s empty corner opens the row', !!box && box.aw < box.cw && box.hit === 'row', JSON.stringify(box));
  }
  // Tapping the link column opens the office in a new tab; the row stays shut.
  {
    const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 5000 }).catch(() => null), page.locator('#i-tx-us-senate > a.vd-go').tap()]);
    check('Results rows: the link column opens the office’s page, and doesn’t open the row', !!pop && (await page.getAttribute('[data-fk="row-tx-us-senate"]', 'aria-expanded')) === 'false', pop ? pop.url() : 'no new tab');
    if (pop) await pop.close();
  }
  // The menu once the polls close: results first, each section's posted count, Refresh; no Next up.
  await tap(page, '[data-fk="bar-menu"]');
  await page.waitForSelector('.sheet-panel.toc .nv-res');
  const menu = await text(page, '.sheet-panel.toc');
  check('Results rows: the menu is results first: the word, when we checked, Refresh, each office’s words, the offices’ pages, posted counts per section, no Next up', /^Results on this ballot ?Close Counting We checked 9:41 PM CT ?Refresh Federal offices ?Numbers for/.test(menu) && /Where these numbers come from ?Travis County ?Results ?“128 of 186 vote centers reporting” · Last posted 9:35 PM CT · We checked/.test(menu) && !!(await page.$('.sheet-panel.toc [data-fk="toc-refresh"]')) && !(await page.$('.sheet-panel.toc [data-act="next"]')) && !!(await page.$('.sheet-panel.toc [data-act="jump"][data-to="federal"]')), menu.slice(0, 260));
  await tap(page, '.sheet-panel.toc [data-act="sheet-close"]');
  // The bar's line opens the menu right at where these numbers come from (DESIGN-OVERNIGHT-2 section 2).
  await tap(page, '.foot-res .fr-line');
  await page.waitForSelector('.sheet-panel.toc #toc-src');
  const srcSeen = await page.evaluate(() => { const h = document.querySelector('.sheet-panel.toc #toc-src'); const bd = document.querySelector('.sheet-panel.toc .sheet-bd'); if (!h || !bd) return false; const a = h.getBoundingClientRect(), b = bd.getBoundingClientRect(); const end = bd.scrollTop + bd.clientHeight >= bd.scrollHeight - 2; return a.top >= b.top - 2 && a.bottom <= b.bottom && (a.top < b.top + 120 || end) && document.activeElement === h; });
  check('Results rows: the bar’s line opens the menu at where these numbers come from', srcSeen);
  await tap(page, '.sheet-panel.toc [data-act="sheet-close"]');
  // Compare with a group: its count leads, your pick stays yours, and tapping it again clears it.
  const pickBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].picks['tx-us-house-37']);
  const grp = await page.$('#vz [data-act="cmp"][data-k="papers"]');
  if (grp) {
    await tap(page, '#vz [data-act="cmp"][data-k="papers"]');
    const gh = await text(page, '#vz');
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].picks['tx-us-house-37']);
    check('Results rows: comparing with a group leads with its count and changes no pick', /Picks from newspapers and guides in \d+ races?:|No shared picks from newspapers and guides/.test(gh) && after === pickBefore && (await page.getAttribute('#vz [data-act="cmp"][data-k="papers"]', 'aria-pressed')) === 'true', gh.slice(0, 200));
    await tap(page, '#vz [data-act="cmp"][data-k="papers"]');
    check('Results rows: tapping the chosen group again clears it: where races stand', !!(await page.$('#vz .st')) && (await page.getAttribute('#vz [data-act="cmp"][data-k="papers"]', 'aria-pressed')) === 'false');
  }
  // Answering the question may open the race already; open it if not.
  if ((await page.getAttribute('[data-fk="row-tx-us-house-37"]', 'aria-expanded')) !== 'true') await tap(page, '[data-fk="row-tx-us-house-37"]');
  await page.waitForSelector('#ob-tx-us-house-37 .rtab');
  const ob = await text(page, '#ob-tx-us-house-37');
  check('Results rows: the open row: count line, the table, the office’s time and words, AP, sources folded', /Counting\. Casar is ahead so far\./.test(ob) && /Vote %/.test(ob) && /Travis County last posted 9:35 PM CT/.test(ob) && /AP’s race calls/.test(ob) && (await page.getAttribute('[data-fk="es-tx-us-house-37"]', 'aria-expanded')) === 'false', ob.slice(0, 200));
  await tap(page, '[data-fk="es-tx-us-house-37"]');
  await page.waitForSelector('#ob-tx-us-house-37 .rs-was');
  await tap(page, '#ob-tx-us-house-37 [data-act="pick"][data-v="Lauren B. Peña"]');
  await page.waitForTimeout(400);
  check('Results rows: a pick still works, and the column says "Your pick" in gold ink', (await vd('tx-us-house-37')) === 'Casar 71% counting Your pick: Peña' && !!(await page.$('#i-tx-us-house-37 .vd .p')), await vd('tx-us-house-37'));
  check('Results rows: the figure counts it losing', /Your 1 pick: 1 losing/.test(await text(page, '#vz .vz-sum')) && !!(await page.$('#vz .d.down[data-id="tx-us-house-37"]')), await text(page, '#vz .vz-sum'));
  // A figure row's chevron lists its races; its label jumps to the section.
  await tap(page, '#vz [data-act="fig-row"][data-sec="federal"]');
  check('Results rows: a figure row lists its races, each linking its row', /U\.S\. Representative/.test(await text(page, '#vz .vz-list')) && !!(await page.$('#vz .vz-list [data-act="goto"][data-id="tx-us-house-37"]')), await text(page, '#vz .vz-list'));
  // Refresh: a read past the cache; the same fetch times say "No change since", never a fresh time.
  const before = busted;
  await tap(page, '[data-fk="res-refresh"]');
  await page.waitForTimeout(500);
  check('Results rows: Refresh reads again past the cache, and nothing new says "No change since 9:35 PM CT"', busted === before + 1 && /No change since 9:35 PM CT\./.test(await text(page, '#plan')), await text(page, '#plan .plan-fresh'));
  // Hide summary folds the figure to its head, remembered on this device apart from the picks.
  await tap(page, '[data-fk="vz-hide"]');
  check('Results rows: Hide summary folds the figure, in its own storage key', !(await page.$('#vz .vz-fig')) && (await page.evaluate(() => localStorage.getItem('vg-tally'))) === 'true' && !/vg-tally|vz-/.test(await page.evaluate(() => localStorage.getItem('vg2') || '')));
  await tap(page, '[data-fk="vz-hide"]');
  await noSideScroll(page, 'Results rows');
  noErrors(page, 'Results rows');
  // A reload keeps every pick and shows the numbers again.
  await page.reload();
  await page.waitForSelector('#i-tx-us-house-37 .vd.res', { timeout: 8000 }).catch(() => {});
  check('Results rows: a reload loses no pick', (await vd('tx-us-house-37')) === 'Casar 71% counting Your pick: Peña' && (await page.evaluate(() => JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].picks['tx-us-house-37'])) === 'Lauren B. Peña', await vd('tx-us-house-37'));
  // The Worker unreachable: the last numbers stay and the strip says so.
  fail = true;
  await tap(page, '[data-fk="res-refresh"]');
  await page.waitForTimeout(500);
  check('Results rows: a failed read keeps the last numbers and says so', /Couldn’t check just now/.test(await text(page, '#plan')) && (await vd('tx-us-house-37')).startsWith('Casar 71%'), await text(page, '#plan .plan-fresh'));
  await ctx.close();
}

// A ZIP typed after the polls close opens on the place it found. The results land a moment later between the plan and the
// rows, over a thousand pixels of them, and the page stays where it is (Dec 23: it was carried 1,248 to 1,470px down, past
// the city's name). Someone already halfway down the ballot keeps the row they're reading instead.
for (const [where, down] of [['at the top', false], ['halfway down the ballot', true]]) {
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  const FX = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'results', 'TX.json'), 'utf8');
  let land;
  const held = new Promise((r) => { land = r; });
  await page.route((u) => u.pathname === '/results/2026-11-03/TX.json', async (route) => { await held; await route.fulfill({ status: 200, contentType: 'application/json', body: FX }); });
  await page.goto(`${BASE}/?today=2026-11-03&now=21:42`);
  await page.fill('#zip', '78704');
  await throughSetup(page);
  await page.waitForSelector('#r-ballot .ledger .row');
  // Which row is being read: the first one at or under the top of the screen, once scrolled to the middle of the ballot.
  const row = await page.evaluate((go) => {
    const rows = [...document.querySelectorAll('.ledger li.row[id]')];
    const r = rows[Math.floor(rows.length / 2)];
    window.scrollTo(0, go ? r.getBoundingClientRect().top + window.scrollY - 2 : 0);
    return r.id;
  }, down);
  const look = () => page.evaluate((id) => {
    const h = document.querySelector('#r-mast h1').getBoundingClientRect();
    return { row: Math.round(document.getElementById(id).getBoundingClientRect().top), y: Math.round(window.scrollY), tall: document.documentElement.scrollHeight, city: h.top >= 0 && h.bottom <= window.innerHeight };
  }, row);
  const before = await look();
  land();
  await page.waitForSelector('#vz .st', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  const after = await look();
  const grew = after.tall - before.tall > 600;
  if (!down) check('Results landing at the top: the page doesn’t move, and the city’s name is on screen', grew && before.y === 0 && after.y === 0 && after.city, JSON.stringify({ before, after }));
  else check('Results landing halfway down the ballot: the row being read stays put', grew && before.y > 600 && Math.abs(after.row - before.row) <= 1, JSON.stringify({ before, after }));
  // Nothing in the results list touches the lines above and below it, however many lines its right side has.
  if (!down) {
    const tight = await page.$$eval('#vz .st-list li', (els) => els.map((li) => { const v = li.querySelector('.st-v'); if (!v || !v.firstElementChild) return null; const b = li.getBoundingClientRect(); return { top: v.firstElementChild.getBoundingClientRect().top - b.top, foot: b.bottom - v.lastElementChild.getBoundingClientRect().bottom, lines: v.children.length }; }).filter((x) => x && Math.min(x.top, x.foot) < 6));
    check('Results list: every row’s right side keeps clear of the lines above and below it', !tight.length, JSON.stringify(tight.slice(0, 3)));
  }
  noErrors(page, `Results landing ${where}`);
  await ctx.close();
}
// Opus review, Nov 4: "Hide races I've decided" on from before the close hides nothing after it: every picked race
// shows its count, and the bands say nothing about deciding.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  const FX = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'results', 'TX.json'), 'utf8');
  await page.route((u) => u.pathname === '/results/2026-11-03/TX.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: FX }));
  await page.goto(`${BASE}/?today=2026-10-28`);
  await page.fill('#zip', '78704');
  await throughSetup(page);
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('vg2')); const b = s.ballots['TX|austin-tx']; b.hideDecided = true; b.picks['tx-us-senate'] = 'James Talarico'; b.picks['tx-austin-prop-b'] = 'YES'; localStorage.setItem('vg2', JSON.stringify(s)); });
  await page.goto(`${BASE}/?today=2026-11-03&now=21:42`);
  await page.waitForSelector('#i-tx-austin-prop-b .vd.res', { timeout: 10000 }).catch(() => {});
  const bands = (await page.$$eval('.sec .sec-r', (els) => els.map((e) => e.textContent.trim()))).join(' | ');
  check('Results: "Hide races I’ve decided" from before the close hides nothing after it: picked races show their counts, no band says "decided"', !!(await page.$('#i-tx-austin-prop-b .vd.res')) && !!(await page.$('#i-tx-us-senate')) && !/decided/.test(bands) && (await page.evaluate(() => JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].hideDecided)) === true, bands.slice(0, 160));
  noErrors(page, 'Hide decided after the close');
  await ctx.close();
}
// Second pass (DESIGN-OVERNIGHT-2): a friend's ballot with no picks: compare with a group, then make those picks yours
// (today's fill, with Undo); and What's next's dates, a short label opening its full sentence and source.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  const FX = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'results', 'TX.json'), 'utf8');
  await page.route((u) => u.pathname === '/results/2026-11-03/TX.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: FX }));
  await page.goto(`${BASE}/?today=2026-11-03&now=21:42`);
  await page.fill('#zip', '78704');
  await throughSetup(page);
  await page.waitForSelector('#vz .cmp', { timeout: 10000 }).catch(() => {});
  check('Compare with, no picks: no "Your picks" chip; "Or make your own picks" is offered', !(await page.$('#vz [data-act="cmp"][data-k="mine"]')) && !!(await page.$('#vz [data-fk="cmp-own"]')) && !!(await page.$('#vz .st')));
  // A lens of your own first (Unions on, through the Edit sheet), so Undo has something distinct to put back (Codex).
  await tap(page, '#vz [data-fk="cmp-own"]');
  await page.waitForSelector('.sheet-panel.picks');
  await tap(page, '.sheet-panel [data-act="chip"][data-k="unions"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await page.waitForTimeout(300);
  const lensOf = () => page.evaluate(() => { const b = JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx']; return JSON.stringify({ sources: b.sources === undefined ? null : b.sources, party: b.party === undefined ? null : b.party }); });
  const lens0 = await lensOf();
  // Compact chips: two rows at most at this width, and A party's choices take the groups' place, never more rows.
  const rows = await page.evaluate(() => new Set([...document.querySelectorAll('#vz .cmp-chips .chip')].map((c) => Math.round(c.getBoundingClientRect().top))).size);
  await tap(page, '#vz [data-act="cmp"][data-k="party"]');
  const prows = await page.evaluate(() => new Set([...document.querySelectorAll('#vz .cmp-chips .chip')].map((c) => Math.round(c.getBoundingClientRect().top))).size);
  check('Compare with: the chips take two rows at most, and A party’s choices replace them in place', rows <= 2 && prows <= rows + 1 && !!(await page.$('#vz .cmp-back')), `${rows} | ${prows}`);
  await tap(page, '#vz .cmp-back');
  for (const k of ['papers', 'progressive', 'conservative', 'unions']) {
    await tap(page, `#vz [data-act="cmp"][data-k="${k}"]`);
    if (await page.$('#vz [data-act="cmp-take"]')) break;
  }
  if (await page.$('#vz [data-act="cmp-take"]')) {
    await tap(page, '#vz [data-act="cmp-take"]');
    await page.waitForTimeout(500);
    const n = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].picks || {}).length);
    check('Compare with: "Make these my picks" fills from the group with an Undo, the card now compares with Your picks, focus on its headline', n > 0 && !!(await page.$('.toast')) && (await page.getAttribute('#vz [data-act="cmp"][data-k="mine"]', 'aria-pressed')) === 'true' && !(await page.$('#vz [data-act="cmp-take"]')) && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'vz-h', String(n));
    const lensTaken = await lensOf();
    await tap(page, '.toast [data-act="undo-bulk"]');
    await page.waitForTimeout(400);
    const nAfter = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('vg2')).ballots['TX|austin-tx'].picks || {}).length);
    const lens1 = await lensOf();
    check('Compare with: the take switched the lens to the group, and Undo puts back the picks and the sources and party exactly', lensTaken !== lens0 && nAfter === 0 && lens1 === lens0, `${lens0} | ${lensTaken} | ${lens1}`);
  } else check('Compare with: some group agrees on a race in Austin', false);
  await tap(page, '[data-fk="bar-cheat"]');
  await page.waitForSelector('#cheat .pd-s');
  const first = await page.getAttribute('#cheat .pd-s', 'data-k');
  await tap(page, `#cheat .pd-s[data-k="${first}"]`);
  await page.waitForTimeout(300);
  check('What’s next: a date’s short label opens its full sentence and its source', (await page.getAttribute(`#cheat .pd-s[data-k="${first}"]`, 'aria-expanded')) === 'true' && !!(await page.$('#cheat .pd-x a.pd-src[href^="https://"]')) && /\.\s*$/.test((await text(page, '#cheat .pd-x')) || ''), await text(page, '#cheat .pd-x'));
  await noSideScroll(page, 'Compare with and dates');
  noErrors(page, 'Compare with and dates');
  await ctx.close();
}
// Results Phase 0, Codex round 2: the close repaints the bar and the endcap, never the address being typed.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  await page.clock.install({ time: new Date('2026-11-04T00:58:00Z') });
  await page.goto(`${BASE}/?today=2026-11-03`);
  await page.fill('#zip', '78702');
  await throughSetup(page);
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'Congress Avenue');
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(200);
  check('Results: the close on an open page with an address half typed: the bar turns, the typing stays', /^On this ballot What’s next$/.test(await text(page, '.foot-in')) && (await page.inputValue('#addr-in').catch(() => '')) === 'Congress Avenue' && /^Results are rolling in\./.test(await text(page, '.plan-h')), `${await text(page, '.foot-in')} | ${await page.inputValue('#addr-in').catch(() => 'gone')}`);
  noErrors(page, 'Results close with typing');
  await ctx.close();
}
// Codex r2 (r1 #12): an open page turns over at 7 PM Central on its own, whatever the device's zone.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Los_Angeles' });
  await page.clock.install({ time: new Date('2026-11-04T00:58:00Z') });
  await page.goto(`${BASE}/?today=2026-11-03`);
  await page.fill('#zip', '78702');
  await throughSetup(page);
  const before = await text(page, '.plan-h');
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(200);
  const after = await text(page, '.plan-h');
  check('Austin on a Pacific-time phone: 6:58 PM Central is still Election Day', /^Today is Election Day\. Polls close at 7 PM\.$/.test(before), before);
  check('Austin on a Pacific-time phone: the open page turns to results after 7 PM Central', /^Results are rolling in\./.test(after), after);
  check('Austin, an open page at the close: the bar and the endcap turn too (On this ballot, What’s next)', /^On this ballot What’s next$/.test(await text(page, '.foot-in')) && (await text(page, '[data-fk="endcap-cheat"]')) === 'What’s next', await text(page,'.foot-in'));
  noErrors(page, 'Polls close on an open page');
  await ctx.close();
}
// Nov 5 (the review of #143): an open statewide ballot's coverage card turns at the close too, from "before you vote"
// to a city's races and results, with no sample-ballot line. Springfield, Missouri, whose polls close at 7 PM Central.
{
  const { ctx, page } = await newPage({ timezoneId: 'America/Chicago' });
  await page.clock.install({ time: new Date('2026-11-04T00:58:00Z') });
  await page.goto(`${BASE}/?today=2026-11-03`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '65806');
  await throughSetup(page);
  await page.waitForSelector('#r-restore .cov-card', { timeout: 15000 });
  const before = { lead: await text(page, '#r-restore .cov-card .cov-lead'), sb: !!(await page.$('#r-restore .cov-card .cov-sb')) };
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(200);
  const after = { lead: await text(page, '#r-restore .cov-card .cov-lead'), sb: !!(await page.$('#r-restore .cov-card .cov-sb')), fine: await text(page, '#r-restore .cov-card .cov-fine') };
  check('Springfield, an open ballot at 6:58 PM Central: the card asks for your city’s races, with the sample ballot line', before.lead === 'Your city’s races aren’t in the guide yet.' && before.sb, JSON.stringify(before));
  check('Springfield, an open ballot past 7 PM Central: the card turns to races and results, he’ll try, no sample ballot line', after.lead === 'Your city’s races and results aren’t in the guide yet.' && !after.sb && after.fine === 'One tap. It sends Kevin your ZIP and nothing about you. He’ll try to add who ran and how each race came out.', JSON.stringify(after));
  noErrors(page, 'Coverage card at the close');
  await ctx.close();
}
// Codex r2: a contested judicial race's Full details keeps each rating as published, with its scope and source.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '11201');
  const id = 'nyc-civil-court-brooklyn-md6';
  if (!(await page.$(`#i-${id}`))) {
    const key = await page.evaluate((x) => { const q = [...document.querySelectorAll('.row[data-q]')].find((r) => r.querySelector(`[data-v="${x}"]`) || /Civil Court/.test(r.dataset.q)); return q && q.dataset.q; }, id);
    if (key) { await openRow(page, `q:${key}`); await tap(page, `.row[data-q="${key}"] [data-act="district"][data-v="${id}"]`); }
  }
  await openRow(page, id);
  await tap(page, `#i-${id} [data-act="reader"]`);
  await page.waitForSelector('.reader');
  const rd = await text(page, '.reader');
  check('Brooklyn Civil Court Full details: each rating as published, with its June primary scope', /Ratings, word for word/.test(rd) && /June 11, 2026 primary review/.test(rd) && /Failed to Appear/.test(rd), rd.slice(0, 120));
  check('Brooklyn Civil Court Full details: links the NYC Bar release', !!(await page.$('.reader a[href*="nycbar.org"]')));
  noErrors(page, 'Brooklyn ratings');
  await ctx.close();
}
// #9: a sheet and the Full details hold the keyboard; the ballot behind them is inert.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await edit(page);
  await tap(page, '.sheet-panel [data-act="sheet"][data-s="sources"]');
  await page.waitForSelector('.sheet-panel .sgrp');
  check('Sheet: the ballot behind it is inert', await page.evaluate(() => document.getElementById('app').inert && document.getElementById('r-bar').inert));
  // From the last control, Tab wraps to the first; from the first, Shift+Tab wraps to the last.
  const FOC = (sc) => `${sc} a[href], ${sc} button:not([disabled]), ${sc} input:not([disabled]), ${sc} textarea`;
  const wraps = async (scope) => {
    const sel = FOC(scope);
    const focusAt = (k) => page.evaluate(([q, i]) => { const els = [...document.querySelectorAll(q)].filter((x) => x.offsetParent !== null); const el = els[i < 0 ? els.length + i : i]; if (el) el.focus(); return els.length; }, [sel, k]);
    const isAt = (k) => page.evaluate(([q, i]) => { const els = [...document.querySelectorAll(q)].filter((x) => x.offsetParent !== null); return document.activeElement === els[i < 0 ? els.length + i : i]; }, [sel, k]);
    if (!(await focusAt(-1))) return false;
    await page.keyboard.press('Tab'); const fwd = await isAt(0);
    await focusAt(0); await page.keyboard.press('Shift+Tab'); const back = await isAt(-1);
    let out = 0;
    for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); if (!(await page.evaluate((sc) => !!document.activeElement && !!document.activeElement.closest(sc), scope))) out++; }
    return fwd && back && out === 0;
  };
  check('Sheet: Tab and Shift+Tab wrap inside the sheet', await wraps('.sheet-panel'));
  await page.keyboard.press('Escape'); // back to the Edit sheet
  await page.waitForTimeout(150);
  check('Sheet: the Edit sheet holds the keyboard too', await wraps('.sheet-panel.picks'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  check('Sheet: after closing, the ballot is live again', await page.evaluate(() => !document.getElementById('app').inert));
  const id = await page.evaluate(() => document.querySelector('.row[data-item]').dataset.item);
  await openRow(page, id);
  await tap(page, `#i-${id} [data-act="reader"]`);
  await page.waitForSelector('.reader');
  check('Full details: Tab and Shift+Tab wrap inside it', await wraps('.reader'));
  noErrors(page, 'Focus trap');
  await ctx.close();
}
// #10: "Hide races I've decided" drops a decided row on the next move, even on a one-row repaint.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  const ids = await page.evaluate(() => [...document.querySelectorAll('#sec-measures .row[data-item]')].slice(0, 2).map((r) => r.dataset.item));
  await openRow(page, ids[0]);
  await tap(page, `#i-${ids[0]} [data-act="pick"][data-v="YES"]`);
  check('Hide races I’ve decided: the row you just decided stays for a moment', !!(await page.$(`#i-${ids[0]}`)));
  await openRow(page, ids[1]);
  check('Hide races I’ve decided: opening the next row drops the decided one', !(await page.$(`#i-${ids[0]}`)) && !!(await page.$(`#i-${ids[1]}.is-open`)));
  noErrors(page, 'Hide races I’ve decided');
  await ctx.close();
}
/* Frame by frame for `ms`: whether a husk is folding away, and the top of each selector (null when
   it isn't on the page). */
const sample = (page, ms, sels) => page.evaluate(([ms, sels]) => new Promise((res) => {
  const out = [];
  const t0 = performance.now();
  const f = () => {
    const t = performance.now() - t0;
    out.push({ t, husk: !!document.querySelector('.row-gone, .sec-gone'), tops: sels.map((s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect().top : null; }) });
    if (t < ms) requestAnimationFrame(f); else res(out);
  };
  requestAnimationFrame(f);
}), [ms, sels]);
/* "A beat, then they collapse" (Kevin, Oct 20): under "Hide races I've decided" a pick closes the row,
   which shows its pick in gold for about 900ms, then folds away while the rows under it slide up;
   the band above stays still. Opening another row in the beat ends it at once, the tapped header
   held where it was; reopening the row keeps it. */
{
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  const ids = await page.evaluate(() => [...document.querySelectorAll('#sec-measures .row[data-item][data-undecided]')].slice(0, 5).map((r) => r.dataset.item));
  await page.evaluate((id) => { const r = document.getElementById(`i-${id}`); window.scrollBy(0, r.getBoundingClientRect().top - 220); }, ids[0]);
  await openRow(page, ids[0]);
  await settle(page);
  await page.locator(`#i-${ids[0]} [data-act="pick"][data-v="YES"]`).first().tap();
  const beat = await page.evaluate((id) => { const r = document.getElementById(`i-${id}`); return r && { beat: r.hasAttribute('data-beat'), open: r.classList.contains('is-open'), gold: !!r.querySelector('.vd.done'), count: document.querySelector('#sec-measures .sec-r').textContent.replace(/\s+/g, ' ').trim() }; }, ids[0]);
  check('Beat: a pick closes the row, which stays with its pick in gold', !!beat && beat.beat && !beat.open && beat.gold, JSON.stringify(beat));
  check('Beat: the band counts it at once, with Show for the hidden one', !!beat && /^1 of \d+ decided ?Show$/.test(beat.count), beat && beat.count);
  const s = await sample(page, 1700, ['#sec-measures > .sec-h', `#i-${ids[1]}`, `#i-${ids[0]}`]);
  const goneAt = s.findIndex((x) => x.tops[2] === null);
  const tGone = goneAt >= 0 ? s[goneAt].t : -1;
  check('Beat: the row waits about 900ms before it goes', tGone >= 650 && tGone <= 1250, `${Math.round(tGone)}ms`);
  check('Beat: then it folds away (a husk, for a moment)', s.some((x) => x.husk) && !s[s.length - 1].husk);
  // (The pick's own panel fold may bring the row back into view first: motion.followFold, 160ms.)
  const bandTops = s.filter((x) => x.t >= 300).map((x) => x.tops[0]);
  check('Beat: the band above holds still through the beat and the fold', Math.max(...bandTops) - Math.min(...bandTops) <= 1, `${Math.min(...bandTops)} to ${Math.max(...bandTops)}`);
  const before = goneAt > 0 ? s[goneAt - 1].tops[1] : null;
  const after = s[s.length - 1].tops[1];
  const mid = s.filter((x) => x.husk && x.tops[1] !== null && x.tops[1] < before - 2 && x.tops[1] > after + 2).length;
  check('Beat: the row under it slides up into its place, not in one jump', before !== null && after < before - 40 && mid >= 2, `${before} to ${after}, ${mid} frames between`);
  check('Beat: gone, and the band still says so', !(await page.$(`#i-${ids[0]}`)) && /^1 of \d+ decided Show$/.test(await text(page, '#sec-measures .sec-r')), await text(page, '#sec-measures .sec-r'));
  // Another row opened in the beat: the decided one goes at once and the tapped header holds still.
  await openRow(page, ids[1]);
  await settle(page);
  await page.locator(`#i-${ids[1]} [data-act="pick"][data-v="NO"]`).first().tap();
  await page.waitForTimeout(250);
  check('Beat: the next pick waits its beat too', !!(await page.$(`#i-${ids[1]}[data-beat]`)));
  const top2 = await page.$eval(`#i-${ids[2]} > .row-hd`, (e) => e.getBoundingClientRect().top);
  await page.locator(`#i-${ids[2]} > [data-act="row"]`).tap();
  const now2 = await page.evaluate((id) => ({ top: document.querySelector(`#i-${id} > .row-hd`).getBoundingClientRect().top, open: document.getElementById(`i-${id}`).classList.contains('is-open') }), ids[2]);
  check('Beat: opening another row ends the beat first: the decided row is gone, no husk left', !(await page.$(`#i-${ids[1]}`)) && !(await page.$('.row-gone')) && now2.open);
  check('Beat: and the header you tapped stays where it was', Math.abs(now2.top - top2) <= 1, `${top2} then ${now2.top}`);
  await settle(page);
  // Reopened in its beat, a row stays.
  await page.locator(`#i-${ids[2]} [data-act="pick"][data-v="YES"]`).first().tap();
  await page.waitForTimeout(200);
  await page.locator(`#i-${ids[2]} > [data-act="row"]`).tap();
  await page.waitForTimeout(1300);
  check('Beat: a row reopened in its beat stays, open', !!(await page.$(`#i-${ids[2]}.is-open`)) && !(await page.$(`#i-${ids[2]}[data-beat]`)));
  // Closed by its header while decided: the same beat, then it goes.
  await page.locator(`#i-${ids[2]} > [data-act="row"]`).tap();
  await page.waitForTimeout(250);
  check('Beat: a decided row closed by its header waits its beat', !!(await page.$(`#i-${ids[2]}[data-beat]`)));
  await settle(page);
  check('Beat: then it goes', !(await page.$(`#i-${ids[2]}`)) && /^3 of \d+ decided Show$/.test(await text(page, '#sec-measures .sec-r')), await text(page, '#sec-measures .sec-r'));
  // The count shows the section's decided rows and hides them again; the choice lasts the visit.
  await tap(page, '#sec-measures [data-act="sec-count"]');
  await settle(page);
  check('Counts: "Show" shows the section\'s decided rows', !!(await page.$(`#i-${ids[0]}`)) && !!(await page.$(`#i-${ids[1]}`)) && !!(await page.$(`#i-${ids[2]}`)) && (await text(page, '#sec-measures .sec-edit')) === 'Hide' && (await page.getAttribute('#sec-measures [data-act="sec-count"]', 'aria-expanded')) === 'true');
  check('Counts: the count itself still reads "N of M decided"', /^3 of \d+ decided$/.test(await text(page, '#sec-measures .sec-count')), await text(page, '#sec-measures .sec-count'));
  check('Counts: other sections keep hiding theirs', !(await page.$('.ledger .sec:not(#sec-measures) .row[data-item]:not([data-undecided])')));
  await openRow(page, ids[3]);
  await settle(page);
  await page.locator(`#i-${ids[3]} [data-act="pick"][data-v="YES"]`).first().tap();
  await page.waitForTimeout(1300);
  check('Counts: while shown, a new pick there stays on the page', !!(await page.$(`#i-${ids[3]}`)) && !(await page.$(`#i-${ids[3]}[data-beat]`)));
  await tap(page, '#sec-measures [data-act="sec-count"]');
  await settle(page);
  check('Counts: "Hide" hides them again', !(await page.$(`#i-${ids[0]}`)) && !(await page.$(`#i-${ids[3]}`)) && (await text(page, '#sec-measures .sec-r')).endsWith('decided Show'), await text(page, '#sec-measures .sec-r'));
  await tap(page, '#sec-measures [data-act="sec-count"]');
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  check('Counts: what a count showed is saved with the ballot; after a reload they still show', !!(await page.$(`#i-${ids[0]}`)) && /^4 of \d+ decided Hide$/.test(await text(page, '#sec-measures .sec-r')), await text(page, '#sec-measures .sec-r'));
  // The section's last race: the section folds to its band, the band holding still.
  const cid = await page.evaluate(() => document.querySelector('#sec-city .row[data-item][data-undecided]')?.dataset.item);
  await page.evaluate((id) => { const r = document.getElementById(`i-${id}`); window.scrollBy(0, r.getBoundingClientRect().top - 260); }, cid);
  await openRow(page, cid);
  await settle(page);
  await page.locator(`#i-${cid} [data-act="pick"]`).first().tap();
  const sc = await sample(page, 1600, ['#sec-city > .sec-h']);
  const ct = sc.map((x) => x.tops[0]).filter((x) => x !== null);
  check('Beat: a section\'s last race folds the section to its band, "1 of 1 decided" with Show', !!(await page.$('#sec-city.folded')) && !(await page.$('#sec-city .row')) && (await text(page, '#sec-city .sec-r')) === '1 of 1 decided Show', await text(page, '#sec-city .sec-r'));
  check('Beat: the band holds still as the section folds under it', ct.length === sc.length && Math.max(...ct) - Math.min(...ct) <= 1 && sc.some((x) => x.husk), `${Math.min(...ct)} to ${Math.max(...ct)}`);
  noErrors(page, 'Beat and counts');
  await ctx.close();
}
{
  // A keyboard pick: when its row folds away, focus goes on to the row that took its place.
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await page.click('.foot [data-act="toc"]');
  await page.waitForSelector('.sheet-panel.toc');
  await page.click('.sheet-panel [data-act="only"]');
  await page.keyboard.press('Escape');
  await settle(page);
  const [k0, k1] = await page.evaluate(() => [...document.querySelectorAll('#sec-measures .row[data-item][data-undecided]')].slice(0, 2).map((r) => r.dataset.item));
  // (A click within 650ms of the last tap is the tap's own follow-up, main.ts: wait it out.)
  await page.waitForTimeout(700);
  await page.focus(`#i-${k0} > [data-act="row"]`);
  await page.keyboard.press('Enter');
  await settle(page);
  await page.waitForTimeout(700);
  await page.focus(`#i-${k0} [data-act="pick"][data-v="YES"]`);
  await page.keyboard.press('Enter');
  check('Beat, keyboard: the pick waits its beat with focus on its row', !!(await page.$(`#i-${k0}[data-beat]`)) && (await focusedFk(page)) === `row-${k0}`, await focusedFk(page));
  await settle(page);
  check('Beat, keyboard: once it folds away, focus is on the row that took its place', !(await page.$(`#i-${k0}`)) && (await focusedFk(page)) === `row-${k1}`, await focusedFk(page));
  noErrors(page, 'Beat, keyboard');
  await ctx.close();
}
{
  // A band tapped while a row above it is in its beat: the row goes at once, and the band under
  // your finger stays where it was, for its count and for a folded band's title.
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  await settle(page);
  // City's one race decided folds it to its band; one measure decided gives Measures its "Show".
  for (const sec of ['city', 'measures']) {
    const id = await page.evaluate((s) => document.querySelector(`#sec-${s} .row[data-item][data-undecided]`).dataset.item, sec);
    await openRow(page, id);
    await settle(page);
    await page.locator(`#i-${id} [data-act="pick"]`).first().tap();
    await page.waitForTimeout(1300);
    await settle(page);
  }
  check('Beat under a band: City folded to its band, Measures has 1 decided', !!(await page.$('#sec-city.folded')) && /^1 of \d+ decided Show$/.test(await text(page, '#sec-measures .sec-r')), `${await text(page, '#sec-city .sec-r')} | ${await text(page, '#sec-measures .sec-r')}`);
  const held = async (band, target) => {
    const left = await page.evaluate(() => [...document.querySelectorAll('#sec-judicial .row[data-item][data-undecided]')].map((r) => r.dataset.item));
    const id = left[left.length - 2];
    await openRow(page, id);
    await settle(page);
    await page.evaluate((b) => { const h = document.querySelector(`#sec-${b} > .sec-h`); window.scrollBy(0, h.getBoundingClientRect().top - 560); }, band);
    await page.waitForTimeout(100);
    await page.locator(`#i-${id} [data-act="pick"]`).first().tap();
    await page.waitForTimeout(300);
    const beat = !!(await page.$(`#i-${id}[data-beat]`));
    const b0 = await page.$eval(`#sec-${band} > .sec-h`, (e) => e.getBoundingClientRect().top);
    await page.locator(target).first().tap();
    const b1 = await page.$eval(`#sec-${band} > .sec-h`, (e) => e.getBoundingClientRect().top);
    await settle(page);
    return { beat, b0, b1, gone: !(await page.$(`#i-${id}`)) };
  };
  const c = await held('measures', '#sec-measures [data-act="sec-count"]');
  check('Beat under a band: tapping its count ends the beat and the band stays where it was', c.beat && c.gone && Math.abs(c.b1 - c.b0) <= 1 && (await text(page, '#sec-measures .sec-edit')) === 'Hide', `beat ${c.beat}, ${c.b0} then ${c.b1}`);
  const f = await held('city', '#sec-city [data-act="sec"]');
  check('Beat under a band: tapping a folded band’s title does the same', f.beat && f.gone && Math.abs(f.b1 - f.b0) <= 1 && !(await page.$('#sec-city.folded')), `beat ${f.beat}, ${f.b0} then ${f.b1}`);
  // What you showed under the filter is still showing after a reload (Kevin, Oct 20).
  const shownBefore = await page.$$eval('#sec-measures .row[data-item]:not([data-undecided])', (els) => els.length);
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await settle(page);
  check('Hide races I’ve decided: sections you opened stay open after a reload, decided rows and all', (await text(page, '#sec-measures .sec-edit')) === 'Hide' && !(await page.$('#sec-city.folded'))
    && shownBefore > 0 && (await page.$$eval('#sec-measures .row[data-item]:not([data-undecided])', (els) => els.length)) === shownBefore, `${shownBefore} | ${await text(page, '#sec-measures .sec-r')}`);
  noErrors(page, 'Beat under a band');
  await ctx.close();
}
{
  // Reduced motion: no animation; the row just goes after its beat.
  const { ctx, page } = await newPage({ reducedMotion: 'reduce' });
  await openBallot(page, '80205');
  await menu(page);
  await tap(page, '.sheet-panel [data-act="only"]');
  await tap(page, '.sheet-panel [data-fk="sheet-x"]');
  const id = await page.evaluate(() => document.querySelector('#sec-measures .row[data-item][data-undecided]').dataset.item);
  await openRow(page, id);
  await page.locator(`#i-${id} [data-act="pick"][data-v="YES"]`).first().tap();
  const s = await sample(page, 1400, [`#i-${id}`]);
  const at = s.findIndex((x) => x.tops[0] === null);
  check('Beat, reduced motion: the row stays its beat, then goes with no husk', at > 0 && s[at].t >= 650 && s[at].t <= 1250 && !s.some((x) => x.husk), `${at >= 0 ? Math.round(s[at].t) : -1}ms`);
  noErrors(page, 'Beat, reduced motion');
  await ctx.close();
}
{
  // Without the filter, a band's count folds and unfolds its section, even one still being decided;
  // the band itself still goes to the next race left. The choice is saved with the ballot.
  const { ctx, page } = await newPage();
  await openBallot(page, '80205');
  check('Counts: without the filter the count reads "0 of 2 decided" with Hide', (await text(page, '#sec-federal .sec-r')) === '0 of 2 decided Hide' && (await page.getAttribute('#sec-federal [data-act="sec-count"]', 'aria-expanded')) === 'true', await text(page, '#sec-federal .sec-r'));
  await page.locator('#sec-state [data-act="sec-count"]').scrollIntoViewIfNeeded();
  const b0 = await page.$eval('#sec-state > .sec-h', (e) => e.getBoundingClientRect().top);
  await tap(page, '#sec-state [data-act="sec-count"]');
  await settle(page);
  const b1 = await page.$eval('#sec-state > .sec-h', (e) => e.getBoundingClientRect().top);
  check('Counts: tapped, it folds the section, the band where it was', !!(await page.$('#sec-state.folded')) && !(await page.$('#sec-state .row')) && (await text(page, '#sec-state .sec-r')) === '0 of 8 decided Show' && Math.abs(b1 - b0) <= 1, `${b0} then ${b1}`);
  check('Counts: the bar still counts the folded races', /^0 of /.test(await text(page, '.bar-txt')));
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await settle(page);
  check('Counts: a section you folded stays folded after a reload', !!(await page.$('#sec-state.folded')) && (await text(page, '#sec-state .sec-r')) === '0 of 8 decided Show', await text(page, '#sec-state .sec-r'));
  await tap(page, '#sec-state [data-act="sec-count"]');
  await settle(page);
  check('Counts: tapped again, it unfolds', !(await page.$('#sec-state.folded')) && (await page.$$('#sec-state .row[data-undecided]')).length >= 6 && (await text(page, '#sec-state .sec-edit')) === 'Hide');
  noErrors(page, 'Counts without the filter');
  await ctx.close();
}
// #2 and #11: the address lookup checks the state, and a ballot that fails to load after a
// Census match fails cleanly. The Census lookup is answered here, never called.
{
  const { ctx, page } = await newPage();
  const geoFor = (fips, place, cd, upper) => ({ result: { addressMatches: [{ matchedAddress: 'TEST', geographies: {
    States: [{ STATE: fips }], 'Incorporated Places': [{ BASENAME: place }], '119th Congressional Districts': [{ BASENAME: String(cd) }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: String(upper) }] } }] } });
  const answer = geoFor('17', 'Aurora', 14, 25);
  const asked = [];
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const u = new URL(route.request().url());
    asked.push(u.searchParams.get('address') || '');
    const cb = u.searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openZip(page, '80247');
  await page.waitForSelector('[data-act="choose-place"]');
  await tap(page, '.choose [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('form[data-form="addr"] [role="status"]', { timeout: 8000 }).catch(() => {});
  const msg = await text(page, 'form[data-form="addr"] [role="status"]');
  check('Address: a Census match in Aurora, Illinois does not open Aurora, Colorado', /outside Colorado/.test(msg) && !(await page.$('#plan')), msg);
  check('Address: what you typed stays in the box after a miss', (await page.inputValue('#addr-in').catch(() => '')) === 'a test lookup');
  check('Address: the lookup adds the state and ZIP you entered', asked[0] === 'a test lookup, CO 80247', asked.join(' | '));
  noErrors(page, 'Address in the wrong state');
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  const geoFor = (fips, place, cd, upper) => ({ result: { addressMatches: [{ matchedAddress: 'TEST', geographies: {
    States: [{ STATE: fips }], 'Incorporated Places': [{ BASENAME: place }], '119th Congressional Districts': [{ BASENAME: String(cd) }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: String(upper) }] } }] } });
  const answer = geoFor('08', 'Aurora', 6, 28);
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await page.route('**/data/place-aurora-co.json', (route) => route.fulfill({ status: 503, body: 'down' }));
  await openZip(page, '80247');
  await page.waitForSelector('[data-act="choose-place"]');
  await tap(page, '.choose [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.zip-err[role="alert"]', { timeout: 8000 }).catch(() => {});
  check('Address: a ballot that fails after the Census match says so', /couldn’t load that ballot/.test(await text(page, '.zip-err')));
  await page.waitForTimeout(300);
  // The browser logs the mocked 503 itself; what must not happen is an error in our code.
  const own = page.errors.filter((e) => !/Failed to load resource/.test(e));
  check('Address then 503: no unhandled error', own.length === 0, own.slice(0, 2).join(' | '));
  page.errors = [];
  await page.unroute('**/data/place-aurora-co.json');
  await openZip(page, '80247');
  await page.waitForSelector('[data-act="choose-place"]');
  await tap(page, '.choose [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-place', { timeout: 15000 });
  const found = await text(page, '.door-found');
  await throughSetup(page);
  check('Address: Aurora, Colorado opens its ballot and answers its districts', /Aurora/.test(await text(page, '.place')) && found === 'Found: Test Not it? Try again' && (await text(page, '.addrbox .addr-set')) === AURORA_SET, `${found} | ${await text(page, '.addrbox .addr-set')}`);
  noErrors(page, 'Address');
  await ctx.close();
}

// The first page's "Use my address for a more exact ballot": no ZIP and no ballot yet.
// Census is answered here, with made-up addresses.
{
  const { ctx, page } = await newPage();
  const geoFor = (fips, place, cd, upper, matched = 'TEST') => ({ result: { addressMatches: [{ matchedAddress: matched, geographies: {
    States: [{ STATE: fips }], 'Incorporated Places': place ? [{ BASENAME: place }] : [], '119th Congressional Districts': [{ BASENAME: String(cd) }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: String(upper) }] } }] } });
  let answer = geoFor('08', 'Nowhere', 6, 28);
  const asked = [];
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const u = new URL(route.request().url());
    asked.push(u.searchParams.get('address') || '');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${u.searchParams.get('callback')}(${JSON.stringify(answer)})` });
  });
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await tap(page, '.front [data-act="addr-open"]');
  const lookUp = async () => {
    await page.fill('#addr-in', 'a test lookup');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
    await page.waitForSelector('form[data-form="addr"] [role="status"], .door-place, .notice', { timeout: 8000 }).catch(() => {});
  };
  await lookUp();
  check('Address on the first page: a place it can’t settle says so in one line and keeps the ZIP box', (await text(page, 'form[data-form="addr"] [role="status"]')) === 'We couldn’t tell which place that is. Try your ZIP.' && !!(await page.$('#zip')), await text(page, 'form[data-form="addr"] [role="status"]'));
  check('Address on the first page: with no ZIP typed, the address goes as typed', asked[0] === 'a test lookup', asked.join(' | '));
  answer = geoFor('25', 'Cambridge', 7, 2);
  await lookUp();
  check('Address on the first page: a state we don’t cover says so', /We don’t cover Massachusetts yet/.test(await text(page, '.notice')), await text(page, '.notice'));
  await tap(page, '.front [data-act="addr-open"]');
  answer = geoFor('08', 'Aurora', 6, 28, 'TEST THREE, AURORA, CO, 80247');
  await lookUp();
  await page.waitForSelector('.door-place', { timeout: 15000 });
  const found = 'Found: Test Three, Aurora, CO 80247 Not it? Try again';
  check('Address on the first page: Aurora, Colorado shows under the ZIP box, then what the Census found', /^Aurora, Colorado/.test(await text(page, '.door-place span')) && (await text(page, '.door-found')) === found, `${await text(page, '.door-place span')} | ${await text(page, '.door-found')}`);
  const said = await turnsUp(page, '.toast', /address|district/i);
  check('Address on the first page: no toast; the address link steps aside', !said && !(await page.$('.front [data-act="addr-open"]')), said);
  check('Address on the first page: focus moves on to step 2', (await focusedFk(page)) === 'su-h', await focusedFk(page));
  await shot(page, '00e-address-found');
  // Not it? Try again: the form with what was typed, and the lookup again from there.
  await tap(page, '.front [data-act="addr-again"]');
  check('Address on the first page: Not it? Try again reopens the form with what you typed', (await page.inputValue('#addr-in').catch(() => '')) === 'a test lookup' && !(await page.$('.door-found')));
  const n0 = asked.length;
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-found', { timeout: 15000 }).catch(() => {});
  check('Address on the first page: and asks the Census again', asked.length > n0 && (await text(page, '.door-found')) === found, `${n0} then ${asked.length}`);
  const cov = Number(((await sheetTop(page)).mine.match(/of your (\d+) races?/) || [])[1]);
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const m = Number(((await text(page, '.bar-txt')).match(/of (\d+)/) || [])[1]);
  check('Address on the first page: the sources sheet’s count was the ballot’s, districts set', cov > 0 && cov === m, `${cov} vs ${m}`);
  const kept = await text(page, '.addrbox .addr-set');
  // Senate District 28 isn't one of Aurora's (SD-27, SD-29), so that question reads "Not on your ballot" and the line doesn't name it.
  check('Address on the first page: the ballot keeps what was set, in the address box, naming only races it put on the ballot', kept === AURORA_SET && !/Set from|districts/i.test(await text(page, '.mast')), kept);
  check('Address on the first page: the box still shows what was found this visit', (await text(page, '.addrbox .addr-found')) === found);
  check('Address on the first page: District 6 puts Aurora’s U.S. House race on the ballot, no longer a maybe', !!(await page.$('#i-co-us-house-6')) && !/Maybe on your ballot/.test(await text(page, '#i-co-us-house-6')), await text(page, '#i-co-us-house-6'));
  noErrors(page, 'Address on the first page');
  await ctx.close();
}
// 63120 is the City of St. Louis and Pine Lawn, in St. Louis County (review of #46, Oct 29). The ZIP alone asks
// which; an address settles it by the Census's county code (29510 the City, 29189 the County, both "St. Louis"),
// on the first page and on a City ballot, which moves to Missouri's statewide races with the picks they share.
// Census is answered here, with made-up addresses.
{
  const stl = (city) => ({ result: { addressMatches: [{ matchedAddress: city ? 'TEST ONE, ST LOUIS, MO, 63120' : 'TEST TWO, PINE LAWN, MO, 63120', geographies: {
    States: [{ STATE: '29' }], 'Incorporated Places': [{ BASENAME: city ? 'St. Louis' : 'Pine Lawn' }], '119th Congressional Districts': [{ BASENAME: '1' }],
    Counties: [city ? { GEOID: '29510', STATE: '29', COUNTY: '510', NAME: 'St. Louis city', BASENAME: 'St. Louis' } : { GEOID: '29189', STATE: '29', COUNTY: '189', NAME: 'St. Louis County', BASENAME: 'St. Louis' }] } }] } });
  const route = async (page, box) => page.route('https://geocoding.geo.census.gov/**', (r) => {
    const cb = new URL(r.request().url()).searchParams.get('callback');
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(box.answer)})` });
  });
  const lookUp = async (page, open) => {
    await tap(page, open);
    await page.fill('#addr-in', 'a test lookup');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
  };
  const OUT = 'Your address is in St. Louis County, outside the City of St. Louis, so here are Missouri’s statewide races.';
  {
    // The ZIP alone: the City, Pine Lawn (the state's races) or not sure (the same, saying the ZIP is split).
    const { ctx, page } = await newPage();
    const box = { answer: stl(true) };
    await route(page, box);
    await openZip(page, '63120');
    await page.waitForSelector('[data-fk="cp-outside"]', { timeout: 15000 });
    check('St. Louis 63120: the ZIP asks between the City and Pine Lawn, never opening the City', !!(await page.$('[data-fk="cp-st-louis-city-mo"]')) && (await partsText(page, '[data-fk="cp-outside"]')) === 'Pine Lawn, in St. Louis County Missouri’s statewide races only, for now' && !(await page.$('.door-place')), await text(page, '.choose'));
    check('St. Louis 63120: "I’m not sure" starts with the statewide races', /Start with Missouri’s statewide races/.test(await text(page, '[data-fk="cp-unsure"]')), await text(page, '[data-fk="cp-unsure"]'));
    await tap(page, '[data-fk="cp-unsure"]');
    await page.waitForSelector('#door .cov-card', { timeout: 15000 });
    const card = await partsText(page, '#door .cov-card');
    check('St. Louis 63120: not sure, the card says the ZIP is split and offers the address, never "your city is in"', /^Missouri, statewide races only/.test(await text(page, '.door-place')) && /^63120 is split between the City of St\. Louis and Pine Lawn, in St\. Louis County\. Here now: Missouri’s statewide races, the same for both, with picks from \d+ of \d+ sources\. Live in the City of St\. Louis\? Use your address and we’ll open its ballot\. Use my address/.test(card) && !/guide now|Ask Kevin/.test(card), card);
    await lookUp(page, '#door [data-fk="cov-addr"]');
    await page.waitForSelector('.door-found', { timeout: 15000 });
    check('St. Louis 63120: a City address from there opens the City', /^St\. Louis/.test(await text(page, '.door-place span')) && !(await page.$('.addr-moved')), await text(page, '.door-place'));
    noErrors(page, 'St. Louis 63120 not sure');
    await ctx.close();
  }
  {
    // From the place question, a Pine Lawn address: the statewide races, saying why, and the card asks for the town.
    const { ctx, page } = await newPage();
    const box = { answer: stl(false) };
    await route(page, box);
    await openZip(page, '63120');
    await page.waitForSelector('[data-fk="cp-outside"]', { timeout: 15000 });
    await lookUp(page, '.choose [data-act="addr-open"]');
    await page.waitForSelector('.door-found', { timeout: 15000 });
    check('St. Louis 63120: a County address from the place question gets the statewide races and says why', /^Missouri, statewide races only/.test(await text(page, '.door-place')) && (await text(page, '.door-where .addr-moved')) === OUT, `${await text(page, '.door-place')} | ${await text(page, '.addr-moved')}`);
    check('St. Louis 63120: its card asks for the town, not "split" or "your city is in"', /^Your city’s races aren’t in the guide yet\./.test(await partsText(page, '#door .cov-card')) && !!(await page.$('#door [data-act="cov-ask"]')), await partsText(page, '#door .cov-card'));
    noErrors(page, 'St. Louis 63120 County address');
    await ctx.close();
  }
  {
    // A City ballot, then a Pine Lawn address: the ballot moves to the statewide races, keeping the pick they share.
    const { ctx, page } = await newPage();
    const box = { answer: stl(false) };
    await route(page, box);
    await openZip(page, '63120');
    await page.waitForSelector('[data-fk="cp-st-louis-city-mo"]', { timeout: 15000 });
    await tap(page, '[data-fk="cp-st-louis-city-mo"]');
    await throughSetup(page);
    check('St. Louis 63120: picking the City opens its ballot', !!(await page.$('#i-stlcity-recorder-deeds')), await text(page, '.mast'));
    await openRow(page, 'mo-amendment-3');
    await tap(page, '#i-mo-amendment-3 [data-act="pick"][data-v="YES"]');
    await lookUp(page, '.addrbox [data-act="addr-open"]');
    await page.waitForSelector('.addrbox .addr-moved', { timeout: 15000 });
    check('St. Louis 63120: a County address moves the ballot to the statewide races and says why, with the pick kept', (await text(page, '.addrbox .addr-moved')) === `${OUT} We kept your pick for a race on both ballots.`
      && !(await page.$('#i-stlcity-recorder-deeds')) && !(await page.$('#i-mo-us-house-1')) && /Missouri/.test(await text(page, '.mast .place')), `${await text(page, '.addrbox .addr-moved')} | ${await text(page, '.mast .place')}`);
    check('St. Louis 63120: the moved ballot still shows what the Census found, this visit', /^Found: TEST TWO, PINE LAWN/i.test(await text(page, '.addrbox .addr-found')), await text(page, '.addrbox .addr-found'));
    check('St. Louis 63120: the shared pick came along', !(await page.$('#i-mo-amendment-3[data-undecided]')) && !!(await page.$('#i-mo-amendment-3')), await text(page, '#i-mo-amendment-3'));
    check('St. Louis 63120: the moved ballot’s card asks for the town, never "your city is in"', /^Your city’s races aren’t in the guide yet\./.test(await partsText(page, '#r-restore .cov-card')), await partsText(page, '#r-restore .cov-card'));
    await page.reload();
    await page.waitForSelector('#plan', { timeout: 15000 });
    check('St. Louis 63120: after a reload it stays the statewide ballot, still not "your city is in"', !(await page.$('#i-stlcity-recorder-deeds')) && /^Your city’s races aren’t in the guide yet\./.test(await partsText(page, '#r-restore .cov-card')) && !(await page.$('.addr-moved')), await partsText(page, '#r-restore .cov-card'));
    noErrors(page, 'St. Louis 63120 moved ballot');
    await ctx.close();
  }
  {
    // Review of #71, Nov 1: 90810 is Long Beach's and Los Angeles's, and Long Beach marks its Carson side. Not
    // sure which, the card names all three and never says "your city is in", though Los Angeles doesn't mark it.
    // Review of #80: the card's promise holds on the ballot too, where a Los Angeles address opens Los Angeles.
    const { ctx, page } = await newPage();
    await route(page, { answer: { result: { addressMatches: [{ matchedAddress: 'TEST FIVE, LOS ANGELES, CA, 90810', geographies: {
      States: [{ STATE: '06' }], 'Incorporated Places': [{ BASENAME: 'Los Angeles' }], '119th Congressional Districts': [{ BASENAME: '44' }],
      Counties: [{ GEOID: '06037', STATE: '06', COUNTY: '037', NAME: 'Los Angeles County', BASENAME: 'Los Angeles' }] } }] } } });
    await openZip(page, '90810');
    await page.waitForSelector('[data-fk="cp-outside"]', { timeout: 15000 });
    check('Long Beach 90810: the ZIP asks between Long Beach, Los Angeles and Carson', !!(await page.$('[data-fk="cp-long-beach-ca"]')) && !!(await page.$('[data-fk="cp-los-angeles-ca"]')) && /^Carson/.test(await partsText(page, '[data-fk="cp-outside"]')), await text(page, '.choose'));
    await tap(page, '[data-fk="cp-unsure"]');
    await page.waitForSelector('#door .cov-card', { timeout: 15000 });
    const card = await partsText(page, '#door .cov-card');
    check('Long Beach 90810: not sure, the card names all three and offers the address, never "your city is in"', /^90810 is split between (Long Beach, Los Angeles|Los Angeles, Long Beach) and Carson\. Here now: California’s statewide races, the same for all, with picks from \d+ of \d+ sources\. Live in (Long Beach or Los Angeles|Los Angeles or Long Beach)\? Use your address and we’ll open your city’s ballot\. Use my address/.test(card) && !/guide now|Ask Kevin/.test(card), card);
    await throughSetup(page);
    check('Long Beach 90810: not sure, the ballot is the statewide races, its card offering the address', !(await page.$('#i-la-city-mayor')) && !!(await page.$('#r-restore .cov-card [data-fk="cov-addr"]')), await partsText(page, '#r-restore .cov-card'));
    await lookUp(page, '#r-restore [data-fk="cov-addr"]');
    await page.waitForSelector('#i-la-city-mayor', { timeout: 15000 });
    check('Long Beach 90810: a Los Angeles address from the ballot’s card opens Los Angeles’s ballot and says why', /^Your address is in [^.]*Los Angeles[^.]*, so here is its ballot\./.test(await text(page, '.addrbox .addr-moved')) && !(await page.$('#i-lbccd-area-5, #r-restore [data-fk="cov-addr"]')), `${await text(page, '.addrbox .addr-moved')} | ${await text(page, '.mast .place')}`);
    noErrors(page, 'Long Beach 90810 not sure');
    await ctx.close();
  }
}
// A DC ward's ZIP: nothing on the ballot turns on the address, so there is no address box before a
// lookup; after one from the first page, the box holds only what was found, this visit; after a
// reload there is no box again. Census is answered here, with a made-up address.
{
  const { ctx, page } = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST FOUR, WASHINGTON, DC, 20016', geographies: {
    States: [{ STATE: '11' }], 'Incorporated Places': [{ BASENAME: 'Washington' }], '119th Congressional Districts': [{ BASENAME: '98' }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: '3' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await openBallot(page, '20016');
  const box = await turnsUp(page, '.addrbox');
  check('DC ward: before a lookup, no address box', !box, box);
  await page.evaluate(() => localStorage.clear());
  await openZip(page, '20016');
  await page.waitForSelector('.door-place', { timeout: 15000 });
  await tap(page, '.front [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-found', { timeout: 15000 });
  await plainSetup(page);
  await page.waitForSelector('#plan', { timeout: 15000 });
  const found = 'Found: Test Four, Washington, DC 20016 Not it? Try again';
  check('DC ward: after a lookup, the box holds only what was found, no "the rest"', (await text(page, '.addrbox')) === found && !(await page.$('.addrbox .addr-n, .addrbox .addr-set, .addrbox .row-btns')), await text(page, '.addrbox'));
  await tap(page, '.addrbox [data-act="addr-again"]');
  check('DC ward: Not it? Try again opens the form in the box', !!(await page.$('.addrbox form[data-form="addr"]')) && (await page.inputValue('#addr-in')) === 'a test lookup');
  await tap(page, '.addrbox [data-act="addr-close"]');
  check('DC ward: Cancel brings back what was found', (await text(page, '.addrbox')) === found, await text(page, '.addrbox'));
  await page.waitForTimeout(400);
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(150);
  const again = await turnsUp(page, '.addrbox');
  check('DC ward: after a reload, no address box, as before the lookup', !again && !/test four|a test lookup/i.test((await savedVG(page)) || ''), again);
  noErrors(page, 'DC ward address');
  await ctx.close();
}

// Several Census matches (Kevin, Oct 20: "did I select the right address?"): "Which one is yours?",
// one button each, and the one tapped is the one applied. A miss says so, with what you typed kept.
// Census is answered here, with made-up addresses.
{
  const { ctx, page } = await newPage();
  const m = (matched, cd, upper, lower) => ({ matchedAddress: matched, geographies: {
    States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: String(cd) }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: String(upper) }], '2024 State Legislative Districts - Lower': [{ BASENAME: String(lower) }] } });
  let matches = [];
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify({ result: { addressMatches: matches } })})` });
  });
  await openBallot(page, '78704');
  const submit = async () => {
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
    await page.waitForSelector('.addrbox .addr-which, .addrbox .addr-found, form[data-form="addr"] [role="status"]', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(150);
  };
  // A miss: nothing found, one line, and the address still in the box.
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await submit();
  check('Address miss: says the Census couldn’t find it, and keeps what you typed', (await text(page, 'form[data-form="addr"] [role="status"]')) === 'The Census lookup couldn’t find that address. Try adding the city and ZIP.' && (await page.inputValue('#addr-in')) === 'a test lookup' && !(await page.$('.addr-found')), await text(page, 'form[data-form="addr"] [role="status"]'));
  // Several: one button each, the same address once.
  matches = [m('TEST ONE, AUSTIN, TX, 78704', 37, 14, 49), m('TEST ONE, AUSTIN, TX, 78704', 37, 14, 49), m('TEST TWO, AUSTIN, TX, 78745', 35, 21, 50)];
  await submit();
  const opts = await page.$$eval('.addrbox .addr-which [data-act="addr-which"]', (els) => els.map((e) => e.textContent.trim()));
  check('Several matches: "Which one is yours?" with one button each, the same address once', (await text(page, '.addrbox .addr-which #aw-h')) === 'Which one is yours?' && opts.join(' | ') === 'Test One, Austin, TX 78704 | Test Two, Austin, TX 78745' && (await text(page, '.addrbox [data-fk="aw-none"]')) === 'None of these', opts.join(' | '));
  check('Several matches: focus on the first', (await focusedFk(page)) === 'aw-0', await focusedFk(page));
  check('Several matches: nothing set yet', !(await page.$('.addrbox .addr-set')) && /^\d+ races depend on your address\./.test(await text(page, '.addrbox .addr-n')));
  await shot(page, '04e-which-address');
  const bigEnough = await small44(page, '.addrbox .addr-which');
  check('Several matches: every button is a full-size tap', bigEnough.length === 0, bigEnough.join(', '));
  await tap(page, '.addrbox [data-act="addr-again"]');
  check('Several matches: None of these brings back the form with what you typed', (await page.inputValue('#addr-in').catch(() => '')) === 'a test lookup' && !(await page.$('.addr-which')));
  await submit();
  await tap(page, '.addrbox [data-act="addr-which"][data-i="1"]');
  await page.waitForSelector('.addrbox .addr-found', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(150);
  check('Several matches: the one tapped is the one found', (await text(page, '.addrbox .addr-found')) === 'Found: Test Two, Austin, TX 78745 Not it? Try again', await text(page, '.addrbox .addr-found'));
  check('Several matches: and its districts are the ones set', (await text(page, '.addrbox .addr-set')) === 'Set from your address: State Senator, District 21 · State Representative, District 50.', await text(page, '.addrbox .addr-set'));
  check('Several matches: Senate District 21 puts that race on the ballot, no longer a maybe', !!(await page.$('#i-tx-senate-21')) && !/Maybe on your ballot/.test(await text(page, '#i-tx-senate-21')), await text(page, '#i-tx-senate-21'));
  await page.waitForTimeout(400);
  check('Several matches: neither address is saved', !/test (one|two)|a test lookup/i.test((await savedVG(page)) || ''));
  noErrors(page, 'Several matches');
  await ctx.close();
}
// The first page, several matches: the list, then the one tapped opens its ballot.
{
  const { ctx, page } = await newPage();
  const m = (matched, zip, cd) => ({ matchedAddress: matched, geographies: {
    States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], 'ZIP Code Tabulation Areas': [{ ZCTA5: zip }], '119th Congressional Districts': [{ BASENAME: String(cd) }] } });
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify({ result: { addressMatches: [m('TEST ONE, AUSTIN, TX, 78704', '78704', 37), m('TEST TWO, AUSTIN, TX, 78745', '78745', 35)] } })})` });
  });
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  await tap(page, '.front [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.front .addr-which', { timeout: 8000 }).catch(() => {});
  check('First page, several matches: Which one is yours?', (await page.$$('.front [data-act="addr-which"]')).length === 2);
  await tap(page, '.front [data-act="addr-which"][data-i="1"]');
  await page.waitForSelector('.door-found', { timeout: 15000 }).catch(() => {});
  check('First page, several matches: the one tapped opens its ballot and shows under the place line', /^Austin, Texas · 78745/.test(await text(page, '.door-place span')) && (await text(page, '.door-found')) === 'Found: Test Two, Austin, TX 78745 Not it? Try again', `${await text(page, '.door-place span')} | ${await text(page, '.door-found')}`);
  noErrors(page, 'First page, several matches');
  await ctx.close();
}

// Nav review, Oct 20: "Next" walks the page in its own order, from the first thing on it (LA's U.S.
// House question), one row open at a time. Since the flow (Oct 20) it is the menu's "Next up": the
// sheet's at 380px, the rail's at 1280px.
for (const width of [380, 1280]) {
  const { ctx, page } = await newPage({ viewport: { width, height: 900 } });
  await openBallot(page, '90004');
  const all = await page.evaluate(() => [...document.querySelectorAll('.ledger .row[data-item], .ledger .row[data-q]')].map((e) => e.id));
  await page.evaluate(() => window.scrollTo(0, 0));
  const opened = [];
  let oneAtATime = true;
  for (let i = 0; i < 8; i++) {
    await next(page);
    const open = await page.$$eval('.ledger .row.is-open', (els) => els.map((e) => e.id));
    if (open.length !== 1) oneAtATime = false;
    opened.push(open[open.length - 1] || '');
  }
  const idx = opened.map((id) => all.indexOf(id));
  check(`Next at ${width}px: starts at the first thing on the page, the U.S. House question`, /^q-/.test(opened[0]) && (await page.evaluate((id) => !!document.querySelector(`#${id}[data-q^="federal|"]`), opened[0])), opened[0]);
  check(`Next at ${width}px: eight taps open eight different rows, in page order`, new Set(opened).size === 8 && idx.every((v, i) => v >= 0 && (!i || v > idx[i - 1])), opened.join(' > '));
  check(`Next at ${width}px: a jump closes the row that was open`, oneAtATime);
  // A jump into another section from the cheat sheet closes the row left open here, too.
  await tap(page, '[data-act="cheat"]');
  await page.waitForSelector('#cheat');
  const mLine = await page.evaluate(() => { const r = document.querySelector('#cheat tr[data-cs^="ca-prop"]'); return r && r.dataset.cs; });
  if (mLine) await tap(page, `#cheat tr[data-cs="${mLine}"]`);
  const after = await page.$$eval('.ledger .row.is-open', (els) => els.map((e) => e.id));
  check(`Next at ${width}px: a cheat-sheet jump to a measure leaves only that row open`, !!mLine && after.length === 1 && after[0] === `i-${mLine}`, after.join(', '));
  noErrors(page, `Next at ${width}px`);
  await ctx.close();
}

// Review, Oct 20: on Austin, Next opened the folded "Other school districts that touch Austin" races
// one by one (seven taps through Round Rock, Pflugerville and Leander ISD). The fold says "Open only
// if one of them is yours", so Next passes it by while it is closed and goes on to the measures.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  await page.evaluate(() => window.scrollTo(0, 0));
  const opened = [];
  for (let i = 0; i < 45; i++) {
    await next(page);
    const o = await page.$$eval('.ledger .row.is-open', (els) => els.map((e) => `${e.dataset.fold ? 'fold:' : ''}${e.dataset.item || `q:${e.dataset.q}`}`));
    opened.push(o.join('+'));
    if (o.some((k) => /^tx-austin-prop/.test(k))) break;
  }
  const inFold = opened.filter((k) => k.startsWith('fold:'));
  check('Next on Austin: never opens a race inside the closed "Other school districts" fold', inFold.length === 0, inFold.join(', '));
  check('Next on Austin: goes on past the fold to the measures', opened.some((k) => /^tx-austin-prop/.test(k)) && !(await page.$('.grp.oth [aria-expanded="true"]')), opened.slice(-4).join(' > '));
  noErrors(page, 'Next on Austin');
  await ctx.close();
}

// Walks, Oct 20: a cheat-sheet line for an unanswered district question was dead. It now goes back
// to the ballot with that question open.
{
  const { ctx, page } = await newPage();
  await openBallot(page, '32801');
  await tap(page, '[data-act="cheat"]');
  await page.waitForSelector('#cheat');
  const key = await page.evaluate(() => { const r = document.querySelector('#cheat tr[data-q]'); return r && r.dataset.q; });
  check('Orlando cheat sheet: an unanswered district line is a tap ("Pick your district")', !!key && /Pick your district/.test(await text(page, `#cheat tr[data-q="${key}"]`)) && (await page.getAttribute(`#cheat tr[data-q="${key}"]`, 'data-act')) === 'goto', key || 'no line');
  if (key) {
    await tap(page, `#cheat tr[data-q="${key}"]`);
    check('Orlando cheat sheet: tapping it reopens that question on the ballot', !(await page.$('#cheat')) && !!(await page.$(`.row[data-q="${key}"].is-open`)));
  }
  noErrors(page, 'Cheat sheet district line');
  await ctx.close();
}

/* ---------- crash reports (Kevin, Oct 21: "I would love error logging") ----------
   A production build with VITE_SENTRY_DSN fetches Sentry's client (sentry.ts) once the page has loaded and
   gone idle. These checks catch its envelopes before they leave (catchCrash) and read them. What must never
   go: the address typed or the one the Census found, anything about the Census lookup, a save link (hash
   or words), the IP, breadcrumbs. scrub.ts holds the rules; tests/model-ledger.mjs checks them without a
   browser. A build without the DSN has no client: then these skip, unless SENTRY_E2E=1 (CI, ship.sh). */
const CRASH_CHUNK = /\/assets\/sentry-[\w-]+\.js(?:\?|$)/;
const NEED_CRASH = process.env.SENTRY_E2E === '1';
let crashSkipSaid = false;
/* Catch every envelope, answer 200 (so the page counts it as received) and keep its three lines. */
async function catchCrash(page) {
  const list = [];
  await page.route(isSentry, (route) => {
    const body = route.request().postData() || '';
    const lines = body.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
    list.push({ body, head: lines[0] || {}, event: lines[2] || {} });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: (lines[0] || {}).event_id || '' }) });
  });
  return list;
}
/* Before a page loads: resolves true once the client's chunk has arrived (and had a moment to start),
   false when this build never asks for it. */
const watchCrashClient = (page) => page.waitForRequest((r) => CRASH_CHUNK.test(r.url()), { timeout: 15000 })
  .then(async (r) => { await r.response(); await page.waitForTimeout(500); return true; })
  .catch(() => false);
function noCrashClient(label) {
  if (NEED_CRASH) { check(`${label}: the build loads its crash-report client`, false, 'no sentry chunk was fetched: build with VITE_SENTRY_DSN set (CI and ship.sh use a test DSN)'); return; }
  if (!crashSkipSaid) console.log('SKIP  Crash reports: this build has no VITE_SENTRY_DSN, so no client to check (CI and scripts/ship.sh build with a test one; SENTRY_E2E=1 makes this a failure)');
  crashSkipSaid = true;
}
/* An uncaught error, thrown from the page itself. Every message says "On purpose", so noErrors can let it by. */
const throwOnPage = (page, msg) => page.addScriptTag({ content: `setTimeout(function () { throw new Error(${JSON.stringify(msg)}); }, 0);` });
const forgive = (page) => { page.errors = page.errors.filter((e) => !/On purpose/.test(e)); };
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
}
const TEST_ONE = { result: { addressMatches: [{ matchedAddress: 'TEST ONE, AUSTIN, TX, 78704', coordinates: { x: -97.7431, y: 30.2672 }, geographies: {
  States: [{ STATE: '48' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: '37' }],
  '2024 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2024 State Legislative Districts - Lower': [{ BASENAME: '49' }] } }] } };
const ADDRESS = /testing lane|testing%20lane|testing\+lane|test one/i;
// The address, then errors that mention it (as typed, as the Census found it, URL-encoded): nothing goes.
// Then a plain error: exactly one report, with nothing about the address or the Census in it, no user, no
// breadcrumbs, the page as its origin and path, and Sentry told never to fill in the IP.
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(TEST_ONE)})` });
  });
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await ready)) noCrashClient('Crash reports');
  else {
    const html = await (await page.request.get(`${BASE}/`)).text();
    const main = ((html.match(/<script[^>]+src="([^"]+)"/) || [])[1]) || '';
    const mainJS = main ? await (await page.request.get(new URL(main, `${BASE}/`).href)).text() : '';
    check('Crash reports: nothing about Sentry in the page itself; its client is a chunk of its own', !!mainJS && !/sentry/i.test(html) && !/sentry\.javascript\.browser/.test(mainJS) && /import\("\.\/sentry-[\w-]+\.js"\)/.test(mainJS), main);
    const t = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const r = performance.getEntriesByType('resource').find((e) => /\/assets\/sentry-/.test(e.name));
      return { load: nav ? nav.loadEventEnd : 0, chunk: r ? r.startTime : -1 };
    });
    check('Crash reports: the client is fetched only after the page’s load event', t.chunk > 0 && t.load > 0 && t.chunk >= t.load, JSON.stringify(t));
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', '12 Testing Lane');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
    await page.waitForSelector('.addrbox .addr-found', { timeout: 8000 });
    await throwOnPage(page, 'On purpose: the lookup for 12 Testing Lane broke');
    await throwOnPage(page, 'On purpose: Found Test One, Austin, TX 78704');
    await throwOnPage(page, 'On purpose: q=12%20Testing%20Lane&benchmark=Public_AR_Current');
    await throwOnPage(page, 'On purpose: 12\tTesting\tLane, with tabs');
    await throwOnPage(page, 'On purpose: the point was 30.2672');
    await page.waitForTimeout(800);
    const none = crash.length;
    await throwOnPage(page, 'On purpose: a plain crash');
    await until(() => crash.length > none);
    await page.waitForTimeout(800);
    check('Crash reports: an error that mentions the address (as typed, as the Census found it, URL-encoded, with tabs) or where it is, sends nothing', none === 0, crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | '));
    const c = crash[0] || { body: '', event: {} };
    check('Crash reports: then a plain error sends exactly one report, with no address and no "census" in it', crash.length === 1 && /On purpose: a plain crash/.test(c.body) && !ADDRESS.test(c.body) && !/census/i.test(c.body), `${crash.length}: ${c.body.slice(0, 300)}`);
    const ev = c.event;
    check('Crash reports: no user, no IP, no breadcrumbs; the page is its origin and path; Sentry is told never to fill in the IP', !('user' in ev) && !('breadcrumbs' in ev) && !/ip_address|\{\{auto\}\}/.test(c.body)
      && ev.request && ev.request.url === `${BASE}/` && ev.sdk && ev.sdk.settings && ev.sdk.settings.infer_ip === 'never', JSON.stringify(ev.request));
    check('Crash reports: only the three integrations, and the build’s release', ev.sdk && JSON.stringify(ev.sdk.integrations) === '["GlobalHandlers","Dedupe","LinkedErrors"]' && /^([0-9a-f]{7}|dev)$/.test(ev.release || ''), `${JSON.stringify(ev.sdk && ev.sdk.integrations)} ${ev.release}`);
  }
  forgive(page);
  noErrors(page, 'Crash reports, the address');
  await ctx.close();
}
// A save link: the app clears the hash once the link opens, so it is put back here (as on a page that kept
// it), then errors carry it in their message, in the page's address and in a script's own address. Nothing
// of the link goes: no "#", none of its text; the page is its origin and path.
{
  const OLD = '#v1~DC~dc-ward-1~20010~l0g49h8j.it941rdf.3z3i9P.ik2ysP.1rq6ag1n~~l0g49T2xkIGxpbmsgbm90ZQ~';
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  await page.route(`${BASE}/crash-probe.js*`, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'setTimeout(function () { throw new Error("On purpose: from a script with a save link in its address"); }, 0);' }));
  const ready = watchCrashClient(page);
  await page.goto(`${BASE}/?today=${TODAY}${OLD}`);
  await page.waitForSelector('#plan', { timeout: 15000 });
  if (!(await ready)) noCrashClient('Crash reports, a save link');
  else {
    await page.evaluate((h) => history.replaceState(history.state, '', `${location.pathname}${location.search}${h}`), OLD);
    await throwOnPage(page, `On purpose: could not read ${OLD.slice(1)}`);
    await throwOnPage(page, 'On purpose: at ' + `${BASE}/?today=${TODAY}${OLD}`);
    await page.addScriptTag({ url: `/crash-probe.js?today=${TODAY}${OLD}` });
    await until(() => crash.length >= 3);
    await page.waitForTimeout(500);
    const all = crash.map((c) => c.body).join('\n');
    check('Crash reports: a save link in the message, the page’s address or a script’s address: the reports carry no "#" and none of its text', crash.length === 3 && !/#|v1~|dc-ward-1~|l0g49|T2xk|today=/.test(all), all.slice(0, 400));
    check('Crash reports: the link’s words become "[save link]", and each report’s page is the origin and path', crash.some((c) => /could not read \[save link\]/.test(c.event.exception?.values?.[0]?.value || '')) && crash.every((c) => c.event.request && c.event.request.url === `${BASE}/`), crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | '));
  }
  forgive(page);
  noErrors(page, 'Crash reports, a save link');
  await ctx.close();
}
// The Census can't be reached: the lookup fails the way it always has, and nothing goes to Sentry; the next
// plain crash goes alone, with neither the Census nor the address in it.
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  let asked = 0;
  await page.route('https://geocoding.geo.census.gov/**', (route) => { asked++; return route.abort(); });
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await ready)) noCrashClient('Crash reports, the Census down');
  else {
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', '12 Testing Lane');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
    await page.waitForSelector('.addrbox .addr-next', { timeout: 20000 });
    await page.waitForTimeout(800);
    const none = crash.length;
    await throwOnPage(page, 'On purpose: after the lookup failed');
    await until(() => crash.length > none);
    await page.waitForTimeout(500);
    check('Crash reports: with the Census unreachable, the lookup fails as before and sends nothing', asked > 0 && none === 0 && (await text(page, 'form[data-form="addr"] [role="status"]')) === 'The Census lookup didn’t answer.', `${asked} asked, ${none} sent`);
    check('Crash reports: the next plain crash goes alone, without the Census or the address', crash.length === 1 && !/census/i.test(crash[0].body) && !ADDRESS.test(crash[0].body), crash.map((c) => c.body.slice(0, 200)).join(' | '));
  }
  page.errors = page.errors.filter((e) => !/Failed to load resource|ERR_FAILED/.test(e));
  forgive(page);
  noErrors(page, 'Crash reports, the Census down');
  await ctx.close();
}
// A control's own crash: the tap handler catches it (main.ts fire()), so the window never sees it, and it
// still reaches Sentry; Report a problem then names that crash report by its id.
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await ready)) noCrashClient('Crash reports, a tap');
  else {
    await page.addScriptTag({ content: 'window.print = function () { throw new Error("On purpose: printing broke"); };' });
    await tap(page, '[data-act="cheat"]');
    await page.waitForSelector('#cheat');
    await tap(page, '#cheat [data-act="print"]');
    await until(() => crash.length > 0);
    await page.waitForTimeout(300);
    const ex = ((crash[0] || { event: {} }).event.exception?.values || []).at(-1) || {};
    check('Crash reports: a crash inside a tap, caught by the tap handler, still reaches Sentry', crash.length === 1 && ex.value === 'On purpose: printing broke' && ex.mechanism && ex.mechanism.type === 'generic' && ex.mechanism.handled === true, JSON.stringify(ex).slice(0, 300));
    await openReport(page);
    await page.waitForSelector('.sheet-panel.shelf[data-kind="report"]');
    const along = await alongOf(page);
    const id = (crash[0] || { head: {} }).head.event_id || 'none';
    check('Crash reports: Report a problem lists the error and names the crash report it sent, by its id', along.at(-1) === `Crash report: ${id}` && along.some((l) => /^Error the page caught: Error: On purpose: printing broke/.test(l)), along.slice(-2).join(' | '));
  }
  forgive(page);
  noErrors(page, 'Crash reports, a tap');
  await ctx.close();
}
// An address typed but never looked up, an error that mentions it while the client is still on its way,
// then the box cleared and closed: once the client arrives, that waiting error still never goes (Codex,
// Oct 25: it went, when the box was only read at sending time).
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  await page.route(CRASH_CHUNK, async (route) => { await gate; await route.continue().catch(() => {}); });
  const asked = page.waitForRequest((r) => CRASH_CHUNK.test(r.url()), { timeout: 15000 }).then(() => true).catch(() => false);
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await asked)) { release(); noCrashClient('Crash reports, an address never looked up'); }
  else {
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', '12 Testing Lane');
    await throwOnPage(page, 'On purpose: still typing 12 Testing Lane');
    await page.waitForTimeout(300);
    await page.fill('#addr-in', '');
    await tap(page, '.addrbox [data-act="addr-close"]');
    const gone = !(await page.$('#addr-in'));
    release();
    await ready;
    await throwOnPage(page, 'On purpose: a plain crash after');
    await until(() => crash.length >= 1);
    await page.waitForTimeout(800);
    check('Crash reports: an error that waited for the client, mentioning an address typed but never looked up, never goes, even after the box is cleared and gone', gone && crash.length === 1 && /a plain crash after/.test(crash[0].body) && !ADDRESS.test(crash[0].body), `${gone} ${crash.length}: ${crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | ')}`);
  }
  forgive(page);
  noErrors(page, 'Crash reports, an address never looked up');
  await ctx.close();
}
// Text in the address box, never looked up, under the one rule (security review, Oct 25): whatever is in the box
// when a crash happens is private from then on, with its street line, number or not, matched anywhere. So a crash
// that mentions only the street line, a street without its number, or the whole of a half-typed street never goes;
// ordinary crashes around them still do. (A common word left in the box can drop reports: accepted.)
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await ready)) noCrashClient('Crash reports, text in the box');
  else {
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', '500 Shoal Creek Blvd, Austin TX');
    await throwOnPage(page, 'On purpose: the lookup for 500 Shoal Creek Blvd broke');
    await page.waitForTimeout(300);
    await page.fill('#addr-in', '');
    await throwOnPage(page, 'On purpose: after the box was cleared');
    await throwOnPage(page, 'On purpose: again, 500 shoal creek blvd, after it was cleared');
    await page.fill('#addr-in', 'Lamar Bl');
    await throwOnPage(page, 'On purpose: North Lamar Blvd is long');
    await page.waitForTimeout(300);
    await page.fill('#addr-in', 'Barton Springs Rd');
    await throwOnPage(page, 'On purpose: Barton Springs Rd, no number');
    await page.waitForTimeout(300);
    await page.fill('#addr-in', '');
    await throwOnPage(page, 'On purpose: the last one');
    await until(() => crash.length >= 2);
    await page.waitForTimeout(800);
    const got = crash.map((c) => c.event.exception?.values?.[0]?.value);
    check('Crash reports: text in the box (its street line, a street without its number, a half-typed street) never goes, even after the box is cleared', !crash.some((c) => /shoal|lamar|barton/i.test(c.body)), got.join(' | '));
    check('Crash reports: and the ordinary crashes around it still go', JSON.stringify(got) === JSON.stringify(['On purpose: after the box was cleared', 'On purpose: the last one']), got.join(' | '));
  }
  forgive(page);
  noErrors(page, 'Crash reports, text in the box');
  await ctx.close();
}
// A promise rejected with an object that holds picks and a note: the report says an object was thrown and
// never what it held (Codex, Oct 25: Sentry put the whole object in the report).
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  const ready = watchCrashClient(page);
  await openBallot(page, '78704');
  if (!(await ready)) noCrashClient('Crash reports, a thrown object');
  else {
    await page.addScriptTag({ content: 'Promise.reject({ picks: { "tx-governor": "Jane Q Purposeful" }, notes: { "tx-governor": "my private note" } });' });
    await until(() => crash.length >= 1);
    await page.waitForTimeout(500);
    const c = crash[0] || { body: '', event: {} };
    check('Crash reports: a rejected object holding picks and a note sends neither, only that an object was thrown', crash.length === 1 && !/Jane Q|private note|__serialized__/.test(c.body)
      && (c.event.exception?.values?.[0]?.value || '') === 'Object captured as promise rejection with keys: [not sent]' && !('extra' in c.event), c.body.slice(0, 400));
  }
  page.errors = page.errors.filter((e) => !/Jane Q|private note|Object|object/.test(e));
  noErrors(page, 'Crash reports, a thrown object');
  await ctx.close();
}
// The page's own code crashes while it starts up (here: wiring its taps throws), which leaves the page's
// bundle unusable to anything that imports it. The client imports nothing from it, so that crash, the
// worst kind, still arrives (Codex, Oct 25: it never did).
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  await page.addInitScript(() => {
    const add = Document.prototype.addEventListener;
    Document.prototype.addEventListener = function (type, ...rest) {
      if (type === 'pointerdown') { Document.prototype.addEventListener = add; throw new Error('On purpose: the page broke while starting'); }
      return add.call(this, type, ...rest);
    };
  });
  const ready = watchCrashClient(page);
  await page.goto(`${BASE}/?today=${TODAY}`);
  if (!(await ready)) noCrashClient('Crash reports, a crash at start-up');
  else {
    await until(() => crash.length >= 1);
    await page.waitForTimeout(300);
    check('Crash reports: a crash while the page’s own code starts up still arrives', crash.some((c) => (c.event.exception?.values || []).some((v) => v.value === 'On purpose: the page broke while starting')) && !(await page.$('#zip')), crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | '));
  }
  forgive(page);
  noErrors(page, 'Crash reports, a crash at start-up');
  await ctx.close();
}
// An error before the page has loaded waits for the client and goes once it starts; and a page load sends
// at most five, so one bad loop can't use up the month's shared quota.
{
  const { ctx, page } = await newPage();
  const crash = await catchCrash(page);
  await page.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { throw new Error('On purpose: before the page loaded'); }); });
  const ready = watchCrashClient(page);
  await page.goto(`${BASE}/?today=${TODAY}`);
  await page.waitForSelector('#zip');
  if (!(await ready)) noCrashClient('Crash reports, early and the cap');
  else {
    await until(() => crash.length >= 1);
    check('Crash reports: an error from before the load event waits, and goes once the client starts', crash.length === 1 && crash[0].event.exception?.values?.[0]?.value === 'On purpose: before the page loaded', crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | '));
    await page.addScriptTag({ content: 'for (var i = 1; i <= 10; i++) (function (n) { setTimeout(function () { throw new Error("On purpose: number " + n); }, n * 20); })(i);' });
    await page.waitForTimeout(2500);
    check('Crash reports: ten more errors in a row, and the page sends five in all', crash.length === 5, `${crash.length}: ${crash.map((c) => c.event.exception?.values?.[0]?.value).join(' | ')}`);
  }
  forgive(page);
  noErrors(page, 'Crash reports, early and the cap');
  await ctx.close();
}

// Where to vote (Oct 28; Kevin: "I know somewhere there's a simple google map"). A ZIP wholly in Travis gets
// Travis's own early voting map; a ZIP split across counties gets one labeled button per county until the
// address lookup names the county (the Census mocked in Williamson, no point, so no district maps); Orlando's
// lost-ballot answer is Orange County's, with its vote-by-mail line in the office card; Portland's no longer
// says to ask by 7 PM Oct 28 for a mailed replacement.
{
  const TRAVIS_EARLY = 'https://www.google.com/maps/d/viewer?mid=1t_vWJgd_BRfKnJn_fQoHE25IV2i_0Jo';
  const WILCO_EARLY = 'https://updates.electionlink.net/widgets/williamsontx/2026-11-03/Early%20Voting%20Dashboard.html';
  const { ctx, page } = await newPage();
  await openBallot(page, '78704');
  const gold = await page.getAttribute('#plan .plan-acts a.pbtn.gold', 'href');
  check('Where to vote: a Travis ZIP\u2019s early voting button opens Travis County\u2019s own map', gold === TRAVIS_EARLY && !(await page.$('#plan [data-county]')), gold);
  await ctx.close();
  const two = await newPage();
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST NORTH, AUSTIN, TX, 78729', geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Williamson' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '119th Congressional Districts': [{ BASENAME: '31' }],
    '2024 State Legislative Districts - Upper': [{ BASENAME: '5' }], '2024 State Legislative Districts - Lower': [{ BASENAME: '136' }] } }] } };
  await two.page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  // 78729 is mostly Williamson County now, so it asks which Austin page to open: the Travis one.
  await openZip(two.page, '78729');
  await two.page.waitForSelector('.choose', { timeout: 15000 });
  check('Where to vote: a ZIP split by county asks which county, with each page’s own county under its name', /is split between counties/.test(await text(two.page, '#which-h')) && (await two.page.$$eval('.choose .opt small', (els) => els.slice(0, 2).map((e) => e.textContent.trim()))).join('|') === 'Travis County|Williamson County', await text(two.page, '.choose'));
  check('Where to vote: "I’m not sure" on a county-split ZIP opens the Travis page alone, never "Austin or Austin"', (await two.page.getAttribute('[data-fk="cp-unsure"]', 'data-ids')) === 'austin-tx' && /Travis County part/.test(await text(two.page, '[data-fk="cp-unsure"]')), await text(two.page, '[data-fk="cp-unsure"]'));
  await tap(two.page, '.choose [data-fk="cp-austin-tx"]');
  await throughSetup(two.page);
  await two.page.waitForTimeout(150);
  const counties = await two.page.$$eval('#plan [data-county]', (els) => els.map((e) => `${e.classList.contains('gold') ? 'gold' : 'line'} ${e.textContent.trim()}`));
  check('Where to vote: a ZIP split across counties shows one labeled button per county, Travis first', counties.join('|') === 'gold Travis County|line Williamson County|line Hays County' && /in your county:$/.test(await text(two.page, '#plan .plan-cty')), `${counties.join('|')} / ${await text(two.page, '#plan .plan-cty')}`);
  check('Where to vote: the county buttons fit at 380px', (await two.page.evaluate(() => document.documentElement.scrollWidth)) <= 380);
  await shot(two.page, 'where-to-vote-split-zip');
  await tap(two.page, '.addrbox [data-act="addr-open"]');
  await two.page.fill('#addr-in', 'a test lookup');
  await two.page.locator('form[data-form="addr"] button[type=submit]').tap();
  await two.page.waitForSelector('.addrbox .addr-found', { timeout: 8000 }).catch(() => {});
  await two.page.waitForTimeout(250);
  const wgold = await two.page.getAttribute('#plan .plan-acts a.pbtn.gold', 'href');
  check('Where to vote: once the address is in Williamson County, one button, to Williamson\u2019s early voting map', wgold === WILCO_EARLY && !(await two.page.$('#plan [data-county]')), wgold);
  noErrors(two.page, 'Where to vote, a split ZIP');
  await two.ctx.close();
  const three = await newPage();
  await openBallot(three.page, '32801');
  await tap(three.page, '[data-act="open"][data-k="whatif"]');
  await tap(three.page, '[data-act="open"][data-k="wi-no_mail_ballot_or_lost"]');
  const short = await text(three.page, '[data-k="wi-no_mail_ballot_or_lost"] + .wi-a .wi-short');
  check('Where to vote: Orlando\u2019s lost mail ballot answer is Orange County\u2019s own', /early site through Nov 1/.test(short), short);
  await tap(three.page, '[data-act="open"][data-k="bx-office"]');
  const office = await text(three.page, '.whatifs .office');
  check('Where to vote: Orange\u2019s office card labels its vote-by-mail line', /General line: 407-836-2070/.test(office) && /Vote-by-mail line: 407-836-8683/.test(office), office);
  noErrors(three.page, 'Where to vote, Orlando');
  await three.ctx.close();
  const four = await newPage();
  await openBallot(four.page, '97214');
  await tap(four.page, '[data-act="open"][data-k="whatif"]');
  await tap(four.page, '[data-act="open"][data-k="wi-no_mail_ballot_or_lost"]');
  const pdx = await text(four.page, '[data-k="wi-no_mail_ballot_or_lost"] + .wi-a .wi-short');
  check('Where to vote: Portland\u2019s lost-ballot answer no longer says to ask by Oct 28 for a mailed one', /pick it up in person/.test(pdx) && !/Oct 28/.test(pdx), pdx);
  noErrors(four.page, 'Where to vote, Portland');
  await four.ctx.close();
}

// Where to vote, part B (Oct 28): text dated to change does on its own date, and the "If something goes wrong"
// buttons open the county's own tools. Orlando on Nov 2 (after early voting): the drop-off note names only
// the elections office; its away-on-Election-Day button, "Find early voting places" until Nov 1 (dated, Oct 30),
// is "Find my polling place" and opens Orange County's polling place page, not the state's.
{
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/?today=2026-11-02`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '32801');
  await throughSetup(page);
  await tap(page, '[data-act="open"][data-k="whatif"]');
  await tap(page, '[data-act="open"][data-k="bx-n-orlando-fl"]');
  const note = await text(page, '[data-k="bx-n-orlando-fl"] + .wi-a');
  check('Where to vote B: on Nov 2, Orlando\u2019s drop-off note names only the elections office', /^Drop off a mail ballot only at the elections office/.test(note) && !/27 early voting sites/.test(note), note);
  await tap(page, '[data-act="open"][data-k="wi-away_on_election_day"]');
  const btn = await page.getAttribute('[data-k="wi-away_on_election_day"] + .wi-a .wi-acts a', 'href');
  const btnText = await text(page, '[data-k="wi-away_on_election_day"] + .wi-a .wi-acts a');
  check('Where to vote B: on Nov 2, Orlando\u2019s help button is "Find my polling place" and opens Orange County\u2019s polling place page', btn === 'https://voteorangefl.gov/find-your-polling-place/' && btnText === 'Find my polling place', `${btnText} ${btn}`);
  noErrors(page, 'Where to vote B, Orlando');
  await ctx.close();
}

// Nov 3: after "Use my address" on Election Day, the plan names the three vote centers closest to the address in
// the voter's county, with distances and directions (model/sites.ts). The Census answers with Austin City Hall's
// point (a public building; the address line is made up). Without a lookup the plan is as it was and no list loads.
{
  const { ctx, page } = await newPage();
  const sitesAsked = [];
  page.on('request', (r) => { if (/\/data\/sites-/.test(r.url())) sitesAsked.push(new URL(r.url()).pathname); });
  await page.goto(`${BASE}/?today=2026-11-03&now=12:00`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '78702');
  await throughSetup(page);
  await page.waitForTimeout(200);
  const where = await page.$$eval('#plan .plan-acts a.pbtn', (els) => els.map((e) => `${e.textContent.trim()} ${e.getAttribute('href')}`));
  check('Closest sites: before a lookup, the plan is as it was (no block) and no list loads', !(await page.$('#plan .plan-near')) && sitesAsked.length === 0 && /^Find where to vote https:\/\/www\.vote\.org\/polling-place-locator\/$/.test(where[0] || ''), `${where.join(' | ')} ${sitesAsked.join(' ')}`);
  await page.locator('#plan').screenshot({ path: path.join(SHOTS, 'closest-sites-nolookup-380.png') });
  check('Closest sites: before a lookup, the address box has no closest line', !(await page.$('.addrbox .addr-near')));
  const answer = { result: { addressMatches: [{ matchedAddress: 'TEST CITY HALL, AUSTIN, TX, 78701', coordinates: { x: -97.746669, y: 30.26496 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Travis' }], 'Incorporated Places': [{ BASENAME: 'Austin' }], '120th Congressional Districts': [{ BASENAME: '10' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '14' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '49' }],
    'Unified School Districts': [{ NAME: 'Austin Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+30.2646818', INTPTLON: '-097.7472987' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await tap(page, '.addrbox [data-act="addr-open"]');
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('#plan .plan-near li', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(200);
  const rows = await page.$$eval('#plan .plan-near li', (els) => els.map((li) => ({ name: li.querySelector('.pn-name')?.textContent || '', mi: li.querySelector('.pn-mi')?.textContent || '', href: li.querySelector('a.pn-dir')?.getAttribute('href') || '', link: li.querySelector('a.pn-dir')?.textContent || '' })));
  const miles = rows.map((r) => (/^under 0\.1 mi$/.test(r.mi) ? 0 : Number((r.mi.match(/^([\d.]+) mi$/) || [])[1])));
  check('Closest sites: after a lookup, "Closest to your address:" and three rows, nearest first', (await text(page, '#plan .plan-near-h')) === 'Closest to your address:' && rows.length === 3 && miles.every((m, i) => Number.isFinite(m) && (!i || m >= miles[i - 1])), rows.map((r) => `${r.name} ${r.mi}`).join(' | '));
  check('Closest sites: Austin City Hall, at the address, comes first', rows[0]?.name === 'Austin City Hall' && rows[0]?.mi === 'under 0.1 mi', rows[0] && `${rows[0].name} ${rows[0].mi}`);
  check('Closest sites: each Directions link is Google Maps to the site’s address, never the voter’s point', rows.every((r) => r.link === 'Directions' && r.href.startsWith('https://www.google.com/maps/dir/?api=1&destination=') && !/30\.26|97\.74|origin=/.test(r.href)), rows.map((r) => r.href).join(' '));
  check('Closest sites: "You can vote at any site in Travis County." under them', (await text(page, '#plan .plan-near-any')) === 'You can vote at any site in Travis County.');
  check('Closest sites: Travis’s list loaded once, and no other', sitesAsked.join(' ') === '/data/sites-travis-tx.json', sitesAsked.join(' '));
  const after = await page.$$eval('#plan .plan-acts a.pbtn', (els) => els.map((e) => `${e.textContent.trim()} ${e.getAttribute('href')}`));
  check('Closest sites: the where-to-vote button and the wait-times line stay', after[0] === where[0] && /See live wait times/.test(await text(page, '#plan .plan-waits')), after.join(' | '));
  check('Closest sites: nothing in all caps', (await upperCased(page)).length === 0, (await upperCased(page)).join(' | '));
  await noSideScroll(page, 'Closest sites');
  // The address box, where the voter is after a lookup, names the nearest and jumps to the block.
  const line = await text(page, '.addrbox .addr-near');
  check('Closest sites: under "Found:", "Closest vote center: Austin City Hall, under 0.1 mi. See all 3"', line === 'Closest vote center: Austin City Hall, under 0.1 mi. See all 3', line);
  const lineAt = await page.$eval('.addrbox .addr-near', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }).catch(() => false);
  check('Closest sites: the line is on screen after the lookup, and the block is not', lineAt && !(await page.$eval('#plan .plan-near', (e) => e.getBoundingClientRect().bottom > 0)), String(lineAt));
  await page.screenshot({ path: path.join(SHOTS, 'closest-sites-line-380.png') });
  await tap(page, '.addrbox [data-act="near"]');
  await page.waitForTimeout(700);
  const landed = await page.$eval('#plan .plan-near', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight / 2 && r.bottom <= window.innerHeight; });
  check('Closest sites: "See all 3" brings the block on screen, its heading focused', landed && (await focusedFk(page)) === 'plan-near', `${landed} ${await focusedFk(page)}`);
  await page.screenshot({ path: path.join(SHOTS, 'closest-sites-jump-380.png') });
  const seeTall = await page.$eval('.addrbox [data-act="near"]', (e) => Math.round(e.getBoundingClientRect().height));
  check('Closest sites: "See all 3" is a 44px tap', seeTall >= 44, String(seeTall));
  const tall = await page.$$eval('#plan .plan-near a.pn-dir', (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  check('Closest sites: each Directions link is a 44px tap', tall.length === 3 && tall.every((h) => h >= 44), tall.join(','));
  await page.locator('#plan').screenshot({ path: path.join(SHOTS, 'closest-sites-380.png') });
  await page.waitForTimeout(400);
  const stored = (await savedVG(page)) || '';
  check('Closest sites: the point is never saved or in the page’s address', !!stored && !/30\.26|97\.74|2649|7466/.test(stored) && !/30\.26|97\.74/.test(page.url()), page.url());
  await tap(page, '.addrbox [data-act="addr-again"]');
  check('Closest sites: "Not it? Try again" takes the block away, and the line with it', !(await page.$('#plan .plan-near')) && !(await page.$('.addrbox .addr-near')));
  await tap(page, '.addrbox [data-act="addr-close"]');
  check('Closest sites: Cancel brings it back with the address found', !!(await page.$('#plan .plan-near li')) && !!(await page.$('.addrbox .addr-found')) && !!(await page.$('.addrbox .addr-near')));
  await page.reload();
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForTimeout(200);
  check('Closest sites: after a reload the block is gone (the point was this visit only)', !(await page.$('#plan .plan-near')) && !(await page.$('.addrbox .addr-near')));
  noErrors(page, 'Closest sites');
  await ctx.close();
}

/* The first page's "Use my address for a more exact ballot", once the ZIP has found its ballot (the door repaints as
   it does, and a tap on the link it replaces opens nothing), then a lookup and its "Found:" line. */
async function doorLookup(page) {
  await page.waitForSelector('.door-place [data-act="rechoose"], .door-place, [data-act="setup-done"]', { timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 3 && !(await page.$('#addr-in')); i++) {
    await page.waitForSelector('[data-act="addr-open"]', { timeout: 10000 });
    await tap(page, '[data-act="addr-open"]');
    await page.waitForSelector('#addr-in', { timeout: 3000 }).catch(() => {});
  }
  await page.fill('#addr-in', 'a test lookup');
  await page.locator('form[data-form="addr"] button[type=submit]').tap();
  await page.waitForSelector('.door-found', { timeout: 10000 }).catch(() => {});
}
// A statewide-only ballot in one of the three counties (Georgetown's 78626: no place in the guide) gets the state's
// list for the Census's county. Such a ballot has no address box until a lookup, so the lookup is the first page's
// "Use my address for a more exact ballot". The Census answers with the Williamson County Courthouse, 710 S Main St
// (a public building).
{
  const { ctx, page } = await newPage();
  const sitesAsked = [];
  page.on('request', (r) => { if (/\/data\/sites-/.test(r.url())) sitesAsked.push(new URL(r.url()).pathname); });
  await page.goto(`${BASE}/?today=2026-11-03&now=12:00`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '78626');
  await throughSetup(page);
  await page.waitForTimeout(200);
  check('Closest sites, Georgetown: a statewide ballot, and with no lookup no block, no line, no list', !!(await page.$('.statewide-note, .cov-card')) && !(await page.$('#plan .plan-near')) && !(await page.$('.addrbox .addr-near')) && sitesAsked.length === 0, sitesAsked.join(' '));
  await ctx.close();
}
{
  const { ctx, page } = await newPage();
  const sitesAsked = [];
  page.on('request', (r) => { if (/\/data\/sites-/.test(r.url())) sitesAsked.push(new URL(r.url()).pathname); });
  const answer = { result: { addressMatches: [{ matchedAddress: '710 S MAIN ST, GEORGETOWN, TX, 78626', coordinates: { x: -97.677112983413, y: 30.637337671838 }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: 'Williamson', NAME: 'Williamson County', GEOID: '48491' }], 'Incorporated Places': [{ BASENAME: 'Georgetown' }], '120th Congressional Districts': [{ BASENAME: '31' }],
    '2026 State Legislative Districts - Upper': [{ BASENAME: '5' }], '2026 State Legislative Districts - Lower': [{ BASENAME: '20' }],
    'Unified School Districts': [{ NAME: 'Georgetown Independent School District' }], '2020 Census Blocks': [{ INTPTLAT: '+30.6370307', INTPTLON: '-097.6775453' }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await page.goto(`${BASE}/?today=2026-11-03&now=12:00`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', '78626');
  await doorLookup(page);
  await throughSetup(page);
  await page.waitForSelector('#plan .plan-near li', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(300);
  const rows = await page.$$eval('#plan .plan-near li', (els) => els.map((li) => `${li.querySelector('.pn-name')?.textContent || ''} ${li.querySelector('.pn-mi')?.textContent || ''}`));
  check('Closest sites, Georgetown: Williamson\u2019s three closest, Georgetown City Hall first', rows.join(' | ') === 'Georgetown City Hall 0.2 mi | Hammerlun Center for Leadership and Learning 0.4 mi | Carver Center for Families 0.8 mi', rows.join(' | '));
  check('Closest sites, Georgetown: "You can vote at any site in Williamson County."', (await text(page, '#plan .plan-near-any')) === 'You can vote at any site in Williamson County.');
  const line = await text(page, '.addrbox .addr-near');
  check('Closest sites, Georgetown: "Closest vote center: Georgetown City Hall, 0.2 mi. See all 3" under "Found:"', line === 'Closest vote center: Georgetown City Hall, 0.2 mi. See all 3' && !!(await page.$('.addrbox .addr-found + .addr-near')), line);
  check('Closest sites, Georgetown: Williamson\u2019s list loaded once, and no other', sitesAsked.join(' ') === '/data/sites-williamson-tx.json', sitesAsked.join(' '));
  check('Closest sites, Georgetown: nothing in all caps', (await upperCased(page)).length === 0, (await upperCased(page)).join(' | '));
  await noSideScroll(page, 'Closest sites, Georgetown');
  await page.screenshot({ path: path.join(SHOTS, 'closest-sites-georgetown-line-380.png') });
  await tap(page, '.addrbox [data-act="near"]');
  await page.waitForTimeout(700);
  const landed = await page.$eval('#plan .plan-near', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });
  check('Closest sites, Georgetown: "See all 3" brings the block on screen, its heading focused', landed && (await focusedFk(page)) === 'plan-near', `${landed} ${await focusedFk(page)}`);
  await page.screenshot({ path: path.join(SHOTS, 'closest-sites-georgetown-block-380.png') });
  check('Closest sites, Georgetown: the point is never in the page\u2019s address or a link', !/30\.63|97\.67/.test(page.url()) && !(await page.$$eval('a[href]', (as) => as.some((a) => /30\.63|97\.67/.test(a.getAttribute('href'))))));
  noErrors(page, 'Closest sites, Georgetown');
  await ctx.close();
}
// Codex on #132: the sites close at 7 PM Central on their own. A statewide Texas ballot's step stays open until
// El Paso's polls close (8 PM Central), so an open tab must drop the block and the line at 7 PM even though the
// step doesn't change; Austin's step changes at 7 PM and takes them too. A Pacific-time phone, as above.
for (const [zip, label, county, place, x, y, first] of [
  ['78626', 'Georgetown', 'Williamson', 'Georgetown', -97.677112983413, 30.637337671838, 'Georgetown City Hall'],
  ['78702', 'Austin', 'Travis', 'Austin', -97.746669, 30.26496, 'Austin City Hall'],
]) {
  const { ctx, page } = await newPage({ timezoneId: 'America/Los_Angeles' });
  await page.clock.install({ time: new Date('2026-11-04T00:58:00Z') });
  const answer = { result: { addressMatches: [{ matchedAddress: `TEST, ${place.toUpperCase()}, TX, ${zip}`, coordinates: { x, y }, geographies: {
    States: [{ STATE: '48' }], Counties: [{ BASENAME: county }], 'Incorporated Places': [{ BASENAME: place }], '2020 Census Blocks': [{ INTPTLAT: String(y), INTPTLON: String(x) }] } }] } };
  await page.route('https://geocoding.geo.census.gov/**', (route) => {
    const cb = new URL(route.request().url()).searchParams.get('callback');
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  await page.goto(`${BASE}/?today=2026-11-03`);
  await page.waitForSelector('#zip');
  await page.fill('#zip', zip);
  if (zip === '78626') {
    await doorLookup(page);
    await throughSetup(page);
  } else {
    await throughSetup(page);
    await tap(page, '.addrbox [data-act="addr-open"]');
    await page.fill('#addr-in', 'a test lookup');
    await page.locator('form[data-form="addr"] button[type=submit]').tap();
  }
  await page.waitForSelector('#plan .plan-near li', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(300);
  const before = { block: await text(page, '#plan .plan-near .pn-name'), line: await text(page, '.addrbox .addr-near'), head: await text(page, '.plan-h') };
  check(`Closest sites, ${label} at 6:58 PM Central on an open tab: the block and the line show`, before.block === first && before.line.startsWith(`Closest vote center: ${first},`), JSON.stringify(before));
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(300);
  const after = { block: !!(await page.$('#plan .plan-near')), line: !!(await page.$('.addrbox .addr-near')), found: !!(await page.$('.addrbox .addr-found')), head: await text(page, '.plan-h') };
  const headOk = zip === '78626' ? after.head === before.head && /^Today is Election Day\. Your local polls close at 7 PM\.$/.test(after.head) : /^Results are rolling in\./.test(after.head);
  check(`Closest sites, ${label}: past 7 PM Central the open tab drops the block and the line${zip === '78626' ? ', the statewide step unchanged' : ''}`, !after.block && !after.line && after.found && headOk, JSON.stringify(after));
  noErrors(page, `Closest sites, ${label} at 7 PM`);
  await ctx.close();
}

await browser.close();

/* What the suites beside these checks said, and the two that waited for them. Each is one check here. */
await beside;
for (const s of SUITES) {
  const { status, out, secs } = ran.get(s) || await runSuite(s);
  const lines = out.split('\n');
  for (const l of lines.filter((x) => /^SKIP/.test(x))) console.log(l);
  const none = status === 0 && lines.some((x) => /^SKIP/.test(x)) ? 'nothing to test' : 'its suite did not finish';
  check(`${s.name}: ${lines.map((l) => l.match(/\d+ of \d+ (?:checks )?passed/)?.[0]).find(Boolean) || none}`, status === 0, lines.filter((l) => /^FAIL|Error/.test(l)).slice(0, 5).join(' | '));
  console.log(`TIME  ${s.name}: ${secs}s${s.beside ? ', beside the checks above' : ''}`);
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
