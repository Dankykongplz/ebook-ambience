// Spoken words: a few words from the book, said aloud by an AI voice and run
// through an effect (a distant echo, a whisper at your ear, a voice through a
// wall...) when the reading cursor reaches them.
//
// Lines are listed under "voices" in the tag file:
//   { "at": "c4-p12", "phrase": "come back", "voice": "soft", "effect": "distant" }
// `phrase` is where it fires (and is underlined, like a sound cue); `say` is
// what is spoken if it differs from the phrase. All fields but at/phrase are
// optional. See VOICES and EFFECTS below for the names.
//
// The voice is Kokoro (Apache-2.0), running in the browser in a worker. The
// model downloads once (about 90 MB) and only for books that have voice lines.
// If it can't run, the browser's own speech is used instead, without effects.
// ?voice=test swaps in a synthetic murmur so tests run without the model.

// Friendly names for Kokoro voices. Any Kokoro voice id (af_heart, bm_george...) also works.
export const VOICES = {
  woman: 'af_heart',
  man: 'am_michael',
  soft: 'af_nicole',     // breathy, close-mic: good for whispers
  deep: 'am_fenrir',
  girl: 'af_sky',        // light, young-sounding
  'british-woman': 'bf_emma',
  'british-man': 'bm_george',
  old: 'bm_lewis',
};

// hp/lp: band of the voice (Hz). dry/wet: direct sound vs reverb. room: reverb
// length in seconds. echo: [delay s, feedback]. pitch: playback rate (lower is
// deeper and slower). pan: -1 left .. 1 right, 'drift' moves across.
export const EFFECTS = {
  distant: { hp: 250, lp: 1300, dry: 0.12, wet: 1.1, room: 2.5, predelay: 0.08, echo: [0.26, 0.35], pitch: 0.94, gain: 1.6 },
  whisper: { hp: 350, lp: 4500, dry: 0.9, wet: 0.4, room: 1.25, echo: [0.2, 0.25], pan: 'drift', pitch: 1, gain: 0.9 },
  echo:    { hp: 200, lp: 2200, dry: 0.55, wet: 0.6, room: 2, echo: [0.28, 0.45], pitch: 0.96, gain: 1.05 },
  wall:    { hp: 90, lp: 450, dry: 0.85, wet: 0.4, room: 1, echo: [0.16, 0.25], pitch: 0.97, gain: 1.7 },
  radio:   { hp: 600, lp: 2400, dry: 1.0, wet: 0.2, room: 1, echo: [0.22, 0.25], crunch: true, pitch: 1, gain: 0.75 },
  inside:  { hp: 120, lp: 3200, dry: 0.7, wet: 0.7, room: 2, echo: [0.22, 0.35], pitch: 0.9, gain: 0.95 }, // in your head
};
// Everything wet (echoes and reverb) passes this low-pass on the way out, so the tails stay soft and dark.
const WET_LP = 1600;
const DEFAULTS = { voice: 'soft', effect: 'distant', speed: 0.85 };

const kokoroId = (v) => VOICES[v] || (/^[a-z]{2}_[a-z]+$/.test(v || '') ? v : VOICES[DEFAULTS.voice]);
const lineOf = (v) => ({ ...DEFAULTS, ...v, text: (v.say || v.phrase || '').trim() });
const chapterOf = (at) => +(/^c(\d+)-/.exec(at || '')?.[1] ?? 0);

// A dark reverb tail: stereo noise with an exponential decay, softened as it fades.
function makeRoom(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const k = 0.15 + 0.8 * t; // more smoothing later in the tail = darker
      lp += (Math.random() * 2 - 1 - lp) * (1 - k);
      d[i] = lp * Math.pow(1 - t, 3);
    }
  }
  return buf;
}

// Stand-in for the model in tests: a short breathy murmur per word.
function murmur(text, rate = 24000) {
  const words = Math.max(1, text.split(/\s+/).length);
  const per = 0.28, n = Math.floor(rate * per * words);
  const out = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate, w = (t % per) / per;
    const env = Math.sin(Math.PI * Math.min(1, w * 1.2)) ** 2;
    lp += ((Math.random() * 2 - 1) - lp) * 0.2;
    out[i] = env * (0.5 * lp + 0.25 * Math.sin(2 * Math.PI * (140 + 30 * Math.sin(t * 7)) * t));
  }
  return { samples: out, rate };
}

