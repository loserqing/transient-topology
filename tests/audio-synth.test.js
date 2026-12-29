import test from 'node:test';
import assert from 'node:assert/strict';
import { TopologySynth, SOUND_ASSETS, cueSound, motionMix, MAX_TRANSIENT_VOICES } from '../src/audio/synth.js';

class Param {
  constructor(value = 0) { this.value = value; this.events = []; }
  write(type, value, at, constant) { this.events.push({ type, value, at, constant }); return this; }
  setValueAtTime(value, at) { return this.write('set', value, at); }
  linearRampToValueAtTime(value, at) { return this.write('linear', value, at); }
  exponentialRampToValueAtTime(value, at) { return this.write('exponential', value, at); }
  setTargetAtTime(value, at, constant) { return this.write('target', value, at, constant); }
  cancelScheduledValues(at) { this.events = this.events.filter(event => event.at < at); return this; }
  cancelAndHoldAtTime(at) { return this.cancelScheduledValues(at).write('hold', this.value, at); }
}
class Node {
  constructor(context) { this.context = context; this.connections = []; context.nodes.push(this); }
  connect(destination) { this.connections.push(destination); return destination; }
  disconnect() { this.connections = []; this.disconnected = true; }
}
class BufferSource extends Node {
  constructor(context) {
    super(context); this.buffer = null; this.loop = false; this.playbackRate = new Param(1);
    this.stopAt = Infinity; context.sources.push(this);
  }
  start(at = this.context.currentTime) { this.startAt = at; }
  stop(at = this.context.currentTime) { this.stopAt = at; }
  get endAt() { return Math.min(this.stopAt, this.loop ? Infinity : this.startAt + this.buffer.duration); }
}
class FakeContext {
  constructor() {
    this.currentTime = 0; this.state = 'suspended'; this.nodes = []; this.sources = [];
    this.destination = new Node(this); this.decodeCalls = 0; this.closeCalls = 0;
  }
  createGain() { const node = new Node(this); node.gain = new Param(1); return node; }
  createBufferSource() { return new BufferSource(this); }
  createStereoPanner() { const node = new Node(this); node.pan = new Param(); return node; }
  createBiquadFilter() { const node = new Node(this); node.frequency = new Param(); node.Q = new Param(); return node; }
  createDynamicsCompressor() {
    const node = new Node(this);
    for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release']) node[key] = new Param();
    return node;
  }
  decodeAudioData(bytes) { this.decodeCalls++; return Promise.resolve({ duration: new Float64Array(bytes)[0], numberOfChannels: 1 }); }
  resume() { this.state = 'running'; this.onstatechange?.(); return Promise.resolve(); }
  close() { this.closeCalls++; this.state = 'closed'; return Promise.resolve(); }
  advance(seconds) {
    this.currentTime += seconds;
    for (const source of this.sources) {
      if (source.endAt <= this.currentTime && !source.finished) { source.finished = true; source.onended?.(); }
    }
  }
}
const response = () => ({ ok: true, arrayBuffer: async () => new Float64Array([.4]).buffer });
function assetFetch() {
  const calls = [];
  const fetch = async (url, options) => { calls.push({ url, options }); return response(); };
  return { fetch, calls };
}
async function flush() { for (let index = 0; index < 12; index++) await Promise.resolve(); }
async function running(options = {}) {
  const assets = assetFetch();
  const synth = new TopologySynth({ AudioContext: FakeContext, fetch: assets.fetch, ...options });
  assert.equal(await synth.unlock(), true); synth.setActive(true); return synth;
}

test('all B notifications are silent and never load a notification asset', async () => {
  const synth = await running();
  for (const kind of ['message', 'idle', 'capture', 'formation', 'assembly']) {
    assert.equal(cueSound({ kind }), null);
    assert.equal(synth.cue({ kind, id: kind, source: 'b' }), false);
  }
  assert.equal(synth.status.liveVoices, 0);
  assert.ok(Object.values(SOUND_ASSETS).every(url => !url.includes('wechat')));
  synth.dispose();
});

