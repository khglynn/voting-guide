/* The worker that opens the guide with no signal (Dec 2026). scripts/build-offline.mjs puts it at /sw.js as it is,
   or src/sw-off.js in its place when the offline copy is switched off (AGENTS.md, "The offline copy").

   It only hands things over. The page saves the copy (src/offline.ts): one cache per release, "vg-copy-<release>",
   with that release's page, scripts, styles, fonts, paper and ballots, and /offline.json written last, so a cache
   without it isn't finished and is never opened. This file knows nothing about any one release, so it rarely changes.

   What it answers, and nothing else: the guide's own page (/), and the files it draws with (/assets, /paper, the
   icons). Ballot data, results, the pages for search engines, Vercel's visit script, Sentry and the feedback orb all
   go straight to the network, as if it weren't here. */
const COPY = 'vg-copy-';
const NEXT = 'vg-next'; // a new release's scripts and styles, from its first open until the page saves its copy
const WAIT = 4000; // how long the network gets before the copy opens instead
const LOOSE = { ignoreSearch: true, ignoreVary: true };
const onCopy = new Set(); // the tabs showing the copy, which take everything from it first

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  if (e.request.mode === 'navigate') {
    if (u.pathname === '/') e.respondWith(open(e, u));
    return;
  }
  // A name in /assets is made from what's in the file, so a saved one is always the right one.
  if (u.pathname.startsWith('/assets/')) e.respondWith(savedFirst(e.request));
  else if (/^\/(paper\/|favicon)/.test(u.pathname)) e.respondWith(onCopy.has(e.clientId) ? savedFirst(e.request) : fetch(e.request).catch(() => savedFirst(e.request)));
});

const saved = (what) => caches.match(what, LOOSE).catch(() => undefined);
const savedFirst = async (req) => (await saved(req)) || fetch(req);

/* The newest finished copy. */
async function theCopy() {
  try {
    for (const name of (await caches.keys()).reverse()) {
      if (!name.startsWith(COPY)) continue;
      const c = await caches.open(name);
      if (await c.match('/offline.json')) return c;
    }
  } catch { /* no storage: the network, as ever */ }
  return undefined;
}

/* Opening the guide: today's page from the network, or the copy when that can't be had in time. "?saved" (offline.ts
   sends it) asks for the copy outright. */
async function open(e, u) {
  const copy = await theCopy();
  const page = copy && await copy.match('/').catch(() => undefined);
  if (!page) return fetch(e.request);
  if (!u.searchParams.has('saved')) {
    const live = today(e.request).catch(() => null);
    e.waitUntil(live);
    const got = await Promise.race([live, new Promise((res) => { setTimeout(res, WAIT, null); })]);
    if (got) return got;
  }
  if (e.resultingClientId) onCopy.add(e.resultingClientId);
  return page;
}

/* Today's page, once the scripts and styles it names are here too. Without them it would open blank, so a new release
   shows whole or not at all. An answer that isn't the page but isn't a fault either (a sign-in, a check for bots) goes
   through as it came. */
async function today(req) {
  const res = await fetch(req);
  if (res.type === 'opaqueredirect' || (!res.ok && res.status < 500)) return res;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.clone().text();
  await Promise.all([...new Set(html.match(/\/assets\/[\w.-]+\.(?:js|css)/g))].map(async (f) => {
    if (await saved(f)) return;
    const r = await fetch(f);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${f}`);
    try { await (await caches.open(NEXT)).put(f, r); } catch { /* no room: the page fetches it again itself */ }
  }));
  return res;
}
