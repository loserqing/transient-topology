import {visibleRole} from '../src/exhibition/role-light.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Coordinator} from '../server/coordinator.js';
import {screenState} from '../server/screen-state.js';
import {World} from '../src/world.js';
import {makeProgram} from '../src/generation/index.js';
import {syntheticFacialFeatures} from './fixtures/facial-features.js';

test('screen views preserve display gates and distinguish an omitted world from an empty one', () => {
  const coordinator = new Coordinator({store: {}, llm: {}});
  const state = {...coordinator.state(), world: {items: [{phase: 'dissolving'}, {phase: 'active'}]},
    job: {id: 'round', face: [{x: 1, y: 1}], facialFeatures: syntheticFacialFeatures()},
    messages: [{kind: 'text', text: '已采集'}, {kind: 'image', src: '/api/images/round'}],
    pendingPreview: {token: 'preview'}, pendingCapture: {token: 'capture'}, pendingAdmission: {token: 'admit'}};
  const view = query => screenState(state, new URLSearchParams(query));
  assert.equal(view(''), state);
  for (const screen of ['a', 'b', 'admin']) assert.ok(!('world' in view('view=' + screen)));
  assert.deepEqual(view('view=a').job, {id: 'round'});
  const b = view('view=b');
  assert.equal(b.pendingPreview.token, 'preview');
  assert.equal(b.pendingCapture.token, 'capture');
  assert.equal(b.messages.at(-1).src, '/api/images/round');
  assert.equal(b.job.face, state.job.face);
  assert.ok(!('facialFeatures' in b.job));
  assert.equal(view('view=admin').residentCount, 1);
  assert.equal(view('view=admin').occupied, true);
  assert.equal(view('view=c&epoch=1&revision=0').world, state.world);
  const current = view('view=c&epoch=0&revision=0');
  assert.equal(current.worldUnchanged, true);
  assert.ok(!('world' in current));
  assert.equal(current.pendingAdmission.token, 'admit');
  state.world = null;
  assert.equal(view('view=c').world, null);
});

test('periodic progress restores the same world as a full checkpoint and rejects stale writers', async () => {
  let stored;
  const coordinator = new Coordinator({store: {save: async data => { stored = data.world; }}, llm: {}});
  const owner = {clientId: 'c-owner', worldEpoch: 0};
  coordinator.heartbeat({screen: 'c', ...owner, visible: true});
  const w = new World();
  const item = w.addArtifact({id: 'work-000001', jobId: 'round-000001', seed: 14, program: makeProgram(14), facialFeatures: syntheticFacialFeatures()});
  const first = await coordinator.snapshot({...owner, snapshot: w.snapshot()});
  for (let i = 0; i < 65; i++) w.step(.1);
  assert.equal(w.get(item.id).phase, 'active');
  const progress = w.snapshot({progressOnly: true});
  assert.ok(!('facialFeatures' in progress.items[0]));
  const payload = {...owner, progress, baseRevision: first.snapshotRevision};
  assert.ok((await coordinator.snapshot(payload)).ok);
  assert.deepEqual(stored, new World(w.snapshot()).snapshot());
  const confirmed = stored;
  assert.deepEqual(await coordinator.snapshot(payload), {resync: true});
  const fresh = {...payload, baseRevision: coordinator.currentWorldRevision()};
  for (const invalid of [{...progress, revision: progress.revision + 1}, {...progress, items: [{id: 'other'}]}]) {
    assert.deepEqual(await coordinator.snapshot({...fresh, progress: invalid}), {resync: true});
  }
  await assert.rejects(coordinator.snapshot({...fresh, clientId: 'other'}));
  await assert.rejects(coordinator.snapshot({...fresh, worldEpoch: 1}));
  assert.equal(stored, confirmed);
});

test('A receives only role state and load, and accents only the current visible B owner', () => {
  const state = new Coordinator({store: {}, llm: {active: {}, last: 'private'}}).state();
  state.roles.measure = {status: 'working', at: 42};
  state.screens.b = {clientId: 'b1', online: true, visible: true};
  const a = screenState(state, new URLSearchParams('view=a'));
  assert.deepEqual(a.inference, {busy: true});
  assert.deepEqual(a.roles.measure, {status: 'working'});
  assert.equal('messages' in a, false);
  assert.equal(Object.keys(a.roles).length, 6);
  for (const role of Object.keys(a.roles)) {
    const cue = {role, clientId: 'b1', epoch: a.worldEpoch, at: 10};
    assert.equal(visibleRole(cue, a, 20), role);
    assert.equal(visibleRole(cue, a, 1111), null);
    for (const patch of [{role:'unknown'}, {clientId:'stale'}, {epoch:-1}, {at:NaN}])
      assert.equal(visibleRole({...cue, ...patch}, a, 20), null);
    a.screens.b.visible = false;
    assert.equal(visibleRole(cue, a, 20), null);
    a.screens.b.visible = true;
  }
});

test('a short inference publishes busy before the next poll and clears on failure', async () => {
  const llm = {async chat() {
    this.active = {};
    await Promise.resolve();
    this.active = null;
    throw Error('offline');
  }};
  const c = new Coordinator({store: {}, llm});
  const seen = [];
  c.listeners.add((type, state) => {
    if (type === 'state') seen.push([state.roles.director.status, state.inference.busy]);
  });
  await assert.rejects(c.speak('director', {prompt: '', schema: {}}), /offline/);
  assert.deepEqual(seen, [['working', false], ['working', true], ['idle', false]]);
});
