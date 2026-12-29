import test from 'node:test';
import assert from 'node:assert/strict';
import { WorldSoundPolicy } from '../src/audio/world-policy.js';
import { captureMotionFrame } from '../src/audio/rendered-motion.js';

const item = (id, phase = 'active') => ({ id, phase, phaseAt: 0, artifactId: `artifact-${id}`, seed: 123, x: 0, y: 0, scale: .3, rotation: 0 });
const packet = (edgeId = 'a:b', received = false, receivedAt = .72) => ({ edgeId, from: edgeId.split(':')[0],
  to: edgeId.split(':')[1], received, receivedAt, progress: received ? 1 : .5 });
function setup(items = []) {
  let now = 0;
  const cues = [], scenes = [];
  const publisher = { cue: (cue, metadata) => cues.push({ ...cue, metadata }), scene: (scene, metadata) => scenes.push({ ...scene, metadata }) };
  const policy = new WorldSoundPolicy(publisher, { now: () => now });
  const world = { active: items, permitPulses: [], time: 0 }, frames = new Map();
  let presentation, fault, lights = [], layout = { cx: 500, cy: 400, unit: 400 };
  let state = { worldEpoch: 3, serverTime: 1000, presence: { present: true, at: 1000 } };
  const sync = (eligible = true) => policy.update({ state, world, eligible, clientId: 'c-owner' });
  const draw = (ids = world.active.map(value => value.id), pending = null) => {
    for (const value of world.active) if (!frames.has(value.id)) frames.set(value.id, { nodes: [{ id: 'n0', x: 0, y: 0, r: .1, rotation: 0 }] });
    sync(); policy.drawn(ids, pending, { ...captureMotionFrame({ world, frames, ids, layout, width: 1000, height: 800, lights, waiting: !world.active.length }), ...(presentation ? { presentation } : {}), ...(fault ? { fault } : {}) });
  };
  sync();
  return { policy, world, frames, cues, scenes, sync, draw, setNow: value => { now = value; world.time = value / 1000; },
    setPresentation: value => { presentation = value; }, setFault: value => { fault = value; }, setLights: value => { lights = value; }, setLayout: value => { layout = value; },
    setState: value => { state = { ...state, ...value }; }, get state() { return state; } };
}

test('C sounds a fresh admission only once after its candidate is actually drawn', () => {
  const h = setup();
  h.world.active.push(item('a', 'birth'));
  const pending = { token: 'new-token', worldId: 'a', artifactId: 'artifact-a' };
  h.setState({ pendingAdmission: { token: pending.token } });
  h.draw([], pending);
  assert.equal(h.cues.length, 0);
  h.setNow(100); h.draw(['a'], pending); h.draw(['a'], pending);
  assert.deepEqual(h.cues.map(cue => cue.kind), ['admission']);
  assert.equal(h.cues[0].id, 'admission:3:new-token');
  assert.deepEqual(h.cues[0].metadata, { epoch: 3, clientId: 'c-owner' });
});

test('restored works, old pending admissions and leadership takeover do not replay sounds', () => {
  const h = setup([item('a'), item('b', 'dissolving')]);
  h.world.permitPulses = [packet('a:b', true)];
  h.setState({ pendingAdmission: { token: 'restored-token' }, lastAdmission: { token: 'prior-token' } });
  h.sync(false); h.sync(true);
  h.draw(['a', 'b'], { token: 'restored-token', worldId: 'a' });
  assert.equal(h.cues.length, 0);
  h.world.active.push(item('c', 'birth'));
  h.setState({ pendingAdmission: { token: 'other-owner-token' } });
  h.sync(false); h.sync(true);
  h.draw(['a', 'b', 'c'], { token: 'other-owner-token', worldId: 'c' });
  assert.equal(h.cues.length, 0);
});

test('a live dissolve must transition in a visible completed frame', () => {
  const h = setup([item('a'), item('b')]);
  h.draw();
  h.world.active[0].phase = 'dissolving'; h.world.active[0].phaseAt = 2;
  h.world.active[1].phase = 'dissolving'; h.world.active[1].phaseAt = 2;
  h.setNow(100); h.draw(['a']); h.setNow(200); h.draw();
  assert.deepEqual(h.cues.map(cue => cue.kind), ['dissolve']);
  assert.equal(h.cues[0].id, 'dissolve:3:a:2');
});

