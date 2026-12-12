import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMood } from '../src/sim/mood.js';

test('night wins over everything', () => {
  assert.equal(pickMood({ night: 0.8, population: 5000, growth: 500 }), 'night');
});

test('a large or fast-growing city is busy', () => {
  assert.equal(pickMood({ night: 0, population: 900 }), 'busy');
  assert.equal(pickMood({ night: 0, population: 50, growth: 80 }), 'busy');
});

test('a small quiet city is calm', () => {
  assert.equal(pickMood({}), 'calm');
  assert.equal(pickMood({ night: 0.2, population: 300, growth: 10 }), 'calm');
});
