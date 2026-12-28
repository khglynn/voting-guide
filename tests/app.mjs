/* The page as the iPhone app opens it (src/native.ts; the app is khglynn/ios-apps): the app's one door in the page there
   before it, the live site's results behind another address, and a real iPhone's edges (Chromium can be told them;
   tests/iphone-edges.mjs).

     npm run build && npx vite preview --port 4173     then
     node tests/app.mjs                                (BASE=http://localhost:4173; SHOTS=<folder> keeps a picture of each screen)

   Two questions: does each thing the app does differently work, and is anything drawn under the clock, the island or the
   home indicator on any screen? */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { IPHONES, cutOff, viewportOf, wearEdges } from './iphone-edges.mjs';

const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };

const browser = await chromium.launch();
/* The app's side of the door: it writes down what the page said. */
const BRIDGE = () => {
  const asked = [];
  window.__app = { asked };
  Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { kevinhg: { postMessage: (said) => { asked.push(said.ready ? 'ready' : said.print ? `print:${said.print}` : JSON.stringify(said)); } } } } });
};
async function phone(p, { held = 'up', query = '', hash = '', dark = false, saved = null } = {}) {
  const ctx = await browser.newContext({ viewport: viewportOf(p, held), hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : 1, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const seen = { live: [], own: [] };
  await ctx.route('https://vote.kevinhg.com/**', (r) => { seen.live.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 404, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{}' }); });
  await ctx.route((u) => u.origin === BASE && (u.pathname.startsWith('/results/') || u.pathname.startsWith('/_vercel/')), (r) => { seen.own.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 404, body: '' }); });
  await ctx.addInitScript(BRIDGE);
  if (saved) await ctx.addInitScript((v) => { if (!localStorage.getItem('vg2')) localStorage.setItem('vg2', v); }, saved);
  const page = await ctx.newPage();
  page.errs = []; page.on('pageerror', (e) => page.errs.push(e.message));
  await wearEdges(page, held === 'side' ? p.side : p.up);
  await page.goto(`${BASE}/${query}${hash}`);
  return { ctx, page, seen };
}
const press = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) throw new Error(`nothing at ${s}`); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); }, sel);
const rest = (page, ms = 120) => page.waitForTimeout(ms);

