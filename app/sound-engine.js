// Ambient sound engine.
//
// Every sound has a synthesized version built live with the Web Audio API
// (filtered noise, oscillators and envelopes). Recorded sounds listed in
// sounds/manifest.json replace them once they load; any bed or one-shot whose
// file is missing or fails to decode keeps its synthesized version. The engine
// has three kinds of layers:
//
//   1. Beds: continuous loops (see BEDS below: weather, water, fire, crowds,
//      city, vehicles, nature, room tone). All beds exist all the time; a
//      scene only sets each bed's level.
//   2. One-shots: short events (see ONESHOTS below). A scene fires them at
//      random intervals, and phrase cues fire them when the reader reaches a
//      sentence. A few (animals, engines, aircraft) exist only as recordings.
//   3. Mood: a quiet sustained chord picked from the scene's mood.
//
// Moving to a new scene glides every level to its new value (about 4 seconds),
// swaps the mood chord with a slower crossfade, and re-plans the one-shots.

const FADE_TAU = 1.4;        // seconds; setTargetAtTime time constant for bed crossfades
const MOOD_FADE = 6;         // seconds for the mood chord crossfade
const SAMPLE_MANIFEST = 'sounds/manifest.json';
const LOOP_XFADE = 3;        // seconds of overlap when a recorded bed loops back around
const SWAP_TAU = 0.6;        // time constant for switching between recorded and synthesized

// Equal-power fade curves for crossfading recorded loops.
const FADE_IN = Float32Array.from({ length: 64 }, (_, i) => Math.sin((i / 63) * Math.PI / 2));
const FADE_OUT = Float32Array.from(FADE_IN).reverse();

const MOOD_CHORDS = {
  calm:        { notes: [130.8, 196.0, 261.6, 293.7], wave: 'triangle', cutoff: 900 },
  wistful:     { notes: [87.3, 174.6, 220.0, 261.6, 329.6], wave: 'triangle', cutoff: 1000 },
  lonely:      { notes: [110.0, 164.8, 220.0, 261.6], wave: 'triangle', cutoff: 700 },
  warm:        { notes: [98.0, 146.8, 196.0, 246.9], wave: 'triangle', cutoff: 800 },
  lively:      { notes: [146.8, 220.0, 293.7, 370.0], wave: 'triangle', cutoff: 1400 },
  uneasy:      { notes: [110.0, 155.6, 220.0, 233.1], wave: 'sine', cutoff: 700 },
  tense:       { notes: [73.4, 77.8, 146.8, 155.6], wave: 'sawtooth', cutoff: 500, tremolo: 5 },
  solemn:      { notes: [65.4, 98.0, 130.8, 155.6, 196.0], wave: 'triangle', cutoff: 650 },
  dread:       { notes: [55.0, 77.8, 110.0], wave: 'sawtooth', cutoff: 380, tremolo: 0.7 },
  exhilarated: { notes: [146.8, 220.0, 329.6, 440.0], wave: 'triangle', cutoff: 1600 },
};

// Every bed and one-shot a scene can use. sounds/catalog.json describes each
// one for the book tagger; keep the two lists in step.
export const BEDS = ['wind', 'rain', 'waves', 'fire', 'crowd', 'room',
  'city', 'car', 'train', 'cafe', 'birds', 'stream', 'night',
  'campfire', 'jungle', 'waterfall', 'insects', 'underwater', 'machinery'];
// Outdoor beds are muffled when a scene is indoors.
const OUTDOOR_BEDS = new Set(['wind', 'rain', 'waves', 'city', 'birds', 'stream', 'night',
  'campfire', 'jungle', 'waterfall', 'insects']);
export const ONESHOTS = ['gull', 'bell', 'creak', 'clink', 'door', 'thunder', 'footsteps', 'gust',
  'knock', 'clock', 'typing', 'glass', 'carhorn', 'siren', 'engine', 'airplane', 'helicopter',
  'churchbells', 'dog', 'cat', 'rooster', 'crow', 'sheep', 'hen',
  'swords', 'sworddraw', 'armor', 'anvil', 'chop', 'coins', 'pages', 'hooves', 'horse', 'owl',
  'sheets', 'breathing', 'snoring', 'heartbeat',
  'drips', 'frog', 'beeps', 'laser', 'metaldoor', 'monitor'];

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function makeNoise(ctx, kind, seconds = 8) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w * 0.5;
      else if (kind === 'pink') {
        // Paul Kellet's pink noise filter
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;    b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;    b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      } else { // brown
        last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5;
      }
    }
  }
  return buf;
}

function makeImpulse(ctx, seconds = 3.2, decay = 2.5) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

export class AmbienceEngine {
  constructor() {
    this.ctx = null;
    this.volume = 0.7;
    this.mix = { loops: 0.8, effects: 0.7 }; // per-category levels, under the overall volume
    this.enabled = false;
    this.active = true;          // false while the reader is idle
    this.moodEnabled = true;
    this.scene = null;
    this.beds = {};
    this.oneshotPlan = [];
    this.pad = null;
    this.listeners = new Set();
    this.lastEvent = null;
    this.cueHistory = []; // cue sounds played, newest last
    this.useRecorded = true;
    this.recorded = { beds: {}, oneshots: {} }; // name -> { buffers, gain }
    this.recordedFailed = [];                   // files that would not load or decode
    this.recordedReady = Promise.resolve();
  }

