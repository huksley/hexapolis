// Bootstrap and main loop (queen owns this file).
import { Game } from './sim/game.js';
import { TrafficSystem } from './sim/traffic.js';
import { Scene } from './render/scene.js';
import { Hud } from './ui/hud.js';
import { AudioEngine } from './audio/audio.js';
import { EventBus, TOOLS } from './sim/core.js';
import { pickMood } from './sim/mood.js';
import { loadGame, Autosave, isAutosave } from './sim/save.js';
import { Menu } from './ui/menu.js';
import { buildDowntown } from './sim/scenarios.js';

const app = document.getElementById('app');
const bus = new EventBus();

// Autosave timers (see src/sim/save.js): every AUTOSAVE_DAYS in-game days, at
// most every AUTOSAVE_MS of wall-clock play, when the page is hidden or
// closed, and once after a swap. One clock for all of it: the frame
// timestamp, which is performance.now().
const autosave = new Autosave({ now: () => performance.now() });
// True until the first automatic save of this page or city has been shown.
let tellAutosave = true;

// Boot: restore the saved city when there is one, otherwise start a new
// game. The menu (Esc) offers Resume, New game, Save now and Load.
const saved = loadGame(bus);
let game = saved || new Game({ seed: 7, bus });
game.bus = bus;
// Storage holds a loaded city as it is; a fresh one is written by the first
// due check or when the page goes away.
if (saved) autosave.noteSaved(game); else autosave.reset(game);
const scene = new Scene(
  Object.assign(document.createElement('canvas'), { id: 'scene' }),
  game,
  bus,
);
app.appendChild(scene.canvas);

const hud = new Hud(app, game, bus);
hud.mount();
function swapGame(fresh) {
  game = fresh;
  game.bus = bus;
  scene.setGame(game);
  hud.setGame(game);
  menu.setGame(game);
  scene.setTool(TOOLS[0].id);
  hud.setActiveTool(TOOLS[0].id);
  scene.centerOn(game.city.starter.x + game.city.starter.w / 2, game.city.starter.y + game.city.starter.h / 2);
  bus.emit('game', { game });
  // The new city replaces the saved one now, so a restart does not bring
  // the previous city back.
  autosave.saveNow(game);
  tellAutosave = true;
}
const menu = new Menu(app, game, bus, {
  // A new game replaces the city. 'downtown' builds a piece of modern San
  // Francisco (see src/sim/scenarios.js); 'village' is a plain map.
  onNewGame: (scenario, seed) => {
    const fresh = new Game({ seed, bus, starter: scenario !== 'downtown' });
    if (scenario === 'downtown') buildDowntown(fresh.city);
    swapGame(fresh);
    // A new city starts with a choice: appoint a city manager, or build it
    // yourself. The panel opens once the menu has closed (a reload of a
    // saved city goes another way and never shows it).
    setTimeout(() => hud.openSheet('managers'), 150);
    return fresh;
  },
});
menu.mount();
window.citysimMenu = menu; // for headless checks
scene.setTool(TOOLS[0].id);

// The menu's "Load last save" swaps in the loaded game through this event
// (its new game already went through onNewGame above); the scene, HUD and
// menu follow, and the loaded city is written back at once.
bus.on('game', ({ game: g }) => { if (g && g !== game) swapGame(g); });
// A save made elsewhere (the menu saves when it opens) counts for the
// autosave timers: nothing is written again until the game changes.
// The game saves by itself every AUTOSAVE_MS while it runs, but nothing showed
// it, so it looked as if "Save now" were the only way. The first automatic
// save after the page opens or a city is swapped in says so once; the ones
// after that stay quiet (they come every 20 s).
bus.on('saved', ({ reason } = {}) => {
  autosave.noteSaved(game);
  if (isAutosave(reason) && tellAutosave) {
    tellAutosave = false;
    hud.toast('Saved — the game saves by itself while you play', 'info');
  }
});

const audio = new AudioEngine(bus);
const startAudio = () => audio.ensureStarted();
window.addEventListener('pointerdown', startAudio, { once: true });
window.addEventListener('keydown', startAudio, { once: true });

// Tool switching: HUD -> scene, and keep both in sync.
bus.on('tool', ({ tool }) => scene.setTool(tool));

// Music follows the city: night after dark, busy for a large or fast
// growing city, otherwise calm.
let lastPopulation = null;
let lastMood = null;
function updateMood() {
  const c = game.city;
  const growth = lastPopulation === null ? 0 : c.population - lastPopulation;
  lastPopulation = c.population;
  const mood = pickMood({ night: scene.night || 0, population: c.population, growth });
  if (mood !== lastMood) {
    lastMood = mood;
    audio.setMood(mood);
  }
}

let last = performance.now();
let simAccum = 0;
const STEP_MS = 250; // fixed simulation step: 4 sim-ticks per second

function loop(now) {
  const dt = Math.min(250, now - last);
  last = now;
  simAccum += dt * game.speed;
  while (simAccum >= STEP_MS) {
    game.update(STEP_MS);
    simAccum -= STEP_MS;
  }
  scene.frame(now);
  hud.update();
  updateMood();
  // Autosave every AUTOSAVE_DAYS in-game days and at most every AUTOSAVE_MS
  // of wall-clock play. update() writes nothing when no rule is due or the
  // game did not change since the last save; a refused write (storage full
  // or unavailable) is retried at the next due check and never throws.
  autosave.update(game, now);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Leaving or hiding the page saves at once, but only when the game changed
// since the last save, so switching tabs does not write every time.
// localStorage is synchronous, which pagehide allows.
function saveOnLeave() { autosave.flush(game); }
window.addEventListener('pagehide', saveOnLeave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveOnLeave();
});

// Exposed for headless smoke checks and tinkering in the console.
window.citysim = { get game() { return game; }, scene, hud, audio, bus, menu, autosave };
// Player settings (music, sound, shadows, day/night, grid) reach the audio
// engine and the scene now that both exist.
hud.applySettings();
