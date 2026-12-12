// Bootstrap and main loop (queen owns this file).
import { Game } from './sim/game.js';
import { TrafficSystem } from './sim/traffic.js';
import { Scene } from './render/scene.js';
import { Hud } from './ui/hud.js';
import { AudioEngine } from './audio/audio.js';
import { EventBus, TOOLS } from './sim/core.js';
import { pickMood } from './sim/mood.js';
import { loadGame, saveGame, AUTOSAVE_DAYS } from './sim/save.js';
import { Menu } from './ui/menu.js';
import { buildDowntown } from './sim/scenarios.js';

const app = document.getElementById('app');
const bus = new EventBus();

// Boot: restore the saved city when there is one, otherwise start a new
// game. The menu (Esc) offers Resume, New game, Save now and Load.
let game = loadGame(bus) || new Game({ seed: 7, bus });
game.bus = bus;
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
}
const menu = new Menu(app, game, bus, {
  // A new game replaces the city. 'downtown' builds a piece of modern San
  // Francisco (see src/sim/scenarios.js); 'village' is a plain map.
  onNewGame: (scenario, seed) => {
    const fresh = new Game({ seed, bus, starter: scenario !== 'downtown' });
    if (scenario === 'downtown') buildDowntown(fresh.city);
    swapGame(fresh);
    return fresh;
  },
});
menu.mount();
window.citysimMenu = menu; // for headless checks
scene.setTool(TOOLS[0].id);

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
let nextAutosaveDay = game.totalDays + AUTOSAVE_DAYS;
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
  // Autosave every AUTOSAVE_DAYS in-game days.
  if (game.totalDays >= nextAutosaveDay) {
    saveGame(game);
    nextAutosaveDay = game.totalDays + AUTOSAVE_DAYS;
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// Exposed for headless smoke checks and tinkering in the console.
window.citysim = { get game() { return game; }, scene, hud, audio, bus, menu };
// Player settings (music, sound, shadows, day/night, grid) reach the audio
// engine and the scene now that both exist.
hud.applySettings();
