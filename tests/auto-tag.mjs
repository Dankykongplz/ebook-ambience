// Automatic tagging: the tagger on Moby-Dick's text (compared with the
// hand-made tags), then in the browser on an EPUB opened without a tag file.
// Usage: py -m http.server 8000  (in another terminal), then
//        node tests/auto-tag.mjs [http://localhost:8000]
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { autoTag, engineSounds } from '../app/auto-tag.js';

const base = process.argv[2] || 'http://localhost:8000';
const root = new URL('../', import.meta.url).pathname;
const fx = `${root}tests/fixtures/`;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const read = (p) => JSON.parse(readFileSync(root + p, 'utf8'));

// ---------- the tagger on its own (Node) ----------
const rules = read('autotag/rules.json');
const paras = read('book/paragraphs.json');
const byCh = {};
for (const p of paras) { const [c, i] = p.id.slice(1).split('-p').map(Number); (byCh[c] ||= [])[i] = p.text; }
const chapters = Object.entries(byCh).map(([n, ps]) => ({ n: +n, paras: Array.from(ps, (t) => t || '') }));
const text = Object.fromEntries(paras.map((p) => [p.id, p.text.replace(/\s+/g, ' ')]));
const available = { beds: ['wind', 'rain', 'waves', 'fire', 'crowd', 'room'], oneshots: ['gull', 'bell', 'creak', 'footsteps', 'door', 'thunder', 'clink', 'gust'] };
const t0 = performance.now();
const tags = autoTag(chapters, rules, { available });
const ms = performance.now() - t0;
const hand = read('book/scenes.json');

