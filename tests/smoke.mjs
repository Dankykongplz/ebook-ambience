// Browser smoke test: loads the reader, turns sound on, pages into new scenes,
// and checks that audio is produced, layers crossfade, and idle pause works.
// Usage: python3 -m http.server 8000  (in another terminal), then
//        node tests/smoke.mjs [http://localhost:8000]
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// epub.js registers an unload handler inside its iframe; Chromium logs that as a policy violation. Harmless.
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed')) errors.push(m.text()); });

const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const status = () => page.evaluate(() => window.ambience.status());
const level = () => page.evaluate(() => window.ambience.level());
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(`${base}/?idle=4`);
await page.waitForFunction(() => document.getElementById('sceneTitle').textContent !== 'Loading…', null, { timeout: 15000 });
ok((await status()).scene?.id === 'manhattan-waterfront', 'opens on the first scene');

await page.click('#sound');
await wait(3000);
const l1 = await level();
ok((await status()).state === 'running' && l1 > 0.005, `sound plays after turning on (rms ${l1.toFixed(4)})`);

// Jump to chapter 3 and page forward until the Grampus crew arrives.
await page.selectOption('#toc', 'ch03.xhtml');
await wait(1500);
ok((await status()).scene?.id === 'spouter-inn-entry', 'chapter 3 starts in the Spouter-Inn scene');
const seen = new Set();
for (let i = 0; i < 40 && (await status()).scene?.id !== 'grampus-crew'; i++) {
  await page.click('#next'); await wait(250); seen.add((await status()).scene?.id);
}
const s = await status();
ok(s.scene?.id === 'grampus-crew', `paging forward reaches the rowdy bar scene (saw ${[...seen].join(', ')})`);
ok(s.levels.crowd === 0.8 && s.levels.waves === 0, 'crowd bed raised and waves faded out');

// Pause when reading stops (idle is 4 s in this test).
await wait(6500);
const idle = await status();
ok(idle.active === false, 'sound pauses after the idle timeout');
await wait(4500);
ok((await status()).state === 'suspended', 'audio context is suspended while idle');
await page.click('#next'); await wait(1500);
ok((await status()).active === true && (await status()).state === 'running', 'turning the page resumes sound');

// Off toggle.
await page.click('#sound'); await wait(2500);
ok((await level()) < 0.002, 'turning sound off silences output');

await page.screenshot({ path: process.env.SCREENSHOT || 'tests/screenshot.png' });
ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
