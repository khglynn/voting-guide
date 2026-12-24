#!/usr/bin/env node
/* After the election: what someone meets who first opens the guide in December, and the way back to how it was.

     npm run build && npx vite preview --port 4173     then
     npm run test:after                                (BASE=http://localhost:4173)

   Four questions: does the first page say the election is over, before its data has even arrived; does ?try=before
   open the whole guide on Oct 30 and lead to the results with the same picks; is nothing about that visit saved; and
   does the browser's Back button agree with what the page says. The day is pinned to Dec 24, so this passes any day. */
const { chromium } = await import(process.env.PW_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
const NOW = new Date('2026-12-24T18:00:00Z');
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };

const browser = await chromium.launch();
async function visit(url, before = null) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 380, height: 820 }, hasTouch: true, isMobile: true });
  const site = new URL(BASE).origin;
  if (BYPASS) await ctx.route((u) => u.origin === site, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
  await ctx.route((u) => u.origin !== site || u.pathname.startsWith('/_vercel/'), (r) => r.abort());
  const page = await ctx.newPage();
  page.bad = [];
  page.on('pageerror', (e) => page.bad.push(e.message));
  await page.clock.setFixedTime(NOW);
  if (before) await before(page);
  await page.goto(`${BASE}${url}`);
  return { ctx, page };
}
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
const query = (page) => page.evaluate(() => location.search);
const saved = (page) => page.evaluate(() => localStorage.getItem('vg2'));
const quiet = (page, name) => check(`${name}: nothing threw`, !page.bad.length, page.bad.join(' | '));

/* ---------- the first page ---------- */
{
  let land;
  const wait = new Promise((r) => { land = r; });
  const { ctx, page } = await visit('/', (p) => p.route('**/data/index.json', async (r) => { await wait; await r.continue(); }));
  await page.waitForSelector('h1');
  const top = () => page.$eval('[data-act="setup-done"]', (e) => Math.round(e.getBoundingClientRect().top));
  const soon = [await text(page, '.dateline'), await text(page, 'h1'), await top()];
  check('First page, before its data: already says the election is over', soon[0] === 'The Nov 3, 2026 election is over.' && soon[1] === 'See how your ballot landed.', soon.join(' | '));
  land();
  await page.waitForSelector('.res-list');
  check('First page: the counting is over too', (await text(page, '.dateline')) === 'The Nov 3, 2026 election is over, and so is the counting.', await text(page, '.dateline'));
  check('First page: the button didn’t move when the data landed', (await top()) === soon[2], `${soon[2]} then ${await top()}`);
  check('First page: what the guide was for, and one way to see it that way', /^This guide helped you make a voting plan/.test(await text(page, '.as-was p')) && (await page.$eval('[data-fk="as-was"]', (a) => a.getAttribute('href'))) === '?try=before');
  await page.tap('[data-fk="look-denver-co"]');
  await page.waitForSelector('#plan');
  check('Just looking: one tap opens that city’s results', (await text(page, 'h1')) === 'Denver' && /^Counting is over\./.test(await text(page, '.plan-h')));
  check('A ballot that opens tells a screen reader where it is', (await page.evaluate(() => document.activeElement?.textContent)) === 'Denver');
  check('A results ballot leads back to itself before the election', (await page.$eval('[data-fk="plan-before"]', (a) => a.getAttribute('href'))) === '?try=before&place=denver-co');
  // The numbers count the steps of a voting plan, so a page of results starts with none (Dec 24: Austin's began at 3).
  const heads = [await text(page, '#ballot-h')];
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat .nx-page');
  heads.push(await text(page, '#cheat .cs-step'));
  const next = await text(page, '#cheat');
  check('What’s next: the results are official, and nothing tells you to fix a ballot', /Counting is over\. The results are official\./.test(next) && /Check your ballot/.test(next) && !/Check or fix|signature/i.test(next), next.slice(0, 300));
  check('What’s next: the city’s next vote is among the dates', /Upcoming dates ?Tue, Apr 6, 2027 ?You vote next\./.test(next), next.slice(0, 400));
  await page.tap('.foot [data-v="pass"]');
  await page.waitForSelector('#pass');
  heads.push(await text(page, '#pass .pass-step'));
  check('Results: no step number on the ballot, What’s next or Share the guide', heads.join() === 'Your ballot,What’s next,Share the guide', heads.join());
  check('Share the guide: the message for groups says the results are in, not coming in', /^Election results for Colorado are in\./.test(await text(page, '#msg-pub')), await text(page, '#msg-pub'));
  quiet(page, 'First page to Share the guide');
  await ctx.close();
}
{
  const { ctx, page } = await visit('/');
  await page.waitForSelector('.res-list');
  await page.fill('#zip', '59601');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.notice');
  check('A ZIP the guide doesn’t cover still has cities to look at', /We don’t cover Montana yet\./.test(await text(page, '.notice')) && /^Just looking\? Open Austin, Chicago, Denver or any of \d+ cities\.$/.test(await text(page, '.look')), await text(page, '.look'));
  await ctx.close();
}

