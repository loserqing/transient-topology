import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProgram, FAMILIES, makeProgram } from '../src/generation/index.js';
import { faceMapping } from '../shared/face-mapping.js';
import { createPreviewFraming } from '../src/screens/preview-framing.js';
import { createFaceFormation, sampleFaceFormation, drawFaceFormation } from '../src/screens/face-formation.js';
import { drawGeometry } from '../src/drawing.js';

// Explicit synthetic fixture: source points are not a real visitor observation.
const face = Array.from({ length: 32 }, (_, i) => ({
  x: .42 * Math.cos(i * Math.PI / 16) + .13,
  y: .64 * Math.sin(i * Math.PI / 16) - .07,
}));
const inherited = [{ id: 'from-a', from: 'work-fixture', x: .2, y: -.3, r: .03, shape: 'square', tone: 1 }];
function fixture({ family = 'branch', variant, observation = face, inheritedPoints = [], measureFraming = true } = {}) {
  const program = makeProgram(13, { family });
  if (variant) program.variant = variant;
  const artifact = compileProgram(program, { seed: 71, face: observation, inherited: inheritedPoints, provenance: 'rehearsal' });
  const work = artifact.create(), framing = measureFraming ? createPreviewFraming(work)
    : { solo: { x: 290, y: 246, size: 180, region: { x: 18, y: 18, width: 544, height: 456 } } };
  return { artifact, work, framing, plan: createFaceFormation({ artifact, work, framing }) };
}

test('formation preserves real input and compiler mapping, without inventing facial nodes', () => {
  const { artifact, plan } = fixture({ inheritedPoints: inherited });
  assert.ok(plan); assert.equal(plan.duration, 4.8);
  assert.deepEqual(plan.face, face);
  assert.deepEqual(plan.mapping, faceMapping(face, artifact.program.openness));
  assert.deepEqual(plan.outline, faceMapping(face).descriptor.outline);
  assert.equal(plan.final.nodes.length, plan.mappedNodeCount + 1);
  assert.equal(plan.inheritedCount, 1);
  assert.notEqual(plan.mappedNodeCount, 32);
  assert.deepEqual(plan.baseline.nodes.at(-1), plan.final.nodes.at(-1), '继承节点不能被轮廓重新映射');
  assert.match(sampleFaceFormation(plan, 2.2).detail, /规则决定/);
  assert.match(sampleFaceFormation(plan, 3.2).detail, /循环复用/);
  const { guides } = sampleFaceFormation(plan, 3.2);
  assert.equal(guides.length, 3);
  for (const guide of guides) {
    assert.equal(guide.sourceIndex, guide.targetIndex % 32);
    assert.equal(guide.targetId, plan.final.nodes[guide.targetIndex].id);
    assert.ok(guide.targetIndex < plan.mappedNodeCount, '导引线不接入继承节点');
  }
  assert.equal(sampleFaceFormation(plan, 4.8).guides, undefined);
  assert.match(plan.ruleLabel, /^演示规则/);
  assert.ok(Object.isFrozen(plan.final.nodes));
});

test('all 36 formations end at the exact production time-zero geometry without changing the live work clock', () => {
  for (const family of FAMILIES) for (const variant of family.variants) {
    const { artifact, work, framing } = fixture({ family: family.id, variant, measureFraming: false });
    work.update({ time: 6.25, signals: { coupling: .4, pullX: .3 } });
    const state = work.exportState(), graph = structuredClone(work.graph), current = structuredClone(work.geometry());
    const plan = createFaceFormation({ artifact, work, framing });
    assert.ok(plan, `${family.id}/${variant}`);
    assert.deepEqual(sampleFaceFormation(plan, 4.8).frame, artifact.create().geometry());
    assert.deepEqual(sampleFaceFormation(plan, 500).frame, artifact.create().geometry());
    for (const elapsed of [0, .96, 1.6, 2.2, 3.05, 3.9, 4.15, 4.8]) {
      const sample = sampleFaceFormation(plan, elapsed);
      if (sample.frame) for (const node of sample.frame.nodes) {
        assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
      }
    }
    assert.deepEqual(work.exportState(), state);
    assert.deepEqual(work.graph, graph);
    assert.deepEqual(work.geometry(), current);
  }
});

