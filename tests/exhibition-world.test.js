import test from 'node:test';
import assert from 'node:assert/strict';
import { World, MAX_RESIDENTS, MAX_ARCHIVED, MAX_CONNECTIONS } from '../src/world.js';
import { compileProgram, makeProgram, createGeneratedWork } from '../src/generation/index.js';
import { ExhibitionSession, GEOMETRY_FPS } from '../src/runtime/exhibition-session.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';
import { validateFacialFeatures } from '../shared/facial-features.js';

function artifact(seed = 17, family = 'branch') {
  const compiled = compileProgram(makeProgram(seed, { family }), { seed, provenance: { type: 'rehearsal' } });
  const { program, source, ruleSource, version, provenance, face, inherited } = compiled;
  return { id: `artifact-${seed}`, jobId: `job-${seed}`, seed, program, source, ruleSource, version, provenance, face, inherited };
}
const advance = (world, seconds) => { for (let n = 0; n < seconds * 20; n++) world.step(.05); };
const flush = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };

class FakeRunner {
  constructor(options) {
    this.options = options;
    this.work = createGeneratedWork(options.program, options);
    this.geometry = this.work.geometry();
    this.initialized = true;
    this.ready = Promise.resolve(this);
    this.onError = options.onError;
  }
  setPaused(value) { this.paused = value; }
  step(input) { this.work.update(input); this.geometry = this.work.geometry(); return this.geometry; }
  evaluateOnce(input) { return this.step({ dt: 0, ...input }); }
  dispose() { this.disposed = true; }
}

function harness({ world = null, leader = true, runnerFactory } = {}) {
  const posts = [], errors = [], runners = [];
  let clock = 0, leading = leader;
  const session = new ExhibitionSession({ clientId: 'c-test', isLeader: () => leading, now: () => clock,
    runnerFactory: runnerFactory || (options => { const runner = new FakeRunner(options); runners.push(runner); return runner; }),
    api: async (path, body) => { posts.push({ path, body: structuredClone(body) }); return { ok: true }; },
    onError: error => errors.push(error),
  });
  const state = { world, worldPaused: false, worldEpoch: 3, running: true, pendingAdmission: null };
  session.updateState(state);
  return { session, state, posts, errors, runners,
    setLeader: value => { leading = value; },
    tick: (dt = .05) => { clock += dt * 1000; session.tick(dt); },
  };
}

test('generated artifacts retain canonical rules and artifact references, restore deterministically, and reject conflicting identities', () => {
  const value = artifact();
  value.source = 'globalThis.arbitraryArchiveCodeMustNotRun = true;';
  const world = new World();
  const item = world.addArtifact(value);
  world.setPorts(item.id, createGeneratedWork(value.program, value).geometry().ports);
  advance(world, 5);
  const restored = new World(JSON.parse(JSON.stringify(world.snapshot())));
  assert.deepEqual(restored.snapshot(), world.snapshot());
  assert.equal(restored.getByArtifact(value.id).source, undefined, 'full emitted source belongs to the separate artifact store');
  assert.equal(restored.getByArtifact(value.id).ruleSource, JSON.stringify(value.program, null, 2));
  assert.equal(restored.addArtifact(value).id, item.id);
  assert.equal(restored.items.length, 1);
  const before = restored.snapshot();
  assert.throws(() => restored.addArtifact({ ...value, seed: 99 }), /another program/);
  assert.throws(() => restored.addArtifact({ ...value, inherited: [{ x: .1, y: .2 }] }), /another program/);
  assert.throws(() => restored.addArtifact({ ...value, id: 'bad', program: { ...value.program, code: 'eval()' } }));
  assert.deepEqual(restored.snapshot(), before);
  advance(world, 4); advance(restored, 4);
  assert.deepEqual(restored.snapshot(), world.snapshot());
  assert.equal(globalThis.arbitraryArchiveCodeMustNotRun, undefined);
});

test('server provenance strings are normalized and legacy generated source does not inflate future snapshots', () => {
  const world = new World();
  const value = { ...artifact(), provenance: 'rehearsal', source: 'x'.repeat(250000), ruleSource: 'x'.repeat(250000) };
  world.addArtifact(value);
  assert.deepEqual(world.items[0].provenance, { type: 'rehearsal' });
  const legacy = world.snapshot(); legacy.items[0].source = value.source;
  const restored = new World(legacy);
  assert.equal(restored.items[0].source, undefined);
  assert.ok(JSON.stringify(restored.snapshot()).length < 10000);
});

