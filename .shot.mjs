import { chromium } from 'playwright';
import { readFileSync, existsSync } from 'node:fs';
const [url, out, w, h, click] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: +w, height: +h } });
await p.route(/\/conclavehub\/[^?]+\.(js|css)(\?.*)?$/, (route) => {
  const path = new URL(route.request().url()).pathname.replace(/^.*\/conclavehub\//, '');
  const f = 'src/web/public/conclavehub/' + path.replace(/\.[0-9a-f]{8}\.css$/, '.css');
  if (!existsSync(f)) return route.continue();
  route.fulfill({ body: readFileSync(f), contentType: f.endsWith('.css') ? 'text/css' : 'text/javascript' });
});
await p.goto(url, { waitUntil: 'networkidle' }).catch(()=>{});
await p.waitForTimeout(2500);
if (click) { await p.locator(click).first().click({ timeout: 5000 }).catch(e=>console.log('noclick',e.message)); await p.waitForTimeout(1500); }
await p.screenshot({ path: out });
await b.close();
