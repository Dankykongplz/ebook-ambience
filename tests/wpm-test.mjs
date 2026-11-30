// Browser test for the "Test my reading speed" dialog.
// Usage: node tests/wpm-test.mjs http://localhost:8000
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };

const browser = await chromium.launch();
const errors = [];
for (const [label, viewport] of [['laptop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 740 }]]) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?idle=0&autosound=0`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });

  await page.click('#settingsBtn');
  await page.click('#wpmTestBtn');
  ok(await page.isVisible('#wpmTestStart'), `${label}: the test opens from Settings`);
  await page.click('#wpmTestStart');
  if (label === 'phone') await page.screenshot({ path: 'tests/wpm-test-phone-reading.png' });
  const words = await page.evaluate(() => (document.getElementById('wpmTestText').textContent.match(/[A-Za-z0-9À-ɏ'’-]+/g) || []).length);
  ok(words > 180 && words < 300, `${label}: passage has ${words} words`);
  // Pretend the reader took 60 s: move the round's start time back.
  await page.evaluate(() => { const t = performance.now(); const real = performance.now.bind(performance); performance.now = () => real() + 60000; });
  ok(await page.locator('#wpmTestDone').isVisible() && await page.locator('#wpmTestDone').boundingBox().then((b) => b && b.y + b.height <= innerHeightOf(viewport)), `${label}: Done button is on screen`);
  await page.click('#wpmTestDone');
  // Pick the right answer (index 1 for every passage).
  await page.click('[data-choice="1"]');
  const shown = await page.textContent('#wpmTestResult');
  ok(Math.abs(parseInt(shown) - words) <= 3, `${label}: ${words} words in ~60 s reads as ${shown}`);
  if (label === 'laptop') {
    await page.click('#wpmTestAgain');
    await page.click('#wpmTestDone');
    await page.click('[data-choice="0"]');
    ok(await page.isVisible('#wpmTestNote'), 'a missed question is flagged and not counted');
    ok(parseInt(await page.textContent('#wpmTestResult')) === parseInt(shown), 'the missed round does not change the result');
  }
  await page.screenshot({ path: `tests/wpm-test-${label}.png` });
  await page.click('#wpmTestUse');
  const after = await page.evaluate(() => ({ wpm: window.reader.pace.wpm, stored: JSON.parse(localStorage.getItem('ebook-ambience:wpm')), open: document.getElementById('wpmTest').open, input: +document.getElementById('wpm').value }));
  ok(!after.open && after.wpm === parseInt(shown) && after.stored === after.wpm && after.input === after.wpm, `${label}: "Use" sets the reading speed (${after.wpm} wpm) and saves it`);
  await page.close();
}
function innerHeightOf(v) { return v.height; }
ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
process.exit(failed ? 1 : 0);
