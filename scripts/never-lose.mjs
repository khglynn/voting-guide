#!/usr/bin/env node
/*
 * never-lose: what people's phones and links already point at, so an edit to the data can't quietly drop it.
 *
 * A saved ballot and a save link hold names, not copies: the place's id, each race's id, the candidate's name exactly
 * as spelled, the office a "which district?" answer was for, the ids of the sources switched on. The page drops one it
 * can't find without a word. So a tidy edit ("Phil" to "Philip", a clearer race id, a ZIP list trimmed) takes a
 * friend's pick away, on their phone, with nothing on any screen to say so. From launch to Dec 24, 2026 that never
 * happened, by care alone; this holds it.
 *
 *   node scripts/never-lose.mjs            compare public/data/ (built by `npm run data`) with scripts/never-lose.json
 *   node scripts/never-lose.mjs --update   write today's data into it: after adding a city, or when a person has decided
 *                                          to let something go (the diff then shows exactly what). Never in an Add a
 *                                          source pull request: a third file there costs it the fast lane in ci.yml
 *
 * check-data runs it, so CI does. Something gone blocks. Something new (a city just added) is only reported, since the
 * lanes that add cities and sources don't touch this list; it is protected once --update has been run.
 * Counts are floors, for whole files that go missing: a ballot's picks may shrink a little as sources are re-checked
 * (3% at most in one change so far), never by more than one in twenty, or one pick on a small ballot; official results
 * never shrink.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = (root) => path.join(root, 'scripts', 'never-lose.json');

/* What the guide holds now, read from the bundles the page loads. */
export function holdings(root = ROOT) {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'data', f), 'utf8'));
  const index = read('index.json');
  const zips = {};
  for (const [zip, ids] of Object.entries(index.zips)) for (const id of ids) (zips[id] ||= []).push(zip);
  const out = { ballots: {}, races: {}, sources: [] };
  const sources = new Set();
  const items = new Map();
  const states = Object.fromEntries(Object.keys(index.states).map((st) => [st, read(`state-${st}.json`)]));
  const add = (key, own, all, more) => {
    for (const it of own.items) {
      items.set(it.id, it);
      out.races[it.id] ||= it.kind === 'measure' ? [] : it.candidates.map((c) => c.name);
    }
    for (const e of own.endorsers) sources.add(e.id);
    // The offices a ballot asks "which district?" about, as ballot.ts keys them: races only some of its voters see, two or
    // more for one office. Numbered seats every one of those voters fills ("Position 4") aren't districts.
    const by = {};
    for (const it of all) if (it.kind === 'contest' && !it.every) (by[`${it.level}|${it.office}`] ||= []).push(it);
    const seats = (l) => l.every((it) => /^(?:place|position|seat|post|no\.)\s*\d+\b/i.test((it.district || '').trim()) && it.scope_plain === l[0].scope_plain);
    const picks = Object.values(own.endorsements).flatMap((row) => Object.values(row)).filter((r) => r.s === 'endorsed').length;
    out.ballots[key] = { ...more, questions: Object.keys(by).filter((k) => by[k].length > 1 && !seats(by[k])).sort(), picks, official: own.items.filter((it) => it.outcome).length };
  };
  for (const [st, b] of Object.entries(states)) add(st, b, b.items, {});
  for (const [id, p] of Object.entries(index.places)) {
    const b = read(`place-${id}.json`);
    for (const it of b.items) items.set(it.id, it);
    add(id, b, b.order.map((x) => items.get(x)).filter(Boolean), { state: p.state, zips: (zips[id] || []).sort() });
  }
  // A later election's ballots (index.json's `later`): their own state bundle, and a name that has come off the ballot
  // still counts as held, because the page knows it and tells whoever picked it (state.ts dropOff).
  for (const [id, p] of Object.entries((index.later && index.later.places) || {})) {
    const b = read(`place-${id}.json`);
    add(id, b, b.items, { state: p.state, zips: Object.keys(index.later.zips).filter((z) => index.later.zips[z].includes(id)).sort() });
    for (const it of b.items) for (const o of it.off_ballot || []) if (!out.races[it.id].includes(o.name)) out.races[it.id].push(o.name);
  }
  out.sources = [...sources].sort();
  return out;
}

/* What `now` has lost of `kept` (each a sentence that says what a person would lose), and how much of it is new. */
export function losses(kept, now) {
  const lost = [];
  const less = (a = [], b = []) => { const has = new Set(b); return a.filter((x) => !has.has(x)); };
  for (const [key, was] of Object.entries(kept.ballots)) {
    const is = now.ballots[key];
    if (!is) { lost.push(`${key}: this ballot is gone, and every pick saved on it with it`); continue; }
    if (was.state !== is.state) lost.push(`${key}: moved from ${was.state} to ${is.state}, so the ballots saved as "${was.state}|${key}" no longer open`);
    const z = less(was.zips, is.zips);
    if (z.length) lost.push(`${key}: ${z.length} of its ZIPs no longer open it (${z.slice(0, 5).join(', ')})`);
    for (const q of less(was.questions, is.questions)) lost.push(`${key}: "which district?" for "${q.split('|')[1]}" is gone, so the answers saved for it are lost (was the office or level reworded?)`);
    if (is.picks < was.picks - Math.ceil(was.picks * 0.05)) lost.push(`${key}: ${was.picks} picks from sources are down to ${is.picks}`);
    if (is.official < was.official) lost.push(`${key}: ${was.official} official results are down to ${is.official}`);
  }
  for (const [id, names] of Object.entries(kept.races)) {
    const is = now.races[id];
    if (!is) { lost.push(`${id}: this race or measure is gone or has another id, so every pick saved on it is lost`); continue; }
    const gone = less(names, is);
    if (gone.length) lost.push(`${id}: ${gone.map((n) => `"${n}"`).join(', ')} isn't on it any more, so picks for them are lost. New names there: ${less(is, names).join(', ') || 'none'}`);
  }
  const src = less(kept.sources, now.sources);
  if (src.length) lost.push(`${src.length} ${src.length === 1 ? 'source is' : 'sources are'} gone, off for everyone who had them on: ${src.slice(0, 5).join(', ')}`);
  const fresh = Object.keys(now.ballots).filter((k) => !kept.ballots[k]).length + Object.keys(now.races).filter((k) => !kept.races[k]).length + less(now.sources, kept.sources).length;
  return { lost, fresh };
}

export const kept = (root = ROOT) => JSON.parse(fs.readFileSync(FILE(root), 'utf8'));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = holdings();
  if (process.argv.includes('--update')) {
    // One line a record, in order, so a change shows as the lines it touches.
    const lines = (o) => Object.keys(o).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(o[k])}`).join(',\n');
    fs.writeFileSync(FILE(ROOT), `{\n "ballots": {\n${lines(now.ballots)}\n },\n "races": {\n${lines(now.races)}\n },\n "sources": [\n${now.sources.map((s) => `  ${JSON.stringify(s)}`).join(',\n')}\n ]\n}\n`);
    console.log(`never-lose: wrote ${Object.keys(now.ballots).length} ballots, ${Object.keys(now.races).length} races and measures, ${now.sources.length} sources.`);
  } else {
    const { lost, fresh } = losses(kept(), now);
    for (const l of lost) console.log(`LOST  ${l}`);
    console.log(`never-lose: ${lost.length ? `${lost.length} ${lost.length === 1 ? 'thing' : 'things'} people already saved would be lost` : 'nothing people saved is lost'}${fresh ? `; ${fresh} new ones aren't listed yet (--update adds them)` : ''}.`);
    process.exit(lost.length ? 1 : 0);
  }
}
