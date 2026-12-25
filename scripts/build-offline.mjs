#!/usr/bin/env node
/*
 * build-offline: the last step of `npm run build`. What the offline copy (src/offline.ts) needs from a release:
 *
 *   dist/offline.json   { release, files: { path: hash } }: everything a ballot opens with. The page saves these, checks
 *                       each against its hash, and calls the copy finished only when it holds one whole release
 *   dist/index.html     gets <meta name="guide-release">, so the page a phone saves is known to be that release's
 *   dist/sw.js          the worker, src/sw.js
 *
 * The off switch: OFFLINE_COPY=off in the build's environment (Vercel, then redeploy) ships src/sw-off.js as the worker
 * and an offline.json that says off. Never delete sw.js instead: a phone that gets a 404 for it keeps the worker it has.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(process.argv[2] || path.join(ROOT, 'dist')); // another folder: tests/offline.mjs makes a second release
const OFF = process.env.OFFLINE_COPY === 'off';
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

/* The guide's own files. Not the static pages' visit count, the letters only a word or two uses (latin-ext), or the
   maps and vote centers an address lookup reads, which needs a signal anyway. */
const KEEP = [/^\/assets\/(?!visit-)(?!.*-latin-ext-)/, /^\/paper\/.*\.webp$/, /^\/favicon/, /^\/data\/(index|get-involved|state-[A-Z]{2}(?:-\d{4}-\d{2}-\d{2})?|place-[a-z0-9-]+)\.json$/];
const files = {};
for (const f of fs.readdirSync(DIST, { recursive: true }).map((x) => `/${String(x).split(path.sep).join('/')}`).sort()) {
  if (KEEP.some((re) => re.test(f))) files[f] = hash(fs.readFileSync(path.join(DIST, f)));
}
const at = path.join(DIST, 'index.html');
const home = fs.readFileSync(at, 'utf8').replace(/ *<meta name="guide-release"[^>]*>\n/, ''); // run twice, it still says one release
for (const need of ['/data/index.json', ...(home.match(/\/assets\/[\w.-]+\.(?:js|css)/g) || ['a script'])]) {
  if (!files[need]) { console.error(`build-offline: ${need} is missing, so no copy could open.`); process.exit(1); }
}
// A package that isn't installed leaves its address in the styles as written, and the guide in the phone's own type.
for (const css of Object.keys(files).filter((f) => f.endsWith('.css'))) {
  if (/url\(["']?@/.test(fs.readFileSync(path.join(DIST, css), 'utf8'))) { console.error(`build-offline: ${css} names a font that wasn't built in. Run npm ci, then build again.`); process.exit(1); }
}
if (!/<html\b/.test(home) || !home.includes('</head>')) { console.error('build-offline: dist/index.html has no <html> or </head>.'); process.exit(1); }
const release = hash(JSON.stringify(files) + home);
fs.writeFileSync(at, home.replace('</head>', `  <meta name="guide-release" content="${release}">\n</head>`));
fs.writeFileSync(path.join(DIST, 'offline.json'), JSON.stringify(OFF ? { off: true } : { release, files }));
fs.copyFileSync(path.join(ROOT, 'src', OFF ? 'sw-off.js' : 'sw.js'), path.join(DIST, 'sw.js'));
const shell = Object.keys(files).filter((f) => !f.startsWith('/data/'));
console.log(OFF ? 'build-offline: OFF (OFFLINE_COPY=off). Phones that have a copy drop it on their next open.'
  : `build-offline: release ${release}, ${shell.length} files and a ballot make a copy (${Math.round(shell.reduce((a, f) => a + fs.statSync(path.join(DIST, f)).size, 0) / 1024)} KB before the ballot)`);
