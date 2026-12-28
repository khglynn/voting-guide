#!/usr/bin/env node
/*
 * Page tests: the static pages for search engines and AI assistants (src/pages/site.ts, scripts/build-pages.mjs),
 * checked without a browser. Loads the real TypeScript through Vite's SSR loader, as tests/model.mjs does, and
 * renders every page from the built bundles in public/data/.
 *
 *   npm run data && node tests/pages.mjs            (and, after `npm run build`, it checks dist/ too)
 *
 * What it guards:
 *   - a page for every place and every state, each with its name, its races and measures, its dates, a canonical
 *     address and structured data that parses, and a button into the app set to that place
 *   - the walls: no pick, endorser name or lean on a page; no ZIP list or research note (zip_caveats); no em
 *     dashes or all caps in the page's own words
 *   - sitemap.xml, robots.txt and llms.txt: every page, nothing with a # or a ?, real lastmod dates
 *   - IndexNow sends only what changed (scripts/indexnow.mjs)
 *   - the built site: no noindex, the canonical on the home page, one file per page, the headers in vercel.json
 * Exit code 1 if anything fails.
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { createServer } from 'vite';
import { changedUrls } from '../scripts/indexnow.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');
if (!fs.existsSync(path.join(DATA, 'index.json'))) { console.error('No built data. Run `npm run data` first.'); process.exit(2); }
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const index = read('index.json');
const data = { index, states: {}, places: {} };
for (const st of Object.keys(index.states)) data.states[st] = read(`state-${st}.json`);
for (const id of Object.keys(index.places)) data.places[id] = read(`place-${id}.json`);
// The later elections' ballots (index.json's `later`) are places too, each with its own day's state bundle.
const laterIds = Object.keys((index.later || { places: {} }).places);
data.later = Object.fromEntries(Object.keys((index.later || { states: {} }).states).map((k) => [k, read(`state-${k}.json`)]));
for (const id of laterIds) data.places[id] = read(`place-${id}.json`);
const stateOf = (pb) => (pb.election ? data.later[`${pb.state}-${pb.election}`] : data.states[pb.state]);

const vite = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
const site = await vite.ssrLoadModule('/src/pages/site.ts');
const bl = await vite.ssrLoadModule('/src/ballot.ts');
const labels = await vite.ssrLoadModule('/src/model/labels.ts');
const st8 = await vite.ssrLoadModule('/src/state.ts');
const { fmtDate } = await vite.ssrLoadModule('/src/util.ts');

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  (${extra})` : ''}`); };
const TODAY = '2026-10-28';
/* A page sets the data's straight quotes curly (util.curly), so the two are compared with both straight. */
const straight = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const norm0 = (x) => straight(String(x || '')).replace(/\s+/g, ' ').trim();
const A = site.PLACEHOLDER;
const unesc = (s) => straight(s).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const textOf = (html) => unesc(html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const bodyOf = (html) => html.split('<body')[1] || '';
const ldOf = (html) => { const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/); return m ? JSON.parse(m[1]) : null; };

const pages = site.allPages(data, A, TODAY);
const placeIds = [...Object.keys(index.places), ...laterIds];
const stateCodes = Object.keys(index.states);

