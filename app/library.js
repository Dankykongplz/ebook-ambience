// Which book is open: the built-in Moby-Dick sample, or an EPUB the reader
// picked with "Open book". A picked book (and its sound-tag file, if any) is
// kept in this browser's IndexedDB so it reopens after a refresh. Nothing is
// uploaded anywhere.
//
// Sound tags for a picked book come from a sidecar file written by
// tools/tag_book.py (`<book>.ambience.json`). It holds the same scenes, cues and
// score moods as book/scenes.json and book/score.json, keyed by paragraph ids
// that assignParagraphIds() below gives the book's paragraphs as they load.
//
// A book opened without a tag file is tagged automatically from its words
// (app/auto-tag.js, rules in autotag/rules.json). Those automatic tags are kept
// with the book and redone when the rules change; a real tag file replaces them.

import { autoTag, readEpubParagraphs, engineSounds, RULES_URL } from './auto-tag.js';
import * as soundEngine from './sound-engine.js';

const DB_NAME = 'ebook-ambience';
const OS = 'books';

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(OS);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(OS, mode);
    const req = fn(tx.objectStore(OS));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const idbGet = (k) => idb('readonly', (s) => s.get(k));
const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k));
const idbDel = (k) => idb('readwrite', (s) => s.delete(k));

// Played for a book that has no sound tags yet: quiet room tone, neutral score.
export const UNTAGGED_SCENE = {
  id: 'untagged',
  start: 'c1-p0',
  title: 'No sound tags for this book yet',
  setting: 'untagged',
  timeOfDay: '–',
  mood: 'calm',
  intensity: 0.2,
  ambience: { layers: { room: 0.35 }, oneshots: [], reverb: 0.1 },
};

// Every <p> in a chapter gets an id the sidecar can point at:
// "c3-p12" = 3rd document in the book's reading order, 12th paragraph (from 0).
// tools/tag_book.py numbers paragraphs with exactly the same rule.
export function assignParagraphIds(doc, sectionIndex) {
  doc.querySelectorAll('p').forEach((p, i) => { p.dataset.pid = `c${sectionIndex + 1}-p${i}`; });
}

async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Font obfuscation is fine (common in DRM-free books); anything else in
// encryption.xml means the text itself is locked.
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
async function checkEpub(buf) {
  let zip;
  try { zip = await JSZip.loadAsync(buf); } catch { throw new Error('That file is not a valid EPUB.'); }
  if (!zip.file('META-INF/container.xml')) throw new Error('That file is not a valid EPUB (no META-INF/container.xml).');
  const enc = zip.file('META-INF/encryption.xml');
  if (enc) {
    const xml = await enc.async('string');
    const algos = [...xml.matchAll(/EncryptionMethod[^>]*Algorithm="([^"]+)"/g)].map((m) => m[1]);
    if (algos.some((a) => !FONT_OBFUSCATION.includes(a))) {
      throw new Error('This EPUB is DRM-protected (its text is encrypted), so it can’t be opened. Only DRM-free EPUBs work.');
    }
  }
}

function parseSidecar(text, name) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error(`${name} is not valid JSON.`); }
  if (!Array.isArray(doc.scenes)) throw new Error(`${name} has no "scenes" list, so it isn't a sound-tag file.`);
  return doc;
}

// Handle the files picked in "Open book": an .epub, an .ambience.json, or both.
// Returns a message for the reader, then the caller reloads the page.
export async function openFiles(files) {
  const list = [...files];
  const epubFile = list.find((f) => /\.epub$/i.test(f.name));
  const jsonFile = list.find((f) => /\.json$/i.test(f.name));
  if (!epubFile && !jsonFile) throw new Error('Pick an .epub file (and optionally its .ambience.json tag file).');
  const sidecar = jsonFile ? parseSidecar(await jsonFile.text(), jsonFile.name) : null;

  if (epubFile) {
    const epub = await epubFile.arrayBuffer();
    await checkEpub(epub);
    const record = { name: epubFile.name, epub, sha: await sha256(epub), sidecar, sidecarName: jsonFile?.name || null };
    await idbPut('current', record);
    return record;
  }
  // Only a tag file: attach it to the book that's already open.
  const current = await idbGet('current').catch(() => null);
  if (!current) throw new Error('Open the book’s .epub first (you can pick it together with the tag file).');
  // A tag file made from a different book would silently reopen the old book with the wrong tags.
  if (sidecar.book?.sha256 && current.sha && sidecar.book.sha256 !== current.sha) {
    const which = sidecar.book.title ? `“${sidecar.book.title}”` : 'a different book';
    throw new Error(`${jsonFile.name} is the tag file for ${which}, not the book that’s open. Pick that book’s .epub together with the .json (Ctrl-click both).`);
  }
  current.sidecar = sidecar;
  current.sidecarName = jsonFile.name;
  await idbPut('current', current);
  return current;
}

export const closeUserBook = () => idbDel('current');

async function loadRules() {
  const res = await fetch(RULES_URL);
  if (!res.ok) throw new Error(`${RULES_URL}: HTTP ${res.status}`);
  return res.json();
}

