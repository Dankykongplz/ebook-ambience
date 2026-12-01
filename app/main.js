import { AmbienceEngine, BEDS } from './sound-engine.js';
import { parsePos } from './scenes.js';
import { decorate, analyzePage, Pace } from './reading.js';
import './score.js';
import './auto-tag-ui.js';
import { currentBook, assignParagraphIds, openFiles, closeUserBook } from './library.js';
import { setupWpmTest } from './wpm-test.js';
import { VoiceLayer } from './voices.js';

const $ = (id) => document.getElementById(id);
const STORE = 'ebook-ambience:';
const store = {
  get(k, d) { try { const v = localStorage.getItem(STORE + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(STORE + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const params = new URLSearchParams(location.search);
let waitingToStart = false; // set below: sound starts by itself on the first interaction

const engine = new AmbienceEngine();
window.ambience = engine; // handy in the console, and used by the browser test

const scenesDoc = currentBook.scenesDoc;
const scenes = scenesDoc.scenes;
const cues = scenesDoc.cues || [];
const sceneById = Object.fromEntries(scenes.map((s) => [s.id, s]));
const voices = new VoiceLayer(engine, scenesDoc.voices, { mode: params.get('voice') });
window.voices = voices; // used by the browser test

const book = ePub(currentBook.epub);
const cfiKey = currentBook.kind === 'builtin' ? 'cfi' : `cfi:${currentBook.key}`;
const rendition = book.renderTo('viewer', { width: '100%', height: '100%', spread: 'none', flow: 'paginated' });
// Text size: A− / A+ in the header (or - and + keys), remembered between visits.
const FONT_SIZES = [14, 16, 18, 20, 22, 24, 27, 30, 34];
let fontSize = +params.get('font') || store.get('fontSize', 18);
if (!FONT_SIZES.includes(fontSize)) fontSize = 18;
rendition.themes.override('font-size', `${fontSize}px`, true);
if (matchMedia('(prefers-color-scheme: dark)').matches) {
  rendition.themes.default({ body: { color: '#e9e3d8', background: '#24221f' } });
}
rendition.hooks.content.register((contents) => {
  assignParagraphIds(contents.document, contents.sectionIndex);
  decorate(contents.document, scenesDoc);
  applyDocClasses(contents.document);
});

// ---------- reading cursor ----------
let paused = false, pausedAt = 0; // the Pause button: everything stops until Resume
const pace = new Pace(+(params.get('wpm') || store.get('wpm', 230)));
pace.fixed = params.has('wpm') || store.get('wpmFixed', false);
const START_DELAY = 1.5; // seconds to take in a new page before reading starts

const reader = {
  page: null,        // analyzePage() result for the visible page
  shownAt: 0,        // when the cursor started on this page (ms)
  anchor: 0,         // cursor position (words) at shownAt
  delay: START_DELAY,
  fired: new Set(),  // markers already triggered on this page
  scene: null,       // scene the cursor is in
  pinned: null,      // null | 'page' (manual skip until next page turn) | 'hold'
  para: null,
};
window.reader = reader; // used by the browser test
reader.pace = pace;
window.rendition = rendition;

function cursorWords(now = performance.now()) {
  if (paused) now = Math.min(now, pausedAt); // the cursor stands still while paused
  const secs = Math.max(0, (now - reader.shownAt) / 1000 - reader.delay);
  return Math.min(reader.page?.words ?? 0, reader.anchor + (secs / 60) * pace.wpm);
}

function sceneBeforeChapter(ch) {
  let found = scenes[0];
  for (const s of scenes) if (parsePos(s.start)[0] < ch) found = s;
  return found;
}

// Other modules can follow along without touching this file:
//   window.addEventListener('reading:paragraph', (e) => e.detail.id)   // "c3-p19"
//   window.addEventListener('reading:scene', (e) => e.detail.scene)    // scene object now playing
const announce = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

function setScene(scene, source) {
  reader.scene = scene;
  if (reader.pinned && source !== 'manual') return;
  const changed = engine.scene?.id !== scene?.id;
  engine.setScene(scene);
  if (changed) announce('reading:scene', { scene, source });
  render();
}

// Fire every scene marker and cue the cursor has passed. With `silent`, cues
// are only marked as done (used when jumping forward with a tap).
function advance(silent = false) {
  const page = reader.page;
  if (!page || paused) return;
  const at = cursorWords();
  for (const m of page.markers) {
    if (m.pos > at || reader.fired.has(m.el)) continue;
    reader.fired.add(m.el);
    if (m.kind === 'scene') setScene(sceneById[m.id], 'auto');
    else if (silent) continue;
    else if (m.kind === 'voice') voices.say(m.index);
    else engine.playCue(cues[m.index].sound);
  }
  // paragraph under the cursor, for display
  let para = page.paragraphs[0];
  for (const p of page.paragraphs) if (p.pos <= at) para = p;
  if (para && para !== reader.para) {
    reader.para?.el.classList.remove('reading');
    para.el.classList.add('reading');
    reader.para = para;
    announce('reading:paragraph', { id: para.id, sceneId: (engine.scene || reader.scene)?.id });
    render();
  }
}
setInterval(advance, 200);

let relayout = false; // set while the page is only being re-laid out (size change), not turned
rendition.on('relocated', (loc) => {
  const wasRelayout = relayout;
  relayout = false;
  const prev = reader.page;
  const secsOnPage = (performance.now() - reader.shownAt) / 1000;
  const page = analyzePage(rendition, loc);
  if (!page) return;
  // Learn reading pace from a normal forward page turn.
  if (prev && !wasRelayout && reader.forward && !reader.testedPage && pace.learn(prev.words, secsOnPage)) store.set('wpm', pace.wpm);
  reader.forward = false;
  reader.testedPage = false;

  reader.page = page;
  reader.shownAt = performance.now();
  reader.anchor = 0;
  reader.delay = START_DELAY;
  reader.fired = new Set();
  if (reader.pinned === 'page') reader.pinned = null;
  reader.para?.el.classList.remove('reading');
  reader.para = null;
  // A re-layout keeps the scene that is playing; the reading cursor picks up from the page top.
  if (!wasRelayout) setScene(sceneById[page.sceneAtStart] || sceneBeforeChapter(page.chapter), 'auto');
  voices.prepareChapter(page.chapter);
  advance();

  store.set(cfiKey, loc.start.cfi);
  $('toc').value = loc.start.href;
  if (!wasRelayout) noteActivity(); // a size change is not the reader doing something
});

// Tap a paragraph to say "I'm here"; tap an underlined cue to hear it.
rendition.on('click', (e) => {
  noteActivity();
  const page = reader.page;
  if (!page || !e.target.closest) return;
  const cueEl = e.target.closest('.cue, .voice');
  const p = e.target.closest('p[data-pid]');
  if (!cueEl && !p) return;
  const target = cueEl || p;
  const pos = page.posOf(target);
  reader.anchor = pos;
  reader.shownAt = performance.now();
  reader.delay = 0;
  // Re-arm everything after the tap point; settle everything before it.
  for (const m of page.markers) if (m.pos > pos) reader.fired.delete(m.el);
  let scene = sceneById[page.sceneAtStart] || sceneBeforeChapter(page.chapter);
  for (const m of page.markers) if (m.kind === 'scene' && m.pos <= pos) scene = sceneById[m.id];
  if (reader.pinned === 'page') reader.pinned = null;
  setScene(scene, 'auto');
  if (cueEl) {
    reader.fired.add(cueEl);
    if (cueEl.dataset.voice !== undefined) voices.say(+cueEl.dataset.voice);
    else engine.playCue(cues[+cueEl.dataset.cue].sound);
  }
  advance(true);
});

// ---------- navigation ----------
book.loaded.navigation.then((nav) => {
  for (const item of nav.toc) {
    const o = document.createElement('option');
    o.value = item.href; o.textContent = item.label.trim();
    $('toc').appendChild(o);
  }
});
const next = () => { reader.forward = true; rendition.next(); };
$('toc').addEventListener('change', (e) => rendition.display(e.target.value));
$('prev').addEventListener('click', () => rendition.prev());
$('next').addEventListener('click', next);
const onKey = (e) => {
  if (e.key === 'ArrowLeft') rendition.prev();
  if (e.key === 'ArrowRight' || e.key === ' ') next();
  if ((e.key === 'p' || e.key === 'P') && !e.target?.closest?.('input, textarea, select')) togglePause();
  if ((e.key === '-' || e.key === '+' || e.key === '=') && !e.target?.closest?.('input, textarea, select')) setFontSize(e.key === '-' ? -1 : 1);
  noteActivity();
};
document.addEventListener('keyup', onKey);
rendition.on('keyup', onKey);

// Swipe left/right on the page to turn it (phones and tablets).
let swipe = null;
rendition.on('touchstart', (e) => {
  const t = e.changedTouches[0];
  swipe = { x: t.screenX, y: t.screenY, at: performance.now() };
});
rendition.on('touchend', (e) => {
  if (!swipe) return;
  const t = e.changedTouches[0];
  const dx = t.screenX - swipe.x, dy = t.screenY - swipe.y;
  const quick = performance.now() - swipe.at < 800;
  swipe = null;
  if (quick && Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) (dx < 0 ? next() : rendition.prev());
});

// epub.js only re-lays out the page on window resize. The page area also changes size when
// the header wraps, a notice appears or a phone's toolbar slides away, so watch it directly;
// otherwise the bottom lines of the page get cut off or run under the scene card.
let resizeTimer = null;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const v = $('viewer'), staged = rendition.manager?._stageSize;
    if (!staged || (Math.abs(staged.width - v.clientWidth) < 2 && Math.abs(staged.height - v.clientHeight) < 2)) return;
    relayout = true;
    rendition.resize(); // re-measures #viewer and re-displays the current spot
  }, 150);
}).observe($('viewer'));

function setFontSize(step) {
  const i = Math.max(0, Math.min(FONT_SIZES.length - 1, FONT_SIZES.indexOf(fontSize) + step));
  if (FONT_SIZES[i] === fontSize) return;
  fontSize = FONT_SIZES[i];
  store.set('fontSize', fontSize);
  const at = rendition.currentLocation()?.start?.cfi;
  rendition.themes.override('font-size', `${fontSize}px`, true);
  relayout = true; // same spot, new page breaks: keep the scene that is playing
  if (at) rendition.display(at);
  renderFontButtons();
}
function renderFontButtons() {
  $('fontDown').disabled = fontSize === FONT_SIZES[0];
  $('fontUp').disabled = fontSize === FONT_SIZES[FONT_SIZES.length - 1];
  $('fontDown').title = $('fontUp').title = `Text size ${fontSize}px (- and + keys)`;
}
$('fontDown').addEventListener('click', () => setFontSize(-1));
$('fontUp').addEventListener('click', () => setFontSize(1));
renderFontButtons();
window.setFontSize = setFontSize; // console and tests

// ---------- manual scene override ----------
function skipScene(delta) {
  const cur = engine.scene || reader.scene;
  const i = Math.max(0, Math.min(scenes.length - 1, scenes.indexOf(cur) + delta));
  if (reader.pinned !== 'hold') reader.pinned = 'page';
  setScene(scenes[i], 'manual');
}
$('scenePrev').addEventListener('click', () => skipScene(-1));
$('sceneNext').addEventListener('click', () => skipScene(1));
$('sceneHold').addEventListener('click', () => {
  if (reader.pinned === 'hold') { reader.pinned = null; setScene(reader.scene, 'auto'); }
  else reader.pinned = 'hold';
  render();
});

// ---------- pause when reading stops ----------
const urlIdle = params.get('idle'); // e.g. ?idle=3 for testing
let idleSeconds = urlIdle !== null ? +urlIdle : +store.get('idle', 180);
if ([...$('idle').options].some((o) => o.value === String(idleSeconds))) $('idle').value = String(idleSeconds);
let idleTimer = null;
function noteActivity() {
  if (paused) { render(); return; } // only Resume brings the sound back
  engine.setActive(true);
  clearTimeout(idleTimer);
  if (idleSeconds > 0) idleTimer = setTimeout(() => { engine.setActive(false); render(); }, idleSeconds * 1000);
  render();
}
for (const ev of ['pointerdown', 'wheel', 'touchstart']) document.addEventListener(ev, noteActivity, { passive: true });
rendition.on('touchstart', noteActivity);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) engine.setActive(false); else noteActivity();
});

