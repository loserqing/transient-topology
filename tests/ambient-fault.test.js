import test from 'node:test';
import assert from 'node:assert/strict';
import { AmbientFaultController, ambientFaultAt, ambientFaultDuration,
  MAX_AMBIENT_AFFECTED, AMBIENT_INTERVAL_SECONDS } from '../src/ambient-fault.js';
import { FULL_COOLDOWN_SECONDS } from '../src/topology-fault.js';

function fixture() {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  return { world: { time: 0, active: ids.map(id => ({ id, phase: 'active', portIds: ['p'] })),
    connections: [['a', 'b'], ['a', 'c'], ['a', 'd'], ['a', 'e'], ['b', 'f']]
      .map(([a, b]) => ({ id: `${a}:${b}`, a, b, aPort: 'p', bPort: 'p' })) },
  frames: new Map(ids.map(id => [id, { geometry: [] }])) };
}

function run(controller, world, frames, seconds, options = {}) {
  const events = []; let previous;
  for (let tick = 0; tick <= seconds * 10; tick++) {
    world.time = tick / 10;
    controller.update(world, { frames, ...options });
    if (controller.event && controller.event !== previous) { previous = controller.event; events.push(previous); }
  }
  return events;
}

test('running transients are deterministic and never mutate graph, work or frame data', () => {
  const first = fixture(), second = fixture();
  const before = JSON.stringify({ active: first.world.active, connections: first.world.connections, frames: [...first.frames] });
  const a = run(new AmbientFaultController({ seed: 123 }), first.world, first.frames, 240);
  const b = run(new AmbientFaultController({ seed: 123 }), second.world, second.frames, 240);
  assert.deepEqual(a, b);
  assert.ok(a.some(event => event.level === 'full'));
  assert.ok(a.filter(event => event.level === 'local').length > a.filter(event => event.level === 'full').length);
  assert.equal(JSON.stringify({ active: first.world.active, connections: first.world.connections, frames: [...first.frames] }), before);
  for (let i = 1; i < a.length; i++) {
    assert.ok(a[i].at - a[i - 1].at >= AMBIENT_INTERVAL_SECONDS[0]);
    assert.ok(a[i].at - a[i - 1].at <= AMBIENT_INTERVAL_SECONDS[1] + .1);
  }
});

test('affected pieces are bounded, have frames and use only direct valid bound neighbors', () => {
  const { world, frames } = fixture();
  world.connections.push({ id: 'bad', a: 'c', b: 'f', aPort: 'missing', bPort: 'p' });
  world.active.find(item => item.id === 'e').phase = 'birth';
  frames.delete('d');
  const events = run(new AmbientFaultController({ seed: 42 }), world, frames, 120);
  assert.ok(events.length > 5);
  for (const event of events) {
    const [root, ...neighbors] = event.affectedIds;
    assert.ok(event.affectedIds.length <= MAX_AMBIENT_AFFECTED);
    assert.ok(event.affectedIds.every(id => frames.has(id) && id !== 'e'));
    for (const neighbor of neighbors) assert.ok(world.connections.some(edge => edge.aPort === 'p'
      && ((edge.a === root && edge.b === neighbor) || (edge.b === root && edge.a === neighbor))));
    assert.equal(event.source, 'ambient');
    assert.ok(!('counts' in event), 'running transients must not claim structural changes');
  }
});

test('full cuts share the topology cooldown and are single brief inversions', () => {
  const { world, frames } = fixture();
  const events = run(new AmbientFaultController({ seed: 123 }), world, frames, 300, { lastFullAt: 40 });
  const full = events.filter(event => event.level === 'full');
  assert.ok(full.length > 1);
  assert.ok(full[0].at >= 40 + FULL_COOLDOWN_SECONDS);
  for (let i = 1; i < full.length; i++) assert.ok(full[i].at - full[i - 1].at >= FULL_COOLDOWN_SECONDS);
  const event = full[0];
  assert.equal(ambientFaultAt(event.at, event).phase, 'invert');
  assert.equal(ambientFaultAt(event.at, event).inverted, true);
  assert.equal(ambientFaultAt(event.at + .1, event).background, '#000000');
  assert.equal(ambientFaultAt(event.at + ambientFaultDuration(event), event).active, false);
  assert.ok(ambientFaultDuration(event) >= .08 && ambientFaultDuration(event) <= .16);
  assert.equal(ambientFaultAt(event.at, event).fault.source, 'ambient');
  assert.equal(ambientFaultAt(event.at, event).visualStyle, 'mono');
});