test('real permit arrivals coalesce simultaneous groups and never queue rate-limited arrivals', () => {
  const h = setup(['a', 'b', 'c', 'd'].map(id => item(id)));
  h.world.permitPulses = [packet('a:b'), packet('c:d')];
  h.draw();
  h.setNow(800); h.world.permitPulses.forEach(value => { value.received = true; }); h.draw();
  assert.equal(h.cues.length, 1); assert.equal(h.cues[0].kind, 'permit');
  assert.match(h.cues[0].id, /^permit:3:a:b:a:b:0\.72$/);
  h.setNow(900); h.world.permitPulses = [packet('a:b', false, 2.52)]; h.draw();
  h.setNow(1000); h.world.permitPulses[0].received = true; h.draw();
  h.setNow(1600); h.draw();
  assert.equal(h.cues.length, 1, 'skipped arrivals are consumed, not played later');
  h.setNow(1700); h.world.permitPulses = [packet('a:b', false, 4.32)]; h.draw();
  h.setNow(1800); h.world.permitPulses[0].received = true; h.draw();
  assert.equal(h.cues.length, 2);
});

test('existing packets, disconnected recovery and long frame stalls produce no catch-up chorus', () => {
  const h = setup([item('a'), item('b')]);
  h.world.permitPulses = [packet('a:b', true)]; h.setNow(800); h.draw();
  assert.equal(h.cues.length, 0);
  h.world.permitPulses = [packet('a:b', false, 2.52)]; h.draw();
  h.sync(false); h.world.permitPulses[0].received = true;
  h.setNow(1000); h.draw(); assert.equal(h.cues.length, 0);
  h.world.permitPulses = [packet('a:b', false, 4.32)]; h.draw();
  h.setNow(3000); h.world.permitPulses[0].received = true; h.draw();
  assert.equal(h.cues.length, 0);
});

test('scene measures drawn motion at at most five updates per second, independent of visitor presence', () => {
  const h = setup([item('a'), item('b'), item('c')]);
  h.world.permitPulses = [packet('a:b')]; h.draw(['a', 'b']);
  const baseline = h.scenes.length;
  for (const now of [100, 199]) { h.setNow(now); h.frames.get('a').nodes[0].x += .03; h.draw(['a', 'b']); }
  assert.equal(h.scenes.length, baseline);
  h.setNow(200); h.draw(['a', 'b']);
  assert.equal(h.scenes.length, baseline + 1);
  assert.equal(h.scenes.at(-1).density, 2 / 18);
  assert.ok(h.scenes.at(-1).mechanism > 0);
  assert.equal(h.scenes.at(-1).light, 0, 'packet counts alone do not invent a visible moving light');
  assert.equal(h.scenes.at(-1).assembly, 0);
  h.setState({ presence: { present: false, at: 1000 } });
  h.setNow(300); h.frames.get('a').nodes[0].rotation = .4; h.draw(['a', 'b']);
  h.setNow(400); h.frames.get('a').nodes[0].rotation = .8; h.draw(['a', 'b']);
  assert.ok(h.scenes.at(-1).mechanism > 0, 'an independently moving specimen is audible in an empty room');
  assert.equal('present' in h.scenes.at(-1), false);
  assert.equal('activity' in h.scenes.at(-1), false);
});

test('absence does not suppress visible mechanical events; hidden and reset states silence immediately', () => {
  const h = setup([item('a'), item('b')]);
  h.world.permitPulses = [packet('a:b')]; h.draw();
  h.setNow(800); h.setState({ presence: { present: false, at: 1000 } });
  h.world.permitPulses[0].received = true; h.world.active[0].phase = 'dissolving'; h.draw();
  assert.deepEqual(h.cues.map(cue => cue.kind), ['dissolve', 'permit']);
  h.sync(false); assert.deepEqual(h.scenes.at(-1), { density: 0, mechanism: 0, light: 0, assembly: 0, metadata: { epoch: 3, clientId: 'c-owner' } });
  h.sync(); h.world.active = []; h.draw(); assert.equal(h.scenes.at(-1).density, 0);
  h.setState({ worldEpoch: 4 }); h.sync(); h.draw(); assert.equal(h.cues.length, 2);
  assert.equal(h.scenes.at(-1).metadata.epoch, 4);
});

