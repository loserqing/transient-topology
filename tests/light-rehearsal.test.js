import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RESIDENTS } from '../src/world.js';
import { createGeneratedWork } from '../src/generation/index.js';
import { LightRehearsal, rehearsalWorld } from '../src/demo/light-rehearsal.js';
import { faultAt, faultDuration, FULL_COOLDOWN_SECONDS } from '../src/topology-fault.js';

function advance(world, rehearsal, frames, seconds, inspect = () => {}) {
  for (let left = seconds; left > 1e-9; left -= .05) {
    world.step(Math.min(.05, left));
    rehearsal.update(frames);
    inspect();
  }
}

function addFrame(world, frames, id) {
  const item = world.get(id);
  frames.set(id, createGeneratedWork(item.program, item).geometry());
}

test('a real retirement and birth produce one colour event only after activation with geometry', () => {
  const world = rehearsalWorld(6), rehearsal = new LightRehearsal(world, 6), frames = new Map();
  rehearsal.update(frames);
  assert.equal(rehearsal.event, null);
  advance(world, rehearsal, frames, 8.1);
  const oldId = rehearsal.event.oldId;
  assert.equal(rehearsal.event.stage, 'release');
  assert.equal(world.get(oldId).phase, 'dissolving');
  assert.equal(rehearsal.begin(), false, 'a running replacement cannot start another retirement');
  assert.equal(rehearsal.fault, null);

  advance(world, rehearsal, frames, 6.1);
  const newId = rehearsal.event.newId;
  assert.equal(world.get(newId).phase, 'birth');
  assert.equal(world.get(newId).provenance.type, 'rehearsal');
  assert.equal(world.get(newId).facialFeatures.points.length, 478);
  assert.notEqual(oldId, newId);
  addFrame(world, frames, newId);
  rehearsal.update(frames);
  assert.equal(rehearsal.fault, null, 'an available frame does not bypass birth protection');

  advance(world, rehearsal, frames, 2.6);
  assert.equal(world.get(newId).phase, 'active');
  assert.equal(rehearsal.event.stage, 'locked');
  const pulseAt = rehearsal.fault?.at;
  assert.ok(pulseAt >= world.get(newId).bornAt + 2.5);
  assert.deepEqual(rehearsal.history.map(({ type, id }) => [type, id]),
    [['retire', oldId], ['admit', newId], ['lock', newId]]);

  advance(world, rehearsal, frames, faultDuration(rehearsal.fault) + .1);
  assert.equal(world.get(oldId).phase, 'archived');
  assert.equal(rehearsal.event, null);
  for (let n = 0; n < 10; n++) rehearsal.update(frames);
  assert.equal(rehearsal.fault?.at, pulseAt);
  assert.equal(rehearsal.history.filter(event => event.type === 'lock').length, 1);
});

test('a missing frame holds the admission without colour or a second replacement', () => {
  const world = rehearsalWorld(2), rehearsal = new LightRehearsal(world, 2), frames = new Map();
  assert.equal(rehearsal.begin(), true);
  advance(world, rehearsal, frames, 40);
  const newId = rehearsal.event.newId;
  assert.equal(world.get(newId).phase, 'active');
  assert.equal(rehearsal.event.stage, 'admit');
  assert.equal(rehearsal.fault, null);
  assert.deepEqual(rehearsal.history.map(event => event.type), ['retire', 'admit']);
  assert.equal(faultAt(world.time, rehearsal.fault).gain, 0);

  addFrame(world, frames, newId);
  rehearsal.update(frames);
  assert.equal(rehearsal.fault?.at, world.time, 'late geometry starts one present event rather than replaying elapsed events');
  assert.equal(rehearsal.history.filter(event => event.type === 'lock').length, 1);
});

test('a recent running field prevents another full field at the next topology change', () => {
  const world=rehearsalWorld(18),rehearsal=new LightRehearsal(world,18),frames=new Map();
  rehearsal.begin();advance(world,rehearsal,frames,9);
  assert.equal(rehearsal.event.stage,'admit');
  addFrame(world,frames,rehearsal.event.newId);
  rehearsal.update(frames,{lastFullAt:world.time-10});
  assert.ok(rehearsal.fault.structuralReason);
  assert.equal(rehearsal.fault.level,'local');
  assert.equal(rehearsal.fault.reason,'reorganization-cooldown');
  assert.equal(rehearsal.lastFullAt,-Infinity);
});

test('repeated replacements retain eighteen residents and at most one retiring work', () => {
  const world = rehearsalWorld(MAX_RESIDENTS), rehearsal = new LightRehearsal(world, MAX_RESIDENTS);
  const frames = new Map();
  let locks = 0;
  for (let step = 0; step < 8000 && locks < 12; step++) {
    if (rehearsal.pending && !frames.has(rehearsal.pending.worldId)) addFrame(world, frames, rehearsal.pending.worldId);
    advance(world, rehearsal, frames, .05);
    const residents = world.active.filter(item => item.phase === 'birth' || item.phase === 'active');
    assert.ok(residents.length <= MAX_RESIDENTS);
    assert.ok(world.active.length <= MAX_RESIDENTS + 1);
    assert.ok(world.active.filter(item => item.phase === 'dissolving').length <= 1);
    locks = rehearsal.history.filter(event => event.type === 'lock').length;
  }
  assert.equal(locks, 12, 'twelve automatic cycles finish within their expected duration');
  const lockEventsBeforeEnd=rehearsal.history.filter(event=>event.type==='lock');
  assert.ok(lockEventsBeforeEnd.some(event=>event.level==='local'));
  assert.ok(lockEventsBeforeEnd.some(event=>event.level==='full'));
  const full=lockEventsBeforeEnd.filter(event=>event.level==='full');
  for(let i=1;i<full.length;i++)assert.ok(full[i].time-full[i-1].time>=FULL_COOLDOWN_SECONDS);
  advance(world, rehearsal, frames, 2);
  assert.equal(world.active.length, MAX_RESIDENTS);
  assert.ok(world.active.every(item => item.phase === 'active'));
  const lockEvents = rehearsal.history.filter(event => event.type === 'lock');
  assert.equal(new Set(lockEvents.map(event => event.id)).size, 12);
  for (let index = 1; index < lockEvents.length; index++) {
    const interval = lockEvents[index].time - lockEvents[index - 1].time;
    assert.ok(interval >= 24 && interval <= 40, `complete changes remain sparse: ${interval}s`);
  }
});