test('eighteen generated arrivals and their nineteen-item retirement transition restore every reserved connection', () => {
  const world = new World();
  for (let index = 0; index < MAX_RESIDENTS; index++) {
    const value = artifact(100 + index), work = createGeneratedWork(value.program, value);
    // Explicit bridges exercise the high-degree restoration budget; default
    // cluster admissions now reserve one local relationship.
    const added = world.addArtifact({ ...value, portIds: work.geometry().ports }, { mode: 'bridge', targets: [] });
    world.setPorts(added.id, work.geometry().ports);
  }
  assert.equal(world.active.length, 18);
  assert.ok(world.connections.length > 20, 'exercise the former fixed restoration limit');
  assert.ok(world.connections.length <= MAX_CONNECTIONS);
  assert.deepEqual(new World(world.snapshot()).snapshot(), world.snapshot());
  advance(world, 3);
  const next = artifact(999);world.addArtifact({ ...next, portIds: createGeneratedWork(next.program, next).geometry().ports });
  assert.equal(world.active.length, 19);assert.equal(world.active.filter(item => item.phase === 'dissolving').length, 1);
  assert.ok(world.connections.length <= MAX_CONNECTIONS);
  assert.deepEqual(new World(world.snapshot()).snapshot(), world.snapshot());
});

test('arrangement reserves actual targets, excludes independent works, and preserves node endpoints', () => {
  const world = new World();
  const add = (seed, proposal) => {
    const value = artifact(seed);
    const item = world.addArtifact(value, proposal);
    world.setPorts(item.id, createGeneratedWork(value.program, value).geometry().ports);
    return item;
  };
  const a = add(17), b = add(18, { mode: 'cluster', targets: [a.id] });
  const isolated = add(19, { mode: 'independent', targets: [] });
  const joined = add(20, { mode: 'bridge', targets: [a.id, b.id] });
  const edges = world.connections.filter(edge => edge.a === joined.id || edge.b === joined.id);
  assert.equal(edges.length, 2);
  assert.ok(edges.every(edge => edge.mode === 'bridge' && edge.aPort && edge.bPort));
  assert.deepEqual(new Set(edges.map(edge => edge.a === joined.id ? edge.b : edge.a)), new Set([a.id, b.id]));
  assert.equal(world.connections.some(edge => [edge.a, edge.b].includes(isolated.id)), false);
  const endpoints = edges.map(({ id, aPort, bPort }) => ({ id, aPort, bPort }));
  advance(world, 8);
  assert.ok(world.signals(joined.id).coupling > 0);
  assert.equal(world.signals(isolated.id).coupling, 0);
  const restored = new World(world.snapshot());
  assert.deepEqual(restored.connections.filter(edge => [edge.a, edge.b].includes(joined.id))
    .map(({ id, aPort, bPort }) => ({ id, aPort, bPort })), endpoints);
  assert.throws(() => restored.setPorts(joined.id, ['renamed']), /ports changed/);
  const invalid = restored.snapshot(); invalid.connections[0].aPort = 'notPresent';
  assert.throws(() => new World(invalid), /port reference/);
  const before = restored.snapshot();
  assert.throws(() => restored.addArtifact(artifact(21), { mode: 'cluster', targets: [isolated.id] }), /unavailable/);
  assert.deepEqual(restored.snapshot(), before);
});

test('C starts empty, admits only after runtime readiness, and ACK follows a drawn frame and its snapshot', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  assert.equal(h.session.world.active.length, 0);
  h.state.pendingAdmission = { token: 'admission-1', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state);
  assert.equal(h.session.world.active.length, 0);
  await flush();
  assert.equal(h.session.world.active.length, 1);
  assert.equal(h.posts.some(post => post.path.endsWith('/ack')), false);
  const id = h.session.world.active[0].id;
  h.session.markDrawn(['wrong-id']); await flush();
  assert.equal(h.posts.some(post => post.path.endsWith('/ack')), false);
  h.tick(); h.session.markDrawn([id]); await flush();
  const ackIndex = h.posts.findIndex(post => post.path.endsWith('/ack'));
  assert.ok(ackIndex > 0);
  const saved = h.posts.slice(0, ackIndex).filter(post => post.path.endsWith('/snapshot')).at(-1);
  assert.equal(saved.body.snapshot.items[0].artifactId, artifact().id);
  assert.deepEqual(h.posts[ackIndex].body, { token: 'admission-1', artifactId: artifact().id, worldId: id, clientId: 'c-test', worldEpoch: 3 });
  h.session.updateState(h.state); h.tick(); h.session.markDrawn([id]); await flush();
  assert.equal(h.session.world.active.length, 1);
  assert.equal(h.posts.filter(post => post.path.endsWith('/ack')).length, 1);
  assert.deepEqual(h.errors, []);
});

