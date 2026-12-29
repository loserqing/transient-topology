import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/world.js';
import { createGeneratedWork } from '../src/generation/index.js';
import { ExhibitionLookController } from '../src/exhibition-look.js';
import { faultAt } from '../src/topology-fault.js';

const quiet = { background: '#000000', active: false, visualStyle: 'mono', affectedIds: [], phase: 'quiet' };
function ambientStub() {
  return { lastFullAt: -Infinity, event: null, calls: [],
    reset() { this.event = null; this.lastFullAt = -Infinity; },
    update(world, options) {
      this.calls.push(options);
      if (options.blocked || !options.visible || options.paused || options.reducedMotion) this.event = null;
      return this.event ? faultAt(world.time, this.event) : quiet;
    },
  };
}
function add(world, frames, seed, targets = [], { ready = true, bind = true } = {}) {
  const program = { version: 1, family: 'gear', variant: 'planetary', count: 20, tempo: .14, operations: [] };
  const artifact = { id: `look-${seed}`, jobId: `look-job-${seed}`, seed, face: [], program,
    provenance: { type: 'rehearsal' } };
  const frame = createGeneratedWork(program, artifact).geometry();
  const item = world.addArtifact({ ...artifact, ...(bind ? { portIds: frame.ports } : {}) },
    { mode: targets.length > 1 ? 'bridge' : 'cluster', targets });
  if (ready) frames.set(item.id, frame);
  return { item, frame };
}
function advance(world, look, frames, seconds, options = {}) {
  for (let left = seconds; left > 1e-9; left -= .05) {
    world.step(Math.min(.05, left));
    look?.update(world, { frames, ...options });
  }
}
function scene() {
  const world = new World(), frames = new Map(), ambient = ambientStub();
  const a = add(world, frames, 1).item; advance(world, null, frames, 3);
  const b = add(world, frames, 2, [a.id]).item; advance(world, null, frames, 3);
  const look = new ExhibitionLookController({ ambient }); look.update(world, { frames });
  return { world, frames, ambient, a, b, look };
}

test('C starts white on black and archive loading only establishes a binding baseline', () => {
  const { world, frames, a, b } = scene(), arrivingFrames = new Map();
  const look = new ExhibitionLookController({ ambient: ambientStub() });
  let state = look.update(world, { frames: arrivingFrames });
  assert.equal(state.visualStyle, 'mono'); assert.equal(state.background, '#000000');
  assert.equal(state.framing, 'field'); assert.equal(state.active, false);
  arrivingFrames.set(a.id, frames.get(a.id)); look.update(world, { frames: arrivingFrames });
  arrivingFrames.set(b.id, frames.get(b.id)); state = look.update(world, { frames: arrivingFrames });
  assert.equal(state.active, false); assert.equal(look.warming, false);
  const restored = new World(world.snapshot());
  state = look.update(restored, { frames: arrivingFrames });
  assert.equal(state.active, false); assert.equal(look.event, null);
  assert.equal(look.baseline.signature, look.graph.signature);
});

test('a new birth waits for activation, current geometry and actual bound ports before a local cut', () => {
  const { world, frames, a, look } = scene();
  const { item, frame } = add(world, frames, 3, [a.id], { ready: false, bind: false });
  look.update(world, { frames });
  advance(world, look, frames, 3);
  assert.equal(look.event, null); assert.equal(look.pending, true);
  frames.set(item.id, frame); look.update(world, { frames });
  assert.equal(look.event, null, 'a frame alone does not invent a graph binding');
  const revision = world.revision;
  world.setPorts(item.id, frame.ports);
  assert.equal(world.revision, revision, 'binding readiness is watched even without a World revision change');
  const before = world.snapshot(), state = look.update(world, { frames });
  assert.equal(look.event.level, 'local'); assert.equal(look.event.reason, 'local-admission');
  assert.equal(state.visualStyle, 'mono'); assert.equal(state.background, '#000000');
  assert.ok(state.pigmentIds.has(item.id)); assert.ok(state.pigmentIds.has(a.id));
  assert.deepEqual(world.snapshot(), before, 'the look controller is read-only');
});

