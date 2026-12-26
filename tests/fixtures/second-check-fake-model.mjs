#!/usr/bin/env node
/*
 * A stand-in for `gabby-gemini ask`, for tests/second-check.mjs: same arguments, prompt on stdin, answer on stdout,
 * a usage line on stderr. FAKE_MODE picks how it answers:
 *   grounded     each fact "supported" when every text value in its "says" is on a page, quoting the first; else
 *                "not_supported" (the honest model)
 *   liar         every fact "supported" with a quote that is on no page (a model making things up)
 *   yes-man      every fact "supported", quoting the page's first line (on the page, but proving nothing)
 *   needs-kevin  exit 3, as gabby-gemini does with no key or the spend brake on
 *   prose        the grounded answer wrapped in a sentence and a code fence
 * Called as `<this> --ocr <pdf>` it stands in for OCR instead (SECOND_CHECK_OCR) and prints FAKE_SCAN_TEXT.
 * FAKE_NAME is the model it says it is. FAKE_LOG, when set, gets one line per call.
 */
import fs from 'node:fs';

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || 'grounded';
const log = (o) => { if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(o)}\n`); };
if (args[0] === '--ocr') { log({ ocr: true }); process.stdout.write(`${process.env.FAKE_SCAN_TEXT || ''}\n`); process.exit(0); }
const prompt = fs.readFileSync(0, 'utf8');
log({ args: args.filter((a) => a.startsWith('--')), chars: prompt.length });
process.stderr.write(`gabby-gemini: ${process.env.FAKE_NAME || 'fake-model'}, 1,234 tokens in, 56 out\n`);
if (mode === 'needs-kevin') { process.stderr.write('gabby-gemini: the spend brake is on: new paid work waits for his go\n'); process.exit(3); }

const facts = JSON.parse(prompt.slice(prompt.indexOf('['), prompt.indexOf('\n]') + 2));
const pages = [...prompt.matchAll(/<<<PAGE-(\w+)-(\d+) BEGIN>>>\n([\s\S]*?)\n<<<PAGE-\1-\2 END>>>/g)].map((m) => m[3]);
const texts = (o) => Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []));
const answers = facts.map((f) => {
  if (mode === 'liar') return { id: f.id, verdict: 'supported', quotes: [{ page: 1, text: 'Every fact here is confirmed by the county.' }] };
  if (mode === 'yes-man') return { id: f.id, verdict: 'supported', quotes: [{ page: 1, text: pages[0].split('\n')[0] }] };
  if (f.kind === 'absence') return { id: f.id, verdict: 'supported', quotes: [] };
  const want = f.kind === 'link' ? texts(f.says).filter((t) => ![f.says.place, f.says.is, f.says.field].includes(t)) : texts(f.says).filter((t) => t !== f.says.race);
  if (!want.length && pages[0]) return { id: f.id, verdict: 'supported', quotes: [{ page: 1, text: pages[0].split('\n')[0] }] }; // a link: its page's first line
  for (const [i, p] of pages.entries()) if (want.length && want.every((t) => p.includes(t))) return { id: f.id, verdict: 'supported', quotes: [{ page: i + 1, text: want[0] }], note: '' };
  return { id: f.id, verdict: 'not_supported', quotes: [], note: `missing: ${want.find((t) => !pages.some((p) => p.includes(t)))}` };
});
const out = JSON.stringify({ facts: answers });
process.stdout.write(mode === 'prose' ? `Here is my answer.\n\`\`\`json\n${out}\n\`\`\`\n` : `${out}\n`);