test('C uses bounded local mechanical samples and motion has no density-only background noise', () => {
  assert.equal(new Set(['admission', 'permit', 'dissolve'].map(kind => cueSound({ kind }).asset)).size, 3);
  for (const url of Object.values(SOUND_ASSETS)) assert.match(url, /^\/(?!\/).+\.wav$/);
  assert.deepEqual(motionMix({ density: 1 }), { drive: 0, gear: 0, grain: 0 });
  assert.ok(motionMix({ mechanism: .01 }).gear > 0, 'a lone slow mechanism remains audible');
  assert.ok(motionMix({ light: .1 }).grain > 0, 'moving light needs no resident or viewer');
  assert.equal(motionMix({ light: .1 }).gear, 0);
  assert.ok(motionMix({ assembly: .1 }).drive > 0);
  assert.deepEqual(motionMix({ mechanism: 1, density: .01 }), motionMix({ mechanism: 1, density: 1 }));
  assert.deepEqual(motionMix({ mechanism: NaN, light: Infinity }), { drive: 0, gear: 0, grain: 0 });
});

test('unlock creates and resumes the context synchronously within the gesture and waits for all local buffers', async () => {
  const assets = assetFetch(), synth = new TopologySynth({ AudioContext: FakeContext, fetch: assets.fetch });
  const promise = synth.unlock();
  assert.equal(synth.context.state, 'running');
  assert.equal(synth.status.active, false);
  assert.equal(synth.cue({ kind: 'admission', id: 'before-start' }), false);
  assert.equal(await promise, true);
  assert.equal(assets.calls.length, Object.keys(SOUND_ASSETS).length);
  assert.equal(synth.context.decodeCalls, Object.keys(SOUND_ASSETS).length);
  assert.deepEqual(new Set(assets.calls.map(call => call.url)), new Set(Object.values(SOUND_ASSETS)));
  synth.setActive(true);
  assert.equal(synth.cue({ kind: 'admission', id: 'after-start' }), true);
  assert.equal(synth.status.liveVoices, 1, 'one notification plays one buffer, without a melodic sequence');
  assert.equal(synth.status.cueCounts.admission, 1);
  synth.dispose();
});

test('host fetch receives globalThis rather than the synth instance', async () => {
  let calls = 0;
  function hostFetch() {
    assert.equal(this, globalThis, 'native browser fetch requires its host receiver');
    calls++;
    return Promise.resolve(response());
  }
  const synth = new TopologySynth({ AudioContext: FakeContext, fetch: hostFetch });
  try {
    assert.equal(await synth.unlock(), true);
    assert.equal(calls, Object.keys(SOUND_ASSETS).length);
    assert.equal(synth.status.ready, true);
    assert.equal(synth.status.error, null);
  } finally { synth.dispose(); }
});

test('failed local asset requests are reported and can be retried without replaying muted events', async () => {
  let unavailable = true;
  const fetch = async () => unavailable ? { ok: false, status: 404 } : response();
  const synth = new TopologySynth({ AudioContext: FakeContext, fetch });
  assert.equal(await synth.unlock(), false);
  assert.ok(synth.status.error);
  synth.setActive(true);
  assert.equal(synth.cue({ kind: 'admission', id: 'during-failure' }), false);
  unavailable = false;
  assert.equal(await synth.unlock(), true);
  assert.equal(synth.status.error, null);
  assert.equal(synth.cue({ kind: 'admission', id: 'during-failure' }), false);
  assert.equal(synth.cue({ kind: 'admission', id: 'fresh' }), true);
  synth.dispose();
});

