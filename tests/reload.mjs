/* A reload keeps your place on the ballot.   node tests/reload.mjs   (BASE=http://localhost:4173, a vite preview; the e2e runs it too)

   The ballot is drawn again once its data is in, which can be before or after the browser puts the scroll back, so each
   check runs with the data quick and with it slow. The row under the top edge has to be the same one, at the same height. */
import fs from 'node:fs';
import { chromium, webkit } from 'playwright';

const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, ''), BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
const KEY = 'vg2'; // state.ts
let bad = 0, all = 0;
const check = (name, ok, extra = '') => { all++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  reload: ${name}${!ok && extra ? `  (${extra})` : ''}`); };
const atTop = () => { const r = [...document.querySelectorAll('.ledger .row[id]')].find((e) => e.getBoundingClientRect().bottom > 16); return { id: r?.id, top: Math.round(r?.getBoundingClientRect().top ?? 0), y: Math.round(scrollY) }; };
const near = (a, b) => a.id === b.id && Math.abs(a.top - b.top) <= 2;

for (const [engine, kind] of [['Chrome', chromium], ['Safari', webkit]]) {
if (kind === webkit && !fs.existsSync(kind.executablePath())) { console.log(`SKIP  reload: ${engine}, not installed here`); continue; }
const browser = await kind.launch();
for (const [size, viewport] of [['phone', { width: 390, height: 844 }], ['laptop', { width: 1280, height: 860 }]]) for (const [day, wait] of [['2026-10-19', 0], ['2026-10-19', 1500], ['2026-12-25', 1500]]) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', ...(size === 'phone' ? { hasTouch: true, isMobile: true } : {}) });
  if (BYPASS) await ctx.route((u) => u.origin === new URL(BASE).origin, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
  let slow = 0;
  await ctx.route((u) => u.origin !== new URL(BASE).origin || u.pathname.startsWith('/_vercel/') || u.pathname.startsWith('/results/'), (r) => r.abort());
  await ctx.route('**/data/state-*.json', async (r) => { if (slow) await new Promise((done) => setTimeout(done, slow)); await r.fallback(); });
  const page = await ctx.newPage(), name = `${engine}, ${size}, ${wait ? 'slow' : 'quick'} data, ${day}`;
  await page.goto(`${BASE}/?today=${day}&now=12:00`);
  await page.fill('#zip', '80205');
  await page.waitForSelector('[data-act="setup-done"]');
  await page.locator('[data-act="setup-done"]').first().click();
  await page.waitForSelector('#plan');
  await page.waitForTimeout(800);
  await page.evaluate(() => scrollTo(0, 5980));
  await page.waitForTimeout(200);
  slow = wait;
  const again = async () => { await page.reload(); await page.waitForSelector('#plan', { timeout: 15000 }); await page.waitForTimeout(700); return page.evaluate(atTop); };
  const was = await page.evaluate(atTop);
  let now = await again();
  check(`${name}: halfway down, the same row is at the top of the screen`, was.y > 3000 && near(was, now), JSON.stringify([was, now]));
  if (day < '2026-11-03') check(`${name}: with picks made, the welcome back note is there too, above`, await page.evaluate(() => /Welcome back/.test(document.body.innerText)));
  check(`${name}: the browser's own scroll is back on`, (await page.evaluate(() => history.scrollRestoration)) === 'auto');
  now = await again();
  check(`${name}: and again`, near(was, now), JSON.stringify([was, now]));
  if (wait) {
    await page.reload({ waitUntil: 'commit' });
    await page.waitForTimeout(700); // the ballot is still on its way
    now = await again();
    check(`${name}: reloaded twice, the second before the ballot came, still the same row`, near(was, now), JSON.stringify([was, now]));
  }
  if (wait) {
    const down = (r) => r.abort();
    await ctx.route('**/data/state-*.json', down);
    await page.reload();
    const retry = page.locator('[data-act="retry"]').first();
    await retry.waitFor({ timeout: 15000 });
    await ctx.unroute('**/data/state-*.json', down);
    await page.waitForTimeout(700);
    await retry.click();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForTimeout(700);
    now = await page.evaluate(atTop);
    check(`${name}: the ballot didn't load, and Try again comes back to the same row`, near(was, now), JSON.stringify([was, now]));
  }
  // A row open and read partway down is closed after a reload, so its own line is what comes back.
  const id = await page.evaluate(() => { const r = [...document.querySelectorAll('#sec-measures .row[data-item]')][5]; r.scrollIntoView(); return r.id; });
  await page.waitForTimeout(750);
  await page.locator(`#${id} > [data-act="row"]`).click();
  await page.waitForTimeout(700);
  await page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); scrollBy(0, r.bottom - 60); }, id);
  await page.waitForTimeout(200);
  now = await again();
  check(`${name}: partway through an open race, that race is at the top`, now.id === id && now.top >= -2, JSON.stringify([id, now]));
  // The top of the page stays the top, and a fresh visit starts there.
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(200);
  now = await again();
  check(`${name}: at the top, it stays at the top`, now.y === 0, JSON.stringify(now));
  await page.evaluate(() => scrollTo(0, 5980));
  await page.waitForTimeout(200);
  await page.goto(`${BASE}/?today=${day}&now=12:01`);
  await page.waitForSelector('#plan');
  await page.waitForTimeout(700);
  check(`${name}: opened anew, your ballot starts at the top`, (await page.evaluate(() => scrollY)) === 0);
  // A spot nothing used is let go: Change tapped in another tab, so this one's reload stays on the first page.
  if (day < '2026-11-03') {
    await page.evaluate(() => scrollTo(0, 5980));
    await page.waitForTimeout(200);
    await page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k)); s.last.left = true; localStorage.setItem(k, JSON.stringify(s)); }, KEY);
    await page.reload();
    await page.waitForSelector('[data-act="saved-open"]', { timeout: 15000 });
    await page.waitForTimeout(700);
    const mode = await page.evaluate(() => history.scrollRestoration);
    await page.locator('[data-act="saved-open"]').first().click();
    await page.waitForSelector('#plan', { timeout: 15000 });
    await page.waitForTimeout(700);
    const y = await page.evaluate(() => scrollY);
    check(`${name}: a reload that stays on the first page lets the spot go`, mode === 'auto' && y === 0, JSON.stringify([mode, y]));
  }
  await ctx.close();
}
// A second election: the ballot a Chicago ZIP opens after November is February's (data/elections/). Its spot is its own,
// and never November's, which is still a link away.
for (const [size, viewport] of [['phone', { width: 390, height: 844 }], ['laptop', { width: 1280, height: 860 }]]) for (const wait of [0, 1500]) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', ...(size === 'phone' ? { hasTouch: true, isMobile: true } : {}) });
  if (BYPASS) await ctx.route((u) => u.origin === new URL(BASE).origin, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
  let slow = 0;
  await ctx.route((u) => u.origin !== new URL(BASE).origin || u.pathname.startsWith('/_vercel/') || u.pathname.startsWith('/results/'), (r) => r.abort());
  await ctx.route('**/data/state-*.json', async (r) => { if (slow) await new Promise((done) => setTimeout(done, slow)); await r.fallback(); });
  const page = await ctx.newPage(), name = `${engine}, ${size}, ${wait ? 'slow' : 'quick'} data, Chicago's February ballot`;
  const settled = async () => { await page.waitForSelector('#plan', { timeout: 15000 }); await page.waitForTimeout(700); };
  const again = async () => { await page.reload(); await settled(); return page.evaluate(atTop); };
  const half = async () => { await page.evaluate(() => scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) / 2))); await page.waitForTimeout(200); return page.evaluate(atTop); };
  const key = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)).last.key, KEY);
  await page.goto(`${BASE}/?today=2026-12-25&now=12:00`);
  await page.fill('#zip', '60619');
  await page.waitForSelector('[data-act="setup-done"]');
  await page.locator('[data-act="setup-done"]').first().click();
  await settled();
  slow = wait;
  const feb = await key();
  let was = await half(), now = await again();
  check(`${name}: halfway down, the same row is at the top of the screen`, /2027-02-23/.test(feb) && was.y > 300 && near(was, now) && (await key()) === feb, JSON.stringify([feb, was, now]));
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('#i-il-chicago-2027-mayor > [data-act="row"]').click();
  await page.waitForTimeout(750);
  await page.locator('#i-il-chicago-2027-mayor [data-act="skip"]').click();
  await page.waitForTimeout(750);
  was = await half();
  now = await again();
  check(`${name}: with a race marked, the welcome back note is above and the row is the same`, near(was, now) && await page.evaluate(() => /Welcome back/.test(document.body.innerText)), JSON.stringify([was, now]));
  if (wait) {
    await page.reload({ waitUntil: 'commit' });
    await page.waitForTimeout(700);
    now = await again();
    check(`${name}: reloaded twice, the second before the ballot came, still the same row`, near(was, now), JSON.stringify([was, now]));
  }
  // November's, from the same tab: its own spot, and February's never lands on it nor the other way round.
  await page.locator('[data-act="other-ballot"]').first().click();
  await page.waitForFunction(() => !document.querySelector('.elect') && document.querySelector('#plan'));
  await page.waitForTimeout(700);
  const nov = await key();
  was = await half();
  now = await again();
  check(`${name}: November's ballot, after it, keeps its own spot`, nov !== feb && !/2027/.test(was.id) && near(was, now) && (await key()) === nov, JSON.stringify([nov, was, now]));
  await page.evaluate(([k, to]) => { const s = JSON.parse(localStorage.getItem(k)); s.last.key = to; localStorage.setItem(k, JSON.stringify(s)); }, [KEY, feb]);
  now = await again();
  check(`${name}: a reload that opens the other election's ballot starts at its top`, (await key()) === feb && now.y === 0, JSON.stringify(now));
  await ctx.close();
}
await browser.close();
}
console.log(`\n${all - bad} of ${all} passed.`);
process.exit(bad || !all ? 1 : 0);
