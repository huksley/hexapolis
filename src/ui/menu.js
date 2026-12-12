// Start / pause menu (Esc): Resume, New game (with the San Francisco
// scenarios), Save now, Load last save, Settings. Pauses the game while it
// is open; the game keeps autosaving (see src/sim/save.js).
//
//   new Menu(root, game, bus, { onNewGame })
//     .mount()  .open()  .close()  .toggle()  .setGame(game)
//     .isOpen
//
// Esc toggles it (the HUD backs off from Esc while the menu is open). A
// click on the backdrop closes it.
import { saveGame, loadGame, hasSave, clearSave } from '../sim/save.js';
import { TOOLS } from '../sim/core.js';

export class Menu {
  constructor(root, game, bus, opts = {}) {
    this.root = root;
    this.game = game;
    this.bus = bus;
    this.onNewGame = opts.onNewGame || null;
    this.isOpen = false;
    this._key = (e) => this._onKey(e);
  }

  mount() {
    const el = document.createElement('div');
    el.className = 'menu';
    el.hidden = true;
    el.innerHTML = `
      <div class="menu-backdrop" data-menu-close></div>
      <section class="menu-panel" role="dialog" aria-label="Game menu">
        <h2>Hexapolis</h2>
        <p class="menu-sub" data-menu-status></p>
        <div class="menu-list">
          <button type="button" class="menu-item" data-menu="resume">Resume</button>
          <button type="button" class="menu-item" data-menu="new">New game</button>
          <button type="button" class="menu-item" data-menu="save">Save now</button>
          <button type="button" class="menu-item" data-menu="load">Load last save</button>
          <button type="button" class="menu-item" data-menu="settings">Settings</button>
        </div>
        <div class="menu-new" data-menu-new hidden>
          <h3>Start a new city</h3>
          <button type="button" class="menu-item" data-scenario="village">Old village — a small starter town to grow</button>
          <button type="button" class="menu-item" data-scenario="downtown">San Francisco 2026 — a piece of downtown to keep building</button>
          <button type="button" class="menu-item menu-back" data-menu="back">Back</button>
        </div>
      </section>`;
    this.root.appendChild(el);
    this.el = el;
    this.ui = {
      status: el.querySelector('[data-menu-status]'),
      list: el.querySelector('.menu-list'),
      newPanel: el.querySelector('[data-menu-new]'),
      save: el.querySelector('[data-menu="save"]'),
      load: el.querySelector('[data-menu="load"]'),
    };
    el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-menu]')?.dataset.menu;
      const sc = e.target.closest('[data-scenario]')?.dataset.scenario;
      if (sc) return this._startScenario(sc);
      if (act) return this._act(act);
      if (e.target.hasAttribute('data-menu-close')) this.close();
    });
    window.addEventListener('keydown', this._key);
    return this;
  }

  setGame(game) { this.game = game; }

  _onKey(e) {
    if (e.defaultPrevented || e.__claimed) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.__claimed = true;
    this.toggle();
  }

  toggle() { return this.isOpen ? this.close() : this.open(); }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this._wasSpeed = this.game.speed;
    this.game.setSpeed(0);
    this.ui.newPanel.hidden = true;
    this.ui.list.hidden = false;
    this._refresh();
    this.el.hidden = false;
    this.bus?.emit('menu', { open: true });
    // Saving on pause keeps the "Resume" honest after a reload.
    saveGame(this.game);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.hidden = true;
    if (this._wasSpeed > 0) this.game.setSpeed(this._wasSpeed);
    this.bus?.emit('menu', { open: false });
  }

  _refresh() {
    const c = this.game.city;
    const days = this.game.totalDays;
    this.ui.status.textContent = `${c.population} residents · day ${days} · $${c.funds}`;
    this.ui.load.disabled = !hasSave();
  }

  _act(act) {
    switch (act) {
      case 'resume': return this.close();
      case 'new':
        this.ui.list.hidden = true;
        this.ui.newPanel.hidden = false;
        return;
      case 'back':
        this.ui.newPanel.hidden = true;
        this.ui.list.hidden = false;
        return;
      case 'save': {
        const ok = saveGame(this.game);
        this._flash(ok ? 'Saved' : 'Could not save (storage unavailable)');
        return;
      }
      case 'load': {
        const g = loadGame(this.bus);
        if (!g) return this._flash('No save to load');
        this._swap(g);
        return;
      }
      case 'settings':
        this.close();
        this.bus?.emit('open-settings');
        return;
    }
  }

  _startScenario(id) {
    const seed = (Date.now() & 0xffff) + 1;
    clearSave();
    const g = this.onNewGame
      ? this.onNewGame(id, seed)
      : null;
    if (g) this._swap(g);
    else this.close();
  }

  _swap(g) {
    g.setSpeed(1);
    this.bus?.emit('game', { game: g });
    this.close();
  }

  _flash(text) {
    this.ui.status.textContent = text;
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => this._refresh(), 1500);
  }
}
