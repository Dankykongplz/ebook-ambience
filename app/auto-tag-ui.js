// Settings row for automatic tagging. Self-wiring: main.js only needs
// `import './auto-tag-ui.js';`.
//
// - Says where the open book's sounds come from (hand-made, a tag file, or
//   picked automatically).
// - "Auto-tag this book" replaces the open book's tags with automatic ones.
// - "Save tags" downloads them as a .ambience.json file, to keep, edit, or
//   open again later together with the book.
// - On the Moby-Dick sample, "Try automatic tags" switches to the tagger's
//   output so it can be compared with the hand-made tags.

import { currentBook, retagCurrent } from './library.js';

const settings = document.getElementById('settings');
const row = document.createElement('div');
row.className = 'autotag';
row.id = 'autotagRow';
settings?.appendChild(row);

const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
const scenesDoc = currentBook.scenesDoc;
const counts = `${n(scenesDoc.scenes.length, 'scene')}, ${n((scenesDoc.cues || []).length, 'cue')}`;
let source;
if (currentBook.kind === 'builtin') source = currentBook.autoTagged ? `automatic tags (${counts})` : `hand-made tags (${counts})`;
else if (!currentBook.tagged) source = 'none yet';
else if (currentBook.autoTagged) source = `picked automatically (${counts})`;
else source = `from ${currentBook.fileName ? 'your tag file' : 'a tag file'} (${counts})`;

row.innerHTML = `<span>Book sounds: <span id="autotagSource" class="hint">${source}</span></span>`;

function button(id, text, title, onClick) {
  const b = document.createElement('button');
  b.id = id; b.textContent = text; b.title = title;
  b.addEventListener('click', onClick);
  row.appendChild(b);
  return b;
}
function reload(mutate) {
  const url = new URL(location.href);
  mutate?.(url.searchParams);
  location.href = url.href;
}

if (currentBook.kind === 'user') {
  button('autotag', currentBook.autoTagged ? 'Auto-tag again' : 'Auto-tag this book',
    'Pick scenes and sounds for this book from its words. Replaces its current tags.',
    async (e) => {
      e.target.disabled = true; e.target.textContent = 'Tagging…';
      try { await retagCurrent(); reload(); } catch (err) {
        e.target.disabled = false; e.target.textContent = 'Auto-tag this book';
        const notice = document.getElementById('notice');
        notice.textContent = `Auto-tagging failed: ${err.message}`; notice.classList.add('error'); notice.hidden = false;
      }
    });
} else {
  button('autotagCompare', currentBook.autoTagged ? 'Back to hand-made tags' : 'Try automatic tags',
    'Compare the automatic tagger with the hand-made Moby-Dick tags',
    () => reload((p) => (currentBook.autoTagged ? p.delete('tags') : p.set('tags', 'auto'))));
}

if (currentBook.sidecar) {
  button('autotagSave', 'Save tags', 'Download these tags as a .ambience.json file', () => {
    const blob = new Blob([JSON.stringify(currentBook.sidecar, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const base = (currentBook.fileName || 'moby-dick.epub').replace(/\.epub$/i, '');
    a.download = `${base}.ambience.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
}