// Tag an EPUB from its text. `buf` is the EPUB file; returns a tag file.
export async function autoTagEpub(buf, { name, sha } = {}) {
  const [rules, text] = await Promise.all([loadRules(), readEpubParagraphs(buf)]);
  return autoTag(text.chapters, rules, {
    available: engineSounds(soundEngine),
    book: { title: text.title, author: text.author, file: name, sha256: sha },
  });
}

// Throw away the current book's tags and tag it automatically again.
export async function retagCurrent() {
  const saved = await idbGet('current');
  if (!saved) throw new Error('Open a book first.');
  saved.sidecar = await autoTagEpub(saved.epub, { name: saved.name, sha: saved.sha });
  saved.sidecarName = null;
  await idbPut('current', saved);
}

// Automatic tags are redone when autotag/rules.json gets a new version, so new
// sounds and better rules reach books that are already open.
async function ensureTags(saved, notices) {
  const side = saved.sidecar;
  if (side && !side.auto) return;
  let rules;
  try { rules = await loadRules(); } catch { return; }
  if (side?.auto && side.auto.rulesVersion === rules.version) return;
  try {
    saved.sidecar = await autoTagEpub(saved.epub, { name: saved.name, sha: saved.sha });
    saved.sidecarName = null;
    await idbPut('current', saved).catch(() => {});
    const n = saved.sidecar;
    notices.push(`Sounds for this book were picked automatically from its words (${n.scenes.length} scenes, ${n.cues.length} sound cues). They're rough; for finer tags, run tools/tag_book.py and open the .ambience.json it writes.`);
  } catch (err) {
    console.warn('[auto-tag] could not tag this book', err);
  }
}

// ?book=<name> opens shelf/<name>.epub (and shelf/<name>.ambience.json if there)
// from the server, so a bookmarked link opens that book on any device.
// shelf/ is gitignored: it holds the reader's own books.
async function openFromShelf(name) {
  const saved = await idbGet('current').catch(() => null);
  if (saved?.name === `${name}.epub`) return; // already open: keep its tags and place
  const get = async (file) => {
    const res = await fetch(`shelf/${encodeURIComponent(file)}`);
    return res.ok ? new File([await res.blob()], file) : null;
  };
  const [epub, tags] = await Promise.all([get(`${name}.epub`), get(`${name}.ambience.json`)]);
  if (!epub) throw new Error(`shelf/${name}.epub is not on the server.`);
  await openFiles(tags ? [epub, tags] : [epub]);
}

async function load() {
  const params = new URLSearchParams(location.search);
  const shelfName = params.get('book');
  let shelfError = null;
  if (shelfName && shelfName !== 'builtin') {
    await openFromShelf(shelfName).catch((err) => { shelfError = err.message; });
  }
  const saved = params.get('book') === 'builtin' ? null : await idbGet('current').catch(() => null);
  if (saved) {
    const notices = shelfError ? [shelfError] : [];
    await ensureTags(saved, notices);
    const side = saved.sidecar;
    if (!side) {
      notices.push('This book has no sound tags yet, so only quiet room tone plays. Run tools/tag_book.py on it, then use “Open book” to add the .ambience.json file it writes.');
    } else if (side.book?.sha256 && side.book.sha256 !== saved.sha) {
      notices.push(`${saved.sidecarName} was made from a different copy of this book, so some sounds may be in the wrong place.`);
    }
    return {
      kind: 'user',
      key: saved.sha.slice(0, 16),
      fileName: saved.name,
      epub: saved.epub,
      scenesDoc: side ? { scenes: side.scenes.length ? side.scenes : [UNTAGGED_SCENE], cues: side.cues || [], voices: side.voices || [] } : { scenes: [UNTAGGED_SCENE], cues: [] },
      scoreCues: side?.score?.cues || [],
      tagged: !!side,
      autoTagged: !!side?.auto,
      sidecar: side,
      notices,
    };
  }
  if (params.get('tags') === 'auto') { // compare the automatic tagger with the hand-made Moby-Dick tags
    const buf = await fetch('book/moby-dick.epub').then((r) => r.arrayBuffer());
    const side = await autoTagEpub(buf, { name: 'moby-dick.epub' });
    return { kind: 'builtin', key: 'moby', epub: 'book/moby-dick.epub', scenesDoc: { scenes: side.scenes, cues: side.cues }, scoreCues: side.score.cues, tagged: true, autoTagged: true, sidecar: side, notices: ['Showing automatic tags for Moby-Dick instead of the hand-made ones.'] };
  }
  const [scenesDoc, score] = await Promise.all([
    fetch('book/scenes.json').then((r) => r.json()),
    fetch('book/score.json').then((r) => r.json()).catch(() => ({ cues: [] })),
  ]);
  return { kind: 'builtin', key: 'moby', epub: 'book/moby-dick.epub', scenesDoc, scoreCues: score.cues || [], tagged: true, autoTagged: false, notices: shelfError ? [shelfError] : [] };
}

export const currentBook = await load();
