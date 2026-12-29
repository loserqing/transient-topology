import test from 'node:test';
import assert from 'node:assert/strict';
import { World, MAX_RESIDENTS } from '../src/world.js';
import { createGeneratedWork } from '../src/generation/index.js';
import { PERMIT_TRAVEL_SECONDS, PERMIT_SLOT_SECONDS } from '../src/permission-flow.js';

const advance = (world, seconds) => {
  for (let left = seconds; left > 1e-9; left -= .025) world.step(Math.min(.025, left));
};
function add(world, seed, targets = [], mode = 'cluster', bind = true) {
  const artifact = { id: `work-${seed}`, jobId: `round-${seed}`, seed, face: [], inherited: [], provenance: 'rehearsal',
    program: { version: 1, family: 'gear', variant: 'planetary', count: 20, tempo: .14, operations: [] } };
  const work = createGeneratedWork(artifact.program, artifact);
  const item = world.addArtifact({ ...artifact, ...(bind ? { portIds: work.geometry().ports } : {}) }, { mode, targets });
  return { item, work };
}
function pair() {
  const world = new World(), a = add(world, 71);
  advance(world, 3);
  const b = add(world, 72, [a.item.id]);
  while (!world.permitPulses.length) world.step(.025);
  return { world, a, b };
}

test('isolated works use the original autonomous clock without permission traffic', () => {
  const world = new World(), { item, work } = add(world, 71, [], 'independent');
  advance(world, 6);
  assert.equal(world.permitState(item.id).connected, false);
  assert.equal(Object.hasOwn(world.signals(item.id), 'motionTime'), false);
  work.update({ time: 1, signals: world.signals(item.id) }); const before = work.geometry();
  work.update({ time: 2, signals: world.signals(item.id) }); assert.notDeepEqual(work.geometry(), before);
  assert.deepEqual(world.permitPulses, []);
});

test('permission waits until both actual geometry ports have been bound', () => {
  const world = new World(), a = add(world, 71, [], 'cluster', false), b = add(world, 72, [a.item.id], 'cluster', false);
  advance(world, 4); assert.deepEqual(world.permitPulses, []);
  world.setPorts(a.item.id, a.work.geometry().ports);
  assert.deepEqual(world.permitPulses, []);
  world.setPorts(b.item.id, b.work.geometry().ports);
  assert.equal(world.permitPulses.length, 1);
  assert.equal(world.signals(a.item.id).motionTime, world.time);
  assert.equal(world.signals(b.item.id).motionTime, world.time);
});

test('both machines hold in transit; only the actual receiving machine advances after arrival', () => {
  const { world, a, b } = pair();
  const initial = new Map([a, b].map(({ item }) => [item.id, world.signals(item.id).motionTime]));
  const pulse = world.permitPulses[0];
  assert.equal(pulse.received, false);
  assert.equal(pulse.from, a.item.id); assert.equal(pulse.to, b.item.id);
  const edge = world.connections.find(value => value.id === pulse.edgeId);
  assert.ok(edge.aPort && edge.bPort);
  advance(world, PERMIT_TRAVEL_SECONDS - .05);
  for (const { item } of [a, b]) {
    assert.equal(world.permitState(item.id).running, false);
    assert.equal(world.signals(item.id).motionTime, initial.get(item.id));
  }
  advance(world, .15);
  assert.equal(world.permitPulses[0].received, true);
  assert.equal(world.permitState(b.item.id).running, true);
  assert.equal(world.permitState(a.item.id).running, false);
  assert.ok(world.signals(b.item.id).motionTime > initial.get(b.item.id));
  assert.equal(world.signals(a.item.id).motionTime, initial.get(a.item.id));
  advance(world, PERMIT_SLOT_SECONDS);
  assert.equal(world.permitPulses[0].to, a.item.id);
  assert.equal(world.permitState(a.item.id).running, true);
  assert.equal(world.permitState(b.item.id).running, false);
});