test('a source with stale state stops publishing activity even if its render loop is alive', () => {
  const h = setup([item('a'), item('b')]);
  h.world.permitPulses = [packet('a:b')]; h.draw();
  h.setNow(6600); h.draw();
  assert.equal(h.policy.eligible, false);
  assert.equal(h.scenes.at(-1).density, 0);
});

test('empty visible C reports only its actual waiting-light movement at a very low level', () => {
  const h = setup();
  h.setLights([{ id: 'waiting', x: 200, y: 500, radius: 3, gain: .52 }]); h.draw();
  h.setNow(100); h.setLights([{ id: 'waiting', x: 240, y: 500, radius: 3, gain: .52 }]); h.draw();
  h.setNow(200); h.draw();
  assert.equal(h.scenes.at(-1).density, 0);
  assert.equal(h.scenes.at(-1).mechanism, 0);
  assert.ok(h.scenes.at(-1).light > 0 && h.scenes.at(-1).light <= .035);
  h.setNow(300); h.draw(); h.setNow(400); h.draw();
  assert.equal(h.scenes.at(-1).light, 0, 'a waiting marker at rest does not sustain an invented motor');
  h.sync(false); const hidden = h.scenes.length;
  h.setNow(4000); h.sync(false); assert.equal(h.scenes.length, hidden);
});

test('a stopped renderer clears motion on recovery and does not sonify all missed travel', () => {
  const h = setup([item('a')]); h.draw();
  h.setNow(100); h.frames.get('a').nodes[0].x = .1; h.draw();
  h.setNow(200); h.frames.get('a').nodes[0].x = .2; h.draw();
  assert.ok(h.scenes.at(-1).mechanism > 0);
  h.setNow(1900); h.frames.get('a').nodes[0].x = 1; h.draw();
  assert.equal(h.scenes.at(-1).mechanism, 0);
  h.sync(false); h.frames.get('a').nodes[0].x = -1;
  h.setNow(2100); h.draw();
  assert.equal(h.scenes.at(-1).mechanism, 0);
  h.setNow(2200); h.frames.get('a').nodes[0].x = -.9; h.draw();
  h.setNow(2300); h.draw();
  assert.ok(h.scenes.at(-1).mechanism > 0);
});

test('rendered light brightness and position drive light activity, while static lamps stay silent', () => {
  const h = setup([item('a')]);
  h.setLights([{ id: 'actual-contact', x: 300, y: 300, radius: 28, gain: .2 }]); h.draw();
  h.setNow(100); h.draw(); h.setNow(200); h.draw();
  assert.equal(h.scenes.at(-1).light, 0);
  h.setNow(300); h.setLights([{ id: 'actual-contact', x: 300, y: 300, radius: 28, gain: .7 }]); h.draw();
  h.setNow(400); h.draw(); assert.ok(h.scenes.at(-1).light > 0);
  h.setNow(500); h.setLights([{ id: 'actual-contact', x: 380, y: 300, radius: 28, gain: .7 }]); h.draw();
  h.setNow(600); h.draw(); assert.ok(h.scenes.at(-1).light > 0);
  assert.equal(h.scenes.at(-1).mechanism, 0);
});

