// Music and sound effects for Hexapolis. Everything is synthesized with the
// WebAudio API — there are no audio files.
//
// Layout of this file:
//   1. Pure helpers (chord progression, note picking, patterns). They touch no
//      WebAudio node, so they run in Node and are unit-tested.
//   2. AudioEngine: lazy AudioContext, master gain -> compressor -> destination,
//      a lookahead scheduler for the generative town theme, and sound effects
//      driven by the event bus.
//
// The engine never throws. Without WebAudio (Node tests, old browsers) every
// method is a no-op and `started` stays false.

import { makeRng } from '../sim/core.js';

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

export const BPM = 84;                    // calm town tempo
export const STEPS_PER_BAR = 16;          // the grid is 16th notes
export const BARS_PER_CHORD = 2;          // 2 bars per chord
export const STEP_DUR = 60 / BPM / 4;     // seconds per 16th note
export const MASTER_GAIN = 0.25;          // keeps the whole mix quiet
export const MAX_SFX_PER_SEC = 12;        // mass zoning must not become noise
export const LOOKAHEAD = 0.25;            // seconds of notes booked ahead

// Moods accepted by setMood().
export const MOODS = Object.freeze(['calm', 'busy', 'night']);

// I - vi - IV - V in C major, all diatonic (white keys only), 7th chords so
// the arpeggios have some colour. `root` is the bass note (MIDI), `intervals`
// are semitones above it.
export const PROGRESSION = Object.freeze([
  Object.freeze({ name: 'Imaj7', root: 48, intervals: Object.freeze([0, 4, 7, 11]) }), // Cmaj7
  Object.freeze({ name: 'vi7', root: 45, intervals: Object.freeze([0, 3, 7, 10]) }),   // Am7
  Object.freeze({ name: 'IVmaj7', root: 41, intervals: Object.freeze([0, 4, 7, 11]) }),// Fmaj7
  Object.freeze({ name: 'V7', root: 43, intervals: Object.freeze([0, 4, 7, 10]) }),   // G7
]);

// Bell melody notes: C major pentatonic (C D E G A) over two octaves.
export const BELL_RANGE = Object.freeze([72, 74, 76, 79, 81, 84, 86, 88, 91, 93]);

// Arpeggio shape over the 8 chord tones: up, then down, without repeating
// the top and bottom notes. The engine cycles through it.
export const ARP_PATTERN = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]);

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// The 8 notes an arpeggio plays for a chord: two octaves, starting one octave
// above the bass root. Cmaj7 -> C4 E4 G4 B4 C5 E5 G5 B5.
export function chordTones(chord) {
  const base = chord.root + 12;
  const tones = [];
  for (const iv of chord.intervals) tones.push(base + iv);
  for (const iv of chord.intervals) tones.push(base + 12 + iv);
  return tones;
}

// Pure state machine for the harmony. `state` is `{ chordIndex }` (the chord
// that just finished); pass `{}` or nothing to get the first chord. Returns a
// new `{ chord, chordIndex }` and never mutates its input.
export function nextChord(state) {
  const s = state && typeof state === 'object' ? state : {};
  const prev = Number.isInteger(s.chordIndex) ? s.chordIndex : -1;
  const chordIndex = (prev + 1) % PROGRESSION.length;
  return { chord: PROGRESSION[chordIndex], chordIndex };
}

// Pick a bell note from the pentatonic scale. Notes that belong to the current
// chord are preferred (they always sound consonant), the rest keeps the melody
// moving. `avoid` (a MIDI note) is left out when that is possible.
export function pickBellNote(rng = Math.random, chord = null, avoid = null) {
  const r = typeof rng === 'function' ? rng : Math.random;
  let pool = BELL_RANGE;
  if (chord) {
    const pitchClasses = new Set(chordTones(chord).map((n) => n % 12));
    const consonant = BELL_RANGE.filter((n) => pitchClasses.has(n % 12));
    if (consonant.length && r() < 0.75) pool = consonant;
  }
  if (typeof avoid === 'number' && pool.length > 1) {
    pool = pool.filter((n) => n !== avoid);
  }
  const i = Math.floor(r() * pool.length) % pool.length;
  return pool[i];
}

