// Browser test for "Open book": a third-party-style EPUB with its tag file,
// an untagged EPUB, a DRM-locked EPUB, and going back to the built-in sample.
// Usage: py -m http.server 8000  (in another terminal), then
//        py tests/tagger_mock.py   (writes the Alice tag file this test uses)
//        node tests/own-book.mjs [http://localhost:8000]
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const base = process.argv[2] || 'http://localhost:8000';
const fx = new URL('./fixtures/', import.meta.url).pathname;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) process.exitCode = 1; };
const tags = JSON.parse(readFileSync(`${fx}alice-test.ambience.json`, 'utf8'));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('unload is not allowed') && !m.text().includes('404')) errors.push(m.text()); });
const ready = () => page.waitForFunction(() => window.reader?.page, null, { timeout: 15000 });
const title = () => page.locator('#bookTitle').textContent();
const scene = () => page.evaluate(() => window.ambience.scene?.id);
const pick = async (...files) => {
  const nav = page.waitForNavigation().catch(() => {});
  await page.setInputFiles('#bookFile', files.map((f) => fx + f));
  await nav; await ready();
};

await page.goto(`${base}/?idle=0&wpm=100`); await ready();
ok((await title()).startsWith('Moby-Dick'), 'Moby-Dick is still the default book');

// --- open a book with its tag file ---
await pick('alice-test.epub', 'alice-test.ambience.json');
ok((await title()).startsWith('Alice'), `opening an EPUB switches the book (title: ${await title()})`);
ok(await page.evaluate(() => window.currentBook.kind === 'user' && window.currentBook.tagged), 'the tag file was loaded with it');
const tocCount = await page.locator('#toc option').count();
ok(tocCount === 3, `chapter menu comes from the book's own toc.ncx (${tocCount} chapters)`);

await page.evaluate(() => window.rendition.display('Text/chapter 1.xhtml'));
await page.waitForFunction(() => window.reader.page?.chapter === 3);
const pids = await page.evaluate(() => [...window.reader.page.doc.querySelectorAll('p[data-pid]')].map((p) => [p.dataset.pid, p.textContent.trim().slice(0, 30)]));
ok(pids[0][0] === 'c3-p0' && pids[0][1].startsWith('Alice was beginning'), 'paragraph ids match the tagger (c3-p0 is the first paragraph of chapter 1)');
ok(pids.find(([id]) => id === 'c3-p10')?.[1].startsWith('Alice was not a bit hurt'), 'a later id (c3-p10) points at the same paragraph the tagger saw');
const cueEl = await page.evaluate(() => window.reader.page.doc.querySelector('.cue')?.textContent);
ok(cueEl === 'Alice opened the door', `sound cue is pinned to its phrase ("${cueEl}")`);
ok(await scene() === 'riverbank', 'the first scene of the chapter plays');

await page.click('#sound');
await page.evaluate(() => { window.reader.pace.wpm = 30000; });
await page.waitForFunction(() => window.ambience.scene?.id === 'rabbit-hole', null, { timeout: 6000 }).catch(() => {});
ok(await scene() === 'rabbit-hole', 'reading on switches to the next tagged scene (falling down the rabbit-hole)');
const mood = await page.evaluate(() => window.score.para && window.score.status().mood);
ok(['wonder', 'playful', 'neutral'].includes(mood), `score follows the tag file's moods (${mood})`);

await page.reload(); await ready();
ok((await title()).startsWith('Alice'), 'the opened book is still there after a refresh');

// --- a DRM-locked book is refused, and the current book stays ---
await page.setInputFiles('#bookFile', `${fx}locked-test.epub`);
await page.waitForSelector('#notice:not([hidden])');
const notice = await page.locator('#notice').textContent();
ok(/DRM/.test(notice), `a DRM-locked EPUB is refused with a clear message ("${notice.slice(0, 60)}…")`);
ok((await title()).startsWith('Alice'), 'refusing it leaves the current book open');

// --- the same book without tags, then adding the tag file on its own ---
await pick('alice-test.epub');
ok(await page.evaluate(() => window.currentBook.autoTagged), 'a book without a tag file is tagged automatically (see tests/auto-tag.mjs)');
await pick('alice-test.ambience.json');
ok(await page.evaluate(() => window.currentBook.tagged), 'picking just the tag file adds it to the open book');

// --- a tag file for a different book, picked on its own, is refused ---
const other = JSON.parse(readFileSync(`${fx}alice-test.ambience.json`, 'utf8'));
other.book = { ...other.book, title: 'Some Other Book', sha256: '0'.repeat(64) };
await page.setInputFiles('#bookFile', { name: 'other.ambience.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(other)) });
await page.waitForSelector('#notice:not([hidden])');
const wrong = await page.locator('#notice').textContent();
ok(/Some Other Book/.test(wrong) && /\.epub/.test(wrong), `a tag file for another book is refused with its title ("${wrong.slice(0, 70)}…")`);
ok((await title()).startsWith('Alice'), 'refusing it leaves the current book open');

// --- back to the sample ---
await page.click('#settingsBtn');
const nav = page.waitForNavigation(); await page.click('#builtinBook'); await nav; await ready();
ok((await title()).startsWith('Moby-Dick'), '"Back to the Moby-Dick sample" returns to the built-in book');
ok(await scene() === 'manhattan-waterfront', 'with its own sounds');

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
