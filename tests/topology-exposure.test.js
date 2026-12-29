import test from 'node:test';
import assert from 'node:assert/strict';
import { TopologyExposure, exposurePlan } from '../src/topology-exposure.js';

const edge = (a, b, strength) => ({ id: a + b, a, b, aPort: 'p', bPort: 'p', strength });
const scene = () => {
  const active = ['a', 'b', 'c', 'd'].map(id => ({ id, phase: 'active' }));
  return { world: { active, time: 0, revision: 1,
    connections: [edge('a', 'b', 1), edge('b', 'c', .9), edge('a', 'c', .8), edge('c', 'd', .7)] },
    frames: new Map(active.map(({ id }) => [id, {}])) };
};
test('exposure keeps a real path and chooses the actual closing edge; never invents a missing route', () => {
  const { world, frames } = scene();
  const before = structuredClone(world);
  const plan = exposurePlan(world, frames);
  assert.equal(plan.cycle, true);
  assert.equal(plan.linkId, 'ac');
  assert.deepEqual([...plan.heldEdges].sort(), ['ab', 'bc']);
  assert.equal(plan.heldItems.has('d'), false);
  assert.deepEqual(world, before);
  world.connections.splice(2, 1);
  assert.equal(exposurePlan(world, frames).cycle, false);
  frames.delete('b');
  assert.equal(exposurePlan(world, frames), null);
});

test('threshold opening is staged, restores, and yields immediately to interruptions', () => {
  const { world, frames } = scene();
  const exposure = new TopologyExposure({ firstAfter: 0 });
  const draw = (time, blocked = false) => {
    world.time = time;
    return exposure.update(world, frames, { blocked });
  };
  draw(0); draw(1);
  assert.equal(draw(1.6).linkGain, 0);
  assert.equal(draw(2.6).linkGain, 1);
  assert.ok(draw(3).itemGain < .06);
  for (let time = 4; time <= 7; time++) draw(time);
  assert.ok(draw(7.9).itemGain > .98);
  assert.equal(draw(8), null);
  const second = new TopologyExposure({ firstAfter: 0 });
  assert.ok(second.update(world, frames));
  assert.equal(second.update(world, frames, { blocked: true }), null);
  assert.equal(second.update(world, frames), null);
});
