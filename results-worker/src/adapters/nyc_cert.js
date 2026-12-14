/* The New York City Board of Elections' certified results for Nov 3, 2026 (Dec 13, 2026). The election night site
   (enr.boenyc.gov, read by the old nyc_enr adapter) became a redirect to vote.nyc after the board certified on Dec 1,
   so the guide's NYC counts stayed at election night's 97% of scanners. The board's certified "Statement and Return
   Report for Certification" is one CSV per contest and borough at
   https://vote.nyc/sites/default/files/pdf/election_results/2026/20261103General%20Election/<file> (listed on
   https://vote.nyc/page/election-results-summary). The map names each contest's file (`feed.files`): the borough's
   file for a contest inside one borough, the "Crossover" or "Citywide" file for one across boroughs.

   Every row repeats the report's heading in its third field, then the area, a line and its votes:
     ,,"Statement and Return Report for Certification ... General Election 2026 - 11/03/2026 ... Queens County - All
       Parties and Independent Bodies ... Member of the Assembly ... 23rd Assembly District ... Vote for 1",
       "Assembly District 23","Pesach Osina (Democratic)","18,116",...,"Total Votes","35,585","Unrecorded",721,...,
       "We certify this statement to be correct, ... on Tuesday, December 1, 2026.",...
   A file across boroughs has a block per borough and then the board's own "Total for <contest>" block; that block is
   the count, and a file with no total and more than one area is not read. The first rows of a block are ballot counts
   (Public Counter, Absentee / Military, ...); the vote lines are the rows carrying "Total Votes". New York lets one
   person run on several party lines: a person's votes are the sum of their lines, and the write-in lines (each a name
   marked "(Write-In)") are one choice, "Write-in". Every line is kept in that sum, and the sum must equal the board's
   printed Total Votes, or the contest is dropped (a line the parse missed).
   Official: every file read carries the board's certification sentence and its date. Contests crossing the city line
   (`feed.portion`) are the City of New York's part only, and say so as the old site's asterisk did. */
import { get } from '../fetch.js';

export const PORTION = 'City of New York portion only';
const WRITE_IN = 'Write-in';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/* CSV text to the rows `keep` wants (fields trimmed, runs of spaces and line breaks made one space); quoted fields may
   hold commas, quotes ("") and line breaks. A borough's file for a judicial district runs to 7 MB, a block for each
   assembly district, so only the rows kept are held. */
export function rowsOf(s, keep = () => true) {
  const rows = [];
  let row = [], f = '', q = false;
  const end = () => { row.push(f); const r = row.map((x) => x.replace(/\s+/g, ' ').trim()); if (r.some(Boolean) && keep(r)) rows.push(r); row = []; f = ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      end();
    } else f += c;
  }
  if (f || row.length) end();
  return rows;
}

const num = (s) => (/^\(?[\d,]+\)?$/.test(s) ? Number(s.replace(/[(),]/g, '')) : NaN);
/* A name with case, spaces and punctuation aside: "Betsey Jean-Jacques" and "Betsey Jean Jacques" are one key. */
const nameKey = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

/* "Statement and Return Report for Certification General Election 2026 - 11/03/2026 Queens County - All Parties and
   Independent Bodies Member of the Assembly 23rd Assembly District Vote for 1" to its parts. */
export function headingOf(h) {
  const m = String(h).match(/^Statement and Return Report for Certification (.+? - \d{2}\/\d{2}\/\d{4}) (.*?) - All Parties and Independent Bodies (.+?) Vote for (\d+)$/);
  return m ? { election: m[1], area: m[2].trim(), contest: m[3].trim(), voteFor: Number(m[4]) } : null;
}