test('a failed decode remains recoverable instead of caching an incomplete ready state', async () => {
  class DecodeFailure extends FakeContext {
    decodeAudioData(bytes) { return this.fail !== false ? Promise.reject(Error('invalid audio')) : super.decodeAudioData(bytes); }
  }
  const synth = new TopologySynth({ AudioContext: DecodeFailure, fetch: assetFetch().fetch });
  assert.equal(await synth.unlock(), false);
  assert.ok(synth.status.error);
  synth.context.fail = false;
  assert.equal(await synth.unlock(), true);
  assert.equal(synth.status.error, null);
  synth.dispose();
});

test('disposal during asset loading cancels requests and cannot recreate an audio graph when they settle', async () => {
  const requests = [];
  const fetch = (url, options = {}) => new Promise(resolve => { requests.push({ url, options, resolve }); });
  const synth = new TopologySynth({ AudioContext: FakeContext, fetch });
  const unlocking = synth.unlock(); await flush();
  assert.equal(requests.length, Object.keys(SOUND_ASSETS).length);
  const context = synth.context;
  synth.dispose();
  assert.ok(requests.every(request => request.options.signal?.aborted));
  requests.forEach(request => request.resolve(response()));
  assert.equal(await unlocking, false);
  assert.equal(context.state, 'closed');
  assert.equal(context.sources.length, 0);
  assert.equal(synth.status.liveVoices, 0);
  assert.equal(synth.status.continuousVoices, 0);
});

test('late audio decoding after disposal cannot restore readiness or start sources', async () => {
  const decodes = [];
  class PendingDecode extends FakeContext {
    decodeAudioData() { return new Promise(resolve => { decodes.push(resolve); }); }
  }
  const synth = new TopologySynth({ AudioContext: PendingDecode, fetch: assetFetch().fetch });
  const unlocking = synth.unlock(); await flush();
  assert.equal(decodes.length, Object.keys(SOUND_ASSETS).length);
  synth.dispose(); decodes.forEach(resolve => resolve({ duration: .4 }));
  assert.equal(await unlocking, false);
  assert.equal(synth.context.sources.length, 0);
  assert.equal(synth.status.disposed, true);
  assert.equal(await synth.unlock(), false);
});

test('a stalled decode can time out and retry without an old completion replacing the new buffer bank', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const decodes = [];
  class StalledDecode extends FakeContext {
    decodeAudioData(bytes) {
      if (this.recovered) return super.decodeAudioData(bytes);
      return new Promise(resolve => { decodes.push(resolve); });
    }
  }
  const synth = new TopologySynth({ AudioContext: StalledDecode, fetch: assetFetch().fetch });
  try {
    const first = synth.unlock(); await flush();
    assert.equal(decodes.length, Object.keys(SOUND_ASSETS).length);
    t.mock.timers.tick(3300); await flush();
    assert.equal(await first, false);
    synth.context.recovered = true;
    const retry = synth.unlock(); await flush();
    t.mock.timers.tick(3300); await flush();
    assert.equal(await retry, true, 'a failed decode deadline must release the loading promise for retry');
    decodes.forEach(resolve => resolve({ duration: 9 })); await flush();
    assert.ok([...synth.buffers.values()].every(buffer => buffer.duration === .4), 'late old buffers cannot replace the successful retry');
    assert.equal(synth.status.ready, true);
  } finally { synth.dispose(); decodes.forEach(resolve => resolve({ duration: 9 })); await flush(); }
});

test('eight transient buffers are the hard capacity; excess is dropped and completed nodes disconnect', async () => {
  const synth = await running();
  assert.equal(MAX_TRANSIENT_VOICES, 8);
  for (let index = 0; index < MAX_TRANSIENT_VOICES; index++) assert.equal(synth.cue({ kind: 'admission', id: index }), true);
  const voices = synth.context.sources.filter(source => !source.loop);
  assert.equal(voices.length, 8);
  assert.equal(synth.cue({ kind: 'permit', id: 'overflow' }), false);
  assert.equal(synth.status.liveVoices, 8);
  synth.context.advance(1);
  assert.equal(synth.status.liveVoices, 0);
  assert.ok(voices.every(source => source.disconnected));
  assert.equal(synth.cue({ kind: 'permit', id: 'overflow' }), false, 'a dropped sound never queues for later capacity');
  assert.equal(synth.cue({ kind: 'permit', id: 'after' }), true);
  synth.dispose();
});

