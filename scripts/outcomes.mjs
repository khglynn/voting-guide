/* What a row of data/outcomes.json must hold before the guide shows it as how a race ended (build-data.mjs; the bad
   rows in tests/model.mjs). Returns why it's refused, or null. The winner must be the candidate its own votes put
   first, so a slip in either never names the wrong one. */
const isUrl = (v) => typeof v === 'string' && /^https:\/\/\S+$/.test(v);
const realDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const whole = (n) => Number.isInteger(n) && n >= 0;
export function refuseOutcome(r, it) {
  if (!it) return 'is not a race or measure in the guide';
  if (it.outcome) return 'has a second row';
  if (!isUrl(r.source) || r.confidence !== 'verified') return 'needs an https source and confidence "verified"';
  if (!realDate(r.official_on)) return 'needs official_on, a real date';
  if (r.runoff != null && !(realDate(r.runoff) && r.runoff <= r.official_on)) return 'has a runoff date that is not real, or is after official_on';
  if (it.kind === 'measure') return typeof r.passed === 'boolean' && whole(r.for) && whole(r.against) && r.for + r.against > 0 && !(r.passed && r.for <= r.against) ? null : 'needs passed, for and against, and can only pass with more votes for';
  if (it.is_retention || it.ranked_choice || it.winners !== 1) return 'is not a race for one seat, counted once';
  const votes = Object.entries(r.votes || {}).sort((a, b) => b[1] - a[1]);
  return votes.length > 1 && votes.every(([n, v]) => whole(v) && it.candidates.some((c) => c.name === n)) && votes[0][1] > votes[1][1]
    && Array.isArray(r.winners) && r.winners.length === 1 && r.winners[0] === votes[0][0] ? null : 'needs votes for candidates in the race, and winners naming the one with the most';
}
