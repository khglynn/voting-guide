/* What the site is serving to its app, written by the site's own build: <built site>/app/release.json, every file the app
   opens and its SHA-256. An app reads it when it's opened and fetches what changed (ios/Sources/KevinhgIphoneKit/
   SiteStore.swift). Which files those are is the app's to say, in native/app.json:

     "inside"   the files, or folders ending in "/", that go in the app
     "outside"  the ones inside those that don't

   node native/kit/release.mjs [built site]     (default: dist) */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NATIVE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const LIST = 'app-release.json'; // SiteStore.listName: the copy of the list that travels with the files
export const readApp = (native = NATIVE) => ({ ...JSON.parse(readFileSync(join(native, 'app.json'), 'utf8')), config: JSON.parse(readFileSync(join(native, 'capacitor.config.json'), 'utf8')) });
export const print = (bytes) => createHash('sha256').update(bytes).digest('hex');
/* The same rule as SiteStore.safe: a path the app would refuse must fail here, at the build, not on a phone. */
export const safe = (p) => /^(\/[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*)+$/.test(p) && p.length <= 300;

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

export function releaseOf(site, app) {
  const shell = app.config.plugins?.Kit?.shell;
  if (!Number.isInteger(shell)) throw new Error('capacitor.config.json: plugins.Kit.shell must be a whole number');
  const inside = (p, rules) => rules.some((r) => (r.endsWith('/') || r.endsWith('-') ? p.startsWith(r) : p === r));
  const files = walk(site).map((f) => `/${relative(site, f).split(sep).join('/')}`)
    .filter((p) => inside(p, app.inside) && !inside(p, app.outside || []) && !p.startsWith('/app/'))
    .sort()
    .map((p) => { if (!safe(p)) throw new Error(`the app would refuse this file name: ${p}`); return { p, h: print(readFileSync(join(site, p))) }; });
  for (const r of app.inside) if (!files.some(({ p }) => (r.endsWith('/') ? p.startsWith(r) : p === r))) throw new Error(`app.json names ${r}, and the built site has nothing there`);
  if (!files.some((f) => f.p === '/index.html')) throw new Error('the app needs /index.html');
  return { release: print(JSON.stringify([shell, files])).slice(0, 16), shell, files };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const site = resolve(process.argv[2] || join(NATIVE, '..', 'dist'));
  if (!existsSync(join(site, 'index.html'))) { console.error(`release: no built site at ${site}`); process.exit(1); }
  const r = releaseOf(site, readApp());
  mkdirSync(join(site, 'app'), { recursive: true });
  writeFileSync(join(site, 'app', 'release.json'), JSON.stringify(r));
  const mb = r.files.reduce((a, f) => a + statSync(join(site, f.p)).size, 0) / 1e6;
  console.log(`release: ${r.release}, ${r.files.length} files the app opens (${mb.toFixed(1)} MB)`);
}