test('pause releases transient buffers, drops new events and resume has no event backlog', async () => {
  const synth = await running();
  assert.equal(synth.cue({ kind: 'admission', id: 'build' }), true);
  const source = synth.context.sources.find(source => !source.loop);
  synth.setActive(false);
  assert.ok(source.stopAt <= synth.context.currentTime + .05);
  assert.equal(synth.cue({ kind: 'dissolve', id: 'paused' }), false);
  synth.context.advance(.1);
  assert.equal(synth.status.liveVoices, 0);
  const count = synth.context.sources.length;
  synth.setActive(true);
  assert.equal(synth.context.sources.length, count);
  assert.equal(synth.cue({ kind: 'dissolve', id: 'paused' }), false);
  assert.equal(synth.cue({ kind: 'dissolve', id: 'fresh' }), true);
  synth.dispose();
});

test('context suspension clears current voices and resume never replays the interrupted buffer', async () => {
  const synth = await running();
  synth.cue({ kind: 'admission', id: 'before-suspend' });
  synth.context.state = 'suspended'; synth.context.onstatechange?.();
  assert.equal(synth.status.liveVoices, 0);
  assert.equal(synth.cue({ kind: 'admission', id: 'suspended' }), false);
  const count = synth.context.sources.length;
  assert.equal(await synth.unlock(), true);
  assert.equal(synth.context.sources.length, count);
  assert.equal(synth.cue({ kind: 'admission', id: 'before-suspend' }), false);
  assert.equal(synth.cue({ kind: 'admission', id: 'suspended' }), false);
  synth.dispose();
});

test('resuming an interrupted context requires a new rendered scene, including frames received while suspended', async () => {
  const synth = await running();
  synth.setScene({ density: 1, mechanism: .8, light: .6, assembly: .4 });
  assert.ok(synth.status.mix.gear > 0);
  synth.context.state = 'suspended'; synth.context.onstatechange();
  synth.setScene({ density: 1, mechanism: .8, light: .6, assembly: .4 });
  assert.deepEqual(synth.status.mix, { drive: 0, gear: 0, grain: 0 });
  assert.equal(await synth.unlock(), true);
  assert.deepEqual(synth.status.mix, { drive: 0, gear: 0, grain: 0 });
  synth.setScene({ density: .1, mechanism: .1, light: 0, assembly: 0 });
  assert.ok(synth.status.mix.gear > 0);
  synth.dispose();
});

test('three shared movement loops expire to silence on the audio clock with no per-work allocation', async () => {
  const synth = await running();
  synth.setScene({ density: .8, mechanism: .7, light: .4, assembly: .2 });
  const sources = synth.context.sources.filter(source => source.loop);
  assert.equal(sources.length, 3);
  for (const source of sources) {
    const gain = source.connections.find(node => node.gain);
    assert.ok(gain.gain.events.some(event => event.value > 0));
    assert.deepEqual(gain.gain.events.at(-1), { type: 'set', value: 0, at: 2.8, constant: undefined });
    assert.ok(source.playbackRate.events.some(event => event.type === 'target'));
  }
  synth.context.advance(.5);
  for (let i = 0; i < 30; i++) synth.setScene({ density: .8, mechanism: .7, light: .4, assembly: .2 });
  assert.equal(synth.context.sources.filter(source => source.loop).length, 3);
  for (const source of sources) assert.equal(source.connections[0].gain.events.at(-1).at, 3.3);
  synth.setScene({ density: 1, mechanism: 0, light: 0, assembly: 0 });
  assert.deepEqual(synth.status.mix, { drive: 0, gear: 0, grain: 0 });
  for (const source of sources) assert.equal(source.connections[0].gain.events.at(-1).value, 0);
  synth.setScene({ density: NaN, mechanism: Infinity });
  assert.deepEqual(synth.scene, { density: 0, mechanism: 0, light: 0, assembly: 0 });
  synth.dispose();
});

