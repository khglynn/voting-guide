/* No run of ours is a visit. Both counts (src/stats.ts) ask for their script on the live site, Vercel's from the site
   itself and Kevin's from his own, and Vercel's on a preview too: here each gets an empty one, so a check run against
   either (BASE=...) never fetches the real one, and a 404 before Web Analytics is on can't read as an error. Hands back
   the addresses asked for. A check that wants a stand-in of its own adds it after this, and that one answers. */
export async function uncounted(ctx) {
  const asked = [];
  await ctx.route((u) => u.origin === 'https://gabby.kevinhg.com' || u.pathname.startsWith('/_vercel/insights/'), (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  });
  return asked;
}
