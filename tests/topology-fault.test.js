import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/world.js';
import { createGeneratedWork } from '../src/generation/index.js';
import { captureTopology, classifyTopologyChange, faultAt, faultDuration,
  FULL_COOLDOWN_SECONDS, MAX_FAULT_AFFECTED } from '../src/topology-fault.js';

function graph(ids, pairs, extra = {}) {
  return captureTopology({ time: 20,
    active: ids.map(id => ({ id, phase: 'active', portIds: ['p0', 'p1'] })),
    connections: pairs.map(([a, b]) => ({ id: `${a}:${b}`, a, b, aPort: 'p0', bPort: 'p1' })), ...extra });
}
const classify = (before, after, options = {}) => classifyTopologyChange(before, after, { now: 100, ...options });

test('capture copies only live admitted nodes and real bound edges without following render strength', () => {
  const live = { id: 'a', phase: 'active', portIds: ['p'] };
  const birth = { id: 'b', phase: 'birth', portIds: ['p'] };
  const dying = { id: 'c', phase: 'dissolving', portIds: ['p'] };
  const world = { time: 8, active: [live, birth, dying], connections: [
    { id: 'bound', a: 'a', b: 'b', aPort: 'p', bPort: 'p', strength: 0, formedAt: 10 },
    { id: 'unbound', a: 'a', b: 'b', aPort: 'p' },
    { id: 'retiring', a: 'a', b: 'c', aPort: 'p', bPort: 'p' },
    { id: 'missing', a: 'a', b: 'd', aPort: 'p', bPort: 'p' },
    { id: 'invalid-port', a: 'a', b: 'b', aPort: 'unknown', bPort: 'p' },
  ] };
  const snapshot = captureTopology(world);
  assert.deepEqual(snapshot.nodeIds, ['a', 'b']);
  assert.deepEqual(snapshot.edges.map(edge => edge.id), ['bound']);
  assert.deepEqual(snapshot.components, [['a', 'b']]);
  world.connections[0].aPort = 'changed'; live.phase = 'dissolving';
  assert.equal(snapshot.edges[0].aPort, 'p');
  assert.deepEqual(snapshot.nodeIds, ['a', 'b']);
});

test('a leaf replacement or isolated arrival is local even when component counts change', () => {
  const before = graph(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
  const after = graph(['a', 'b', 'n'], [['a', 'b'], ['b', 'n']]);
  const event = classify(before, after, { oldId: 'c', newId: 'n' });
  assert.equal(event.level, 'local');
  assert.equal(event.reason, 'local-admission');
  assert.equal(event.counts.removedEdges, 1);
  assert.equal(event.counts.closedCycles, 0);
  assert.equal(event.counts.splitComponents, 0);
  assert.equal(event.counts.bridgedComponents, 0);
  assert.equal(event.affectedIds[0], 'n');
  const isolated = classify(before, graph(['a', 'b', 'c', 'n'], [['a', 'b'], ['b', 'c']]), { newId: 'n' });
  assert.equal(isolated.level, 'local');
  assert.deepEqual(isolated.affectedIds, ['n']);
});

test('splitting survivors, removing multiple links, bridging components and closing a cycle have distinct evidence', () => {
  const chain = graph(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'd']]);
  const split = classify(chain, graph(['a', 'b', 'c', 'd'], [['a', 'b'], ['c', 'd']]));
  assert.equal(split.level, 'full');
  assert.equal(split.reason, 'component-split');
  assert.equal(split.counts.removedEdges, 1);
  assert.equal(split.counts.splitComponents, 1);

  const triangle = graph(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['a', 'c']]);
  const removal = classify(triangle, graph(['a', 'b'], [['a', 'b']]), { oldId: 'c' });
  assert.equal(removal.level, 'full');
  assert.equal(removal.reason, 'multiple-links-removed');
  assert.equal(removal.counts.removedEdges, 2);
  assert.equal(removal.counts.splitComponents, 0, 'deleting a node is not itself a surviving-component split');

  const apart = graph(['a', 'b', 'c', 'd'], [['a', 'b'], ['c', 'd']]);
  const bridge = classify(apart, graph(['a', 'b', 'c', 'd', 'n'], [['a', 'b'], ['c', 'd'], ['a', 'n'], ['c', 'n']]), { newId: 'n' });
  assert.equal(bridge.reason, 'components-bridged');
  assert.equal(bridge.level, 'full');
  assert.equal(bridge.counts.bridgedComponents, 2);
  assert.equal(bridge.counts.closedCycles, 0);

  const cycle = classify(chain, graph(['a', 'b', 'c', 'd', 'n'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['a', 'n'], ['d', 'n']]), { newId: 'n' });
  assert.equal(cycle.reason, 'cycle-closed');
  assert.equal(cycle.level, 'full');
  assert.equal(cycle.counts.closedCycles, 1);
  assert.equal(cycle.counts.bridgedComponents, 0);
});

