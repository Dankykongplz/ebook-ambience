// Musical score engine: mood-matched music that sits under the ambience.
//
// It is fully separate from the ambience engine (its own AudioContext, volume
// and on/off), so either layer can be adjusted or switched off on its own.
//
// Each mood has a "piece": a short chord loop plus a pattern of notes
// (pads, bass, plucks, bells, pulses), all synthesized with Web Audio and
// generated bar by bar with a little randomness, so it never loops exactly.
// Intensity (0..1) changes how loud, bright and busy the piece is.
//
// When the mood changes, the new piece starts on its own gain node and the two
// crossfade (fast into tense, slower otherwise). The old piece then stops.
//
// Recorded loops can replace any mood's synthesized piece: list them in
// score/loops/manifest.json (see score/loops/README.md). A mood with a loop
// plays the loop; a mood without one keeps the synthesized piece.

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const LOOKAHEAD = 1.2;  // seconds of music scheduled ahead of the playhead
const DWELL = 1.2;      // a new mood must hold this long before the music changes

export const MOODS = ['neutral', 'ominous', 'tense', 'relief', 'warm', 'melancholy', 'wonder', 'playful'];

// Chords are MIDI note numbers. `scale` feeds melodies. `pattern` picks the
// note-writing routine in ScoreEngine.writeBar.
const PIECES = {
  neutral: {
    bpm: 66, beats: 4, pattern: 'sparse', pad: { wave: 'triangle', cutoff: 1100, level: 0.05 },
    chords: [[50, 57, 62, 65, 69], [46, 53, 58, 62, 65], [48, 55, 60, 64, 67], [45, 52, 57, 60, 64]],
    scale: [62, 64, 65, 67, 69, 72, 74],
  },
  ominous: {
    bpm: 48, beats: 4, pattern: 'ominous', gain: 0.65, pad: { wave: 'sawtooth', cutoff: 420, level: 0.06, wobble: 0.15 },
    chords: [[38, 45, 50, 53], [38, 44, 50, 53], [37, 44, 49, 52], [38, 44, 50, 51]],
    scale: [50, 51, 53, 56, 58, 62, 63],
  },
  tense: {
    bpm: 112, beats: 4, pattern: 'tense', gain: 1.25, pad: { wave: 'sawtooth', cutoff: 700, level: 0.04, wobble: 6 },
    chords: [[40, 47, 52, 55, 58], [40, 46, 52, 55, 61], [41, 48, 53, 56, 59], [39, 46, 51, 54, 57]],
    scale: [64, 65, 67, 70, 71],
  },
  relief: {
    bpm: 72, beats: 4, pattern: 'arp', pad: { wave: 'triangle', cutoff: 1800, level: 0.055 },
    chords: [[41, 53, 57, 60, 64], [40, 52, 55, 60, 67], [38, 50, 57, 60, 65], [46, 53, 58, 62, 69]],
    scale: [65, 67, 69, 72, 74, 76, 77],
  },
  warm: {
    bpm: 76, beats: 4, pattern: 'arp', pad: { wave: 'triangle', cutoff: 1300, level: 0.055 },
    chords: [[43, 55, 59, 62, 66], [40, 52, 55, 59, 62], [36, 52, 55, 59, 62], [38, 54, 57, 62, 64]],
    scale: [67, 69, 71, 74, 76, 79],
  },
  melancholy: {
    bpm: 58, beats: 4, pattern: 'lament', pad: { wave: 'triangle', cutoff: 900, level: 0.05 },
    chords: [[45, 52, 57, 60, 64], [41, 53, 57, 60, 65], [36, 52, 55, 60, 64], [40, 52, 56, 59, 64]],
    scale: [69, 71, 72, 74, 76, 77, 79, 81],
  },
  wonder: {
    bpm: 70, beats: 4, pattern: 'shimmer', pad: { wave: 'triangle', cutoff: 2400, level: 0.05 },
    chords: [[40, 52, 56, 59, 63, 66], [42, 54, 58, 61, 64, 68], [44, 56, 59, 63, 66], [40, 52, 59, 63, 68]],
    scale: [76, 78, 80, 82, 83, 85, 87, 88],
  },
  playful: {
    bpm: 104, beats: 4, pattern: 'playful', pad: { wave: 'triangle', cutoff: 1500, level: 0.045 }, gain: 1.6,
    chords: [[48, 60, 64, 67], [45, 57, 60, 64], [50, 57, 62, 65], [43, 55, 59, 62, 65]],
    scale: [72, 74, 76, 79, 81, 84],
  },
};