// Per-mood patterns over one bar (16 steps). `arpShift` moves the arpeggio
// down an octave at night; `percSteps`/`hatSteps` only exist in 'busy'.
const PATTERNS = new Map([
  ['calm', Object.freeze({
    mood: 'calm',
    arpSteps: Object.freeze([0, 2, 4, 6, 8, 10, 12, 14]), // 8th notes
    arpGain: 0.16,
    arpDecay: 0.6,
    arpShift: 0,
    bassGain: 0.32,
    percSteps: Object.freeze([]),
    percGain: 0,
    hatSteps: Object.freeze([]),
    hatGain: 0,
    bellChance: 0.45,
    bellGain: 0.13,
    bellSteps: Object.freeze([0, 4, 8, 12]),
  })],
  ['busy', Object.freeze({
    mood: 'busy',
    arpSteps: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]), // 16th notes
    arpGain: 0.12,
    arpDecay: 0.35,
    arpShift: 0,
    bassGain: 0.36,
    percSteps: Object.freeze([0, 4, 8, 12]),   // soft tick on every beat
    percGain: 0.09,
    hatSteps: Object.freeze([2, 6, 10, 14]),    // quieter offbeat ticks
    hatGain: 0.05,
    bellChance: 0.5,
    bellGain: 0.13,
    bellSteps: Object.freeze([0, 4, 8, 12]),
  })],
  ['night', Object.freeze({
    mood: 'night',
    arpSteps: Object.freeze([0, 8]),            // half notes
    arpGain: 0.18,
    arpDecay: 0.9,
    arpShift: -12,                              // lower and sparser
    bassGain: 0.28,
    percSteps: Object.freeze([]),
    percGain: 0,
    hatSteps: Object.freeze([]),
    hatGain: 0,
    bellChance: 0.18,
    bellGain: 0.1,
    bellSteps: Object.freeze([0, 8]),
  })],
]);

// Unknown moods fall back to 'calm' so setMood() can never break the music.
export function patternFor(mood) {
  return PATTERNS.get(mood) || PATTERNS.get('calm');
}

// Arpeggio tones per chord, precomputed (chordTones() is pure but allocates).
const CHORD_TONES = PROGRESSION.map(chordTones);

// ---------------------------------------------------------------------------
// AudioEngine
// ---------------------------------------------------------------------------

