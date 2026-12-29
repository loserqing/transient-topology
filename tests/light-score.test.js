import test from 'node:test';
import assert from 'node:assert/strict';
import { World, MAX_RESIDENTS, DISSOLVE_SECONDS } from '../src/world.js';
import { createGeneratedWork, makeProgram } from '../src/generation/index.js';
import { arrivalFocus, scoreLight, routeSlice, LIGHT_BUDGET, REGISTRATION_SECONDS } from '../src/light-score.js';

const advance = (world, seconds) => {
  for (let left = seconds; left > 1e-9; left -= .025) world.step(Math.min(.025, left));
};
function add(world, seed, { targets = [], mode = 'cluster', bind = true } = {}) {
  const artifact = { id: `light-${seed}`, jobId: `round-${seed}`, seed, face: [], inherited: [],
    provenance: 'rehearsal', program: makeProgram(seed, { family: 'gear' }) };
  const work = createGeneratedWork(artifact.program, artifact);
  const item = world.addArtifact({ ...artifact, ...(bind ? { portIds: work.geometry().ports } : {}) }, { mode, targets });
  return { item, work };
}
function pair(bind = true) {
  const world = new World(), a = add(world, 71, { bind });
  const b = add(world, 72, { targets: [a.item.id], bind });
  advance(world, 6);
  return { world, a, b };
}

test('light allocation remains finite and within its shared budget through admission and retirement', () => {
  const world = new World();
  const check = () => {
    const score = scoreLight(world);
    const gains = [...score.items.values()].map(item => item.gain);
    assert.ok(gains.every(gain => Number.isFinite(gain) && gain >= 0));
    assert.ok(score.total >= 0 && score.total <= LIGHT_BUDGET + 1e-12);
    assert.ok(Math.abs(gains.reduce((sum, gain) => sum + gain, 0) - score.total) < 1e-12);
    assert.equal(score.items.size, world.active.length);
  };
  assert.equal(LIGHT_BUDGET, 5.5);
  check();
  for (let seed = 1; seed <= MAX_RESIDENTS + 2; seed++) {
    add(world, seed);
    check();
    advance(world, 3.2);
    check();
  }
  advance(world, DISSOLVE_SECONDS);
  check();
});

test('registration reads only world time and replays after pause and snapshot restoration', () => {
  const world = new World(), { item } = add(world, 31, { mode: 'independent' });
  assert.equal(scoreLight(world).items.get(item.id).progress, 0);
  advance(world, REGISTRATION_SECONDS / 2);
  const snapshot = world.snapshot(), score = scoreLight(world), restored = new World(snapshot);
  assert.ok(Math.abs(score.items.get(item.id).progress - .5) < 1e-12);
  assert.deepEqual(scoreLight(world), score);
  assert.deepEqual(world.snapshot(), snapshot, 'scoring does not mutate persisted composition or clocks');
  world.step(0);
  assert.deepEqual(scoreLight(world), score, 'paused world keeps the same lighting');
  assert.deepEqual(scoreLight(restored), score);
  advance(world, REGISTRATION_SECONDS);
  advance(restored, REGISTRATION_SECONDS);
  assert.equal(scoreLight(world).items.get(item.id).progress, 1);
  assert.deepEqual(scoreLight(restored), scoreLight(world));
});