test('canceling hidden C stops C events independently of an explicit audition', async () => {
  const synth = await running();
  synth.cue({ kind: 'admission', source: 'c', id: 'c-join' });
  synth.cue({ kind: 'permit', source: 'preview', id: 'audition' });
  const sources = synth.context.sources.filter(source => !source.loop);
  synth.cancelSource('c');
  assert.ok(sources[0].stopAt <= .05);
  assert.ok(sources[1].endAt > .05);
  synth.context.advance(.1);
  assert.equal(synth.status.liveVoices, 1);
  synth.cancelSource('preview'); synth.context.advance(.1);
  assert.equal(synth.status.liveVoices, 0);
  synth.dispose();
});

test('audition combines three movement textures with joining and release, and mute cancels all', async () => {
  const synth = await running();
  assert.equal(synth.preview(), true);
  const sources = synth.context.sources.filter(source => !source.loop);
  assert.equal(sources.length, 5);
  assert.deepEqual(sources.map(source => source.buffer), ['drive','gear','grain','admission','dissolve'].map(key => synth.buffers.get(key)));
  assert.ok(sources.slice(0,3).every(source => source.startAt === synth.context.currentTime));
  assert.ok(sources[3].startAt > sources[0].startAt);
  assert.ok(sources[4].startAt > sources[0].endAt);
  synth.setActive(false);
  assert.ok(sources.every(source => source.stopAt <= .05));
  synth.context.advance(10);
  assert.equal(synth.status.liveVoices, 0);
  assert.ok(sources.every(source => source.disconnected));
  synth.dispose();
});

test('audition reserves five voices and refuses a partial sequence at capacity', async () => {
  const synth = await running();
  for (let index = 0; index < 4; index++) synth.cue({ kind: 'permit', id: index });
  const count = synth.context.sources.length;
  assert.equal(synth.preview(), false);
  assert.equal(synth.context.sources.length, count);
  assert.equal(synth.status.liveVoices, 4);
  synth.dispose();
});

test('deduplication is bounded and diagnostic counts cannot be modified by a consumer', async () => {
  const synth = await running();
  synth.cue({ kind: 'admission', id: 'same' });
  assert.equal(synth.cue({ kind: 'admission', id: 'same' }), false);
  for (let index = 0; index < 500; index++) synth.cue({ kind: 'permit', id: index });
  assert.equal(synth.seen.size, 256);
  const status = synth.status; status.cueCounts.admission = 999;
  assert.equal(synth.status.cueCounts.admission, 1);
  synth.dispose();
});

test('dispose releases every source and graph node once and blocks future activation', async () => {
  const synth = await running();
  synth.cue({ kind: 'dissolve', id: 'end' });
  synth.setScene({ density: 1, mechanism: 1, light: 1, assembly: 1 });
  const context = synth.context;
  synth.dispose(); synth.dispose();
  assert.equal(context.state, 'closed'); assert.equal(context.closeCalls, 1);
  assert.ok(context.nodes.filter(node => node !== context.destination).every(node => node.disconnected));
  assert.ok(context.sources.every(source => source.stopAt === context.currentTime));
  assert.equal(synth.status.liveVoices, 0); assert.equal(synth.status.continuousVoices, 0);
  assert.equal(synth.status.disposed, true);
  assert.equal(synth.cue({ kind: 'admission' }), false);
  assert.equal(await synth.unlock(), false);
});

