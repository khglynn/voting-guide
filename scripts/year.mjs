/* What the guide knows between elections, for one bundle (build-data.mjs): when its voters vote next, when each
   winner takes office, how a race the results feed can't settle ended, and who holds the offices that weren't on the
   ballot. Read from data/next-elections.json, data/outcomes.json, data/officials.json and the term_start rows of
   data/whats-next.json. Every row needs a source; a bad one is reported (skipRec), so check-data blocks it. */
const ISO = /\b(\d{4}-\d{2}-\d{2})\b/;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* The day a term starts: an ISO date in `when`, else the first day written with its year in `when`, then in the line
   ("computed Jan 19, 2027"). A rule tied to the count ("after the canvass, Nov 6 to Nov 17, 2026") gives its last
   possible day. Null when the research found none. */
export function startDay(row) {
  const iso = String(row.when || '').match(ISO);
  if (iso) return iso[1];
  const m = `${row.when || ''} | ${row.line || ''}`.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}), (\d{4})\b/);
  return m ? `${m[3]}-${String(MON.indexOf(m[1]) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const real = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const url = (v) => (isStr(v) ? (v.match(/https?:\/\/[^\s;,)]+/) || [null])[0] : null);

export function yearData({ next, outcomes, officials, whatsNext, item, skipRec }) {
  const good = (file, rows, need) => (rows || []).filter((r) => {
    const why = !url(r.source) ? 'needs a source URL' : need(r);
    if (why) skipRec(file, r.id || `${r.state} ${r.date || r.office || ''}`, why);
    return !why;
  });
  const nexts = good('next-elections.json', next, (r) => (!isStr(r.state) || !isStr(r.name) || !real(r.date) ? 'needs state, name and a real date'
    : ['register_by', 'early_start', 'early_end', 'set_by'].some((k) => r[k] != null && !(real(r[k]) && r[k] <= r.date)) ? 'has a date that is not real, or is after the election' : null))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const outs = new Map(good('outcomes.json', outcomes, (r) => {
    const it = item(r.id);
    if (!it) return 'is not a race or measure in the guide';
    if (!real(r.official_on)) return 'needs official_on, a real date';
    if (it.kind === 'measure') return typeof r.passed === 'boolean' ? null : 'needs passed, true or false';
    return Array.isArray(r.winners) && r.winners.length && r.winners.every((w) => it.candidates.some((c) => c.name === w)) ? null : 'needs winners, each a candidate in the race';
  }).map((r) => [r.id, r]));
  const offs = good('officials.json', officials, (r) => (isStr(r.state) && isStr(r.level) && isStr(r.office) && isStr(r.name) ? null : 'needs state, level, office and name'));
  const terms = (whatsNext || []).filter((r) => r && r.kind === 'term_start' && isStr(r.match) && isStr(r.line));
  /* The most specific row for an office: the longest name it contains, at its level, in its state. */
  const startOf = (it) => {
    const hits = terms.filter((r) => r.state === it.state && r.level === it.level && it.office.toLowerCase().includes(r.match.toLowerCase()));
    const r = hits.sort((a, b) => b.match.length - a.match.length)[0];
    const on = r && startDay(r);
    return on && /^(verified|sourced)/.test(String(r.confidence)) ? { on, ...(/comput|expected/i.test(`${r.when} ${r.line}`) ? { about: true } : {}), source: url(r.source) } : null;
  };
  const pick = (r, keys) => Object.fromEntries(keys.filter((k) => r[k] != null).map((k) => [k, r[k]]));
  return {
    /* place: null for the state's own bundle */
    of(state, place, items) {
      const starts = {}, ended = {};
      for (const it of items) {
        if (it.kind === 'contest') { const s = startOf(it); if (s) starts[it.id] = s; }
        const o = outs.get(it.id);
        if (o) ended[it.id] = { ...pick(o, ['winners', 'passed', 'for', 'against', 'votes', 'runoff', 'official_on', 'starts', 'line']), source: url(o.source) };
      }
      return {
        next: nexts.filter((r) => r.state === state && (r.place || null) === place).map((r) => ({ ...pick(r, ['date', 'name', 'line', 'register_by', 'early_start', 'early_end', 'set_by']), source: url(r.source) })),
        officials: offs.filter((r) => r.state === state && (r.place || null) === place).map((r) => ({ ...pick(r, ['level', 'office', 'name', 'until']), source: url(r.source) })),
        starts, ended,
      };
    },
  };
}
