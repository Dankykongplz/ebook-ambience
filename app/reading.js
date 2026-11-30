// Where is the reader on the page?
//
// An ebook page has no scroll position, so the reader's place is estimated:
// a reading cursor starts at the top of the page when it appears and moves
// forward at the reader's pace (words per minute, learned from how long they
// spend on each page). A tap on a paragraph moves the cursor there.
//
// Scene boundaries and sound cues are anchored to phrases in the text. When
// the book's HTML loads, each anchor becomes a marker element in the page, so
// "has the cursor passed this cue?" is a word count from the top of the page
// to the marker.

const wordCount = (s) => (s.match(/\S+/g) || []).length;

// Find `phrase` inside paragraph `p`; return {node, offset} of its first character.
function findPhrase(p, phrase) {
  const walker = p.ownerDocument.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.data.indexOf(phrase);
    if (i >= 0) return { node: n, offset: i, whole: n.data.length >= i + phrase.length };
  }
  return null;
}

// Insert scene markers and cue spans into a chapter's document. Runs once per
// chapter as epub.js loads it, before pagination.
export function decorate(doc, scenesDoc) {
  const put = (paraId, phrase, makeEl) => {
    const p = doc.querySelector(`p[data-pid="${paraId}"]`);
    if (!p) return null;
    const hit = phrase && findPhrase(p, phrase);
    const el = makeEl();
    if (!hit) { p.insertBefore(el, p.firstChild); return el; }
    const range = doc.createRange();
    range.setStart(hit.node, hit.offset);
    if (el.dataset.wrap !== undefined && hit.whole) {
      range.setEnd(hit.node, hit.offset + phrase.length);
      range.surroundContents(el); // wrap the phrase so it can be tapped
    } else {
      range.insertNode(el);
    }
    return el;
  };
  scenesDoc.scenes.forEach((s) => put(s.start, s.phrase, () => {
    const el = doc.createElement('span'); el.className = 'scene-mark'; el.dataset.scene = s.id; return el;
  }));
  (scenesDoc.cues || []).forEach((c, i) => put(c.at, c.phrase, () => {
    const el = doc.createElement('span'); el.className = 'cue'; el.dataset.cue = String(i); el.dataset.wrap = '';
    el.title = `Sound: ${c.sound} (tap to play)`; return el;
  }));
  (scenesDoc.voices || []).forEach((v, i) => put(v.at, v.phrase, () => {
    const el = doc.createElement('span'); el.className = 'voice'; el.dataset.voice = String(i); el.dataset.wrap = '';
    el.title = 'Spoken aloud (tap to hear)'; return el;
  }));
  const style = doc.createElement('style');
  style.textContent = `
    body.show-cues .cue { text-decoration: underline dotted rgba(47,93,98,.55); text-underline-offset: 3px; cursor: pointer; }
    body.show-cues .voice { text-decoration: underline dotted rgba(122,72,140,.6); text-underline-offset: 3px; cursor: pointer; }
    body.show-pos p.reading { box-shadow: -10px 0 0 -6px rgba(47,93,98,.55); }
    p { transition: box-shadow .6s; }`;
  doc.head.appendChild(style);
}

// Describe the visible page: its word count and where each marker and
// paragraph sits on it, in words from the top of the page.
export function analyzePage(rendition, loc) {
  const chapter = (loc.start.index ?? 0) + 1; // matches the "c<n>" in paragraph ids
  const startR = rendition.getRange(loc.start.cfi);
  // A page with no text (a cover image, a blank page) has nothing to place.
  if (!startR) return { doc: null, markers: [], paragraphs: [], sceneAtStart: null, words: 0, chapter, posOf: () => 0 };
  const doc = startR.startContainer.ownerDocument;
  const endR = rendition.getRange(loc.end.cfi);
  const page = doc.createRange();
  page.setStart(startR.startContainer, startR.startOffset);
  if (endR && endR.startContainer.ownerDocument === doc) page.setEnd(endR.endContainer, endR.endOffset);
  else page.setEndAfter(doc.body.lastChild);

  const wordsTo = (node, offset) => {
    const r = doc.createRange();
    r.setStart(page.startContainer, page.startOffset);
    r.setEnd(node, offset);
    return wordCount(r.toString());
  };
  const before = (el) => {
    const r = doc.createRange(); r.selectNode(el);
    return r.compareBoundaryPoints(Range.START_TO_START, page) < 0;
  };
  const onPage = (el) => page.intersectsNode(el) && !before(el);
  const posOf = (el) => { const r = doc.createRange(); r.setStartBefore(el); return wordsTo(r.startContainer, r.startOffset); };

  const markers = [];
  let sceneAtStart = null;
  for (const el of doc.querySelectorAll('.scene-mark, .cue, .voice')) {
    if (el.classList.contains('scene-mark') && before(el)) sceneAtStart = el.dataset.scene;
    if (!onPage(el)) continue;
    markers.push(el.dataset.scene
      ? { kind: 'scene', id: el.dataset.scene, pos: posOf(el), el }
      : el.dataset.voice !== undefined
        ? { kind: 'voice', index: +el.dataset.voice, pos: posOf(el), el }
        : { kind: 'cue', index: +el.dataset.cue, pos: posOf(el), el });
  }
  const paragraphs = [...doc.querySelectorAll('p[data-pid]')]
    .filter((p) => page.intersectsNode(p))
    .map((p) => ({ id: p.dataset.pid, el: p, pos: before(p) ? 0 : posOf(p) }));

  return {
    doc, markers, paragraphs, sceneAtStart,
    words: wordCount(page.toString()),
    chapter,
    posOf,
  };
}

// Reading pace, learned from forward page turns.
export class Pace {
  constructor(wpm = 230) { this.wpm = wpm; this.fixed = false; }
  learn(words, seconds) {
    if (this.fixed || words < 40) return false;
    const expected = (words / this.wpm) * 60;
    if (seconds < expected * 0.35 || seconds > expected * 2.5) return false; // skimming or a break
    const sample = words / (seconds / 60);
    this.wpm = Math.round(Math.min(600, Math.max(100, this.wpm * 0.7 + sample * 0.3)));
    return true;
  }
}
