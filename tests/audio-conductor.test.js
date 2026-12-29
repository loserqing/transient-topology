import test from 'node:test';
import assert from 'node:assert/strict';
import { SoundConductor } from '../src/audio/conductor.js';
import { createSoundPublisher, validSoundPacket } from '../src/audio/channel.js';

const state = () => ({ worldEpoch: 4, worldPaused: false, screens: { b: { clientId: 'b1', online: true, visible: true }, c: { clientId: 'c1', online: true, visible: true } } });
const packet = (id, kind = 'admission', at = 10000) => ({ version: 1, type: 'cue', source: ['admission','permit','dissolve'].includes(kind) ? 'c' : 'b', clientId: ['admission','permit','dissolve'].includes(kind) ? 'c1' : 'b1', epoch: 4, at, payload: { id, kind } });
function locks() {
  let held = false;
  return { async request(_name, _options, callback) { if (held) return callback(null); held = true; try { return await callback({}); } finally { held = false; } } };
}
function harness(sharedLocks = locks()) {
  let now = 10000, wakeups = 0;
  const played = [], scenes = [], timers = new Set();
  const synth = { status: { state: 'suspended' }, unlock() { this.status.state = 'running'; return Promise.resolve(true); },
    setActive(value) { this.active = value; }, cue(value) { if (!this.active) return false; played.push(value); return true; },
    setScene(value) { scenes.push(value); }, dispose() { this.disposed = true; } };
  class Channel { postMessage(value) { this.sent = value; } close() { this.closed = true; } }
  const conductor = new SoundConductor({ synth, locks: sharedLocks, BroadcastChannel: Channel, now: () => now,
    onWakeup() { wakeups++; }, setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); } });
  conductor.updateState(state());
  return { conductor, synth, played, scenes, timers, get wakeups() { return wakeups; }, advance(ms) { now += ms; }, get now() { return now; } };
}

test('audio packets accept only fresh current visible owners and bounded payloads', () => {
  const s = state(), valid = packet('m1'); assert.equal(validSoundPacket(valid, s, 10000), true);
  for (const changed of [{ epoch: 3 }, { clientId: 'c2' }, { source: 'a' }, { at: 8000 }, { at: 10300 }, { source: 'b', clientId: 'b1' }, { payload: { id: 'm', kind: 'admission', seed: Infinity } }]) {
    assert.equal(validSoundPacket({ ...valid, ...changed }, s, 10000), false);
  }
  s.screens.c.visible = false; assert.equal(validSoundPacket(valid, s, 10000), false);
});

test('a single sound owner across two enabled admin copies; releasing permits takeover', async () => {
  const shared = locks(), a = harness(shared), b = harness(shared);
  try {
    assert.equal(await a.conductor.enable(), true); assert.equal(await b.conductor.enable(), false);
    a.conductor.receive(packet('m1')); b.conductor.receive(packet('m1'));
    assert.equal(a.played.length, 1); assert.equal(b.played.length, 0);
    a.conductor.mute(); await Promise.resolve(); await Promise.resolve();
    assert.equal(await b.conductor.enable(), true);
    assert.equal(b.conductor.receive(packet('m1')), false, 'muted/rejected events never replay');
    b.conductor.receive(packet('m2')); assert.equal(b.played.length, 1);
  } finally { a.conductor.dispose(); b.conductor.dispose(); }
});

test('pause, mute, reset, stale service and duplicates suppress queued or repeated sounds', async () => {
  const h = harness(); try {
    await h.conductor.enable(); const m = packet('m');
    assert.equal(h.conductor.receive(m), true); assert.equal(h.conductor.receive(m), false);
    h.conductor.updateState({ ...state(), worldPaused: true });
    assert.equal(h.conductor.receive(packet('paused')), false);
    h.conductor.updateState(state()); assert.equal(h.conductor.receive(packet('paused')), false);
    h.conductor.updateState({ ...state(), worldEpoch: 5 }); assert.equal(h.conductor.receive(packet('old-epoch')), false);
    h.conductor.updateState(state()); h.advance(7000); h.conductor.watchdog();
    assert.equal(h.synth.active, false); assert.equal(h.conductor.receive(packet('stale-service', 'admission', h.now)), false);
    h.conductor.updateState(state()); h.conductor.connection(false);
    assert.equal(h.conductor.receive(packet('disconnected', 'admission', h.now)), false);
  } finally { h.conductor.dispose(); }
  assert.equal(h.timers.size, 0); assert.equal(h.synth.disposed, true); assert.equal(h.conductor.channel.closed, true);
});

