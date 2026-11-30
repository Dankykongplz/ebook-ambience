// Records short audio previews of chosen scenes (real time, via MediaRecorder)
// so the soundscapes can be heard without opening the reader.
// Usage: py -m http.server 8000, then
//        node tools/record_samples.mjs [baseUrl] [outDir] [seconds] [sceneId ...]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const [base = 'http://localhost:8000', outDir = 'samples', secs = '15', ...ids] = process.argv.slice(2);
const sceneIds = ids.length ? ids : ['manhattan-waterfront', 'grampus-crew', 'jonah-storm', 'fireside-friendship', 'schooner-moss'];
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.goto(`${base}/?idle=0`);
await page.waitForFunction(() => window.ambience && document.getElementById('sceneTitle').textContent !== 'Loading…');
await page.click('#sound');
await page.evaluate(() => window.ambience.recordedReady); // recorded sounds, if any, finish loading

for (const id of sceneIds) {
  const b64 = await page.evaluate(async ({ id, secs }) => {
    const engine = window.ambience;
    const scenes = (await (await fetch('book/scenes.json')).json()).scenes;
    engine.scene = null; // force a fresh apply
    engine.setScene(scenes.find((s) => s.id === id));
    await new Promise((r) => setTimeout(r, 6000)); // let the crossfade settle
    const dest = engine.ctx.createMediaStreamDestination();
    engine.master.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 96000 });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(); await new Promise((r) => setTimeout(r, secs * 1000)); rec.stop(); await done;
    engine.master.disconnect(dest);
    const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = ''; for (const x of buf) s += String.fromCharCode(x);
    return btoa(s);
  }, { id, secs: +secs });
  writeFileSync(`${outDir}/${id}.webm`, Buffer.from(b64, 'base64'));
  console.log(`recorded ${outDir}/${id}.webm`);
}
await browser.close();