// How long the crossfade into a mood takes, in seconds.
const FADE_IN = { tense: 2, ominous: 4, relief: 3.5 };
const DEFAULT_FADE = 5;

function makeImpulse(ctx, seconds = 3.5, decay = 2.8) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

export class ScoreEngine {
  constructor({ loopsBase = 'score/loops/' } = {}) {
    this.ctx = null;
    this.volume = 0.5;
    this.enabled = false;
    this.active = true;     // false while the reader is idle
    this.cue = null;        // { mood, intensity, start } currently playing
    this.pending = null;    // cue waiting out the dwell time
    this.piece = null;      // the playing piece
    this.loopsBase = loopsBase;
    this.loops = {};        // mood -> { low: AudioBuffer, high?: AudioBuffer }
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); }
  emit() { for (const fn of this.listeners) fn(this.status()); }

  // Must run from a user gesture.
  async init() {
    if (this.ctx) return;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain(); this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);
    this.bus = ctx.createGain();
    this.bus.connect(this.master);
    const reverb = ctx.createConvolver(); reverb.buffer = makeImpulse(ctx);
    const send = ctx.createGain(); send.gain.value = 0.35;
    this.bus.connect(send).connect(reverb).connect(this.master);
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
    this.master.connect(this.analyser);
    this.timer = setInterval(() => this.tick(), 100);
    this.loadLoops(); // in the background; synthesized pieces play until loops arrive
    if (this.cue) this.startPiece(this.cue, 1.5);
  }

  // ---------- public controls ----------
  async setEnabled(on, { fadeSeconds = 0 } = {}) {
    this.enabled = on;
    if (on) await this.init();
    this.fadeTau = on && fadeSeconds ? fadeSeconds / 3 : null;
    this.updateMaster();
  }
  setVolume(v) { this.volume = v; this.updateMaster(); }
  setActive(active) {
    if (this.active === active) return;
    this.active = active; this.updateMaster();
  }

  // cue: { mood, intensity, start } from score.json
  setCue(cue) {
    if (!cue) return;
    const same = this.cue && cue.mood === this.cue.mood;
    if (same) {
      this.pending = null;
      if (cue.intensity !== this.cue.intensity) { this.cue = cue; this.piece?.setIntensity(cue.intensity); }
      this.cue = cue; this.emit(); return;
    }
    if (!this.cue || !this.ctx) { this.cue = cue; this.emit(); return; }
    // Hold off briefly so flipping quickly through pages doesn't thrash the music.
    this.pending = { cue, at: performance.now() + DWELL * 1000 };
    this.emit();
  }

  status() {
    return {
      enabled: this.enabled, active: this.active, state: this.ctx ? this.ctx.state : 'not started',
      para: this.para || null, mood: this.cue?.mood || null, intensity: this.cue?.intensity ?? null, cueStart: this.cue?.start || null,
      pending: this.pending?.cue.mood || null, source: this.piece?.source || null,
      loops: Object.keys(this.loops),
    };
  }

  // RMS output level, for tests.
  level() {
    if (!this.analyser) return 0;
    const d = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(d);
    return Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length);
  }

  async updateMaster() {
    if (!this.ctx) { this.emit(); return; }
    const playing = this.enabled && this.active;
    const t = this.ctx.currentTime;
    if (playing && this.ctx.state === 'suspended') await this.ctx.resume();
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(playing ? this.volume : 0, t, playing ? (this.fadeTau ?? 0.8) : 1);
    this.fadeTau = null;
    clearTimeout(this.suspendTimer);
    if (!playing) this.suspendTimer = setTimeout(() => {
      if (!(this.enabled && this.active)) this.ctx.suspend();
    }, 5000);
    if (playing && !this.piece && this.cue) this.startPiece(this.cue, 1.5);
    this.emit();
  }

  // ---------- internals ----------
  tick() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (this.pending && performance.now() >= this.pending.at) {
      const { cue } = this.pending; this.pending = null;
      this.cue = cue;
      this.startPiece(cue, FADE_IN[cue.mood] ?? DEFAULT_FADE);
      this.emit();
    }
    for (const p of this.pieces()) p.schedule(this.ctx.currentTime + LOOKAHEAD);
  }

  pieces() { return [this.piece, ...(this.fading || [])].filter(Boolean); }

  startPiece(cue, fade) {
    const t = this.ctx.currentTime;
    if (this.piece) {
      const old = this.piece;
      old.out.gain.cancelScheduledValues(t);
      old.out.gain.setValueAtTime(old.out.gain.value, t);
      old.out.gain.linearRampToValueAtTime(0, t + fade);
      this.fading = [...(this.fading || []), old];
      setTimeout(() => { old.stop(); this.fading = this.fading.filter((p) => p !== old); }, (fade + 3) * 1000);
    }
    const loop = this.loops[cue.mood];
    this.piece = loop ? new LoopPiece(this, loop, cue.intensity) : new SynthPiece(this, cue.mood, cue.intensity);
    this.piece.out.connect(this.bus);
    this.piece.out.gain.setValueAtTime(0, t);
    this.piece.out.gain.linearRampToValueAtTime(1, t + fade);
  }

  // Loads score/loops/manifest.json if it exists. Missing manifest = synth only.
  async loadLoops() {
    let manifest;
    try {
      const r = await fetch(this.loopsBase + 'manifest.json');
      if (!r.ok) return;
      manifest = await r.json();
    } catch { return; }
    for (const [mood, entry] of Object.entries(manifest.moods || {})) {
      if (!MOODS.includes(mood) || !entry) continue;
      const files = typeof entry === 'string' ? { low: entry } : entry;
      try {
        const loaded = {};
        for (const layer of ['low', 'high']) {
          if (!files[layer]) continue;
          const buf = await fetch(this.loopsBase + files[layer]).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); });
          loaded[layer] = await this.ctx.decodeAudioData(buf);
        }
        if (loaded.low) {
          this.loops[mood] = loaded;
          if (this.cue?.mood === mood && this.piece?.source === 'synth') this.startPiece(this.cue, 3);
        }
      } catch (e) { console.warn(`score: could not load loop for ${mood}:`, e.message); }
    }
    this.emit();
  }
}