test('pause silences immediately and resume establishes a fresh geometry baseline', () => {
  const h = setup([item('a')]); h.draw();
  h.setNow(100); h.frames.get('a').nodes[0].rotation = .5; h.draw();
  h.setNow(200); h.frames.get('a').nodes[0].rotation = 1; h.draw();
  assert.ok(h.scenes.at(-1).mechanism > 0);
  h.setState({ worldPaused: true }); h.sync();
  assert.equal(h.policy.eligible, false);
  assert.equal(h.scenes.at(-1).mechanism, 0);
  h.frames.get('a').nodes[0].rotation = 3;
  h.setNow(400); h.draw(); assert.equal(h.scenes.at(-1).mechanism, 0);
  h.setState({ worldPaused: false }); h.draw();
  assert.equal(h.scenes.at(-1).mechanism, 0);
  h.setNow(500); h.frames.get('a').nodes[0].rotation = 3.3; h.draw();
  h.setNow(600); h.draw(); assert.ok(h.scenes.at(-1).mechanism > 0);
});


test('a rendered fracture accents once per cycle and carries the presentation alongside measured motion', () => {
  const h = setup([item('a')]);
  h.setPresentation({ phase: 'hold', energy: .1, accent: false, cycle: 2 }); h.draw();
  h.setNow(100); h.setPresentation({ phase: 'fracture', energy: .9, accent: true, cycle: 2 }); h.draw();
  h.setNow(200); h.draw();
  assert.deepEqual(h.cues.map(cue => cue.kind), ['fracture']);
  assert.equal(h.cues[0].id, 'fracture:3:2');
  assert.equal(h.scenes.at(-1).score.phase, 'fracture');
  assert.equal(h.scenes.at(-1).mechanism, 0, 'the score never invents geometric motion');
  h.sync(false); h.setNow(400); h.draw();
  assert.equal(h.cues.length, 1, 'resume into the same fracture does not play it again');
  h.setNow(500); h.setPresentation({ phase: 'hold', energy: .2, accent: false, cycle: 3 }); h.draw();
  h.setNow(600); h.setPresentation({ phase: 'fracture', energy: 1, accent: true, cycle: 3 }); h.draw();
  assert.equal(h.cues.length, 2);
});

test('first paint, absent work and long frame stalls do not replay a presentation cut', () => {
  const h = setup([item('a')]);
  h.setPresentation({ phase: 'fracture', energy: 1, accent: true, cycle: 0 }); h.draw();
  assert.equal(h.cues.length, 0);
  h.setNow(100); h.setPresentation({ phase: 'hold', energy: .2, accent: false, cycle: 1 }); h.draw();
  h.setNow(200); h.setPresentation({ phase: 'fracture', energy: 1, accent: true, cycle: 1 }); h.draw([]);
  h.setNow(300); h.draw(); assert.equal(h.cues.length, 0, 'a cut without visible work is consumed');
  h.setNow(400); h.setPresentation({ phase: 'hold', energy: .2, accent: false, cycle: 2 }); h.draw();
  h.setNow(2500); h.setPresentation({ phase: 'fracture', energy: 1, accent: true, cycle: 2 }); h.draw();
  assert.equal(h.cues.length, 0);
});

const faultCut = (at, extra = {}) => ({ id: `topology:${at}`, at, cutAt: at,
  cut: 0, phase: 'pigment', source: 'topology', level: 'local', ...extra });

test('actual short fault cuts publish immediately between scene ticks and once per cut', () => {
  const h = setup([item('a')]); h.draw(); const sceneCount = h.scenes.length;
  h.setNow(40); h.setFault(faultCut(.04)); h.draw(); h.draw();
  assert.equal(h.scenes.length, sceneCount, 'the 200 ms continuous scene channel has not ticked');
  assert.equal(h.cues.length, 1); assert.equal(h.cues[0].kind, 'fault');
  assert.equal(h.cues[0].faultSource, 'topology');
  h.setNow(80); h.setFault(faultCut(.04, { cutAt: .08, cut: 1, phase: 'invert', level: 'full' })); h.draw();
  assert.equal(h.cues.length, 2, 'a separate actually drawn inversion has its own short accent');
  h.setNow(110); h.draw(); assert.equal(h.cues.length, 2);
  h.setNow(160); h.setFault(faultCut(.16, { source: 'ambient', id: 'ambient:.16' })); h.draw();
  assert.equal(h.cues.length, 3); assert.equal(h.cues[2].faultSource, 'ambient');
  assert.ok(h.cues[2].strength < h.cues[1].strength);
});

