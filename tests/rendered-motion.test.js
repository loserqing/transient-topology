import test from 'node:test';
import assert from 'node:assert/strict';
import { captureMotionFrame, RenderedMotion, MOTION_LIMITS } from '../src/audio/rendered-motion.js';

function fixture() {
  const item = { id: 'work-1', x: 0, y: 0, scale: .3, rotation: 0, phase: 'active', phaseAt: 0 };
  const node = { id: 'n0', x: 0, y: 0, r: .12, rotation: 0 };
  const input = { world: { time: 0, active: [item] }, frames: new Map([[item.id, { nodes: [node] }]]),
    ids: [item.id], layout: { cx: 500, cy: 400, unit: 400 }, width: 1000, height: 800, lights: [], waiting: false };
  return { item, node, input, capture: () => captureMotionFrame(input) };
}
const silent = { mechanism: 0, light: 0, assembly: 0 };

test('motion capture is bounded and snapshots retain only independent primitive samples', () => {
  const h = fixture();
  h.input.world.active = Array.from({ length: 100 }, (_, i) => ({ ...h.item, id: `work-${i}` }));
  h.input.ids = h.input.world.active.map(item => item.id);
  const nodes = Array.from({ length: 1000 }, (_, i) => ({ ...h.node, id: `n${i}`, x: i / 1000 }));
  h.input.frames = new Map(h.input.ids.map(id => [id, { nodes }]));
  h.input.lights = Array.from({ length: 100 }, (_, i) => ({ id: `l${i}`, x: 400, y: 300, radius: 30, gain: .5 }));
  const snapshot = h.capture();
  assert.equal(snapshot.items.length, MOTION_LIMITS.items);
  assert.equal(snapshot.lights.length, MOTION_LIMITS.lights);
  assert.ok(snapshot.items.every(item => item.nodes.length === MOTION_LIMITS.nodes));
  assert.equal(snapshot.items[0].nodes[0].id, 'n0');
  assert.equal(snapshot.items[0].nodes.at(-1).id, 'n999');
  nodes[0].x = 99; h.input.lights[0].x = 99;
  assert.equal(snapshot.items[0].nodes[0].x, 0);
  assert.notEqual(snapshot.lights[0].x, 99);
});

test('stationary-center rotation registers actual local mechanism motion', () => {
  const h = fixture(), motion = new RenderedMotion();
  motion.observe(h.capture(), 0);
  h.node.rotation = Math.PI / 8;
  motion.observe(h.capture(), 100);
  const value = motion.take();
  assert.ok(value.mechanism > 0);
  assert.equal(value.light, 0);
  assert.equal(value.assembly, 0);
  assert.equal(h.node.x, 0); assert.equal(h.node.y, 0);
});

test('a moving specimen need not have links or a visitor, and undrawn geometry contributes nothing', () => {
  const h = fixture(), motion = new RenderedMotion();
  motion.observe(h.capture(), 0); h.node.x = .05; motion.observe(h.capture(), 100);
  assert.ok(motion.take().mechanism > 0);
  h.input.ids = []; motion.reset(); motion.observe(h.capture(), 200);
  h.node.x = .5; motion.observe(h.capture(), 300);
  assert.deepEqual(motion.take(), silent);
});

test('a world clock alone never makes static geometry or steady lights audible', () => {
  const h = fixture(), motion = new RenderedMotion();
  h.input.lights = [{ id: 'fixed', x: 500, y: 400, radius: 30, gain: .6 }];
  motion.observe(h.capture(), 0);
  for (let at = 50; at <= 2000; at += 50) {
    h.input.world.time = at / 1000; motion.observe(h.capture(), at);
    if (at % 200 === 0) assert.deepEqual(motion.take(), silent);
  }
});

test('birth and dissolution are assembly changes even when their underlying node is at rest', () => {
  for (const phase of ['birth', 'dissolving']) {
    const h = fixture(), motion = new RenderedMotion(); h.item.phase = phase;
    motion.observe(h.capture(), 0);
    h.input.world.time = .1; motion.observe(h.capture(), 100);
    const value = motion.take();
    assert.ok(value.assembly > 0, phase);
    assert.equal(value.mechanism, 0, phase);
  }
});

test('actual camera carriage movement changes assembly without inventing independent specimen movement', () => {
  const h = fixture(), motion = new RenderedMotion(); motion.observe(h.capture(), 0);
  h.input.layout = { cx: 530, cy: 410, unit: 360 }; motion.observe(h.capture(), 100);
  const value = motion.take();
  assert.ok(value.assembly > 0);
  assert.equal(value.mechanism, 0);
  motion.observe(h.capture(), 200); assert.deepEqual(motion.take(), silent);
});

test('light motion and brightness are measured separately from static lights; waiting movement is very quiet', () => {
  const h = fixture(), motion = new RenderedMotion();
  h.input.lights = [{ id: 'contact', x: 400, y: 400, radius: 30, gain: .2 }];
  motion.observe(h.capture(), 0);
  h.input.lights[0].gain = .7; motion.observe(h.capture(), 100);
  assert.ok(motion.take().light > 0);
  h.input.lights[0].x = 430; motion.observe(h.capture(), 200);
  assert.ok(motion.take().light > 0);
  motion.observe(h.capture(), 300); assert.deepEqual(motion.take(), silent);
  h.input.waiting = true; h.input.ids = []; motion.reset(); motion.observe(h.capture(), 400);
  h.input.lights[0].x = 900; motion.observe(h.capture(), 500);
  const waiting = motion.take();
  assert.ok(waiting.light > 0 && waiting.light <= .035);
  assert.equal(waiting.mechanism, 0);
});

test('resize, long frame gaps, bad timestamps and explicit reset cannot catch up old movement', () => {
  const h = fixture(), motion = new RenderedMotion(); motion.observe(h.capture(), 0);
  h.node.x = .1; motion.observe(h.capture(), 100);
  h.node.x = 1; motion.observe(h.capture(), 1000);
  assert.deepEqual(motion.take(), silent);
  h.node.x = .2; h.input.width = 1300; motion.observe(h.capture(), 1100);
  assert.deepEqual(motion.take(), silent);
  h.node.x = .3; motion.observe(h.capture(), 1100);
  assert.deepEqual(motion.take(), silent);
  h.node.x = .4; motion.observe(h.capture(), 1200);
  assert.ok(motion.take().mechanism > 0);
  motion.reset(); h.node.x = -1; motion.observe(h.capture(), 1300);
  assert.deepEqual(motion.take(), silent);
  motion.observe(h.capture(), NaN); assert.deepEqual(motion.take(), silent);
});

test('one aggregate window is consumed once and every signal stays finite in the unit interval', () => {
  const h = fixture(), motion = new RenderedMotion(); motion.observe(h.capture(), 0);
  h.node.x = 2; h.node.rotation = 500; h.input.layout.unit = .001;
  h.input.lights = [{ id: 'new', x: 800, y: 600, radius: 50, gain: 1 }];
  motion.observe(h.capture(), 10);
  const value = motion.take();
  for (const signal of Object.values(value)) assert.ok(Number.isFinite(signal) && signal >= 0 && signal <= 1);
  assert.deepEqual(motion.take(), silent);
});
