/* Put the site inside the app: native/www, which `cap sync` copies into the Xcode project.

     node native/kit/build-www.mjs            from the site built here (npm run build first): every test build
     node native/kit/build-www.mjs --live     the very files the live site is serving, each checked against its
                                              fingerprint: what TestFlight and the App Store ship, so an app is never
                                              ahead of the site or behind it on the day it's built

   Then the app's icon, drawn by the app's own native/icon.mjs, so no picture of it is checked in. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NATIVE, LIST, readApp, releaseOf, print, safe } from './release.mjs';

const live = process.argv.includes('--live');
const app = readApp();
const www = join(NATIVE, 'www');
rmSync(www, { recursive: true, force: true });
const put = (p, bytes) => { const to = join(www, p); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, bytes); };

let r;
if (live) {
  const site = app.config.plugins.Kit.site;
  const get = async (p) => { const a = await fetch(new URL(p, site), { cache: 'no-store' }); if (!a.ok) throw new Error(`${p}: ${a.status} from ${site}`); return Buffer.from(await a.arrayBuffer()); };
  r = JSON.parse(await get('/app/release.json'));
  if (r.shell > app.config.plugins.Kit.shell) throw new Error(`the live site needs native code ${r.shell}, and this checkout is ${app.config.plugins.Kit.shell}: build from main`);
  const queue = [...r.files];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      if (!safe(f.p)) throw new Error(`the live list names a path the app would refuse: ${f.p}`);
      const bytes = await get(f.p);
      if (print(bytes) !== f.h) throw new Error(`${f.p} doesn't match the live list: a deploy may be under way, so run it again`);
      put(f.p, bytes);
    }
  }));
} else {
  const site = resolve(NATIVE, '..', app.built || 'dist');
  if (!existsSync(join(site, 'index.html'))) { console.error(`build-www: no built site at ${site}. Build it first.`); process.exit(1); }
  r = releaseOf(site, app);
  for (const f of r.files) { const to = join(www, f.p); mkdirSync(dirname(to), { recursive: true }); copyFileSync(join(site, f.p), to); }
}
put(LIST, JSON.stringify(r));
console.log(`build-www: ${r.files.length} files, release ${r.release}, from ${live ? app.config.plugins.Kit.site : 'the site built here'}`);

const icon = join(NATIVE, 'icon.mjs');
if (existsSync(icon)) {
  const to = join(NATIVE, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png');
  const png = await (await import(pathToFileURL(icon).href)).default();
  const size = png.length > 24 ? [png.readUInt32BE(16), png.readUInt32BE(20)].join('×') : 'nothing';
  // Colour type 2 is RGB: Apple turns away an icon with an alpha channel.
  if (size !== '1024×1024' || png[25] !== 2) throw new Error(`the app icon must be 1024×1024 with no transparency, and it is ${size}, colour type ${png[25]}`);
  writeFileSync(to, png);
  console.log('build-www: app icon drawn');
}