test('autoplay rejection returns promptly and is recoverable on a later gesture', async () => {
  class PendingContext extends FakeContext { resume() { return new Promise(() => {}); } }
  const blocked = new TopologySynth({ AudioContext: PendingContext, fetch: assetFetch().fetch });
  assert.equal(await blocked.unlock(), false);
  assert.equal(blocked.status.state, 'suspended'); blocked.dispose();
  class RejectedContext extends FakeContext { resume() { return Promise.reject(Error('gesture required')); } }
  const rejected = new TopologySynth({ AudioContext: RejectedContext, fetch: assetFetch().fetch });
  assert.equal(await rejected.unlock(), false);
  assert.equal(rejected.status.error, 'gesture required');
  rejected.context.resume = FakeContext.prototype.resume;
  assert.equal(await rejected.unlock(), true);
  assert.equal(rejected.status.error, null); rejected.dispose();
});


test('the visible presentation shapes shared textures without creating sound from still geometry', async () => {
  const scene = { density: 1, mechanism: .7, light: .4, assembly: .2 };
  const score = (phase, energy = .8) => ({ phase, energy, accent: phase === 'fracture', cycle: 2 });
  const hold = motionMix({ ...scene, score: score('hold') });
  const friction = motionMix({ ...scene, score: score('friction') });
  const fracture = motionMix({ ...scene, score: score('fracture') });
  const settle = motionMix({ ...scene, score: score('settle', 0) });
  // A moving hold must remain legible, with room for friction to build.
  assert.ok(hold.gear > friction.gear * .24 && hold.gear < friction.gear * .4);
  assert.ok(hold.drive > .032 && hold.grain > .025);
  assert.ok(fracture.grain > friction.grain);
  assert.deepEqual(settle, { drive: 0, gear: 0, grain: 0 });
  assert.deepEqual(motionMix({ score: score('fracture') }), settle);
  assert.deepEqual(motionMix({ ...scene, score: { phase: 'unknown' } }), motionMix(scene));
  const synth = await running();
  synth.setScene({ ...scene, score: score('hold') });
  const layers = synth.texture;
  assert.equal(layers.length, 3);
  assert.ok(layers.every(layer => layer.filter && layer.pan));
  const mutedCutoff = layers[1].filter.frequency.events.at(-1).value;
  synth.setScene({ ...scene, score: score('fracture') });
  assert.ok(layers[1].filter.frequency.events.at(-1).value > mutedCutoff * 4);
  assert.ok(layers[1].pan.pan.events.some(event => event.value !== 0));
  assert.equal(synth.status.continuousVoices, 3);
  assert.equal(synth.cue({ kind: 'fracture', id: 'visible-cut', source: 'c' }), true);
  assert.equal(synth.cue({ kind: 'fracture', id: 'visible-cut', source: 'c' }), false);
  assert.equal(synth.status.cueCounts.fracture, 1);
  synth.setActive(false);
  assert.deepEqual(synth.status.mix, { drive: 0, gear: 0, grain: 0 });
  synth.dispose();
});


test('audition waits for the unequal long textures before its final erasure', async () => {
  const durations = { admission: .68, permit: .12, plate: .24, dissolve: 1.26, drive: 8.4, gear: 7.1, grain: 9.3 };
  const fetch = async url => ({ ok: true, arrayBuffer: async () => {
    const key = /topology-(.+)\.wav$/.exec(url)[1];
    return new Float64Array([durations[key]]).buffer;
  } });
  const synth = new TopologySynth({ AudioContext: FakeContext, fetch });
  try {
    assert.equal(await synth.unlock(), true); synth.setActive(true);
    assert.equal(synth.preview(), true);
    const sources = synth.context.sources.filter(source => !source.loop);
    assert.equal(sources.at(-1).startAt, 9.5);
    assert.ok(sources.at(-1).startAt > Math.max(...sources.slice(0, 3).map(source => source.endAt)));
    assert.equal(synth.status.liveVoices, 5);
  } finally { synth.dispose(); }
});

