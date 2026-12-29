import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkRunner } from '../src/runtime/WorkRunner.js';
import { CATALOG } from '../src/artworks/catalog.js';
import { makeProgram, createGeneratedWork } from '../src/generation/index.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';
import { validateFacialFeatures } from '../shared/facial-features.js';
import { validateGeometry } from '../src/contract.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function validGeometry() {
  const artwork = new CATALOG[0].Class({ seed: 73, inherited: [] });
  artwork.update({ time: 0, dt: 0, signals: { pullX: 0, pullY: 0, coupling: 0, phase: 0 } });
  return structuredClone(artwork.geometry());
}

class StubWorker {
  messages = [];
  terminated = false;
  postMessage(message) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  respond(payload) {
    this.onmessage?.({ data: { requestId: this.messages.at(-1).requestId, ...payload } });
  }
}

function makeRunner(options = {}) {
  const worker = new StubWorker();
  const runner = new WorkRunner({ kind: CATALOG[0].id, seed: 73, workerFactory: () => worker, ...options });
  return { worker, runner };
}

async function initialize(worker, runner) {
  worker.respond({ type: 'ready', geometry: validGeometry(), previewGeometry: validGeometry() });
  await runner.ready;
}

test('generated runtime sends cloned rule data and excludes archive JavaScript', async () => {
  const program = makeProgram(17), provenance = { type: 'rehearsal' };
  const { worker, runner } = makeRunner({ kind: 'generated', program, provenance, source: 'throw new Error("archive");' });
  const sent = worker.messages[0];
  assert.equal(Object.hasOwn(sent, 'source'), false);
  assert.deepEqual(sent.program, program);
  program.tempo = .29; provenance.type = 'model';
  assert.notEqual(sent.program.tempo, program.tempo);
  assert.equal(runner.snapshot().provenance.type, 'rehearsal');
  const saved = runner.snapshot(); saved.program.count = 9;
  assert.notEqual(runner.snapshot().program.count, 9);
  runner.dispose(); await assert.rejects(runner.ready, /disposed/);
});

test('generated worker compiles validated data without executing source strings and keeps stable ports', async () => {
  const previousSelf = globalThis.self;
  const responses = [];
  globalThis.self = { postMessage: message => responses.push(message) };
  try {
    await import(`../src/runtime/artwork-worker.js?generated-test`);
    const program = makeProgram(17);
    self.onmessage({ data: { type: 'init', requestId: 1, kind: 'generated', program, seed: 17, face: [],
      provenance: { type: 'rehearsal' }, source: 'globalThis.untrustedWorkerSourceExecuted = true;' } });
    assert.equal(responses[0].type, 'ready', responses[0].error);
    self.onmessage({ data: { type: 'step', requestId: 2, time: 5, dt: .03, preview: true,
      signals: { pullX: .2, pullY: -.1, coupling: .4, phase: .5 } } });
    assert.equal(responses[1].type, 'frame', responses[1].error);
    assert.deepEqual(responses[1].geometry.ports, responses[0].geometry.ports);
    assert.notDeepEqual(responses[1].geometry.nodes, responses[1].previewGeometry.nodes);
    assert.equal(globalThis.untrustedWorkerSourceExecuted, undefined);
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  }
});

test('runtime only sends one frame at a time and ignores stale responses', async (t) => {
  const { worker, runner } = makeRunner();
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  const cached = runner.geometry;
  assert.equal(runner.step({ time: 1, dt: 0.02, preview: true }), cached);
  runner.step({ time: 2, dt: 0.02 });
  assert.equal(worker.messages.length, 2);
  worker.onmessage({ data: { type: 'frame', requestId: 1, geometry: validGeometry() } });
  assert.equal(runner.geometry, cached);
  worker.respond({ type: 'frame', geometry: validGeometry(), previewGeometry: validGeometry() });
  runner.step({ time: 3, dt: 0.02 });
  assert.equal(worker.messages.length, 3);
  assert.deepEqual(worker.messages[1].signals, { pullX: 0, pullY: 0, coupling: 0, phase: 0 });
});

test('world permission clocks cross the worker boundary unchanged and reject invalid ranges', async t => {
  const { worker, runner } = makeRunner(); t.after(() => runner.dispose());
  await initialize(worker, runner);
  runner.step({ time: 12, dt: .02, signals: { motionTime: 4.25, permitGate: 0 } });
  assert.equal(worker.messages.at(-1).signals.motionTime, 4.25);
  assert.equal(worker.messages.at(-1).signals.permitGate, 0);
  worker.respond({ type: 'frame', geometry: validGeometry() });
  runner.step({ time: 12.02, dt: .02, signals: { motionTime: Infinity, permitGate: 1 } });
  assert.equal(runner.failed, true);
});