test('old loops and edge ordering do not fabricate another cycle or change the variant', () => {
  const before = graph(['a', 'b', 'c'], [['a', 'b'], ['a', 'c'], ['b', 'c']]);
  const pairs = [['a', 'b'], ['a', 'c'], ['b', 'c'], ['c', 'n']];
  const after = graph(['a', 'b', 'c', 'n'], pairs);
  const event = classify(before, after, { newId: 'n' });
  assert.equal(event.level, 'local');
  assert.equal(event.counts.closedCycles, 0);
  assert.deepEqual(classify(before, graph(['n', 'c', 'b', 'a'], [...pairs].reverse()), { newId: 'n' }), event);
  const unchanged = classify(before, before, { newId: 'c' });
  assert.equal(unchanged.reason, 'unchanged');
  assert.deepEqual(unchanged.affectedIds, []);
});

test('repeatable small variations come from graph changes while ordinary arrivals remain local', () => {
  const variants = new Set();
  for (let count = 2; count <= 9; count++) {
    const ids = Array.from({ length: count }, (_, index) => `v${index}`);
    const chain = ids.slice(1).map((id, index) => [ids[index], id]);
    const before = graph(ids, chain), after = graph([...ids, 'new'], [...chain, [ids.at(-1), 'new']]);
    const event = classify(before, after, { newId: 'new' });
    assert.equal(event.level, 'local');
    assert.deepEqual(classify(before, after, { newId: 'new' }), event);
    variants.add(event.variant);
  }
  assert.ok(variants.size >= 2 && variants.size <= 3);
});

test('equivalent replacements stay local even when their intermediate removal splits a group or opens a loop', () => {
  for (const oldPairs of [
    [['a', 'old'], ['old', 'b']],
    [['a', 'old'], ['old', 'b'], ['a', 'b']],
  ]) {
    const before = graph(['a', 'old', 'b'], oldPairs);
    const after = graph(['a', 'new', 'b'], oldPairs.map(pair => pair.map(id => id === 'old' ? 'new' : id)));
    const event = classify(before, after, { oldId: 'old', newId: 'new' });
    assert.equal(event.level, 'local');
    assert.equal(event.reason, 'local-admission');
    assert.equal(event.structuralReason, null);
    assert.equal(event.sameNeighborhoodSubstitution, true);
    assert.equal(event.counts.removedEdges, 2);
    assert.equal(event.counts.addedEdges, 2);
    assert.ok(event.counts.splitComponents || event.counts.closedCycles,
      'the intermediate graph facts remain available without fabricating a full reorganization');
  }
});

test('changed neighbours, a lost branch, or another modified edge prevent equivalent-replacement suppression', () => {
  const before = graph(['a', 'b', 'c', 'old'], [['a', 'old'], ['b', 'old'], ['b', 'c']]);
  for (const pairs of [
    [['a', 'new'], ['c', 'new'], ['b', 'c']],
    [['a', 'new'], ['b', 'c']],
    [['a', 'new'], ['b', 'new']],
  ]) {
    const event = classify(before, graph(['a', 'b', 'c', 'new'], pairs), { oldId: 'old', newId: 'new' });
    assert.equal(event.sameNeighborhoodSubstitution, false);
    assert.equal(event.level, 'full');
    assert.ok(event.structuralReason);
  }
});

