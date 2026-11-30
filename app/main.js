import { AmbienceEngine } from './sound-engine.js';
import { parsePos, sceneAt } from './scenes.js';

const $ = (id) => document.getElementById(id);
const BED_NAMES = ['wind', 'rain', 'waves', 'fire', 'crowd', 'room'];
const STORE = 'ebook-ambience:';
const store = {
  get(k, d) { try { const v = localStorage.getItem(STORE + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(STORE + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const engine = new AmbienceEngine();
window.ambience = engine; // handy in the console, and used by the browser test

const scenesDoc = await fetch('book/scenes.json').then((r) => r.json());
const scenes = scenesDoc.scenes;

const book = ePub('book/moby-dick.epub');
const rendition = book.renderTo('viewer', { width: '100%', height: '100%', spread: 'none', flow: 'paginated' });
rendition.themes.default({ body: { 'font-size': '18px !important' } });
if (matchMedia('(prefers-color-scheme: dark)').matches) {
  rendition.themes.default({ body: { color: '#e9e3d8', background: '#24221f' } });
}

// ---------- position -> scene ----------
// Map the first visible character of the page to its paragraph id (c3-p12).
function paragraphAt(cfi) {
  try {
    const range = rendition.getRange(cfi);
    if (!range) return null;
    let el = range.startContainer;
    if (el.nodeType !== 1) el = el.parentElement;
    let p = el.closest('p[id]') || el.ownerDocument.querySelector('p[id]');
    if (p && el.closest('p[id]')) {
      // If the page opens mid-paragraph (the tail of the previous page), the
      // reader is really on the next paragraph, so use that one.
      const head = el.ownerDocument.createRange();
      head.setStart(p, 0); head.setEnd(range.startContainer, range.startOffset);
      const next = p.nextElementSibling;
      if (head.toString().trim().length > 0 && next && next.matches('p[id]')) p = next;
    }
    return p ? p.id : null;
  } catch { return null; }
}

let current = { para: null, scene: null };
rendition.on('relocated', (loc) => {
  const para = paragraphAt(loc.start.cfi) || chapterStartFromHref(loc.start.href);
  const scene = sceneAt(scenes, para);
  current = { para, scene };
  engine.setScene(scene);
  store.set('cfi', loc.start.cfi);
  $('toc').value = loc.start.href;
  noteActivity();
  render();
});

function chapterStartFromHref(href) {
  const m = /ch(\d+)\.xhtml/.exec(href || '');
  return m ? `c${+m[1]}-p0` : 'c1-p0';
}

// ---------- navigation ----------
book.loaded.navigation.then((nav) => {
  for (const item of nav.toc) {
    const o = document.createElement('option');
    o.value = item.href; o.textContent = item.label.trim();
    $('toc').appendChild(o);
  }
});
$('toc').addEventListener('change', (e) => rendition.display(e.target.value));
$('prev').addEventListener('click', () => rendition.prev());
$('next').addEventListener('click', () => rendition.next());
const onKey = (e) => {
  if (e.key === 'ArrowLeft') rendition.prev();
  if (e.key === 'ArrowRight' || e.key === ' ') rendition.next();
  noteActivity();
};
document.addEventListener('keyup', onKey);
rendition.on('keyup', onKey);

// ---------- pause when reading stops ----------
const urlIdle = new URLSearchParams(location.search).get('idle'); // e.g. ?idle=3 for testing
let idleSeconds = urlIdle !== null ? +urlIdle : +store.get('idle', 180);
if ([...$('idle').options].some((o) => o.value === String(idleSeconds))) $('idle').value = String(idleSeconds);
let idleTimer = null;
function noteActivity() {
  engine.setActive(true);
  clearTimeout(idleTimer);
  if (idleSeconds > 0) idleTimer = setTimeout(() => { engine.setActive(false); render(); }, idleSeconds * 1000);
  render();
}
for (const ev of ['pointerdown', 'wheel', 'touchstart']) document.addEventListener(ev, noteActivity, { passive: true });
rendition.on('click', noteActivity);
rendition.on('touchstart', noteActivity);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) engine.setActive(false); else noteActivity();
});
$('idle').addEventListener('change', (e) => { idleSeconds = +e.target.value; store.set('idle', idleSeconds); noteActivity(); });

// ---------- controls ----------
const vol = store.get('volume', 0.7);
$('volume').value = vol; engine.setVolume(vol);
$('volume').addEventListener('input', (e) => { engine.setVolume(+e.target.value); store.set('volume', +e.target.value); });

$('sound').addEventListener('click', async () => {
  await engine.setEnabled(!engine.enabled);
  noteActivity();
});

$('mood').checked = store.get('mood', true);
engine.setMoodEnabled($('mood').checked);
$('mood').addEventListener('change', (e) => { engine.setMoodEnabled(e.target.checked); store.set('mood', e.target.checked); });

$('debug').checked = store.get('debug', true);
$('card').hidden = !$('debug').checked;
$('debug').addEventListener('change', (e) => { $('card').hidden = !e.target.checked; store.set('debug', e.target.checked); });

$('settingsBtn').addEventListener('click', () => {
  const open = $('settings').hidden;
  $('settings').hidden = !open;
  $('settingsBtn').setAttribute('aria-expanded', String(open));
});

// ---------- scene card ----------
$('layers').innerHTML = BED_NAMES.map((n) =>
  `<div class="layer" title="${n}"><div class="meter"><div class="fill" data-bed="${n}"></div></div>${n}</div>`).join('');

function render() {
  const s = current.scene;
  const st = engine.status();
  $('sound').textContent = engine.enabled ? '🔊 Sound on' : '🔇 Sound off';
  $('sound').classList.toggle('on', engine.enabled);
  $('sound').classList.toggle('off', !engine.enabled);
  $('sound').setAttribute('aria-pressed', String(engine.enabled));
  if (s) {
    $('sceneTitle').textContent = s.title;
    $('sceneTags').innerHTML = [s.setting, s.timeOfDay, s.mood, `intensity ${Math.round(s.intensity * 100)}%`]
      .map((t) => `<span class="tag">${t}</span>`).join('');
    const layers = s.ambience?.layers || {};
    for (const el of document.querySelectorAll('.fill')) el.style.height = `${Math.round((layers[el.dataset.bed] || 0) * 100)}%`;
  }
  let status;
  if (!engine.enabled) status = 'Turn sound on to hear the scene';
  else if (!engine.active) status = 'Paused while you are away';
  else status = `Playing · at ${current.para || '…'}`;
  $('status').textContent = status;
}
engine.onChange(render);

rendition.display(store.get('cfi', undefined));