test('true cycle closure has priority over ambient colour and exposes a bounded global cut', () => {
  const { world, frames, ambient, a, b, look } = scene();
  ambient.event = { at: world.time, level: 'local', source: 'ambient', affectedIds: [a.id], variant: 0 };
  const n = add(world, frames, 3, [a.id, b.id]).item;
  look.update(world, { frames });
  assert.equal(ambient.event, null, 'pending topology cancels an ambient event');
  advance(world, look, frames, 2.55);
  assert.equal(look.event.reason, 'cycle-closed'); assert.equal(look.event.level, 'full');
  assert.equal(look.state.visualStyle, 'mono'); assert.equal(look.state.pigmentIds.size, 0);
  assert.equal(look.state.fault.source, 'topology');
  assert.ok(look.event.affectedIds.includes(n.id));
  assert.equal(ambient.calls.at(-1).blocked, true);
  assert.equal(ambient.calls.at(-1).lastFullAt, look.event.at);
  advance(world, look, frames, .1);
  assert.equal(look.state.background, '#000000');
  assert.equal(look.state.inverted, true);
  advance(world, look, frames, 1);
  assert.equal(look.state.visualStyle, 'mono'); assert.equal(look.state.background, '#000000');
});

test('a recent ambient full field demotes structural colour to its local affected set', () => {
  const { world, frames, ambient, a, b, look } = scene();
  ambient.lastFullAt = world.time;
  const n = add(world, frames, 3, [a.id, b.id]).item;
  look.update(world, { frames }); advance(world, look, frames, 2.55);
  assert.equal(look.event.level, 'local'); assert.equal(look.event.reason, 'reorganization-cooldown');
  assert.equal(look.event.structuralReason, 'cycle-closed');
  assert.equal(look.state.visualStyle, 'mono'); assert.equal(look.state.background, '#000000');
  assert.ok(look.state.pigmentIds.has(n.id));
  const lastFullAt = look.lastFullAt;
  look.update(new World(world.snapshot()), { frames });
  assert.equal(look.lastFullAt, lastFullAt, 'a same-clock archive restoration preserves the shared full-field cooldown');
  assert.equal(look.state.active, false);
});

test('a retirement plus equivalent ready replacement is classified once against its original graph', () => {
  const { world, frames, b, look } = scene();
  const c = add(world, frames, 3, [b.id]).item; advance(world, null, frames, 3);
  // Establish the completed chain as restored exhibition content.
  look.update(new World(world.snapshot()), { frames });
  const current = look.world, before = look.baseline;
  current.retire(b.id); look.update(current, { frames });
  advance(current, look, frames, 2.8);
  assert.equal(look.event, null); assert.equal(look.pending, true);
  assert.equal(look.baseline, before);
  const a = current.get('w001'), n = add(current, frames, 4, [a.id, c.id]).item;
  look.update(current, { frames }); advance(current, look, frames, 2.55);
  assert.equal(look.event.level, 'local'); assert.equal(look.event.sameNeighborhoodSubstitution, true);
  assert.equal(look.event.counts.addedNodes, 1); assert.equal(look.event.counts.removedNodes, 1);
  assert.ok(look.state.pigmentIds.has(n.id));
});

test('hidden, paused and reduced-motion updates clear colour and consume changes without replay', () => {
  for (const stopped of [{ visible: false }, { paused: true }, { reducedMotion: true }]) {
    const { world, frames, a, b, look } = scene();
    add(world, frames, 3, [a.id, b.id]); look.update(world, { frames });
    advance(world, look, frames, 2.55); assert.equal(look.state.active, true);
    look.update(world, { frames, ...stopped });
    assert.equal(look.state.active, false); assert.equal(look.state.pigmentIds.size, 0);
    add(world, frames, 4, [b.id]); advance(world, look, frames, 3, stopped);
    look.update(world, { frames });
    assert.equal(look.state.active, false); assert.equal(look.event, null);
    advance(world, look, frames, .5); assert.equal(look.state.active, false);
  }
});

test('unchanged runtime motion reuses the captured graph and empty rooms cannot flash', () => {
  const { world, frames, look } = scene(), graph = look.graph;
  advance(world, look, frames, 3);
  assert.equal(look.graph, graph, 'strength and motion clocks do not rebuild the binding graph every frame');
  const empty = new World(), realLook = new ExhibitionLookController({ seed: 17 });
  realLook.update(empty, { frames: new Map() });
  for (let n = 0; n < 250; n++) {
    empty.step(.1);
    assert.equal(realLook.update(empty, { frames: new Map() }).active, false);
  }
  assert.equal(realLook.ambient.event, null);
});