// ---------- synthesized pieces ----------
class SynthPiece {
  constructor(engine, mood, intensity) {
    this.engine = engine; this.ctx = engine.ctx; this.def = PIECES[mood] || PIECES.neutral;
    this.mood = mood; this.source = 'synth';
    this.out = this.ctx.createGain();
    this.tone = this.ctx.createBiquadFilter(); this.tone.type = 'lowpass';
    this.level = this.ctx.createGain();
    this.tone.connect(this.level).connect(this.out);
    this.bar = 0; this.nextBar = this.ctx.currentTime + 0.1;
    this.walk = 0; // melody position for stepwise lines
    this.setIntensity(intensity ?? 0.4);
  }
  get barDur() { return (60 / this.def.bpm) * this.def.beats; }
  setIntensity(x) {
    this.intensity = Math.max(0, Math.min(1, x));
    const t = this.ctx.currentTime;
    this.tone.frequency.setTargetAtTime(1200 + 6000 * this.intensity, t, 1);
    this.level.gain.setTargetAtTime((0.55 + 0.6 * this.intensity) * (this.def.gain || 1), t, 1);
  }
  schedule(until) {
    if (this.stopped) return;
    while (this.nextBar < until) {
      this.writeBar(this.bar, this.nextBar);
      this.bar++; this.nextBar += this.barDur;
    }
  }
  stop() { this.stopped = true; setTimeout(() => this.out.disconnect(), 4000); }