// ---------- pause button ----------
// Pauses the ambience, score and spoken words together (they all follow engine.active),
// and freezes the reading cursor so no cues fire. Resume carries on from the same spot.
function togglePause() {
  if (!paused) {
    paused = true;
    pausedAt = performance.now();
    reader.testedPage = true; // time spent paused doesn't count toward learning reading speed
    clearTimeout(idleTimer);
    engine.setActive(false);
  } else {
    const now = performance.now();
    const words = cursorWords(now);
    const readSecs = Math.max(0, (pausedAt - reader.shownAt) / 1000);
    paused = false;
    reader.anchor = words;
    reader.delay = Math.max(0, reader.delay - readSecs); // a fresh page still gets its moment to settle
    reader.shownAt = now;
    reader.testedPage = true; // nor does the time before it on this page
    noteActivity();
  }
  render();
}
$('pause').addEventListener('click', togglePause);
window.togglePause = togglePause; // console and tests
$('idle').addEventListener('change', (e) => { idleSeconds = +e.target.value; store.set('idle', idleSeconds); noteActivity(); });

// ---------- controls ----------
const vol = store.get('volume', 0.7);
$('volume').value = vol; engine.setVolume(vol);
const announceVolume = (v) => window.dispatchEvent(new CustomEvent('ambience:volume', { detail: v })); // the score follows it
$('volume').addEventListener('input', (e) => { engine.setVolume(+e.target.value); store.set('volume', +e.target.value); announceVolume(+e.target.value); });

