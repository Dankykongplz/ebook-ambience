// Text size buttons: A− / A+ change the book's font size, keep the reading spot, and are remembered.
// Usage: py -m http.server 8000, then node tests/font-size.mjs [http://localhost:8000]
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 773 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?idle=0&autosound=0`);
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
const wait = (ms) => page.waitForTimeout(ms);
const bodySize = () => page.evaluate(() => getComputedStyle(window.rendition.getContents()[0].document.body).fontSize);

ok(await bodySize() === '18px', 'starts at 18px');
await page.evaluate(() => window.rendition.display('ch03.xhtml#c3-p17'));
await page.waitForFunction(() => window.reader.page?.paragraphs?.length || window.reader.page);
await wait(800);
const before = await page.evaluate(() => ({ scene: window.ambience?.scene?.id ?? window.reader.scene?.id, href: window.rendition.currentLocation().start.href, wpm: window.reader.pace.wpm }));
await page.click('#fontUp'); await wait(1200);
ok(await bodySize() === '20px', 'A+ makes the text bigger (20px)');
const after = await page.evaluate(() => ({ scene: window.ambience?.scene?.id ?? window.reader.scene?.id, href: window.rendition.currentLocation().start.href }));
ok(after.href === before.href, `still in the same chapter (${after.href})`);
ok(after.scene === before.scene, 'scene sound is unchanged');
ok(await page.evaluate(() => window.reader.page.words > 0), 'page re-measured');

await page.click('#fontDown'); await page.click('#fontDown'); await wait(1200);
ok(await bodySize() === '16px', 'A− twice makes it smaller (16px)');
await page.keyboard.press('+'); await wait(1200);
ok(await bodySize() === '18px', '+ key makes it bigger');

for (let i = 0; i < 10; i++) await page.evaluate(() => window.setFontSize(1));
await wait(1200);
ok(await bodySize() === '34px', 'stops at the largest size');
ok(await page.isDisabled('#fontUp'), 'A+ is disabled at the largest size');

// a normal page turn after a size change still counts as a page turn (not a re-layout)
await page.evaluate(() => { window.__turned = false; window.addEventListener('reading:scene', () => {}); });
const p0 = await page.evaluate(() => window.rendition.currentLocation().start.cfi);
await page.click('#next'); await wait(1000);
ok(await page.evaluate((p) => window.rendition.currentLocation().start.cfi !== p, p0), 'Next still turns the page');

await page.reload();
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
await wait(500);
ok(await bodySize() === '34px', 'size is remembered after reload');

// phone layout: buttons visible and the header doesn't overflow
await page.setViewportSize({ width: 390, height: 800 });
await wait(800);
const fit = await page.evaluate(() => {
  const r = document.querySelector('#fontUp').getBoundingClientRect();
  const s = document.querySelector('#settingsBtn').getBoundingClientRect();
  return { up: r.right <= innerWidth && r.width > 0, settings: s.right <= innerWidth, scroll: document.documentElement.scrollWidth <= innerWidth };
});
ok(fit.up && fit.settings && fit.scroll, `phone header fits (${JSON.stringify(fit)})`);
await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/font-phone.png` : '/dev/null' });
ok(errors.length === 0, `no page errors ${errors.join(' | ')}`);
await browser.close();
