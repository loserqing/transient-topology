import test from 'node:test';
import assert from 'node:assert/strict';
import { World, WORLD_LIMITS, MAX_RESIDENTS, MAX_ARCHIVED, MAX_DRIFT_SPEED } from '../src/world.js';

function advance(world, seconds) {
  for (let n = 0; n < Math.ceil(seconds * 20); n += 1) world.step(0.05);
}

function populate(count = MAX_RESIDENTS) {
  const world = new World();
  for (let n = 0; n < count; n += 1) world.add(['orbit', 'traverse', 'membrane'][n % 3], { seed: n * 97 + 1 });
  advance(world, 5);
  return world;
}

function demonstrationWorld() {
  const world = new World();
  [1739, 8127, 3261, 9171, 5013, 7297].forEach((seed, index) => {
    world.add(['orbit', 'traverse', 'membrane'][index % 3], { seed });
  });
  return world;
}

function meanNearestDistance(world) {
  return world.active.reduce((sum, item) => sum + Math.min(...world.active
    .filter((other) => other !== item)
    .map((other) => Math.hypot(item.x - other.x, item.y - other.y))), 0) / world.active.length;
}

test('eighteen artworks with a dominant anchor fit the bounded world with bounded links', () => {
  const world = populate();
  assert.equal(world.active.length, 18);
  assert.ok(world.connections.length > 0);
  for (const item of world.active) {
    assert.equal(item.phase, 'active');
    assert.ok(Math.abs(item.x) + item.scale <= WORLD_LIMITS.x);
    assert.ok(Math.abs(item.y) + item.scale <= WORLD_LIMITS.y);
    assert.ok(item.scale >= 0.12 && item.scale <= 0.35);
    assert.ok(world.connections.filter((edge) => edge.a === item.id || edge.b === item.id).length <= 3);
    const signal = world.signals(item.id);
    assert.ok(Object.values(signal).every(Number.isFinite));
    assert.ok(signal.coupling >= 0 && signal.coupling <= 1);
  }
});

test('birth protection delays links; retirement fades then removes every reference', () => {
  const world = new World();
  const a = world.add('orbit');
  const b = world.add('membrane');
  advance(world, 2);
  assert.equal(world.connections.length, 0);
  advance(world, 3);
  const before = world.connections[0].strength;
  assert.ok(before > 0);
  assert.equal(world.retire(a.id), true);
  advance(world, 3);
  assert.ok(world.connections[0].strength > 0 && world.connections[0].strength < before);
  advance(world, 3.1);
  assert.equal(a.phase, 'archived');
  assert.equal(world.connections.length, 0);
  assert.equal(b.phase, 'active');
  assert.deepEqual(world.signals(b.id), { pullX: 0, pullY: 0, coupling: 0, phase: 0 });
});

test('new arrivals preserve existing positions and limit retained instances', () => {
  const world = populate();
  const before = world.items.map(({ id, x, y }) => ({ id, x, y }));
  world.add('traverse');
  assert.equal(world.active.length, MAX_RESIDENTS + 1);
  assert.equal(world.get(before[0].id).phase, 'dissolving');
  for (const original of before) {
    assert.equal(world.get(original.id).x, original.x);
    assert.equal(world.get(original.id).y, original.y);
  }
  for (let n = 0; n < 150; n += 1) world.add('orbit');
  assert.ok(world.items.filter((item) => item.phase === 'archived').length <= MAX_ARCHIVED);
  assert.ok(world.active.length <= MAX_RESIDENTS + 1);
  assert.equal(world.active.filter((item) => item.phase === 'birth' || item.phase === 'active').length, MAX_RESIDENTS);
  assert.equal(new Set(world.items.map((item) => item.id)).size, world.items.length);
});