function audioContextClass() {
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

export class AudioEngine {
  // `seed` makes the melody reproducible (handy for tests); the game uses the
  // default and gets the same tune every run, which keeps it familiar.
  constructor(bus, { seed = 7 } = {}) {
    this.bus = bus;
    this.started = false;
    this.muted = false;       // everything off (the mute button)
    this.musicOn = true;      // town theme
    this.sfxOn = true;        // build/demolish/alert/month effects
    this.volume = 1;
    this.mood = 'calm';

    // WebAudio graph, built lazily by ensureStarted().
    this.ctx = null;
    this.master = null;
    this.comp = null;
    this.reverb = null;

    this._rng = makeRng(seed);
    this._noiseBuf = null;
    this._chordState = {};      // { chord, chordIndex } from nextChord()
    this._arpIndex = 0;
    this._lastBell = null;
    this._step = 0;
    this._nextStepTime = 0;
    this._timer = null;
    this._sfxTimes = [];        // Date.now() of recent sfx, for the rate limit
    this._offs = [];            // bus unsubscribe functions
    this._onVisibility = null;

    this._bindBus();
  }

  // ---- bus wiring ---------------------------------------------------------

  _bindBus() {
    const bus = this.bus;
    if (!bus || typeof bus.on !== 'function') return;
    const on = (type, fn) => {
      try {
        const off = bus.on(type, fn);
        if (typeof off === 'function') this._offs.push(off);
      } catch {
        /* a broken bus must not break the game */
      }
    };
    on('built', () => this._sfx('built'));
    on('demolished', () => this._sfx('demolished'));
    on('levelup', () => this._sfx('levelup'));
    on('alert', (p) => this._sfxAlert(p));
    on('month', () => this._sfx('month'));
  }

  // ---- lifecycle ----------------------------------------------------------

  // Call from a user gesture: browsers block audio before one. Idempotent,
  // and a no-op when WebAudio is missing.
  ensureStarted() {
    if (this.started) {
      this._resume();
      return;
    }
    const Ctx = audioContextClass();
    if (!Ctx) return; // no WebAudio: stay silent, never throw
    try {
      const ctx = new Ctx();

      // master gain -> compressor -> destination
      const master = ctx.createGain();
      master.gain.value = this._targetGain();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 20;
      comp.ratio.value = 3;
      comp.attack.value = 0.01;
      comp.release.value = 0.25;
      master.connect(comp);
      comp.connect(ctx.destination);

      // A small synthesized hall for plucks and bells.
      const convolver = ctx.createConvolver();
      convolver.buffer = this._impulse(ctx, 1.8, 2.6);
      const reverb = ctx.createGain();
      reverb.gain.value = 0.3;
      reverb.connect(convolver);
      convolver.connect(comp);

      // Effects get their own gain so the music switch leaves them alone.
      const sfx = ctx.createGain();
      sfx.gain.value = MASTER_GAIN * this.volume;
      sfx.connect(comp);

      this.ctx = ctx;
      this.master = master;
      this.sfxGain = sfx;
      this.comp = comp;
      this.reverb = reverb;
      this._noiseBuf = this._noiseBuffer(ctx, 0.3);
      this.started = true;
      this._resume();
      this._startScheduler();
      this._listenVisibility();
    } catch {
      // Half-built graph: throw it away so a later call can retry.
      this.ctx = null;
      this.master = null;
      this.sfxGain = null;
      this.comp = null;
      this.reverb = null;
      this._noiseBuf = null;
      this.started = false;
    }
  }

  // Stop the scheduler, unsubscribe from the bus and close the context.
  dispose() {
    this._stopScheduler();
    for (const off of this._offs) {
      try { off(); } catch { /* ignore */ }
    }
    this._offs = [];
    if (this._onVisibility && typeof document !== 'undefined') {
      try { document.removeEventListener('visibilitychange', this._onVisibility); } catch { /* ignore */ }
      this._onVisibility = null;
    }
    try {
      const p = this.ctx && this.ctx.close && this.ctx.close();
      // close() rejects if the context is already closed; that is fine.
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
    this.ctx = null;
    this.master = null;
    this.sfxGain = null;
    this.comp = null;
    this.reverb = null;
    this._noiseBuf = null;
    this.started = false;
  }

  _resume() {
    const ctx = this.ctx;
    if (!ctx || typeof ctx.resume !== 'function') return;
    try {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
  }

  _startScheduler() {
    if (this._timer || !this.ctx) return;
    this._nextStepTime = this.ctx.currentTime + 0.1;
    this._timer = setInterval(() => this._schedule(), 60);
    // In Node (tests) an unref'd timer does not keep the process alive.
    if (this._timer && typeof this._timer.unref === 'function') this._timer.unref();
  }

  _stopScheduler() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  // Hidden tabs throttle timers below the lookahead, which would leave gaps.
  // Stop booking notes while hidden and re-anchor when the page is back.
  _listenVisibility() {
    if (typeof document === 'undefined' || this._onVisibility) return;
    this._onVisibility = () => {
      if (!this.started) return;
      this._stopScheduler();
      if (!document.hidden) {
        this._resume(); // the browser may have suspended the context
        this._startScheduler();
      }
    };
    try { document.addEventListener('visibilitychange', this._onVisibility); } catch { /* ignore */ }
  }

  // ---- volume / mood ------------------------------------------------------

  // 0..1, clamped. Applied to the master gain with a short fade.
  setVolume(v) {
    const n = Number(v);
    if (Number.isFinite(n)) this.volume = Math.min(1, Math.max(0, n));
    this._applyGain();
  }

  toggleMute() {
    this.muted = !this.muted;
    this._applyGain();
    return this.muted;
  }

  // Music and effects have their own switches (player settings). The mute
  // button still silences everything at once.
  setMusicEnabled(on) {
    this.musicOn = on !== false;
    this._applyGain();
    return this.musicOn;
  }

  setSfxEnabled(on) {
    this.sfxOn = on !== false;
    this._applyGain();
    return this.sfxOn;
  }

  // Which sound groups are currently audible.
  enabled() {
    return { music: !this.muted && this.musicOn, sfx: !this.muted && this.sfxOn };
  }

  // 'calm' (default), 'busy' (light percussion, faster arpeggio) or
  // 'night' (sparser, an octave lower). Unknown names fall back to 'calm'.
  setMood(mood) {
    this.mood = patternFor(mood).mood;
    return this.mood;
  }

  _targetGain() {
    return this.muted || !this.musicOn ? 0 : this.volume * MASTER_GAIN;
  }

  _applyGain() {
    if (!this.master || !this.ctx) return;
    const music = this._targetGain();
    const sfx = this.muted || !this.sfxOn ? 0 : this.volume * MASTER_GAIN;
    this._setGain(this.master.gain, music);
    if (this.sfxGain) this._setGain(this.sfxGain.gain, sfx);
  }

  // Ramp when the audio clock runs (no clicks); write directly when it is
  // suspended, because a scheduled ramp only starts once the clock moves.
  _setGain(param, v) {
    try {
      if (this.ctx.state === 'running') param.setTargetAtTime(v, this.ctx.currentTime, 0.03);
      else param.value = v;
    } catch {
      try { param.value = v; } catch { /* ignore */ }
    }
  }

  // ---- generative music ---------------------------------------------------

  // Book every step that falls inside the lookahead window. Runs on a timer;
  // the notes themselves are scheduled on the AudioContext clock.
  _schedule() {
    const ctx = this.ctx;
    if (!ctx || !this.started) return;
    try {
      const horizon = ctx.currentTime + LOOKAHEAD;
      let guard = 0;
      while (this._nextStepTime < horizon && guard++ < 128) {
        this._playStep(this._step, this._nextStepTime);
        this._nextStepTime += STEP_DUR;
        this._step++;
      }
    } catch {
      /* one bad note must not stop the music */
    }
  }

  // Play one 16th-note step at AudioContext time `time`. Never throws: the
  // scheduler must keep advancing even if one note fails.
  _playStep(step, time) {
    try {
      this._playStepInner(step, time);
    } catch {
      /* skip the note, keep the music going */
    }
  }

  _playStepInner(step, time) {
    if (!this.ctx || !this.master) return;
    const stepInBar = step % STEPS_PER_BAR;
    const bar = Math.floor(step / STEPS_PER_BAR);
    const pat = patternFor(this.mood);

    // New chord every BARS_PER_CHORD bars.
    if (stepInBar === 0 && bar % BARS_PER_CHORD === 0) {
      this._chordState = nextChord(this._chordState);
    }
    const chord = this._chordState.chord || PROGRESSION[0];
    const tones = CHORD_TONES[this._chordState.chordIndex] || CHORD_TONES[0];

    if (stepInBar === 0) {
      this._bass(chord, time, pat);
      // A bell now and then; booked straight away for a beat in this bar.
      if (this._rng() < pat.bellChance) {
        const at = pat.bellSteps[Math.floor(this._rng() * pat.bellSteps.length) % pat.bellSteps.length];
        const note = pickBellNote(this._rng, chord, this._lastBell);
        this._lastBell = note;
        this._bell(note, time + at * STEP_DUR, pat.bellGain);
      }
    }

    if (pat.arpSteps.includes(stepInBar)) {
      const idx = ARP_PATTERN[this._arpIndex % ARP_PATTERN.length];
      this._arpIndex++;
      const midi = tones[idx % tones.length] + pat.arpShift;
      // Alternate the plucks left/right a little for width.
      const pan = this._arpIndex % 2 === 0 ? 0.25 : -0.25;
      this._tone({
        type: 'triangle', freq: midiToFreq(midi), time,
        dur: pat.arpDecay, gain: pat.arpGain, filter: 2200, wet: true, pan,
      });
    }

    if (pat.percSteps.includes(stepInBar)) this._tick(time, pat.percGain, 7000);
    if (pat.hatSteps.includes(stepInBar)) this._tick(time, pat.hatGain, 9000);
  }

  // One soft bass note per bar, an octave below the arpeggio.
  _bass(chord, time, pat) {
    const f = midiToFreq(chord.root);
    this._tone({ type: 'sine', freq: f, time, dur: 1.6, gain: pat.bassGain, attack: 0.02, filter: 500 });
    this._tone({ type: 'triangle', freq: f, time, dur: 1.2, gain: pat.bassGain * 0.35, attack: 0.01, filter: 300 });
  }

  // Sine partials with long decays: a small bell, sent to the reverb.
  _bell(midi, time, gain) {
    const f = midiToFreq(midi);
    this._tone({ type: 'sine', freq: f, time, dur: 2.0, gain, attack: 0.003, wet: true, pan: 0.2 });
    this._tone({ type: 'sine', freq: f * 2, time, dur: 1.3, gain: gain * 0.4, attack: 0.003, wet: true, pan: -0.2 });
    this._tone({ type: 'sine', freq: f * 2.76, time, dur: 0.8, gain: gain * 0.2, attack: 0.002, wet: true });
    this._tone({ type: 'sine', freq: f * 0.5, time, dur: 1.6, gain: gain * 0.25, attack: 0.01 });
  }

  _tick(time, gain, highpass) {
    this._noise({ time, dur: 0.05, gain, filter: highpass, filterType: 'highpass', q: 0.7 });
  }

  // ---- sound effects ------------------------------------------------------

  // Rate-limited dispatcher: at most MAX_SFX_PER_SEC effects per second.
  _sfx(name) {
    if (!this.sfxOn || this.muted) return;
    if (!this._allowSfx()) return;
    try {
      if (name === 'built') this._sfxBuilt();
      else if (name === 'demolished') this._sfxDemolished();
      else if (name === 'levelup') this._sfxLevelup();
      else if (name === 'month') this._sfxMonth();
    } catch {
      /* audio problems must never surface in the game */
    }
  }

  _sfxAlert(payload) {
    if (!payload || payload.level !== 'bad') return; // only real trouble warns
    if (!this.sfxOn || this.muted) return;
    if (!this._allowSfx()) return;
    try {
      const t = this.ctx.currentTime;
      // Two soft low notes, the second a little lower: a subtle "uh-oh".
      this._tone({ type: 'sine', freq: 196, freqEnd: 185, time: t, dur: 0.22, gain: 0.28, attack: 0.01, filter: 700 });
      this._tone({ type: 'sine', freq: 147, freqEnd: 138, time: t + 0.3, dur: 0.3, gain: 0.3, attack: 0.01, filter: 600 });
    } catch {
      /* ignore */
    }
  }

  _allowSfx() {
    if (!this.started || !this.ctx) return false;
    const now = Date.now();
    this._sfxTimes = this._sfxTimes.filter((t) => now - t < 1000);
    if (this._sfxTimes.length >= MAX_SFX_PER_SEC) return false;
    this._sfxTimes.push(now);
    return true;
  }

  // Soft wooden "thock": a band-passed noise click over a low sine blip.
  _sfxBuilt() {
    const t = this.ctx.currentTime;
    const jitter = 0.96 + this._rng() * 0.08; // a little variation
    this._noise({ sfx: true, time: t, dur: 0.07, gain: 0.35, filter: 1400, filterType: 'bandpass', q: 1.2 });
    this._tone({ sfx: true, type: 'sine', freq: 210 * jitter, freqEnd: 150 * jitter, time: t, dur: 0.12, gain: 0.4, attack: 0.002 });
    this._tone({ sfx: true, type: 'triangle', freq: 105 * jitter, time: t, dur: 0.09, gain: 0.18, attack: 0.002, filter: 600 });
  }

  // Lower crunch: filtered noise plus a sine dropping in pitch.
  _sfxDemolished() {
    const t = this.ctx.currentTime;
    this._noise({ sfx: true, time: t, dur: 0.28, gain: 0.4, filter: 700, filterType: 'lowpass', q: 0.8 });
    this._noise({ sfx: true, time: t + 0.02, dur: 0.18, gain: 0.25, filter: 250, filterType: 'lowpass' });
    this._tone({ sfx: true, type: 'sine', freq: 130, freqEnd: 45, time: t, dur: 0.25, gain: 0.35, attack: 0.004 });
  }

  // Rising two-note chime (C5 then G5) with a quiet octave sparkle.
  _sfxLevelup() {
    const t = this.ctx.currentTime;
    this._tone({ sfx: true, type: 'sine', freq: midiToFreq(72), time: t, dur: 0.7, gain: 0.22, wet: true });
    this._tone({ sfx: true, type: 'sine', freq: midiToFreq(79), time: t + 0.13, dur: 0.9, gain: 0.22, wet: true });
    this._tone({ sfx: true, type: 'sine', freq: midiToFreq(84), time: t + 0.13, dur: 0.6, gain: 0.08, wet: true });
  }

  // The month tick is deliberately almost inaudible.
  _sfxMonth() {
    const t = this.ctx.currentTime;
    this._noise({ sfx: true, time: t, dur: 0.04, gain: 0.08, filter: 6000, filterType: 'highpass' });
  }

  // ---- low-level voices ---------------------------------------------------

  // Oscillator with an attack/decay envelope, optional lowpass and pan.
  _tone(opts) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const {
      type = 'sine', freq = 440, freqEnd = 0, time = 0, dur = 0.3,
      gain = 0.1, attack = 0.004, filter = 0, filterType = 'lowpass',
      wet = false, pan = 0, sfx = false,
    } = opts;
    const t0 = Math.max(time, ctx.currentTime);
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(1, freq), t0);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqEnd), t0 + dur);

    let node = osc;
    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.frequency.setValueAtTime(filter, t0);
      f.Q.value = 0.8;
      node.connect(f);
      node = f;
    }

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(attack + 0.01, dur));
    node.connect(g);
    this._route(g, wet, pan, sfx ? this.sfxGain : this.master);

    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  // White-noise burst through a filter; used for clicks, ticks and crunches.
  _noise(opts) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this._noiseBuf) return;
    const {
      time = 0, dur = 0.1, gain = 0.1, filter = 1000,
      filterType = 'bandpass', q = 1, wet = false, sfx = false,
    } = opts;
    const t0 = Math.max(time, ctx.currentTime);
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(filter, t0);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.01, dur));
    src.connect(f);
    f.connect(g);
    this._route(g, wet, 0, sfx ? this.sfxGain : this.master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  // master <- [panner] <- voice, plus a reverb send when `wet`.
  // Connect a finished voice. `to` is the bus it belongs to: the music
  // gain (this.master, the default) or the effects gain (this.sfxGain).
  _route(node, wet, pan, to) {
    let out = node;
    if (pan && typeof this.ctx.createStereoPanner === 'function') {
      const p = this.ctx.createStereoPanner();
      p.pan.value = pan;
      out.connect(p);
      out = p;
    }
    out.connect(to || this.master);
    if (wet && this.reverb) out.connect(this.reverb);
  }

  // ---- buffers ------------------------------------------------------------

  // One channel of white noise, reused by every noise burst.
  _noiseBuffer(ctx, seconds) {
    const rate = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(rate * seconds));
    const buf = ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  // Stereo impulse response for the convolver: noise with an exponential
  // decay, normalized so the reverb does not change the overall level.
  _impulse(ctx, seconds, decay) {
    const rate = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(rate * seconds));
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let energy = 0;
      for (let i = 0; i < len; i++) {
        const x = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
        data[i] = x;
        energy += x * x;
      }
      const norm = Math.sqrt(energy) || 1;
      for (let i = 0; i < len; i++) data[i] /= norm;
    }
    return buf;
  }
}
