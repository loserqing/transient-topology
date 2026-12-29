import test from 'node:test';
import assert from 'node:assert/strict';
import { World, MAX_RESIDENTS } from '../src/world.js';
import { createAssemblyWorld, assemblyProposal, assemblyGroups } from '../src/demo/assembly-groups.js';
import { rehearsalArtifact } from '../src/demo/light-rehearsal.js';
import { measureMountEnvelope, mountingBox, mountingGap } from '../src/mount-envelope.js';
import { ExhibitionSession } from '../src/runtime/exhibition-session.js';

const step = (world, seconds) => { for (let t = 0; t < Math.ceil(seconds * 10); t++) world.step(.1); };
function add(world, n, hint) {
  const { artifact, ports } = rehearsalArtifact(n);
  const item = world.addArtifact(artifact, assemblyProposal(world, n, hint));
  world.setPorts(item.id, ports);
  return item;
}
function populate(count) {
  const world = createAssemblyWorld();
  for (let n = 1; n <= count; n++) { add(world, n); step(world, 3); }
  return world;
}
function reachable(ids, connections) {
  const allowed = new Set(ids), found = new Set([ids[0]]), queue = [ids[0]];
  for (const id of queue) for (const edge of connections) {
    const next = edge.a === id ? edge.b : edge.b === id ? edge.a : null;
    if (allowed.has(next) && !found.has(next)) { found.add(next); queue.push(next); }
  }
  return found.size;
}

test('the demo has two compact connected assemblies, local loops and one protected shared shaft', () => {
  const world = populate(MAX_RESIDENTS), summary = assemblyGroups(world);
  assert.deepEqual(summary.groups.map(group => group.memberIds.length), [10, 8]);
  assert.equal(summary.crossEdgeIds.length, 1);
  const shaft = world.connections.find(edge => edge.id === summary.crossEdgeIds[0]);
  assert.deepEqual(new Set([shaft.a, shaft.b]), new Set(summary.groups.map(group => group.anchorId)));
  assert.equal(world.get(shaft.a).y, world.get(shaft.b).y);
  assert.ok(shaft.aPort && shaft.bPort, 'the shared axis is a real bound permit relation');
  for (const group of summary.groups) {
    assert.ok(group.edgeIds.length > group.memberIds.length, 'multiple local loops use actual graph connections');
    assert.equal(reachable(group.memberIds, world.connections), group.memberIds.length);
    assert.ok(Object.isFrozen(group.memberIds));
  }
  for (const item of world.active) {
    assert.ok(world.connections.filter(edge => edge.a === item.id || edge.b === item.id).length <= 3);
    const box = mountingBox(item, measureMountEnvelope(item));
    for (const other of world.active.filter(other => other.id > item.id)) {
      assert.ok(mountingGap(box, mountingBox(other, measureMountEnvelope(other))) >= .006 - 1e-8);
    }
  }
  assert.deepEqual(createAssemblyWorld(world.snapshot()).snapshot(), world.snapshot());
  assert.deepEqual(new World(world.snapshot()).snapshot(), world.snapshot(), 'the snapshot remains the standard World format');
});

test('released local pockets and true endpoints are reused across snapshot restoration', () => {
  const world = populate(MAX_RESIDENTS), old = world.get('w016');
  const neighbors = world.connections.filter(edge => edge.a === old.id || edge.b === old.id)
    .map(edge => edge.a === old.id ? edge.b : edge.a);
  assert.equal(neighbors.length, 2);
  const hint = { oldId: old.id, oldMount: { x: old.x, y: old.y, scale: old.scale, rotation: old.rotation }, neighborIds: neighbors };
  const mounts = world.active.filter(item => item !== old).map(({ id, x, y, scale, rotation }) => ({ id, x, y, scale, rotation }));
  world.retire(old.id); step(world, 6.1);
  const restored = createAssemblyWorld(world.snapshot());
  assert.deepEqual(assemblyGroups(restored), assemblyGroups(world));
  const originalProposal = assemblyProposal(world, 19, hint), restoredProposal = assemblyProposal(restored, 19, hint);
  assert.deepEqual(restoredProposal, originalProposal);
  assert.equal(originalProposal.targets.length, 2);
  assert.ok(originalProposal.targets.includes('w018'), 'the temporarily disconnected local branch is reconnected');
  const { artifact, ports } = rehearsalArtifact(19);
  const reduced = createAssemblyWorld(world.snapshot());
  const reducedHint = {...hint, oldMount:{...hint.oldMount,scale:.01}};
  const reducedProposal = assemblyProposal(reduced,19,reducedHint);
  const reducedItem = reduced.addArtifact(artifact,reducedProposal);reduced.setPorts(reducedItem.id,ports);
  for (const candidate of [world, restored]) {
    const item = candidate.addArtifact(artifact, originalProposal); candidate.setPorts(item.id, ports); step(candidate, 3);
  }
  const actual = world.get('w019');
  assert.equal(actual.scale,reducedItem.scale,
    'a severely reduced predecessor cannot cap the replacement of this same new form');
  assert.ok(actual.scale>=.12);
  assert.deepEqual(createAssemblyWorld(world.snapshot()).snapshot(),world.snapshot(),
    'a wider replacement still keeps its centre inside the restorable World limits');
  const own = mountingBox(actual,measureMountEnvelope(actual));
  for(const other of world.active.filter(item=>item.id!==actual.id)){
    assert.ok(mountingGap(own,mountingBox(other,measureMountEnvelope(other)))>=.006-1e-8,
      'expanded packing regions never relax the actual motion-envelope clearance');
  }
  assert.deepEqual(restored.snapshot(), world.snapshot());
  assert.deepEqual(world.active.filter(item => item.id !== 'w019').map(({ id, x, y, scale, rotation }) => ({ id, x, y, scale, rotation })), mounts);
  assert.equal(world.active.length, MAX_RESIDENTS);
  const summary = assemblyGroups(world);
  assert.deepEqual(summary.crossEdgeIds, ['w001:w004']);
  for (const group of summary.groups) assert.equal(reachable(group.memberIds, world.connections), group.memberIds.length);
});

test('Session keeps an explicitly selected world factory across install and reset, while default placement stays intact', () => {
  const snapshots = [], defaults = { clientId: 'demo-factory', isLeader: () => true, api: async () => ({ ok: true }) };
  const session = new ExhibitionSession({ ...defaults, worldFactory: snapshot => {
    snapshots.push(snapshot); return createAssemblyWorld(snapshot);
  } });
  session.install(new World().snapshot());
  session.reset(4);
  assert.equal(snapshots.length, 3);
  const custom = add(session.world, 1);
  assert.equal(custom.x, -.52);
  const ordinary = new ExhibitionSession(defaults);
  const { artifact } = rehearsalArtifact(1), expected = new World().addArtifact(artifact);
  assert.deepEqual(ordinary.world.addArtifact(artifact), expected);
  session.dispose(); ordinary.dispose();
});
