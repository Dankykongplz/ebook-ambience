// Automatic sound tagging: read a book's paragraphs and pick scenes, phrase
// cues and score moods from keyword rules (autotag/rules.json), with no AI and
// nothing sent anywhere. The output is the same tag-file format that
// tools/tag_book.py writes, so the reader treats both the same way.
//
// It is rough on purpose: it hears "deck", "sail" and "spray" and decides the
// scene is at sea. tools/tag_book.py (Claude) reads the story properly and is
// the better choice for a book you care about; this one is instant and free.
//
// Everything about which words lead to which sounds lives in rules.json, so a
// new sound is a new entry there (see autotag/README.md), not a code change.
//
// autoTag() is plain JavaScript with no browser APIs, so it can run in Node
// for tests. readEpubParagraphs() needs the browser (JSZip + DOMParser).

export const RULES_URL = 'autotag/rules.json';
export const FORMAT = 'ebook-ambience-tags/1';

const WINDOW = 6;         // paragraphs looked at together when deciding a scene
const MIN_SCENE = 4;      // a scene lasts at least this many paragraphs (unless a chapter ends)
const MOOD_WINDOW = 4;
const MIN_MOOD = 3;

// ---------------------------------------------------------------- matching

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "whale*" matches whale, whales, whaling...; anything else is matched whole.
const wordSource = (w) => esc(w.toLowerCase()).replace(/\\\*$/, '[\\w’\'-]*').replace(/ /g, '\\s+');
function wordMatcher(words = []) {
  if (!words.length) return null;
  const alts = [...words].sort((a, b) => b.length - a.length).map(wordSource);
  return new RegExp(`(?<![\\w’'-])(?:${alts.join('|')})(?![\\w’'-])`, 'gi');
}
function count(re, text) {
  if (!re) return 0;
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text)) n++;
  return n;
}
function firstMatch(re, text) {
  if (!re) return null;
  re.lastIndex = 0;
  return re.exec(text);
}

function compile(rules) {
  const group = (g) => ({ ...g, re: wordMatcher(g.words), strongRe: wordMatcher(g.strong) });
  return {
    settings: (rules.settings || []).map(group),
    weather: (rules.weather || []).map(group),
    tod: Object.entries(rules.timeOfDay || {}).map(([id, words]) => ({ id, re: wordMatcher(words) })),
    moods: Object.entries(rules.moods || {}).map(([id, words]) => ({ id, re: wordMatcher(words) })),
    cues: (rules.cues || []).map((c) => ({
      sound: c.sound,
      re: new RegExp(`(?<![\\w’'-])(?:${c.patterns.join('|')})(?![\\w’'-])`, 'i'),
    })),
  };
}

// ---------------------------------------------------------------- sounds

// Map the rules' sound names onto what the sound engine really has. A missing
// bed shares its level out to its fallbacks; a missing one-shot is renamed to
// its fallback or dropped. With no `available` list, every name is kept.
function resolveSounds(rules, available) {
  const fb = rules.fallbacks || {};
  const bedOk = (n) => !available || available.beds.includes(n);
  const shotOk = (n) => !available || available.oneshots.includes(n);
  const layers = (src = {}) => {
    const out = {};
    const add = (n, v, depth = 0) => {
      if (!(v > 0)) return;
      if (bedOk(n)) { out[n] = Math.min(1, Math.max(out[n] || 0, v)); return; }
      if (depth > 3) return;
      for (const [alt, k] of Object.entries(fb.beds?.[n] || {})) add(alt, v * k, depth + 1);
    };
    for (const [n, v] of Object.entries(src)) add(n, v);
    for (const n of Object.keys(out)) out[n] = Math.round(out[n] * 100) / 100;
    return out;
  };
  const shot = (n, depth = 0) => {
    if (shotOk(n)) return n;
    const alt = fb.oneshots?.[n];
    return alt && depth < 3 ? shot(alt, depth + 1) : null;
  };
  return { layers, shot };
}

// ---------------------------------------------------------------- tagging

const sum = (arr, from, to, key) => { let s = 0; for (let i = from; i < Math.min(to, arr.length); i++) s += arr[i][key] || 0; return s; };
const argmax = (obj) => { let best = null, v = 0; for (const [k, x] of Object.entries(obj)) if (x > v) { best = k; v = x; } return [best, v]; };

