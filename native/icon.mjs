/* The app's icon at the App Store's size, drawn from the site's own mark (public/favicon.svg) the way
   public/apple-touch-icon.png is: the ticked box on paper. Returns PNG bytes with no transparency. */
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PAPER = '#EFE9DA';
export default async function icon() {
  const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8').replace('<svg ', '<svg style="position:absolute;inset:12.5%;width:75%;height:75%" ');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, colorScheme: 'light' });
    await page.setContent(`<body style="margin:0;background:${PAPER}">${svg}`);
    return await page.screenshot({ type: 'png', omitBackground: false });
  } finally { await browser.close(); }
}
