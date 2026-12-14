// The pedestrian reads as a walking figure, not a post on a body: two legs
// with a gap between them, arms against the torso, and legs that stay
// attached to the body through the walk swing. The model records its parts
// in its own frame (x along the walking direction, y across it), so these
// checks are exact and do not depend on the screen projection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PED_COLORS } from '../src/render/palette.js';
import { PED_HEIGHT, pedestrianMesh } from '../src/render/vehicles.js';

const partsOf = (dir, phase, part) => pedestrianMesh(dir, phase, PED_COLORS[0]).parts.filter((p) => p.part === part);

test('pedestrian: two separate legs with a gap between them, in every direction and walk phase', () => {
  for (let dir = 0; dir < 4; dir++) {
    for (const phase of [0, 1]) {
      const legs = partsOf(dir, phase, 'leg');
      assert.equal(legs.length, 2, `dir ${dir} phase ${phase}: two legs`);
      const [a, b] = legs;
      // Side by side across the walking direction, on opposite sides.
      assert.ok(a.cy * b.cy < 0, `dir ${dir} phase ${phase}: the legs are on opposite sides of the body`);
      assert.equal(a.cy, -b.cy, `dir ${dir} phase ${phase}: the legs are symmetric`);
      const gap = Math.abs(b.cy - a.cy) - a.hy - b.hy;
      const width = a.hy * 2;
      assert.ok(gap > width * 0.5, `dir ${dir} phase ${phase}: the gap between the legs (${gap.toFixed(3)}) is less than half a leg's width (${width.toFixed(3)})`);
      // The legs swing in opposite directions (one forward, one back).
      assert.ok(a.cx * b.cx <= 0, `dir ${dir} phase ${phase}: the legs do not swing in opposite directions`);
      assert.ok(a.z0 === 0 && b.z0 === 0, `dir ${dir} phase ${phase}: the legs stand on the ground`);
    }
  }
});

test('pedestrian: the arms hang against the torso, not floating beside it', () => {
  for (let dir = 0; dir < 4; dir++) {
    const [torso] = partsOf(dir, 0, 'torso');
    const arms = partsOf(dir, 0, 'arm');
    assert.equal(arms.length, 2, `dir ${dir}: two arms`);
    for (const arm of arms) {
      // The arm's inner edge touches or overlaps the torso's side.
      const inner = Math.abs(arm.cy) - arm.hy;
      const side = torso.hy;
      assert.ok(inner <= side + 1e-6, `dir ${dir}: an arm floats ${(inner - side).toFixed(3)} away from the torso`);
      // ... and the arm does not sink into the torso either.
      const outer = Math.abs(arm.cy) + arm.hy;
      assert.ok(outer > side, `dir ${dir}: an arm is inside the torso`);
      // The arm hangs at the torso's height, a little above the hips.
      assert.ok(arm.z0 >= torso.z0 && arm.z1 <= torso.z1 + 1e-6, `dir ${dir}: an arm is not at the torso's height`);
    }
  }
});

test('pedestrian: the legs stay attached to the torso through the walk swing', () => {
  for (const phase of [0, 1]) {
    const [torso] = partsOf(1, phase, 'torso');
    for (const leg of partsOf(1, phase, 'leg')) {
      // Each leg reaches up into the torso, so no daylight shows between them.
      assert.ok(leg.z1 > torso.z0 + 0.02, `phase ${phase}: a leg ends ${leg.z1.toFixed(3)} high, below the torso (${torso.z0.toFixed(3)})`);
      // ... and a swinging leg stays within a stride of the body (it may
      // show in front of and behind the torso, as a stride does).
      const reach = Math.abs(leg.cx) + leg.hx;
      assert.ok(reach <= torso.hx + 0.03, `phase ${phase}: a leg reaches ${reach.toFixed(3)} forward, more than a stride`);
    }
  }
});

test('pedestrian: the parts add up to a figure of the documented size', () => {
  // PED_HEIGHT (0.39) tall: about three quarters of the old 0.52, so a
  // person reads smaller than a car next to it.
  const mesh = pedestrianMesh(0, 0, PED_COLORS[0]);
  let top = 0, bottom = Infinity;
  for (const f of mesh.faces) for (const p of f.points) { top = Math.max(top, p.z); bottom = Math.min(bottom, p.z); }
  assert.equal(bottom, 0, 'the figure stands on the ground');
  assert.ok(Math.abs(top - PED_HEIGHT) < 1e-6, `the figure is ${top.toFixed(3)} tall, PED_HEIGHT says ${PED_HEIGHT}`);
  const parts = mesh.parts;
  assert.deepEqual(parts.map((p) => p.part).sort(), ['arm', 'arm', 'leg', 'leg', 'torso'], 'two legs, a torso and two arms');
});