// A short phrase starting at a regex match that the reader can find in the
// paragraph (it searches for the first occurrence, so make it unique).
function phraseAt(text, index, minLen) {
  let end = index + minLen;
  while (end < text.length && /[\w’'-]/.test(text[end])) end++;
  let phrase = text.slice(index, end);
  // Extend word by word until this is the first place the phrase appears.
  while (text.indexOf(phrase) !== index && end < text.length) {
    const m = /^\s*\S+/.exec(text.slice(end));
    if (!m) break;
    end += m[0].length;
    phrase = text.slice(index, end);
  }
  return text.indexOf(phrase) === index ? phrase.trim() : null;
}

/**
 * Tag a book.
 * @param chapters [{ n, paras: [text, ...] }] in reading order; n is the
 *        1-based spine position, so paragraph i of it is "c<n>-p<i>".
 * @param rules    parsed autotag/rules.json
 * @param opts     { available: { beds: [...], oneshots: [...] }, book: {...} }
 * @returns        a tag file: { format, book, scenes, cues, score: { cues } }
 */
export function autoTag(chapters, rules, opts = {}) {
  const R = compile(rules);
  const sounds = resolveSounds(rules, opts.available);
  const defaultSetting = rules.default || { id: 'quiet', title: 'Quiet narration', layers: { room: 0.25 } };
  const byId = Object.fromEntries((rules.settings || []).map((s) => [s.id, s]));
  const weatherById = Object.fromEntries((rules.weather || []).map((w) => [w.id, w]));

  // 1. Score every paragraph.
  const paras = [];
  for (const ch of chapters) {
    ch.paras.forEach((raw, i) => {
      const text = (raw || '').replace(/\s+/g, ' ').trim();
      const p = { id: `c${ch.n}-p${i}`, ch: ch.n, text, words: (text.match(/\S+/g) || []).length, set: {}, wx: {}, tod: {}, mood: {} };
      if (text) {
        for (const s of R.settings) p.set[s.id] = count(s.re, text) + 2 * count(s.strongRe, text);
        for (const w of R.weather) p.wx[w.id] = count(w.re, text) + 2 * count(w.strongRe, text);
        for (const t of R.tod) p.tod[t.id] = count(t.re, text);
        for (const m of R.moods) p.mood[m.id] = count(m.re, text);
        p.excl = (text.match(/!/g) || []).length;
      }
      paras.push(p);
    });
  }

  // 2. Scenes: look a few paragraphs ahead and switch when another setting
  //    (or the weather) clearly takes over.
  const windowScores = (i, field, ids) => {
    const end = Math.min(paras.length, i + WINDOW);
    const out = {};
    for (const id of ids) {
      let s = 0;
      for (let j = i; j < end && paras[j].ch === paras[i].ch; j++) s += paras[j][field][id] || 0;
      out[id] = s;
    }
    return out;
  };
  const settingIds = R.settings.map((s) => s.id);
  const weatherIds = R.weather.map((w) => w.id);
  const starts = []; // { i, setting, weather: [...] }
  let cur = null, curWx = [], since = 0;
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    const newChapter = i === 0 || paras[i - 1].ch !== p.ch;
    if (!p.text && !newChapter) { since++; continue; }
    const sc = windowScores(i, 'set', settingIds);
    const [best, bestV] = argmax(sc);
    const wxScores = windowScores(i, 'wx', weatherIds);
    // Weather needs a few mentions close together (by words, so long
    // paragraphs don't win just by being long); once on, one mention keeps it.
    let winWords = 0;
    for (let j = i; j < Math.min(paras.length, i + WINDOW) && paras[j].ch === p.ch; j++) winWords += paras[j].words;
    const wx = weatherIds.filter((id) => (wxScores[id] >= 2 && wxScores[id] * 1000 >= 3 * winWords)
      || (curWx.includes(id) && wxScores[id] >= 1));
    let next = cur;
    if (newChapter) {
      if (best && bestV >= 2) next = best;
    } else if (since >= MIN_SCENE && best && best !== cur && bestV >= 3 && bestV >= 1.6 * (sc[cur] || 0) + 1) {
      next = best;
    }
    const wxChanged = since >= MIN_SCENE && wx.join() !== curWx.join();
    if (newChapter || next !== cur || wxChanged) {
      // Start the scene where its words first show up, not at the window's top.
      let at = i;
      if (!newChapter && next !== cur && next) {
        for (let j = i; j < Math.min(paras.length, i + WINDOW); j++) if (paras[j].set[next]) { at = j; break; }
      }
      cur = next; curWx = wx; since = 0;
      if (at !== i) { since = -(at - i); }
      const prev = starts[starts.length - 1];
      if (prev && prev.i === at) { prev.setting = cur; prev.weather = wx; } else starts.push({ i: at, setting: cur, weather: wx });
    }
    since++;
  }
  // Merge neighbours that ended up the same (e.g. a chapter that continues the last scene).
  const merged = [];
  for (const s of starts) {
    const prev = merged[merged.length - 1];
    if (prev && prev.setting === s.setting && prev.weather.join() === s.weather.join()) continue;
    merged.push(s);
  }

  // 3. Score moods per paragraph, smoothed.
  const moodIds = R.moods.map((m) => m.id);
  const moodCues = [];
  let curMood = null, moodSince = 0;
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    const newChapter = i === 0 || paras[i - 1].ch !== p.ch;
    if (!p.text && !newChapter) { moodSince++; continue; }
    const sc = {};
    for (const id of moodIds) {
      let s = 0;
      for (let j = i; j < Math.min(paras.length, i + MOOD_WINDOW) && paras[j].ch === p.ch; j++) s += (paras[j].mood[id] || 0) * (j === i ? 1.5 : 1);
      sc[id] = s;
    }
    const [best, bestV] = argmax(sc);
    const total = Object.values(sc).reduce((a, b) => a + b, 0);
    const want = best && bestV >= 2.5 && bestV >= 0.4 * total ? best : 'neutral';
    if (curMood === null || (want !== curMood && moodSince >= MIN_MOOD && (want !== 'neutral' || bestV < 1))) {
      const words = sum(paras, i, i + MOOD_WINDOW, 'words') || 1;
      const excl = sum(paras, i, i + MOOD_WINDOW, 'excl');
      const density = (bestV / words) * 100; // keyword hits per 100 words
      const intensity = want === 'neutral' ? 0.3 : Math.min(0.9, Math.max(0.25, 0.3 + density * 0.12 + excl * 0.04));
      moodCues.push({ i, start: p.id, mood: want, intensity: Math.round(intensity * 100) / 100, why: p.text.slice(0, 70) + (p.text.length > 70 ? '…' : '') });
      curMood = want; moodSince = 0;
    }
    moodSince++;
  }
  const moodAt = (i) => {
    let found = moodCues[0];
    for (const c of moodCues) if (c.i <= i) found = c; else break;
    return found;
  };

  // 4. Build scene objects.
  const counters = {};
  let lastTod = '–';
  const scenes = merged.map((s, k) => {
    const end = k + 1 < merged.length ? merged[k + 1].i : paras.length;
    const base = byId[s.setting] || defaultSetting;
    const layers = { ...(base.layers || {}) };
    const shots = [...(base.oneshots || [])];
    let intensity = 0.3;
    for (const id of s.weather) {
      const w = weatherById[id];
      for (const [n, v] of Object.entries(w.layers || {})) layers[n] = Math.min(1, Math.max(layers[n] || 0, v));
      shots.push(...(w.oneshots || []));
      intensity = Math.max(intensity, w.intensity || 0.45);
    }
    if (base.indoors) for (const n of ['wind', 'rain']) if (layers[n]) layers[n] = Math.round(layers[n] * 0.6 * 100) / 100;
    const oneshots = [];
    for (const o of shots) {
      const type = sounds.shot(o.type);
      if (!type) continue;
      const have = oneshots.find((x) => x.type === type);
      if (have) have.every = Math.min(have.every, o.every); else oneshots.push({ type, every: o.every });
    }
    const tod = {};
    for (let j = s.i; j < end; j++) for (const [t, v] of Object.entries(paras[j].tod)) tod[t] = (tod[t] || 0) + v;
    const [todBest, todV] = argmax(tod);
    if (todBest && todV >= 2) lastTod = todBest;
    else if (paras[s.i].ch !== paras[merged[k - 1]?.i]?.ch) lastTod = '–';
    const m = moodAt(s.i) || { mood: 'neutral', intensity: 0.3 };
    intensity = Math.max(intensity, m.intensity);
    counters[base.id] = (counters[base.id] || 0) + 1;
    const scene = {
      id: `${base.id}-${counters[base.id]}${s.weather.length ? '-' + s.weather.join('-') : ''}`,
      start: paras[s.i].id,
      title: [base.title, ...s.weather.map((w) => weatherById[w].title)].join(' · '),
      setting: base.title,
      timeOfDay: lastTod,
      mood: rules.moodToChord?.[m.mood] || 'calm',
      intensity: Math.round(intensity * 100) / 100,
      ambience: { layers: sounds.layers(layers), oneshots, reverb: base.reverb ?? 0.1 },
    };
    if (base.indoors !== undefined) scene.ambience.indoors = base.indoors;
    // Pin a scene that starts mid-chapter to its first telling word, so the
    // switch happens as the reader reaches it rather than at the paragraph top.
    const pre = R.settings.find((x) => x.id === s.setting);
    const hit = pre && (firstMatch(pre.strongRe, paras[s.i].text) || firstMatch(pre.re, paras[s.i].text));
    if (hit && hit.index > 0) {
      const ph = phraseAt(paras[s.i].text, hit.index, hit[0].length);
      if (ph) scene.phrase = ph;
    }
    return scene;
  });
  // Ids must be unique; the counter makes them so, but weather variants can collide.
  const seen = new Set();
  for (const s of scenes) { let id = s.id, n = 2; while (seen.has(id)) id = `${s.id}-${n++}`; s.id = id; seen.add(id); }

  // 5. Phrase cues: one-shot sounds the text describes happening.
  const cues = [];
  const spacing = rules.cueSpacing || { sameSound: 6, anySound: 2 };
  const lastAt = {};
  let lastAny = -Infinity;
  paras.forEach((p, i) => {
    if (!p.text || i - lastAny < spacing.anySound) return;
    let best = null;
    for (const c of R.cues) {
      const sound = sounds.shot(c.sound);
      if (!sound || i - (lastAt[sound] ?? -Infinity) < spacing.sameSound) continue;
      const m = c.re.exec(p.text);
      if (m && (!best || m.index < best.m.index)) best = { m, sound };
    }
    if (!best) return;
    const phrase = phraseAt(p.text, best.m.index, best.m[0].length);
    if (!phrase) return;
    cues.push({ at: p.id, phrase, sound: best.sound });
    lastAt[best.sound] = i; lastAny = i;
  });

  return {
    format: FORMAT,
    book: opts.book || {},
    generatedBy: `automatic keyword tagging (autotag/rules.json v${rules.version ?? 0})`,
    auto: { rulesVersion: rules.version ?? 0, taggedAt: new Date().toISOString() },
    positionKey: "c<n>-p<i>: n-th document in the EPUB's reading order (from 1), i-th <p> in it (from 0).",
    scenes: scenes.length ? scenes : [{
      id: defaultSetting.id, start: chapters[0] ? `c${chapters[0].n}-p0` : 'c1-p0', title: defaultSetting.title,
      setting: defaultSetting.title, timeOfDay: '–', mood: 'calm', intensity: 0.2,
      ambience: { layers: sounds.layers(defaultSetting.layers), oneshots: [], reverb: defaultSetting.reverb ?? 0.1 },
    }],
    cues,
    score: { cues: moodCues.map(({ i, ...c }) => c) },
  };
}

