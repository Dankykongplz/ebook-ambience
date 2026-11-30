// Scene lookup. Paragraph ids look like "c3-p12" (chapter 3, paragraph 12).
// A scene starts at its `start` paragraph and lasts until the next scene starts.

export function parsePos(id) {
  const m = /^c(\d+)-p(\d+)$/.exec(id || '');
  return m ? [+m[1], +m[2]] : null;
}

const before = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);

export function sceneAt(scenes, paraId) {
  const pos = parsePos(paraId);
  if (!pos) return scenes[0] || null;
  let found = null;
  for (const s of scenes) {
    const start = parsePos(s.start);
    if (start && before(start, pos) && (!found || before(parsePos(found.start), start))) found = s;
  }
  return found || scenes[0] || null;
}