test('a new neighbour changes the existing local waiting order without resetting mechanical positions', () => {
  const { world, a } = pair();
  const beforeAdmission = new World(world.snapshot());
  const newcomer = add(world, 73, [a.item.id]);
  while (newcomer.item.phase === 'birth') {
    const before = new Map(world._motionClocks);
    world.step(.025);
    for (const [id, value] of before) {
      const delta = world.signals(id).motionTime - value;
      assert.ok(delta >= -1e-10 && delta <= .025 + 1e-10, 'admission preserves the accumulated mechanical clock');
    }
  }
  assert.equal(world.permitPulses[0].from, a.item.id);
  assert.equal(world.permitPulses[0].to, newcomer.item.id, 'newest adjacent member takes the first local receiving slot');
  const affected = world._permitGroups[0].members;
  assert.equal(affected.length, 3);
  assert.notDeepEqual(world._permitGroups[0].route, beforeAdmission._permitGroups[0].route);
  const initialClocks = affected.map(id => world.signals(id).motionTime);
  advance(world, world._permitGroups[0].route.length * PERMIT_SLOT_SECONDS + .05);
  affected.forEach((id, index) => assert.ok(world.signals(id).motionTime > initialClocks[index], 'every member eventually receives permission'));
});

test('pause, restoration and continuation replay the same pulses, clocks and mechanical geometry', () => {
  const { world, a } = pair();
  advance(world, 4.35);
  const snapshot = world.snapshot(), restored = new World(snapshot);
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(restored.permitPulses, world.permitPulses);
  world.step(0); assert.deepEqual(world.snapshot(), snapshot);
  const secondWork = createGeneratedWork(a.item.program, a.item);
  for (let index = 0; index < 160; index++) {
    world.step(.025); restored.step(.025);
    assert.deepEqual(restored.permitPulses, world.permitPulses);
    a.work.update({ time: world.time - a.item.bornAt, signals: world.signals(a.item.id) });
    secondWork.update({ time: restored.time - a.item.bornAt, signals: restored.signals(a.item.id) });
    assert.deepEqual(secondWork.geometry(), a.work.geometry());
  }
  assert.deepEqual(restored.snapshot(), world.snapshot());
});

test('disconnect restores autonomous advancement without a clock jump; old snapshots migrate from their saved time', () => {
  const { world, a, b } = pair(); advance(world, 3);
  const prior = world.signals(a.item.id).motionTime;
  world.retire(b.item.id);
  assert.equal(world.permitState(a.item.id).connected, false);
  assert.equal(world.signals(a.item.id).motionTime, prior);
  advance(world, 1);
  assert.ok(Math.abs(world.signals(a.item.id).motionTime - prior - 1) < 1e-9);
  const old = pair().world.snapshot(); delete old.mechanics;
  const restored = new World(old);
  for (const item of restored.active) assert.equal(restored.signals(item.id).motionTime, old.time - item.bornAt);
  assert.deepEqual(new World(restored.snapshot()).snapshot(), restored.snapshot());
});

test('eighteen residents bound permits and snapshots and no connected component moves every member together', () => {
  const world = new World();
  for (let seed = 1; seed <= 90; seed++) {
    add(world, seed); advance(world, 3);
    assert.ok(world.active.length <= MAX_RESIDENTS + 1);
    assert.ok(world._motionClocks.size <= MAX_RESIDENTS + 1);
    assert.ok(world.permitPulses.length <= Math.ceil(MAX_RESIDENTS / 2));
    for (const group of world._permitGroups) {
      const moving = group.members.filter(id => world.permitState(id).running);
      assert.ok(moving.length < group.members.length);
      assert.ok(group.route.length <= (group.members.length - 1) * 2);
    }
  }
  assert.deepEqual(new World(world.snapshot()).snapshot(), world.snapshot());
});

test('invalid persisted permission routes and clocks are rejected', () => {
  const { world } = pair(); const snapshot = world.snapshot();
  for (const corrupt of [
    value => { value.mechanics.groups[0].signature = 'unknown'; },
    value => { value.mechanics.groups[0].startedAt = Infinity; },
    value => { value.mechanics.clocks[0].time = NaN; },
    value => { value.mechanics.clocks[0].id = 'w999'; },
    value => { value.mechanics.clocks.length = 0; },
  ]) {
    const invalid = structuredClone(snapshot); corrupt(invalid);
    assert.throws(() => new World(invalid), TypeError);
  }
});
