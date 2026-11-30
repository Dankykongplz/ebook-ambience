// Score layer wiring. Self-contained: main.js only needs `import './score.js';`.
//
// - Gets mood cues keyed by paragraph id from library.js (book/score.json for
//   the built-in book, the .ambience.json tag file for your own).
// - Listens for the reader's `reading:paragraph` event ({ detail: { id } })
//   and hands the matching cue to the ScoreEngine.
// - Pauses when the reader goes idle, following window.ambience's idle state.
// - Adds its own controls: a Score button in the header and a score volume
//   slider in the settings panel. Settings are remembered in the browser.

import { ScoreEngine } from './score-engine.js';
import { currentBook } from './library.js';

const STORE = 'ebook-ambience:score:';
const store = {
  get(k, d) { try { const v = localStorage.getItem(STORE + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(STORE + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const parsePos = (id) => { const m = /^c(\d+)-p(\d+)$/.exec(id || ''); return m ? [+m[1], +m[2]] : null; };
const atOrBefore = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);

// The cue in effect at a paragraph: the last cue that starts at or before it.
export function cueAt(cues, paraId) {
  const pos = parsePos(paraId);
  if (!pos) return cues[0] || null;
  let found = null;
  for (const c of cues) {
    const s = parsePos(c.start);
    if (s && atOrBefore(s, pos) && (!found || atOrBefore(parsePos(found.start), s))) found = c;
  }
  return found || cues[0] || null;
}

const score = new ScoreEngine();
window.score = score; // console and tests

const cues = currentBook.scoreCues;
let lastPara = null;

export function setParagraph(id) {
  lastPara = id;
  score.para = id;
  score.setCue(cueAt(cues, id));
}

window.addEventListener('reading:paragraph', (e) => setParagraph(e.detail?.id));
// Pause when the reader goes idle: follow the ambience engine's idle state
// (it tracks page turns, taps and tab switches even while ambience is off).
// window.ambience is created after this module runs, so wait for it.
const follow = setInterval(() => {
  const amb = window.ambience;
  if (!amb?.onChange) return;
  clearInterval(follow);
  amb.onChange((st) => score.setActive(st.active !== false));
  score.setActive(amb.active !== false);
}, 300);
setTimeout(() => clearInterval(follow), 30000);

// ---------- controls ----------
const controls = document.querySelector('.controls');
const btn = document.createElement('button');
btn.id = 'scoreBtn'; btn.className = 'sound off'; btn.title = 'Turn the mood music score on or off';
controls?.insertBefore(btn, document.getElementById('settingsBtn'));

const settings = document.getElementById('settings');
const row = document.createElement('label');
row.className = 'vol';
row.innerHTML = 'Score <input id="scoreVolume" type="range" min="0" max="1" step="0.01" aria-label="Score volume">';
(document.getElementById('mixer') || settings)?.append(row);
const vol = row.querySelector('input');
vol.value = store.get('volume', 0.7);
// The header slider is the overall volume; the score's own slider sits under it.
let overall = 0.7;
try { overall = JSON.parse(localStorage.getItem('ebook-ambience:volume')) ?? 0.7; } catch { /* private mode */ }
const applyScoreVolume = () => score.setVolume(+vol.value * overall);
applyScoreVolume();
vol.addEventListener('input', () => { applyScoreVolume(); store.set('volume', +vol.value); });
window.addEventListener('ambience:volume', (e) => { overall = e.detail; applyScoreVolume(); });

btn.addEventListener('click', async () => {
  await score.setEnabled(!score.enabled);
  store.set('on', score.enabled); // remembered: someone who turns the score off keeps it off
});

// The score is on by default: when the reader's sound comes on (by itself on
// the first interaction, or from the Sound button), the score comes on with it
// and fades in alongside, unless the reader has turned the score off before.
window.addEventListener('ambience:sound', (e) => {
  const { on, fadeSeconds = 0 } = e.detail || {};
  if (on && !score.enabled && store.get('on', true)) score.setEnabled(true, { fadeSeconds: Math.max(fadeSeconds, 2) });
});

function render() {
  const s = score.status();
  const html = `🎼<span class="lbl"> ${s.enabled ? 'Score on' : 'Score off'}</span>`;
  if (btn.innerHTML !== html) btn.innerHTML = html; // don't replace the node under the pointer mid-click
  btn.classList.toggle('on', s.enabled); btn.classList.toggle('off', !s.enabled);
  btn.setAttribute('aria-pressed', String(s.enabled));
  const card = document.getElementById('sceneTags');
  if (!card) return;
  let tag = document.getElementById('scoreTag');
  if (!tag) { tag = document.createElement('span'); tag.id = 'scoreTag'; tag.className = 'tag score-tag'; }
  if (!tag.isConnected) card.appendChild(tag); // the reader re-renders the tag list on page turns
  tag.textContent = s.mood ? `♪ ${s.mood} ${Math.round((s.intensity ?? 0) * 100)}%${s.pending ? ` → ${s.pending}` : ''}` : '♪ –';
}
score.onChange(render);
// The reader rewrites the scene tags on every page turn; put ours back.
const tags = document.getElementById('sceneTags');
if (tags) new MutationObserver(() => { if (!document.getElementById('scoreTag')) render(); }).observe(tags, { childList: true });
render();
if (lastPara === null) setParagraph(null);