test('fault audio consumes restored, stale, invisible and interrupted cuts without replay', () => {
  const h = setup([item('a')]);
  h.setFault(faultCut(0)); h.draw(); assert.equal(h.cues.length, 0, 'first paint is a baseline');
  h.setNow(40); h.draw(); assert.equal(h.cues.length, 0);
  h.setNow(80); h.setFault(faultCut(.08)); h.draw([]);
  h.setNow(100); h.draw(); assert.equal(h.cues.length, 0, 'a cut without visible work was consumed');
  h.setNow(400); h.setFault(faultCut(.1)); h.draw(); assert.equal(h.cues.length, 0, 'late frame does not sound');
  h.sync(false); h.setNow(440); h.setFault(faultCut(.44)); h.draw();
  assert.equal(h.cues.length, 0, 'hidden/resume frame is a fresh baseline');
  h.setNow(2100); h.setFault(faultCut(2.1)); h.draw(); assert.equal(h.cues.length, 0, 'a long frame stall cannot catch up');
  h.setNow(2140); h.setFault(faultCut(2.14)); h.draw(); assert.equal(h.cues.length, 1);
});

test('plate pulse is tied to one freshly painted exposure; pause and stale frames do not replay it', () => {
  const h = setup([item('a')]);
  const painted = (id, at) => h.policy.drawn(['a'], null, { plate: { id, at } });
  h.draw();
  h.setNow(100); painted('exposure-1', .1); painted('exposure-1', .1);
  h.setNow(500); painted('exposure-2', .1);
  h.sync(false); h.sync(true);
  h.setNow(600); painted('exposure-3', .6); painted('exposure-3', .6);
  assert.deepEqual(h.cues.map(cue => cue.kind), ['plate']);
});

test('admission contact uses the final matching quota and actual arrangement', () => {
  for (const [token,quotaStop,mode,expected] of [
    ['new',true,'cluster','stop'], ['old',true,'cluster','join'],
    ['new',false,'cluster','join'], ['new',true,'independent','free']
  ]) {
    const h=setup();
    h.world.active.push({...item('a','birth'),program:{family:'chain'},arrangement:{mode}});
    h.setState({pendingAdmission:{token,quotaStop}});
    h.draw(['a'],{token:'new',worldId:'a'});
    assert.equal(h.cues[0].contact,expected);
    assert.ok(Number.isInteger(h.cues[0].timbre));
  }
});

test('only a painted moving permit drives the sweep, ending at the receiving contact', () => {
  const h=setup([item('a'),item('b')]);
  const pulse={...packet('a:b'),progress:0};
  h.world.permitPulses=[pulse];
  function frame(time,x,progress,ids=['a','b']){
    h.setNow(time); pulse.progress=progress;
    h.setLights([{id:'permit:a:b:a:b:0.72',x,y:300,radius:34,gain:.75}]); h.draw(ids);
    return h.scenes.at(-1).travel;
  }
  assert.equal(frame(0,100,0),undefined);
  const left=frame(200,250,.25),right=frame(400,750,.75);
  assert.equal(left.progress,.25);assert.ok(Math.abs(left.pan+.5)<1e-6);
  assert.equal(right.progress,.75);assert.ok(Math.abs(right.pan-.5)<1e-6);
  assert.equal(frame(600,760,.75),undefined);
  pulse.received=true;
  assert.equal(frame(800,900,1),undefined);
  assert.equal(h.cues[0].kind,'permit');
  assert.ok(h.cues[0].strength>=.7);
  assert.equal(h.cues.length,1);
});

test('independent groups can land 300 ms apart without a doubled simultaneous hit', () => {
  const h=setup(['a','b','c','d'].map(id=>item(id)));
  h.world.permitPulses=[packet('a:b'),packet('c:d',false,1.02)]; h.draw();
  h.setNow(720);h.world.permitPulses[0].received=true;h.draw();
  h.setNow(1020);h.world.permitPulses[1].received=true;h.draw();h.draw();
  assert.deepEqual(h.cues.map(c=>c.kind),['permit','permit']);
});