test('the full-field cooldown demotes real reorganization while retaining its evidence and local targets', () => {
  const before = graph(['a', 'b'], [['a', 'b']]);
  const after = graph(['a', 'b', 'n'], [['a', 'b'], ['a', 'n'], ['b', 'n']]);
  const lastFullAt = 90;
  const during = classify(before, after, { newId: 'n', now: lastFullAt + FULL_COOLDOWN_SECONDS - .01, lastFullAt });
  assert.equal(during.level, 'local');
  assert.equal(during.reason, 'reorganization-cooldown');
  assert.equal(during.structuralReason, 'cycle-closed');
  assert.equal(during.cooldown, true);
  assert.ok(during.affectedIds.includes('n'));
  const boundary = classify(before, after, { newId: 'n', now: lastFullAt + FULL_COOLDOWN_SECONDS, lastFullAt });
  assert.equal(boundary.level, 'full');
  assert.equal(boundary.cooldown, false);
  assert.deepEqual(during.counts, boundary.counts);
  assert.equal(during.variant, boundary.variant);
});

test('local targets stay bounded even during a large graph change', () => {
  const ids = Array.from({ length: 18 }, (_, index) => `w${index}`);
  const before = graph(ids, ids.slice(1).map(id => [ids[0], id]));
  const after = graph([...ids.slice(1), 'new'], ids.slice(1).map(id => ['new', id]));
  const event = classify(before, after, { oldId: ids[0], newId: 'new', now: 100, lastFullAt: 99 });
  assert.equal(event.level, 'local');
  assert.equal(event.affectedIds[0], 'new');
  assert.equal(event.affectedIds.length, MAX_FAULT_AFFECTED);
  assert.ok(!event.affectedIds.includes(ids[0]));
});

test('an ordinary replacement colours only the new work and direct neighbours, excluding the second ring', () => {
  const before = graph(['old', 'a', 'b', 'secondA', 'secondB'],
    [['old', 'a'], ['old', 'b'], ['a', 'secondA'], ['b', 'secondB']]);
  const after = graph(['new', 'a', 'b', 'secondA', 'secondB'],
    [['new', 'a'], ['new', 'b'], ['a', 'secondA'], ['b', 'secondB']]);
  const event = classify(before, after, { oldId: 'old', newId: 'new' });
  assert.equal(event.level, 'local');
  assert.equal(event.sameNeighborhoodSubstitution, true);
  assert.equal(event.affectedIds[0], 'new');
  assert.deepEqual(new Set(event.affectedIds), new Set(['new', 'a', 'b']));
  assert.ok(!event.affectedIds.includes('secondA'));
  assert.ok(!event.affectedIds.includes('secondB'));
});

function add(world, seed, targets = []) {
  const artifact = { id: `fault-${seed}`, jobId: `synthetic-${seed}`, seed, face: [], provenance: { type: 'rehearsal' },
    program: { version: 1, family: 'gear', variant: 'planetary', count: 20, tempo: .14, operations: [] } };
  const work = createGeneratedWork(artifact.program, artifact);
  const item = world.addArtifact({ ...artifact, portIds: work.geometry().ports }, { mode: targets.length > 1 ? 'bridge' : 'cluster', targets });
  return item;
}
function advance(world, seconds) {
  for (let left = seconds; left > 1e-9; left -= .05) world.step(Math.min(.05, left));
}