test('local cuts never change the background or acquire global pigment', () => {
  const event = { at: 5, level: 'local', reason: 'ambient-pigment', variant: 1, affectedIds: ['a', 'b'] };
  assert.equal(ambientFaultDuration(event), .31);
  for (const offset of [0, .02, .07, .15, .25]) {
    const visual = ambientFaultAt(5 + offset, event);
    assert.equal(visual.background, '#000000');
    assert.equal(visual.gain, 0);
    assert.deepEqual(visual.affectedIds, ['a', 'b']);
  }
  assert.equal(ambientFaultAt(5.01, event).visualStyle, 'fault');
  assert.equal(ambientFaultAt(5.08, event).visualStyle, 'mono');
  assert.equal(ambientFaultAt(6, event).active, false);
});

test('empty, unrendered and birth-only scenes never schedule flashes', () => {
  const { world, frames } = fixture();
  const controller = new AmbientFaultController();
  assert.equal(run(controller, world, new Map(), 30).length, 0);
  assert.equal(controller.nextAt, null);
  world.active.forEach(item => { item.phase = 'birth'; });
  assert.equal(run(controller, world, frames, 30).length, 0);
  world.active = [];
  assert.equal(run(controller, world, frames, 30).length, 0);
});

for (const flag of ['paused', 'blocked', 'reducedMotion']) {
  test(`${flag} suppresses current cuts, consumes no per-frame randomness and resumes without catch-up`, () => {
    const { world, frames } = fixture();
    const controller = new AmbientFaultController();
    run(controller, world, frames, 20);
    const randomBefore = controller.randomState;
    for (let i = 0; i < 100; i++) {
      world.time += .1;
      const visual = controller.update(world, { frames, [flag]: true });
      assert.equal(visual.active, false);
    }
    assert.equal(controller.randomState, randomBefore);
    assert.equal(controller.event, null);
    assert.equal(controller.nextAt, null);
    assert.equal(controller.update(world, { frames }).active, false);
    assert.ok(controller.nextAt >= world.time + 8);
  });
}

test('hidden windows, missed time and resets never replay expired events', () => {
  const { world, frames } = fixture();
  const controller = new AmbientFaultController();
  run(controller, world, frames, 20);
  const randomBefore = controller.randomState;
  for (let i = 0; i < 50; i++) controller.update(world, { frames, visible: false });
  assert.equal(controller.randomState, randomBefore);
  world.time += 80;
  assert.equal(controller.update(world, { frames }).active, false);
  assert.equal(controller.nextAt, null);
  world.time += .1;
  assert.equal(controller.update(world, { frames }).active, false);
  assert.ok(controller.nextAt >= world.time + 8);
  world.time = 0;
  assert.equal(controller.update(world, { frames }).active, false);
  assert.equal(controller.lastFullAt, -Infinity);
  assert.ok(controller.nextAt >= 8 && controller.nextAt <= 16);
  const replacement = fixture();
  assert.equal(controller.update(replacement.world, { frames: replacement.frames }).active, false);
  assert.equal(controller.event, null);
});

test('a new topology event can cancel a current running cut immediately', () => {
  const { world, frames } = fixture();
  const controller = new AmbientFaultController();
  controller.update(world, { frames });
  while (!controller.event) { world.time += .1; controller.update(world, { frames }); }
  assert.equal(ambientFaultAt(world.time, controller.event).active, true);
  assert.equal(controller.update(world, { frames, blocked: true }).active, false);
  assert.equal(controller.event, null);
});
