/* The iPhone app (native/): this same page in a Capacitor shell, its files on the phone. What differs lives here and at
   the few places that ask `inApp`:
     - the results file comes from the live site, since the page's own address is the phone;
     - links the page hands out name the live site;
     - a save link someone taps opens in the app (native/ios/App/App/App.entitlements and the site's
       public/.well-known/apple-app-site-association say which links are the app's);
     - Print asks the app, because window.print() does nothing in one;
     - once the page has painted from good data it says so, or the app goes back to its last good copy
       (native/kit/ios/Sources/KevinhgIphoneKit/SiteStore.swift).
   Visits aren't counted in the app (stats.ts counts on the site's own hosts only). On the web nothing here runs. */
interface Plugin { [method: string]: (arg?: unknown, cb?: unknown) => Promise<unknown> }
interface Cap { isNativePlatform?: () => boolean; Plugins?: Record<string, Plugin | undefined> }
const cap = (globalThis as { Capacitor?: Cap }).Capacitor;
export const inApp = !!cap?.isNativePlatform?.();
const SITE = 'https://vote.kevinhg.com';

/* The address a link to this page starts with. */
export const pageURL = (): string => (inApp ? `${SITE}/` : `${location.origin}${location.pathname}`);
/* A path on the live site, wherever the page itself came from. */
export const live = (path: string): string => (inApp ? `${SITE}${path}` : path);

export function printPage(): void {
  const kit = inApp ? cap?.Plugins?.Kit : undefined;
  if (kit) void kit.print({ name: document.title }).catch(() => { /* closed the sheet, or no printer: nothing to say */ });
  else window.print();
}

/* The page painted, from data it could read. After the next frame, so a crash while drawing never counts as good. */
export function painted(): void {
  if (inApp) requestAnimationFrame(() => setTimeout(() => { void cap?.Plugins?.Kit?.ready().catch(() => { /* an older app without it */ }); }, 0));
}

/* The hash of a save link to this guide, or null for anything else. As narrow as the association file. */
export function saveHash(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  return u.protocol === 'https:' && u.host === new URL(SITE).host && u.pathname === '/' && /^#v[12]~/.test(u.hash) ? u.hash : null;
}
/* A tapped save link goes on the page's own address, and main.ts's hashchange opens it as it would a pasted one. On a cold
   start the app holds the link until this asks. */
export function startLinks(): void {
  if (!inApp) return;
  void cap?.Plugins?.App?.addListener('appUrlOpen', (e: { url?: string }) => { const h = saveHash(e?.url || ''); if (h) location.hash = h; });
}