export class VoiceLayer {
  constructor(engine, lines, { mode } = {}) {
    this.engine = engine;
    this.lines = (lines || []).map(lineOf);
    this.mode = mode; // 'test' uses the murmur instead of the model
    this.enabled = true;
    this.volume = 0.8;
    this.state = this.lines.length ? 'idle' : 'none'; // none | idle | loading | ready | basic | error
    this.progress = 0;
    this.rendered = new Map(); // text key -> Promise<{samples, rate}>
    this.played = [];          // for tests: { index, text, at }
    this.listeners = new Set();
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
  }

  onChange(fn) { this.listeners.add(fn); }
  emit() { for (const fn of this.listeners) fn(this); }

  describe() {
    if (this.state === 'none') return '(this book has no spoken words)';
    if (!this.enabled) return '';
    if (this.state === 'loading') return this.progress ? `(downloading voice ${this.progress}%)` : '(loading voice…)';
    if (this.state === 'ready') return this.mode === 'test' ? '(test voice)' : '(AI voice ready)';
    if (this.state === 'basic') return '(basic voice, no echo: the AI voice could not load)';
    return '';
  }

  setEnabled(on) { this.enabled = on; if (on) this.load(); this.emit(); }
  setVolume(v) { this.volume = v; }

  // Start the model download. Only books with voice lines pay for it.
  load() {
    if (!this.enabled || this.state !== 'idle') return this.ready;
    if (this.mode === 'test') { this.state = 'ready'; this.ready = Promise.resolve(); this.emit(); return this.ready; }
    if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') { this.state = 'basic'; this.emit(); return Promise.resolve(); }
    this.state = 'loading'; this.emit();
    this.ready = new Promise((resolve) => {
      try {
        this.worker = new Worker(new URL('./voice-worker.js', import.meta.url), { type: 'module' });
      } catch (err) {
        console.warn('[voices] worker failed', err);
        this.state = 'basic'; this.emit(); resolve(); return;
      }
      this.worker.onerror = (e) => { console.warn('[voices] worker error', e.message); this.state = 'basic'; this.emit(); resolve(); };
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'progress') { this.progress = m.pct; this.emit(); }
        else if (m.type === 'ready') { this.state = 'ready'; this.emit(); resolve(); }
        else if (m.type === 'error') { console.warn('[voices] model failed:', m.message); this.state = 'basic'; this.emit(); resolve(); }
        else if (m.type === 'audio') {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          if (!p) return;
          if (m.error) p.reject(new Error(m.error)); else p.resolve({ samples: m.samples, rate: m.rate });
        }
      };
      this.worker.postMessage({ type: 'load' });
    });
    return this.ready;
  }

  key(line) { return `${kokoroId(line.voice)}|${line.speed}|${line.text}`; }

  render(line) {
    const k = this.key(line);
    if (!this.rendered.has(k)) {
      const p = (this.ready || Promise.resolve()).then(() => {
        if (this.mode === 'test') return murmur(line.text);
        if (this.state !== 'ready') return null; // basic voice speaks live instead
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
          this.pending.set(id, { resolve, reject });
          this.worker.postMessage({ type: 'say', id, text: line.text, voice: kokoroId(line.voice), speed: line.speed });
        });
      });
      p.catch((err) => { console.warn('[voices] could not render', line.text, err); this.rendered.delete(k); });
      this.rendered.set(k, p);
    }
    return this.rendered.get(k);
  }

  // Get the lines of this chapter and the next ready ahead of time.
  prepareChapter(ch) {
    if (!this.enabled || this.state === 'none') return;
    this.load();
    for (const l of this.lines) {
      const c = chapterOf(l.at);
      if (c === ch || c === ch + 1) this.render(l);
    }
  }

  // Speak line `index`. Called when the reading cursor reaches it, or on a tap.
  async say(index) {
    const line = this.lines[index];
    const eng = this.engine;
    if (!line || !this.enabled || !eng.enabled || !eng.active) return;
    this.load();
    const asked = performance.now();
    let clip = null;
    try { clip = await this.render(line); } catch { /* falls through to basic */ }
    if (performance.now() - asked > 6000) return; // too late, the moment has passed
    this.played.push({ index, text: line.text, at: Date.now(), engine: clip ? (this.mode === 'test' ? 'test' : 'kokoro') : 'basic' });
    if (clip) this.playClip(clip, line);
    else this.speakBasic(line);
  }

  speakBasic(line) {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(line.text);
    u.rate = 0.8; u.pitch = 0.7; u.volume = Math.min(1, this.volume * this.engine.volume * 0.6);
    speechSynthesis.speak(u);
  }

  playClip({ samples, rate }, line) {
    const eng = this.engine, ctx = eng.ctx;
    if (!ctx) return;
    const fx = { ...EFFECTS.distant, ...(EFFECTS[line.effect] || {}) };
    if (line.pitch) fx.pitch = line.pitch;
    const t = ctx.currentTime + 0.05;

    // Kokoro's output can touch full scale; level every line to the same peak.
    let peak = 0;
    for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
    const scale = peak > 0 ? 0.7 / peak : 1;
    const buf = ctx.createBuffer(1, samples.length, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < samples.length; i++) ch[i] = samples[i] * scale;
    const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = fx.pitch;
    const dur = buf.duration / fx.pitch;

    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = fx.hp;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = fx.lp;
    let head = src.connect(hp).connect(lp);
    if (fx.crunch) {
      const sh = ctx.createWaveShaper();
      const c = new Float32Array(1024);
      for (let i = 0; i < c.length; i++) { const x = i / 512 - 1; c[i] = Math.tanh(3 * x); }
      sh.curve = c;
      head = head.connect(sh);
    }
    const pan = ctx.createStereoPanner();
    if (fx.pan === 'drift') {
      const from = Math.random() < 0.5 ? -0.8 : 0.8;
      pan.pan.setValueAtTime(from, t);
      pan.pan.linearRampToValueAtTime(-from * 0.5, t + dur);
    } else pan.pan.value = line.pan ?? fx.pan ?? 0;
    head.connect(pan);

    const out = ctx.createGain();
    out.gain.value = this.volume * fx.gain * (line.gain ?? 1);
    out.connect(eng.master); // follows overall volume, sound on/off and idle pause

    const dry = ctx.createGain(); dry.gain.value = fx.dry;
    pan.connect(dry).connect(out);

    this.rooms ??= new Map();
    if (!this.rooms.has(fx.room)) this.rooms.set(fx.room, makeRoom(ctx, fx.room));
    const conv = ctx.createConvolver(); conv.buffer = this.rooms.get(fx.room);
    const pre = ctx.createDelay(1); pre.delayTime.value = fx.predelay || 0.02;
    const wet = ctx.createGain(); wet.gain.value = fx.wet;
    const wetLp = ctx.createBiquadFilter(); wetLp.type = 'lowpass'; wetLp.frequency.value = Math.min(WET_LP, fx.lp); wetLp.Q.value = 0.5;
    wetLp.connect(out);
    pan.connect(pre).connect(conv).connect(wet).connect(wetLp);

    let tail = fx.room;
    if (fx.echo) {
      // Ping-pong delay: repeats bounce left, right, left... and each one feeds the reverb.
      const [time, fb] = fx.echo;
      const send = ctx.createGain(); send.gain.value = 0.6;
      const l = ctx.createDelay(2); l.delayTime.value = time;
      const r = ctx.createDelay(2); r.delayTime.value = time;
      const g = ctx.createGain(); g.gain.value = fb;
      const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 1400; // each repeat darker (damped)
      const pl = ctx.createStereoPanner(); pl.pan.value = -0.7;
      const pr = ctx.createStereoPanner(); pr.pan.value = 0.7;
      pan.connect(send).connect(l);
      l.connect(r); r.connect(tone).connect(g).connect(l);
      l.connect(pl); r.connect(pr);
      for (const p of [pl, pr]) { p.connect(wetLp); p.connect(conv); }
      tail += time * 2 * Math.ceil(Math.log(0.01) / Math.log(fb));
    }

    // Let the voice through: dip the scene's sounds while it speaks.
    if (eng.sceneBus) {
      const g = eng.sceneBus.gain;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0.55, t, 0.15);
      g.setTargetAtTime(1, t + dur + 0.4, 1.2);
    }

    src.start(t);
    setTimeout(() => out.disconnect(), (dur + tail + 1) * 1000);
  }
}