test('snapshot restores layout, source, links, stages and deterministic future', () => {
  const world = populate(8);
  world.items[0].source = 'class Artwork { geometry() { return {}; } }';
  world.retire(world.items[1].id);
  world.storeFragments(world.items[1].id, { nodes: [{ x: 0.3, y: -0.2, tone: 3, r: 0.04, shape: 'square' }] });
  advance(world, 1);
  const snapshot = JSON.parse(JSON.stringify(world.snapshot()));
  const restored = new World(snapshot);
  assert.deepEqual(restored.snapshot(), snapshot);
  for (let n = 0; n < 50; n += 1) { world.step(0.05); restored.step(0.05); }
  assert.deepEqual(restored.snapshot(), world.snapshot());
  const id = restored.add('traverse').id;
  assert.equal(id, world.add('traverse').id);
  assert.equal(new Set(restored.items.map((item) => item.id)).size, restored.items.length);
  assert.deepEqual(restored.snapshot(), world.snapshot());
});

test('neighbor signals reflect actual connection removal', () => {
  const world = populate(2);
  const [a, b] = world.items;
  assert.ok(world.signals(a.id).coupling > 0);
  assert.ok(Math.abs(world.signals(a.id).pullX) + Math.abs(world.signals(a.id).pullY) > 0);
  const phase = world.signals(a.id).phase;
  advance(world, 0.5);
  assert.notEqual(world.signals(a.id).phase, phase);
  world.retire(b.id);
  advance(world, 6.1);
  assert.equal(world.signals(a.id).coupling, 0);
});

test('invalid snapshots and input are rejected without changing the live world', () => {
  const world = populate(3);
  const before = world.snapshot();
  const invalid = [
    (value) => { value.version = 99; },
    (value) => { value.time = NaN; },
    (value) => { value.items[0].seed = -1; },
    (value) => { value.items[0].x = Infinity; },
    (value) => { value.items[0].vx = NaN; },
    (value) => { value.items[0].vy = MAX_DRIFT_SPEED * 2; },
    (value) => { value.items[0].vx = MAX_DRIFT_SPEED; value.items[0].vy = MAX_DRIFT_SPEED; },
    (value) => { value.items[0].kind = 'unknown'; },
    (value) => { value.items[1].id = value.items[0].id; },
    (value) => { value.nextId = 1; },
    (value) => { value.connections[0].b = 'w999'; },
    (value) => { value.items[0].inherited = [{ x: 0, y: NaN }]; },
  ];
  for (const corrupt of invalid) {
    const value = structuredClone(before);
    corrupt(value);
    assert.throws(() => new World(value), TypeError);
  }
  assert.throws(() => world.add('missing'));
  assert.throws(() => world.add('orbit', { seed: NaN }));
  assert.throws(() => world.add('orbit', { inherited: [{ x: Infinity, y: 0 }] }));
  assert.throws(() => world.step(-1));
  assert.deepEqual(world.snapshot(), before);
});

test('fragments are finite, bounded, idempotent and survive restoration', () => {
  const world = populate();
  for (const item of world.items) {
    const frame = { nodes: Array.from({ length: 60 }, (_, index) => ({ x: Math.cos(index), y: Math.sin(index), tone: 2 })) };
    world.storeFragments(item.id, frame);
    world.storeFragments(item.id, frame);
  }
  assert.equal(world.fragments.length, 48);
  assert.equal(new Set(world.fragments.map((fragment) => fragment.id)).size, 48);
  assert.deepEqual(new World(world.snapshot()).snapshot(), world.snapshot());
  const fragment = world.fragments.at(-1);
  const next = world.add('membrane', { inherited: [{ x: fragment.localX, y: fragment.localY, r: fragment.r, shape: fragment.shape, tone: fragment.tone, from: fragment.sourceId }] });
  assert.equal(next.inherited[0].from, fragment.sourceId);
  assert.equal(next.inherited[0].tone, fragment.tone);
  assert.equal(next.inherited[0].r, fragment.r);
});