test('canceling a saved but unconfirmed admission fades the tentative work and releases its runner', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'cancel-before-ack', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush();
  const item = h.session.world.active[0], runner = h.session.runners.get(item.id);
  assert.equal(h.posts.at(-1).body.snapshot.items[0].phase, 'birth');
  h.session.updateState({ ...h.state, pendingAdmission: null, lastAdmission: null });
  h.session.markDrawn([item.id]); await flush();
  assert.equal(item.phase, 'dissolving');
  assert.equal(h.posts.at(-1).body.snapshot.items[0].phase, 'dissolving');
  assert.equal(h.posts.some(post => post.path.endsWith('/ack')), false);
  advance(h.session.world, 6.1); h.tick(); await flush();
  assert.equal(item.phase, 'archived');
  assert.equal(runner.disposed, true);
  assert.equal(h.session.runners.size, 0);
  assert.equal(h.session.frames.size, 0);
});

test('an ACK receipt published before its HTTP reply preserves the accepted work', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'receipt-first', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush();
  const item = h.session.world.active[0];
  const api = h.session.api;
  let release;
  h.session.api = async (path, body) => {
    const response = await api(path, body);
    if (path.endsWith('/ack')) {
      h.session.updateState({ ...h.state, pendingAdmission: null,
        lastAdmission: { token: body.token, artifactId: body.artifactId, worldId: body.worldId } });
      await new Promise(resolve => { release = resolve; });
    }
    return response;
  };
  h.session.markDrawn([item.id]); await flush();
  assert.equal(typeof release, 'function');
  assert.equal(h.session.pending, null);
  assert.equal(item.phase, 'birth');
  release(); await flush();
  advance(h.session.world, 7); h.tick(); await flush();
  assert.equal(item.phase, 'active');
  assert.equal(h.session.runners.size, 1);
  assert.equal(h.posts.filter(post => post.path.endsWith('/ack')).length, 1);
});

test('a different admission receipt cannot protect a replaced pending instance', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'replaced', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush();
  const oldItem = h.session.world.active[0];
  h.session.updateState({ ...h.state,
    lastAdmission: { token: 'replaced', artifactId: oldItem.artifactId, worldId: 'w999' },
    pendingAdmission: { token: 'new-round', artifact: artifact(18), arrangement: { mode: 'cluster', targets: [] } } });
  await flush();
  assert.equal(oldItem.phase, 'dissolving');
  assert.equal(h.session.world.getByArtifact('artifact-18').phase, 'birth');
  assert.equal(h.session.pending.token, 'new-round');
});

test('restored pending admission reuses its world id; followers never write and promotion retains the server snapshot', async t => {
  const world = new World(); const value = artifact(); const item = world.addArtifact(value);
  advance(world, 4);
  const h = harness({ world: world.snapshot(), leader: false }); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'resume-token', artifact: value, arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush(); h.tick(); h.session.markDrawn([item.id]); await flush();
  assert.equal(h.posts.length, 0);
  h.setLeader(true); h.session.updateState(h.state); await flush();
  assert.equal(h.session.world.items.length, 1);
  assert.equal(h.session.pending.worldId, item.id);
  h.session.markDrawn([item.id]); await flush();
  assert.equal(h.posts.filter(post => post.path.endsWith('/ack')).length, 1);
  assert.equal(h.session.world.getByArtifact(value.id).id, item.id);
});

test('failed initialization leaves world untouched and sends a rejection rather than admission ACK', async t => {
  const h = harness({ runnerFactory: () => ({ ready: Promise.reject(new Error('invalid geometry')), dispose() {} }) });
  t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'bad-token', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush(); h.tick(); await flush();
  assert.equal(h.session.world.active.length, 0);
  assert.equal(h.posts.filter(post => post.path.endsWith('/reject')).length, 1);
  assert.equal(h.posts.some(post => post.path.endsWith('/ack')), false);
});

test('epoch reset cancels a pending initialization and writes only the new empty epoch', async t => {
  let release;
  const runner = new FakeRunner({ kind: 'generated', ...artifact() });
  runner.ready = new Promise(resolve => { release = resolve; });
  const h = harness({ runnerFactory: () => runner }); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'old-token', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state);
  h.session.updateState({ ...h.state, world: null, worldEpoch: 4, pendingAdmission: null });
  release(); await flush();
  assert.equal(runner.disposed, true);
  assert.equal(h.session.world.items.length, 0);
  h.tick(); await flush();
  assert.ok(h.posts.every(post => post.body.worldEpoch === 4 && !post.path.endsWith('/ack')));
});

test('dispose immediately terminates an initializing candidate that has not entered the world', async () => {
  let reject;
  const runner = { initialized: false, ready: new Promise((_, fail) => { reject = fail; }),
    dispose() { this.disposed = true; reject(new Error('disposed')); } };
  const h = harness({ runnerFactory: () => runner });
  h.state.pendingAdmission = { token: 'initializing', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state);
  assert.equal(h.session.preparingRunner, runner);
  h.session.dispose();
  assert.equal(runner.disposed, true);
  await flush();
  assert.equal(h.session.preparingRunner, null);
  assert.equal(h.posts.length, 0);
  assert.deepEqual(h.errors, []);
});