for (const key of ['loops', 'effects']) {
  const el = $(`${key}Volume`);
  el.value = store.get(`${key}Volume`, engine.mix[key]);
  engine.setMix({ [key]: +el.value });
  el.addEventListener('input', () => { engine.setMix({ [key]: +el.value }); store.set(`${key}Volume`, +el.value); });
}

$('sound').addEventListener('click', async () => {
  await engine.setEnabled(!engine.enabled);
  store.set('soundOn', engine.enabled); // remembered: someone who turns sound off keeps it off
  announceSound(engine.enabled, 0);
  noteActivity();
});

// Sound is on by default. Browsers only allow audio after the reader interacts
// with the page, so it starts on the first click, tap or key press anywhere
// (including inside the book) and fades in over a few seconds.
const AUTO_FADE = 6;
// Other modules can listen for this (the score does not start with it).
function announceSound(on, fadeSeconds) { window.dispatchEvent(new CustomEvent('ambience:sound', { detail: { on, fadeSeconds } })); }
waitingToStart = params.get('autosound') !== '0' && store.get('soundOn', true);
function autoStart(e) {
  if (!waitingToStart) return;
  waitingToStart = false;
  $('startHint').hidden = true;
  // A first click on the sound button itself is handled by its own click handler.
  if (e?.target?.closest?.('#sound') || engine.enabled) return;
  announceSound(true, AUTO_FADE); // in the same gesture, so the score's audio is allowed to start too
  engine.setEnabled(true, { fadeSeconds: AUTO_FADE }).then(noteActivity);
}
$('startHint').hidden = !waitingToStart;
for (const ev of ['pointerdown', 'keydown', 'touchend']) document.addEventListener(ev, autoStart, { capture: true });
rendition.on('click', autoStart);
rendition.on('keyup', autoStart);
rendition.on('touchstart', autoStart);

