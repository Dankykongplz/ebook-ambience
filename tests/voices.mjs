// Browser test for spoken words (app/voices.js).
// Usage: py -m http.server 8000  (in another terminal), then
//        node tests/voices.mjs [http://localhost:8000]
// Uses ?voice=test (a synthetic murmur) so it runs without downloading the AI voice.
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed') && !m.text().includes('404')) errors.push(m.text()); });
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`${base}/?${query}`);
  await page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
  return page;
}
const wait = (page, ms) => page.waitForTimeout(ms);
const played = (page) => page.evaluate(() => window.voices.played.map((p) => p.text));

let page = await open('book=builtin&idle=0&wpm=100&voice=test&autosound=0');
const frame = page.frameLocator('#viewer iframe');
await page.evaluate(() => window.rendition.display('ch01.xhtml'));
await page.waitForFunction(() => window.reader.page?.chapter === 1);
const first = await frame.locator('.voice').first().textContent();
ok(first === 'Call me Ishmael', `the line is underlined in the text ("${first}")`);
ok(await page.evaluate(() => window.reader.page.markers.some((m) => m.kind === 'voice')), 'the line is a reading marker');
await page.click('#sound'); await wait(page, 300);
await page.evaluate(() => { window.voices.played = []; window.reader.fired = new Set(); window.reader.shownAt = performance.now(); window.reader.anchor = 0; });
await wait(page, 3600); // cursor starts after 1.5 s; the line is two words down (heading)
ok((await played(page)).join() === 'Call me Ishmael', `it is spoken when the reader reaches it (${(await played(page)).join(', ')})`);
await wait(page, 300);
const rms = await page.evaluate(() => window.ambience.level());
ok(rms > 0.003, `the voice is audible through the mix (rms ${rms.toFixed(4)})`);

// Each effect builds and plays without errors.
const effects = await page.evaluate(async () => {
  const { EFFECTS } = await import('./app/voices.js');
  const names = Object.keys(EFFECTS);
  for (const effect of names) window.voices.playClip({ samples: new Float32Array(24000).map(() => Math.random() - 0.5), rate: 24000 }, { effect, text: 'x' });
  return names;
});
await wait(page, 500);
ok(effects.length >= 5, `all effects play (${effects.join(', ')})`);

// Tap a line on another page to hear it; the "say" field overrides the words.
await page.evaluate(() => { window.voices.played = []; window.reader.pace.wpm = 100; });
await page.evaluate(() => window.rendition.display('ch01.xhtml#c1-p14'));
await page.waitForFunction(() => window.reader.page?.markers.some((m) => m.kind === 'voice' && m.index === 1));
await frame.locator('.voice[data-voice="1"]').click();
await wait(page, 400);
ok((await played(page)).join() === 'phantom', `tapping an underlined line says it (${(await played(page)).join(', ')})`);

// Turning spoken words off silences them.
await page.click('#settingsBtn');
ok(await page.isVisible('#voicesRow'), 'Settings shows the Spoken words row for a book with lines');
await page.uncheck('#voicesOn');
await page.evaluate(() => { window.voices.played = []; });
await frame.locator('.voice[data-voice="1"]').click();
await wait(page, 400);
ok((await played(page)).length === 0, 'no voice when Spoken words is off');
await page.close();

// Without the test voice: the AI model can't download here (or anywhere offline),
// so the reader must fall back to the basic browser voice and keep working.
page = await open('book=builtin&idle=0&wpm=100&autosound=0');
await page.waitForFunction(() => ['basic', 'ready'].includes(window.voices.state), null, { timeout: 60000 }).catch(() => {});
const state = await page.evaluate(() => window.voices.state);
ok(['basic', 'ready'].includes(state), `the AI voice loads or falls back cleanly (state: ${state})`);
await page.close();

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