test('permit chords coalesce, scene expires and background events refresh state without timers', async () => {
  const h = harness(); try {
    await h.conductor.enable();
    for (let i = 0; i < 5; i++) h.conductor.receive(packet(`p${i}`, 'permit'));
    assert.equal(h.played.length, 1);
    const scene = { ...packet('scene', 'permit'), type: 'scene', payload: { density: .8, mechanism: .4, light: .2, assembly: .1 } };
    assert.equal(h.conductor.receive(scene), true); assert.equal(h.scenes.at(-1).density, .8);
    h.advance(2300); h.conductor.watchdog(); assert.equal(h.scenes.at(-1).density, 0);
    h.conductor.receive({ ...scene, at: h.now }); assert.equal(h.wakeups, 1);
    h.conductor.receive({ ...scene, at: h.now }); assert.equal(h.wakeups, 1);
  } finally { h.conductor.dispose(); }
});

test('mute while enable is pending cannot reacquire the sound output', async () => {
  const h = harness(); let resume;
  h.synth.unlock = () => new Promise(resolve => { resume = resolve; });
  const enabling = h.conductor.enable(); h.conductor.mute(); resume(true);
  assert.equal(await enabling, false); assert.equal(h.conductor.owned, false); assert.equal(h.conductor.enabled, false);
  h.conductor.dispose();
});

test('publisher sends timestamped ephemeral events and closes cleanly', () => {
  let channel;
  class Channel { constructor() { channel = this; this.events = []; } postMessage(value) { this.events.push(value); } close() { this.closed = true; } }
  const publisher = createSoundPublisher('c', { BroadcastChannel: Channel, now: () => 12 });
  publisher.cue({ id: 'm', kind: 'admission' }, { epoch: 2, clientId: 'c1' });
  assert.equal(channel.events[0].at, 12); assert.equal(channel.events[0].source, 'c');
  publisher.close(); publisher.cue({ id: 'm2', kind: 'admission' }); assert.equal(channel.events.length, 1); assert.equal(channel.closed, true);
});

test('the existing owner can resume an interrupted audio context without locking itself out', async () => {
  const h = harness(); try {
    assert.equal(await h.conductor.enable(), true);
    h.synth.status.state = 'suspended';
    assert.equal(await h.conductor.enable(), true);
    assert.equal(h.conductor.owned, true); assert.equal(h.conductor.status.notice, '');
  } finally { h.conductor.dispose(); }
});


test('all legacy B events are rejected even from the current visible owner', async () => {
  const h = harness(); try {
    await h.conductor.enable();
    for (const kind of ['message','idle','formation','assembly','capture','admission']) {
      const old = { ...packet(kind), source: 'b', clientId: 'b1', payload: { id: kind, kind } };
      assert.equal(validSoundPacket(old, state(), h.now), false);
      assert.equal(h.conductor.receive(old), false);
    }
    assert.equal(h.played.length, 0);
  } finally { h.conductor.dispose(); }
});

test('hiding C cancels its transients and clears movement while B visibility does not control audio', async () => {
  const h = harness(), canceled = []; h.synth.cancelSource = source => canceled.push(source);
  try {
    await h.conductor.enable();
    assert.equal(h.conductor.receive(packet('join')), true);
    const hiddenB = state(); hiddenB.screens.b.visible = false; h.conductor.updateState(hiddenB);
    assert.equal(canceled.length, 0);
    const hiddenC = state(); hiddenC.screens.c.visible = false; h.conductor.updateState(hiddenC);
    assert.ok(canceled.includes('c'));
    assert.deepEqual(h.scenes.at(-1), { density: 0, mechanism: 0, light: 0, assembly: 0 });
  } finally { h.conductor.dispose(); }
});

