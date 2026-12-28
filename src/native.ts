/* The iPhone app (khglynn/ios-apps, apps/voting): this same page with its files on the phone, so it opens with no signal
   and still keeps up with the live site. The app opens the page at app://vote.kevinhg.com and leaves one door in it,
   `webkit.messageHandlers.kevinhg`, which takes plain messages. What differs lives here and at the few places that ask:
     - the results file comes from the live site, since the page's own address is the phone;
     - links the page hands out name the live site;
     - Print asks the app, because window.print() does nothing in one;
     - Support is "Say thanks", with a monthly tip Apple sells in place of the coffee link (views/shelf.ts thanksHTML);
     - the foot keeps Report a problem and its form, where the site has "Bug or idea?" (views/trust.ts), so what the App
       Store says the app collects stays true;
     - once the page has painted from good data it says `ready`, or the app goes back to its last good copy of the site.
   A save link someone taps opens in the app (public/.well-known/apple-app-site-association says which links are the
   app's); the app puts its hash on this page's address, and main.ts's hashchange opens it like any other. Visits aren't
   counted in the app (stats.ts). On the web nothing here runs. */
import { framed, folder } from './address';
interface Door { postMessage: (said: Record<string, unknown>) => void }
const door = (globalThis as { webkit?: { messageHandlers?: { kevinhg?: Door } } }).webkit?.messageHandlers?.kevinhg;
export const inApp = !!door;
export const SITE = 'https://vote.kevinhg.com';

/* The address a link to this page starts with. */
export const pageURL = (): string => (inApp || framed ? `${SITE}/` : `${location.origin}${location.pathname}`);
/* A path on the live site, wherever the page itself came from. That site's copy keeps the results files beside it. */
export const live = (path: string): string => (inApp ? `${SITE}${path}` : framed ? `${folder}${path.slice(1)}` : path);

/* `title`: what a saved PDF is called (views/mast.ts printTitle; a browser takes it from main.ts's beforeprint). */
export function printPage(title: string | null): void {
  if (door) door.postMessage({ print: title || document.title });
  else window.print();
}

/* The page painted, from data it could read. After the next frame, so a crash while drawing never counts as good. */
export function painted(): void {
  if (door) requestAnimationFrame(() => setTimeout(() => door.postMessage({ ready: true }), 0));
}
