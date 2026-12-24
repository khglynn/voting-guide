/* The iPhone app's App Store pictures, drawn from the site it carries (the app itself is khglynn/ios-apps, whose
   apps/voting/store/listing.json names these files). Each screen is the page as the app opens it, on the 6.9-inch iPhone at
   3x, set on the guide's own green paper with one line of caption: 1320 x 2868, the size Apple asks for.

     npm run build && npx vite preview --port 4173     then
     node tests/app-shots.mjs [out folder]             (default .tmp/app-store; BASE as in the other checks)

   The picks on them are made up here and take turns between the parties, and between yes and no, so no picture leans. */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { wearEdges } from './iphone-edges.mjs';

const BASE = (process.env.BASE || 'http://localhost:4173').replace(/\/$/, '');
const OUT = process.argv[2] || '.tmp/app-store';
const EDGES = { top: 62, bottom: 34, left: 0, right: 0 };
const press = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) throw new Error(`nothing at ${s}`); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); }, sel);
/* Put something `y` points down the screen. */
const at = (page, sel, y) => page.evaluate(([s, top]) => { const el = document.querySelector(s); if (!el) throw new Error(`nothing at ${s}`); window.scrollBy(0, el.getBoundingClientRect().top - top); }, [sel, y]);
const rest = (page, ms = 400) => page.waitForTimeout(ms);
/* A finished section folds under its heading: open it. */
const unfold = async (page, sec) => { if (await page.evaluate((s) => document.getElementById(`sec-${s}`)?.classList.contains('folded'), sec)) { await press(page, `#sec-${sec} .sec-cb`); await rest(page); } };
const open = async (page, id) => { await press(page, `.row[data-item="${id}"] [data-act="row"]`); await rest(page); await at(page, `#i-${id}`, 74); };

const BEFORE = '2026-10-19', AFTER = '2026-12-23';
/* Somebody's ballot, half done: every other party, every other yes. */
const read = async (f) => (await fetch(`${BASE}/data/${f}.json`)).json();
async function madeUp(state, place, zip) {
  const items = [...(await read(`state-${state}`)).items, ...(await read(`place-${place}`)).items];
  const picks = {}; let n = 0;
  for (const it of items) {
    if (it.kind === 'measure') { picks[it.id] = n++ % 2 ? 'NO' : 'YES'; continue; }
    if (it.ranked_choice || it.vote_for > 1 || it.candidates.length < 2) continue;
    if (it.is_retention) continue;
    const side = (p) => it.candidates.find((c) => c.party === p);
    const [a, b] = side('Democratic') && side('Republican') ? [side('Democratic'), side('Republican')] : it.candidates;
    picks[it.id] = (n++ % 2 ? a : b).name;
  }
  const key = `${state}|${place}`;
  return JSON.stringify({ v: 1, prefs: {}, ballots: { [key]: { zip, picks, setupDone: true } }, last: { key, zip } });
}
const AUSTIN = ['TX', 'austin-tx', '78704'], LA = ['CA', 'los-angeles-ca', '90012'], DENVER = ['CO', 'denver-co', '80202'];
const SHOTS = [
  { name: '1-ballot', title: 'Your whole ballot,\nin plain English', day: BEFORE, who: AUSTIN, go: async (p) => { for (const s of ['federal', 'state', 'judicial']) await unfold(p, s); await at(p, '#sec-federal', 70); } },
  { name: '2-race', title: 'Who endorsed\nwhom, side by side', day: BEFORE, who: LA, go: async (p) => { await unfold(p, 'state'); await open(p, 'ca-superintendent'); } },
  { name: '3-measure', title: 'What a yes or a no\nreally means', day: BEFORE, who: AUSTIN, go: async (p) => { await unfold(p, 'measures'); await open(p, 'tx-austin-prop-a'); } },
  { name: '4-plan', title: 'Leave with\na cheat sheet', day: BEFORE, who: AUSTIN, go: async (p) => { await press(p, '[data-act="cheat"]'); await rest(p); await p.evaluate(() => window.scrollTo(0, 0)); } },
  { name: '5-results', title: 'Then see how\nit turned out', day: AFTER, who: DENVER, go: (p) => at(p, '#vz', 74) },
];