  onChange(fn) { this.listeners.add(fn); }
  emit() { for (const fn of this.listeners) fn(this.status()); }

  // Must be called from a user gesture (browsers block audio until then).
  async init() {
    if (this.ctx) return;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.noise = { white: makeNoise(ctx, 'white'), pink: makeNoise(ctx, 'pink'), brown: makeNoise(ctx, 'brown') };

    this.master = ctx.createGain(); this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    // scene bus -> dry + reverb send
    this.sceneBus = ctx.createGain();
    this.sceneBus.connect(this.master);
    this.reverb = ctx.createConvolver(); this.reverb.buffer = makeImpulse(ctx);
    this.reverbSend = ctx.createGain(); this.reverbSend.gain.value = 0.1;
    this.sceneBus.connect(this.reverbSend).connect(this.reverb).connect(this.master);

    // Outdoor beds go through a filter that muffles them when the scene is indoors.
    this.outdoorFilter = ctx.createBiquadFilter();
    this.outdoorFilter.type = 'lowpass'; this.outdoorFilter.frequency.value = 16000;
    this.outdoorFilter.connect(this.sceneBus);

    // Category faders: background loops (beds) and effects (one-shots and cues).
    this.loopsIn = ctx.createGain(); this.loopsIn.connect(this.sceneBus);
    this.loopsOut = ctx.createGain(); this.loopsOut.connect(this.outdoorFilter);
    this.effectsBus = ctx.createGain(); this.effectsBus.connect(this.sceneBus);
    this.applyMix(true);

    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
    this.master.connect(this.analyser);

    const makers = {
      wind: this.makeWind, rain: this.makeRain, waves: this.makeWaves, fire: this.makeFire,
      crowd: this.makeCrowd, room: this.makeRoom, city: this.makeCity, car: this.makeCar,
      train: this.makeTrain, cafe: this.makeCafe, birds: this.makeBirds, stream: this.makeStream,
      night: this.makeNight, campfire: this.makeFire, jungle: this.makeBirds,
      waterfall: () => this.makeNoiseBed('white', 'lowpass', 1800, 0.5, 0.5),
      insects: () => this.makeNoiseBed('white', 'bandpass', 5500, 4, 0.25),
      underwater: () => this.makeNoiseBed('brown', 'lowpass', 300, 0.7, 0.9),
      machinery: () => this.makeHum(),
    };
    this.beds = {};
    for (const name of BEDS) {
      const bed = this.beds[name] = makers[name].call(this);
      bed.out.connect(OUTDOOR_BEDS.has(name) ? this.loopsOut : this.loopsIn);
    }

    this.timer = setInterval(() => this.tick(), 100);
    if (this.scene) this.applyScene(this.scene, true);
    // Synthesized beds play straight away; recorded ones crossfade in as they arrive.
    this.recordedReady = this.loadRecorded();
  }