test('legacy and invalid motion packets never start a background sound', () => {
  const base = { ...packet('scene'), type: 'scene' };
  for (const payload of [{density: 1, activity: 1, present: true},
    {density: 1, mechanism: NaN, light: .2, assembly: 0},
    {density: 1, mechanism: .2, light: 1.1, assembly: 0}]) {
    assert.equal(validSoundPacket({...base,payload}, state(), 10000), false);
  }
  assert.equal(validSoundPacket({...base,payload:{density: 0,mechanism: 0,light: .1,assembly: 0}},state(),10000),true);
});


test('presentation metadata is optional, bounded and cannot introduce a hidden or stale fracture', async () => {
  const base = { ...packet('scene'), type: 'scene' };
  const payload = { density: .5, mechanism: .2, light: 0, assembly: 0 };
  const score = { phase: 'fracture', energy: .9, accent: true, cycle: 4 };
  assert.equal(validSoundPacket({ ...base, payload: { ...payload, score } }, state(), 10000), true);
  for (const bad of [{ ...score, phase: 'hold' }, { ...score, energy: 4 }, { ...score, cycle: Infinity },
    { ...score, cycle: -1 }, { ...score, accent: 'yes' }]) {
    assert.equal(validSoundPacket({ ...base, payload: { ...payload, score: bad } }, state(), 10000), false);
  }
  const fracture = { ...packet('fracture'), payload: { kind: 'fracture', id: 'fracture:4:4' } };
  const h = harness();
  try {
    await h.conductor.enable();
    assert.equal(h.conductor.receive(fracture), true);
    assert.equal(h.conductor.receive(fracture), false);
    assert.equal(h.conductor.receive({ ...fracture, payload: { kind: 'fracture', id: 'old' }, at: 8000 }), false);
    const hidden = state(); hidden.screens.c.visible = false; h.conductor.updateState(hidden);
    assert.equal(h.conductor.receive({ ...fracture, payload: { kind: 'fracture', id: 'hidden' } }), false);
  } finally { h.conductor.dispose(); }
});

test('drawn fault cues reject delayed cuts, invalid sources and hidden owners', async () => {
  const fault = { ...packet('fault'), source: 'c', clientId: 'c1', payload: {
    kind: 'fault', id: 'fault:4:topology:5:1', phase: 'invert', faultSource: 'topology', faultLevel: 'full', strength: .9 } };
  assert.equal(validSoundPacket(fault, state(), 10000), true);
  assert.equal(validSoundPacket(fault, state(), 10221), false, 'brief cuts have a shorter packet deadline');
  for (const extra of [{ phase: 'field' }, { faultSource: 'model' }, { faultLevel: 'local' }]) {
    assert.equal(validSoundPacket({ ...fault, payload: { ...fault.payload, ...extra } }, state(), 10000), false);
  }
  const h = harness();
  try {
    await h.conductor.enable();
    assert.equal(h.conductor.receive(fault), true);
    assert.equal(h.conductor.receive(fault), false);
    assert.equal(h.played[0].faultSource, 'topology');
    const hidden = state(); hidden.screens.c.visible = false; h.conductor.updateState(hidden);
    assert.equal(h.conductor.receive({ ...fault, payload: { ...fault.payload, id: 'hidden-fault' } }), false);
  } finally { h.conductor.dispose(); }
});

test('signal motion rejects invalid stereo positions and out of range progress',()=>{
  const scene={density:.1,mechanism:.2,assembly:0,light:.4};
  const ok=travel=>validSoundPacket({...packet('scene','permit'),type:'scene',payload:{...scene,travel}},state(),10000);
  assert.equal(ok({pan:-.4,progress:.3}),true);
  for(const travel of [null,{pan:NaN,progress:1},{pan:2,progress:.6},{pan:-1,progress:-1}])
    assert.equal(ok(travel),false);
});