/* The guide's own type, out of its built stylesheet. */
const text = async (p) => (await fetch(`${BASE}${p}`)).text();
const FACES = (await text((await text('/')).match(/href="(\/assets\/[^"]+\.css)"/)[1])).match(/@font-face\s*{[^}]*}/g).join('\n');
/* The clock, the signal and the battery, as every iPhone picture has them. */
const STATUS = `<div class="st"><b>9:41</b><svg viewBox="0 0 76 14" aria-hidden="true"><g fill="currentColor"><rect x="0" y="9" width="3" height="4" rx="1"/><rect x="5" y="6.5" width="3" height="6.5" rx="1"/><rect x="10" y="4" width="3" height="9" rx="1"/><rect x="15" y="1.5" width="3" height="11.5" rx="1"/><path d="M33 3.2c2.3 0 4.4.9 6 2.4l1.1-1.2A10.4 10.4 0 0 0 33 1.500a10.400 10.400 0 0 0-7.100 2.900L27 5.600a8.700 8.700 0 0 1 6-2.400zm0 3.700c1.300 0 2.500.5 3.400 1.300l1.200-1.200A6.700 6.700 0 0 0 33 5.200c-1.800 0-3.400.7-4.600 1.800l1.200 1.200A5 5 0 0 1 33 6.900zm0 3.500c-.700 0-1.300.3-1.800.7l1.800 1.900 1.800-1.900c-.5-.4-1.100-.7-1.800-.7z"/><rect x="50.500" y="3.500" width="17" height="7" rx="1.800"/><path d="M73 5v4a2.200 2.200 0 0 0 0-4z" opacity=".5"/></g><rect x="48.600" y="1.600" width="21" height="10.800" rx="3.400" fill="none" stroke="currentColor" opacity=".45"/></svg></div>`;
const frameHTML = (s, png) => `<!doctype html><meta charset="utf-8"><style>
${FACES}
html,body{margin:0;width:1320px;height:2868px;overflow:hidden}
body{position:relative;background:#3f6d61 url(/paper/stock.webp);background-size:768px;background-blend-mode:multiply;color:#f7f3e8;font-family:Archivo,sans-serif}
h1{position:absolute;top:70px;left:70px;right:70px;height:480px;margin:0;display:flex;align-items:center;justify-content:center;text-align:center;font-size:138px;line-height:1.02;font-weight:800;font-variation-settings:"wdth" 80;white-space:pre-line}
.ph{position:absolute;left:50%;bottom:92px;width:1012px;height:2199px;transform:translateX(-50%);border-radius:92px;overflow:hidden;box-shadow:0 0 0 12px #1b2622,0 50px 110px rgba(10,24,20,.5)}
.ph img{display:block;width:100%;height:100%}
.st{position:absolute;top:0;left:0;right:0;height:142px;display:flex;justify-content:space-between;align-items:center;padding:14px 74px 0 104px;box-sizing:border-box;color:#1f2623}
.st b{font:600 40px -apple-system,"SF Pro Text",Helvetica,sans-serif}.st svg{height:33px}
.isl{position:absolute;top:32px;left:50%;width:290px;height:84px;margin-left:-145px;border-radius:42px;background:#000}
</style><h1>${s.title}</h1><div class="ph"><img src="data:image/png;base64,${png.toString('base64')}" alt="">${STATUS}<i class="isl"></i></div>`;

fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
await Promise.all(SHOTS.map(async (s) => {
  const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  await ctx.addInitScript(() => { Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { kevinhg: { postMessage() {} } } } }); });
  await ctx.addInitScript((v) => localStorage.setItem('vg2', v), await madeUp(...s.who));
  await ctx.route('https://vote.kevinhg.com/**', (r) => r.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }));
  const page = await ctx.newPage();
  await wearEdges(page, EDGES);
  await page.goto(`${BASE}/?today=${s.day}`);
  await page.waitForSelector('#plan', { timeout: 8000 }); await rest(page, 600);
  await s.go(page); await rest(page);
  const png = await page.screenshot();
  await ctx.close();
  const frame = await browser.newPage({ viewport: { width: 1320, height: 2868 } });
  await frame.route('**/frame', (r) => r.fulfill({ contentType: 'text/html', body: frameHTML(s, png) })); // at the site's own address, so its paper loads
  await frame.goto(`${BASE}/frame`, { waitUntil: 'load' });
  await frame.evaluate(() => document.fonts.ready); await rest(frame, 200);
  await frame.screenshot({ path: path.join(OUT, `${s.name}.jpg`), type: 'jpeg', quality: 92 }); // no see-through layer for Apple to refuse
  await frame.close();
}));
await browser.close();
console.log(SHOTS.map((s) => path.join(OUT, `${s.name}.jpg`)).join('\n'));
