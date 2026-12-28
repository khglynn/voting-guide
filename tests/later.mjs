#!/usr/bin/env node
/* An election after November's: Chicago's on Feb 23, 2027 (data/elections/<day>/, src/model/elections.ts).

     npm run build && npx vite preview --port 4173     then
     npm run test:later                                (BASE=http://localhost:4173)

   What a Chicago voter does with it on a phone: finds it on the first page, types a ZIP or an address, gets the ward,
   police district and ward questions that are theirs, keeps their picks, and still has November's ballot a tap away.
   Then the day itself, the day after, and a candidate who comes off the ballot. The Census is a stand-in here, at a
   public building. The day is pinned, so this passes any day. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loud, onlyFoot, OWN, told } from './loud.mjs';
const { chromium } = await import(process.env.PW_PATH || 'playwright');
const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
const FEB = 'chicago-il-2027-02-23';
const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data');
if (!fs.existsSync(path.join(DATA, `place-${FEB}.json`))) { console.log('SKIP  No later election on file, so nothing to test.'); process.exit(0); }
const bundle = JSON.parse(fs.readFileSync(path.join(DATA, `place-${FEB}.json`), 'utf8'));
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };

const browser = await chromium.launch();
const HALL = { x: -87.63195, y: 41.88384, city: 'Chicago', zip: '60602' }; // Chicago City Hall, Ward 42, Police District 1
const PARK = { x: -87.8093, y: 41.9211, city: 'Elmwood Park', zip: '60707' }; // Elmwood Park's village hall, outside the city
const EDGE = { x: -87.7955, y: 41.9222, city: 'Chicago', zip: '60707' }; // Rutherford Sayre Park, on the city's side of the same ZIP
const LIVE = 'https://vote.kevinhg.com'; // `live`: the same build at the guide's own address, where Kevin's own count runs (a stand-in here)
async function visit(url, { day = '2026-12-25', census = HALL, before = null, live = false } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 380, height: 820 }, hasTouch: true, isMobile: true, timezoneId: 'America/Chicago' });
  const site = new URL(BASE).origin;
  if (BYPASS) await ctx.route((u) => u.origin === site, (r) => r.continue({ headers: { ...r.request().headers(), 'x-vercel-protection-bypass': BYPASS } }));
  await ctx.route((u) => u.origin !== site || u.pathname.startsWith('/_vercel/'), (r) => r.abort());
  await ctx.route('https://geocoding.geo.census.gov/**', (r) => {
    const cb = new URL(r.request().url()).searchParams.get('callback');
    const answer = { result: { addressMatches: [{ matchedAddress: `TEST, ${census.city.toUpperCase()}, IL, ${census.zip}`, coordinates: { x: census.x, y: census.y }, geographies: {
      States: [{ STATE: '17' }], Counties: [{ BASENAME: 'Cook', NAME: 'Cook County', GEOID: '17031' }], 'Incorporated Places': [{ BASENAME: census.city }], '2020 Census Blocks': [{ INTPTLAT: String(census.y), INTPTLON: String(census.x) }] } }] } };
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: `${cb}(${JSON.stringify(answer)})` });
  });
  if (live) {
    await ctx.route(`${LIVE}/**`, async (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.startsWith('/_vercel/')) return r.fulfill({ contentType: 'text/javascript', body: '' });
      try { return await r.fulfill({ response: await ctx.request.get(`${BASE}${u.pathname}${u.search}`, { headers: BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {} }) }); } catch { /* the context closed meanwhile */ }
    });
    await ctx.route('https://gabby.kevinhg.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: OWN }));
  }
  const page = await ctx.newPage();
  page.bad = []; page.asked = [];
  page.on('pageerror', (e) => page.bad.push(e.message));
  page.on('request', (r) => page.asked.push(new URL(r.url()).pathname));
  await page.clock.setFixedTime(new Date(`${day}T18:00:00Z`));
  if (before) await before(page);
  await page.goto(`${live ? LIVE : BASE}${url}`);
  await page.waitForSelector('h1');
  return { ctx, page };
}
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
const texts = (page, sel) => page.$$eval(sel, (els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
const rows = (page) => page.$$eval('.ledger [data-item]', (els) => els.map((e) => e.dataset.item));
const toBallot = async (page) => { await page.waitForSelector('.door-place, .ledger'); if (await page.$('[data-act="setup-done"]')) await page.tap('[data-act="setup-done"]'); await page.waitForSelector('.ledger'); };
const address = async (page) => { await page.tap('[data-act="addr-open"]'); await page.fill('#addr-in', 'a test lookup'); await page.tap('form[data-form="addr"] button[type=submit]'); };
const quiet = (page, name) => check(`${name}: nothing threw`, !page.bad.length, page.bad.join(' | '));
const all = [];
const block = (name, fn) => all.push([name, fn]);

block('The first page', async () => {
  let land; const wait = new Promise((r) => { land = r; });
  const { ctx, page } = await visit('/', { before: (p) => p.route('**/data/index.json', async (r) => { await wait; await r.continue(); }) });
  const top = () => page.$eval('[data-act="setup-done"]', (e) => Math.round(e.getBoundingClientRect().top));
  const was = await top();
  land();
  await page.waitForSelector('.ahead:not(.ahead-wait)');
  check('First page: Chicago’s vote is on it, by its day', /^Chicago votes Tue, Feb 23\. See who’s running\. See the ballot$/.test(await text(page, '.ahead')), await text(page, '.ahead'));
  check('First page: nothing moved when it came', (await top()) === was, `${was} then ${await top()}`);
  check('First page: November’s results still lead it', (await text(page, 'h1')) === 'See how your ballot landed.');
  await page.tap('.ahead button');
  await toBallot(page);
  check('One tap opens February’s ballot', /^City election, Tue, Feb 23, 2027/.test(await text(page, '.elect')), await text(page, '.elect'));
  quiet(page, 'First page'); await ctx.close();
});

block('An address', async () => {
  const { ctx, page } = await visit('/');
  await page.waitForSelector('.ahead:not(.ahead-wait)');
  await address(page);
  await toBallot(page);
  await page.waitForFunction(() => document.querySelectorAll('.ledger [data-item]').length > 5);
  const on = await rows(page);
  const wards = on.filter((x) => /-ward-\d+$/.test(x)), police = on.filter((x) => /police-council/.test(x));
  check('Address: the ward and the police district are this voter’s, one of each', wards.join() === 'il-chicago-2027-ward-42' && police.join() === 'il-chicago-2027-police-council-1', on.join());
  check('Address: the mayor and the treasurer are on it, and nothing of November’s', on.includes('il-chicago-2027-mayor') && on.includes('il-chicago-2027-treasurer') && on.every((x) => /^il-chicago-2027-/.test(x)), on.join());
  const mine = bundle.items.filter((i) => i.kind === 'measure' && !i.only_in).map((i) => i.id);
  check('Address: every citywide question, and none left waiting for a ward', mine.every((x) => on.includes(x)) && !(await page.$('.asked')), on.filter((x) => /-q-/.test(x)).join());
  check('Address: it says names can still change, and from which list', /Names can still change\. This is the election board’s list from /.test(await text(page, '.ledger, #r-ballot') + (await texts(page, '.heads, .hu, .headsup, main p')).join(' ')));
  const pick = bundle.items.find((i) => i.id === 'il-chicago-2027-mayor').candidates[1].name;
  await page.tap('.row-hd[data-id="il-chicago-2027-mayor"]');
  await page.waitForSelector('#i-il-chicago-2027-mayor .ob');
  check('A race still open to challenge names who, and links the board’s list', /Challenged:/.test(await text(page, '#i-il-chicago-2027-mayor .roster')) && /\/getting-ballot\/candidates$/.test(await page.$eval('#i-il-chicago-2027-mayor .roster a', (a) => a.href)), await text(page, '#i-il-chicago-2027-mayor .roster'));
  await page.locator(`#i-il-chicago-2027-mayor button[data-act="pick"][data-v="${pick}"]`).first().tap();
  await page.waitForTimeout(200);
  await page.reload(); await toBallot(page);
  const store = JSON.parse(await page.evaluate(() => localStorage.getItem('vg2')));
  const key = Object.keys(store.ballots).find((k) => k.includes(FEB));
  check('A pick is kept under February’s ballot, never November’s', !!key && store.ballots[key].picks['il-chicago-2027-mayor'] === pick && !Object.keys(store.ballots).some((k) => /chicago-il(?!-2027)/.test(k)), Object.keys(store.ballots).join());
  check('The address itself is nowhere in what’s saved', !/test lookup/i.test(JSON.stringify(store)));
  await page.tap('[data-act="other-ballot"]');
  await page.waitForFunction(() => !document.querySelector('.elect') && document.querySelector('.ledger'));
  check('November’s ballot is one tap away, as it was', (await rows(page)).every((x) => !/^il-chicago-2027-/.test(x)) && (await rows(page)).length > 5);
  quiet(page, 'An address'); await ctx.close();
});

block('The guide as it was', async () => {
  // On November's ballot today, February's is a tap away. In the guide as it was on Oct 30 it isn't: going back to that
  // day from it would show February's races under October's date.
  const go = '.plan-next [data-act="other-ballot"]';
  const now = await visit('/');
  await now.page.fill('#zip', '60619'); await toBallot(now.page);
  await now.page.tap('[data-act="other-ballot"]');
  await now.page.waitForFunction(() => !document.querySelector('.elect') && document.querySelector('.plan-next'));
  check('November’s ballot today opens February’s', !!(await now.page.$(go)));
  quiet(now.page, 'November’s ballot today'); await now.ctx.close();
  const { ctx, page } = await visit('/?try=before');
  await page.fill('#zip', '60619'); await toBallot(page);
  await page.tap('[data-act="see-landed"]');
  await page.waitForSelector('.plan-next');
  check('As it was, the results say when Chicago votes next, with no way to its ballot in there', /Feb 23, 2027/.test(await text(page, '.plan-next')) && !(await page.$(go)), await text(page, '.plan-next'));
  await page.waitForTimeout(700);
  await page.tap('[data-act="see-before"]');
  await page.waitForSelector('[data-act="see-landed"]');
  check('and Oct 30 is November’s ballot', (await rows(page)).length > 5 && (await rows(page)).every((x) => !/^il-chicago-2027-/.test(x)));
  quiet(page, 'The guide as it was'); await ctx.close();
});

block('No ward yet', async () => {
  const { ctx, page } = await visit('/');
  await page.waitForSelector('.ahead:not(.ahead-wait)');
  await page.fill('#zip', '60614');
  await page.waitForSelector('.door-place');
  check('A ZIP turns the first page into the plan page, for February', (await text(page, '.dateline')) === 'City election, Tue, Feb 23, 2027' && (await text(page, 'h1')) === 'Quickly make your voting plan.', await text(page, '.dateline'));
  await toBallot(page);
  const n = bundle.items.filter((i) => i.only_in).length;
  check('The questions only some wards get wait in one line', (await text(page, '.asked')).startsWith(`${n} more questions are only on some ballots.`), await text(page, '.asked'));
  check('The question about wards says ward', (await texts(page, '.is-q')).some((t) => /Alderperson.*Pick your ward/.test(t)), (await texts(page, '.is-q')).join(' | '));
  quiet(page, 'No ward yet'); await ctx.close();
});

block('A ward picked by hand', async () => {
  const { ctx, page } = await visit(`/?place=${FEB}`);
  await page.waitForSelector('.door-place');
  // No newspaper has endorsed yet: the switch is on, the groups that have are there to pick, and a tap picks one.
  const papers = bundle.endorsers.some((e) => e.default_on);
  if (!papers) {
    check('Endorsements: the groups are there to pick, none chosen for you', (await page.getAttribute('[data-act="ends"]', 'aria-checked')) === 'true' && (await texts(page, '#setup .su-chips .chip')).join().includes('Unions') && !(await page.$('#setup .su-chips [aria-pressed="true"]')), (await texts(page, '#setup .su-chips .chip')).join());
    await page.tap('[data-act="ends"]');
    check('Endorsements: off is off', (await page.getAttribute('[data-act="ends"]', 'aria-checked')) === 'false' && !(await page.$('#setup .su-chips')));
    await page.tap('[data-act="ends"]');
  }
  await page.waitForSelector('#setup [data-k="unions"]');
  await page.tap('#setup [data-k="unions"]');
  check('Endorsements: one tap turns the unions on', (await page.getAttribute('#setup [data-k="unions"]', 'aria-pressed')) === 'true');
  await toBallot(page);
  const q = bundle.items.find((i) => i.only_in && i.only_in.some((x) => !x.precincts));
  const n = /\d+/.exec(q.only_in.find((x) => !x.precincts).district)[0];
  await page.locator('.is-q .row-hd').first().tap();
  await page.tap(`[data-act="district"][data-v="il-chicago-2027-ward-${n}"]`);
  await page.waitForTimeout(200);
  check('A ward picked by hand brings its own questions at once', (await rows(page)).includes(q.id) && !(await page.$('.asked')), n);
  await page.tap('.foot [data-act="cheat"]'); await page.waitForSelector('#cheat');
  check('My plan names this vote’s year', /From Kevin’s 2027 voting guide\./.test(await text(page, '#cheat')));
  await page.tap('.foot [data-v="pass"]'); await page.waitForSelector('#pass');
  check('The message for groups gives the city’s day, not the state’s', /^Election Day in Chicago is Tue, Feb 23\. Early voting in Chicago runs/.test(await text(page, '#msg-pub')), (await text(page, '#msg-pub')).slice(0, 120));
  quiet(page, 'A ward picked by hand'); await ctx.close();
});

block('Out of the city', async () => {
  const { ctx, page } = await visit('/', { census: PARK });
  await page.waitForSelector('.ahead:not(.ahead-wait)');
  await address(page);
  await toBallot(page);
  check('An address in another town never gets Chicago’s election', !(await page.$('.elect')) && (await rows(page)).every((x) => !/^il-chicago-/.test(x)), (await rows(page)).slice(0, 5).join());
  quiet(page, 'Out of the city'); await ctx.close();
});

block('A ZIP on the city’s edge', async () => {
  const unsure = async (page) => {
    await page.waitForSelector('.ahead:not(.ahead-wait)');
    await page.fill('#zip', '60707');
    await page.tap('.choose [data-fk="cp-unsure"]');
    await toBallot(page);
  };
  const card = (page) => text(page, '.cov-card');
  const { ctx, page } = await visit('/', { census: EDGE });
  await unsure(page);
  check('City’s edge: "I’m not sure" says the ZIP is split, never that the city is in the guide now', /^60707 is split between Chicago and Elmwood Park/.test(await card(page)) && !(await page.$('.elect')), (await card(page)).slice(0, 120));
  await address(page);
  await page.waitForSelector('.elect');
  await page.waitForSelector('.addr-set');
  await page.waitForFunction(() => !document.querySelector('.addr-map[data-pending], .is-q'));
  check('City’s edge: a Chicago address there opens February’s ballot with its ward, and says why', /^City election, Tue, Feb 23, 2027/.test(await text(page, '.elect')) && /Your address is in Chicago, so here is its Feb 23 ballot\./.test(await text(page, '.addr-moved')) && /Ward \d+/.test(await text(page, '.addr-set')) && !(await page.$('.asked')), `${await text(page, '.addr-moved')} ${await text(page, '.addr-set')}`);
  quiet(page, 'City’s edge'); await ctx.close();
  const two = await visit('/', { census: PARK });
  await unsure(two.page);
  await address(two.page);
  await two.page.waitForSelector('.addr-found');
  check('City’s edge: an Elmwood Park address hears it has no vote on Feb 23', (await text(two.page, '.addr-moved')) === 'Your address isn’t in Chicago, so you don’t vote in its Feb 23 election. Here are Illinois’s statewide races from Nov 3.', await text(two.page, '.addr-moved'));
  check('City’s edge: it stays on Illinois’s races, and the card stops asking which town', !(await two.page.$('.elect')) && !/split between|in the guide now/.test(await card(two.page)) && /Ask Kevin to add my city/.test(await card(two.page)), (await card(two.page)).slice(0, 120));
  quiet(two.page, 'City’s edge, from Elmwood Park'); await two.ctx.close();
});

block('A ward the map couldn’t give', async () => {
  const { ctx, page } = await visit('/', { before: (p) => p.route('**/map-*-wards.topo.json', (r) => r.abort()) });
  await page.waitForSelector('.ahead:not(.ahead-wait)');
  await address(page);
  await toBallot(page);
  await page.waitForSelector('.asked [data-act="goto"]');
  await page.tap('.sec:has(.is-q) [data-act="sec-count"]');
  await page.waitForFunction(() => !document.querySelector('.is-q'));
  await page.tap('.asked [data-act="goto"]');
  await page.waitForSelector('.is-q .ob');
  check('No ward from the address: "Pick yours" opens the ward question, its folded section too', /Alderperson/.test(await text(page, '.is-q')), await text(page, '.is-q'));
  quiet(page, 'A ward the map couldn’t give'); await ctx.close();
});

block('The day, and the day after', async () => {
  for (const [day, name, re] of [['2027-02-23', 'On the day', /^Today is Election Day\./], ['2027-02-24', 'The day after', /^Results are still coming in\./]]) {
    const { ctx, page } = await visit(`/?place=${FEB}`, { day });
    await toBallot(page);
    check(`${name}: the plan says so`, re.test(await text(page, '.plan-h')), await text(page, '.plan-h'));
    const body = await text(page, 'body');
    check(`${name}: no row waits on a count that isn’t coming, and November’s file is never asked for`, !/Checking…|Checking results/.test(body) && !page.asked.some((x) => /^\/results\//.test(x)), page.asked.filter((x) => /results/.test(x)).join());
    if (day > '2027-02-23') {
      const res = await page.$eval('[data-fk="plan-results"]', (e) => `${e.textContent} ${e.href}`);
      check('The day after: the gold button opens the city’s results page', res === 'Chicago results https://chicagoelections.gov/elections/results', res);
      check('The day after: the first page has moved on', !/Names can still change/.test(body));
      await page.tap('.foot [data-act="cheat"]'); await page.waitForSelector('#cheat');
      await page.tap('.foot [data-v="pass"]'); await page.waitForSelector('#pass');
      const pub = await text(page, '#msg-pub');
      check('The day after: the message for groups is about the city’s count, with its one official link', /^Election results for Chicago are coming in\. Official results for Chicago: https:\S+/.test(pub) && !/Illinois|Commissioners results/.test(pub), pub.slice(0, 200));
    }
    quiet(page, name); await ctx.close();
  }
  const { ctx, page } = await visit('/', { day: '2027-02-24' });
  await page.waitForSelector('.res-list');
  check('The day after: the first page stops saying Chicago votes', !(await page.$('.ahead')));
  await ctx.close();
});

block('A name that comes off', async () => {
  const gone = bundle.items.find((i) => i.id === 'il-chicago-2027-mayor').candidates[2].name;
  const { ctx, page } = await visit(`/?place=${FEB}`);
  await toBallot(page);
  await page.tap('.row-hd[data-id="il-chicago-2027-mayor"]');
  await page.locator(`#i-il-chicago-2027-mayor button[data-act="pick"][data-v="${gone}"]`).first().tap();
  await page.waitForTimeout(200);
  await page.route(`**/data/place-${FEB}.json`, (r) => {
    const b = JSON.parse(JSON.stringify(bundle)); const m = b.items.find((i) => i.id === 'il-chicago-2027-mayor');
    m.candidates = m.candidates.filter((c) => c.name !== gone); m.off_ballot = [...(m.off_ballot || []), { name: gone, why: 'removed' }];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
  });
  await page.reload(); await toBallot(page); await page.waitForTimeout(300);
  const store = JSON.parse(await page.evaluate(() => localStorage.getItem('vg2')));
  const kept = store.ballots[Object.keys(store.ballots).find((k) => k.includes(FEB))];
  check('Off the ballot: the pick is cleared, and the page says whose it was', kept.picks['il-chicago-2027-mayor'] === undefined && (await text(page, 'body')).includes(gone), JSON.stringify(kept.picks));
  quiet(page, 'A name that comes off'); await ctx.close();
});

/* Kevin's own count (src/stats.ts) must not learn that this is Chicago's ballot, the ward, a race or a pick. The same walk
   on Chicago's ballot by ZIP, by address and from the first page's own line, and on Austin's of November: every screen has
   to be the same page outside its quiet parts (loud.mjs), and the count has to be told the same words. */
block('Kevin’s own count', async () => {
  const seen = new Map(); // screen -> what's outside its quiet parts -> the walks that saw it
  const walk = async (who, open) => {
    const { ctx, page } = await visit('/', { live: true });
    await page.waitForSelector('.ahead:not(.ahead-wait)');
    const note = async (screen) => { const is = await loud(page), by = seen.get(screen) || seen.set(screen, new Map()).get(screen); by.set(is, [...(by.get(is) || []), who]); };
    await told(page);
    await note('first page');
    await open(page, () => note('first page'));
    await page.waitForSelector('.door-place');
    await note('first page');
    await toBallot(page);
    await note('ballot');
    // Each question about where you live: Chicago's ward and police district, answered by hand on the ZIP's ballot.
    for (const id of await page.$$eval('.is-q .row-hd', (els) => els.map((e) => e.dataset.id))) {
      await page.locator(`.row-hd[data-id="${id}"]`).first().tap();
      await page.waitForSelector('.dq [data-act="district"]');
      await note('ballot');
      await page.locator('.dq [data-act="district"]').first().tap();
      await note('ballot');
    }
    if (await page.$('[data-fk="asked"]')) await note('ballot');
    // A race, a pick in it, a question, and the full details of one.
    const race = await page.$$eval('.ledger .row-hd', (els) => els.map((e) => e.dataset.id).filter((x) => !x.startsWith('q:')));
    for (const id of [race[0], race[race.length - 1]]) {
      const hd = page.locator(`.row-hd[data-id="${id}"]`).first();
      if ((await hd.getAttribute('aria-expanded')) !== 'true') await hd.tap();
      await note('ballot');
      const pick = page.locator('.row.is-open [data-act="pick"]').first();
      if (await pick.count()) { await pick.tap(); await note('ballot'); }
    }
    if (!(await page.$('.row.is-open'))) await page.locator(`.row-hd[data-id="${race[0]}"]`).first().tap();
    await page.locator('.row.is-open [data-act="reader"]').first().tap();
    await page.waitForSelector('#r-sheet [data-act="reader-close"]');
    await note('ballot');
    await page.locator('[data-act="reader-close"]').last().tap();
    await page.waitForFunction(() => !document.querySelector('#r-sheet [data-act="reader-close"]'));
    for (const open1 of ['.foot [data-act="toc"]', '[data-act="picks"]']) {
      if (!(await page.locator(open1).first().isVisible().catch(() => false))) continue;
      await page.locator(open1).first().tap();
      await page.waitForSelector('#r-sheet .sheet-panel');
      await note('ballot');
      await page.locator('.sheet-panel [data-act="sheet-close"]').first().tap();
      await page.waitForFunction(() => !document.querySelector('#r-sheet .sheet-panel'));
    }
    await page.tap('.foot [data-act="cheat"]'); await page.waitForSelector('#cheat');
    await note('My plan'); // the foot's "Bug or idea?" link names the page it's on
    await page.tap('.foot [data-v="pass"]'); await page.waitForSelector('#pass');
    await note('first page'); // no foot, as there: the page draws its own
    const said = await told(page);
    check(`Kevin’s own count, ${who}: it's asked for no words`, (await page.evaluate(() => [window.__own?.app, window.__own?.private].join())) === 'vote,all');
    quiet(page, `Kevin’s own count, ${who}`);
    await ctx.close();
    return said;
  };
  // The script it stands in for reads the address too: a word someone put after its # is gone before it could.
  const word = await visit('/#chicago-il', { live: true });
  await told(word.page);
  const first = word.page.url();
  await word.page.evaluate(() => { location.hash = '#ward-42'; }); await word.page.waitForTimeout(100);
  check('Kevin’s own count: a word after the address’s # is dropped, there at the start or put there later', first === `${LIVE}/` && word.page.url() === `${LIVE}/`, `${first} ${word.page.url()}`);
  await word.ctx.close();
  const zip = (z) => async (page) => { await page.fill('#zip', z); };
  const walks = {
    'Austin’s November ballot': zip('78704'),
    'Chicago’s, by ZIP': zip('60614'),
    'Chicago’s, on the ZIP it shares with Elmwood Park': async (page, note) => { await page.fill('#zip', '60707'); await page.waitForSelector('[data-act="choose-place"]'); await note(); await page.locator(`[data-act="choose-place"][data-ids="${FEB}"]`).tap(); },
    'Chicago’s, by address': async (page, note) => { await page.tap('[data-act="addr-open"]'); await note(); await page.fill('#addr-in', 'a test lookup'); await page.tap('form[data-form="addr"] button[type=submit]'); },
    'Chicago’s, from the first page’s line': async (page) => { await page.tap('.ahead button'); },
  };
  const said = await Promise.all(Object.entries(walks).map(([who, open]) => walk(who, open)));
  for (const [screen, by] of seen) check(`Kevin’s own count: outside its quiet parts, “${screen}” is the same for Chicago as for Austin, whatever is open or picked`, by.size === 1 && onlyFoot([...by.keys()][0]), [...by].map(([is, who]) => `${[...new Set(who)].join(' and ')}: ${is.slice(0, 600)}`).join(' || '));
  // The same fixed words, with "Gave a ZIP" only from those who typed one.
  const plain = 'screen:  > step: Gave a ZIP > screen: The ballot > step: Saw their ballot > step: Opened a race > screen: Full details > screen: The ballot > screen: My plan > screen: Help friends vote';
  const names = Object.keys(walks);
  check('Kevin’s own count: it is told the same fixed words about each', said.every((x, i) => x === (/ZIP|Austin/.test(names[i]) ? plain : plain.replace(' > step: Gave a ZIP', ''))), said.join(' || '));
});

await Promise.all(all.map(([name, fn]) => fn().catch((e) => check(`${name}: finished`, false, String(e.message || e).split('\n')[0]))));
await browser.close();
console.log(`\n${passed} of ${passed + failed} checks passed.`);
process.exit(failed ? 1 : 0);
