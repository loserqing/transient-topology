import test from 'node:test';
import assert from 'node:assert/strict';
import { FAMILIES, createGeneratedWork } from '../src/generation/index.js';
import { GeometryWork } from '../src/generation/work.js';
import { createPreviewFraming, measurePreviewEnvelope, previewGeometryBounds } from '../src/screens/preview-framing.js';

const face = Array.from({ length: 32 }, (_, index) => ({
  x: Math.cos(index * Math.PI / 16) * .63 + Math.sin(index * Math.PI / 8) * .035,
  y: Math.sin(index * Math.PI / 16) * .85,
}));
const build = (family, variant, extra = {}) => createGeneratedWork({ version: 1, family, variant,
  count: 22, tempo: .14, operations: [], ...extra }, { seed: 71, face });
function assertContained(bounds, view, message) {
  const { x, y, size, region } = view;
  assert.ok(x + bounds.minX * size >= region.x - 1e-8, `${message}: left clipped`);
  assert.ok(x + bounds.maxX * size <= region.x + region.width + 1e-8, `${message}: right clipped`);
  assert.ok(y + bounds.minY * size >= region.y - 1e-8, `${message}: top clipped`);
  assert.ok(y + bounds.maxY * size <= region.y + region.height + 1e-8, `${message}: bottom clipped`);
}

test('all thirty-six forms stay inside one fixed, substantially filled preview view throughout their motion', () => {
  const gains = [];
  for (const family of FAMILIES) for (const variant of family.variants) for (const openness of [.65, 1]) {
    const work = build(family.id, variant, { openness });
    work.update({ time: 7.3, signals: {} });
    const before = work.exportState(), frameBefore = structuredClone(work.geometry());
    const framing = createPreviewFraming(work), view = framing.solo;
    assert.deepEqual(work.exportState(), before, 'framing leaves the specimen clock untouched');
    assert.deepEqual(work.geometry(), frameBefore, 'framing leaves the rendered geometry untouched');
    assert.ok(view.region.y + view.region.height <= 492, 'leave the bottom identity strip clear');
    const initialView = structuredClone(view), period = 2.4 / (.7 + work.tempo * 2);
    const observed = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    // Different cadence and phase than envelope sampling probe the gaps.
    for (let index = 0; index < 517; index++) {
      work.update({ time: (index + .39) / 517 * period * 12, signals: {} });
      const bounds = previewGeometryBounds(work.geometry());
      assertContained(bounds, view, `${family.id}/${variant} openness=${openness} t=${work.time}`);
      observed.minX = Math.min(observed.minX, bounds.minX); observed.maxX = Math.max(observed.maxX, bounds.maxX);
      observed.minY = Math.min(observed.minY, bounds.minY); observed.maxY = Math.max(observed.maxY, bounds.maxY);
    }
    const largestWidth = (observed.maxX - observed.minX) * view.size;
    const largestHeight = (observed.maxY - observed.minY) * view.size;
    assert.ok(Math.max(largestWidth / view.region.width, largestHeight / view.region.height) >= .88,
      `${family.id}/${variant} openness=${openness} leaves unnecessary blank space`);
    assert.deepEqual(view, initialView, 'no breathing or recentering during playback');
    gains.push(view.size / 220);
  }
  assert.ok(gains.filter(gain => gain > 1.15).length >= gains.length * 2 / 3, 'most shapes visibly enlarge versus fixed size 220');
});

test('review panels use one shared scale and coordinate centre despite different topology or openness', () => {
  const before = build('chain', 'spine', { openness: .75 });
  const after = build('branch', 'tree', { openness: 1, operations: [{ op: 'branch', at: 4, count: 3 }] });
  const framing = createPreviewFraming(after, before);
  assert.equal(framing.before.size, framing.after.size);
  assert.equal(framing.before.y, framing.after.y);
  assert.deepEqual(framing.before.bounds, framing.after.bounds);
  assert.equal(framing.after.x - framing.before.x, framing.after.region.x - framing.before.region.x);
  for (let time = .037; time < 36; time += .073) {
    before.update({ time }); after.update({ time });
    assertContained(previewGeometryBounds(before.geometry()), framing.before, 'before revision');
    assertContained(previewGeometryBounds(after.geometry()), framing.after, 'after revision');
  }
  assert.ok(framing.solo.size > framing.after.size, 'full-width final sample expands after the comparison');
});

test('a rotated orbit and rotating square corners are part of the visible bounds', () => {
  const work = new GeometryWork({
    nodes: [{ id: 'n0', x: .15, y: -.1, r: .2, shape: 'square', tone: 1, rings: 2,
      motion: 'rotor', axisX: .15, axisY: -.1, phase: 0, direction: 1 }],
    edges: [], surfaces: [], ports: ['n0'],
    orbits: [{ x: -.4, y: .3, rx: 1.2, ry: .24, rotation: Math.PI / 4 }],
  });
  const envelope = measurePreviewEnvelope(work), framing = createPreviewFraming(work);
  const radius = Math.hypot(1.2 / Math.SQRT2, .24 / Math.SQRT2);
  assert.ok(envelope.minX <= -.4 - radius);
  assert.ok(envelope.maxY >= .3 + radius);
  assert.ok(envelope.maxX >= .15 + .2 * Math.SQRT2);
  assertContained(previewGeometryBounds(work.geometry()), framing.solo, 'orbit and square');
});

test('deep anchored mechanisms at the slowest and fastest tempos remain inside the between-sample allowance', () => {
  for (const tempo of [.03, .3]) {
    const work = build('gear', 'planetary', { count: 20, tempo, openness: 1, operations: [
      { op: 'branch', at: 1, count: 1 }, { op: 'branch', at: 20, count: 1 },
      { op: 'branch', at: 21, count: 1 }, { op: 'branch', at: 22, count: 1 },
    ] });
    const { solo } = createPreviewFraming(work), period = 2.4 / (.7 + tempo * 2);
    for (let index = 0; index < 701; index++) {
      work.update({ time: (index + .731) / 701 * period * 12 });
      assertContained(previewGeometryBounds(work.geometry()), solo, `nested mechanism tempo=${tempo}`);
    }
  }
});
