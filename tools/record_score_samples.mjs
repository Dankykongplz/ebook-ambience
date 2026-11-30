// Records a short preview of each score mood (real time, via MediaRecorder).
// Usage: python3 -m http.server 8000, then
//        node tools/record_score_samples.mjs [baseUrl] [outDir] [seconds] [mood:intensity ...]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const [base = 'http://localhost:8000', outDir = 'samples/score', secs = '14', ...args] = process.argv.slice(2);
const takes = args.length ? args : ['neutral:0.35', 'ominous:0.75', 'tense:0.9', 'relief:0.6', 'warm:0.45', 'melancholy:0.6', 'wonder:0.7', 'playful:0.5'];
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.goto(`${base}/?idle=0`);
await page.waitForFunction(() => window.score && document.getElementById('scoreBtn'));
await page.click('#scoreBtn');

for (const take of takes) {
  const [mood, intensity] = take.split(':');
  const b64 = await page.evaluate(async ({ mood, intensity, secs }) => {
    const s = window.score;
    s.cue = { mood, intensity, start: 'sample' }; s.pending = null;
    s.startPiece(s.cue, 0.5);
    await new Promise((r) => setTimeout(r, 2500));
    const dest = s.ctx.createMediaStreamDestination();
    s.master.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 96000 });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(); await new Promise((r) => setTimeout(r, secs * 1000)); rec.stop(); await done;
    s.master.disconnect(dest);
    const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let str = ''; for (const x of buf) str += String.fromCharCode(x);
    return btoa(str);
  }, { mood, intensity: +intensity, secs: +secs });
  writeFileSync(`${outDir}/${mood}.webm`, Buffer.from(b64, 'base64'));
  console.log(`recorded ${outDir}/${mood}.webm`);
}
await browser.close();