test('runtime rejection retries after connection failure and cannot turn into a later ACK of its cached frame', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  h.state.pendingAdmission = { token: 'runtime-error', artifact: artifact(), arrangement: { mode: 'cluster', targets: [] } };
  h.session.updateState(h.state); await flush();
  const item = h.session.world.active[0];
  let rejectCalls = 0;
  const api = h.session.api;
  h.session.api = async (path, body) => {
    if (path.endsWith('/reject') && ++rejectCalls === 1) throw new Error('connection interrupted');
    return api(path, body);
  };
  h.runners[0].failed = true;
  h.runners[0].onError(new Error('frame exceeded deadline'));
  await flush();
  for (let i = 0; i < 40; i++) { h.tick(); h.session.markDrawn([item.id]); await flush(); }
  assert.equal(rejectCalls, 2);
  assert.equal(h.posts.filter(post => post.path.endsWith('/reject')).length, 1);
  assert.equal(h.posts.filter(post => post.path.endsWith('/ack')).length, 0);
  assert.equal(h.session.world.items.length, 1);
});

test('an admitted runtime failure immediately loses permission, persists retirement, and releases its cached frame after fading', async t => {
  const world = new World(); world.addArtifact(artifact(17)); world.addArtifact(artifact(18)); advance(world, 4);
  const h = harness({ world: world.snapshot() }); t.after(() => h.session.dispose()); await flush();
  const [item, healthy] = h.session.world.active, runner = h.session.runners.get(item.id);
  assert.equal(h.session.world.permitState(item.id).connected, true);
  runner.failed = true;
  runner.step = () => runner.geometry; // A terminated WorkRunner returns its checked last frame.
  const cached = structuredClone(runner.geometry);
  runner.onError(new Error('Artwork step exceeded its active-time deadline.')); await flush();
  assert.equal(item.phase, 'dissolving');
  assert.equal(h.session.world.permitState(item.id).connected, false);
  assert.deepEqual(runner.geometry, cached);
  assert.equal(h.posts.filter(post => post.path.endsWith('/snapshot')).at(-1).body.snapshot.items.find(value => value.id === item.id).phase, 'dissolving');
  assert.equal(h.posts.some(post => post.path.endsWith('/ack') || post.path.endsWith('/reject')), false,
    'a previously accepted work cannot be acknowledged or rejected as a new admission');
  advance(h.session.world, 6.1); h.tick(); await flush();
  assert.equal(item.phase, 'archived'); assert.equal(healthy.phase, 'active');
  assert.equal(runner.disposed, true);
  assert.equal(h.session.runners.has(item.id), false); assert.equal(h.session.frames.has(item.id), false);
  assert.equal(h.session.world.connections.some(edge => [edge.a, edge.b].includes(item.id)), false);
  assert.equal(h.runners.length, 2, 'failure isolation does not create retry workers');
});

test('a paused accepted runtime failure saves isolation without advancing the exhibition clock', async t => {
  const world = new World(); world.addArtifact(artifact(17)); advance(world, 4);
  const h = harness({ world: world.snapshot() }); t.after(() => h.session.dispose()); await flush();
  h.session.updateState({ ...h.state, worldPaused: true });
  const item = h.session.world.active[0], runner = h.session.runners.get(item.id), time = h.session.world.time;
  runner.failed = true; runner.onError(new Error('Artwork worker failed.')); await flush();
  for (let index = 0; index < 50; index++) h.tick(); await flush();
  assert.equal(h.session.world.time, time); assert.equal(item.phase, 'dissolving');
  assert.equal(h.posts.filter(post => post.path.endsWith('/snapshot')).at(-1).body.snapshot.items[0].phase, 'dissolving');
  h.session.updateState({ ...h.state, worldPaused: false });
  advance(h.session.world, 6.1); h.tick(); assert.equal(runner.disposed, true);
});

test('a follower does not write failures into the authoritative world but isolates its failed runner when promoted', async t => {
  const world = new World(); world.addArtifact(artifact(17)); world.addArtifact(artifact(18)); advance(world, 4);
  const h = harness({ world: world.snapshot(), leader: false }); t.after(() => h.session.dispose()); await flush();
  const id = h.session.world.active[0].id, runner = h.session.runners.get(id);
  runner.failed = true; runner.onError(new Error('Artwork worker failed.')); await flush();
  assert.equal(h.posts.length, 0); assert.equal(h.session.world.get(id).phase, 'active');
  h.setLeader(true); h.session.updateState(h.state); await flush(); h.tick(); await flush();
  assert.equal(h.session.world.get(id).phase, 'dissolving');
  assert.equal(h.session.world.permitState(id).connected, false);
  assert.equal(h.posts.filter(post => post.path.endsWith('/snapshot')).at(-1).body.snapshot.items.find(item => item.id === id).phase, 'dissolving');
});