test('invalid, missing, degenerate or mismatched observations skip formation rather than fabricating a face', () => {
  const { artifact, work, framing } = fixture();
  for (const badFace of [undefined, [], face.slice(1), face.map(() => ({ x: 0, y: 0 })), [{ x: NaN, y: 0 }]]) {
    assert.equal(createFaceFormation({ artifact: { ...artifact, face: badFace }, work, framing }), null);
  }
  const changed = face.map(point => ({ ...point, x: point.x * .8 }));
  assert.equal(createFaceFormation({ artifact: { ...artifact, face: changed }, work, framing }), null);
  assert.equal(createFaceFormation({ artifact, work, framing, width: NaN }), null);
});

test('normalization is a uniform coordinate transform and reports measured rather than clamped proportion', () => {
  const wideFace = face.map(point => ({ x: point.x * 2.4, y: point.y * .7 }));
  const { plan } = fixture({ observation: wideFace });
  assert.ok(plan.measuredRatio > 1.5);
  assert.equal(plan.mapping.descriptor.ratio, 1.5);
  const normalized = sampleFaceFormation(plan, 1.8).outline;
  const sourceRatio = Math.hypot(wideFace[0].x - wideFace[1].x, wideFace[0].y - wideFace[1].y)
    / Math.hypot(wideFace[8].x - wideFace[9].x, wideFace[8].y - wideFace[9].y);
  const normalizedRatio = Math.hypot(normalized[0].x - normalized[1].x, normalized[0].y - normalized[1].y)
    / Math.hypot(normalized[8].x - normalized[9].x, normalized[8].y - normalized[9].y);
  assert.ok(Math.abs(sourceRatio - normalizedRatio) < 1e-12);
  assert.ok(sampleFaceFormation(plan, 1.8).detail.includes(plan.measuredRatio.toFixed(2)));
});

function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, name) => (...args) => calls.push([name, ...args]),
    set: (_, name, value) => { calls.push([name, value]); return true; },
  });
  return { ctx, calls };
}

test('completed Canvas drawing is exactly the existing B drawGeometry material and framing', () => {
  const { artifact, framing, plan } = fixture();
  const actual = recorder(), expected = recorder();
  assert.equal(drawFaceFormation(actual.ctx, plan, 4.8).done, true);
  drawGeometry(expected.ctx, artifact.create().geometry(), {
    ...framing.solo, time: 0, seed: artifact.seed, fibers: 8, opacity: 1,
  });
  assert.deepEqual(actual.calls, expected.calls);
  assert.ok(!actual.calls.some(call => call[0] === 'clearRect'), '背景由调用方管理');
});

test('monochrome contour formation also removes coloured guides without changing its final geometry', () => {
  const { artifact, framing, plan } = fixture(), material = { visualStyle: 'mono', background: '#000000' };
  const stages = recorder();
  for (const elapsed of [0, .3, 1.2, 2.5, 3.5, 4.8]) drawFaceFormation(stages.ctx, plan, elapsed, material);
  const colors = stages.calls.filter(call => ['strokeStyle', 'fillStyle'].includes(call[0])).map(call => call[1]);
  assert.ok(colors.length > 0);
  assert.ok(colors.every(color => /^#([\da-f]{2})\1\1$/i.test(color)));
  const actual = recorder(), expected = recorder();
  drawFaceFormation(actual.ctx, plan, 4.8, material);
  drawGeometry(expected.ctx, artifact.create().geometry(), {
    ...framing.solo, time: 0, seed: artifact.seed, fibers: 8, opacity: 1, ...material,
  });
  assert.deepEqual(actual.calls, expected.calls);
});

test('drawing earlier stages is deterministic, bounded and independent of previous samples', () => {
  const { plan } = fixture();
  const first = recorder(), second = recorder();
  for (const elapsed of [0, .3, 1.2, 2.5, 3.5, 4.2]) drawFaceFormation(first.ctx, plan, elapsed);
  for (const elapsed of [0, .3, 1.2, 2.5, 3.5, 4.2]) drawFaceFormation(second.ctx, plan, elapsed);
  assert.deepEqual(first.calls, second.calls);
  assert.equal(sampleFaceFormation(plan, 4.799).done, false);
  assert.equal(sampleFaceFormation(plan, 4.8).done, true);
  assert.equal(sampleFaceFormation(plan, NaN).stage, 'observation');
  assert.equal(sampleFaceFormation(plan, -1).stage, 'observation');
});