test('fault cuts reuse bounded short existing samples and leave continuous layers unchanged', async () => {
  const synth = await running();
  try {
    const prior = synth.texture.map(layer => layer.source);
    assert.equal(cueSound({ kind: 'fault', phase: 'invert' }).asset, 'admission');
    assert.equal(cueSound({ kind: 'fault', phase: 'pigment' }).asset, 'permit');
    assert.equal(cueSound({ kind: 'fault', phase: 'gap' }), null);
    assert.equal(synth.cue({ kind: 'fault', id: 'cut-1', phase: 'invert', strength: .9, source: 'c' }), true);
    const source = [...synth.voices][0].source;
    assert.ok(source.stopAt - source.startAt <= .22);
    assert.equal(synth.cue({ kind: 'fault', id: 'cut-1', phase: 'invert', strength: .9, source: 'c' }), false);
    assert.deepEqual(synth.texture.map(layer => layer.source), prior);
    synth.context.advance(.23); assert.equal(synth.voices.size, 0);
    assert.equal(synth.status.continuousVoices, 3);
  } finally { synth.dispose(); }
});

test('folded plate audition routes independently and uses the existing transient budget', async () => {
  const synth = await running();
  try {
    assert.equal(synth.setPlateSplit(true), true);
    assert.equal(synth.mainPan.pan.events.at(-1).value, -1);
    assert.equal(synth.platePan.pan.events.at(-1).value, 1);
    assert.equal(synth.previewPlate(), true);
    assert.equal(synth.cue({ kind: 'admission', source: 'c' }), true);
    const [plate, ordinary] = synth.voices;
    assert.deepEqual(plate.gain.connections, [synth.plateBus]);
    assert.deepEqual(ordinary.gain.connections, [synth.master]);
    synth.setPlateSplit(false);
    assert.equal(synth.platePan.pan.events.at(-1).value, 0);
    synth.setActive(false);
    assert.equal(synth.plateBus.gain.events.at(-1).value, 0);
  } finally { synth.dispose(); }
});

test('optional contacts follow accepted C samples only and clear on mute or source loss',async()=>{
  const synth=await running(),events=[];
  synth.contacts={port:{postMessage:event=>events.push(event),close(){}},disconnect(){}};
  const cue={kind:'admission',id:'c:new',source:'c',seed:95,contact:'stop',timbre:90};
  assert.equal(synth.cue(cue),true);
  assert.equal(synth.cue(cue),false);
  assert.equal(synth.cue({kind:'permit',source:'preview'}),true);
  assert.deepEqual(events,[{kind:'admission',seed:95,contact:'stop',timbre:90,level:1,at:0}]);
  synth.cancelSource('c');
  synth.setActive(false);
  assert.deepEqual(events.slice(1),[{clear:true},{clear:true}]);
  synth.dispose();
  assert.equal(synth.status.contacts,false);
});

test('permit attack keeps the first few ms and a moving signal steers the existing grain bus', async()=>{
  const synth=await running();
  try {
    const base={mechanism:.3,light:.3,score:{phase:'hold',energy:.025,cycle:2,accent:false}};
    const grain=synth.texture.find(layer=>layer.asset==='grain');
    const scene={...base,travel:{progress:.4,pan:-.7}};
    synth.setScene(scene);
    assert.ok(synth.mix.grain>motionMix(base).grain*3);
    assert.ok(grain.pan.pan.events.at(-1).value<0);
    synth.setScene({...base,travel:{progress:.8,pan:.7}});
    assert.ok(grain.pan.pan.events.at(-1).value>0);
    assert.equal(motionMix({...scene,light:0}).grain,0);
    assert.equal(synth.cue({kind:'permit',source:'c',strength:.74}),true);
    const voice=[...synth.voices][0];
    const onset=voice.gain.gain.events.find(e=>e.type==='linear');
    assert.ok(onset.value>=.16&&onset.at<=.002);
    synth.setScene(base);
    assert.deepEqual(synth.mix,motionMix(base));
  } finally { synth.dispose(); }
});
