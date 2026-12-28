/* The offline copy (Dec 2026): once a ballot has been opened on this phone, it opens again with no signal, picks and
   all. Think of a voter in a school gym basement.

   How it works. When a ballot shows and the page has gone idle, the page saves a copy of the guide: one release, whole
   (its page, scripts, styles, fonts, paper, and the data for every ballot opened on this device), in a cache named for
   that release. The worker (src/sw.js) opens it only when today's page can't be had. Picks aren't in it: they stay
   where they always were (state.ts, localStorage), and nothing here is sent anywhere.

   The one rule: a page never mixes releases. A page opened from the copy (KEPT) reads its data from the copy too, and
   one from the network reads from the network. When either lacks a ballot the other has, the page opens again as the
   other (otherWay). A copy is checked file by file against the release's own list (/offline.json) and used only once
   it's whole; the one before stays until then.

   None of it but the last results runs in the iPhone app (native.ts inApp: its files are inside it), in dev, or in a browser without
   service workers. Every failure here is quiet: the guide then works as it does without a copy. */
import { inApp, live } from './native';
import { framed } from './address';
import { S, readSaved } from './state';
import { esc } from './util';
import { stateFile } from './model/elections';
import { render, anchored } from './render';

const COPY = 'vg-copy-', NEXT = 'vg-next', RESULTS = 'vg-results'; // sw.js has the first two
const DONE = '/offline.json';
const BALLOTS = 12; // the most ballots a copy holds: the last ones this device first opened
const SLOW = 8000; // how long a ballot's data gets before a copy that has it opens instead
const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
const stores = import.meta.env.PROD && browser && 'caches' in window && !framed; // framed, the storage is another page's
const on = stores && 'serviceWorker' in navigator && !inApp;

/* The release of the copy this page was opened from, or '' for a page from the network. */
export const KEPT: string = (browser && document.documentElement.dataset.kept) || '';

interface List { release: string; files: Record<string, string>; off?: boolean }

const wait = (ms: number): AbortSignal => { const c = new AbortController(); window.setTimeout(() => c.abort(), ms); return c.signal; };
/* Today's release, asked of the site itself; null with no signal. */
async function latest(): Promise<List | null> {
  try {
    const r = await fetch(DONE, { cache: 'no-store', signal: wait(5000) });
    const m = r.ok ? await r.json() as List : null;
    return m && (m.off || (typeof m.release === 'string' && m.files)) ? m : null;
  } catch { return null; }
}
/* The newest finished copy, and its list. */
async function theCopy(): Promise<{ c: Cache; list: List } | null> {
  for (const name of (await caches.keys()).reverse()) {
    if (!name.startsWith(COPY)) continue;
    const c = await caches.open(name);
    const done = await c.match(DONE);
    if (done) return { c, list: await done.json() as List };
  }
  return null;
}

/* ---------- reading ---------- */
/* One data file: from the copy on a page opened from it, else from the network. */
export async function dataFile(path: string, url: string): Promise<Response> {
  if (!KEPT) return fetch(url, { cache: 'no-cache' });
  const r = await caches.match(`/data/${path}`, { cacheName: COPY + KEPT }); // caches.open would make an empty one again
  if (!r) throw new Error(`not in the copy: ${path}`);
  return r;
}
async function copyHas(paths: string[]): Promise<boolean> {
  try {
    const k = on ? await theCopy() : null;
    return !!k && k.list.release !== KEPT && (await Promise.all(paths.map((p) => k.c.match(`/data/${p}`)))).every(Boolean);
  } catch { return false; }
}
/* `load`, unless it's still out after eight seconds and the copy has all of it: then it counts as failed. A signal too
   weak to finish shouldn't leave a voter on a blank page beside a ballot their phone already holds. */
export function orCopy<T>(load: Promise<T>, paths: string[]): Promise<T> {
  if (!on || KEPT) return load;
  return new Promise((res, rej) => {
    const t = window.setTimeout(() => { void copyHas(paths).then((has) => { if (has) rej(new Error('too slow; the copy has it')); }); }, SLOW);
    load.then(res, rej).finally(() => window.clearTimeout(t));
  });
}