test('invalid preview rejects the entire frame and retains last valid geometry', async (t) => {
  let errors = 0;
  const { worker, runner } = makeRunner({ onError: () => errors++ });
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  const lastWorld = runner.geometry;
  const lastPreview = runner.previewGeometry;
  runner.step({ time: 1, dt: 0.02, preview: true });
  const invalid = validGeometry();
  invalid.nodes[0].x = NaN;
  worker.respond({ type: 'frame', geometry: validGeometry(), previewGeometry: invalid });
  assert.equal(runner.failed, true);
  assert.equal(worker.terminated, true);
  assert.equal(runner.geometry, lastWorld);
  assert.equal(runner.previewGeometry, lastPreview);
  assert.equal(errors, 1);
  runner.step({ time: 2, dt: 0.02 });
  assert.equal(worker.messages.length, 2);
});

test('initial invalid geometry rejects ready', async () => {
  const { worker, runner } = makeRunner();
  const invalid = validGeometry();
  invalid.nodes[0].x = Infinity;
  worker.respond({ type: 'ready', geometry: invalid });
  await assert.rejects(runner.ready, /Rejected artwork geometry/);
  assert.equal(worker.terminated, true);
  assert.equal(runner.geometry, null);
});

test('startup deadline terminates an unresponsive worker', async () => {
  const { worker, runner } = makeRunner({ initTimeoutMs: 20 });
  await assert.rejects(runner.ready, /init exceeded/);
  assert.equal(worker.terminated, true);
});

test('frame deadline terminates only the failed runtime', async (t) => {
  const first = makeRunner({ frameTimeoutMs: 20 });
  const second = makeRunner();
  t.after(() => second.runner.dispose());
  await Promise.all([initialize(first.worker, first.runner), initialize(second.worker, second.runner)]);
  first.runner.step({ time: 1, dt: 0.02 });
  await delay(50);
  assert.equal(first.runner.failed, true);
  assert.equal(first.worker.terminated, true);
  assert.equal(second.runner.failed, false);
  assert.equal(second.worker.terminated, false);
});

test('explicit pause freezes in-flight deadlines', async (t) => {
  const { worker, runner } = makeRunner({ frameTimeoutMs: 25 });
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  runner.step({ time: 1, dt: 0.02 });
  runner.setPaused(true);
  await delay(60);
  assert.equal(runner.failed, false);
  runner.step({ time: 2, dt: 0.02 });
  assert.equal(worker.messages.length, 2);
  runner.setPaused(false);
  await delay(50);
  assert.equal(runner.failed, true);
});

test('hidden browser time is excluded from deadlines', async (t) => {
  const oldDocument = globalThis.document;
  const listeners = new Map();
  const fakeDocument = {
    hidden: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name) => listeners.delete(name),
  };
  globalThis.document = fakeDocument;
  const { worker, runner } = makeRunner({ frameTimeoutMs: 25 });
  t.after(() => {
    runner.dispose();
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  });
  await initialize(worker, runner);
  runner.step({ time: 1, dt: 0.02 });
  fakeDocument.hidden = true;
  listeners.get('visibilitychange')();
  await delay(60);
  assert.equal(runner.failed, false);
  fakeDocument.hidden = false;
  listeners.get('visibilitychange')();
  worker.respond({ type: 'frame', geometry: validGeometry() });
  await delay(40);
  assert.equal(runner.failed, false);
});

test('snapshots own their material data and disposal releases pending startup', async () => {
  const inherited = [{ source: 'test', value: 1 }];
  const { worker, runner } = makeRunner({ inherited });
  inherited[0].value = 2;
  const snapshot = runner.snapshot();
  assert.equal(snapshot.inherited[0].value, 1);
  snapshot.inherited[0].value = 3;
  assert.equal(runner.snapshot().inherited[0].value, 1);
  runner.dispose();
  runner.dispose();
  await assert.rejects(runner.ready, /disposed before initialization/);
  assert.equal(worker.terminated, true);
  assert.equal(runner.failed, false);
});

test('runtime refuses non-finite host signals before sending them to a worker', async () => {
  const { worker, runner } = makeRunner();
  await initialize(worker, runner);
  runner.step({ time: 1, dt: 0.02, signals: { pullX: NaN } });
  assert.equal(runner.failed, true);
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.terminated, true);
});