/* ---------- as it was ---------- */
{
  // Someone with picks of their own: the visit must leave them exactly as they are.
  const { ctx, page } = await visit('/?today=2026-10-19');
  await page.fill('#zip', '78704');
  await page.waitForSelector('.su-src');
  await page.tap('[data-act="setup-done"]');
  await page.waitForSelector('#plan');
  await page.waitForTimeout(500);
  const mine = await saved(page);
  check('(their own ballot is saved)', !!mine && mine.includes('78704'));
  await page.goto(`${BASE}/?try=before&place=denver-co`);
  await page.waitForSelector('.su-src');
  check('?try=before: says which day it is, and that nothing is saved', (await text(page, '.trybar p')) === 'You’re seeing the guide as it was on Fri, Oct 30, 2026. Nothing you pick is saved.', await text(page, '.trybar p'));
  check('?try=before: the voting-plan page, with step 2', (await text(page, 'h1')) === 'Quickly make your voting plan.' && !!(await page.$('#su-h')));
  const steps = [await text(page, '#door .step'), await text(page, '#su-h')];
  await page.tap('[data-act="setup-done"]');
  await page.waitForSelector('#plan');
  steps.push(await text(page, '#ballot-h'));
  const n = Number((await text(page, '.bar-txt')).split(' ')[0]);
  check('?try=before: the ballot fills in from the sources, as it did', n > 0 && !/official/i.test(await text(page, '.plan-h')), await text(page, '.bar-txt'));
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  steps.push(await text(page, '#cheat .cs-step'));
  check('?try=before: steps 1 to 4, numbered as they were', steps.join() === '1Where do you vote?,2Pick by endorsements or party,3Your ballot,4Your voting plan', steps.join());
  check('?try=before: the plan’s next step is to see how it landed', /Next: see how your ballot landed\./.test(await text(page, '#r-cheat')));
  await page.tap('#r-cheat [data-act="see-landed"]');
  await page.waitForFunction(() => /^Counting is over/.test(document.querySelector('.plan-h')?.textContent || ''));
  check('See how it landed: today’s results with those picks, on a clean address', (await query(page)) === '' && /with your Oct 30 picks beside the results\. They aren’t saved\./.test(await text(page, '.trybar')), `${await query(page)} ${await text(page, '.trybar')}`);
  await page.goBack();
  await page.waitForFunction(() => /as it was on/.test(document.querySelector('.trybar')?.textContent || ''));
  check('Back: the page and the address are on Oct 30 again', /^\?try=before/.test(await query(page)), await query(page));
  check('None of it touched the picks they had saved', (await saved(page)) === mine);
  // On to today again, then another city: no picks were made on that one, so the banner claims none.
  await page.tap('.foot [data-act="see-landed"]'); // Back came to My plan, whose bar leads on too
  await page.waitForSelector('#vz [data-act="fig-hide"]');
  await page.tap('#vz [data-act="fig-hide"]');
  check('Hiding the summary on this visit isn’t remembered', (await page.evaluate(() => localStorage.getItem('vg-tally'))) === null);
  await page.tap('[data-act="change-place"]');
  await page.waitForSelector('[data-fk="look-austin-tx"]');
  await page.tap('[data-fk="look-austin-tx"]');
  await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Austin' && document.querySelector('#plan'));
  check('Another city after that: the banner claims no picks', /^This is today\. Nothing you pick here is saved\./.test(await text(page, '.trybar')), await text(page, '.trybar'));
  check('And still none of it is saved', (await saved(page)) === mine);
  quiet(page, 'As it was');
  await ctx.close();
}
{
  // A request to Kevin from the guide as it was would be a real one, dated Oct 30: it isn't sent.
  // 65806: a state the guide covers, a city it doesn't.
  const { ctx, page } = await visit('/?try=before');
  const posts = [];
  page.on('request', (r) => { if (r.method() !== 'GET') posts.push(r.url()); });
  await page.fill('#zip', '65806');
  await page.waitForSelector('#door [data-act="cov-ask"]');
  await page.tap('#door [data-act="cov-ask"]');
  await page.waitForFunction(() => /Nothing is sent from this visit/.test(document.body.textContent || ''));
  check('?try=before: asking for a city sends nothing and saves nothing', !posts.length && (await page.evaluate(() => localStorage.getItem('vg-asked'))) === null, posts.join(' '));
  quiet(page, 'A request from the guide as it was');
  await ctx.close();
}
await browser.close();
console.log(`\n${passed} of ${passed + failed} checks passed.`);
process.exit(failed ? 1 : 0);
