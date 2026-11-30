// Runs the Kokoro text-to-speech model off the main thread, so turning pages
// stays smooth while a line is being spoken into audio.
//
// The model (about 90 MB) and its voice files come from Hugging Face the first
// time and are then kept in the browser's cache. Kokoro is Apache-2.0.
import { KokoroTTS } from './vendor/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null;
let queue = Promise.resolve(); // one line at a time

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'load') {
    queue = queue.then(async () => {
      if (tts) { self.postMessage({ type: 'ready' }); return; }
      try {
        let lastPct = -1;
        tts = await KokoroTTS.from_pretrained(MODEL, {
          dtype: 'q8',
          device: 'wasm',
          progress_callback: (p) => {
            if (p.status !== 'progress' || !p.total || !/onnx/.test(p.file || '')) return;
            const pct = Math.floor((p.loaded / p.total) * 100);
            if (pct !== lastPct) { lastPct = pct; self.postMessage({ type: 'progress', pct }); }
          },
        });
        self.postMessage({ type: 'ready' });
      } catch (err) {
        self.postMessage({ type: 'error', message: String(err?.message || err) });
      }
    });
  } else if (msg.type === 'say') {
    queue = queue.then(async () => {
      try {
        if (!tts) throw new Error('voice model not loaded');
        const out = await tts.generate(msg.text, { voice: msg.voice, speed: msg.speed });
        const samples = out.audio;
        self.postMessage({ type: 'audio', id: msg.id, samples, rate: out.sampling_rate }, [samples.buffer]);
      } catch (err) {
        self.postMessage({ type: 'audio', id: msg.id, error: String(err?.message || err) });
      }
    });
  }
};
