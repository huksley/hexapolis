import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, makeRng } from '../src/sim/core.js';
import {
  AudioEngine, nextChord, pickBellNote, chordTones, patternFor, midiToFreq,
  PROGRESSION, BELL_RANGE, ARP_PATTERN, MOODS, MASTER_GAIN, MAX_SFX_PER_SEC,
  BPM, STEP_DUR, STEPS_PER_BAR, BARS_PER_CHORD,
} from '../src/audio/audio.js';

// A bus with the same on/emit interface as core.js EventBus, used to check
// that the engine copes with a bus that is missing or broken.
class NullBus {
  on() { return () => {}; }
  emit() {}
}

// Minimal stand-in for the parts of WebAudio the engine uses. It records the
// graph so the tests can assert on it, and never plays anything.
function makeFakeCtx({ sampleRate = 44100 } = {}) {
  const calls = [];
  const param = (v = 1) => ({
    value: v,
    setValueAtTime() { return this; },
    linearRampToValueAtTime() { return this; },
    exponentialRampToValueAtTime() { return this; },
    setTargetAtTime() { return this; },
  });
  const node = (kind, extra = {}) => {
    const n = {
      kind,
      gain: param(1),
      frequency: param(440),
      Q: param(1),
      pan: param(0),
      threshold: param(0), knee: param(0), ratio: param(0),
      attack: param(0), release: param(0),
      type: 'sine',
      buffer: null,
      connect(other) { calls.push(['connect', kind, other.kind]); },
      start(t) { calls.push(['start', kind, t]); },
      stop(t) { calls.push(['stop', kind, t]); },
      ...extra,
    };
    calls.push(['create', kind]);
    return n;
  };
  const ctx = {
    currentTime: 0,
    sampleRate,
    destination: { kind: 'destination' },
    state: 'suspended',
    resume() { this.state = 'running'; calls.push(['resume']); return Promise.resolve(); },
    close() { calls.push(['close']); return Promise.resolve(); },
    createGain: () => node('gain'),
    createDynamicsCompressor: () => node('compressor'),
    createConvolver: () => node('convolver'),
    createOscillator: () => node('osc'),
    createBiquadFilter: () => node('filter'),
    createBufferSource: () => node('bufferSource'),
    createStereoPanner: () => node('panner'),
    createBuffer(ch, len, rate) {
      const data = new Float32Array(len);
      return { length: len, sampleRate: rate, getChannelData: () => data };
    },
  };
  return { ctx, calls };
}

test('constructing with a stub bus does not throw and does not subscribe twice', () => {
  assert.doesNotThrow(() => new AudioEngine(new EventBus()));
  assert.doesNotThrow(() => new AudioEngine(new NullBus()));
  assert.doesNotThrow(() => new AudioEngine(null));
  const e = new AudioEngine(new EventBus());
  assert.equal(e.started, false);
  assert.equal(e.muted, false);
  assert.equal(e.mood, 'calm');
});