test('a reconnected former leader restores the newer server world before sending any snapshot', async t => {
  const local = new World(); local.addArtifact(artifact(17)); advance(local, 3);
  local.setPorts('w001', createGeneratedWork(artifact(17).program, artifact(17)).geometry().ports);
  const h = harness({ world: local.snapshot() }); t.after(() => h.session.dispose());
  await flush();
  h.session.requireResync(); h.tick(); await flush();
  assert.equal(h.posts.length, 0);
  const advancedServer = new World(local.snapshot()); advancedServer.addArtifact(artifact(18)); advance(advancedServer, 8);
  advancedServer.setPorts('w002', createGeneratedWork(artifact(18).program, artifact(18)).geometry().ports);
  // It is still the same clientId and epoch, but another leader may have worked
  // while the old window was disconnected.
  h.state.world = advancedServer.snapshot(); h.state.worldPaused = true;
  h.session.updateState(h.state); await flush();
  assert.deepEqual(h.session.world.snapshot(), advancedServer.snapshot());
  assert.equal(h.session.runners.size, 2);
  h.tick(); await flush();
  assert.equal(h.posts.at(-1).body.snapshot.items.length, 2);
  const runner = h.session.runners.get('w001');
  const work = createGeneratedWork(artifact(17).program, artifact(17));
  work.update({ time: advancedServer.time, dt: 0, signals: advancedServer.signals('w001') });
  assert.deepEqual(runner.geometry, work.geometry(), 'paused restore evaluates the saved absolute clock');
});

test('leader state polling preserves the running clock, worker and visible internal movement', async t => {
  const value = { ...artifact(1013904226, 'chain'),
    program: { version: 1, family: 'chain', variant: 'spine', count: 22, tempo: .14, operations: [] } };
  const persisted = new World(); persisted.addArtifact(value); advance(persisted, 5);
  const h = harness({ world: persisted.snapshot() }); t.after(() => h.session.dispose());
  await flush(); h.tick(0);
  const runner = h.session.runners.get('w001'), before = structuredClone(runner.geometry.nodes);
  const initialTime = h.session.world.time, excursions = before.map(() => 0);
  for (let frame = 0; frame < 150; frame++) {
    // Server polls can carry the same old saved world while the C owner is
    // rendering. Neither that stale clock nor new chat state may reinstall it.
    if (frame % 30 === 0) h.session.updateState({ ...h.state, phase: `chat-${frame}`, serverTime: frame });
    h.tick(1 / 30); await flush();
    runner.geometry.nodes.forEach((node,index) => { excursions[index] = Math.max(excursions[index],
      Math.hypot(node.x-before[index].x,node.y-before[index].y)*100); });
  }
  assert.ok(Math.abs(h.session.world.time - initialTime - 5) < 1e-8);
  assert.equal(h.session.runners.get('w001'), runner);
  assert.equal(h.runners.length, 1);
  // A complete machine cycle may return to its first stop. Observe the full
  // trajectory instead of treating matching endpoint frames as a freeze.
  const meanPixels = excursions.reduce((sum,value) => sum+value,0) / before.length;
  assert.ok(meanPixels >= 5, `five-second movement excursion ${meanPixels}px`);
  h.session.updateState({ ...h.state, worldPaused: true });
  const pausedWorld = h.session.world.snapshot(), pausedFrame = structuredClone(runner.geometry);
  for (let frame = 0; frame < 60; frame++) h.tick(1 / 30);
  assert.deepEqual(h.session.world.snapshot(), pausedWorld);
  assert.deepEqual(runner.geometry, pausedFrame);
});

