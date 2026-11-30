// Browser test for the score layer: turns the score on (ambience stays off),
// checks music plays, pages into the tomahawk scene and checks the mood
// crossfades to tense, then checks the score's own off switch.
// Usage: py -m http.server 8000, then node tests/score.mjs [http://localhost:8000]
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://localhost:8000';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed') && !m.text().includes('404')) errors.push(m.text()); });
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const st = () => page.evaluate(() => window.score.status());
const lvl = () => page.evaluate(() => window.score.level());
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(`${base}/?idle=0&autosound=0`); // the score alone; ambience would otherwise start on the first click
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.score && document.getElementById('sceneTitle').textContent !== 'Loading…', null, { timeout: 15000 });
ok((await st()).mood === 'melancholy', `opens on chapter 1 with a melancholy cue (got ${(await st()).mood})`);

await page.click('#scoreBtn');
await wait(3000);
ok((await st()).state === 'running' && (await lvl()) > 0.003, `score plays on its own, ambience off (rms ${(await lvl()).toFixed(4)})`);
ok(await page.evaluate(() => !window.ambience.enabled), 'ambience stays off when only the score is on');

await page.selectOption('#toc', 'ch03.xhtml');
await wait(2500);
const seen = [];
for (let i = 0; i < 60 && !/^c3-p6[0-4]$/.test((await st()).para || ''); i++) {
  await page.click('#next'); await wait(300); const s = await st(); if (seen.at(-1) !== s.mood + (s.pending ? '>' + s.pending : '')) seen.push(s.mood + (s.pending ? '>' + s.pending : ''));
}
await wait(4000);
const s = await st();
ok(s.mood === 'tense' && s.intensity >= 0.85, `paging to the tomahawk scene (${s.para}) crossfades to tense (${s.mood} ${s.intensity}); while flipping: ${seen.join(', ')}`);
ok(await page.evaluate(() => document.getElementById('scoreTag')?.textContent.includes('tense')), 'scene card shows the score mood');

await page.click('#scoreBtn'); await wait(4500); // let the fade and reverb tail finish
ok((await lvl()) < 0.002, 'score off silences it');
// Idle pause follows the reader (idle is 4 s here).
await page.goto(`${base}/?idle=4&autosound=0`);
await page.waitForFunction(() => window.score && document.getElementById('scoreBtn'), null, { timeout: 15000 });
await page.click('#scoreBtn'); await wait(7000);
ok((await st()).active === false, 'score pauses when the reader goes idle');
await page.click('#next'); await wait(1500);
ok((await st()).active === true && (await st()).state === 'running', 'turning the page resumes the score');
await page.click('#scoreBtn');

await page.screenshot({ path: process.env.SCREENSHOT || 'tests/score-screenshot.png' });
ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
