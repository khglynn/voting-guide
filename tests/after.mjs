#!/usr/bin/env node
/* After the election: what someone meets who first opens the guide in December, and the way back to how it was.

     npm run build && npx vite preview --port 4173     then
     npm run test:after                                (BASE=http://localhost:4173)

   Five questions: does the first page say the election is over, before its data has even arrived; does ?try=before
   open the whole guide on Oct 30 and lead to the results with the same picks; is nothing about that visit saved;
   does the browser's Back button agree with what the page says; and does the example ballot (?try=example) say what it is, leave
   your own ballot alone, count nothing and take nothing to send. The day is pinned to Dec 24, so this passes any day. */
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
  check('A ZIP the guide doesn’t cover still has cities to look at', /We don’t cover Montana yet\./.test(await text(page, '.notice')) && /^Just looking\? See an example ballot Or open Austin, Chicago, Denver or any of \d+ cities\.$/.test(await text(page, '.look')), await text(page, '.look'));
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

/* ---------- the example ballot ---------- */
const EXAMPLE_SAYS = 'This is an example, to show how yours could look. The picks are nobody’s: they follow newspapers and nonpartisan guides where they agree, and the official reviews of judges.';
const everything = (page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
const onExample = (page) => page.waitForSelector('.vz-dots .d');
{
  // A stranger: one tap from the first page, a look around, and out to a first page with nothing on it.
  const { ctx, page } = await visit('/');
  await page.waitForSelector('.res-list');
  const door = await page.$eval('[data-fk="example"]', (a) => { const r = a.getBoundingClientRect(); return { h: Math.round(r.height), bottom: r.bottom, says: a.textContent }; });
  check('First page: the example ballot is one tap away, in sight and big enough for a thumb', door.says === 'See an example ballot' && door.h >= 44 && door.bottom < 820, JSON.stringify(door));
  await page.tap('[data-fk="example"]');
  await onExample(page);
  check('The example: a filled-in Denver ballot, results beside its picks', (await text(page, 'h1')) === 'Denver' && (await text(page, '.vz-head')) === 'Your 30 picks: 28 won · 2 lost' && (await page.$$('.ledger .row[data-item]:not([data-undecided])')).length > 20, await text(page, '.vz-head'));
  check('The example: says what it is and whose picks they are', (await text(page, '.trybar p')) === EXAMPLE_SAYS, await text(page, '.trybar p'));
  const bar = async () => [await text(page, '.foot .fr-line'), await text(page, '.foot .fcta')].join(' | ');
  const said = [await bar()];
  await page.evaluate(() => window.scrollTo(0, 3000));
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  said.push(await bar());
  check('The example: What’s next has no save link, and says whose sheet it is', !(await page.$('[data-act="save-open"]')) && /^Example ballot\. Denver\./.test(await text(page, '#cheat .kick')), await text(page, '#cheat .kick'));
  await page.tap('#cheat [data-v="pass"]');
  await page.waitForSelector('#pass');
  said.push(await bar());
  check('The example: on every page of it the bar says so, with the way to your own', said.length === 3 && said.every((x) => x === 'Example ballot · nothing is saved | Start your own'), said.join(' || '));
  await page.tap('[data-fk="example-out"]');
  await page.waitForSelector('.res-list');
  check('Start your own: the first page, clean', (await query(page)) === '' && (await page.inputValue('#zip')) === '' && !(await page.$('.trybar')) && !(await page.$('.door-saved')));
  check('The example left nothing on the phone', (await everything(page)) === '[]', await everything(page));
  quiet(page, 'A stranger’s look at the example');
  await ctx.close();
}
{
  // Someone with a ballot of their own (Denver's too, so the example's would land on it) uses everything on the example, then goes back.
  const { ctx, page } = await visit('/?today=2026-10-19');
  await page.fill('#zip', '80205');
  await page.waitForSelector('.su-src');
  await page.tap('[data-act="setup-done"]');
  await page.waitForSelector('#plan');
  await page.waitForTimeout(500);
  await page.goto(`${BASE}/`);
  await page.waitForSelector('#plan');
  await page.waitForTimeout(500);
  const mine = await everything(page);
  check('(their own Denver ballot is saved)', /CO\|denver-co/.test(mine) && /80205/.test(mine));
  const posts = [];
  page.on('request', (r) => { if (r.method() !== 'GET') posts.push(r.url()); });
  await page.goto(`${BASE}/?try=example`);
  await onExample(page);
  check('Someone with a ballot of their own sees the example, not theirs', (await text(page, '.vz-head')) === 'Your 30 picks: 28 won · 2 lost' && !/80205/.test(await text(page, '#r-mast')));
  await page.tap('#vz [data-act="fig-hide"]');
  await page.tap('[data-act="district-change"]');
  await page.waitForTimeout(400);
  const asks = await page.$$eval('[data-act="addr-open"], #addr-in', (els) => els.length);
  check('A district question opened again on the example never asks for an address', !!(await page.$('.row.is-open .dq')) && !asks && !/Depends on your address/.test(await text(page, '#r-ballot')), `${asks} ${await text(page, '.row.is-open')}`);
  check('The example can be changed while you look', (await page.$('[data-act="district-change"]')) !== null && (await page.$('#vz.is-hidden')) !== null);
  await page.tap('#r-trust [data-fk="help-city"]');
  await page.waitForSelector('.toast.show');
  check('The example: a form is turned away before anyone types, with the way to your own', /^Nothing is sent from the example ballot\. ?Start your own$/.test(await text(page, '.toast.show')) && !(await page.$('.sheet-panel.shelf')), await text(page, '.toast.show'));
  await page.tap('.ledger .row[data-item] [data-act="row"]');
  await page.tap('.row.is-open [data-act="note"]');
  check('A note on the example isn’t promised to be saved', (await page.$eval('.row.is-open textarea[data-note]', (e) => e.placeholder)) === 'Only you see this.');
  await page.fill('.row.is-open textarea[data-note]', 'Not kept');
  await page.tap('#r-trust [data-fk="help-support"]');
  await page.waitForSelector('[data-act="shelf-share"]');
  await page.tap('[data-act="shelf-share"]');
  await page.waitForSelector('#pass');
  check('Support’s way to share, on the example: focus lands on the page it opens', (await page.evaluate(() => document.activeElement?.id)) === 'pass-h', await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); // what's waiting to be saved would go now
  await page.waitForTimeout(400);
  check('None of it touched anything saved on the phone, and nothing was sent', (await everything(page)) === mine && !posts.length, posts.join(' '));
  await page.tap('[data-fk="example-out"]');
  await page.waitForSelector('#plan');
  check('Start your own opens the ballot they already have', (await query(page)) === '' && /80205/.test(await text(page, '#r-mast')) && !(await page.$('.trybar')));
  await page.waitForTimeout(500);
  check('and it’s exactly as it was', (await everything(page)) === mine);
  quiet(page, 'Someone with a ballot of their own');
  await ctx.close();
}
{
  // Every other ballot asked for on the example opens in the guide itself, where it can be saved.
  const { ctx, page } = await visit('/?try=example');
  await onExample(page);
  // Back to it from the browser's memory (which these browsers keep off): the page as it was left, brought back. The way out
  // answers 204, so the page stays, and then it's told what a browser would tell it.
  for (const [out, sel] of [['a city', '[data-ids="austin-tx"]'], ['a state’s races', '[data-act="choose-state"][data-st="TX"]']]) {
    let left = 0;
    const stay = (r) => { left++; return r.fulfill({ status: 204 }); };
    await page.route(/\?(place|state)=/, stay);
    await page.tap('[data-fk="browse"]');
    await page.waitForSelector(`.sheet-panel.shelf ${sel}`);
    check(`The list of cities on the example promises nothing is saved (${out})`, (await text(page, '.sheet-panel.shelf .sh-lede')) === 'Pick a place to open its ballot.', await text(page, '.sheet-panel.shelf .sh-lede'));
    await page.tap(`.sheet-panel.shelf ${sel}`);
    await page.waitForTimeout(400);
    await page.unroute(/\?(place|state)=/, stay);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await page.waitForTimeout(400);
    await page.waitForSelector('.vz-dots .d', { timeout: 8000 }).catch(() => {});
    await page.tap('.foot [data-act="cheat"]', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    check(`Back to the example after ${out}: whole, and it works`, left === 1 && !!(await page.$('#cheat')) && !(await page.$('.sheet-panel')) && !/Opening the ballot/.test(await text(page, '#r-mast')), `${left} ${await text(page, '#r-mast')}`);
    await page.goto(`${BASE}/?try=example`);
    await onExample(page);
  }
  await page.tap('[data-fk="browse"]');
  await page.waitForSelector('.sheet-panel.shelf [data-ids="austin-tx"]');
  await page.tap('.sheet-panel.shelf [data-ids="austin-tx"]');
  await page.waitForSelector('.door-place');
  check('A city from the list leaves the example for the guide itself', /^Austin, Texas/.test(await text(page, '.door-place')) && !(await page.$('.trybar')) && (await query(page)) === '', await text(page, '.door-place'));
  const LINK = '#v1~TX~austin-tx~78704~~~~';
  await page.goto(`${BASE}/?try=example`);
  await onExample(page);
  await page.evaluate((h) => { location.hash = h; }, LINK);
  await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Austin' && document.querySelector('#plan'));
  check('So does a save link opened over it', (await query(page)) === '' && !(await page.$('.trybar')));
  await page.goBack();
  await onExample(page);
  check('and Back from it is the example, not the link once more', (await query(page)) === '?try=example' && (await text(page, 'h1')) === 'Denver' && !(await page.evaluate(() => location.hash)));
  await page.goto('about:blank');
  await page.goto(`${BASE}/?try=example${LINK}`);
  await page.waitForSelector('#plan');
  check('A save link in the example’s own address is someone’s ballot, and wins', (await text(page, 'h1')) === 'Austin' && !(await page.$('.trybar')));
  await page.reload();
  await page.waitForSelector('#plan, .vz-dots');
  check('and a reload is still their ballot', (await query(page)) === '' && (await text(page, 'h1')) === 'Austin', `${await query(page)} ${await text(page, 'h1')}`);
  quiet(page, 'Out of the example');
  await ctx.close();
}
{
  // No signal: the example says so in its own place, never on a first page that would save nothing.
  let down = true;
  const { ctx, page } = await visit('/?try=example', (p) => p.route('**/data/place-denver-co.json', (r) => (down ? r.abort() : r.continue())));
  await page.waitForSelector('[data-act="retry"]');
  check('The example, when it can’t load: says so, with Try again and no ZIP box', /^We couldn’t load that ballot\./.test(await text(page, '.zip-err')) && !(await page.$('#zip')) && (await text(page, '.trybar p')) === EXAMPLE_SAYS);
  down = false;
  await page.tap('[data-act="retry"]');
  await onExample(page);
  check('and Try again opens it', (await text(page, '.vz-head')) === 'Your 30 picks: 28 won · 2 lost');
  await ctx.close();
}
{
  // Neither count hears of it (stats.ts): the build served as vote.kevinhg.com, both counts' scripts answered here.
  const HOST = 'https://vote.kevinhg.com';
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 380, height: 820 }, hasTouch: true, isMobile: true });
  const asked = [];
  await ctx.route('**/*', async (r) => {
    const u = new URL(r.request().url());
    if (u.origin === HOST && !u.pathname.startsWith('/_vercel/')) return r.fulfill({ response: await ctx.request.get(`${BASE}${u.pathname}${u.search}`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} }) });
    asked.push(u.hostname + u.pathname);
    return r.fulfill({ contentType: 'text/javascript', body: '' });
  });
  // `va` is the visit count's own queue: with it there already, an event would be written down whatever the host.
  await ctx.addInitScript(() => { window.told = []; window.va = (...a) => window.told.push(a); window.beads = (...a) => window.told.push(a); });
  const page = await ctx.newPage();
  await page.goto(`${HOST}/?try=example`);
  await onExample(page);
  await page.tap('.ledger .row [data-act="row"]');
  await page.waitForSelector('.row.is-open');
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await page.waitForTimeout(2500); // both load once the page has gone idle
  check('The example is in neither visit count: no script, no ballot, no screen, no step', !asked.length && !(await page.evaluate(() => window.told.length)), `${asked.join()} ${await page.evaluate(() => JSON.stringify(window.told))}`);
  await page.tap('[data-fk="example-out"]');
  await page.waitForSelector('.res-list');
  await page.waitForTimeout(2500);
  check('and Start your own is a visit like any other', asked.some((x) => /^vote\.kevinhg\.com\/_vercel\//.test(x)) && asked.some((x) => /beads\.js$/.test(x)) && (await page.evaluate(() => JSON.stringify(window.told))).includes('"start"'), asked.join());
  await ctx.close();
}
/* ---------- what the final check found (Dec 28) ---------- */
{
  const { ctx, page } = await visit('/');
  await page.waitForSelector('.res-list');
  check('First page of results: one question, so no step number', (await text(page, 'label[for="zip"]')) === 'Where do you vote?', await text(page, 'label[for="zip"]'));
  await page.goto(`${BASE}/#v1~TX~austin-tx~78704~~~~`);
  await page.waitForSelector('#i-tx-governor');
  // Down the ballot, over to What's next, and back by the page's own button: the row you left, where you left it.
  await page.evaluate(() => window.scrollTo(0, document.getElementById('i-tx-governor').getBoundingClientRect().top + window.scrollY - 200));
  const at = () => page.evaluate(() => Math.round(document.getElementById('i-tx-governor')?.getBoundingClientRect().top ?? -1));
  const was = await at();
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await page.tap('.foot [data-v="ballot"]');
  await page.waitForSelector('#i-tx-governor');
  check('What’s next, then Back to the ballot: your place is kept', was > 100 && Math.abs((await at()) - was) <= 2, `${was} then ${await at()}`);
  // There again, back by the browser, on to another row, and Forward: the newer place, not the first.
  await page.tap('.foot [data-act="cheat"]');
  await page.waitForSelector('#cheat');
  await page.goBack();
  await page.waitForSelector('#i-tx-governor');
  await page.waitForTimeout(300); // the browser's own scroll, on its way back
  await page.evaluate(() => window.scrollBy(0, 150));
  const newer = await at();
  await page.goForward();
  await page.waitForSelector('#cheat');
  await page.tap('.foot [data-v="ballot"]');
  await page.waitForSelector('#i-tx-governor');
  check('Back, on to another row, Forward, Back to the ballot: the newer place', Math.abs(newer - (was - 150)) <= 2 && Math.abs((await at()) - newer) <= 2, `${was}, ${newer}, then ${await at()}`);
  await page.evaluate(() => window.scrollBy(0, -150));
  await page.tap('#i-tx-governor [data-act="row"]');
  await page.waitForTimeout(700); // past the window in which a second tap is taken for the first one's echo
  await page.tap('#i-tx-governor [data-act="reader"]');
  await page.waitForSelector('.reader .rd');
  const full = await text(page, '.reader');
  check('Full details after the election: how it ended comes first, and that the rest was written before', /^Official\. Hinojosa won\. This page was written before the election\.$/.test(await text(page, '.rd-res')) && !/Now held by/.test(full), await text(page, '.rd-res'));
  check('Full details: dates in words, never 2026-10-09', /· Oct \d+, 2026/.test(full) && !/\b2026-\d\d-\d\d\b/.test(full), (full.match(/.{30}\b2026-\d\d-\d\d\b/) || [''])[0]);
  check('Full details: the research’s straight quotes are set curly, like the page’s own', !/[a-z]'[a-z]/.test(await text(page, '.reader .lede')) && /’/.test(await text(page, '.reader .lede')), await text(page, '.reader .lede'));
  quiet(page, 'Austin, down the ballot and back');
  await ctx.close();
}
{
  // The judges' header has two or three lines. Its paper is the middle of a picture (18% of air above, 20% below) that has to reach past them all.
  const { ctx, page } = await visit('/?try=before&place=austin-tx');
  await page.waitForSelector('.door-place');
  await page.tap('[data-act="setup-done"]');
  await page.waitForSelector('#sec-judicial .sec-sub');
  const seen = [];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(100);
    seen.push(await page.evaluate(() => {
      const h = document.querySelector('#sec-judicial > .sec-h'), p = getComputedStyle(h, '::before'), box = h.getBoundingClientRect(), words = h.querySelector('.sec-l').getBoundingClientRect();
      const top = box.top + parseFloat(p.top), tall = parseFloat(p.height);
      return [words.top - (top + tall * 0.18), top + tall * 0.8 - words.bottom].map(Math.round);
    }));
  }
  check('The judges’ header: every line of it is on the paper, with room', seen.flat().every((x) => x >= 6), JSON.stringify(seen));
  await ctx.close();
}
await browser.close();
console.log(`\n${passed} of ${passed + failed} checks passed.`);
process.exit(failed ? 1 : 0);
