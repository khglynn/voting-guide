/* How each race and measure ended, from the office that certified it: data/outcomes/<ST>.json, one row a race. What a row
   must hold before the guide shows it (build-data.mjs; the bad rows in tests/model.mjs), and the fields that travel on
   the race itself.

     a race            winners (one for each seat), votes for the guide's own names, `other` for write-ins and names the
                       guide doesn't carry; `runoff` when a later vote decided it, `final_round` for ranked choice
     never counted     winners and `unopposed`, where the office elects a lone candidate without counting
     a measure, or a   passed (the judge stays), for, against; `needs` when a judge needs more than half (Illinois, 60);
     judge to keep     `options` when the ballot offered two choices, not yes and no: what `for` and `against` stand for
     several judges    judges: { name: { passed, for, against } }, for a line that holds them all
     no totals         `no_totals`: the office said who won or that it passed, and gave no totals for the whole race
     a note            `note: { text, source }`, one sentence the count alone doesn't say
     parts             a race several offices each count part of (Cook: Chicago and the suburbs; a district in two or more
                       counties), or one question several precincts each counted, named with each one's own document
     no one listed     a race the guide lists no candidate for takes its winner's name from the count (a write-in)
     a day             `official_on`, when it was certified or canvassed; with `as_of`, only the day the official count
                       was posted or due, for an office whose page never says which day it certified

   The numbers are the document's own, with three sums: a candidate's party lines (New York prints one for each), `other`,
   and `parts`, which the page says is one. The winner must be the one its own votes put first, so a slip in either never
   names the wrong person. One kind can't be checked that way: ranked choice for several seats (Portland's council), where
   votes move between rounds, so its winners rest on the document alone. */
const isUrl = (v) => typeof v === 'string' && /^https:\/\/\S+$/.test(v);
const realDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const whole = (n) => Number.isInteger(n) && n >= 0;
const tally = (o, names) => { const v = Object.entries(o || {}); return v.length > 0 && v.every(([n, x]) => whole(x) && names.has(n)) ? v.sort((a, b) => b[1] - a[1]) : null; };
/* Yes and no, and whether it passed: never passed on fewer yes than no. A bar above half (60%, two-thirds) is held in
   tests/model.mjs, by the page's own reading of the measure's rule (barOf). */
const yesNo = (x) => !!x && typeof x.passed === 'boolean' && whole(x.for) && whole(x.against) && x.for + x.against > 0 && !(x.passed && x.for <= x.against);

export function refuseOutcome(r, it) {
  if (!it) return 'is not a race or measure in the guide';
  if (it.outcome) return 'has a second row';
  if (!isUrl(r.source)) return 'needs an https source';
  if (!realDate(r.official_on)) return 'needs official_on, a real date';
  if (r.as_of != null && r.as_of !== true) return 'has an as_of that is not true';
  if (r.runoff != null && !(realDate(r.runoff) && r.runoff <= r.official_on)) return 'has a runoff date that is not real, or is after official_on';
  if (r.parts != null && !(Array.isArray(r.parts) && r.parts.length > 1 && r.parts.every((p) => p && typeof p.name === 'string' && p.name && isUrl(p.source)))) return 'needs each of its parts named, with an https source';
  if (r.note != null && !(r.note && typeof r.note.text === 'string' && r.note.text.length <= 160 && /[.]$/.test(r.note.text) && isUrl(r.note.source))) return 'needs its note to be a sentence of 160 characters or fewer, with an https source';
  if (r.no_totals && (r.votes || r.judges || r.for != null || r.against != null)) return 'says there are no totals, and gives some';
  if (it.kind === 'measure' && r.no_totals) return typeof r.passed === 'boolean' ? null : 'needs passed';
  if (r.options != null && !(it.kind === 'measure' && Array.isArray(r.options) && r.options.length === 2 && r.options.every((o) => typeof o === 'string' && o))) return 'has options that are not the two choices of a measure';
  if (r.options != null && r.passed !== r.for > r.against) return 'names the option that did not get more votes';
  if (it.kind === 'measure') return yesNo(r) ? null : 'needs passed, for and against, and can only pass with more votes for';
  const names = new Set(it.candidates.length ? it.candidates.map((c) => c.name) : (r.winners || []).filter((n) => typeof n === 'string' && n));
  if (it.is_retention && it.candidates.length > 1) {
    const j = Object.entries(r.judges || {});
    return j.length === names.size && j.every(([n, x]) => names.has(n) && yesNo(x)) ? null : 'needs every judge on the line, with passed, for and against';
  }
  if (it.is_retention) return yesNo(r) && (r.needs == null || (r.needs > 50 && r.needs < 100 && r.passed === (r.for * 100 >= r.needs * (r.for + r.against)))) ? null : 'needs passed, for and against, agreeing with what a judge needs to stay';
  const seats = it.winners || it.vote_for || 1;
  const w = r.winners;
  if (!Array.isArray(w) || w.length !== seats || new Set(w).size !== seats || !w.every((n) => names.has(n))) return `needs ${seats === 1 ? 'one winner' : `${seats} winners`}, named as the guide names them`;
  if (r.no_totals) return null;
  if (r.unopposed) return r.votes ? 'is unopposed, so it carries no votes' : it.candidates.length <= seats ? null : 'has more candidates than seats, so it was counted';
  const v = tally(r.votes, names);
  if (!v || (r.other != null && !whole(r.other))) return 'needs whole-number votes for candidates in the race';
  if (it.ranked_choice) {
    // Where the office decided it on first choices there is no last round to give.
    const last = r.final_round == null ? null : tally(r.final_round, names);
    if (seats > 1) return null;
    if (r.final_round != null && !last) return 'has a last round that isn’t votes for candidates in the race';
    if (!last && v[0][1] * 2 <= Object.values(r.votes).reduce((a, n) => a + n, r.other || 0)) return 'needs its last round: no one had more than half of the first';
    const top = last || v;
    return top[0][0] === w[0] && (top.length === 1 || top[0][1] > top[1][1]) ? null : 'needs the winner first in the last round';
  }
  const first = v.slice(0, seats).map(([n]) => n).sort().join('|');
  return first === [...w].sort().join('|') && !(v[seats] && v[seats - 1][1] === v[seats][1]) ? null : 'needs winners to be the ones with the most votes';
}

/* What the race carries as `outcome` (src/types.ts). */
export function outcomeOf(r, it) {
  const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
  const end = { official_on: r.official_on, source: r.source, ...some({ as_of: r.as_of || null, no_totals: r.no_totals || null, note: r.note && { text: r.note.text, source: r.note.source }, parts: r.parts?.map(({ name, source }) => ({ name, source })) }) };
  if (it.kind === 'measure' || (it.is_retention && it.candidates.length === 1)) return { passed: r.passed, ...some({ for: r.for, against: r.against, needs: r.needs, options: r.options }), ...end };
  if (it.is_retention) return { judges: it.candidates.map((c) => ({ name: c.name, ...r.judges[c.name] })), ...end };
  return { winners: r.winners, ...some({ votes: r.votes, other: r.other || null, runoff: r.runoff, final_round: r.final_round, unopposed: r.unopposed || null }), ...end };
}