  // ---------- recorded sounds ----------
  async loadRecorded(url = SAMPLE_MANIFEST) {
    let manifest;
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      manifest = await res.json();
    } catch { return; } // no manifest: everything stays synthesized
    const base = new URL(url, location.href);
    const decode = async (file) => {
      try {
        const res = await fetch(new URL(file, base));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await this.ctx.decodeAudioData(await res.arrayBuffer());
      } catch (err) {
        console.warn(`[ambience] ${file} failed to load, using the synthesized sound`, err);
        this.recordedFailed.push(file);
        return null;
      }
    };
    const load = async (entry) => {
      const files = typeof entry === 'string' ? [entry] : Array.isArray(entry) ? entry : entry.files || [];
      const buffers = (await Promise.all(files.map(decode))).filter(Boolean);
      return buffers.length ? { buffers, gain: entry.gain ?? 1 } : null;
    };
    await Promise.all([
      ...Object.entries(manifest.beds || {}).map(async ([name, entry]) => {
        const rec = this.beds[name] && await load(entry);
        if (rec) { this.recorded.beds[name] = rec; this.attachRecordedBed(name, rec); }
      }),
      ...Object.entries(manifest.oneshots || {}).map(async ([name, entry]) => {
        const rec = ONESHOTS.includes(name) && await load(entry);
        if (rec) this.recorded.oneshots[name] = rec;
      }),
    ]);
    this.emit();
  }

  attachRecordedBed(name, rec) {
    const bed = this.beds[name];
    const out = this.ctx.createGain(); out.gain.value = 0;
    out.connect(bed.level);
    bed.loop = { ...rec, out, nextAt: 0, last: null };
    this.swapBed(bed, this.useRecorded);
  }

  swapBed(bed, recorded) {
    if (!bed.loop) return;
    const t = this.ctx.currentTime;
    bed.recordedOn = recorded;
    bed.synth.gain.setTargetAtTime(recorded ? 0 : 1, t, SWAP_TAU);
    bed.loop.out.gain.setTargetAtTime(recorded ? bed.loop.gain : 0, t, SWAP_TAU);
  }

  setUseRecorded(on) {
    this.useRecorded = on;
    if (this.ctx) for (const bed of Object.values(this.beds)) this.swapBed(bed, on);
    this.emit();
  }

  // Keeps a recorded bed going: each pass of the file overlaps the next by a
  // few seconds with an equal-power crossfade, so any recording loops without
  // a seam, and a bed with several files alternates between them.
  loopTick(bed, t) {
    const L = bed.loop;
    if (bed.target === 0 || t + 0.5 < L.nextAt) return;
    const choices = L.buffers.length > 1 ? L.buffers.filter((b) => b !== L.last) : L.buffers;
    const buf = pick(choices); L.last = buf;
    const fresh = t - L.nextAt > 0.5;          // starting (again) after a silence
    const start = Math.max(t + 0.05, L.nextAt);
    const offset = fresh ? rand(0, buf.duration * 0.6) : 0;
    const dur = buf.duration - offset;
    const xf = Math.min(LOOP_XFADE, dur / 3);
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const g = this.ctx.createGain(); g.gain.value = 0;
    g.gain.setValueCurveAtTime(FADE_IN, start, xf);
    g.gain.setValueCurveAtTime(FADE_OUT, start + dur - xf, xf);
    src.connect(g).connect(L.out);
    src.onended = () => g.disconnect();
    src.start(start, offset); src.stop(start + dur);
    L.nextAt = start + dur - xf;
  }

  playRecorded(rec, when) {
    const out = this.oneshotOut(0.6, rec.gain);
    const choices = rec.buffers.length > 1 ? rec.buffers.filter((b) => b !== rec.last) : rec.buffers;
    const buf = pick(choices); rec.last = buf;
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    src.playbackRate.value = rand(0.95, 1.05); // small pitch drift so repeats don't sound copied
    src.connect(out); src.start(when);
  }

  // ---------- public controls ----------
  // fadeSeconds: a slow fade-in (used when sound starts by itself on opening the app).
  async setEnabled(on, { fadeSeconds = 0 } = {}) {
    this.enabled = on;
    if (on) await this.init();
    this.fadeTau = on && fadeSeconds ? fadeSeconds / 3 : null; // ~95% of full volume after fadeSeconds
    this.updateMaster();
  }
  setVolume(v) { this.volume = v; this.updateMaster(); }
  // mix: { loops, effects }, each 0..1.
  setMix(mix) { Object.assign(this.mix, mix); this.applyMix(); this.emit(); }
  applyMix(immediate = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const [node, v] of [[this.loopsIn, this.mix.loops], [this.loopsOut, this.mix.loops], [this.effectsBus, this.mix.effects]]) {
      if (immediate) node.gain.value = v; else node.gain.setTargetAtTime(v, t, 0.05);
    }
  }
  setActive(active) {
    if (this.active === active) return;
    this.active = active; this.updateMaster();
  }
  setMoodEnabled(on) {
    this.moodEnabled = on;
    if (this.ctx && this.scene) this.setMood(this.scene);
  }

  async updateMaster() {
    if (!this.ctx) { this.emit(); return; }
    const playing = this.enabled && this.active;
    const t = this.ctx.currentTime;
    if (playing && this.ctx.state === 'suspended') await this.ctx.resume();
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(playing ? this.volume : 0, t, playing ? (this.fadeTau ?? 0.6) : 0.8);
    this.fadeTau = null;
    clearTimeout(this.suspendTimer);
    if (!playing) this.suspendTimer = setTimeout(() => {
      if (!(this.enabled && this.active)) this.ctx.suspend();
    }, 4000);
    this.emit();
  }

  setScene(scene) {
    if (this.scene && scene && this.scene.id === scene.id) return;
    this.scene = scene;
    if (this.ctx && scene) this.applyScene(scene, false);
    this.emit();
  }

  status() {
    const s = this.scene;
    return {
      enabled: this.enabled, active: this.active, volume: this.volume,
      state: this.ctx ? this.ctx.state : 'not started',
      scene: s, lastEvent: this.lastEvent,
      levels: Object.fromEntries(Object.keys(this.beds).map((k) => [k, this.beds[k].target || 0])),
      useRecorded: this.useRecorded,
      recorded: [...Object.keys(this.recorded.beds), ...Object.keys(this.recorded.oneshots)],
    };
  }

  // Root-mean-square output level, for the meter and for tests.
  level() {
    if (!this.analyser) return 0;
    const d = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(d);
    let s = 0; for (const x of d) s += x * x;
    return Math.sqrt(s / d.length);
  }

  // ---------- scene application ----------
  applyScene(scene, immediate) {
    const t = this.ctx.currentTime;
    const amb = scene.ambience || {};
    const layers = amb.layers || {};
    const tau = immediate ? 0.3 : FADE_TAU;
    for (const [name, bed] of Object.entries(this.beds)) {
      bed.target = layers[name] || 0;
      bed.level.gain.cancelScheduledValues(t);
      bed.level.gain.setTargetAtTime(bed.target, t, tau);
    }
    const indoors = amb.indoors ?? (layers.room || 0) > 0;
    this.outdoorFilter.frequency.setTargetAtTime(indoors ? 650 : 16000, t, tau);
    this.reverbSend.gain.setTargetAtTime(amb.reverb ?? 0.1, t, tau);
    this.oneshotPlan = (amb.oneshots || []).map((o) => ({ ...o, next: t + rand(1, o.every) }));
    this.setMood(scene);
  }

  setMood(scene) {
    const ctx = this.ctx, t = ctx.currentTime;
    if (this.pad) {
      const old = this.pad;
      old.gain.gain.cancelScheduledValues(t);
      old.gain.gain.setTargetAtTime(0, t, MOOD_FADE / 4);
      setTimeout(() => old.stop(), MOOD_FADE * 1500);
      this.pad = null;
    }
    const chord = MOOD_CHORDS[scene.mood];
    if (!chord || !this.moodEnabled) return;
    this.pad = this.makePad(chord, scene.intensity ?? 0.4);
    this.pad.gain.connect(this.sceneBus);
    this.pad.gain.gain.setTargetAtTime(0.035 + 0.035 * (scene.intensity ?? 0.4), t, MOOD_FADE / 4);
  }

  tick() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    for (const bed of Object.values(this.beds)) {
      if (bed.recordedOn) this.loopTick(bed, t);
      else if (bed.tick) bed.tick(t);
    }
    for (const o of this.oneshotPlan) {
      if (t >= o.next) {
        this.playOneshot(o.type, t + 0.05);
        // exponential gaps give a natural, irregular rhythm around the mean
        o.next = t + Math.max(1.5, -Math.log(1 - Math.random()) * o.every);
      }
    }
  }

  // ---------- bed builders ----------
  noiseSource(kind) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise[kind]; src.loop = true;
    src.start(0, rand(0, 7));
    return src;
  }

  // A bed's synthesized graph feeds `synth`; a recorded loop, once loaded,
  // feeds `level` beside it and the two swap with a short crossfade.
  bed(build) {
    const level = this.ctx.createGain(); level.gain.value = 0;
    const synth = this.ctx.createGain(); synth.connect(level);
    const extra = build(synth) || {};
    return { level, out: level, synth, target: 0, ...extra };
  }

  makeWind() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const body = ctx.createBiquadFilter(); body.type = 'bandpass'; body.frequency.value = 400; body.Q.value = 0.7;
      const gust = ctx.createGain(); gust.gain.value = 0.6;
      this.noiseSource('brown').connect(body).connect(gust).connect(out);
      const howl = ctx.createBiquadFilter(); howl.type = 'bandpass'; howl.frequency.value = 700; howl.Q.value = 7;
      const howlGain = ctx.createGain(); howlGain.gain.value = 0.25;
      this.noiseSource('pink').connect(howl).connect(howlGain).connect(gust);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next) return;
          const strength = rand(0.3, 1.0);
          const dur = rand(1.5, 4);
          gust.gain.setTargetAtTime(strength, t, dur / 3);
          body.frequency.setTargetAtTime(250 + strength * 500, t, dur / 3);
          howl.frequency.setTargetAtTime(450 + strength * 600 + rand(-80, 80), t, dur / 2);
          howlGain.gain.setTargetAtTime(0.1 + strength * strength * 0.5, t, dur / 3);
          next = t + dur;
        },
      };
    });
  }

  makeRain() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7500;
      const hiss = ctx.createGain(); hiss.gain.value = 0.7;
      this.noiseSource('white').connect(hp).connect(lp).connect(hiss).connect(out);
      const bodyF = ctx.createBiquadFilter(); bodyF.type = 'lowpass'; bodyF.frequency.value = 900;
      const body = ctx.createGain(); body.gain.value = 0.5;
      this.noiseSource('pink').connect(bodyF).connect(body).connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next) return;
          hiss.gain.setTargetAtTime(rand(0.5, 0.9), t, 1.5);
          next = t + rand(2, 5);
        },
      };
    });
  }

  makeWaves() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const voices = [0, 1].map(() => {
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400;
        const g = ctx.createGain(); g.gain.value = 0.1;
        this.noiseSource('brown').connect(lp).connect(g).connect(out);
        const foamF = ctx.createBiquadFilter(); foamF.type = 'highpass'; foamF.frequency.value = 2500;
        const foam = ctx.createGain(); foam.gain.value = 0;
        this.noiseSource('pink').connect(foamF).connect(foam).connect(out);
        return { lp, g, foam, next: rand(0, 4) };
      });
      return {
        tick: (t) => {
          for (const v of voices) {
            if (t < v.next) continue;
            const period = rand(5, 9), size = rand(0.5, 1);
            const peak = t + period * 0.45;
            v.g.gain.cancelScheduledValues(t);
            v.g.gain.setValueAtTime(v.g.gain.value, t);
            v.g.gain.linearRampToValueAtTime(0.25 + 0.75 * size, peak);
            v.g.gain.linearRampToValueAtTime(0.08, t + period);
            v.lp.frequency.cancelScheduledValues(t);
            v.lp.frequency.setValueAtTime(v.lp.frequency.value, t);
            v.lp.frequency.linearRampToValueAtTime(500 + 900 * size, peak);
            v.lp.frequency.linearRampToValueAtTime(300, t + period);
            v.foam.gain.cancelScheduledValues(t);
            v.foam.gain.setValueAtTime(0, t);
            v.foam.gain.linearRampToValueAtTime(0, peak - 0.3);
            v.foam.gain.linearRampToValueAtTime(0.25 * size, peak + 0.4);
            v.foam.gain.linearRampToValueAtTime(0, t + period);
            v.next = t + period * rand(0.85, 1.0);
          }
        },
      };
    });
  }

  makeFire() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220;
      const roar = ctx.createGain(); roar.gain.value = 0.6;
      this.noiseSource('brown').connect(lp).connect(roar).connect(out);
      const crackleBus = ctx.createGain(); crackleBus.gain.value = 1; crackleBus.connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || (this.beds.fire && this.beds.fire.target === 0)) return;
          // schedule a handful of crackles over the next half second
          const n = Math.floor(rand(1, 7));
          for (let i = 0; i < n; i++) this.click(crackleBus, t + rand(0, 0.5), rand(0.002, 0.012), rand(1500, 5000), rand(0.15, 0.8));
          if (Math.random() < 0.08) this.click(crackleBus, t + rand(0, 0.5), 0.03, 800, 0.9); // a pop
          roar.gain.setTargetAtTime(rand(0.45, 0.75), t, 0.5);
          next = t + 0.5;
        },
      };
    });
  }

  // Babble from several formant-filtered "voices", muffled as if across a room.
  makeCrowd() {
    const ctx = this.ctx;
    const VOWELS = [[730, 1090], [270, 2290], [530, 1840], [570, 840], [440, 1020], [300, 870], [640, 1190]];
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
      lp.connect(out);
      const walla = ctx.createBiquadFilter(); walla.type = 'bandpass'; walla.frequency.value = 500; walla.Q.value = 0.8;
      const wallaG = ctx.createGain(); wallaG.gain.value = 0.25;
      this.noiseSource('pink').connect(walla).connect(wallaG).connect(lp);
      const voices = Array.from({ length: 7 }, (_, i) => {
        const osc = ctx.createOscillator(); osc.type = 'sawtooth';
        const base = i < 5 ? rand(85, 140) : rand(170, 230); // mostly sailors, some higher voices
        osc.frequency.value = base;
        const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 6;
        const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.Q.value = 8;
        const gate = ctx.createGain(); gate.gain.value = 0;
        const pan = ctx.createStereoPanner(); pan.pan.value = rand(-0.8, 0.8);
        osc.connect(f1).connect(gate); osc.connect(f2).connect(gate);
        gate.connect(pan).connect(lp);
        osc.start();
        return { osc, f1, f2, gate, base, next: rand(0, 3), talking: false, spellEnd: 0, loud: rand(0.04, 0.09) };
      });
      return {
        tick: (t) => {
          if (this.beds.crowd && this.beds.crowd.target === 0) return;
          for (const v of voices) {
            if (t < v.next) continue;
            if (!v.talking) { v.talking = true; v.spellEnd = t + rand(1, 4); }
            if (t > v.spellEnd) { v.talking = false; v.next = t + rand(0.5, 3); continue; }
            // one syllable
            const [a, b] = pick(VOWELS);
            const syl = rand(0.12, 0.26);
            v.f1.frequency.setTargetAtTime(a, t, 0.03);
            v.f2.frequency.setTargetAtTime(b, t, 0.03);
            v.osc.frequency.setTargetAtTime(v.base * rand(0.9, 1.2), t, 0.05);
            v.gate.gain.setTargetAtTime(v.loud * rand(0.6, 1.2), t, 0.02);
            v.gate.gain.setTargetAtTime(0, t + syl * 0.6, 0.04);
            v.next = t + syl;
          }
          // the occasional laugh-like burst of a voice
          if (Math.random() < 0.004) {
            const v = pick(voices);
            v.osc.frequency.setTargetAtTime(v.base * 1.6, t, 0.05);
            v.osc.frequency.setTargetAtTime(v.base, t + 0.6, 0.2);
          }
        },
      };
    });
  }

  makeRoom() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140;
      const g = ctx.createGain(); g.gain.value = 0.7;
      this.noiseSource('brown').connect(lp).connect(g).connect(out);
      const air = ctx.createBiquadFilter(); air.type = 'bandpass'; air.frequency.value = 350; air.Q.value = 0.5;
      const ag = ctx.createGain(); ag.gain.value = 0.06;
      this.noiseSource('pink').connect(air).connect(ag).connect(out);
    });
  }

  // ---- synthesized stand-ins for the newer beds. Recordings normally replace
  // these; they only need to suggest the place if a file fails to load.

  // A steady filtered noise, for beds that only need a rough stand-in.
  makeNoiseBed(kind, type, freq, q, gain) {
    const ctx = this.ctx;
    return this.bed((out) => {
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = gain;
      this.noiseSource(kind).connect(f).connect(g).connect(out);
    });
  }

  // Electrical and machine hum: mains harmonics over a low rumble.
  makeHum() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const g = ctx.createGain(); g.gain.value = 0.5;
      this.noiseSource('brown').connect(lp).connect(g).connect(out);
      for (const [f, a] of [[60, 0.05], [120, 0.04], [180, 0.015]]) {
        const o = ctx.createOscillator(); o.frequency.value = f;
        const og = ctx.createGain(); og.gain.value = a;
        o.connect(og).connect(out); o.start();
      }
    });
  }

  // Distant traffic: low rumble with cars swelling past now and then.
  makeCity() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260;
      const rumble = ctx.createGain(); rumble.gain.value = 0.7;
      this.noiseSource('brown').connect(lp).connect(rumble).connect(out);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.8;
      const pass = ctx.createGain(); pass.gain.value = 0.05;
      const pan = ctx.createStereoPanner();
      this.noiseSource('pink').connect(bp).connect(pass).connect(pan).connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || this.beds.city?.target === 0) return;
          const dur = rand(2.5, 5), side = Math.random() < 0.5 ? -1 : 1;
          pass.gain.setTargetAtTime(rand(0.15, 0.35), t, dur / 4);
          pass.gain.setTargetAtTime(0.05, t + dur / 2, dur / 4);
          pan.pan.setValueAtTime(-0.7 * side, t); pan.pan.linearRampToValueAtTime(0.7 * side, t + dur);
          next = t + dur + rand(0.5, 4);
        },
      };
    });
  }

  // Inside a moving car: engine drone and tyre roar.
  makeCar() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 140;
      const drone = ctx.createGain(); drone.gain.value = 1.0;
      this.noiseSource('brown').connect(lp).connect(drone).connect(out);
      const road = ctx.createBiquadFilter(); road.type = 'lowpass'; road.frequency.value = 700;
      const roadG = ctx.createGain(); roadG.gain.value = 0.12;
      this.noiseSource('pink').connect(road).connect(roadG).connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next) return;
          road.frequency.setTargetAtTime(rand(550, 900), t, 2);
          next = t + rand(3, 6);
        },
      };
    });
  }

  // On a train: rumble plus the clack of wheels over rail joints.
  makeTrain() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220;
      const g = ctx.createGain(); g.gain.value = 0.9;
      this.noiseSource('brown').connect(lp).connect(g).connect(out);
      const clacks = ctx.createGain(); clacks.connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || this.beds.train?.target === 0) return;
          for (const d of [0, 0.13]) this.click(clacks, t + d, 0.05, rand(300, 500), 0.5);
          next = t + 1.05;
        },
      };
    });
  }

  // Cafe or restaurant: soft murmur and the odd cup or glass.
  makeCafe() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 550; bp.Q.value = 0.9;
      const murmur = ctx.createGain(); murmur.gain.value = 0.35;
      this.noiseSource('pink').connect(bp).connect(murmur).connect(out);
      const dishes = ctx.createGain(); dishes.gain.value = 0.04; dishes.connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || this.beds.cafe?.target === 0) return;
          murmur.gain.setTargetAtTime(rand(0.25, 0.45), t, 1);
          const f = rand(2000, 3500);
          for (const [ratio, amp] of [[1, 1], [1.5, 0.4]]) {
            const o = ctx.createOscillator(); o.frequency.value = f * ratio;
            const e = ctx.createGain(); e.gain.setValueAtTime(amp, t); e.gain.exponentialRampToValueAtTime(0.0005, t + 0.25);
            o.connect(e).connect(dishes); o.start(t); o.stop(t + 0.3);
          }
          next = t + rand(2, 7);
        },
      };
    });
  }

  // Daytime birdsong: scattered short chirps.
  makeBirds() {
    const ctx = this.ctx;
    return this.bed((out) => {
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || this.beds.birds?.target === 0) return;
          const top = rand(2500, 5000), n = Math.floor(rand(1, 5)), pan = ctx.createStereoPanner();
          pan.pan.value = rand(-0.8, 0.8); pan.connect(out);
          for (let i = 0; i < n; i++) {
            const s = t + i * rand(0.08, 0.16);
            const o = ctx.createOscillator();
            const g = ctx.createGain(); g.gain.value = 0;
            o.frequency.setValueAtTime(top, s); o.frequency.exponentialRampToValueAtTime(top * rand(0.6, 1.3), s + 0.07);
            g.gain.linearRampToValueAtTime(0.12, s + 0.01); g.gain.linearRampToValueAtTime(0, s + 0.08);
            o.connect(g).connect(pan); o.start(s); o.stop(s + 0.1);
          }
          setTimeout(() => pan.disconnect(), 2000);
          next = t + rand(0.4, 2.5);
        },
      };
    });
  }

  // A brook or stream: bubbling band of noise.
  makeStream() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1200; bp.Q.value = 1.2;
      const g = ctx.createGain(); g.gain.value = 0.5;
      this.noiseSource('white').connect(bp).connect(g).connect(out);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500;
      const body = ctx.createGain(); body.gain.value = 0.3;
      this.noiseSource('pink').connect(lp).connect(body).connect(out);
      let next = 0;
      return {
        tick: (t) => {
          if (t < next || this.beds.stream?.target === 0) return;
          bp.frequency.setTargetAtTime(rand(700, 2000), t, 0.08);
          g.gain.setTargetAtTime(rand(0.3, 0.6), t, 0.1);
          next = t + rand(0.1, 0.3);
        },
      };
    });
  }

  // Night outdoors: crickets.
  makeNight() {
    const ctx = this.ctx;
    return this.bed((out) => {
      const voices = [0, 1, 2].map(() => {
        const o = ctx.createOscillator(); o.frequency.value = rand(4200, 5200);
        const g = ctx.createGain(); g.gain.value = 0;
        const pan = ctx.createStereoPanner(); pan.pan.value = rand(-0.8, 0.8);
        o.connect(g).connect(pan).connect(out); o.start();
        return { g, next: rand(0, 1) };
      });
      return {
        tick: (t) => {
          if (this.beds.night?.target === 0) return;
          for (const v of voices) {
            if (t < v.next) continue;
            for (let i = 0; i < 3; i++) { // one chirp is three quick pulses
              const s = t + i * 0.045;
              v.g.gain.setValueAtTime(0, s); v.g.gain.linearRampToValueAtTime(0.05, s + 0.01);
              v.g.gain.linearRampToValueAtTime(0, s + 0.035);
            }
            v.next = t + rand(0.5, 1.2);
          }
        },
      };
    });
  }

  makePad(chord, intensity) {
    const ctx = this.ctx;
    const gain = ctx.createGain(); gain.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.value = chord.cutoff * (0.7 + intensity * 0.6); lp.Q.value = 0.5;
    let trem = null;
    const sum = ctx.createGain(); sum.gain.value = 1 / chord.notes.length;
    if (chord.tremolo) {
      trem = ctx.createOscillator(); trem.frequency.value = chord.tremolo;
      const depth = ctx.createGain(); depth.gain.value = 0.35 / chord.notes.length;
      trem.connect(depth).connect(sum.gain); trem.start();
    }
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoDepth = ctx.createGain(); lfoDepth.gain.value = chord.cutoff * 0.25;
    lfo.connect(lfoDepth).connect(lp.frequency); lfo.start();
    sum.connect(lp).connect(gain);
    const oscs = [];
    for (const f of chord.notes) {
      for (const detune of [-6, 6]) {
        const o = ctx.createOscillator(); o.type = chord.wave; o.frequency.value = f; o.detune.value = detune;
        o.connect(sum); o.start(); oscs.push(o);
      }
    }
    return { gain, stop: () => { for (const o of [...oscs, lfo, trem].filter(Boolean)) o.stop(); gain.disconnect(); } };
  }

  // ---------- one-shots ----------
  click(dest, when, dur, freq, amp) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.noise.white;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(amp, when); g.gain.exponentialRampToValueAtTime(0.001, when + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(when, rand(0, 7), dur + 0.02);
  }

  oneshotOut(panRange = 0.8, gainValue = 1) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.value = gainValue * (0.6 + 0.6 * (this.scene?.intensity ?? 0.5)) * (this.cueBoost ? 1.6 : 1);
    const p = ctx.createStereoPanner(); p.pan.value = rand(-panRange, panRange);
    g.connect(p).connect(this.effectsBus);
    setTimeout(() => { g.disconnect(); p.disconnect(); }, 12000);
    return g;
  }

  playOneshot(type, when, cue = false) {
    const fn = this.oneshots[type];
    // Some sounds (animals, engines) have no synthesized version: they play the
    // recording even when recorded sounds are switched off, or nothing at all.
    const rec = (this.useRecorded || !fn) && this.recorded.oneshots[type];
    if (!fn && !rec) return;
    this.cueBoost = cue; // phrase cues are a little louder than background one-shots
    if (rec) this.playRecorded(rec, when); else fn.call(this, when);
    this.cueBoost = false;
    this.lastEvent = { type, at: Date.now(), cue };
    if (cue) this.cueHistory.push(type);
    this.emit();
  }

  // Play a cue right now (used for phrase cues and taps). Returns false if muted.
  playCue(type) {
    if (!this.ctx || !this.enabled || !this.active || this.ctx.state !== 'running') return false;
    this.playOneshot(type, this.ctx.currentTime + 0.02, true);
    return true;
  }

  oneshots = {
    gull(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.9, 0.12);
      const calls = Math.floor(rand(1, 4));
      for (let i = 0; i < calls; i++) {
        const t = when + i * rand(0.35, 0.5);
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 3;
        const g = ctx.createGain(); g.gain.value = 0;
        const top = rand(1700, 2300);
        o.frequency.setValueAtTime(top * 0.8, t);
        o.frequency.linearRampToValueAtTime(top, t + 0.06);
        o.frequency.exponentialRampToValueAtTime(top * 0.55, t + 0.32);
        g.gain.linearRampToValueAtTime(1, t + 0.03);
        g.gain.setTargetAtTime(0, t + 0.22, 0.05);
        o.connect(bp).connect(g).connect(out); o.start(t); o.stop(t + 0.5);
      }
    },
    bell(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.6, 0.1);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2500; lp.connect(out);
      const f = rand(560, 720);
      for (const strike of [0, 0.45]) {
        for (const [ratio, amp, decay] of [[1, 1, 3], [2.0, 0.5, 2], [2.76, 0.35, 1.5], [5.4, 0.2, 0.8], [8.9, 0.1, 0.5]]) {
          const o = ctx.createOscillator(); o.frequency.value = f * ratio;
          const g = ctx.createGain(); const t = when + strike;
          g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.005);
          g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
          o.connect(g).connect(lp); o.start(t); o.stop(t + decay + 0.1);
        }
      }
    },
    creak(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.8, 0.22);
      const dur = rand(0.5, 1.3);
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      const r = rand(18, 40);
      o.frequency.setValueAtTime(r, when);
      o.frequency.linearRampToValueAtTime(r * rand(0.6, 1.8), when + dur);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 9;
      const c = rand(500, 1100);
      bp.frequency.setValueAtTime(c, when); bp.frequency.linearRampToValueAtTime(c * rand(0.8, 1.3), when + dur);
      const g = ctx.createGain(); g.gain.value = 0;
      g.gain.linearRampToValueAtTime(1, when + dur * 0.3);
      g.gain.linearRampToValueAtTime(0, when + dur);
      o.connect(bp).connect(g).connect(out); o.start(when); o.stop(when + dur + 0.05);
    },
    clink(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.8, 0.05);
      const f = rand(2400, 3600);
      for (const t of [when, when + rand(0.08, 0.2)]) {
        for (const [ratio, amp] of [[1, 1], [1.47, 0.5], [2.09, 0.3]]) {
          const o = ctx.createOscillator(); o.frequency.value = f * ratio;
          const g = ctx.createGain(); g.gain.setValueAtTime(amp, t); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.35);
          o.connect(g).connect(out); o.start(t); o.stop(t + 0.4);
        }
      }
    },
    door(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.5, 0.6);
      const src = this.noiseSource('brown');
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const shut = when + 0.9; // hinge creak first, then the door bangs shut
      const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, shut);
      g.gain.linearRampToValueAtTime(1.2, shut + 0.01); g.gain.exponentialRampToValueAtTime(0.001, shut + 0.6);
      src.connect(lp).connect(g).connect(out); src.stop(shut + 0.7);
      this.click(out, shut, 0.03, 1200, 0.4);
      this.oneshots.creak.call(this, when);
    },
    thunder(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.6, 0.9);
      const dur = rand(4, 7);
      const src = this.noiseSource('brown');
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900, when); lp.frequency.exponentialRampToValueAtTime(90, when + dur);
      const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + 0.15);
      let t = when + 0.3;
      while (t < when + dur * 0.7) { g.gain.linearRampToValueAtTime(rand(0.4, 1), t); t += rand(0.3, 0.9); }
      g.gain.linearRampToValueAtTime(0, when + dur);
      src.connect(lp).connect(g).connect(out); src.stop(when + dur + 0.1);
    },
    gust(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.7, 0.8);
      const src = ctx.createBufferSource(); src.buffer = this.noise.pink;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4;
      bp.frequency.setValueAtTime(500, when); bp.frequency.linearRampToValueAtTime(1100, when + 1.2);
      bp.frequency.linearRampToValueAtTime(600, when + 3);
      const g = ctx.createGain(); g.gain.value = 0; g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + 1); g.gain.linearRampToValueAtTime(0, when + 3);
      src.connect(bp).connect(g).connect(out); src.start(when, rand(0, 4), 3.1);
    },
    footsteps(when) {
      const out = this.oneshotOut(0.9, 0.5);
      const steps = Math.floor(rand(4, 9)), gap = rand(0.45, 0.6), tone = rand(250, 600);
      for (let i = 0; i < steps; i++) {
        const fade = 1 - Math.abs(i - steps / 2) / steps; // approach and recede
        this.click(out, when + i * gap + rand(-0.03, 0.03), 0.07, tone, 0.5 * fade);
      }
    },
    knock(when) {
      const out = this.oneshotOut(0.4, 0.5);
      const n = Math.floor(rand(2, 5)), gap = rand(0.18, 0.3);
      for (let i = 0; i < n; i++) this.click(out, when + i * gap, 0.06, rand(180, 260), 0.9);
    },
    clock(when) {
      const out = this.oneshotOut(0.3, 0.2);
      for (let i = 0; i < 6; i++) this.click(out, when + i * 0.5, 0.012, i % 2 ? 2600 : 3200, 0.6);
    },
    typing(when) {
      const out = this.oneshotOut(0.3, 0.2);
      let t = when;
      for (let i = 0; i < 18; i++) { this.click(out, t, 0.02, rand(1800, 3000), rand(0.3, 0.6)); t += rand(0.07, 0.22); }
    },
    glass(when) {
      this.oneshots.clink.call(this, when);
      const out = this.oneshotOut(0.5, 0.25);
      for (let i = 0; i < 10; i++) this.click(out, when + rand(0, 0.4), rand(0.01, 0.04), rand(3000, 7000), rand(0.2, 0.7));
    },
    carhorn(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.7, 0.08);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2000; lp.connect(out);
      const dur = rand(0.3, 0.8);
      for (const f of [400, 500]) {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f;
        const g = ctx.createGain(); g.gain.setValueAtTime(0, when);
        g.gain.linearRampToValueAtTime(0.5, when + 0.02); g.gain.setValueAtTime(0.5, when + dur);
        g.gain.linearRampToValueAtTime(0, when + dur + 0.05);
        o.connect(g).connect(lp); o.start(when); o.stop(when + dur + 0.1);
      }
    },
    siren(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.6, 0.06);
      const o = ctx.createOscillator(); o.type = 'triangle';
      for (let i = 0; i < 3; i++) {
        o.frequency.setValueAtTime(650, when + i * 1.6);
        o.frequency.linearRampToValueAtTime(1300, when + i * 1.6 + 0.8);
        o.frequency.linearRampToValueAtTime(650, when + i * 1.6 + 1.6);
      }
      const g = ctx.createGain(); g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(1, when + 1.5); g.gain.linearRampToValueAtTime(0, when + 4.8);
      o.connect(g).connect(out); o.start(when); o.stop(when + 5);
    },
    // A patient monitor: four short sine beeps, one a second.
    monitor(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.2, 0.05);
      for (let i = 0; i < 4; i++) {
        const t = when + i * 0.95;
        const o = ctx.createOscillator(); o.frequency.value = 960;
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.6, t + 0.005); g.gain.setValueAtTime(0.6, t + 0.12);
        g.gain.linearRampToValueAtTime(0, t + 0.14);
        o.connect(g).connect(out); o.start(t); o.stop(t + 0.16);
      }
    },
    churchbells(when) {
      const ctx = this.ctx, out = this.oneshotOut(0.5, 0.08);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800; lp.connect(out);
      const base = rand(280, 360);
      for (let s = 0; s < 4; s++) {
        const f = base * [1, 1.122, 1.26, 1][s], t = when + s * 0.9;
        for (const [ratio, amp, decay] of [[0.5, 0.6, 4], [1, 1, 3], [1.2, 0.4, 2], [2, 0.3, 1.5], [2.5, 0.15, 1]]) {
          const o = ctx.createOscillator(); o.frequency.value = f * ratio;
          const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.005);
          g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
          o.connect(g).connect(lp); o.start(t); o.stop(t + decay + 0.1);
        }
      }
    },
  };
}
