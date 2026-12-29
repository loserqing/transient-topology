import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSubjectMask, subjectFrameEligible } from '../src/mirror/subject-frame.js';

const width = 100, height = 80, now = 10000;
const faceBox = { x: .1, y: .2, w: .2, h: .4 };
function fieldFor(box = faceBox, value = 1) {
  const mask = new Float32Array(width * height);
  const left = 1 - box.x - box.w;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if ((x + .5) / width >= left && (x + .5) / width < left + box.w
      && (y + .5) / height >= box.y && (y + .5) / height < box.y + box.h) mask[y * width + x] = value;
  }
  return { ...summarizeSubjectMask(mask, width, height), source: 'pose-segmentation', capturedAt: now - 200 };
}
const eligible = (field, options = {}) => subjectFrameEligible(field, { now, faceBox, presence: 1, ...options });

test('mask summary keeps the actual field and counts only meaningful foreground', () => {
  const mask = new Float32Array([0, .25, .26, 1, NaN, Infinity, -2, 3]);
  const summary = summarizeSubjectMask(mask, 4, 2);
  assert.equal(summary.mask, mask);
  assert.equal(summary.width, 4); assert.equal(summary.height, 2);
  assert.equal(summary.coverage, 3 / 8);
  assert.deepEqual(summary.bounds, {left:.5,top:0,right:1,bottom:1});
  assert.equal(summarizeSubjectMask(new Float32Array(8),4,2).bounds,null);
  assert.equal(summarizeSubjectMask(mask, 2, 2).coverage, 0);
  assert.equal(summarizeSubjectMask(null, 4, 2).coverage, 0);
});

test('empty background, absent rendered presence and synthetic fields never qualify', () => {
  const real = fieldFor();
  assert.equal(eligible(real), true);
  assert.equal(eligible(fieldFor(faceBox, 0)), false);
  assert.equal(eligible(real, { presence: .849 }), false);
  assert.equal(eligible(real, { presence: .85 }), true);
  assert.equal(eligible(real, { presence: NaN }), false);
  for (const source of [undefined, 'camera', 'calibration', 'idle']) assert.equal(eligible({ ...real, source }), false);
  assert.equal(eligible({ ...real, source: 'face-contour' }), true);
  assert.equal(eligible({ ...real, coverage: .015 }), false);
  assert.equal(eligible({ ...real, mask: new Float32Array(1) }), false);
});

test('freshness rejects an old visitor, excessive future time and fields before the requested capture', () => {
  const real = fieldFor();
  assert.equal(eligible({ ...real, capturedAt: now - 900 }), true);
  assert.equal(eligible({ ...real, capturedAt: now - 901 }), false);
  assert.equal(eligible({ ...real, capturedAt: now + 100 }), true);
  assert.equal(eligible({ ...real, capturedAt: now + 101 }), false);
  assert.equal(eligible(real, { minCapturedAt: now - 200 }), true);
  assert.equal(eligible(real, { minCapturedAt: now - 199 }), false);
  assert.equal(eligible(real, { maxAgeMs: 199 }), false);
  assert.equal(eligible(real, { maxAgeMs: NaN }), false);
  assert.equal(eligible(real, { minCapturedAt: NaN }), false);
});

test('camera face boxes are mirrored before comparing the current head with rendered foreground', () => {
  const rightField = fieldFor();
  assert.equal(eligible(rightField), true);
  const oppositeFace = { ...faceBox, x: .7 };
  assert.equal(eligible(rightField, { faceBox: oppositeFace }), false);
  assert.equal(eligible(fieldFor(oppositeFace), { faceBox: oppositeFace }), true);
  assert.equal(eligible(fieldFor(oppositeFace)), false);
  assert.equal(eligible(rightField, { faceBox: { ...faceBox, y: .65, h: .3 } }), false);
});

test('the head interior needs real mask coverage even when another part of the field contains a body', () => {
  const real = fieldFor();
  assert.equal(eligible(fieldFor(faceBox, .5)), true);
  assert.equal(eligible(fieldFor(faceBox, .49)), false);
  const mask = new Float32Array(real.mask);
  for (let row = 22; row < 42; row++) for (let column = 74; column < 86; column++) mask[row * width + column] = 0;
  const hole = { ...real, ...summarizeSubjectMask(mask, width, height) };
  assert.ok(hole.coverage > .015);
  assert.equal(eligible(hole), false);
});

test('invalid face boxes and missing fields cannot approve a screenshot', () => {
  assert.equal(eligible(null), false);
  const real = fieldFor();
  for (const box of [undefined, {}, { ...faceBox, x: NaN }, { ...faceBox, w: 0 },
    { ...faceBox, x: -.1 }, { ...faceBox, x: .9 }, { ...faceBox, h: 1 },
    { x: .2, y: .2, w: .00001, h: .00001 }]) assert.equal(eligible(real, { faceBox: box }), false);
});