console.log(`\nAutomatic tags for Moby-Dick ch. 1-13 (${Math.round(ms)} ms):`);
for (const s of tags.scenes) console.log(`  ${s.start.padEnd(7)} ${s.title.padEnd(28)} ${Object.entries(s.ambience.layers).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`  cues: ${tags.cues.map((c) => `${c.at} ${c.sound} "${c.phrase}"`).join('; ')}`);
console.log(`Hand-made: ${hand.scenes.length} scenes, ${hand.cues.length} cues.\n`);

ok(tags.format === 'ebook-ambience-tags/1' && tags.auto?.rulesVersion === rules.version, 'writes the same tag-file format as tools/tag_book.py, marked as automatic');
ok(tags.scenes.length >= 8 && tags.scenes.length <= 60, `finds a sensible number of scenes (${tags.scenes.length})`);
ok(new Set(tags.scenes.map((s) => s.id)).size === tags.scenes.length, 'scene ids are unique');
ok(tags.scenes.every((s) => text[s.start] !== undefined), 'every scene starts at a real paragraph');
ok(tags.scenes.every((s) => !s.phrase || text[s.start].includes(s.phrase)), 'every scene phrase is in its paragraph');
ok(tags.cues.length >= 3 && tags.cues.every((c) => text[c.at]?.includes(c.phrase)), `every cue phrase is in its paragraph (${tags.cues.length} cues)`);
const usedBeds = tags.scenes.flatMap((s) => Object.keys(s.ambience.layers));
const usedShots = [...tags.scenes.flatMap((s) => s.ambience.oneshots.map((o) => o.type)), ...tags.cues.map((c) => c.sound)];
ok(usedBeds.every((b) => available.beds.includes(b)) && usedShots.every((o) => available.oneshots.includes(o)), 'only uses sounds the engine has');
const sceneAt = (id) => { let f = null; const k = (x) => x.split(/[cp-]+/).filter(Boolean).map(Number); for (const s of tags.scenes) { const [a, b] = k(s.start), [c, d] = k(id); if (a < c || (a === c && b <= d)) f = s; } return f; };
ok(/sea/.test(sceneAt('c1-p6').id), `"the watery part of the world" opening is tagged at sea (${sceneAt('c1-p6').id})`);
ok(/tavern|indoors/.test(sceneAt('c3-p35').id), `the Spouter-Inn bar is indoors (${sceneAt('c3-p35').id})`);
ok(/storm/.test(sceneAt('c9-p20').id), `Jonah's storm has storm weather (${sceneAt('c9-p20').id})`);
ok(tags.cues.some((c) => c.sound === 'door' && c.at === 'c3-p19'), 'finds the door cue the hand-made tags have in c3-p19');
const moods = new Set(Object.keys(read('book/score.json').moods));
ok(tags.score.cues.length >= 5 && tags.score.cues.every((c) => moods.has(c.mood)), `score cues use the score's moods (${tags.score.cues.length} cues)`);

// Fallbacks: a sound the engine lacks is replaced, and the real one is used once it exists.
const car = { n: 1, paras: ['She got in the car and pulled out onto the highway.', 'The car hummed along the highway, the windshield streaked.', 'He was driving fast; the dashboard glowed. A horn honked behind them.', 'They drove on in the car for an hour.', 'The highway was empty.'] };
const lean = autoTag([car], rules, { available });
const full = autoTag([car], rules, { available: { beds: [...available.beds, 'car', 'city', 'birds'], oneshots: [...available.oneshots, 'carhorn'] } });
ok(/^car/.test(lean.scenes[0].id) && !('car' in lean.scenes[0].ambience.layers) && lean.scenes[0].ambience.layers.wind > 0, 'a car scene without a car sound falls back to wind');
ok(full.scenes[0].ambience.layers.car > 0 && full.cues.some((c) => c.sound === 'carhorn'), 'once car and carhorn sounds exist, the same rules use them');
const named = { beds: ['wind'], oneshots: ['door'] };
ok(JSON.stringify(engineSounds({ BEDS: named.beds, ONESHOTS: named.oneshots })) === JSON.stringify(named), "uses the engine's BEDS / ONESHOTS lists when it exports them");

// ---------- in the browser ----------
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed')) errors.push(m.text()); });
const ready = () => page.waitForFunction(() => window.reader?.page, null, { timeout: 20000 });

await page.goto(`${base}/?idle=0&wpm=100&autosound=0`); await ready();
const nav = page.waitForNavigation().catch(() => {});
await page.setInputFiles('#bookFile', `${fx}alice-test.epub`);
await nav; await ready();
const book = await page.evaluate(() => ({ auto: window.currentBook.autoTagged, scenes: window.currentBook.scenesDoc.scenes.map((s) => s.id), cues: window.currentBook.scenesDoc.cues.length }));
ok(book.auto && book.scenes.length >= 2, `an EPUB opened without a tag file is tagged automatically (${book.scenes.join(', ')}; ${book.cues} cues)`);
ok(/picked automatically/.test(await page.locator('#notice').textContent()), 'and the reader is told so');
ok(!book.scenes.includes('untagged'), 'instead of playing plain room tone');

await page.evaluate(() => window.rendition.display('Text/chapter 1.xhtml'));
await page.waitForFunction(() => window.reader.page?.chapter === 3);
const cueText = await page.evaluate(() => [...window.reader.page.doc.querySelectorAll('.cue')].map((c) => c.textContent));
ok(cueText.length > 0, `automatic cues are pinned to phrases in the page (${cueText.join(' | ')})`);
const sceneNow = await page.evaluate(() => window.ambience.scene?.id);
ok(!!sceneNow && sceneNow !== 'untagged', `a scene plays on the first chapter page (${sceneNow})`);

await page.click('#settingsBtn');
ok(/picked automatically/.test(await page.locator('#autotagSource').textContent()), 'settings say where the sounds came from');
const dl = page.waitForEvent('download');
await page.click('#autotagSave');
const file = await dl;
ok(file.suggestedFilename() === 'alice-test.ambience.json', `"Save tags" downloads a tag file (${file.suggestedFilename()})`);

await page.reload(); await ready();
ok(!(await page.locator('#notice').isVisible()), 'tags are kept: no re-tagging (or notice) on refresh');

// A real tag file replaces the automatic tags; "Auto-tag again" brings them back.
const nav2 = page.waitForNavigation().catch(() => {});
await page.setInputFiles('#bookFile', `${fx}alice-test.ambience.json`);
await nav2; await ready();
ok(await page.evaluate(() => !window.currentBook.autoTagged && window.currentBook.scenesDoc.scenes[0].id === 'riverbank'), 'opening a tag file replaces the automatic tags');
await page.click('#settingsBtn');
const nav3 = page.waitForNavigation();
await page.click('#autotag'); await nav3; await ready();
ok(await page.evaluate(() => window.currentBook.autoTagged), '"Auto-tag this book" replaces a tag file with automatic tags');

// The Moby-Dick sample can show the tagger's output for comparison.
await page.evaluate(() => indexedDB.deleteDatabase('ebook-ambience'));
await page.goto(`${base}/?idle=0&autosound=0&tags=auto`); await ready();
ok(await page.evaluate(() => window.currentBook.kind === 'builtin' && window.currentBook.autoTagged && window.currentBook.scenesDoc.scenes.length >= 8), '?tags=auto shows automatic tags on the Moby-Dick sample');

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