test('single evaluation computes a frozen world time without resuming continuous steps', async (t) => {
  const { worker, runner } = makeRunner();
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  runner.setPaused(true);
  runner.evaluateOnce({ time: 42, signals: { coupling: 0.5 } });
  assert.equal(worker.messages.length, 2);
  assert.equal(worker.messages[1].time, 42);
  assert.equal(worker.messages[1].dt, 0);
  assert.equal(worker.messages[1].preview, true);
  worker.respond({ type: 'frame', geometry: validGeometry(), previewGeometry: validGeometry() });
  runner.step({ time: 43, dt: 0.02 });
  assert.equal(worker.messages.length, 2);
  assert.equal(runner.failed, false);
});

test('single evaluations keep only the latest request while a frame is in flight', async (t) => {
  const { worker, runner } = makeRunner();
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  runner.step({ time: 1, dt: 0.02 });
  runner.setPaused(true);
  runner.evaluateOnce({ time: 8 });
  runner.evaluateOnce({ time: 9 });
  assert.equal(worker.messages.length, 2);
  worker.respond({ type: 'frame', geometry: validGeometry() });
  assert.equal(worker.messages.length, 3);
  assert.equal(worker.messages[2].time, 9);
  assert.equal(worker.messages[2].preview, true);
  worker.respond({ type: 'frame', geometry: validGeometry(), previewGeometry: validGeometry() });
  assert.equal(worker.messages.length, 3);
});

test('a single evaluation still times out when continuous playback is paused', async (t) => {
  const { worker, runner } = makeRunner({ frameTimeoutMs: 20 });
  t.after(() => runner.dispose());
  await initialize(worker, runner);
  runner.setPaused(true);
  runner.evaluateOnce({ time: 42 });
  runner.setPaused(true);
  await delay(50);
  assert.equal(runner.failed, true);
  assert.equal(worker.terminated, true);
  assert.match(runner.error.message, /step exceeded/);
});

test('hidden tabs defer single evaluations and exclude hidden time from their deadline', async (t) => {
  const oldDocument = globalThis.document;
  const listeners = new Map();
  const fakeDocument = {
    hidden: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name) => listeners.delete(name),
  };
  globalThis.document = fakeDocument;
  const { worker, runner } = makeRunner({ frameTimeoutMs: 25 });
  t.after(() => {
    runner.dispose();
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  });
  await initialize(worker, runner);
  runner.setPaused(true);
  fakeDocument.hidden = true;
  listeners.get('visibilitychange')();
  runner.evaluateOnce({ time: 42 });
  assert.equal(worker.messages.length, 1);
  fakeDocument.hidden = false;
  listeners.get('visibilitychange')();
  assert.equal(worker.messages.length, 2);
  fakeDocument.hidden = true;
  listeners.get('visibilitychange')();
  await delay(60);
  assert.equal(runner.failed, false);
  fakeDocument.hidden = false;
  listeners.get('visibilitychange')();
  worker.respond({ type: 'frame', geometry: validGeometry(), previewGeometry: validGeometry() });
  await delay(40);
  assert.equal(runner.failed, false);
});

test('repeated worker lifecycles release every listener and coalesce long in-flight evaluation bursts',async t=>{
  const oldDocument=globalThis.document,listeners=new Set(),live=new Set();
  globalThis.document={hidden:false,addEventListener:(type,listener)=>listeners.add(listener),
    removeEventListener:(type,listener)=>listeners.delete(listener)};
  t.after(()=>{for(const runner of live)runner.dispose();if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});
  const geometry=validGeometry();let created=0,terminated=0;
  for(let batch=0;batch<60;batch++){
    const entries=Array.from({length:3},()=>{
      const worker={sent:0,last:null,postMessage(request){this.sent++;this.last=request;},terminate(){terminated++;},
        respond(type){this.onmessage?.({data:{type,requestId:this.last.requestId,geometry}});}};
      const runner=new WorkRunner({kind:CATALOG[0].id,seed:73,workerFactory:()=>worker});
      created++;live.add(runner);worker.respond('ready');return {runner,worker};
    });
    await Promise.all(entries.map(({runner})=>runner.ready));assert.equal(listeners.size,3);
    for(const {runner,worker}of entries){
      runner.step({time:28800+batch,dt:.05});
      for(let sample=0;sample<300;sample++)runner.evaluateOnce({time:28800+batch+sample/1000});
      assert.equal(worker.sent,2,'busy runtime has one request and no growing worker message queue');
      worker.respond('frame');
      assert.equal(worker.sent,3);assert.equal(worker.last.time,28800+batch+.299);
      worker.respond('frame');assert.equal(runner._queuedEvaluation,null);assert.equal(runner._pending,null);
      runner.dispose();runner.dispose();live.delete(runner);
      assert.equal(runner._worker,null);assert.equal(worker.onmessage,null);assert.equal(worker.onerror,null);
    }
    assert.equal(listeners.size,0,'retired workers do not retain visibility listeners');
    assert.equal(terminated,created);
  }
  assert.equal(created,180);assert.equal(terminated,180);
});