// ---------------------------------------------------------------- EPUB text (browser)

// Every <p> of every spine document, numbered exactly as the reader numbers
// them (library.js assignParagraphIds): c<spine position from 1>-p<i>.
export async function readEpubParagraphs(buf) {
  const zip = await JSZip.loadAsync(buf);
  const container = await zip.file('META-INF/container.xml').async('string');
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1];
  if (!opfPath) throw new Error('This EPUB has no package file.');
  const opf = new DOMParser().parseFromString(await zip.file(opfPath).async('string'), 'application/xml');
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const items = {};
  for (const it of opf.getElementsByTagNameNS('*', 'item')) items[it.getAttribute('id')] = it.getAttribute('href');
  const meta = (tag) => opf.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim() || '';
  const chapters = [];
  const refs = [...opf.getElementsByTagNameNS('*', 'itemref')];
  for (let k = 0; k < refs.length; k++) {
    const href = items[refs[k].getAttribute('idref')];
    const path = href && normalize(dir + decodeURIComponent(href));
    const file = path && zip.file(path);
    if (!file) { chapters.push({ n: k + 1, paras: [] }); continue; }
    const src = await file.async('string');
    let doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(src, 'text/html');
    chapters.push({ n: k + 1, paras: [...doc.getElementsByTagNameNS('*', 'p')].map((p) => p.textContent) });
  }
  return { chapters, title: meta('title'), author: meta('creator') };
}

function normalize(path) {
  const out = [];
  for (const part of path.split('/')) {
    if (part === '..') out.pop(); else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

// Which beds and one-shots the sound engine can play, given the
// sound-engine.js module. Uses its BEDS / ONESHOTS lists when it exports them;
// otherwise the engine's make<Name>() bed builders and its `oneshots` table.
export function engineSounds(mod) {
  if (Array.isArray(mod.BEDS) && Array.isArray(mod.ONESHOTS)) return { beds: [...mod.BEDS], oneshots: [...mod.ONESHOTS] };
  const Engine = mod.AmbienceEngine;
  const beds = Object.getOwnPropertyNames(Engine.prototype)
    .filter((n) => /^make[A-Z]/.test(n) && n !== 'makePad')
    .map((n) => n[4].toLowerCase() + n.slice(5));
  let oneshots = [];
  try { oneshots = Object.keys(new Engine().oneshots || {}); } catch { /* engine changed shape */ }
  return { beds, oneshots };
}