/* ---------- opening again as the other page ---------- */
/* The ballot to open once the page is back: kept for this tab only, and only until then. */
export type Next = { st: string; places: string[]; zip: string; door: boolean } | Entry;
/* What a place or state page's button asked for (main.ts), read out of the address before anything loads. */
export type Entry = { place: string } | { state: string };
const NEXT_KEY = 'vg-open', HOP_KEY = 'vg-hop';
export function takeNext(): Next | null {
  if (framed) return null;
  try {
    const n = JSON.parse(window.sessionStorage.getItem(NEXT_KEY) || 'null') as Next | null;
    window.sessionStorage.removeItem(NEXT_KEY);
    return n && ('st' in n ? typeof n.st === 'string' && Array.isArray(n.places) : typeof ('place' in n ? n.place : n.state) === 'string') ? n : null;
  } catch { return null; }
}
/* These files didn't load. True when the page is on its way to opening again where they are: the copy, for a page from
   the network; the network, for a page from the copy once there's a signal, or a newer copy saved just before it went. Never twice in twenty seconds, so two
   halves that each lack something can't pass a voter back and forth. */
export async function otherWay(paths: string[], next: Next | null): Promise<boolean> {
  if (!on) return false;
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(HOP_KEY) || 0) < 20_000) return false;
    if (!(KEPT && await latest()) && !await copyHas(paths)) return false;
    window.sessionStorage.setItem(HOP_KEY, String(Date.now()));
    if (next) window.sessionStorage.setItem(NEXT_KEY, JSON.stringify(next));
  } catch { return false; }
  if (KEPT) { window.location.reload(); return true; }
  const q = new URLSearchParams(window.location.search);
  q.set('saved', '1'); // the worker's word for "the copy, please"; main.ts takes it back out of the address
  window.location.replace(`${window.location.pathname}?${q}${window.location.hash}`);
  return true;
}

/* ---------- saving ---------- */
const hash = async (b: ArrayBuffer): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
const quiet = { priority: 'low' } as RequestInit;

/* The guide's own page, marked so it knows it's the copy, with the headers the site gives it. Only if it's this
   release's: a deploy can land between the list and the page. */
async function thePage(list: List): Promise<Response> {
  const r = await fetch('/', { ...quiet, cache: 'no-store' });
  const html = r.ok ? await r.text() : '';
  if (!html.includes(`name="guide-release" content="${list.release}"`)) throw new Error('another release’s page');
  return new Response(html.replace(/<html\b/, `<html data-kept="${list.release}"`), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } });
}
async function theFile(f: string, list: List, old: { c: Cache; list: List } | null): Promise<Response> {
  // Unchanged since the last copy, or here already from this release's first open (sw.js NEXT): no download.
  const same = old && old.list.files[f] === list.files[f] ? await old.c.match(f) : undefined;
  if (same) return same;
  for (const get of [() => (f.startsWith('/assets/') ? caches.match(f) : undefined), () => fetch(f, { ...quiet, cache: 'no-cache' })]) {
    const r = await get();
    if (r && r.ok && await hash(await r.clone().arrayBuffer()) === list.files[f]) return r;
  }
  throw new Error(`not this release’s ${f}`);
}
/* Save this release with every ballot this device has opened, then let go of any older copy. Whatever is already in is
   left alone, so a second ballot adds only its own files. */
async function save(list: List): Promise<void> {
  const old = await theCopy();
  const name = COPY + list.release;
  const c = await caches.open(name);
  const ballots = Object.keys(readSaved().ballots);
  const now = S.ballot && S.view === 'ballot' ? [S.ballot.key] : [];
  const data = [...ballots.slice(-BALLOTS), ...now].flatMap((key) => {
    const [st, places] = key.split('|');
    const ids = places === '-' ? [] : places.split('+');
    return [stateFile(st, ids).replace(/\.json$/, ''), ...ids.map((p) => `place-${p}`)];
  });
  const want = new Set([...Object.keys(list.files).filter((f) => !f.startsWith('/data/')), ...['index', 'get-involved', ...data].map((d) => `/data/${d}.json`)].filter((f) => list.files[f]));
  await Promise.all([...want].map(async (f) => { if (!await c.match(f)) await c.put(f, await theFile(f, list, old)); }));
  if (!await c.match('/')) await c.put('/', await thePage(list));
  await c.put(DONE, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }));
  await putResults();
  for (const n of await caches.keys()) if ((n.startsWith(COPY) && n !== name) || n === NEXT) await caches.delete(n);
}
/* One save at a time, across tabs too where the browser can say so. */
let saving: Promise<boolean> | null = null;
function saveOnce(list: List): Promise<boolean> {
  saving ||= (async () => {
    try {
      if (list.off) {
        // Switched off from our side (OFFLINE_COPY, scripts/build-offline.mjs): nothing of it stays here.
        seen = null;
        for (const n of await caches.keys()) if (n.startsWith('vg-')) await caches.delete(n);
        await (await navigator.serviceWorker.getRegistration('/'))?.unregister();
        return true;
      }
      // The worker first, so a page that can't have one saves nothing.
      if (!await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })) return false;
      if (navigator.locks) await navigator.locks.request('vg-copy', () => save(list)); else await save(list);
      return true;
    } catch { return false; } finally { saving = null; }
  })();
  return saving;
}