$('mood').checked = store.get('moodChord', false); // off by default: the score layer covers music
engine.setMoodEnabled($('mood').checked);
$('mood').addEventListener('change', (e) => { engine.setMoodEnabled(e.target.checked); store.set('moodChord', e.target.checked); });

$('recorded').checked = store.get('recorded', true);
engine.setUseRecorded($('recorded').checked);
$('recorded').addEventListener('change', (e) => { engine.setUseRecorded(e.target.checked); store.set('recorded', e.target.checked); });

// Spoken words: on by default, but the voice only downloads for books that have them.
$('voicesOn').checked = store.get('voicesOn', true);
$('voicesVolume').value = store.get('voicesVolume', voices.volume);
voices.setVolume(+$('voicesVolume').value);
voices.enabled = $('voicesOn').checked;
$('voicesOn').addEventListener('change', (e) => { voices.setEnabled(e.target.checked); store.set('voicesOn', e.target.checked); if (e.target.checked && reader.page) voices.prepareChapter(reader.page.chapter); });
$('voicesVolume').addEventListener('input', (e) => { voices.setVolume(+e.target.value); store.set('voicesVolume', +e.target.value); });
const renderVoices = () => { $('voicesInfo').textContent = voices.describe(); $('voicesRow').hidden = voices.state === 'none'; };
voices.onChange(renderVoices); renderVoices();

