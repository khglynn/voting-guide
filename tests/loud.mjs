/* What Kevin's own count of visits could tell one ballot from another by (src/stats.ts): the page as it stands now with
   every quiet part emptied. It has to be the same whatever the ballot, the race open or the pick made, so a screen that
   shows one of those outside a quiet part fails here without anyone listing it. The tags count as well as the words: a
   tap is told by the way down to what was tapped, so one more part on Chicago's page alone would say Chicago. Classes,
   styles and what's inert are never sent. Used by e2e.mjs (November's ballots) and later.mjs (the elections after). */
export const loud = (page) => page.evaluate(() => {
  const body = document.body.cloneNode(true);
  for (const x of body.querySelectorAll('script, noscript')) x.remove();
  for (const q of body.querySelectorAll('[data-quiet]')) {
    // The note with Undo, what's said aloud and a sheet on its way out come and go; everything else keeps its place.
    if (q.parentElement === body && !/^r-/.test(q.id)) q.remove(); else q.replaceChildren();
  }
  for (const x of body.querySelectorAll('*')) for (const a of ['class', 'style', 'inert']) x.removeAttribute(a);
  return body.innerHTML.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim();
});
/* And the only words in it: the skip link's, and the foot's where there is one. */
export const onlyFoot = (html) => /^Skip to your ballot( Covers \d+ cities where Kevin HG’s friends live\. How this guide works · Report a problem · Request a city · Support)?$/
  .test(html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/ ([.’])/g, '$1').trim());
/* Its stand-in, for a page opened as vote.kevinhg.com: how it was loaded and what the page told it. */
export const OWN = `(() => {
  const d = document.currentScript.dataset;
  window.__own = { app: d.app, private: d.private, told: [] };
  window.beads = (kind, name) => { window.__own.told.push([kind, name].join(': ')); };
})();`;
export const told = async (page) => {
  await page.waitForFunction(() => !!window.__own, null, { timeout: 15000 }).catch(() => {});
  return page.evaluate(() => (window.__own ? window.__own.told.join(' > ') : 'not loaded'));
};
