/* The east family (Nov 3, 2026): New York City's board and Maryland's SBE pages. NYC's fixtures are the board's
   certified Statement and Return Report CSVs read Dec 13, 2026, trimmed to each file's first rows and its total block
   (the rows the count comes from); Maryland's are its live pages read at 10:19 to 10:25 PM CT
   on Nov 3, trimmed (site menus removed). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeFetch, fixture, mapFor } from './helpers.mjs';
import * as nyc from '../src/adapters/nyc_cert.js';
import * as md from '../src/adapters/md_sbe.js';
import { NAMED_UA } from '../src/fetch.js';

// Five of the map's 140 files, each with its trimmed fixture; the map's own file list keeps only these.
const NYC_FIX = { 'Assembly 23rd': 'ad23', 'Congress 3rd ': 'cd3', 'Congress 7th': 'cd7', 'City Council 3rd': 'council3', '00050100000': 'prop1' };
const fileOf = (map, k) => map.feed.files.find((f) => f.includes(k));
const nycMap = () => { const m = mapFor('results-NY-nyc'); return { ...m, feed: { ...m.feed, files: m.feed.files.filter((f) => Object.keys(NYC_FIX).some((k) => f.includes(k))) } }; };
const nycRoutes = () => Object.fromEntries(Object.entries(NYC_FIX).map(([k, name]) => [encodeURIComponent(fileOf(nycMap(), k)), { status: 200, body: fixture(`nyc-cert.${name}.csv`), headers: { 'last-modified': 'Wed, 02 Dec 2026 14:16:20 GMT' } }]));
const mdRoutes = (id) => Object.fromEntries(mapFor(id).feed.pages.map((p) => [`/${p}`, `md.${p}`]));

test('nyc_cert: the board’s certified statements read as the Nov 3 election, official, one person’s party lines summed', async () => {
  const map = nycMap();
  const f = fakeFetch(nycRoutes());
  const r = await nyc.read({ fetch: f, map });
  assert.equal(r.verdict, 'ok');
  assert.deepEqual(r.election, { id: 'General Election 2026 - 11/03/2026', name: 'General Election 2026 - 11/03/2026', date: '2026-11-03' });
  assert.equal(r.official, true, 'every file carries the board’s certification, Dec 1');
  assert.deepEqual(r.labels, ['Certified results']);
  assert.equal(r.dropped, 0);
  assert.equal(r.contests.length, 5);
  assert.equal(r.source_updated, '2026-12-02T14:16:20.000Z', 'the newest Last-Modified among the files');
  assert.ok(f.calls.every((c) => c.headers['User-Agent'] === NAMED_UA), 'every request names us');
  assert.equal(f.calls.length, 5, 'one request per file');

  // A contest inside one borough: the borough's file. Write-ins are each a name marked (Write-In): one "Write-in" line.
  const ad23 = r.contests.find((c) => c.feed_id === 'Member of the Assembly 23rd Assembly District');
  assert.deepEqual(ad23.choices, [{ name: 'Pesach Osina', votes: 18695 }, { name: 'Thomas P. Sullivan', votes: 16841 }, { name: 'Write-in', votes: 49 }]);
  assert.equal(ad23.total, 35585, 'the board’s own Total Votes');
  // Across boroughs: only the board's "Total for" block, never a borough's (Valdez: 112,297 Democratic + 39,140 Working Families).
  const cd7 = r.contests.find((c) => c.feed_id === 'Representative in Congress 7th Congressional District');
  assert.deepEqual(cd7.choices[0], { name: 'Claire Valdez', votes: 151437 });
  assert.equal(cd7.total, 180896);
  // Across the city line: the City of New York's part only, as the map says.
  const cd3 = r.contests.find((c) => c.feed_id === 'Representative in Congress 3rd Congressional District');
  assert.equal(cd3.category, nyc.PORTION);
  assert.equal(cd3.portion, true);
  assert.equal(r.contests.find((c) => c.feed_id === 'Member of the City Council 3rd Council District').category, null);
  const prop1 = r.contests.find((c) => /^Proposed Charter Amendment: Speed Up Process/.test(c.feed_id));
  assert.deepEqual(prop1.choices, [{ name: 'Yes', votes: 1168181 }, { name: 'No', votes: 668409 }]);
});

test('nyc_cert: one person spelled two ways on two lines is one choice; lines that miss the printed total, or several areas with no total, drop the contest', () => {
  const ad23 = fixture('nyc-cert.ad23.csv');
  const p = nyc.parseFile(ad23.replace(/"Thomas P\. Sullivan \(Conservative\)"/g, '"Thomas P Sullivan (Conservative)"'));
  assert.deepEqual(p.choices.map((c) => c.name), ['Pesach Osina', 'Thomas P. Sullivan', 'Write-in']);
  assert.equal(p.choices[1].votes, 16841);
  // Read through a map that spells the person the other way: the map's spelling wins, whichever line comes first.
  const base = nycMap();
  const respelled = { ...base, contests: base.contests.map((c) => (c.item === 'ny-ad-23' ? { ...c, choices: { 'Pesach Osina': 'Pesach Osina', 'Thomas P Sullivan': 'Thomas P. Sullivan', 'Write-in': '__other' } } : c)) };
  return nyc.read({ fetch: fakeFetch(nycRoutes()), map: respelled }).then((r) => {
    assert.deepEqual(r.contests.find((c) => c.feed_id === 'Member of the Assembly 23rd Assembly District').choices.map((c) => c.name), ['Pesach Osina', 'Thomas P Sullivan', 'Write-in']);
    assert.match(nyc.parseFile(ad23.replace(/"18,116"/g, '"18,115"')).error, /add to 35584, not the board's 35585/);
    assert.equal(nyc.parseFile(ad23.replace(/"Total for [^"]*"/g, '"Assembly District 99"')).error, 'several areas and no total');
    assert.equal(nyc.parseFile('<html><title>Not found</title></html>').error, 'not a Statement and Return Report');
  });
});

test('nyc_cert: a file that isn’t certified, a refusal or a bot check is never read as official results', async () => {
  const map = nycMap();
  const routes = nycRoutes();
  const uncert = fixture('nyc-cert.ad23.csv').replace(/"We certify this statement[^"]*"/g, '""');
  let r = await nyc.read({ fetch: fakeFetch({ ...routes, [encodeURIComponent(fileOf(map, 'Assembly 23rd'))]: { status: 200, body: uncert } }), map });
  assert.equal(r.verdict, 'ok');
  assert.equal(r.official, false, 'one file with no certification keeps the source unofficial');
  r = await nyc.read({ fetch: fakeFetch({ ...routes, [encodeURIComponent(fileOf(map, 'Assembly 23rd'))]: { status: 403, body: 'Just a moment...' } }), map });
  assert.equal(r.verdict, 'refused');
  r = await nyc.read({ fetch: fakeFetch({ ...routes, [encodeURIComponent(fileOf(map, 'Assembly 23rd'))]: { status: 200, body: '<!doctype html><html><title>Just a moment...</title></html>' } }), map });
  assert.equal(r.verdict, 'refused');
  r = await nyc.read({ fetch: fakeFetch({ ...routes, [encodeURIComponent(fileOf(map, 'Congress 7th'))]: { status: 404, body: 'gone' } }), map });
  assert.equal(r.verdict, 'error', 'a missing file fails the read, so the last good counts stay');
});

test('md_sbe: the state pages read whole-race counts with each page its own refresh time', async () => {
  const f = fakeFetch(mdRoutes('results-MD'));
  const r = await md.read({ fetch: f, map: mapFor('results-MD') });
  assert.equal(r.verdict, 'ok');
  assert.deepEqual(r.election, { id: '2026 Gubernatorial General Election', name: '2026 Gubernatorial General Election', date: '2026-11-03' });
  assert.deepEqual(r.labels, ['Unofficial']);
  assert.equal(r.official, false);
  assert.equal(r.contests.length, 134);
  assert.equal(r.dropped, 0);
  assert.equal(r.reporting, '1749 of 1979 election day precincts reported');
  assert.equal(r.source_updated, '2026-11-04T04:22:47.000Z'); // the questions page, 11:22:47 PM ET, is the newest
  const gov = r.contests.find((c) => c.feed_id === 'Governor / Lt. Governor');
  assert.equal(gov.updated, '2026-11-04T04:15:15.000Z');
  assert.deepEqual(gov.choices.map((c) => c.name), ['Wes Moore and Aruna Miller', 'Dan Cox and Rob Krop', 'Andy Ellis and Owen Silverman Andrews', 'Cathy White and Cathy Permut', 'Other Write-Ins']);
  assert.equal(gov.choices[0].votes, 1089186);
  const q1 = r.contests.find((c) => c.feed_id === 'Question 1: Constitutional Amendment');
  assert.equal(q1.updated, '2026-11-04T04:22:47.000Z');
  assert.match(q1.feed_name, /Arbitration Reform for State Employees/);
  assert.deepEqual(q1.choices.map((c) => c.name), ['For the Constitutional Amendment', 'Against the Constitutional Amendment']);
  assert.ok(r.contests.some((c) => c.feed_id === 'Justice, Supreme Court of Maryland, Circuit 4, Peter Killough'));
  assert.equal(r.contests.find((c) => c.feed_id === 'House of Delegates, District 43A').vote_for, 2);
  const cd1 = r.contests.find((c) => c.feed_id === 'Representative in Congress, District 1');
  assert.equal(cd1.choices.find((c) => c.name === 'Edward Shlikas (Write-In)').votes, 0);
  assert.ok(f.calls.every((c) => c.headers['User-Agent'] === NAMED_UA));
});

test('md_sbe: Baltimore City page: local offices, retention and Questions A to I', async () => {
  const r = await md.read({ fetch: fakeFetch(mdRoutes('results-MD-baltimore-city')), map: mapFor('results-MD-baltimore-city') });
  assert.equal(r.verdict, 'ok');
  assert.equal(r.contests.length, 35);
  assert.equal(r.reporting, '272 of 295 election day precincts reported');
  const qa = r.contests.find((c) => c.feed_id === 'Question A: Bond Issue');
  assert.equal(qa.feed_name, 'Question A: Bond Issue (Affordable Housing Loan)');
  assert.deepEqual(qa.choices, [{ name: 'For', votes: 97360 }, { name: 'Against', votes: 18581 }]);
  const boe = r.contests.find((c) => c.feed_id === 'Board of Education At Large');
  assert.equal(boe.vote_for, 2);
  assert.equal(boe.total, 171122);
  assert.deepEqual(r.contests.find((c) => c.feed_id === 'Judge, Appellate Court of Maryland At Large, Dan Friedman').choices.map((c) => c.name), ['Yes', 'No']);
  assert.equal(r.contests.find((c) => c.feed_id === 'House of Delegates, District 43A').reporting, '40 of 42 election day precincts reported');
});

test('md_sbe: unchanged pages cost one 304 each; one changed page re-reads the rest in full', async () => {
  const map = mapFor('results-MD-baltimore-city');
  const first = await md.read({ fetch: fakeFetch({ '/gen_results_2026_by_county_3_P.html': { status: 200, body: fixture('md.gen_results_2026_by_county_3_P.html'), headers: { 'Last-Modified': 'Wed, 04 Nov 2026 04:16:20 GMT' } } }), map });
  assert.equal(first.changed_token, JSON.stringify({ 'gen_results_2026_by_county_3_P.html': 'Wed, 04 Nov 2026 04:16:20 GMT' }));
  const same = fakeFetch({ '/gen_results_2026_by_county_3_P.html': (u, o) => (o.headers['If-Modified-Since'] ? { status: 304, body: '' } : { status: 500, body: '' }) });
  const r = await md.read({ fetch: same, map, prevToken: first.changed_token });
  assert.equal(r.unchanged, true);
  assert.equal(same.calls.length, 1);

  const state = mapFor('results-MD');
  const mods = Object.fromEntries(state.feed.pages.map((p) => [p, 'Wed, 04 Nov 2026 04:15:54 GMT']));
  const routes = {};
  for (const p of state.feed.pages) routes[`/${p}`] = (u, o) => (o.headers['If-Modified-Since'] && p !== 'gen_qresults_2026_1_00_ALL_P.html' ? { status: 304, body: '' } : { status: 200, body: fixture(`md.${p}`), headers: { 'Last-Modified': 'Wed, 04 Nov 2026 04:23:00 GMT' } });
  const g = fakeFetch(routes);
  const r2 = await md.read({ fetch: g, map: state, prevToken: JSON.stringify(mods) });
  assert.equal(r2.verdict, 'ok');
  assert.equal(r2.contests.length, 134);
  assert.equal(g.calls.length, state.feed.pages.length * 2 - 1);
});

test('md_sbe: a Totals row the rows miss drops that contest; a winner check rides as declared; NR reads 0', () => {
  const page = fixture('md.gen_results_2026_by_county_3_P.html');
  const short = page.replace('>108,228<', '>108,220<'); // State's Attorney: rows no longer add up
  const p = md.parsePage(short);
  assert.equal(p.dropped, 1);
  assert.ok(!p.contests.some((c) => c.feed_id === "State's Attorney"));
  const won = page.replace('<td><div>Ivan J. Bates</div></td>', '<td><div>Ivan J. Bates <img alt="Winner Selected" src="/img/check.gif"/></div></td>');
  assert.deepEqual(md.parsePage(won).contests.find((c) => c.feed_id === "State's Attorney").declared, ['Ivan J. Bates']);
  const nr = page.replace(/<td class="alignRight">98,064<\/td>/, '<td class="alignRight">NR</td>').replace('<b>117,585</b>', '<b>19,521</b>');
  assert.equal(md.parsePage(nr).contests.find((c) => c.feed_id === 'Governor / Lt. Governor').choices[0].votes, 0);
});

test('md_sbe: an election name the map does not know has no date (a mismatch, never a guess)', async () => {
  const map = mapFor('results-MD-baltimore-city');
  const body = fixture('md.gen_results_2026_by_county_3_P.html').replace('2026 Gubernatorial General Election', '2026 Gubernatorial Primary Election');
  const r = await md.read({ fetch: fakeFetch({ '/gen_results_2026_by_county_3_P.html': { status: 200, body } }), map });
  assert.equal(r.election.date, null);
});
