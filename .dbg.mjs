import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1366, height: 650 } });
await p.goto('http://127.0.0.1:3155/w/tryout/m/mt-mxbng24m-cdcd13', { waitUntil: 'networkidle' });
await p.waitForTimeout(1500);
console.log(await p.evaluate(() => { const out=[]; const g=document.querySelector('.gallery'); let el=g; while(el && el!==document.body){ out.push(el.tagName+'.'+el.className.toString().slice(0,40)+' h='+el.offsetHeight); el=el.parentElement;} const m=document.querySelector('.meeting'); const kids=[...m.querySelectorAll(':scope > *, .meet-main > *')].map(k=>k.tagName+'.'+k.className.toString().slice(0,40)+' h='+k.offsetHeight+' pad='+getComputedStyle(k).padding); return out.concat(['--'],kids); }));
await b.close();