test('runtime clones canonical facial data once at init and snapshots preserve it', async () => {
  const facialFeatures=syntheticFacialFeatures(),expected=validateFacialFeatures(facialFeatures);
  const {worker,runner}=makeRunner({kind:'generated',program:makeProgram(17),facialFeatures});
  try{
    assert.deepEqual(worker.messages[0].facialFeatures,expected);
    facialFeatures.points[0][0]+=.02;
    assert.deepEqual(runner.snapshot().facialFeatures,expected);
    const saved=runner.snapshot();saved.facialFeatures.points[0][0]+=.02;
    assert.deepEqual(runner.snapshot().facialFeatures,expected);
    await initialize(worker,runner);runner.step({time:1,dt:.02});
    assert.equal(Object.hasOwn(worker.messages.at(-1),'facialFeatures'),false,'per-frame worker messages do not repeat immutable mesh');
  }finally{runner.dispose();}
});

test('C worker and B direct compiler use exactly the same complete facial geometry', async () => {
  const previousSelf=globalThis.self,responses=[];
  globalThis.self={postMessage:message=>responses.push(message)};
  try{
    await import('../src/runtime/artwork-worker.js?complete-facial-test');
    const program=makeProgram(37,{family:'mesh'}),options={seed:37,face:[],facialFeatures:syntheticFacialFeatures(),inherited:[],provenance:'rehearsal'};
    const direct=createGeneratedWork(program,options);
    const neutral={pullX:0,pullY:0,coupling:0,phase:0};direct.update({time:0,dt:0,signals:neutral});
    self.onmessage({data:{type:'init',requestId:1,kind:'generated',program,...options}});
    assert.equal(responses[0].type,'ready',responses[0].error);
    assert.deepEqual(responses[0].geometry,validateGeometry(direct.geometry()));
    assert.deepEqual(responses[0].previewGeometry,responses[0].geometry);
    const signals={...neutral,motionTime:1.4,permitGate:1};
    self.onmessage({data:{type:'step',requestId:2,time:3,dt:.03,signals,preview:false}});
    direct.update({time:3,dt:.03,signals});
    assert.equal(responses[1].type,'frame',responses[1].error);
    assert.deepEqual(responses[1].geometry,validateGeometry(direct.geometry()));
  }finally{if(previousSelf===undefined)delete globalThis.self;else globalThis.self=previousSelf;}
});

test('explicit legacy and current compiler versions cross the worker boundary and produce the matching geometry',async()=>{
  const previousSelf=globalThis.self;
  try{
    for(const compilerVersion of [2,3]){
      const program=makeProgram(37,{family:'mesh'}),facialFeatures=syntheticFacialFeatures();
      const {runner,worker}=makeRunner({kind:'generated',program,facialFeatures,compilerVersion});
      assert.equal(worker.messages[0].compilerVersion,compilerVersion);
      assert.equal(runner.snapshot().compilerVersion,compilerVersion);
      runner.dispose();await assert.rejects(runner.ready,/disposed/);
      const responses=[];globalThis.self={postMessage:message=>responses.push(message)};
      await import(`../src/runtime/artwork-worker.js?compiler-compat-${compilerVersion}`);
      const options={seed:37,facialFeatures,compilerVersion,face:[],inherited:[]};
      const direct=createGeneratedWork(program,options);direct.update({time:0,dt:0,signals:{pullX:0,pullY:0,coupling:0,phase:0}});
      self.onmessage({data:{type:'init',requestId:1,kind:'generated',program,...options}});
      assert.equal(responses[0].type,'ready',responses[0].error);
      assert.deepEqual(responses[0].geometry,validateGeometry(direct.geometry()));
      assert.equal(responses[0].geometry.nodes.filter(node=>node.id.startsWith('f_')).length,compilerVersion===3?11:22);
    }
  }finally{if(previousSelf===undefined)delete globalThis.self;else globalThis.self=previousSelf;}
});