test('retirement sends light through a bound real connection, arrives at its neighbour, then expires', () => {
  const { world, a, b } = pair();
  const isolated = add(world, 73, { mode: 'independent' });
  world.retire(a.item.id);
  assert.deepEqual(scoreLight(world).releases, []);
  advance(world, 1);
  const inFlight = scoreLight(world), release = inFlight.releases[0];
  assert.equal(inFlight.releases.length, 1);
  const edge = world.connections.find(edge => edge.id === release.edgeId);
  assert.ok(edge.aPort && edge.bPort);
  assert.deepEqual(new Set([edge.a, edge.b]), new Set([release.from, release.to]));
  assert.equal(release.from, a.item.id);
  assert.equal(release.to, b.item.id);
  assert.ok(release.progress > 0 && release.progress < 1);
  assert.equal(release.received, false);
  assert.equal(inFlight.items.get(b.item.id).received, 0);
  assert.equal(inFlight.items.get(isolated.item.id).received, 0);
  const snapshot = world.snapshot();
  assert.deepEqual(scoreLight(new World(snapshot)), inFlight);
  assert.deepEqual(world.snapshot(), snapshot);
  advance(world, 2.2);
  const arrived = scoreLight(world);
  assert.equal(arrived.releases[0].received, true);
  assert.ok(arrived.items.get(b.item.id).received > 0);
  assert.equal(arrived.items.get(isolated.item.id).received, 0);
  advance(world, 1.8);
  assert.equal(a.item.phase, 'dissolving');
  assert.deepEqual(scoreLight(world).releases, [], 'transfer ends before the retired object is archived');
  assert.equal(scoreLight(world).items.get(b.item.id).received, 0);
});

test('unbound links, isolated retirement and two retiring endpoints cannot propagate light', () => {
  const { world, a, b } = pair(false);
  assert.equal(world.connections.length, 1);
  world.retire(a.item.id);
  advance(world, 1);
  assert.deepEqual(scoreLight(world).releases, []);
  world.setPorts(a.item.id, a.work.geometry().ports);
  assert.deepEqual(scoreLight(world).releases, [], 'both endpoints must have geometry ports');
  world.setPorts(b.item.id, b.work.geometry().ports);
  assert.equal(scoreLight(world).releases.length, 1);
  world.retire(b.item.id);
  assert.deepEqual(scoreLight(world).releases, []);

  const solitary = new World(), only = add(solitary, 81, { mode: 'independent' });
  advance(solitary, 6);
  solitary.retire(only.item.id);
  advance(solitary, 3.2);
  assert.deepEqual(solitary.connections, []);
  assert.deepEqual(scoreLight(solitary).releases, []);
});

test('travelling route slices retain corners and handle zero length segments without invalid coordinates', () => {
  const route = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }];
  const expected = [{ x: 6, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 14, y: 10 }];
  assert.deepEqual(routeSlice(route, .2, .8), expected);
  assert.deepEqual(routeSlice(route, .8, .2), expected);
  for (const points of [[], [{ x: 2, y: 3 }], [{ x: 2, y: 3 }, { x: 2, y: 3 }]]) {
    assert.deepEqual(routeSlice(points, 0, 1), []);
  }
  assert.deepEqual(routeSlice(route, .5, .5), []);
  assert.deepEqual(routeSlice([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }], 0, 1),
    [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
});

test('field arrival dims neighbours only after a frame is ready and restores them on the world clock',()=>{
  const {world,a,b}=pair();
  const fresh=add(world,99,{targets:[a.item.id]});
  const frames=new Map([[a.item.id,a.work.geometry()],[b.item.id,b.work.geometry()]]);
  const mounts=new Map([[a.item.id,{x:.1,y:0,scale:.1}],[b.item.id,{x:1,y:0,scale:.1}],
    [fresh.item.id,{x:0,y:0,scale:.1}]]);
  const focus=()=>arrivalFocus(world.active,world.time,frames,mounts);
  advance(world,1.3);
  assert.equal(focus(),null);
  frames.set(fresh.item.id,fresh.work.geometry());
  const before=world.snapshot(), cue=focus();
  assert.equal(cue.id,fresh.item.id);
  assert.equal(cue.gains.has(fresh.item.id),false);
  assert.ok(cue.gains.get(a.item.id)<.35 && cue.gains.get(b.item.id)>.75);
  assert.deepEqual(world.snapshot(),before);
  advance(world,1.3);
  assert.equal(focus().strength,1);
  advance(world,1.4);
  assert.equal(focus(),null);
});