/* A ballot is showing (app.ts viewed): save it, once the page has loaded and has nothing better to do. A save that
   failed is tried again at the next change of screen. */
const kept = new Set<string>();
export function keepBallot(): void {
  const key = S.ballot && S.view === 'ballot' && !S.tryMode && !S.preview ? S.ballot.key : '';
  if (!on || KEPT || !key || kept.has(key)) return;
  kept.add(key);
  const run = async (): Promise<void> => {
    if (saving) await saving;
    const list = await latest();
    if (!list || !await saveOnce(list)) kept.delete(key);
  };
  const later = (): void => { if ('requestIdleCallback' in window) requestIdleCallback(() => { void run(); }, { timeout: 4000 }); else setTimeout(() => { void run(); }, 1000); };
  if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
}

/* ---------- the last results seen ---------- */
/* The results file itself (public counts, one per state), so an offline ballot still shows the numbers it last had.
   Outside the copy: it's no release's. Kept once there is a copy (so nothing is left behind when the copy is switched
   off), and always in the iPhone app, whose files are its copy. */
let seen: { st: string; file: unknown } | null = null;
const at = (st: string): string => live(`/results/${st}`); // a cache takes web addresses only, and the app's page has its own kind
async function putResults(): Promise<void> {
  if (seen) await (await caches.open(RESULTS)).put(at(seen.st), new Response(JSON.stringify(seen.file)));
}
export function keepResults(st: string, file: unknown): void {
  if (!stores) return;
  seen = { st, file };
  void (async () => { if (inApp || await theCopy()) await putResults(); })().catch(() => { /* shown now, just not later */ });
}
export async function lastResults(st: string): Promise<unknown> {
  try { return stores ? await (await caches.match(at(st), { cacheName: RESULTS }))?.json() : undefined; } catch { return undefined; }
}

/* ---------- what the page says ---------- */
/* '': nothing, the page is today's. 'copy': it's the copy. 'new': the signal is back and a newer guide is saved. */
let says: '' | 'copy' | 'new' = KEPT ? 'copy' : '';
const here = (): string => { try { return window.matchMedia('(pointer: coarse)').matches ? 'phone' : 'computer'; } catch { return 'phone'; } };
export function offlineHTML(): string {
  if (!says) return '';
  if (says === 'new') return '<p class="offline" role="status">You’re back online. <button class="linkbtn" data-act="latest" data-fk="latest">Open the latest guide</button></p>';
  return `<p class="offline" role="status">No signal. This is the copy saved on your ${esc(here())}.</p>`;
}
/* A ballot this page couldn't load and the copy doesn't have. */
export const notSaved = (): string => (!KEPT ? '' : S.tryMode ? `That ballot isn’t on your ${here()}. Open it when you have a signal.` // keepBallot never saves one
  : `That ballot isn’t saved on your ${here()} yet. Open it once when you have a signal, and it will be here after that.`);

/* On a page from the copy: is the signal back? The same release means the page is today's already, so the line goes. A
   newer one is saved first, then offered; the page never changes under a voter. */
let looking = false;
async function look(): Promise<void> {
  if (says !== 'copy' || looking || document.hidden) return;
  looking = true;
  const list = await latest();
  if (list && await saveOnce(list)) says = list.release === KEPT ? '' : 'new';
  looking = false;
  if (says === 'copy') return;
  // Scrolled past the line, nothing you're reading moves when it changes.
  const above = (document.querySelector('.offline')?.getBoundingClientRect().bottom ?? 0) < 0;
  if (above) anchored(() => render(['mast'])); else render(['mast']);
}
export function startOffline(): void {
  if (!on || !KEPT) return;
  void look();
  window.addEventListener('online', () => { void look(); });
  document.addEventListener('visibilitychange', () => { void look(); });
  window.setInterval(() => { void look(); }, 30_000);
}