/* ---------- what the app does differently ---------- */
{
  const LINK = '#v1~TX~austin-tx~78704~~~~';
  const { ctx, page, seen } = await phone(IPHONES[3], { query: '?today=2026-12-01', hash: LINK });
  await page.waitForSelector('#plan', { timeout: 15000 });
  await page.waitForFunction(() => window.__app.asked.includes('ready'), null, { timeout: 5000 }).catch(() => {});
  check('it says it painted, once', (await page.evaluate(() => window.__app.asked.filter((x) => x === 'ready').length)) === 1);
  await rest(page, 300);
  check('results come from the live site', seen.live.includes('/results/2026-11-03/TX.json') && !seen.own.some((x) => x.startsWith('/results/')), JSON.stringify(seen));
  check('visits aren’t counted', !seen.own.some((x) => x.startsWith('/_vercel/')) && !(await page.evaluate(() => !!document.querySelector('script[src*="insights"]'))));
  await press(page, '[data-act="cheat"]'); await rest(page);
  await press(page, '[data-act="print"]'); await rest(page);
  const printed = await page.evaluate(() => window.__app.asked.filter((x) => x.startsWith('print:')));
  check('Print asks the phone for its own sheet, by the plan’s own name', printed.length === 1 && /^print:2611 Austin 78704 Voting Guide/.test(printed[0]), printed.join());
  await press(page, '[data-act="save-open"]'); await rest(page);
  const url = await page.inputValue('.save-url');
  check('a save link names the site, never the phone', url.startsWith('https://vote.kevinhg.com/#v1~TX~austin-tx~78704~'), url);
  // A tapped save link: the app puts its hash on the page's own address (WebScreen.swift, open).
  await page.evaluate(() => { location.hash = '#v1~CO~denver-co~80205~~~~'; });
  await page.waitForFunction(() => /Denver/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
  check('a tapped save link opens in the app', /Denver/.test(await page.innerText('#app')));
  check('no page errors', !page.errs.length, page.errs.join(' | '));
  await ctx.close();
}
{
  // The app's storage is its own: how to bring picks from Safari, until it has a ballot. And the app's own privacy line.
  const { ctx, page } = await phone(IPHONES[3], { query: '?today=2026-10-19' });
  await page.waitForSelector('#zip'); await rest(page, 300);
  check('an app with no ballot yet says how to bring one from Safari', /Made picks in Safari\?/.test(await page.innerText('.door')));
  await press(page, '.door-foot [data-k="how"], [data-act="shelf"][data-kind="how"], [data-act="how"]').catch(() => {}); await rest(page, 300);
  const how = await page.evaluate(() => document.querySelector('.how-priv')?.textContent || '');
  check('How this guide works says the app counts no visits', /The app doesn’t count your visits\./.test(how) && !/analytics|his own site|neither count/i.test(how), how.slice(0, 200));
  await ctx.close();
  // Apple sells the tip in the app, so the coffee link is the site's alone. The app fills <tip-jar> itself; without it, nothing.
  const tip = await phone(IPHONES[3], { query: '?today=2026-12-24' });
  await tip.page.waitForSelector('#zip'); await rest(tip.page, 300);
  const foot = await tip.page.innerText('.door-foot');
  await press(tip.page, '[data-fk="help-support"]'); await rest(tip.page, 300);
  const thanks = await tip.page.innerText('.sheet-panel.shelf');
  check('in the app, Support is Say thanks: a place for the app’s own tip, and no coffee link', /Say thanks/.test(foot) && /^Say thanks/.test(thanks) && !!(await tip.page.$('.sheet-panel.shelf tip-jar')) && !(await tip.page.$('a[href*="buymeacoffee"]')) && !/coffee/i.test(thanks), thanks.slice(0, 200));
  check('in the app the foot keeps Report a problem, and nothing in it goes to the board', /Report a problem/.test(foot) && !/Bug or idea/.test(foot) && !(await tip.page.$('a[href*="next.kevinhg.com"]')), foot);
  check('and nothing there could read as money for a campaign', !/support|donat|contribut|fund|back us/i.test(foot + thanks), foot + thanks);
  check('with no tip to sell, no empty box and nothing pointing at one', (await tip.page.$eval('tip-jar', (el) => el.offsetHeight)) === 0 && !/tip/i.test(thanks));
  check('the link to share it is big enough for a thumb', (await tip.page.$eval('[data-fk="shelf-share"]', (el) => el.offsetHeight)) >= 44);
  // The app opens its tip sheet over ours, a <dialog> of its own. With a keyboard, Tab stays in it and Escape closes only it.
  await tip.page.evaluate(() => { const d = document.createElement('dialog'); d.innerHTML = '<button id="t1">One</button><button id="t2">Two</button>'; document.body.append(d); d.showModal(); document.getElementById('t1').focus(); });
  await tip.page.keyboard.press('Tab');
  const second = await tip.page.evaluate(() => document.activeElement?.id);
  await tip.page.keyboard.press('Escape'); await rest(tip.page, 300);
  check('a keyboard works in the app’s tip sheet, and Escape closes that one alone', second === 't2' && !(await tip.page.$('dialog[open]')) && !!(await tip.page.$('.sheet-panel.shelf tip-jar')), `focus on ${second}`);
  await tip.ctx.close();
  const two = await phone(IPHONES[3], { query: '?today=2026-10-19', saved: JSON.stringify({ v: 1, prefs: {}, ballots: { 'TX|austin-tx': { zip: '78704', picks: {}, setupDone: true } }, last: { key: 'TX|austin-tx', zip: '78704', left: true } }) });
  await two.page.waitForSelector('#zip'); await rest(two.page, 300);
  check('and stops once it has one', !(await two.page.$('.bring')));
  await two.ctx.close();
}
{
  // Results with no signal: the last file the app read, and it says so.
  const file = JSON.parse(fs.readFileSync(new URL('./fixtures/results/TX.json', import.meta.url), 'utf8')); file.test = false;
  const { ctx, page } = await phone(IPHONES[3], { query: '?today=2026-11-04', hash: '#v1~TX~austin-tx~78704~~~~' });
  let up = true, asked = 0;
  await ctx.route('https://vote.kevinhg.com/results/**', (r) => { asked++; return up ? r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(file) }) : r.abort(); });
  await page.reload(); await page.waitForFunction(() => /%/.test(document.querySelector('#r-ballot')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const shows = () => page.evaluate(() => (document.querySelector('#r-ballot')?.textContent.match(/\d+%/g) || []).length);
  const had = await shows(); await rest(page, 400); up = false;
  await page.reload(); await page.waitForFunction(() => /%/.test(document.querySelector('#r-ballot')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  check('with no signal, a ballot shows the last results it had, and says they weren’t checked', had > 0 && (await shows()) === had && /last numbers we read/.test(await page.innerText('#app')), `${had} then ${await shows()}, asked ${asked}`);
  await ctx.close();
}
{
  // A copy whose data won't load must never call itself good, or the app couldn't fall back to the last one that was.
  const { ctx, page } = await phone(IPHONES[3]);
  await ctx.route('**/data/index.json', (r) => r.abort());
  await page.reload(); await rest(page, 700);
  check('a page that couldn’t read its data doesn’t say it painted', !(await page.evaluate(() => window.__app.asked.includes('ready'))));
  await ctx.close();
}

{
  // The app's page is at app://vote.kevinhg.com, so its host is the site's own: the visit count has to ask, not go by it.
  for (const [who, door] of [['the site', false], ['the app', true]]) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const asked = [];
    await ctx.route('https://vote.kevinhg.com/**', async (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.startsWith('/_vercel/')) { asked.push(u.pathname); return r.fulfill({ contentType: 'text/javascript', body: '' }); }
      if (u.pathname.startsWith('/results/')) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ response: await ctx.request.get(`${BASE}${u.pathname}${u.search}`) });
    });
    await ctx.route('https://gabby.kevinhg.com/**', (r) => { asked.push(new URL(r.request().url()).pathname); return r.fulfill({ contentType: 'text/javascript', body: '' }); });
    if (door) await ctx.addInitScript(BRIDGE);
    const page = await ctx.newPage();
    await page.goto('https://vote.kevinhg.com/'); await page.waitForSelector('#zip'); await rest(page, 2500);
    // Both counts (stats.ts): Vercel's, and Kevin's own.
    check(`visits are ${door ? 'never ' : ''}counted in ${who}`, door ? !asked.length : asked.some((x) => x.startsWith('/_vercel/')) && asked.includes('/api/beads.js'), asked.join());
    await ctx.close();
  }
}