$('debug').checked = store.get('debug', true);
$('card').hidden = !$('debug').checked;
$('debug').addEventListener('change', (e) => { $('card').hidden = !e.target.checked; store.set('debug', e.target.checked); });

$('showCues').checked = store.get('showCues', true);
$('showPos').checked = store.get('showPos', true);
function applyDocClasses(doc) {
  doc.body.classList.toggle('show-cues', $('showCues').checked);
  doc.body.classList.toggle('show-pos', $('showPos').checked);
}
const applyAll = () => rendition.getContents().forEach((c) => applyDocClasses(c.document));
$('showCues').addEventListener('change', (e) => { store.set('showCues', e.target.checked); applyAll(); });
$('showPos').addEventListener('change', (e) => { store.set('showPos', e.target.checked); applyAll(); });

$('wpm').value = pace.wpm;
$('wpmAuto').checked = !pace.fixed;
$('wpm').addEventListener('change', (e) => {
  pace.wpm = Math.min(600, Math.max(100, +e.target.value || 230));
  store.set('wpm', pace.wpm);
});
$('wpmAuto').addEventListener('change', (e) => { pace.fixed = !e.target.checked; store.set('wpmFixed', pace.fixed); });

// Reading speed test. The reading cursor is frozen while it is open, then
// carries on from the same spot at the new speed.
const wpmTest = setupWpmTest({ pace, store, onApply: () => { $('wpm').value = pace.wpm; $('wpmAuto').checked = !pace.fixed; render(); } });
window.wpmTest = wpmTest; // used by the browser test
let frozenAt = null;
$('wpmTestBtn').addEventListener('click', () => {
  frozenAt = cursorWords();
  $('settings').hidden = true; $('settingsBtn').setAttribute('aria-expanded', 'false');
  wpmTest.open();
});
$('wpmTest').addEventListener('close', () => {
  if (frozenAt === null) return;
  reader.anchor = frozenAt; reader.shownAt = performance.now(); reader.delay = 0;
  reader.testedPage = true; // time on this page doesn't count toward learning
  frozenAt = null;
});

$('settingsBtn').addEventListener('click', () => {
  const open = $('settings').hidden;
  $('settings').hidden = !open;
  $('settingsBtn').setAttribute('aria-expanded', String(open));
});

// ---------- scene card ----------
// One meter per bed the current scene uses (there are too many beds to show them all).
let shownBeds = '';
function renderLayers(layers) {
  const names = BEDS.filter((n) => (layers[n] || 0) > 0);
  if (names.join() !== shownBeds) {
    shownBeds = names.join();
    $('layers').innerHTML = names.map((n) =>
      `<div class="layer" title="${n}"><div class="meter"><div class="fill" data-bed="${n}"></div></div>${n}</div>`).join('');
  }
  for (const el of document.querySelectorAll('.fill')) el.style.height = `${Math.round((layers[el.dataset.bed] || 0) * 100)}%`;
}