test('geometry workers sample at 18Hz while world time advances and mounts stay fixed', async t => {
  const world = new World(); world.addArtifact(artifact(17)); advance(world, 3);
  const h = harness({ world: world.snapshot() }); t.after(() => h.session.dispose()); await flush();
  const runner = h.session.runners.get('w001'), requests = [], step = runner.step.bind(runner);
  runner.step = input => { requests.push(structuredClone(input)); return step(input); };
  const initialTime = h.session.world.time, x = h.session.world.active[0].x;
  for (let frame = 0; frame < 180; frame++) h.tick(1 / 60);
  assert.equal(requests.length, GEOMETRY_FPS * 3);
  assert.ok(Math.abs(h.session.world.time - initialTime - 3) < 1e-8);
  assert.equal(h.session.world.active[0].x, x);
  assert.ok(requests.every(input => Number.isFinite(input.dt) && input.dt >= 0 && input.dt <= .1));
  assert.ok(Math.abs(requests.at(-1).time - h.session.world.time) < 1e-8, 'last frame receives absolute time, not accumulated skipped steps');
  h.session.updateState({ ...h.state, worldPaused: true });
  const count = requests.length, pausedTime = h.session.world.time;
  for (let frame = 0; frame < 60; frame++) h.tick(1 / 30);
  assert.equal(requests.length, count); assert.equal(h.session.world.time, pausedTime);
  h.session.updateState({ ...h.state, worldPaused: false }); h.tick(1 / 60);
  assert.equal(requests.length, count + 1, 'resume samples immediately at the continued clock');
  assert.ok(requests.at(-1).time > pausedTime);
});

test('geometry cadence resets on install and a lower restored clock is evaluated while paused', async t => {
  const world = new World(); world.addArtifact(artifact(17)); advance(world, 50);
  const h = harness({ world: world.snapshot() }); t.after(() => h.session.dispose()); await flush();
  for (let frame = 0; frame < 20; frame++) h.tick(1 / 30);
  const restored = world.snapshot(); restored.time = 5;
  const runner = h.session.runners.get('w001');
  h.session.requireResync(); h.session.updateState({ ...h.state, world: restored, worldPaused: true }); await flush();
  assert.equal(h.session.runners.get('w001'), runner);
  assert.equal(runner.work.time, 5);
  h.session.updateState({ ...h.state, world: restored, worldPaused: false }); h.tick(1 / 30);
  assert.ok(runner.work.time > 5 && runner.work.time < 5.1);
});

test('hundreds of admissions release archived runners and bound frames, history, relations, fragments and payload', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  const base = { ...artifact(), source: 'x'.repeat(250000), provenance: 'model' };
  for (let n = 0; n < 150; n++) {
    const value = { ...base, id: `long-artifact-${n}`, jobId: `long-job-${n}`, seed: n + 1 };
    h.state.pendingAdmission = { token: `long-token-${n}`, artifact: value, arrangement: { mode: 'cluster', targets: [] } };
    h.session.updateState(h.state); await flush();
    assert.ok(h.session.world.active.length <= MAX_RESIDENTS + 1);
    assert.ok(h.session.runners.size <= MAX_RESIDENTS + 1);
    h.tick(); h.session.markDrawn([h.session.world.getByArtifact(value.id).id]); await flush();
    advance(h.session.world, 7); h.tick(); await flush();
    assert.ok(h.session.world.active.length <= MAX_RESIDENTS);
    assert.ok(h.session.world.items.length <= MAX_ARCHIVED + MAX_RESIDENTS);
    assert.ok(h.session.world.connections.length <= Math.floor(MAX_RESIDENTS * 3 / 2));
    assert.ok(h.session.world.fragments.length <= 48);
    assert.equal(h.session.frames.size, h.session.world.active.length);
    assert.equal(h.session.runners.size, h.session.world.active.length);
    assert.ok(h.session._geometryClocks.size <= h.session.world.active.length);
    assert.equal(h.runners.filter(runner => !runner.disposed).length, h.session.runners.size);
  }
  assert.equal(h.session.world.items.filter(item => item.phase === 'archived').length, 80);
  assert.ok(JSON.stringify(h.session.world.snapshot()).length < 350000);
  assert.deepEqual(new World(h.session.world.snapshot()).snapshot(), h.session.world.snapshot());
  assert.deepEqual(h.errors, []);
});

test('a long sequence of rejected admissions also has a bounded receipt cache', async t => {
  const h = harness({ runnerFactory: () => ({ ready: Promise.reject(new Error('bad geometry')), dispose() {} }) });
  t.after(() => h.session.dispose());
  const value = artifact();
  for (let n = 0; n < 270; n++) {
    h.state.pendingAdmission = { token: `rejected-${n}`, artifact: value, arrangement: { mode: 'cluster', targets: [] } };
    h.session.updateState(h.state); await flush();
  }
  assert.equal(h.session._completedTokens.size, 256);
  assert.equal(h.session.world.items.length, 0);
  assert.equal(h.session.runners.size, 0);
});