test('frame stall cannot skip directly through a lifecycle stage', () => {
  const world = new World();
  const item = world.add('orbit');
  world.step(100);
  assert.equal(world.time, 0.1);
  assert.equal(item.phase, 'birth');
});

test('the initial six-part composition is closer while retaining individual space', () => {
  const world = demonstrationWorld();
  // Measured with the same six seeds before the compact-composition change.
  const previousMeanDistance = 0.6554435065932439;
  const ratio = meanNearestDistance(world) / previousMeanDistance;
  assert.ok(ratio >= 0.7 && ratio <= 0.8, `spacing ratio ${ratio}`);
  for (const item of world.items) {
    const nearest = Math.min(...world.items.filter((other) => other !== item)
      .map((other) => Math.hypot(item.x - other.x, item.y - other.y) - item.scale - other.scale));
    assert.ok(nearest >= 0, 'new artwork keeps a positive boundary gap');
  }
});

test('mounted artworks keep exact positions through time, admission, retirement and frame stalls', () => {
  const world = demonstrationWorld();
  const positions = new Map(world.items.map(({ id, x, y, rotation }) => [id, { x, y, rotation }]));
  for (let step = 0; step < 1200; step++) {
    if (step === 100) world.add('traverse');
    if (step === 300) world.retire('w002');
    world.step(.05);
    for (const item of world.items) {
      const original = positions.get(item.id);
      if (original) assert.deepEqual({ x: item.x, y: item.y, rotation: item.rotation }, original);
      assert.equal(item.vx, 0); assert.equal(item.vy, 0);
    }
  }
  const beforePause = world.snapshot();
  world.step(0);
  assert.deepEqual(world.snapshot(), beforePause);
  const original = world.items.map(({ x, y }) => ({ x, y }));
  world.step(500);
  assert.deepEqual(world.items.map(({ x, y }) => ({ x, y })), original);
});

test('old velocity-bearing archives restore at their saved mounting positions without drift', () => {
  const source = demonstrationWorld();
  advance(source, 5);
  for (const time of [5, 90, 400, 3200]) {
    const snapshot = source.snapshot(); snapshot.time = time;
    snapshot.items.forEach((item, index) => {
      item.vx = index % 2 ? -.008 : .008; item.vy = .005;
    });
    const before = snapshot.items.map(({ x, y }) => ({ x, y }));
    const restored = new World(snapshot);
    advance(restored, 10);
    assert.deepEqual(restored.items.map(({ x, y }) => ({ x, y })), before);
    restored.items.forEach(item => { assert.equal(item.vx, 0); assert.equal(item.vy, 0); });
    const continuation = new World(restored.snapshot());
    advance(restored, 5); advance(continuation, 5);
    assert.deepEqual(continuation.snapshot(), restored.snapshot());
  }
});

test('a full mounted world remains bounded without accumulating forces or position error', () => {
  const world = populate();
  const positions = world.items.map(({ x, y }) => ({ x, y }));
  for (let step = 0; step < 600; step++) {
    world.step(.1);
    for (const item of world.active) {
      assert.ok(Math.abs(item.x) + item.scale <= WORLD_LIMITS.x);
      assert.ok(Math.abs(item.y) + item.scale <= WORLD_LIMITS.y);
      assert.equal(item.vx, 0); assert.equal(item.vy, 0);
    }
  }
  assert.deepEqual(world.items.map(({ x, y }) => ({ x, y })), positions);
});

test('version-one static snapshots preserve mounting coordinates and omit transport migration', () => {
  const source = demonstrationWorld();
  advance(source, 5);
  const snapshot = source.snapshot();
  snapshot.items.forEach(item => { delete item.vx; delete item.vy; });
  const restored = new World(snapshot), before = restored.items.map(({ x, y }) => ({ x, y }));
  advance(restored, 30);
  assert.deepEqual(restored.items.map(({ x, y }) => ({ x, y })), before);
  assert.deepEqual(new World(restored.snapshot()).snapshot(), restored.snapshot());
});