// Icon + a text label that phones hide. Only touch the DOM when it changes: render() runs on
// every pointerdown, and replacing the node under the pointer would swallow the click.
function setLabel(btn, icon, text) {
  const html = `${icon}<span class="lbl"> ${text}</span>`;
  if (btn.innerHTML !== html) btn.innerHTML = html;
}

function render() {
  const s = engine.scene || reader.scene;
  setLabel($('sound'), engine.enabled ? '🔊' : '🔇', engine.enabled ? 'Sound on' : 'Sound off');
  $('sound').classList.toggle('on', engine.enabled);
  $('sound').classList.toggle('off', !engine.enabled);
  $('sound').setAttribute('aria-pressed', String(engine.enabled));
  setLabel($('pause'), paused ? '▶' : '⏸', paused ? 'Resume' : 'Pause');
  $('pause').classList.toggle('on', paused);
  $('pause').setAttribute('aria-pressed', String(paused));
  $('sceneHold').classList.toggle('on', reader.pinned === 'hold');
  $('sceneHold').setAttribute('aria-pressed', String(reader.pinned === 'hold'));
  if (document.activeElement !== $('wpm')) $('wpm').value = pace.wpm;
  if (s) {
    $('sceneTitle').textContent = s.title + (reader.pinned ? (reader.pinned === 'hold' ? ' · held' : ' · picked by you') : '');
    $('sceneTags').innerHTML = [s.setting, s.timeOfDay, s.mood, `intensity ${Math.round(s.intensity * 100)}%`]
      .map((t) => `<span class="tag">${t}</span>`).join('');
    renderLayers(s.ambience?.layers || {});
  }
  let status;
  if (paused) status = 'Paused · press Resume to carry on';
  else if (!engine.enabled) status = waitingToStart ? 'Tap anywhere to start the sound' : 'Turn sound on to hear the scene';
  else if (!engine.active) status = 'Paused while you are away';
  else status = `Playing · reading ${reader.para?.id || '…'} · ${pace.wpm} wpm`;
  $('status').textContent = status;
  const rec = engine.recorded;
  const nRec = Object.keys(rec.beds).length + Object.keys(rec.oneshots).length;
  $('recordedInfo').textContent = !engine.ctx ? '' : nRec
    ? `(${nRec} loaded${engine.recordedFailed.length ? `, ${engine.recordedFailed.length} files failed` : ''})`
    : '(none loaded, using synthesized)';
}
engine.onChange(render);

// ---------- your own book ----------
book.loaded.metadata.then((m) => {
  const title = m?.title || currentBook.fileName || 'Book';
  $('bookTitle').textContent = title;
  document.title = `${title} · Ebook Ambience`;
});
$('openBook').addEventListener('click', () => $('bookFile').click());
$('bookFile').addEventListener('change', async (e) => {
  if (!e.target.files.length) return;
  try {
    await openFiles(e.target.files);
    reloadInto();
  } catch (err) {
    showNotice(err.message, true);
  }
  e.target.value = '';
});
$('builtinBook').hidden = currentBook.kind === 'builtin';
$('builtinBook').addEventListener('click', async () => { await closeUserBook(); reloadInto(); });
function reloadInto() { // reload, keeping test params like ?wpm= but not ?book=
  const url = new URL(location.href);
  url.searchParams.delete('book');
  location.href = url.href;
}
function showNotice(text, isError = false) {
  $('notice').textContent = text;
  $('notice').classList.toggle('error', isError);
  $('notice').hidden = !text;
}
if (currentBook.notices.length) showNotice(currentBook.notices.join(' '));
$('notice').addEventListener('click', () => { $('notice').hidden = true; });
window.currentBook = currentBook; // used by the browser test

book.ready.catch((err) => showNotice(`This EPUB couldn't be opened: ${err?.message || err}`, true));
rendition.display(store.get(cfiKey, undefined)).catch(() => rendition.display());