test('ensureStarted() without WebAudio is a no-op and leaves started false', () => {
  const saved = globalThis.AudioContext;
  delete globalThis.AudioContext;
  try {
    const e = new AudioEngine(new EventBus());
    e.ensureStarted();
    e.ensureStarted();
    assert.equal(e.started, false);
    assert.equal(e.ctx, null);
    // every other entry point is still safe
    e.setVolume(0.5);
    e.toggleMute();
    e.setMood('busy');
    e.dispose();
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('ensureStarted() with WebAudio builds the master chain once and is idempotent', () => {
  const { ctx, calls } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const e = new AudioEngine(new EventBus());
    e.ensureStarted();
    e.ensureStarted();
    assert.equal(e.started, true);
    assert.equal(calls.filter((c) => c[0] === 'create' && c[1] === 'compressor').length, 1);
    // master gain -> compressor -> destination
    assert.ok(calls.some((c) => c[0] === 'connect' && c[1] === 'gain' && c[2] === 'compressor'));
    assert.ok(calls.some((c) => c[0] === 'connect' && c[1] === 'compressor' && c[2] === 'destination'));
    assert.equal(e.master.gain.value, MASTER_GAIN);
    assert.equal(ctx.state, 'running');
    e.dispose();
    assert.equal(e.started, false);
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('ensureStarted() survives a context whose constructor throws', () => {
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { throw new Error('blocked'); };
  try {
    const e = new AudioEngine(new EventBus());
    assert.doesNotThrow(() => e.ensureStarted());
    assert.equal(e.started, false);
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('volume, mute and mood', () => {
  const { ctx } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const e = new AudioEngine(new EventBus());
    // before start: state is kept and nothing throws
    e.setVolume(0.4);
    assert.equal(e.volume, 0.4);
    e.ensureStarted();
    assert.equal(e.master.gain.value, MASTER_GAIN * 0.4);

    e.setVolume(2);   // clamped
    assert.equal(e.volume, 1);
    e.setVolume(-1);
    assert.equal(e.volume, 0);
    e.setVolume('x'); // ignored
    assert.equal(e.volume, 0);
    e.setVolume(NaN);
    assert.equal(e.volume, 0);
    e.setVolume(0.5);
    assert.equal(e.volume, 0.5);

    assert.equal(e.toggleMute(), true);
    assert.equal(e.muted, true);
    assert.equal(e.toggleMute(), false);
    assert.equal(e.muted, false);

    assert.equal(e.setMood('busy'), 'busy');
    assert.equal(e.setMood('night'), 'night');
    assert.equal(e.setMood('calm'), 'calm');
    assert.equal(e.setMood('nonsense'), 'calm');
    e.dispose();
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('bus events never throw without WebAudio', () => {
  const bus = new EventBus();
  const e = new AudioEngine(bus);
  assert.doesNotThrow(() => {
    bus.emit('built', { type: 'house', x: 3, y: 4 });
    bus.emit('demolished', { type: 'house', x: 3, y: 4 });
    bus.emit('levelup', { type: 'house', x: 3, y: 4 });
    bus.emit('month', { month: 3, year: 1, report: {} });
    bus.emit('alert', { text: 'No power', level: 'bad' });
    bus.emit('alert', { text: 'Low funds', level: 'warn' });
    bus.emit('tool', { tool: 'road' });
    bus.emit('unknown');
  });
  assert.equal(e.started, false);
});

test('bus events play sound effects through a fake AudioContext', () => {
  const { ctx, calls } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const bus = new EventBus();
    const e = new AudioEngine(bus);
    e.ensureStarted();
    const played = () => calls.filter((c) => c[0] === 'start').length;

    let n = played();
    bus.emit('built', { type: 'house', x: 3, y: 4 });
    assert.ok(played() > n, 'built makes noise');
    n = played();
    bus.emit('demolished', { type: 'house', x: 3, y: 4 });
    assert.ok(played() > n, 'demolished makes noise');
    n = played();
    bus.emit('levelup', { type: 'house', x: 3, y: 4 });
    assert.ok(played() > n, 'levelup makes noise');
    n = played();
    bus.emit('alert', { text: 'No power', level: 'bad' });
    assert.ok(played() > n, 'a bad alert warns');
    n = played();
    bus.emit('alert', { text: 'Low funds', level: 'warn' });
    assert.equal(played(), n, 'a warn alert stays silent');
    e.dispose();
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('sfx are rate limited: at most MAX_SFX_PER_SEC per second', () => {
  const { ctx, calls } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const bus = new EventBus();
    const e = new AudioEngine(bus);
    e.ensureStarted();
    for (let i = 0; i < 40; i++) bus.emit('built', { type: 'house', x: i, y: 0 });
    const bursts = calls.filter((c) => c[0] === 'create' && c[1] === 'bufferSource').length;
    assert.ok(bursts <= MAX_SFX_PER_SEC, `only ${MAX_SFX_PER_SEC} bursts, got ${bursts}`);
    e.dispose();
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('sfx resume after the rate-limit window', () => {
  const { ctx, calls } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  const realNow = Date.now;
  globalThis.AudioContext = function () { return ctx; };
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const bus = new EventBus();
    const e = new AudioEngine(bus);
    e.ensureStarted();
    for (let i = 0; i < 40; i++) bus.emit('built', { type: 'house', x: i, y: 0 });
    const limited = calls.filter((c) => c[0] === 'create' && c[1] === 'bufferSource').length;
    now += 1001;
    bus.emit('built', { type: 'house', x: 1, y: 0 });
    const after = calls.filter((c) => c[0] === 'create' && c[1] === 'bufferSource').length;
    assert.ok(after > limited, 'a later event plays again');
    e.dispose();
  } finally {
    Date.now = realNow;
    globalThis.AudioContext = saved;
  }
});

test('the scheduler books notes ahead on the context clock', () => {
  const { ctx, calls } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const e = new AudioEngine(new EventBus());
    e.ensureStarted();
    e._schedule();
    const starts = calls.filter((c) => c[0] === 'start' && c[1] === 'osc').map((c) => c[2]);
    assert.ok(starts.length > 0, 'notes were scheduled');
    // everything is in the future, within the lookahead plus one bar of bells
    const horizon = ctx.currentTime + 0.25 + STEPS_PER_BAR * STEP_DUR;
    for (const t of starts) assert.ok(t >= ctx.currentTime && t < horizon, `start at ${t}`);
    // the scheduler keeps advancing
    const before = e._step;
    ctx.currentTime = 10;
    e._schedule();
    assert.ok(e._step > before);
    e.setMood('busy');
    e.setMood('night');
    ctx.currentTime = 20;
    e._schedule();
    e.dispose();
  } finally {
    globalThis.AudioContext = saved;
  }
});

test('dispose() unsubscribes from the bus and stops the scheduler', () => {
  const { ctx } = makeFakeCtx();
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = function () { return ctx; };
  try {
    const bus = new EventBus();
    const e = new AudioEngine(bus);
    e.ensureStarted();
    assert.ok(e._timer, 'scheduler running');
    e.dispose();
    assert.equal(e._timer, null);
    assert.equal(bus.map.get('built').size, 0);
    assert.doesNotThrow(() => bus.emit('built', { type: 'house', x: 0, y: 0 }));
    assert.equal(e.started, false);
  } finally {
    globalThis.AudioContext = saved;
  }
});

// ---- pure music helpers ----------------------------------------------------

test('nextChord() cycles the progression without mutating its input', () => {
  assert.equal(PROGRESSION.length, 4);
  let state = {};
  const seen = [];
  for (let i = 0; i < 9; i++) {
    const next = nextChord(state);
    assert.notEqual(next, state);
    seen.push(next.chord.name);
    state = next;
  }
  assert.deepEqual(seen, ['Imaj7', 'vi7', 'IVmaj7', 'V7', 'Imaj7', 'vi7', 'IVmaj7', 'V7', 'Imaj7']);
  assert.deepEqual(state && Object.keys(state).sort(), ['chord', 'chordIndex']);
});

test('chords are diatonic to C major and bass notes sit in a sane range', () => {
  const whites = new Set([0, 2, 4, 5, 7, 9, 11]);
  for (const c of PROGRESSION) {
    for (const iv of c.intervals) assert.ok(whites.has((c.root + iv) % 12), `${c.name} interval ${iv}`);
    assert.ok(c.root >= 36 && c.root <= 52, `${c.name} root`);
  }
  // I - vi - IV - V
  assert.equal(PROGRESSION[0].root % 12, 0);
  assert.equal(PROGRESSION[1].root % 12, 9);
  assert.equal(PROGRESSION[2].root % 12, 5);
  assert.equal(PROGRESSION[3].root % 12, 7);
});

test('chordTones() gives two octaves of arpeggio notes', () => {
  const tones = chordTones(PROGRESSION[0]);
  assert.equal(tones.length, 8);
  assert.deepEqual(tones.slice(0, 4), [60, 64, 67, 71]);
  assert.deepEqual(tones.slice(4), [72, 76, 79, 83]);
});

test('pickBellNote() stays pentatonic, prefers chord tones and avoids repeats', () => {
  const scale = new Set(BELL_RANGE);
  const rng = makeRng(11);
  for (let i = 0; i < 300; i++) {
    const n = pickBellNote(rng, PROGRESSION[i % 4], null);
    assert.ok(scale.has(n), `${n} is in the scale`);
  }
  // the same seed gives the same melody
  const a = makeRng(5), b = makeRng(5);
  for (let i = 0; i < 50; i++) {
    assert.equal(pickBellNote(a, PROGRESSION[1], null), pickBellNote(b, PROGRESSION[1], null));
  }
  // never the note it was told to avoid
  const r2 = makeRng(3);
  for (let i = 0; i < 300; i++) assert.notEqual(pickBellNote(r2, PROGRESSION[i % 4], 76), 76);
  // works without chord and rng
  assert.ok(scale.has(pickBellNote()));
});

test('patternFor() covers the three moods and falls back to calm', () => {
  for (const m of MOODS) {
    const p = patternFor(m);
    assert.equal(p.mood, m);
    assert.ok(p.arpSteps.length > 0 && p.bassGain > 0);
    for (const s of [...p.arpSteps, ...p.percSteps, ...p.hatSteps, ...p.bellSteps]) {
      assert.ok(Number.isInteger(s) && s >= 0 && s < STEPS_PER_BAR, `${m} step ${s}`);
    }
  }
  assert.equal(patternFor('nonsense'), patternFor('calm'));
  assert.ok(patternFor('busy').arpSteps.length > patternFor('calm').arpSteps.length, 'busy is faster');
  assert.ok(patternFor('busy').percSteps.length > 0, 'busy has percussion');
  assert.ok(patternFor('night').arpShift < 0, 'night is lower');
  assert.ok(patternFor('night').arpSteps.length < patternFor('calm').arpSteps.length, 'night is sparser');
  assert.equal(ARP_PATTERN.length, 14);
});

test('timing constants are consistent', () => {
  assert.equal(BPM, 84);
  assert.ok(Math.abs(STEP_DUR - 60 / BPM / 4) < 1e-12);
  assert.equal(STEPS_PER_BAR, 16);
  assert.equal(BARS_PER_CHORD, 2);
  assert.ok(Math.abs(midiToFreq(69) - 440) < 1e-9);
  assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 0.01);
});