/* ---------- nothing under the phone's edges ---------- */
const top = (page) => page.evaluate(() => window.scrollTo(0, 0));
const SCENES = [
  ['the first page', '', async (page) => { await page.waitForSelector('#zip'); }],
  ['the first page, its place found', '?today=2026-10-19', async (page) => { await page.waitForSelector('#zip'); await page.fill('#zip', '78704'); await page.waitForSelector('.door-place', { timeout: 15000 }); }],
  ['a ballot', '?today=2026-10-19', async (page) => { await page.waitForSelector('#plan', { timeout: 15000 }); }, true],
  ['halfway down it', '', async (page) => { await page.evaluate(() => window.scrollTo(0, 2400)); }],
  ['an open race', '', async (page) => { await press(page, '.row[data-item] [data-act="row"]'); await rest(page, 300); }],
  ['the menu', '', async (page) => { await press(page, '.foot [data-act="toc"]'); await rest(page, 250); }],
  ['a jump from the menu', '', async (page) => { await press(page, '.sheet-panel.toc [data-act="go"], .sheet-panel.toc [data-act="jump"], .sheet-panel.toc .nv-row button'); await rest(page, 500); }],
  ['the full details', '', async (page) => { await page.evaluate(() => { const r = document.querySelector('#sec-measures .row[data-item] [data-act="row"]'); r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); }); await rest(page, 300); await press(page, '[data-act="reader"]'); await rest(page, 250); }],
  ['the plan', '', async (page) => { await press(page, '[data-act="reader-close"]'); await rest(page); await press(page, '[data-act="cheat"]'); await rest(page, 200); await top(page); }],
  ['help friends vote', '', async (page) => { await press(page, '[data-act="view"][data-v="pass"]'); await rest(page, 200); await top(page); }],
  ['after the election', '?today=2026-12-23', async (page) => { await page.waitForSelector('#plan', { timeout: 15000 }); }, true],
  ['the example ballot', '?try=example', async (page) => { await page.waitForSelector('.vz-dots .d', { timeout: 15000 }); }],
];
await Promise.all(IPHONES.map(async (p) => {
  let at = null;
  for (const [name, query, go, link] of SCENES) {
    try {
      if (query || !at) { if (at) await at.ctx.close(); at = await phone(p, { query, hash: link ? '#v1~TX~austin-tx~78704~~~~' : '' }); }
      await go(at.page); await rest(at.page, 80);
      const out = await cutOff(at.page, p.up);
      check(`${p.name}: ${name}`, !out.length, out.slice(0, 4).map((o) => `${o.side} ${o.by}px ${o.what} “${o.text}”`).join('; '));
      if (SHOTS) await at.page.screenshot({ path: path.join(SHOTS, `${p.w}-${name.replace(/[^a-z]+/gi, '-')}.png`) });
    } catch (e) { check(`${p.name}: ${name}`, false, String(e).split('\n')[0]); }
  }
  if (at) { check(`${p.name}: no page errors`, !at.page.errs.length, at.page.errs.join(' | ')); await at.ctx.close(); }
}));
await browser.close();
console.log(`\n${passed} of ${passed + failed} passed`);
process.exit(failed ? 1 : 0);
