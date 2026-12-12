// STUB — owned by the audio agent. See PLAN.md §6.
// WebAudio: a generative music loop plus sound effects. Must not autoplay:
// start on the first user gesture (main.js calls ensureStarted()).
export class AudioEngine {
  constructor(bus) { this.bus = bus; this.started = false; this.muted = false; }

  // Call from a user gesture. Safe to call repeatedly.
  ensureStarted() { this.started = true; }

  // 0..1
  setVolume(v) {}

  toggleMute() { this.muted = !this.muted; return this.muted; }

  // Optional: switch mood when the city grows.
  setMood(mood) {}
}
