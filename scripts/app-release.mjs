/* What the site serves to its iPhone app: dist/app/release.json, every file the app opens and its SHA-256. The app carries
   these files, reads this list when it's opened, and fetches the ones that changed (khglynn/ios-apps, kit/Shell/
   SiteStore.swift), so a change here is in the app without a new version of it.

     node scripts/app-release.mjs [built site]     the end of `npm run build` (default: dist)

   `SHELL` goes up only when the page starts needing something from the app that older copies of it don't have: an app
   made for a lower number keeps the last site it can run. */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHELL = 1;
/* Files, or folders and name beginnings, that go in the app; and the ones among them it never opens (the visit count for
   the pages search engines read, and the build's own reports). */
const INSIDE = ['/index.html', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/assets/', '/data/', '/paper/'];
const OUTSIDE = ['/assets/visit-', '/data/build-report.json', '/data/build-report-', '/data/pages.json'];

const site = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const fits = (p, rules) => rules.some((r) => (/[/-]$/.test(r) ? p.startsWith(r) : p === r));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const paths = walk(site).map((f) => `/${relative(site, f).split(sep).join('/')}`).filter((p) => fits(p, INSIDE) && !fits(p, OUTSIDE)).sort();
// The app's own rule for a file name: a path it would refuse fails here, at the build, not on a phone.
const odd = paths.filter((p) => !/^(\/[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*)+$/.test(p) || p.length > 300);
const gone = INSIDE.filter((r) => !paths.some((p) => fits(p, [r])));
if (odd.length || gone.length) {
  console.error(`app-release: ${[...odd.map((p) => `the app would refuse the name ${p}`), ...gone.map((r) => `the built site has nothing at ${r}`)].join('; ')}`);
  process.exit(1);
}
const files = paths.map((p) => ({ p, h: sha(readFileSync(join(site, p))) }));
const release = sha(JSON.stringify([SHELL, files])).slice(0, 16);
mkdirSync(join(site, 'app'), { recursive: true });
writeFileSync(join(site, 'app', 'release.json'), JSON.stringify({ release, shell: SHELL, files }));
console.log(`app-release: ${release}, ${files.length} files the iPhone app opens (${(paths.reduce((a, p) => a + statSync(join(site, p)).size, 0) / 1e6).toFixed(1)} MB)`);