  // ---- instruments; t is AudioContext time ----
  env(g, t, a, peak, hold, r) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setValueAtTime(peak, t + a + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + r);
    g.gain.setValueAtTime(0, t + a + hold + r + 0.01);
  }
  osc(type, freq, t, end, dest, detune = 0) {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.detune.value = detune;
    o.connect(dest); o.start(t); o.stop(end + 0.05);
    return o;
  }
  pad(notes, t, dur) {
    const p = this.def.pad, ctx = this.ctx;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = p.cutoff * (0.8 + 0.6 * this.intensity); f.Q.value = 0.5;
    const g = ctx.createGain(); f.connect(g).connect(this.tone);
    const a = Math.min(1.8, dur * 0.4), r = 1.8, hold = Math.max(0, dur - a);
    this.env(g, t, a, p.level / Math.sqrt(notes.length) * 1.6, hold, r);
    const end = t + a + hold + r;
    if (p.wobble) { // tremolo/unease: an LFO on the pad gain
      const lfo = ctx.createOscillator(); lfo.frequency.value = p.wobble;
      const depth = ctx.createGain(); depth.gain.value = p.level * 0.5;
      lfo.connect(depth).connect(g.gain); lfo.start(t); lfo.stop(end + 0.05);
    }
    for (const n of notes) {
      this.osc(p.wave, mtof(n), t, end, f, -7);
      this.osc(p.wave, mtof(n), t, end, f, 7);
    }
  }
  bass(n, t, dur, level = 0.12) {
    const g = this.ctx.createGain(); g.connect(this.tone);
    this.env(g, t, 0.05, level, dur * 0.6, dur * 0.5);
    this.osc('sine', mtof(n), t, t + dur * 1.2, g);
    this.osc('triangle', mtof(n + 12), t, t + dur * 1.2, g);
  }
  pluck(n, t, level = 0.06, decay = 0.9) {
    const g = this.ctx.createGain(); g.connect(this.tone);
    this.env(g, t, 0.005, level, 0, decay);
    this.osc('triangle', mtof(n), t, t + decay + 0.1, g);
    const g2 = this.ctx.createGain(); g2.gain.value = 0.3; g2.connect(g);
    this.osc('sine', mtof(n) * 2, t, t + decay * 0.5, g2);
  }
  bell(n, t, level = 0.045, decay = 3) {
    const g = this.ctx.createGain(); g.connect(this.tone);
    this.env(g, t, 0.004, level, 0, decay);
    this.osc('sine', mtof(n), t, t + decay + 0.1, g);
    const g2 = this.ctx.createGain(); g2.gain.value = 0.25; g2.connect(g);
    this.osc('sine', mtof(n) * 2.76, t, t + decay * 0.4, g2);
  }
  pulse(n, t, level = 0.05, len = 0.12) {
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 600 + 1800 * this.intensity; f.Q.value = 4;
    const g = this.ctx.createGain(); f.connect(g).connect(this.tone);
    this.env(g, t, 0.004, level, len * 0.3, len);
    this.osc('sawtooth', mtof(n), t, t + len * 1.5, f);
  }
  thump(t, level = 0.16) { // low heartbeat-ish hit
    const g = this.ctx.createGain(); g.connect(this.tone);
    this.env(g, t, 0.01, level, 0, 0.35);
    const o = this.osc('sine', 70, t, t + 0.4, g);
    o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.3);
  }

  // ---- one bar of music ----
  writeBar(i, t) {
    const d = this.def, x = this.intensity, beat = 60 / d.bpm, dur = this.barDur;
    const chord = d.chords[i % d.chords.length];
    const root = chord[0];
    const chance = (p) => Math.random() < p;
    switch (d.pattern) {
      case 'sparse': // neutral: soft pad, root, a few unhurried notes
        this.pad(chord.slice(1), t, dur);
        if (i % 2 === 0) this.bass(root - 12, t, dur * 2, 0.08);
        for (let b = 0; b < d.beats; b++) if (chance(0.15 + 0.35 * x)) this.pluck(pick(d.scale), t + b * beat, 0.04, 1.6);
        break;
      case 'ominous': // low drone, slow half-step bells, heartbeat as it builds
        this.pad(chord, t, dur);
        this.bass(root - 12, t, dur, 0.1 + 0.06 * x);
        if (chance(0.5)) this.bell(pick(d.scale) - 12, t + beat * (1 + Math.floor(Math.random() * 3)), 0.03 + 0.03 * x, 4);
        if (x > 0.45) { this.thump(t, 0.1 + 0.12 * x); this.thump(t + beat * 0.45, 0.07 + 0.08 * x); }
        if (x > 0.7) { this.thump(t + beat * 2, 0.1 + 0.1 * x); this.thump(t + beat * 2.45, 0.07 + 0.06 * x); }
        break;
      case 'tense': { // driving ostinato; 16ths when very intense
        this.pad(chord.slice(2), t, dur);
        const steps = x > 0.7 ? 16 : 8, step = dur / steps;
        for (let s = 0; s < steps; s++) {
          const accent = s % (steps / 4) === 0;
          this.pulse(root + (s % 4 === 3 ? 1 : 0), t + s * step, accent ? 0.07 : 0.04, step * 0.8);
        }
        if (x > 0.55 && i % 2 === 1) for (let s = 0; s < 4; s++) this.pluck(d.scale[(i + s) % d.scale.length], t + s * beat, 0.035, 0.4);
        if (x > 0.6) this.thump(t, 0.12);
        break;
      }
      case 'arp': { // relief, warm: rolling arpeggio, denser with intensity
        this.pad(chord.slice(1), t, dur);
        this.bass(root - (root > 40 ? 12 : 0), t, dur, 0.09);
        const tones = chord.slice(1).map((n) => n + 12);
        const per = x > 0.45 ? 2 : 1;
        for (let s = 0; s < d.beats * per; s++) {
          if (!chance(0.55 + 0.4 * x)) continue;
          this.pluck(tones[s % tones.length], t + s * beat / per, 0.035 + 0.02 * x, 1.2);
        }
        if (chance(0.3)) this.bell(pick(d.scale) + 12, t + beat * 2, 0.02, 2.5);
        break;
      }
      case 'lament': { // melancholy: slow stepwise melody, one note every two beats
        this.pad(chord.slice(1), t, dur);
        this.bass(root - 12, t, dur, 0.08);
        for (let b = 0; b < d.beats; b += 2) {
          if (!chance(0.6 + 0.35 * x)) continue;
          this.walk = Math.max(0, Math.min(d.scale.length - 1, this.walk + pick([-1, -1, 0, 1, 1, 2, -2])));
          this.bell(d.scale[this.walk], t + b * beat, 0.04 + 0.02 * x, 3.2);
        }
        break;
      }
      case 'shimmer': // wonder: wide pad, high bells twinkling
        this.pad(chord, t, dur);
        if (i % 2 === 0) this.bass(chord[0] - 12, t, dur * 2, 0.08);
        for (let s = 0; s < d.beats * 2; s++) if (chance(0.25 + 0.45 * x)) this.bell(pick(d.scale), t + s * beat / 2, 0.022 + 0.015 * x, 2.4);
        break;
      case 'playful': { // bouncing bass, offbeat plucks
        this.pad(chord.slice(1), t, dur);
        for (let b = 0; b < d.beats; b++) this.pluck((b % 2 ? chord[0] + 7 : chord[0]) - 12, t + b * beat, 0.08, 0.25);
        for (let b = 0; b < d.beats; b++) if (chance(0.45 + 0.4 * x)) this.pluck(pick(d.scale), t + (b + 0.5) * beat, 0.04, 0.3);
        break;
      }
    }
  }
}

// ---------- recorded loops ----------
// A mood can have one loop ("low"), or two loops of the same length ("low"
// and "high") that play in sync. Intensity then blends from low to high.
class LoopPiece {
  constructor(engine, loop, intensity) {
    const ctx = this.ctx = engine.ctx;
    this.source = 'loop';
    this.out = ctx.createGain();
    const t = ctx.currentTime + 0.05;
    this.layers = {};
    for (const [name, buf] of Object.entries(loop)) {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const g = ctx.createGain(); src.connect(g).connect(this.out); src.start(t);
      this.layers[name] = { src, g };
    }
    this.setIntensity(intensity ?? 0.4);
  }
  setIntensity(x) {
    const t = this.ctx.currentTime, { low, high } = this.layers;
    if (high) {
      low.g.gain.setTargetAtTime(Math.cos(x * Math.PI / 2), t, 1);
      high.g.gain.setTargetAtTime(Math.sin(x * Math.PI / 2), t, 1);
    } else low.g.gain.setTargetAtTime(0.6 + 0.4 * x, t, 1);
  }
  schedule() {}
  stop() { for (const { src } of Object.values(this.layers)) try { src.stop(); } catch { /* already stopped */ } this.out.disconnect(); }
}
