// Browser smoke test for the reader.
// Usage: py -m http.server 8000  (in another terminal), then
//        node tests/smoke.mjs [http://localhost:8000]
import { chromium } from 'playwright';
import { Pace } from '../app/reading.js';

const base = process.argv[2] || 'http://localhost:8000';
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };

// --- reading pace (pure logic) ---
const pace = new Pace(230);
ok(!pace.learn(300, 5), 'pace ignores a skimmed page');
ok(pace.learn(300, 60) && pace.wpm > 230, `pace learns from a normal page turn (now ${pace.wpm} wpm)`);

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function open(query) {
  // 773 high keeps the page area the size these checks were written for (633 px) now that the
  // scene card is a single fixed-height row on wide screens.
  const page = await browser.newPage({ viewport: { width: 1100, height: 773 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  // epub.js registers an unload handler inside its iframe; Chromium logs that as a policy violation. Harmless.
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed') && !m.text().includes('404')) errors.push(m.text()); });
  await page.goto(`${base}/?${query}`);
  await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
  return page;
}
const wait = (page, ms) => page.waitForTimeout(ms);
const scene = (page) => page.evaluate(() => window.ambience.scene?.id);

// --- phrase-level triggering ---
let page = await open('idle=0&wpm=100');
ok(await scene(page) === 'manhattan-waterfront', 'opens on the first scene');
await page.evaluate(() => { window.__paras = []; window.addEventListener('reading:paragraph', (e) => window.__paras.push(e.detail.id)); });
await page.click('#sound'); await wait(page, 2500);
const rms = await page.evaluate(() => window.ambience.level());
ok(rms > 0.005, `sound plays after turning on (rms ${rms.toFixed(4)})`);

// Open the page where the Grampus's crew arrives mid-page.
await page.evaluate(() => window.rendition.display('ch03.xhtml#c3-p17'));
await page.waitForFunction(() => window.reader.page?.markers.some((m) => m.id === 'grampus-crew'));
const marker = await page.evaluate(() => window.reader.page.markers.find((m) => m.id === 'grampus-crew').pos);
ok(marker > 0, `the Grampus scene starts ${marker} words down the page`);
await wait(page, 2500);
ok(await scene(page) === 'spouter-inn-entry', 'before the reader gets there, the old scene keeps playing');
await page.evaluate(() => { window.reader.pace.wpm = 30000; });
await page.waitForFunction(() => window.ambience.scene?.id === 'grampus-crew', null, { timeout: 5000 }).catch(() => {});
ok(await scene(page) === 'grampus-crew', 'scene switches when the reading cursor reaches the phrase');
const paras = await page.evaluate(() => window.__paras);
ok(paras.includes('c3-p18'), `reading:paragraph events follow the cursor (${paras.slice(-3).join(', ')})`);

// Tap an earlier paragraph: back to the earlier scene.
await page.evaluate(() => { window.reader.pace.wpm = 100; });
const frame = page.frameLocator('#viewer iframe');
await frame.locator('#c3-p17').click({ position: { x: 20, y: 5 } });
await wait(page, 400);
ok(await scene(page) === 'spouter-inn-entry', 'tapping an earlier paragraph moves the reading position back');

// Next page: the crew bursts in. Cues fire only when the cursor reaches them.
await page.click('#next'); await wait(page, 1500);
ok(await scene(page) === 'grampus-crew', 'next page starts in the Grampus scene');
const cueCount = await page.evaluate(() => window.reader.page.markers.filter((m) => m.kind === 'cue').length);
await page.evaluate(() => { window.ambience.cueHistory = []; });
await wait(page, 1000);
ok(cueCount >= 2 && (await page.evaluate(() => window.ambience.cueHistory.length)) === 0, `${cueCount} cues on the page wait for the reader`);
await page.evaluate(() => { window.reader.pace.wpm = 30000; });
await wait(page, 1500);
const fired = await page.evaluate(() => window.ambience.cueHistory);
ok(fired.join() === 'footsteps,door', `the cues fire in text order when reached (${fired.join(', ')})`);

// Tap an underlined cue to hear it again.
await page.evaluate(() => { window.reader.pace.wpm = 100; window.ambience.cueHistory = []; });
await frame.locator('.cue').first().click();
await wait(page, 300);
const tapped = await page.evaluate(() => window.ambience.cueHistory);
ok(tapped.join() === 'footsteps', `tapping an underlined cue plays it (${tapped.join(', ')})`);

// Manual override.
await page.click('#sceneNext');
ok(await scene(page) === 'waiting-for-harpooneer', 'next-scene button skips ahead');
await page.click('#sceneHold');
await page.click('#next'); await wait(page, 1500);
ok(await scene(page) === 'waiting-for-harpooneer', 'held scene survives a page turn');
await page.click('#sceneHold'); await wait(page, 300);
ok(await page.evaluate(() => window.reader.pinned) === null, 'releasing hold hands control back to the reading position');
await page.screenshot({ path: process.env.SCREENSHOT || 'tests/screenshot.png' });
await page.close();

// --- idle pause and on/off ---
page = await open('idle=4&wpm=230');
await page.click('#sound'); await wait(page, 1000);
await wait(page, 5500);
ok((await page.evaluate(() => window.ambience.active)) === false, 'sound pauses after the idle timeout');
await wait(page, 4500);
ok((await page.evaluate(() => window.ambience.ctx.state)) === 'suspended', 'audio is suspended while idle');
await page.click('#next'); await wait(page, 1500);
ok(await page.evaluate(() => window.ambience.active && window.ambience.ctx.state === 'running'), 'turning the page resumes sound');
await page.click('#sound'); await wait(page, 4000);
ok((await page.evaluate(() => window.ambience.level())) < 0.002, 'turning sound off silences output');

// --- recorded sounds, with synthesized fallback ---
page = await open('idle=0&wpm=230');
await page.click('#sound');
await page.evaluate(() => window.ambience.recordedReady);
const rec = await page.evaluate(() => window.ambience.status().recorded);
ok(['wind', 'crowd', 'waves', 'rain', 'fire', 'gull', 'bell', 'creak', 'footsteps', 'door', 'thunder'].every((n) => rec.includes(n)),
  `recorded sounds load from sounds/manifest.json (${rec.join(', ')})`);
await wait(page, 2500);
ok(await page.evaluate(() => window.ambience.beds.waves.recordedOn && window.ambience.level() > 0.005), 'the scene plays its recorded beds');
// Category sliders: background loops to zero silences the beds, and the setting is remembered.
await page.click('#settingsBtn');
await page.locator('#loopsVolume').fill('0');
await wait(page, 1500);
const quiet = await page.evaluate(() => window.ambience.level());
ok(quiet < 0.002, `the background loops slider silences the beds (rms ${quiet.toFixed(4)})`);
await page.reload();
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
ok(await page.evaluate(() => window.ambience.mix.loops === 0 && document.getElementById('loopsVolume').value === '0'), 'the loops volume is saved between visits');
await page.evaluate(() => localStorage.removeItem('ebook-ambience:loopsVolume'));
await page.close();

page = await browser.newPage();
page.on('pageerror', (e) => errors.push(String(e)));
// Both crowd files and one gull file arrive broken: crowd falls back to synthesized, gull keeps its other files.
await page.route(/sounds\/(crowd-.*|gull-263786)\.mp3$/, (r) => r.fulfill({ status: 200, contentType: 'audio/mpeg', body: 'not audio' }));
await page.goto(`${base}/?idle=0`);
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
await page.click('#sound');
await page.evaluate(() => window.ambience.recordedReady);
const fb = await page.evaluate(() => ({ rec: window.ambience.status().recorded, failed: window.ambience.recordedFailed, gulls: window.ambience.recorded.oneshots.gull?.buffers.length }));
ok(!fb.rec.includes('crowd') && fb.failed.length === 3 && fb.gulls === 3, `a file that fails to load falls back to the synthesized sound (failed: ${fb.failed.join(', ')})`);
ok(await page.evaluate(() => window.ambience.playCue('gull') && window.ambience.playCue('clink')), 'cues still play with some files missing');
await page.close();

// --- sound starts by itself on the first interaction, fading in ---
page = await open('idle=0');
ok(await page.evaluate(() => !window.ambience.enabled && !document.getElementById('startHint').hidden), 'before any interaction, sound waits and a hint says to tap');
await page.mouse.click(600, 300); // anywhere on the page
await wait(page, 1200);
const early = await page.evaluate(() => window.ambience.enabled && window.ambience.master.gain.value);
ok(await page.evaluate(() => !window.score.enabled), 'the score does not start with the sound');
await wait(page, 4000);
const later = await page.evaluate(() => window.ambience.master.gain.value);
ok(early > 0 && early < later * 0.6 && await page.evaluate(() => document.getElementById('startHint').hidden),
  `the first click starts sound with a fade-in (gain ${early.toFixed(2)} after 1 s, ${later.toFixed(2)} after 5 s)`);
await page.click('#sound'); await wait(page, 300); // turn it off: that choice is remembered
await page.reload();
await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
await page.mouse.click(600, 300); await wait(page, 800);
ok(await page.evaluate(() => !window.ambience.enabled && document.getElementById('startHint').hidden), 'someone who turned sound off keeps it off on the next visit');
await page.close();

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