test('real World retirement excludes fading edges and equivalent bound replacement stays local', () => {
  const world = new World();
  const a = add(world, 1); advance(world, 3);
  const b = add(world, 2, [a.id]); advance(world, 3);
  const c = add(world, 3, [b.id]); advance(world, 3);
  const before = captureTopology(world);
  assert.equal(world.retire(b.id), true);
  assert.ok(world.connections.some(edge => edge.a === b.id || edge.b === b.id), 'the renderer retains fading edges');
  const retired = captureTopology(world);
  assert.ok(retired.edges.every(edge => edge.a !== b.id && edge.b !== b.id));
  const n = add(world, 4, [a.id, c.id]); advance(world, 2.6);
  const after = captureTopology(world), snapshot = world.snapshot();
  const event = classify(before, after, { oldId: b.id, newId: n.id, now: world.time });
  assert.equal(event.level, 'local');
  assert.equal(event.sameNeighborhoodSubstitution, true);
  assert.equal(event.structuralReason, null);
  assert.equal(event.counts.removedEdges, 2);
  assert.equal(event.counts.addedEdges, 2);
  assert.equal(event.counts.splitComponents, 1);
  assert.equal(event.counts.bridgedComponents, 2);
  assert.equal(event.counts.closedCycles, 0);
  assert.deepEqual(world.snapshot(), snapshot, 'capture and classification never mutate World');
});

test('local cuts stay desaturated and each full event contains one bounded true inversion', () => {
  for (const variant of [0, 1, 2]) for (const level of ['local', 'full']) {
    const event = { at: 100, level, source: 'topology', affectedIds: ['new', 'target'], variant };
    const duration = faultDuration(event), inversions = [], pigmentRuns = [];
    assert.ok(level === 'local' ? duration >= .35 && duration <= .5 : duration <= .95);
    let previousInverse = false, previousPigment = false, inverseFrames = 0;
    for (let index = 0; index < Math.ceil(duration * 1000); index++) {
      const time = event.at + index / 1000, frame = faultAt(time, event);
      assert.deepEqual(faultAt(time, event), frame, 'a paused timestamp produces the same cut');
      const invert = frame.inverted, pigment = frame.visualStyle === 'fault';
      if (invert && !previousInverse) inversions.push(index / 1000);
      if (pigment && !previousPigment) pigmentRuns.push(index / 1000);
      if (invert) inverseFrames++;
      assert.equal(frame.background, '#000000', 'renderer inverts the composite exactly once');
      assert.equal(frame.gain, 0);
      assert.notEqual(frame.visualStyle, 'original', 'the old primary palette is never a fault material');
      if (frame.active) {
        assert.deepEqual(frame.affectedIds, ['new', 'target']);
        assert.equal(frame.fault.source, 'topology');
        assert.equal(frame.fault.level, level);
        assert.ok(frame.fault.cutAt <= time);
      }
      previousInverse = invert; previousPigment = pigment;
    }
    assert.equal(inversions.length, level === 'local' ? 0 : 1);
    assert.equal(pigmentRuns.length, level === 'local' ? 2 : 1);
    if (level === 'full') assert.ok(inverseFrames >= 80 && inverseFrames <= 160);
    for (const time of [99, 100 + duration, 100 + duration + .001, 500]) {
      const quiet = faultAt(time, event);
      assert.equal(quiet.active, false); assert.equal(quiet.inverted, false);
      assert.equal(quiet.background, '#000000'); assert.equal(quiet.phase, 'quiet');
    }
  }
  for (const [time, event] of [[NaN, { at: 0, level: 'full' }], [1, null], [1, { at: NaN, level: 'full' }], [1, { at: 1, level: 'local', affectedIds: [] }]]) {
    assert.equal(faultAt(time, event).active, false);
  }
});

test('inversion uses half-open boundaries and unique stable cut metadata', () => {
  const event = { at: 100, level: 'full', variant: 1, source: 'topology', affectedIds: ['new'] };
  for (const [offset, before, at] of [
    [.045, 'gap', 'invert'], [.165, 'invert', 'gap'], [.24, 'gap', 'pigment'],
    [.31, 'pigment', 'settle'], [.86, 'settle', 'quiet'],
  ]) {
    assert.equal(faultAt(event.at + offset - .000001, event).phase, before);
    assert.equal(faultAt(event.at + offset, event).phase, at);
  }
  const first = faultAt(100.05, event), second = faultAt(100.1, event);
  assert.deepEqual(first.fault, second.fault);
  assert.equal(first.fault.cutAt, 100.045);
  assert.notEqual(first.fault.cut, faultAt(100.25, event).fault.cut);
});