test('blocked snapshot writes coalesce a burst of forced saves into one latest follow-up', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  const requests = [], releases = [];
  h.session.api = async (path, body) => {
    requests.push({path,body:structuredClone(body)});
    await new Promise(resolve => releases.push(resolve));
  };
  const first = h.session.saveSnapshot(true);
  h.session.world.addArtifact(artifact());
  const waiting = Array.from({length:100}, () => h.session.saveSnapshot(true));
  assert.equal(requests.length,1);
  releases.shift()(); await flush();
  assert.equal(requests.length,2);
  assert.equal(requests[1].body.snapshot.items.length,1,'follow-up captures the latest world');
  let finished = false;Promise.all(waiting).then(()=>{finished=true;});await flush();
  assert.equal(finished,false,'ACK callers wait until the latest world is persisted');
  releases.shift()();await Promise.all([first,...waiting]);
  assert.equal(requests.length,2,'one stalled write does not accumulate 100 serial snapshots');
  assert.equal(h.session._saving,null);
});

test('a blocked old snapshot cannot write stale state after an epoch reset', async t => {
  const h = harness(); t.after(() => h.session.dispose());
  const requests = [], releases = [];
  h.session.api = async (path,body) => {
    requests.push({path,body:structuredClone(body)});
    await new Promise(resolve => releases.push(resolve));
  };
  h.session.world.addArtifact(artifact());
  const old = h.session.saveSnapshot(true);
  const redundantOld = h.session.saveSnapshot(true);
  h.session.reset(4);
  const fresh = h.session.saveSnapshot(true);
  releases.shift()();await flush();
  assert.equal(requests.length,2);
  assert.equal(requests[1].body.worldEpoch,4);
  assert.deepEqual(requests[1].body.snapshot.items,[]);
  releases.shift()();await Promise.all([old,redundantOld,fresh]);
  assert.equal(requests.length,2);
});


test('complete facial observations survive world add, snapshot and restore and participate in duplicate identity', () => {
  const value={...artifact(),facialFeatures:syntheticFacialFeatures(),compilerVersion:2},world=new World();
  const expected=validateFacialFeatures(value.facialFeatures),item=world.addArtifact(value);
  assert.deepEqual(item.facialFeatures,expected);assert.equal(item.compilerVersion,2);
  value.facialFeatures.points[0][0]+=.02;
  assert.deepEqual(item.facialFeatures,expected,'world keeps a canonical copy');
  const restored=new World(JSON.parse(JSON.stringify(world.snapshot())));
  assert.deepEqual(restored.snapshot(),world.snapshot());
  assert.throws(()=>restored.addArtifact(value),/another program/);
  assert.throws(()=>restored.addArtifact({...value,facialFeatures:null,compilerVersion:1}),/another program/);
  assert.throws(()=>new World().addArtifact({...value,compilerVersion:1}),/compilerVersion/);
  assert.equal(restored.addArtifact({...value,facialFeatures:expected}).id,item.id);
  const legacy=new World();legacy.addArtifact(artifact(18));
  const old=legacy.snapshot();delete old.items[0].facialFeatures;delete old.items[0].compilerVersion;
  const oldRestored=new World(old);assert.equal(oldRestored.items[0].facialFeatures,null);assert.equal(oldRestored.items[0].compilerVersion,1);
  assert.equal(oldRestored.addArtifact(artifact(18)).id,old.items[0].id);
});

test('session admission and restored runner pass the canonical facial input and replace workers on changed features', async t => {
  const h=harness();t.after(()=>h.session.dispose());
  const value={...artifact(),facialFeatures:syntheticFacialFeatures(),compilerVersion:2};
  h.state.pendingAdmission={token:'full-face',artifact:value,arrangement:{mode:'independent',targets:[]}};
  h.session.updateState(h.state);await flush();
  assert.equal(h.errors.length,0);const first=h.runners[0];
  assert.deepEqual(first.options.facialFeatures,validateFacialFeatures(value.facialFeatures));
  const snapshot=h.session.world.snapshot();
  const restored=harness({world:snapshot});t.after(()=>restored.session.dispose());await flush();
  assert.deepEqual(restored.runners[0].options.facialFeatures,first.options.facialFeatures);
  const changed=structuredClone(snapshot);changed.items[0].facialFeatures.points[0][0]+=.02;
  const previous=restored.runners[0];restored.session.install(changed);await flush();
  assert.equal(previous.disposed,true);assert.equal(restored.runners.length,2);
  assert.notDeepEqual(restored.runners[1].options.facialFeatures,previous.options.facialFeatures);
});