/* ---------- one page per place and per state ---------- */
check('a page for every place and every state', pages.filter((p) => p.kind === 'place').length === placeIds.length && pages.filter((p) => p.kind === 'state').length === stateCodes.length, `${pages.length} pages for ${placeIds.length} places and ${stateCodes.length} states`);
check('every page has its own address and file', new Set(pages.map((p) => p.path)).size === pages.length && new Set(pages.map((p) => p.file)).size === pages.length);
check('no address holds five digits in a row, an @, a # or a ?', pages.every((p) => !/\d{5}|@|#|\?/.test(p.path)), pages.map((p) => p.path).filter((x) => /\d{5}|@|#|\?/.test(x)).join(' '));

const bad = { title: [], canon: [], h1: [], button: [], items: [], dates: [], ld: [], walls: [], copy: [] };
const OUR_WORDS = /—|–|\b[A-Z]{4,}\b/;
for (const id of placeIds) {
  const p = pages.find((x) => x.path === `/${id}`);
  const pb = data.places[id];
  const short = site.pageLabel(data, pb.of || id);
  if (!p) { bad.title.push(`${id}: no page`); continue; }
  if (!p.title.includes(short) || p.title.length > 65 || !p.description.includes(short) || p.description.length > 160) bad.title.push(`${id}: "${p.title}" / ${p.description.length} chars`);
  if (!p.html.includes(`<link rel="canonical" href="${site.ORIGIN}/${id}">`)) bad.canon.push(id);
  if (!new RegExp(`<h1 class="place">${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</h1>`).test(p.html.replace(/&#39;/g, "'"))) bad.h1.push(id);
  if (!p.html.includes(`href="/?place=${id}"`)) bad.button.push(id);
  // Every race and measure the app would show on this place's ballot, by its row title (district races once).
  const ballot = bl.buildBallot(stateOf(pb), [pb]);
  st8.S.ballot = ballot;
  const text = textOf(bodyOf(p.html));
  const missing = ballot.items.filter((it) => !text.includes(norm0(labels.rowTitle(it).title)));
  if (missing.length) bad.items.push(`${id}: ${missing.slice(0, 3).map((it) => labels.rowTitle(it).title).join(' | ')}${missing.length > 3 ? ` +${missing.length - 3}` : ''}`);
  if (!text.includes(`Election Day: ${fmtDate(pb.election || '2026-11-03')}`) || (ballot.howto.early_in_person.available && ballot.howto.early_in_person.start && !text.includes('voting: '))) bad.dates.push(id);
  // Structured data: it parses, and it says what the page is.
  const ld = ldOf(p.html);
  const wp = ld && ld['@graph'].find((g) => g['@type'] === 'WebPage');
  const bc = ld && ld['@graph'].find((g) => g['@type'] === 'BreadcrumbList');
  if (!wp || wp.url !== `${site.ORIGIN}/${id}` || wp.dateModified !== p.lastmod || !bc || bc.itemListElement.length !== 3) bad.ld.push(id);
  // The walls. No endorser's name (unless it's also a candidate's or an office's on this ballot), no lean, no picks,
  // no research notes, no ZIP list.
  const names = new Set(ballot.items.flatMap((it) => (it.kind === 'contest' ? [...it.candidates.map((c) => c.name), it.office] : [it.number])));
  const leaked = ballot.endorsers.filter((e) => e.name.length >= 8 && !names.has(e.name) && text.includes(e.name)).map((e) => e.name);
  const head = `${p.title} ${p.description} ${JSON.stringify(ld)}`;
  const zipsShown = pb.zips.filter((z) => text.includes(z));
  if (leaked.length || /\bendors/i.test(head) || /\b(lean left|lean right|we recommend|vote (yes|no) on)\b/i.test(text) || zipsShown.length > 1 || (pb.zip_caveats && text.includes(pb.zip_caveats.slice(0, 40)))) {
    bad.walls.push(`${id}: ${[leaked.slice(0, 2).join(', '), /\bendors/i.test(head) ? 'endorse in title/description' : '', zipsShown.length > 1 ? `ZIPs ${zipsShown.join(' ')}` : ''].filter(Boolean).join('; ')}`);
  }
  if (OUR_WORDS.test(`${p.title} ${p.description}`)) bad.copy.push(`${id}: ${p.title} / ${p.description}`);
}
check('every place page names its place in its title, description and heading (title under 65, description under 160)', !bad.title.length && !bad.h1.length, [...bad.title, ...bad.h1].join('; '));
check('every place page has its own canonical address', !bad.canon.length, bad.canon.join(' '));
check('every place page opens the app on that place (/?place=<id>)', !bad.button.length, bad.button.join(' '));
check('every place page lists every race and measure on its ballot', !bad.items.length, bad.items.join('; '));
check('every place page has Election Day and its early or in-person voting window', !bad.dates.length, bad.dates.join(' '));
check('every place page has structured data that parses and matches the page', !bad.ld.length, bad.ld.join(' '));
check('no place page carries an endorser, a pick, a lean, a ZIP list or a research note', !bad.walls.length, bad.walls.join('; '));
check('page titles and descriptions: no em dashes, no all caps', !bad.copy.length, bad.copy.join('; '));
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'site.ts'), 'utf8');
  // The words themselves, read by TypeScript: a template inside a template would fool a pattern into reading code as copy.
  const strings = [];
  const walk = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) strings.push(n.text);
    ts.forEachChild(n, walk);
  };
  walk(ts.createSourceFile('site.ts', src, ts.ScriptTarget.Latest));
  const copy = strings.filter((s) => /[a-z] [a-z]/i.test(s));
  const dashes = copy.filter((s) => /—|–/.test(s));
  const caps = copy.filter((s) => /\b(?!HTML|JSON|ZIP|NYC|ISD|DPS|CSS)[A-Z]{4,}\b/.test(s));
  check('the page copy in site.ts: no em or en dashes, no all caps, no uppercase transform', !dashes.length && !caps.length && !/text-transform:\s*uppercase/.test(src), [...dashes, ...caps].slice(0, 3).join(' | '));
}
// The walls, worded: a statement of fact on every page, never a recommendation.
{
  const p = pages.find((x) => x.path === '/austin-tx');
  check('Austin: the nonpartisan line, the privacy line and when Texas\'s dates and rules were last checked (its last_verified)', /never tells you how to vote/.test(p.html) && /We count visits without identifying you/.test(p.html) && unesc(p.html).includes(`Your state's voting dates and rules last checked: ${new Date(`${data.states.TX.howto.last_verified}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}.`));
  check('Austin: what to do without a photo ID is on the page, not only that one is required', textOf(bodyOf(p.html)).includes(norm0(data.states.TX.howto.id_rules.no_id_option).slice(0, 60)));
  check('Austin: Kevin\'s ZIP note (zip_caveats) is not on the page', !/Kevin’s|Kevin's|78702 is split/.test(textOf(bodyOf(p.html))));
  check('Austin: its election office and its early voting hours, from the data', p.html.includes('Travis County Clerk') && p.html.includes(data.places['austin-tx'].early_in_person?.hours_short || '(none)'));
  const lastmod = [data.states.TX.howto.last_verified, index.places['austin-tx'].checked, index.states.TX.checked].filter(Boolean).sort().pop();
  check('Austin: lastmod is the newest date its own facts carry, never after today', p.lastmod === (lastmod > TODAY ? TODAY : lastmod), `${p.lastmod} vs ${lastmod}`);
  check('a date in the data past today never becomes a lastmod in the future', site.allPages(data, A, '2026-10-01').every((x) => x.lastmod <= '2026-10-01'));
}
/* ---------- a later election's page, beside November's (Dec 25) ---------- */
for (const id of laterIds) {
  const pb = data.places[id];
  const at = (day) => { const all = site.allPages(data, A, day); return { later: all.find((x) => x.path === `/${id}`), nov: all.find((x) => x.path === `/${pb.of}`) }; };
  const day = fmtDate(pb.election, { weekday: false });
  const before = at('2026-12-25'), after = at('2027-12-31');
  check(`${id}: its page is about its own day, never November's`, before.later.title.includes(day) && !/Nov 3/.test(before.later.title + before.later.description));
  check(`${id}: November's page points to it while it is ahead, and not once it has passed`, before.nov.html.includes(`href="/${id}"`) && !after.nov.html.includes(`href="/${id}"`));
  check(`${id}: once it has passed, its page says so`, /election is over/.test(textOf(after.later.html)) && !/election is over/.test(textOf(before.later.html)));
}
/* ---------- why a race is only on some ballots (audit, Oct 29) ---------- */
// A city's own race the whole city votes in reads "Only inside city limits", never "Only in parts of Columbia";
// a race for part of the place keeps "Only in parts of"; a race the scope puts on all of the place has no label.
{
  const rowOf = (path, place, item) => {
    const p = pages.find((x) => x.path === path);
    const b = bl.buildBallot(data.states[data.places[place].state], [data.places[place]]);
    const t = labels.rowTitle(b.byId.get(item)).title;
    const i = p ? p.html.indexOf(`<b>${t}</b>`) : -1;
    return i < 0 ? '' : p.html.slice(i, p.html.indexOf('</li>', i));
  };
  const at = [['/columbia-tn', 'columbia-tn', 'columbia-tn-mayor'], ['/columbia-tn', 'columbia-tn', 'columbia-tn-vice-mayor'], ['/mount-pleasant-tn', 'mount-pleasant-tn', 'mount-pleasant-tn-commission'], ['/tallahassee-fl', 'tallahassee-fl', 'fl-tallahassee-mayor']]
    .map(([path, place, item]) => [path, item, rowOf(path, place, item)]);
  const wrongAt = at.filter(([, , r]) => !/Only inside city limits/.test(r) || /Only in parts of/.test(r));
  check('pages: a city\'s own at-large race says "Only inside city limits", not "Only in parts of"', wrongAt.length === 0, wrongAt.map(([p, i, r]) => `${p} ${i}: ${r.slice(0, 120) || '(no row)'}`).join(' | '));
  const part = rowOf('/nashville-tn', 'nashville-tn', 'belle-meade-city-commission');
  check('pages: a small city\'s race inside a bigger place keeps "Only in parts of"', /Only in parts of Nashville/.test(part), part.slice(0, 160));
  const boe = rowOf('/dana-point-ca', 'dana-point-ca', 'ca-boe-4');
  check('pages: BOE District 4 on the Dana Point page has no "Only in parts of" (all of Orange County is in it)', !!boe && !/pg-may/.test(boe), boe.slice(0, 160));
}
/* ---------- dates say what the data says, qualifications included (Codex, Oct 28) ---------- */
{
  const norm = (x) => unesc(String(x || '')).replace(/\s+/g, ' ').trim();
  const lost = [];
  for (const st of stateCodes) {
    const p = pages.find((x) => x.path === site.statePath(data, st));
    const h = data.states[st].howto;
    const text = textOf(bodyOf(p.html));
    const mail = h.voting_model === 'all_mail' || h.voting_model === 'mail_to_all_plus_in_person';
    const rules = [...h.registration.deadlines.filter((d) => d.date && d.rule).map((d) => d.rule), h.mail_ballot.request_deadline?.date ? h.mail_ballot.request_deadline.rule : null].filter(Boolean);
    const gone = rules.filter((r) => !text.includes(norm(r).slice(0, 60)));
    if (gone.length) lost.push(`${st}: ${gone.length} rule(s) missing, like "${norm(gone[0]).slice(0, 50)}"`);
    if (mail && /Last day to ask for a mail ballot/.test(text)) lost.push(`${st}: a mail-voting state headlines a request deadline`);
    if ((mail || !/^\s*\d{1,2}(:\d{2})?\s*[ap]\.?m\.?(\s+[A-Z]{2,3})?\s*$/i.test(h.election_day.polls_open)) && /You can vote from/.test(text)) lost.push(`${st}: "You can vote from" from a qualified or mail-state opening time`);
  }
  check('state pages: every deadline keeps its own rule, a mail-voting state never headlines a request date, and opening hours are said only when plain', !lost.length, lost.join('; '));
  const md = textOf(bodyOf(pages.find((x) => x.path === '/maryland').html));
  const wa = textOf(bodyOf(pages.find((x) => x.path === '/washington').html));
  // Every way to return a mail ballot, in the data's words, on every state and place page (Codex round 2: Texas's
  // postmark exception was missing under a heading that said "must arrive by").
  const ways = [];
  for (const p of pages) {
    const st = p.kind === 'state' ? stateCodes.find((x) => site.statePath(data, x) === p.path) : data.places[p.path.slice(1)].state;
    const text = textOf(bodyOf(p.html));
    // Case aside: the app's deshout writes the data's "NOT at your polling place" as "not".
    // A place with its own ways back (the City of St. Louis, Oct 29) lists those instead of the state's.
    // As the page reads it: a way back a `dated` entry names never goes on a static page (site.undated; Georgia's
    // drop boxes and Maryland's early voting centers close, Oct 30), so it isn't looked for.
    const place = p.kind === 'place' ? site.undated(data.places[p.path.slice(1)]) : null;
    const opts = (place?.mail_ballot?.return_options || site.undated((place ? stateOf(place) : data.states[st]).howto).mail_ballot.return_options || []).filter(Boolean);
    const gone = opts.filter((o) => !text.toLowerCase().includes(norm(o).slice(0, 60).toLowerCase()));
    const oneRule = /Your mail ballot must/.test(p.html) || !/Mail ballot deadline: <b>/.test(p.html);
    if (gone.length || oneRule) ways.push(`${p.path}: ${gone.length} way(s) missing${oneRule ? ', a one-rule heading' : ''}`);
  }
  check('every page lists each way to return a mail ballot, and its heading names no single rule', !ways.length, ways.slice(0, 4).join('; '));
  // The City of St. Louis's page lists only the City's own ways back, never St. Louis County's office in St. Ann.
  const stl = textOf(bodyOf(pages.find((x) => x.path === '/st-louis-city-mo').html));
  check('the City of St. Louis page: its own ways back only, not the County office in St. Ann', /300 N\. Tucker/.test(stl) && !/Northwest Plaza/.test(stl) && !/boecabsentee/.test(stl));
  // Orange County places: in-person voting starts Oct 24 (the county's vote center page), and the replacement deadline cites the county.
  const dpg = textOf(bodyOf(pages.find((x) => x.path === '/dana-point-ca').html));
  check('Dana Point page: in-person voting from Oct 24, and Orange County\'s own replacement deadline', /In-person voting: Sat, Oct 24 to(\s|&nbsp;)Mon, Nov 2/.test(dpg) && /Orange County's last day to mail you a replacement/.test(dpg) && !/LA County's last day/.test(dpg), dpg.match(/In-person voting:[^.]*/)?.[0] || '');
  const npg = textOf(bodyOf(pages.find((x) => x.path === '/nashville-tn').html));
  check('Nashville page: polls open 7 AM to 7 PM on Election Day', /You can vote from 7 AM to 7 PM/.test(npg), npg.match(/Election Day: [^.]*\.[^.]*/)?.[0] || '');
  check('Texas: the USPS postmark exception is on the page', textOf(bodyOf(pages.find((x) => x.path === '/texas').html)).includes('postmarked by 7:00 PM Nov. 3 and arriving by 5:00 PM'));
  // As the page reads it: a dated note (Tennessee's, "is over" from Oct 30) never goes on a static page.
  const early = stateCodes.filter((st) => { const n = site.undated(data.states[st].howto).early_in_person.hours_note; const text = textOf(bodyOf(pages.find((x) => x.path === site.statePath(data, st)).html)).toLowerCase(); return n && !text.includes(norm(n).slice(0, 60).toLowerCase()); });
  check('state pages: the early voting note, in the data\'s words, even where there is no window (Alabama, Pennsylvania)', !early.length, early.join(' '));
  check('Maryland: the request deadline says how it depends on delivery (fax or email); Washington: no blanket opening time', /fax or email/.test(md) && !/You can vote from/.test(wa) && /Polls close at 8 PM/.test(wa));
  // Tennessee closes at one moment in two zones: its state page names both, Nashville's its own 7 PM, as the plan does.
  const tn = textOf(bodyOf(pages.find((x) => x.path === '/tennessee').html));
  const nash = textOf(bodyOf(pages.find((x) => x.path === '/nashville-tn').html));
  // Since Oct 29 Nashville carries its own 7 AM opening (the county's sample ballot), so its page gives the whole day.
  check('Tennessee: the state page names both closing times, Nashville its own', tn.includes('Polls close at 7:00 PM Central (8:00 PM Eastern).') && nash.includes('You can vote from 7 AM to 7 PM.') && !/You can vote from/.test(tn), `${tn.match(/Polls close[^.]*\.[^.]*\./)} | ${nash.match(/You can vote from[^.]*\./)}`);
}
/* ---------- per-county links and dated text (main's where-to-vote parts A and B, Oct 28) ---------- */
{
  const austin = pages.find((x) => x.path === '/austin-tx').html;
  const ac = data.places['austin-tx'].by_county || [];
  check('Austin: each county\'s own where-to-vote links, labeled by county (Travis\'s maps, Williamson\'s, Hays\'s)', ac.length === 3 && ac.every((c) => austin.includes(`<b>${c.county} County</b>`) && Object.entries(c.lookups).filter(([k]) => k !== 'election_day_waits' && k !== 'results').map(([, u]) => u).every((u) => austin.includes(`href="${u.replace(/&/g, '&amp;')}"`))));
  check('Austin: the office\'s direct lines for all three counties', (data.places['austin-tx'].county_election_office.lines || []).every((l) => austin.includes(l.label.replace(/&/g, '&amp;')) && austin.includes(l.phone)));
  // Official results (Nov 3, results Phase 0): the page lists each results source on its ballot with its wait line, links only.
  {
    const rs = bl.buildBallot(data.states.TX, [data.places['austin-tx']]).howto.results.sources;
    check('Austin: official results for Travis, Williamson and Hays and the state, each with its wait line, and no numbers', rs.map((r) => r.id).join(' ') === 'travis-tx williamson-tx hays-tx results-TX' && rs.every((r) => austin.includes(`href="${r.results_url.replace(/&/g, '&amp;')}"`) && austin.includes(r.wait_line.replace(/'/g, '&#39;').replace(/&(?!#)/g, '&amp;')) || austin.includes(r.wait_line)), rs.map((r) => r.id).join(' '));
    const tx = pages.find((x) => x.path === '/texas').html;
    check('Texas: the state’s official results link and its wait line', tx.includes(`href="${data.states.TX.howto.results.sources[0].results_url}"`) && /<b>Official results:<\/b>/.test(tx));
  }
  // Every link kind: each county's own where it has one, else the state's, so no page loses a way to find where to vote.
  const lost = [];
  for (const id of placeIds) {
    const pb = data.places[id];
    const h = bl.buildBallot(stateOf(pb), [pb]).howto;
    const html = pages.find((x) => x.path === `/${id}`).html;
    for (const k of ['early_in_person', 'election_day']) {
      const st = stateOf(pb).howto[k].lookup_url;
      const cl = (pb.by_county || []).length > 1 ? pb.by_county : null;
      const has = cl ? cl.every((c) => c.lookups[k]) : false;
      const want = has ? cl.map((c) => c.lookups[k]) : [h[k].lookup_url || st].filter(Boolean);
      if (k === 'early_in_person' && !h.early_in_person.available) continue;
      if (want.some((u) => !html.includes(`href="${String(u).replace(/&/g, '&amp;')}"`))) lost.push(`${id} ${k}`);
    }
  }
  check('every place page keeps a way to find early voting and Election Day places (county\'s or state\'s)', !lost.length, lost.join(' '));
  // Once early voting has ended by the build day (Oct 30), a page drops its early voting links, the state's and each
  // county's, and keeps Election Day's (Maryland's ended Oct 29, Travis's, Williamson's and Hays's Oct 30).
  const md = (day) => site.statePage(data, 'MD', A, day).html;
  const aus = (day) => site.placePage(data, 'austin-tx', A, day).html;
  // Nov 3: when every county shares one Election Day link (Vote.org's address lookup), it's listed once, not per county.
  const austinEd = (data.places['austin-tx'].by_county || []).map((c) => c.lookups.election_day).filter(Boolean);
  const austinEdShared = austinEd.length > 1 && new Set(austinEd).size === 1;
  check('a page built after early voting ended has no early voting link and keeps Election Day\'s', md('2026-10-29').includes('>Find early voting locations</a>') && !md('2026-10-30').includes('>Find early voting locations</a>') && md('2026-10-30').includes('>Find your Election Day polling place</a>'));
  check('Austin built after early voting: no county\'s early voting link, every county\'s Election Day link stays', aus('2026-10-30').includes('>Early voting locations</a>') && !aus('2026-10-31').includes('>Early voting locations</a>') && (aus('2026-10-31').match(/>Election Day locations<\/a>/g) || []).length === (austinEdShared ? 0 : (data.places['austin-tx'].by_county || []).filter((c) => c.lookups.election_day).length) && (!austinEdShared || aus('2026-10-31').includes(`<a href="${austinEd[0]}" rel="noopener">Find your Election Day polling place</a>`)));
  // Florida's window is only a minimum: its page keeps the state's early voting link through the last day a county may
  // still vote early (Nov 1, s. 101.657, when Orange and Leon do), while each place keeps its own last day and dates.
  const fl = (day) => site.statePage(data, 'FL', A, day).html;
  const flEp = data.states.FL.howto.early_in_person;
  const flLink = `<a href="${flEp.lookup_url}" rel="noopener">Find early voting locations</a>`;
  check('Florida\'s page built Nov 1 keeps the state\'s early voting link, and built Nov 2 drops it', flEp.latest_end === '2026-11-01' && fl('2026-11-01').includes(flLink) && !fl('2026-11-02').includes(flLink) && fl('2026-11-02').includes('>Find your Election Day polling place</a>'));
  const dayAfter = (iso) => new Date(Date.parse(`${iso}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const flOff = ['pensacola-fl', 'orlando-fl', 'tallahassee-fl'].filter((id) => {
    const end = data.places[id].early_in_person.end;
    const pg = (day) => site.placePage(data, id, A, day).html;
    const dates = `<b>${fmtDate(data.places[id].early_in_person.start)} to&nbsp;${fmtDate(end)}</b>`;
    return !(pg(end).includes('>Find early voting locations</a>') && !pg(dayAfter(end)).includes('>Find early voting locations</a>') && pg(flEp.latest_end).includes(dates));
  });
  check('Florida places keep their own last day of early voting (Pensacola\'s Oct 31, before the state\'s latest county day) and dates', !flOff.length && data.places['pensacola-fl'].early_in_person.end < flEp.latest_end, flOff.join(' '));
  // A county row always has a link, and the heading never stands alone (Atlanta from Oct 31: its counties' early
  // voting links go with early voting, and their drop box links are dated, so no row is left).
  const bareRows = (html) => {
    const lis = ((html.match(/<ul class="pg-ctys">([\s\S]*?)<\/ul>/) || [])[1] || '').match(/<li>[\s\S]*?<\/li>/g) || [];
    return (html.includes('class="pg-cty"') && !lis.length) || lis.some((li) => !li.includes('<a '));
  };
  const atl = (day) => site.placePage(data, 'atlanta-ga', A, day).html;
  check('Atlanta built Oct 31: no county row without a link (Oct 28 still lists both counties\' links)', atl('2026-10-28').includes('class="pg-cty"') && !bareRows(atl('2026-10-28')) && !bareRows(atl('2026-10-31')));
  const bare = ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'].flatMap((day) => placeIds.filter((id) => bareRows(site.placePage(data, id, A, day).html)).map((id) => `${id} ${day}`));
  check('no place page built Oct 31 to Nov 3 has a county row without a link, or the heading alone', !bare.length, bare.join(' '));
  // Built after the election, a page found by search says so, leads to the results, and has no way left to vote in it.
  const late = site.allPages(data, A, '2026-12-24'), early = site.allPages(data, A, '2026-11-03');
  const places = (ps) => ps.filter((x) => (x.kind === 'place' || x.kind === 'state') && !laterIds.includes(x.path.slice(1))); // a later ballot's page has its own checks, above
  const over = /The Nov 3, 2026 election is over\. See how/;
  const wayToVote = /Find your Election Day polling place|Find where to vote|Find early voting locations|Find a vote center|Find a ballot drop box|sample ballot<\/a>|On election night|make a voting plan you can print/;
  check('built after the election: every page says it is over and leads to the results, on both its buttons', places(late).every((x) => over.test(textOf(x.html)) && (x.html.match(/class="bigbtn"[^>]*>See the [^<]+ results</g) || []).length === 2 && /landed/.test(x.description)));
  check('built after the election: no page offers a way to vote in it', places(late).every((x) => !wayToVote.test(x.html)), places(late).filter((x) => wayToVote.test(x.html)).map((x) => `${x.path} ${x.html.match(wayToVote)[0]}`).slice(0, 4).join(' | '));
  check('built on Election Day: every page still helps you vote', places(early).every((x) => !over.test(textOf(x.html)) && /class="bigbtn"[^>]*>Open your /.test(x.html)));
  // Dated text never goes on a page, whatever the build date (Codex on 217e8df): it can say "today", and a page keeps
  // it until the next deploy. The app shows it as it reads on the day.
  const dn = placeIds.filter((id) => (data.places[id].dated || []).some((x) => x.path === 'notes'));
  const builds = ['2026-10-28', '2026-11-03', '2026-11-04'].map((day) => site.allPages(data, A, day));
  check('a place note with any dated text is never on its page, built before, on or after its dates', dn.length > 0 && builds.every((ps) => dn.every((id) => !ps.find((x) => x.path === `/${id}`).html.includes('class="pg-note"'))), dn.join(' '));
  check('Brooklyn built on Election Day: no "today" from its dated note', !textOf(builds[1].find((x) => x.path === '/nyc-brooklyn-ny').html).toLowerCase().includes('poll site today'));
  // One field at a time (Codex's confirming round): every text field of Texas's state data and of Austin's place data,
  // each on its own, with the real data everywhere else so its row still renders. A marker in that one field; if it
  // reaches a page, the field is rendered, and dating that field alone must take it off both pages, built before and
  // after the date. A date field's marker is a real date (Fri, Jan 15, 2027) so its row still sorts and shows.
  const SKIP = /^(items|endorsements|endorsers|order|local|maps|zips|id|label|state|counties|file|dated)(\.|$)|\.zips(\.|$)|^by_county\.\d+\.county$/;
  const leaves = (o, keys, path, out) => {
    for (const [k, v] of Object.entries(o)) {
      // A situation is named by its id in a dated path (plan.applyDated), not its place in the list.
      const seg = path === 'situations' && v && v.id ? v.id : k;
      const p2 = path ? `${path}.${seg}` : seg;
      if (SKIP.test(p2)) continue;
      if (typeof v === 'string') out.push({ keys: [...keys, k], path: p2, date: /^\d{4}-\d{2}-\d{2}$/.test(v) });
      else if (v && typeof v === 'object') leaves(v, [...keys, k], p2, out);
    }
    return out;
  };
  const setIn = (o, keys, val) => { const c = Array.isArray(o) ? [...o] : { ...o }; c[keys[0]] = keys.length === 1 ? val : setIn(o[keys[0]], keys.slice(1), val); return c; };
  const variant = (where, keys, val, dated) => {
    if (where === 'state') {
      const howto = setIn(data.states.TX.howto, keys, val);
      return { ...data, states: { ...data.states, TX: { ...data.states.TX, howto: dated ? { ...howto, dated: [...(howto.dated || []), dated] } : howto } } };
    }
    const pl = setIn(data.places['austin-tx'], keys, val);
    return { ...data, places: { ...data.places, 'austin-tx': dated ? { ...pl, dated: [...(pl.dated || []), dated] } : pl } };
  };
  const render = (d, where, day) => [site.placePage(d, 'austin-tx', A, day).html, ...(where === 'state' ? [site.statePage(d, 'TX', A, day).html] : [])].join('\n');
  const fields = [...leaves(data.states.TX.howto, [], '', []).map((f) => ({ ...f, where: 'state' })), ...leaves(data.places['austin-tx'], [], '', []).map((f) => ({ ...f, where: 'place' }))];
  let rendered = 0;
  const leaked = [];
  fields.forEach((f, n) => {
    const val = f.date ? '2027-01-15' : `ZQ${n}QZ`;
    const seen = f.date ? 'Fri, Jan 15' : val;
    if (!render(variant(f.where, f.keys, val, null), f.where, TODAY).includes(seen)) return; // not a field the pages show
    rendered++;
    const dated = { path: f.path, from: '2026-11-01', text: f.date ? '2027-01-16' : `ZN${n}NZ` };
    for (const day of [TODAY, '2026-11-05']) {
      const html = render(variant(f.where, f.keys, val, dated), f.where, day);
      if (html.includes(seen) || html.includes(f.date ? 'Sat, Jan 16' : `ZN${n}NZ`)) leaked.push(`${f.where} ${f.path} (${day})`);
    }
  });
  check(`one field at a time: ${rendered} of ${fields.length} text fields of Texas and Austin reach a page undated`, rendered >= 40, String(rendered));
  check('one field at a time: each of those, dated alone, is on neither page, built before or after its date', leaked.length === 0, leaked.slice(0, 6).join('; '));
  const named = JSON.parse(JSON.stringify(data));
  named.places['austin-tx'].dated = [{ path: 'label', from: '2026-11-01', text: 'x' }];
  let threw = false; try { site.placePage(named, 'austin-tx', A, TODAY); } catch { threw = true; }
  check('a place whose name is dated gets no page (build-pages skips it and says so)', threw);
}
/* ---------- state pages ---------- */
{
  const missing = stateCodes.filter((st) => {
    const p = pages.find((x) => x.path === site.statePath(data, st));
    return !p || !p.html.includes(`href="/?state=${st}"`) || !index.states[st].places.every((id) => p.html.includes(`href="/${id}"`)) || !p.html.includes(`<link rel="canonical" href="${site.ORIGIN}${site.statePath(data, st)}">`);
  });
  check('every state page links each of its places, opens the app on that state, and has its canonical', !missing.length, missing.join(' '));
  check('state addresses: /texas, /washington, /washington-dc, /new-york', ['TX', 'WA', 'DC', 'NY'].map((st) => site.statePath(data, st)).join(' ') === '/texas /washington /washington-dc /new-york');
}
/* ---------- the files for crawlers ---------- */
{
  const listed = [{ path: '/', lastmod: site.homeLastmod(pages, TODAY), fp: 'x' }, ...pages.map((p) => ({ path: p.path, lastmod: p.lastmod, fp: 'x' }))];
  const xml = site.sitemapXML(listed);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const mods = [...xml.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
  check('sitemap: well formed, one entry per page plus the home page', xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>') && /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/.test(xml) && locs.length === pages.length + 1 && new Set(locs).size === locs.length && (xml.match(/<url>/g) || []).length === locs.length);
  check('sitemap: every address is on vote.kevinhg.com, none with a # or a ? (no save link, no ?on= or ?try=)', locs.every((l) => l.startsWith(`${site.ORIGIN}/`) && !/[#?]/.test(l)));
  check('sitemap: every lastmod is a real date, never after today', mods.length === locs.length && mods.every((m) => /^\d{4}-\d{2}-\d{2}$/.test(m) && m <= TODAY));
  const robots = site.robotsTXT();
  check('robots.txt: everyone allowed, the sitemap named, nothing blocked', /^User-agent: \*$/m.test(robots) && /^Allow: \/$/m.test(robots) && /^Sitemap: https:\/\/vote\.kevinhg\.com\/sitemap\.xml$/m.test(robots) && !/^Disallow:/m.test(robots));
  const llms = site.llmsTXT(data, pages);
  check('llms.txt: a title, a summary, and a link to every page', /^# /.test(llms) && /^> /m.test(llms) && pages.every((p) => llms.includes(`](${site.ORIGIN}${p.path})`)) && /^## Optional$/m.test(llms));
  check('llms.txt: says it never recommends, and no endorser by name', /never recommends/.test(llms) && !Object.values(data.places).some((pb) => pb.endorsers.some((e) => e.name.length >= 12 && llms.includes(e.name))));
  const home = site.homeExtras(data);
  check('home page: structured data parses; its noscript list links every page', !!JSON.parse(home.jsonLd)['@graph'][0].url && pages.every((p) => home.noscript.includes(`href="${p.path}"`)));
  const nf = site.notFoundPage(data, A, TODAY);
  check('404 page: noindex, no canonical, no visit count', /<meta name="robots" content="noindex">/.test(nf) && !/rel="canonical"/.test(nf) && !nf.includes(A.js));
}
/* ---------- the App Store's two pages ---------- */
{
  const about = site.aboutPages(data, A, TODAY);
  const [priv, help] = ['/privacy', '/help'].map((x) => about.find((p) => p.path === x)?.html || '');
  const { PRIVACY } = await vite.ssrLoadModule('/src/views/shelf.ts');
  check('/privacy: every promise the guide makes in How this guide works, and the app’s own', PRIVACY.length > 4 && PRIVACY.every((t) => priv.includes(t)) && /The app doesn’t count your visits/.test(priv));
  check('/help: a way to write to us that needs no ballot, and the way to have a message deleted', /href="https:\/\/docs\.google\.com\/forms\/d\/e\/[^"]+\/viewform"/.test(help) && priv.includes('href="/help"'));
  check('both: a canonical address, plain copy, no visit count, not in the sitemap', about.length === 2 && about.every((p) => p.html.includes(`<link rel="canonical" href="${site.ORIGIN}${p.path}">`) && !p.html.includes(A.js) && !/—|text-transform:\s*uppercase/.test(p.html) && !pages.some((x) => x.path === p.path)));
}
/* ---------- IndexNow: only what changed ---------- */
{
  const after = { origin: site.ORIGIN, commit: 'b', pages: [{ path: '/', fp: '1' }, { path: '/texas', fp: '2' }, { path: '/austin-tx', fp: '3' }] };
  check('IndexNow: the first deploy with pages sends them all', changedUrls(null, after).length === 3);
  check('IndexNow: a deploy sends only the pages whose fingerprint changed', JSON.stringify(changedUrls({ commit: 'a', pages: [{ path: '/', fp: '1' }, { path: '/texas', fp: '9' }, { path: '/austin-tx', fp: '3' }] }, after)) === JSON.stringify([`${site.ORIGIN}/texas`]));
  check('IndexNow: nothing changed, nothing sent', changedUrls({ commit: 'a', pages: after.pages }, after).length === 0);
  // A page's fingerprint is its content: the same data gives the same page, whatever build made it.
  const again = site.allPages(data, A, TODAY);
  check('a page renders the same twice from the same data (fingerprints are stable)', again.every((p, i) => p.html === pages[i].html));
}
/* ---------- the built site ---------- */
const DIST = path.join(ROOT, 'dist');
if (fs.existsSync(path.join(DIST, 'sitemap.xml'))) {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  check('built home page: no noindex, its canonical is the clean address', !/noindex/.test(html) && html.includes('<link rel="canonical" href="https://vote.kevinhg.com/">'));
  check('built home page: one structured-data block and the noscript list', (html.match(/application\/ld\+json/g) || []).length === 1 && (html.match(/<noscript>/g) || []).length === 1 && html.includes('href="/austin-tx"'));
  const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'discovery.json'), 'utf8'));
  const gv = conf.siteVerification.google, bv = conf.siteVerification.bing;
  check('built home page: a verification tag exactly when scripts/discovery.json has its token', (gv ? html.includes(`name="google-site-verification" content="${gv}"`) : !html.includes('google-site-verification')) && (bv ? html.includes(`name="msvalidate.01" content="${bv}"`) : !html.includes('msvalidate.01')));
  const pj = JSON.parse(fs.readFileSync(path.join(DIST, 'data', 'pages.json'), 'utf8'));
  check('built: every page rendered (none skipped), and a file for each', !pj.skipped.length && pj.pages.length === pages.length + 1 && pages.every((p) => fs.existsSync(path.join(DIST, p.file))), pj.skipped.map((s) => s.id).join(' '));
  check('built: sitemap.xml, robots.txt, llms.txt, 404.html and the IndexNow key file', ['sitemap.xml', 'robots.txt', 'llms.txt', '404.html', `${conf.indexNowKey}.txt`].every((f) => fs.existsSync(path.join(DIST, f))) && fs.readFileSync(path.join(DIST, `${conf.indexNowKey}.txt`), 'utf8') === conf.indexNowKey);
  const austin = fs.readFileSync(path.join(DIST, 'austin-tx.html'), 'utf8');
  const css = (html.match(/href="(\/assets\/[^"]+\.css)"/) || [])[1];
  const js = (austin.match(/<script type="module" src="(\/assets\/visit-[^"]+\.js)"/) || [])[1];
  check('built pages link the app\'s own stylesheet and the visit count, both in dist', !!css && austin.includes(`href="${css}"`) && !!js && fs.existsSync(path.join(DIST, js)));
  const visit = js ? fs.readFileSync(path.join(DIST, js), 'utf8') : '';
  check('the visit count is stats.ts: Vercel hosts only, the referrer cut to its origin', /vercel\.app/.test(visit) && /kevinhg\.com/.test(visit) && /referrer/.test(visit) && !/sentry/i.test(visit));
  const orbs = ['index.html', '404.html', ...pages.map((p) => p.file)].map((f) => fs.readFileSync(path.join(DIST, f), 'utf8').match(/<script>\s*if \(\/\(\?:\^\|; \)gs-me=1[\s\S]*?<\/script>/g) || []);
  const asks = (cookie) => { const added = []; vm.runInNewContext(orbs[0][0].replace(/<\/?script>/g, ''), { document: { cookie, createElement: () => ({ dataset: {} }), head: { append: (el) => added.push(el) } } }); return added.map((el) => `${el.dataset.app} ${el.src}`).join(); };
  check('built: every page checks for Kevin\'s feedback orb once, and a visitor loads nothing', orbs.every((o) => o.length === 1) && !asks('') && !asks('gs-me=0; a=1') && asks('a=1; gs-me=1') === 'vote https://gabby.kevinhg.com/api/mark.js');
  // Kevin's own count (src/stats.ts): the guide asks for it itself, never a place's or a state's page, whose address is the place.
  check('built: a static page never loads Kevin\'s own count of visits', !/beads/.test(visit) && ![...pages.map((p) => p.file), '404.html', 'privacy.html', 'help.html'].some((f) => /beads/.test(fs.readFileSync(path.join(DIST, f), 'utf8'))));
  // A file that fails to load is told to it as its folder and stars, one for each step down, and until Dec 26 Chicago's maps alone were four down.
  check('built: every data file sits in one folder, so none says by its depth whose ballot asked for it', fs.readdirSync(path.join(DIST, 'data'), { withFileTypes: true }).every((f) => f.isFile()));
  const regions = [...html.matchAll(/id="r-([a-z]+)"([^>]*)>/g)].map(([, r, rest]) => [r, /data-quiet="[A-Z]/.test(rest)]);
  check('built home page: every region but the foot is quiet to that count', regions.length === 10 && regions.every(([r, quiet]) => quiet === (r !== 'trust')), JSON.stringify(regions));
  /* Every file the built pages, styles and scripts ask this site for is in the build: a picture renamed in one place
     leaves a page with no paper, or a link shared with friends with no preview, and nothing else would notice. */
  const ORIGIN = site.ORIGIN, own = /(?:(?:href|src|content)=|url\()["']?((?:https:\/\/vote\.kevinhg\.com)?\/[^"')\s>]*)|["'`](\/(?:paper|assets)\/[\w./-]+)["'`]/g;
  const asked = new Map();
  for (const f of fs.readdirSync(DIST, { recursive: true }).map(String).filter((x) => /\.(html|css|js)$/.test(x))) {
    for (const m of fs.readFileSync(path.join(DIST, f), 'utf8').matchAll(own)) asked.set((m[1] || m[2]).replace(ORIGIN, '').split(/[?#]/)[0] || '/', f);
  }
  const there = (u) => (u === '/' ? ['index.html'] : [u, `${u}.html`]).some((x) => { const at = path.join(DIST, decodeURI(x)); return fs.existsSync(at) && fs.statSync(at).isFile(); });
  const absent = [...asked].filter(([u]) => !u.startsWith('//') && !there(u));
  check(`built: all ${asked.size} pages, pictures, fonts and scripts the site asks itself for are in the build`, asked.size > 80 && ['/og.jpg', '/apple-touch-icon.png', '/austin-tx'].every((u) => asked.has(u)) && !absent.length, absent.slice(0, 5).map(([u, f]) => `${u} (in ${f})`).join(' | '));
  check('no source map in dist', !(fs.readdirSync(DIST, { recursive: true })).some((f) => String(f).endsWith('.map')));
  // The repo's own address guard, over every page and file a crawler reads: only allowlisted public offices.
  const shipped = fs.readdirSync(DIST).filter((f) => /\.(html|txt|xml)$/.test(f)).map((f) => path.join(DIST, f));
  const guard = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-addresses.mjs'), ...shipped], { encoding: 'utf8' });
  check('the address guard passes on every built page (only allowlisted public offices)', guard.status === 0, (guard.stdout + guard.stderr).split('\n').filter((l) => /PERSONAL|not allowed/.test(l)).slice(0, 2).join(' | '));
} else console.log('SKIP  the built site (run `npm run build` first to check dist/)');
{
  const vj = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const dataH = vj.headers.find((h) => h.source === '/data/(.*)');
  check('vercel.json: clean addresses, no trailing slash, and /data/ never a search result', vj.cleanUrls === true && vj.trailingSlash === false && !!dataH && dataH.headers.some((h) => h.key === 'X-Robots-Tag' && h.value === 'noindex'));
  // Results reach the page only through this one line, which no local server follows, so no other check would miss it.
  const worker = fs.readFileSync(path.join(ROOT, 'results-worker', 'wrangler.toml'), 'utf8').match(/^name = "([^"]+)"/m)[1];
  check('vercel.json: /results/ goes to the results Worker by its own name, as the page asks for it', (vj.rewrites || []).some((r) => r.source === '/results/:path*' && r.destination === `https://${worker}.kevinhg.workers.dev/results/:path*`));
  const says = (at, key) => (vj.headers.find((h) => h.source === at)?.headers.find((h) => h.key === key) || {}).value;
  check('vercel.json: a preview and the iPhone app may read /data/, save links open in the app, and a link out never says where it came from', says('/data/(.*)', 'Access-Control-Allow-Origin') === '*' && says('/.well-known/apple-app-site-association', 'Content-Type') === 'application/json' && says('/(.*)', 'Referrer-Policy') === 'no-referrer');
  check('index.html (source): no noindex, the canonical in place', (() => { const s = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'); return !/noindex/.test(s) && s.includes('<link rel="canonical" href="https://vote.kevinhg.com/">'); })());
}

await vite.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
