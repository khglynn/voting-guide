/* When each place votes next: data/next-elections.json, one entry a place, read from the office that runs that place's
   elections. Cities vote on their own days (Denver and Chicago in spring, Dallas and Houston in November), so a day on
   the state's calendar is never a place's until the place's own entry says so.

   Where to change one: the workbench's claude-plans/2026-12-23-between-elections/convert.mjs writes the entries of the
   guide's first 63 places (GUIDE_PLACES in second-check-facts.mjs) from its quoted sources, so change those there and
   run it: an edit here is overwritten. A place added since is edited here, the script keeps it, and the second check
   reads its days.

     days     each election day ahead that this place's voters have something to vote on
       date, what    the day, and what's on it, in a few plain words ("mayor and city council")
       who           `all`: every voter here, or nearly. `part`: some of them (one council district), and `what` says which.
                     `party`: a primary only registered party voters pick in (Pennsylvania's); the page says so, and the day everyone votes
       if_needed     a runoff that may not happen: it shows only once the election before it has passed, as "There may be a runoff"
       register_by, early_start, early_end    only where a page gives them for that very election
       register_online    the last day online, where the state gives online a different day from mail: register_by is
                     then mail's. Illinois takes online sign-ups 12 days longer. check-data holds a day that leaves it out
       dates_source  the page those days were read on, when `source` doesn't have them
       mail          every voter is sent a ballot, and early_start is the day they `will` go out, the first they `may`,
                     or the day voting by mail `starts`, in the office's own words
       source, confidence    `verified`: the office's own page. `sourced`: the law, where it sets that very election
                     (a Colorado school board, New York's November day), or a copy of the office's calendar
     none     why no day is known through Nov 2027, with its source: the page then says nothing
     checked  the day someone last looked
     lookup   where a voter here sees their own ballot, for an election this guide doesn't cover

   build-data.mjs puts each entry on its place's bundle; model/next-vote.ts says it; check-data.mjs refuses a day the
   state's own rules don't bear out, and reports a place with no entry, one whose days have passed and one not looked at
   in 90 days, since cities call special elections all year. */
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const real = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const url = (v) => isStr(v) && /^https:\/\/\S+$/.test(v);

export function refuseNext(e) {
  if (!e || !real(e.checked)) return 'needs `checked`, the day someone last looked';
  if (!Array.isArray(e.days) || (!e.days.length && !(e.none && isStr(e.none.why) && url(e.none.source)))) return 'needs a day, or `none` with why and its source';
  if (e.lookup && !(isStr(e.lookup.label) && url(e.lookup.url))) return 'needs its lookup to have a label and an https url';
  for (const d of e.days) {
    if (!real(d.date) || !isStr(d.what)) return 'needs a real date and what is on it';
    if (/\u2014/.test(d.what) || d.what.length > 90) return `${d.date}: \`what\` has an em dash or is over 90 characters`;
    if (!['all', 'part', 'party'].includes(d.who)) return `${d.date}: who is \`all\`, \`part\` or \`party\``;
    if (!url(d.source) || !['verified', 'sourced'].includes(d.confidence)) return `${d.date}: needs an https source, and verified or sourced`;
    if (d.if_needed != null && d.if_needed !== true) return `${d.date}: if_needed is true or absent`;
    if (['register_by', 'register_online', 'early_start', 'early_end'].some((k) => d[k] != null && !(real(d[k]) && d[k] <= d.date))) return `${d.date}: has a day that isn't real, or is after the election`;
    if (d.early_end && !(d.early_start && d.early_start <= d.early_end)) return `${d.date}: early_end needs early_start, on that day or before it`;
    if (d.register_online && !d.register_by) return `${d.date}: register_online needs register_by, the last day by mail`;
    if (d.dates_source != null && !url(d.dates_source)) return `${d.date}: dates_source is an https address or absent`;
    if (d.mail != null && !(['will', 'may', 'starts'].includes(d.mail) && d.early_start)) return `${d.date}: mail is \`will\`, \`may\` or \`starts\`, with early_start the day`;
  }
  return null;
}
const daysBefore = (day, election) => Math.round((Date.parse(election) - Date.parse(day)) / 864e5);
/* Texas votes early through the day before the election from Nov 2, 2027 on: Oct 21 to Nov 1 that year. Those dates are
   right, though they look like a mistake to anyone who knows the old rule (the gate's second review of #172 asked for
   Oct 18 to 29). SB 2753 (2025) rewrote Election Code 85.001: early voting ran from the 17th day before to the fourth, and
   runs from the 12th to the day before; for May's elections, from the 12th to the fourth, now the ninth to the day
   before. The state's calendar, read Dec 23, 2026, has "Thursday October 21, 2027 (first day under SB 2753)" and "Monday
   November 1, 2027 (last day under SB 2753)", and still the old rule for May 1, 2027:
     https://www.sos.state.tx.us/elections/voter/important-election-dates.shtml
     https://capitol.texas.gov/tlodocs/89R/billtext/html/SB02753F.htm (sections 15, 32 and 33)
   Look again after Aug 1, 2027. The law covers elections ordered once the Secretary of State reports the counties ready,
   due by that day, and the calendar says the 2027 legislature may change its November dates. If either moves the first
   election, change TX_NEW_EARLY with the entries. */
const TX_NEW_EARLY = '2027-11-02';
export function earlyProblem(d, state) {
  if (state !== 'TX' || !d.early_end) return null;
  const now = d.date >= TX_NEW_EARLY, ends = daysBefore(d.early_end, d.date);
  return ends === (now ? 1 : 4) ? null : `early voting ends ${ends} days before, and Texas's ends ${now ? 'the day before, by SB 2753 (from Nov 2, 2027 on)' : 'four days before, until SB 2753 starts on Nov 2, 2027'}: read the note at TX_NEW_EARLY in scripts/next-votes.mjs`;
}
/* A day's registration against the state's own rules (`how`, its data/states file): null, or what's wrong. Each way to
   register must close about as many days before this election as it did before the guide's own (three either way, for a
   deadline that moves off a weekend or a holiday), and a state where mail and online close on different days needs both.
   Dec 23: Chicago's line gave mail's Jan 26 alone, though Illinois takes online sign-ups until Feb 7. */
export function registerProblem(d, how) {
  if (!d.register_by) return null;
  const due = (method) => ((how.registration.deadlines || []).find((x) => x.method === method) || {}).date;
  const mail = due('mail'), online = due('online');
  if (mail && online && mail !== online && !d.register_online) return `the state closes mail (${mail}) and online (${online}) registration on different days, and this has one: add register_online`;
  for (const [way, rule, day] of [['mail', mail, d.register_by], ['online', online, d.register_online || d.register_by]]) {
    if (rule && Math.abs(daysBefore(day, d.date) - daysBefore(rule, how.election_date)) > 3) return `${way} registration closes ${daysBefore(day, d.date)} days before this election and ${daysBefore(rule, how.election_date)} before the state's last one: read its calendar again`;
  }
  return null;
}
export const nextOf = (e) => ({
  days: e.days.map(({ date, what, who, if_needed, register_by, register_online, early_start, early_end, mail, source }) => Object.fromEntries(Object.entries({ date, what, who, if_needed, register_by, register_online, early_start, early_end, mail, source }).filter(([, v]) => v != null))).sort((a, b) => (a.date < b.date ? -1 : 1)),
  ...(e.lookup ? { lookup: { label: e.lookup.label, url: e.lookup.url } } : {}),
});
