/* The Texas Secretary of State's results system on Civix (goelect.txelections.civixapps.com/ivis-enr-ui), which holds
   the official canvass; the old electionresults.sos.state.tx.us page (tx_sos.js) froze at its Nov 4 election-night
   count. Two plain GETs under `feed.base`, each a JSON object whose sections are base64 strings of JSON:
   - `electionConstants`: `upload` holds every election as electionInfo[year][type][id] = {ID, N (name), O, ...}.
     `O` is "Y" once the election's results are official: the page's own "Official Results" banner is exactly
     `"Y" === election.O` (its code, read Dec 11, 2026); the 2025 amendment it still opens on is "N".
   - `election/{id}`: `Version` ("enr/53815/118/", changes with every upload), then `Home` (ElecDate "11032026",
     CountiesReporting {CR, CT}, LastUpdatedTime "Dec 08, 2026 20:22:55" in UTC: the page shows 2:22:55 PM CST),
     `ReportList` (OfficialCanvassReport.view turns true once the canvass report is posted), and the races in
     `Federal`, `StateWide`, `StateWideQ` and `Districted`, each {OffType, Races: [{id, N, T (total), Candidates:
     [{N, P (party, "W" a write-in), V (votes)}]}]}.
   A race's trimmed name is its feed id, as on the old page, with runs of spaces closed up the way that page showed them
   ("YOLANDA R.  PRINCE" is "YOLANDA R. PRINCE" in its canvass report too). Two races under one name get their race id
   added, so a map paired to the bare name finds nothing rather than the wrong race.
   Official needs all three things the office shows once it has canvassed: `O` "Y", every county reporting, and the
   Official Canvass Report posted. On Dec 11, 2026 every race the guide reads matched that report's PDF, candidate by
   candidate; of the other races, all but one judge race the PDF's layout kept a script from reading matched in total.
   The files are sent no-store with no Last-Modified, so each poll reads both; `Version` with the flags is the token,
   and once official the schedule stops the source. */
import { get } from '../fetch.js';

const SECTIONS = ['Federal', 'StateWide', 'StateWideQ', 'Districted'];
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/* base64 to JSON, read as UTF-8 ("LAUREN B. PEÑA"). atob exists in Workers and in Node 16+. */
export function unpack(s) {
  const bin = atob(String(s));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

/* The election by its id from `electionConstants`' decoded upload, or null. */
export function electionOf(constants, id) {
  for (const byType of Object.values(constants?.electionInfo || {})) {
    for (const byId of Object.values(byType || {})) {
      const e = byId?.[String(id)];
      if (e) return e;
    }
  }
  return null;
}

/* "Dec 08, 2026 20:22:55" (UTC) to ISO; null when unreadable. */
export function utcTime(s) {
  const m = String(s || '').trim().match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  const mo = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].toLowerCase());
  if (mo < 0) return null;
  return new Date(Date.UTC(Number(m[3]), mo, Number(m[2]), Number(m[4]), Number(m[5]), Number(m[6]))).toISOString();
}

/* The decoded election file's sections to contests. */
export function contestsOf(sections) {
  const races = [];
  for (const k of SECTIONS) for (const r of sections[k]?.Races || []) races.push({ r, category: clean(sections[k].OffType) || null });
  const seen = {};
  for (const { r } of races) seen[clean(r.N)] = (seen[clean(r.N)] || 0) + 1;
  return races.map(({ r, category }) => {
    const name = clean(r.N);
    const id = seen[name] > 1 ? `${name} (race ${r.id})` : name;
    const choices = (r.Candidates || []).map((c) => ({ name: clean(c.N), party: clean(c.P) || null, votes: c.V }));
    const sum = choices.reduce((a, c) => a + (Number(c.votes) || 0), 0);
    return { feed_id: id, feed_name: id, category, vote_for: 1, choices, total: Number.isFinite(r.T) ? r.T : sum, reporting: null, updated: null, declared: null };
  });
}

export async function read({ fetch, map, prevToken = null }) {
  const identity = map.feed.identity || 'named';
  const id = map.election.feed_election_id;
  const cUrl = `${map.feed.base}/electionConstants`;
  const c = await get(fetch, cUrl, { identity });
  if (c.verdict !== 'ok') return { verdict: c.verdict, error: c.error, status: c.status, url: cUrl };
  let election;
  try { election = electionOf(unpack(c.json?.upload), id); } catch { return { verdict: 'error', error: 'electionConstants could not be decoded', url: cUrl }; }
  if (!election) return { verdict: 'error', error: `election ${id} isn't in electionConstants`, url: cUrl };

  const url = `${map.feed.base}/election/${id}`;
  const r = await get(fetch, url, { identity });
  if (r.verdict !== 'ok') return { verdict: r.verdict, error: r.error, status: r.status, url };
  const j = r.json || {};
  const sections = {};
  try {
    for (const k of ['Home', 'ReportList', ...SECTIONS]) sections[k] = j[k] ? unpack(j[k]) : null;
  } catch { return { verdict: 'error', error: `election/${id} could not be decoded`, url }; }
  const home = sections.Home || {};
  const cr = Number(home.CountiesReporting?.CR), ct = Number(home.CountiesReporting?.CT);
  const canvass = sections.ReportList?.OfficialCanvassReport?.view === true;
  const official = election.O === 'Y' && ct > 0 && cr === ct && canvass;
  const token = `${j.Version || ''}|${election.O || ''}|${canvass ? 'canvass' : ''}`;
  if (prevToken && token === prevToken) return { verdict: 'ok', unchanged: true, changed_token: token };
  const contests = contestsOf(sections);
  if (!contests.length) return { verdict: 'error', error: `election/${id} has no races`, url };
  const d = String(home.ElecDate || '').match(/^(\d{2})(\d{2})(\d{4})$/);
  return {
    verdict: 'ok',
    changed_token: token,
    raw: { electionConstants: c.body, [`election-${id}.json`]: r.body },
    election: { id: String(election.ID), name: clean(election.N), date: d ? `${d[3]}-${d[1]}-${d[2]}` : null },
    source_status: null,
    official,
    source_updated: utcTime(home.LastUpdatedTime),
    reporting: ct > 0 ? `${cr} of ${ct} counties reporting` : null,
    contests,
  };
}