test('world revision skips repeated full serialization but reconnect, changed snapshots and legacy state still restore', async t => {
  const world=new World();world.addArtifact({...artifact(),facialFeatures:syntheticFacialFeatures(),compilerVersion:2});
  const h=harness({world:world.snapshot(),leader:false});t.after(()=>h.session.dispose());await flush();
  h.state.worldRevision=8;h.session.updateState(h.state);await flush();
  const installed=h.session.world;
  const poison={toJSON(){throw Error('unchanged snapshot must not serialize');}};
  h.session.updateState({...h.state,world:poison});
  assert.equal(h.session.world,installed);assert.deepEqual(h.errors,[]);
  const advanced=new World(world.snapshot());advanced.step(.1);
  h.state.world=advanced.snapshot();h.state.worldRevision=9;h.session.updateState(h.state);
  assert.notEqual(h.session.world,installed);assert.equal(h.session.world.time,.1);
  const latest=h.session.world;h.session.requireResync();h.session.updateState(h.state);
  assert.notEqual(h.session.world,latest,'same revision still reinstalls after reconnect');
  const legacy={...h.state};delete legacy.worldRevision;
  const old=h.session.world;h.session.updateState(legacy);assert.notEqual(h.session.world,old);
  assert.deepEqual(h.errors,[]);
});

test('new rule data defaults to compiler 3 while unversioned artifact and snapshot boundaries preserve compiler 2',()=>{
  const value={...artifact(),facialFeatures:syntheticFacialFeatures()};
  const fresh=new World().add('generated',{...value,artifactId:value.id});
  assert.equal(fresh.compilerVersion,3);
  const importedWorld=new World(),imported=importedWorld.addArtifact(value);
  assert.equal(imported.compilerVersion,2);
  const snapshot=importedWorld.snapshot();delete snapshot.items[0].compilerVersion;
  assert.equal(new World(snapshot).get(imported.id).compilerVersion,2);
  const currentWorld=new World(),current=currentWorld.addArtifact({...value,compilerVersion:3});
  assert.equal(current.compilerVersion,3);
  assert.throws(()=>new World().addArtifact({...value,compilerVersion:null}),/compilerVersion/);
  assert.throws(()=>new World().add('generated',{...value,artifactId:value.id,compilerVersion:null}),/compilerVersion/);
  assert.equal(new World(currentWorld.snapshot()).get(current.id).compilerVersion,3);
  assert.throws(()=>currentWorld.addArtifact({...value,compilerVersion:2}),/another program/);
  assert.throws(()=>currentWorld.addArtifact(value),/another program/);
});

test('session preserves compiler version into admitted and restored workers and replaces a changed compiler',async t=>{
  const h=harness();t.after(()=>h.session.dispose());
  const value={...artifact(),facialFeatures:syntheticFacialFeatures(),compilerVersion:3};
  h.state.pendingAdmission={token:'compiler-three',artifact:value,arrangement:{mode:'independent',targets:[]}};
  h.session.updateState(h.state);await flush();
  assert.equal(h.runners[0].options.compilerVersion,3);
  const snapshot=h.session.world.snapshot();
  const restored=harness({world:snapshot});t.after(()=>restored.session.dispose());await flush();
  assert.equal(restored.runners[0].options.compilerVersion,3);
  const previous=restored.runners[0],changed=structuredClone(snapshot);changed.items[0].compilerVersion=2;
  restored.session.install(changed);await flush();
  assert.equal(previous.disposed,true);
  assert.equal(restored.runners.at(-1).options.compilerVersion,2);
});

test('C checkpoints advance their cursor only after a confirmed save and recover after a stale delta', async () => {
  const initial = new World();
  initial.addArtifact(artifact());
  const h = harness({world: initial.snapshot()});
  const state = {...h.state, worldRevision: 6};
  h.session.updateState(state);
  const writes = [];
  let revision = 6;
  let stale = false;
  h.session.api = async (_path, payload) => {
    writes.push(payload);
    return stale ? {resync: true} : {snapshotRevision: ++revision};
  };
  await h.session.saveSnapshot();
  assert.ok(writes.at(-1).snapshot);
  await h.session.saveSnapshot();
  assert.equal(writes.at(-1).baseRevision, 7);
  assert.ok(writes.at(-1).progress);
  assert.deepEqual(h.session.snapshotCursor(), {epoch: 3, revision: 8});
  await h.session.saveSnapshot(true);
  assert.ok(writes.at(-1).snapshot);
  stale = true;
  await h.session.saveSnapshot();
  assert.equal(h.session.snapshotCursor(), null);
  const {world, ...compact} = state;
  h.session.updateState({...compact, worldRevision: 10, worldUnchanged: true});
  assert.equal(h.session.snapshotCursor(), null);
  assert.equal(h.session.world.items.length, 1);
  h.session.updateState({...state, worldRevision: 10});
  assert.deepEqual(h.session.snapshotCursor(), {epoch: 3, revision: 10});
  h.setLeader(false);
  assert.equal(h.session.snapshotCursor(), null);
  h.session.updateState({...compact, worldRevision: 10, worldUnchanged: true});
  assert.equal(h.session.snapshotCursor(), null);
  h.session.updateState({...state, worldRevision: 10});
  assert.equal(h.session.world.getByArtifact(artifact().id).seed, artifact().seed);
  h.session.dispose();
});
