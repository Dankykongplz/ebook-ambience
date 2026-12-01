// Pause button: stops all sound and the reading cursor; Resume carries on from the same spot.
// Usage: py -m http.server 8000, then node tests/pause.mjs [http://localhost:8000]
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 773 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`${base}/?idle=0&wpm=100&autosound=0`);
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
const wait = (ms) => page.waitForTimeout(ms);

await page.click('#sound'); await wait(2500);
ok(await page.evaluate(() => window.ambience.level()) > 0.005, 'sound plays before pausing');
ok((await page.textContent('#pause')).includes('Pause'), 'button says Pause');

await page.evaluate(() => window.rendition.display('ch03.xhtml#c3-p17'));
await page.waitForFunction(() => window.reader.page?.markers.some((m) => m.id === 'grampus-crew'));
await wait(500);
await page.click('#pause');
const at = await page.evaluate(() => ({ a: window.reader.anchor, w: window.reader.page.words }));
ok((await page.textContent('#pause')).includes('Resume'), 'button says Resume while paused');
ok((await page.textContent('#status')).startsWith('Paused'), 'status says paused');
await page.evaluate(() => { window.reader.pace.wpm = 30000; }); // would reach the next scene instantly if not paused
await wait(3000);
ok(await page.evaluate(() => window.ambience.scene?.id) !== 'grampus-crew', 'reading cursor is frozen while paused (no scene change)');
ok(await page.evaluate(() => window.ambience.level()) < 0.002, 'sound fades out when paused');
ok(await page.evaluate(() => window.score.active === false), 'score is told to pause too');
// Clicks and key presses elsewhere don't un-pause.
await page.mouse.click(550, 400); await page.keyboard.press('ArrowLeft'); await wait(500);
ok(await page.evaluate(() => window.ambience.active === false), 'tapping the page does not resume');

await page.keyboard.press('p'); await wait(2500);
ok((await page.textContent('#pause')).includes('Pause'), 'P key resumes');
ok(await page.evaluate(() => window.ambience.active === true) && await page.evaluate(() => window.ambience.level()) > 0.005, 'sound comes back after resume');
await page.keyboard.press('p'); await wait(300);
ok(await page.evaluate(() => window.ambience.active === false), 'P key pauses');
await page.click('#pause'); await wait(300);
ok(await page.evaluate(() => window.ambience.active === true), 'button resumes');
ok(errors.length === 0, `no page errors ${errors.join(' | ')}`);
await browser.close();
