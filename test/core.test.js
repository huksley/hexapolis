import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoToScreen, screenToIso, TILE_W, TILE_H, makeRng, EventBus, BUILDINGS, TOOLS } from '../src/sim/core.js';

test('iso projection round-trips', () => {
  for (const [x, y] of [[0, 0], [3, 5], [63, 63], [12.5, 7.25]]) {
    const s = isoToScreen(x, y);
    const r = screenToIso(s.x, s.y);
    assert.ok(Math.abs(r.x - x) < 1e-9 && Math.abs(r.y - y) < 1e-9, `${x},${y}`);
  }
});

test('tile diamond has the documented size', () => {
  const a = isoToScreen(0, 0), b = isoToScreen(1, 0);
  assert.equal(b.y - a.y, TILE_H / 2);
  assert.equal(b.x - a.x, TILE_W / 2);
});

test('makeRng is deterministic', () => {
  const a = makeRng(42), b = makeRng(42);
  for (let i = 0; i < 20; i++) assert.equal(a(), b());
});

test('EventBus on/off/emit and wildcard', () => {
  const bus = new EventBus();
  const got = [];
  const off = bus.on('x', (p) => got.push(p));
  bus.on('*', ({ type }) => got.push('*' + type));
  bus.emit('x', 1);
  off();
  bus.emit('x', 2);
  assert.deepEqual(got, [1, '*x', '*x']);
});

test('catalog is consistent', () => {
  for (const [id, b] of Object.entries(BUILDINGS)) {
    assert.ok(b.w >= 1 && b.h >= 1, id);
    assert.ok(typeof b.name === 'string' && b.name.length > 0, id);
    if (b.kind === 'zone') assert.ok(b.population || b.jobs, id + ' provides homes or jobs');
  }
  for (const t of TOOLS) {
    if (t.building) assert.ok(BUILDINGS[t.building], 'tool ' + t.id + ' building exists');
    assert.ok(t.kind === 'click' || t.kind === 'rect' || t.kind === 'line', t.id);
  }
});