/* "We certify ... on Tuesday, December 1, 2026." to "2026-12-01"; null when a row has none. */
export function certifiedOn(row) {
  const s = row.find((x) => /^We certify this statement to be correct/.test(x));
  const m = s && s.match(/on \w+, (\w+) (\d{1,2}), (\d{4})\.?$/);
  const mo = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return mo < 0 ? null : `${m[3]}-${String(mo + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

/* One file to its contest, or a reason it isn't one; `kept` is what the count came from (the archive's copy). */
export function parseFile(text) {
  const s = String(text || '');
  const totalOnly = s.includes('"Total for '); // a file across boroughs: only the board's own total block is read
  const rows = rowsOf(s, (r) => r.length > 5 && /^Statement and Return Report/.test(r[2] || '') && (!totalOnly || /^Total for /.test(r[3] || '')));
  if (!rows.length) return { error: 'not a Statement and Return Report' };
  const head = headingOf(rows[0][2]);
  if (!head || rows.some((r) => r[2] !== rows[0][2])) return { error: 'its heading is unreadable or changes partway' };
  const areas = [...new Set(rows.map((r) => r[3]))];
  const area = areas.find((a) => /^Total for /.test(a)) || (areas.length === 1 ? areas[0] : null);
  if (!area) return { error: 'several areas and no total' };
  const lines = rows.filter((r) => r[3] === area && r.includes('Total Votes'));
  const printed = new Set(lines.map((r) => num(r[r.indexOf('Total Votes') + 1])));
  if (!lines.length || printed.size !== 1) return { error: 'no single Total Votes' };
  const total = [...printed][0];
  // A person's lines, by their name with case, spaces and punctuation aside: the board printed one judge as "Betsey
  // Jean-Jacques" on one line and "Betsey Jean Jacques" on another. The first spelling names the choice.
  const by = new Map();
  for (const r of lines) {
    const m = r[4].match(/^(.*?)\s*\(([^()]*)\)$/);
    const name = m && /^write-in$/i.test(m[2]) ? WRITE_IN : (m ? m[1] : r[4]);
    const v = num(r[5]);
    if (!name || !Number.isFinite(v)) return { error: `an unreadable line: ${r[4]}` };
    const key = nameKey(name);
    const had = by.get(key);
    by.set(key, { name: had ? had.name : name, votes: (had ? had.votes : 0) + v });
  }
  const choices = [...by.values()];
  const sum = choices.reduce((a, c) => a + c.votes, 0);
  if (sum !== total) return { error: `its lines add to ${sum}, not the board's ${total}` };
  const dates = new Set(lines.map(certifiedOn));
  const certified = dates.size === 1 ? [...dates][0] : null;
  const kept = { heading: rows[0][2], area, lines: lines.map((r) => [r[4], r[5]]), total_votes: total, certified };
  return { contest: head.contest, election: head.election, voteFor: head.voteFor, choices, total, certified, kept };
}

/* Up to `n` at once: a Worker run holds six connections, and the cron tick reads other sources beside this one. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

export async function read({ fetch, map }) {
  const identity = map.feed.identity || 'named';
  const files = map.feed.files || [];
  const portion = new Set(map.feed.portion || []);
  if (!files.length) return { verdict: 'error', error: 'the map names no files' };
  // Each file is parsed as it arrives and only what the count came from is kept (57 MB in all on Dec 13; a Worker run
  // has 128 MB). The archive's raw copy is that: the heading, the counted block's lines and the board's total.
  const got = await pool(files, 3, async (file) => {
    const url = `${map.feed.base}/${encodeURIComponent(file)}`;
    const r = await get(fetch, url, { identity, expect: 'text' }); // 'text' refuses an HTML page (a bot check) outright
    if (r.verdict !== 'ok') return { file, url, r };
    return { file, url, r: { verdict: 'ok', lastModified: r.lastModified }, p: parseFile(r.body) };
  });
  const bad = got.find((g) => g.r.verdict !== 'ok');
  if (bad) return { verdict: bad.r.verdict, error: bad.r.error, status: bad.r.status, url: bad.url };
  const spelled = new Map((map.contests || []).map((mc) => [mc.feed_id, new Map(Object.keys(mc.choices || {}).map((k) => [nameKey(k), k]))]));
  const raw = {}, contests = [];
  let dropped = 0, election = null;
  const certified = new Set();
  const times = [];
  for (const { file, r, p } of got) {
    const at = Date.parse(r.lastModified || '') ? new Date(r.lastModified).toISOString() : null;
    if (p.error) { dropped++; raw[file] = { error: p.error }; continue; }
    raw[file] = p.kept;
    if (election && p.election !== election) return { verdict: 'error', error: `${file} is from another election (${p.election})` };
    election = p.election;
    certified.add(p.certified);
    if (at) times.push(at);
    contests.push({
      feed_id: p.contest,
      feed_name: p.contest,
      category: portion.has(p.contest) ? PORTION : null,
      ...(portion.has(p.contest) ? { portion: true } : {}),
      vote_for: p.voteFor,
      // A person printed two ways takes the map's spelling, whichever line the file prints first (review, PR #161).
      choices: p.choices.map((c) => ({ ...c, name: spelled.get(p.contest)?.get(nameKey(c.name)) || c.name })),
      total: p.total,
      reporting: null,
      updated: at, // the file's own Last-Modified: the report gives a certification date, never a time
      declared: null,
    });
  }
  if (!election) return { verdict: 'error', error: 'no file read as a certified statement' };
  const on = certified.size === 1 ? [...certified][0] : null;
  const date = (election.match(/(\d{2})\/(\d{2})\/(\d{4})$/) || []).slice(1);
  return {
    verdict: 'ok',
    changed_token: `certified ${on || 'mixed'}|${files.length}`,
    raw,
    election: { id: election, name: election, date: date.length ? `${date[2]}-${date[0]}-${date[1]}` : null },
    source_status: null,
    official: !!on && dropped === 0,
    source_updated: times.sort().pop() || null,
    reporting: null,
    labels: on ? ['Certified results'] : [],
    dropped,
    contests,
  };
}
