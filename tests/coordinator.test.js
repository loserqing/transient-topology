import test from 'node:test';
import assert from 'node:assert/strict';
import { Coordinator } from '../server/coordinator.js';
import { compileProgram, makeProgram } from '../src/generation/index.js';
import { World } from '../src/world.js';
import {normalizeChat,assessChat,similarChat,dialoguePlan} from '../server/dialogue.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';
import { validateFacialFeatures } from '../shared/facial-features.js';

const contour = () => Array.from({ length: 32 }, (_, i) => ({ x: Math.cos(i / 32 * Math.PI * 2) * 0.6, y: Math.sin(i / 32 * Math.PI * 2) * 0.8 }));
const observation = () => ({ clientId: 'camera-1', face: contour(), measurements: { widthHeightRatio: 0.75, contourPoints: 32 }, image: 'data:image/jpeg;base64,AAAA', imageSource:'a-screen',imageWidth:720,imageHeight:405, capturedAt: 100000 });
const program = () => makeProgram(37, { family: 'branch' });
const harnessClocks = new WeakMap();
const stage = request => request.prompt.startsWith('暂态拓扑群聊续谈') ? 'idle'
  : request.prompt.includes('只解释以下') ? 'measure'
    : request.prompt.includes('选择一个design') ? 'director'
      : request.prompt.includes('生成一份完整受限结构程序') ? 'generate'
        : request.prompt.includes('从评审操作菜单选择一个action') ? 'review' : 'arrange';

function fakeStore(saved = {}) {
  return { saved: structuredClone(saved), saves: [], artifacts: [], checkpoints: [],
    async load() { return structuredClone(this.saved); },
    async save(value) { this.saved = structuredClone(value); this.saves.push(this.saved); },
    async artifact(value) { this.artifacts.push(structuredClone(value)); },
    async checkpoint(value) { this.checkpoints.push(structuredClone(value)); },
  };
}
function fakeLlm(overrides = {}) {
  return { active: null, calls: 0, last: null, history: [], unloads: 0,
    async chat(request) {
      assert.equal(this.active, null, '模型调用不能重叠');
      const marker = {};
      this.active = marker; this.calls++; this.history.push({ stage: stage(request), request });
      try {
        if (request.signal?.aborted) throw Error('fake aborted');
        const name = stage(request);
        const shape=request.schema?.properties;
        const generate=()=>{
          const entry=shape.operations.items.oneOf[0].properties;
          const operation=Object.fromEntries(Object.entries(entry).map(([key,value])=>[key,value.enum?.[0]??value.const??value.minimum]));
          return {version:1,family:shape.family.enum[0],variant:shape.variant.enum[0],count:shape.count.enum[0],tempo:shape.tempo.enum[0],openness:shape.openness.enum[0],ports:[0,4],operations:[operation]};
        };
        const answer = overrides[name] ? await overrides[name](request, this) : {
          idle: { message: 'IDLE_SHOULD_YIELD' }, measure: { message: '仅说明已有几何。' },
          director: name==='director'?{ design: shape.design.enum[0], message: '保留比例，给这组机构增加连接。' }:null, generate: name==='generate'?generate():null,
          review: { action: 'keep', message: '保留当前结构。' },
          arrange: { mode: 'independent', targets: [], message: '保留独立接入口。' },
        }[name];
        return { text: typeof answer === 'string' ? answer : JSON.stringify(answer) };
      } finally { if (this.active === marker) this.active = null; }
    },
    async unload() { this.unloads++; },
  };
}

// Two available sockets give the arranging role a real choice.
function twoSockets(){
  const world=new World();
  for(let i=0;i<2;i++)world.add('orbit',{portIds:['p0']});
  return world.snapshot();
}

async function harness(t, { mode = 'rehearsal', saved = {}, overrides = {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = { value: 100000 };
  const store = fakeStore({ ...saved, config: { mode, ...saved.config } });
  const llm = fakeLlm(overrides);
  const c = await new Coordinator({ store, llm, clock: () => now.value, demoDelay: 0 }).init();
  harnessClocks.set(c,now);
  await c.control('start');
  const renew = () => {
    c.heartbeat({ screen: 'a', clientId: 'camera-1' });
    c.heartbeat({ screen: 'c', clientId: 'canvas-1' });
  };
  renew();
  t.after(async () => {
    if (c.controller || c.pendingAdmission || c.idleController) {
      await c.control('cancel');
      await pump(t, () => !c.controller && !c.idleController, false);
    }
  });
  return { c, store, llm, now, renew };
}

// Advance only mocked timers. The real inference/ACK timeouts are never awaited.
async function pump(t, predicate, required = true) {
  for (let i = 0; i < 600; i++) {
    if (predicate()) return;
    t.mock.timers.tick(20);
    await Promise.resolve(); await Promise.resolve();
  }
  if (required) assert.ok(predicate(), '流程未到达预期状态');
}
async function waitAdmission(t, c) {
  await pump(t, () => !!c.pendingPreview || !!c.pendingAdmission || (!c.controller && !!c.error));
  if(c.pendingPreview)await presentPreview(t,c);
  await pump(t, () => !!c.pendingAdmission || (!c.controller && !!c.error));
  assert.ok(c.pendingAdmission, c.error || '没有等待C屏接入的作品');
  return c.pendingAdmission;
}
// Test harnesses that are about later C stages still supply a complete B
// presentation receipt; production has no offline/rehearsal bypass.
async function presentPreview(t,c,clientId=c.clients.b?.clientId||'chat-fixture'){
  const pending=structuredClone(c.pendingPreview),now=harnessClocks.get(c),hadB=!!c.clients.b;
  assert.ok(pending);assert.ok(now);
  c.heartbeat({screen:'b',clientId,visible:true});
  for(let elapsed=0;elapsed<pending.holdMs;elapsed+=250){
    now.value+=250;
    for(const [screen,entry]of Object.entries(c.clients))c.heartbeat({screen,...entry,visible:screen==='b'?true:entry.visible});
    t.mock.timers.tick(250);await Promise.resolve();await Promise.resolve();
  }
  c.previewPresented({...pending,clientId,visibleMs:pending.holdMs,frames:pending.minFrames});
  await pump(t,()=>!c.pendingPreview);
  if(!hadB)c.leave({screen:'b',clientId});
}
async function admit(c, pending = c.pendingAdmission) {
  const world = new World();
  const item = world.addArtifact(pending.artifact);
  await c.snapshot({ snapshot: world.snapshot(), clientId: 'canvas-1', worldEpoch: c.worldEpoch });
  return c.acknowledge({ token: pending.token, artifactId: pending.artifact.id, worldId: item.id, clientId: 'canvas-1' });
}
function recoveredPending() {
  const built = compileProgram(program(), { seed: 4, face: contour(), provenance: 'rehearsal' });
  return { token: 'recovered-token', createdAt: 50000, arrangement: { mode: 'independent', targets: [] },
    artifact: { id: 'work-000004', jobId: 'round-000004', title: '恢复测试', version: 1,
      program: built.program, seed: 4, face: contour(), inherited: [], source: built.source,
      ruleSource: built.ruleSource, provenance: 'rehearsal', observationSource: 'synthetic' } };
}

test('同时到达的采样只接受一个；忙碌阶段不可改设置，取消后进入冷却', async t => {
  const { c, now } = await harness(t);
  const results = await Promise.allSettled([c.accept(observation(), {synthetic:true}), c.accept(observation(), {synthetic:true})]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(c.serial, 1);
  await assert.rejects(c.setConfig({ cooldownSec: 3 }), /当前轮/);
  await c.control('cancel');
  await pump(t, () => !c.controller);
  assert.equal(c.job, null);
  assert.equal(c.pendingAdmission, null);
  assert.equal(c.phase, 'cooldown');
  assert.equal(c.cooldownUntil, now.value + c.config.cooldownSec * 1000);
  await assert.rejects(c.accept(observation(), {synthetic:true}), /尚未开放/);
  assert.equal(c.completed, 0);
});

test('首次采样状态保存失败时释放任务，不留下没有runRound的永久占用', async t => {
  const { c, store } = await harness(t);
  const originalSave = store.save.bind(store);
  let failOnce = true;
  store.save = async value => {
    if (failOnce) { failOnce = false; throw Error('fake disk full'); }
    return originalSave(value);
  };
  await assert.rejects(c.accept(observation(), {synthetic:true}), /fake disk full/);
  assert.equal(c.job, null);
  assert.equal(c.controller, null);
  assert.equal(c.pendingAdmission, null);
  await c.control('cancel');
  assert.equal(c.job, null);
});

test('同一毫秒每份状态都有递增版本，状态读取不占用聊天事件编号',async t=>{
  const {c}=await harness(t),seq=c.seq;
  const first=c.state(),second=c.state(),third=c.state();
  assert.equal(first.serverTime,second.serverTime);assert.equal(second.serverTime,third.serverTime);
  assert.equal(second.stateRevision,first.stateRevision+1);assert.equal(third.stateRevision,second.stateRevision+1);
  assert.equal(c.seq,seq);assert.equal(first.worldEpoch,third.worldEpoch);
  assert.equal(Object.hasOwn(c.persisted(),'stateRevision'),false,'进程序号不写进展览归档');
});

test('C身份、正确作品和已经保存的快照缺一不可；重复ACK不重复计数', async t => {
  const { c, store, now, renew } = await harness(t);
  await c.accept(observation(), {synthetic:true});
  const pending = await waitAdmission(t, c);
  const receipt = { token: pending.token, artifactId: pending.artifact.id, worldId: 'w001', clientId: 'canvas-1' };
  await assert.rejects(c.acknowledge({ ...receipt, clientId: 'impostor' }), /身份/);
  await assert.rejects(c.acknowledge({ ...receipt, token: 'wrong' }), /不一致/);
  await assert.rejects(c.acknowledge(receipt), /先保存/);
  await assert.rejects(c.snapshot({ snapshot: { items: [] }, clientId: 'impostor', worldEpoch: 0 }), /当前C屏/);
  const otherWorld = new World();
  otherWorld.addArtifact({ ...pending.artifact, id: 'different-artifact' });
  await c.snapshot({ snapshot: otherWorld.snapshot(), clientId: 'canvas-1', worldEpoch: 0 });
  await assert.rejects(c.acknowledge(receipt), /先保存/);
  assert.equal(c.completed, 0);
  await admit(c, pending);
  await pump(t, () => !c.controller);
  assert.deepEqual(await c.acknowledge(receipt), { ok: true, duplicate: true });
  assert.equal(c.completed, 1);
  assert.equal(store.saved.completed, 1);
  assert.equal(store.saved.pendingAdmission, null);
  assert.equal(c.phase, 'cooldown');
  assert.equal(c.images.size,0,'合成观测不创建截图');
  now.value = c.cooldownUntil; renew(); await c.tick();
  assert.equal(c.phase, 'waiting');
  assert.equal((await c.accept(observation(), {synthetic:true})).accepted, true, '同一轮廓冷却后仍可采集，不做身份去重');
});

test('排练的规则、预览与档案明确标来源，六个职责都有可见消息且不调用模型', async t => {
  const { c, store, llm } = await harness(t);
  await c.accept({ face: contour(), measurements: { source: 'synthetic' } }, { synthetic: true });
  const pending = await waitAdmission(t, c);
  assert.equal(llm.history.length, 0);
  assert.equal(pending.artifact.provenance, 'rehearsal');
  assert.equal(pending.artifact.observationSource, 'synthetic');
  assert.equal(store.artifacts.length, 1);
  assert.equal(store.artifacts[0].provenance, 'rehearsal');
  assert.equal(c.images.size, 0);
  const roles = new Set(c.messages.map(m => m.role));
  for (const id of ['capture', 'measure', 'director', 'generate', 'review', 'arrange']) assert.ok(roles.has(id));
  assert.ok(c.messages.some(m => m.kind === 'artwork' && m.provenance === 'rehearsal'));
  assert.ok(c.messages.some(m => m.language === 'json' && m.caption === '结构程序 · 完整'));
  assert.ok(pending.artifact.source.includes('export default class TransientTopologyWork'));
  assert.ok(c.messages.some(m => m.language === 'diff' && m.provenance === 'review-applied'));
  assert.equal(pending.artifact.review.programChanged,true);
  assert.equal(c.completed, 0, '尚无C回执时不宣告完成');
  assert.equal(c.events.some(e => e.type === 'admitted'), false);
});

test('B必须完整连续播放至少8秒与24帧，之后才能向C发布接入任务', async t => {
  const { c,now } = await harness(t);
  c.heartbeat({ screen: 'b', clientId: 'chat-1' });
  await c.accept(observation(), {synthetic:true});
  await pump(t, () => !!c.pendingPreview);
  const pending = structuredClone(c.pendingPreview);
  assert.equal(c.pendingAdmission, null);
  assert.equal(c.completed, 0);
  assert.equal(pending.holdMs,8000);assert.equal(pending.minFrames,24);
  assert.equal(pending.createdAt,now.value);assert.equal(pending.jobId,c.job.id);assert.equal(pending.worldEpoch,c.worldEpoch);
  assert.equal(pending.message.kind,'artwork');assert.equal(pending.message.artifactId,pending.artifactId);
  const receipt={...pending,clientId:'chat-1',visibleMs:8000,frames:24};
  assert.throws(() => c.previewPresented({ ...receipt, clientId: 'impostor' }), /身份/);
  for(const changed of [{token:'wrong'},{artifactId:'wrong-artifact'},{jobId:'old-round'},{worldEpoch:c.worldEpoch+1}]){
    assert.throws(()=>c.previewPresented({...receipt,...changed}),/回执已过期/);
  }
  assert.throws(()=>c.previewPresented(receipt),/播放时间不足/,'不能凭客户端自报8秒提前放行');
  now.value+=8000;c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  assert.throws(()=>c.previewPresented({clientId:'chat-1',artifactId:pending.artifactId,token:pending.token}),/回执已过期/,'旧版只报首帧的ACK不再有效');
  for(const visibleMs of [undefined,NaN,Infinity,0,7999,60001])assert.throws(()=>c.previewPresented({...receipt,visibleMs}),/播放时间不足/);
  for(const frames of [undefined,NaN,Infinity,0,23,24.5,10001])assert.throws(()=>c.previewPresented({...receipt,frames}),/绘制帧数不足/);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  assert.throws(()=>c.previewPresented(receipt),/可见身份/);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  assert.equal(c.pendingAdmission,null,'所有无效ACK之后C仍无接入任务');
  c.previewPresented(receipt);await pump(t,()=>!c.pendingPreview);
  await waitAdmission(t, c);
  assert.equal(c.pendingPreview, null);
  assert.equal(c.pendingAdmission.artifact.id, pending.artifactId);
  assert.throws(() => c.previewPresented(receipt), /回执已过期/);
});

test('B从未在线也必须等待小样；编排可提前准备，聊天裁剪后重连仍须播放才准接入',async t=>{
  const {c,llm}=await harness(t,{mode:'live'});
  c.world=twoSockets();
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!c.pendingPreview);
  const pending=structuredClone(c.pendingPreview);
  assert.equal(c.screens().b,undefined);assert.equal(c.pendingAdmission,null);
  await pump(t,()=>llm.history.some(call=>call.stage==='arrange'));
  assert.equal(c.pendingAdmission,null,'编排已开始也不得越过B播放门槛');
  for(let i=0;i<20;i++)c.message('director',`临时测试消息${i}`,{provenance:'test'});
  assert.equal(c.messages.some(message=>message.id===pending.message.id),false);
  assert.deepEqual(c.state().pendingPreview.message,pending.message);
  await presentPreview(t,c);await waitAdmission(t,c);
  assert.equal(c.pendingAdmission.artifact.id,pending.artifactId);
  assert.equal(llm.history.filter(call=>call.stage==='arrange').length,1);
});

test('等待B小样回执时取消，不把迟到回执转成C接入', async t => {
  const { c } = await harness(t);
  c.heartbeat({ screen: 'b', clientId: 'chat-1' });
  await c.accept(observation(), {synthetic:true});
  await pump(t, () => !!c.pendingPreview);
  const pending = structuredClone(c.pendingPreview);
  await c.control('cancel');
  await pump(t, () => !c.controller);
  assert.equal(c.pendingPreview, null);
  assert.equal(c.pendingAdmission, null);
  assert.equal(c.completed, 0);
  assert.equal(c.phase, 'cooldown');
  assert.throws(() => c.previewPresented({ ...pending, clientId: 'chat-1' }), /回执已过期/);
});

test('B隐藏的墙钟时间不消耗60秒可见队列预算，可见时间累计用尽后仍会失败',async t=>{
  const {c,now}=await harness(t),controller=new AbortController();
  t.after(()=>controller.abort());
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  let result=null;
  const waiting=c.awaitPreview({id:'visible-budget'},controller.signal).then(()=>{result='shown';},error=>{result=error.message;});
  const advance=async(ms,visible)=>{
    for(let elapsed=0;elapsed<ms;elapsed+=250){
      now.value+=250;c.heartbeat({screen:'b',clientId:'chat-1',visible});
      t.mock.timers.tick(250);await Promise.resolve();await Promise.resolve();
    }
  };
  await advance(20000,true);
  await advance(90000,false);
  assert.equal(result,null,'隐藏90秒仍保留本轮预览');
  assert.equal(c.pendingPreview.artifactId,'visible-budget');
  await advance(39000,true);
  assert.equal(result,null,'只累计了不足60秒的可见时间');
  await advance(2000,true);await waiting;
  assert.match(result,/B屏未能确认/);
  assert.equal(c.pendingPreview,null);assert.equal(c.previewWaiter,null);
});

test('隐藏B不能确认小样，离线等待也不消耗预算；恢复显示后清理定时器',async t=>{
  const {c,now}=await harness(t),controller=new AbortController();
  t.after(()=>controller.abort());
  let clockReads=0;c.clock=()=>{clockReads++;return now.value;};
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  let resolved=false;
  const waiting=c.awaitPreview({id:'restored-preview'},controller.signal).then(()=>{resolved=true;});
  const pending=structuredClone(c.pendingPreview);
  assert.throws(()=>c.previewPresented({...pending,clientId:'chat-1'}),/可见身份/);
  c.leave({screen:'b',clientId:'chat-1'});
  for(let elapsed=0;elapsed<65000;elapsed+=250){now.value+=250;t.mock.timers.tick(250);await Promise.resolve();await Promise.resolve();}
  assert.equal(resolved,false);assert.equal(c.pendingPreview.token,pending.token);
  c.heartbeat({screen:'b',clientId:'chat-2',visible:true});
  await presentPreview(t,c,'chat-2');await waiting;
  assert.equal(resolved,true);assert.equal(c.pendingPreview,null);assert.equal(c.previewWaiter,null);
  const readsAfterReceipt=clockReads;
  now.value+=120000;t.mock.timers.tick(120000);await Promise.resolve();await Promise.resolve();
  assert.equal(clockReads,readsAfterReceipt,'收到显示回执后没有遗留轮询计时器');
});

test('可见预算暂停不延长整轮信号上限，隐藏时收到取消也立即清理',async t=>{
  const {c,now}=await harness(t),controller=new AbortController();
  let clockReads=0;c.clock=()=>{clockReads++;return now.value;};
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  const waiting=c.awaitPreview({id:'bounded-round'},controller.signal);
  const rejected=assert.rejects(waiting,/取消/);
  controller.abort(new Error('整轮等待上限'));await rejected;
  assert.equal(c.pendingPreview,null);assert.equal(c.previewWaiter,null);
  const readsAfterCancel=clockReads;
  now.value+=120000;t.mock.timers.tick(120000);await Promise.resolve();await Promise.resolve();
  assert.equal(clockReads,readsAfterCancel,'整轮取消后没有遗留轮询计时器');
});

test('真实采样截图必须由可见B完整展示后确认，16条裁剪不丢待显示图，随后仍需小样与C回执',async t=>{
  let measuredAfterTransition=false;
  const {c,llm,now,store}=await harness(t,{mode:'live',overrides:{director:request=>{
    assert.equal(c.pendingCapture,null,'先完成真实截图展示，再转入构形');
    const [data,transition]=c.messages.slice(-2);
    assert.equal(data.kind,'data');assert.equal(data.encoding.points.length,32);
    assert.equal(transition.role,'director');assert.equal(transition.provenance,'author-policy');
    assert.match(transition.text,/我用这帧数据做一版拓扑/);
    measuredAfterTransition=true;return {design:request.schema.properties.design.enum[0],message:'按轮廓比例安排机构。'};
  }}});
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  await c.accept(observation());await pump(t,()=>!!c.pendingCapture);
  const pending=structuredClone(c.state().pendingCapture);
  assert.equal(pending.jobId,'round-000001');assert.equal(pending.captureId,pending.jobId);
  assert.equal(pending.message.kind,'image');assert.equal(pending.message.provenance,'a-screen');
  assert.equal(pending.message.src,'/api/images/round-000001');
  assert.deepEqual(c.job.face,observation().face,'当前任务立即提供本轮几何标记');
  assert.deepEqual(pending.message.encoding,{type:'normalized-contour-32',points:observation().face},'截图携带自身的轮廓，重连时不借用新任务数据');
  assert.equal(llm.history.length,0,'图片确认前不调用任何创作模型');
  for(let i=0;i<20;i++)c.message('director',`临时测试消息${i}`,{provenance:'test'});
  assert.equal(c.messages.length,16);assert.equal(c.messages.some(m=>m.id===pending.message.id),false);
  assert.deepEqual(c.state().pendingCapture.message,pending.message,'截图独立于聊天16条窗口保存');
  const receipt={jobId:pending.jobId,captureId:pending.captureId,token:pending.token,clientId:'chat-1',visibleMs:pending.holdMs};
  assert.throws(()=>c.capturePresented({...receipt,clientId:'other'}),/身份/);
  assert.throws(()=>c.capturePresented({...receipt,token:'wrong'}),/回执/);
  assert.throws(()=>c.capturePresented({...receipt,jobId:'old-round'}),/回执/);
  assert.throws(()=>c.capturePresented({...receipt,captureId:'old-image'}),/回执/);
  assert.throws(()=>c.capturePresented(receipt),/时间不足/);
  now.value+=pending.holdMs;
  for(const visibleMs of [NaN,Infinity,0,2199,60001])assert.throws(()=>c.capturePresented({...receipt,visibleMs}),/时间不足/);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  assert.throws(()=>c.capturePresented(receipt),/可见身份/);
  c.heartbeat({screen:'b',clientId:'chat-2',visible:true});
  assert.throws(()=>c.capturePresented(receipt),/身份/);
  c.capturePresented({...receipt,clientId:'chat-2'});
  await pump(t,()=>!!c.pendingPreview);
  assert.equal(c.pendingCapture,null);assert.equal(c.pendingAdmission,null);
  const measurements=c.messages.find(m=>m.kind==='data');
  assert.deepEqual(measurements.encoding.points,observation().face,'A的真实几何数据仍完整进入B消息');
  assert.equal(measurements.encoding.type,'normalized-contour-32');
  const formationMessages=c.messages.filter(m=>m.provenance==='formation-logic');
  assert.equal(formationMessages.length,1,'用一句实际映射依据取代连续教学段落');
  assert.match(formationMessages[0].text,/比例用于骨架缩放.*轮廓点再偏移节点/);
  const codeMessage=c.messages.find(m=>m.kind==='code'&&m.language==='json');
  assert.deepEqual(JSON.parse(codeMessage.text),store.artifacts[0].program,'完整规则代码保留');
  assert.equal(codeMessage.hostSource,store.artifacts[0].source.slice(store.artifacts[0].source.indexOf('export default class ')),'宿主类节选来自同一份真实编译源码');
  assert.equal(codeMessage.observationSource,'camera');
  assert.equal(measuredAfterTransition,true,'首次模型推理前已出现从观测到生成的过渡');
  assert.ok(llm.history.some(h=>h.stage==='generate'));
  assert.throws(()=>c.capturePresented({...receipt,clientId:'chat-2'}),/回执已过期/);
  await presentPreview(t,c,'chat-2');
  await waitAdmission(t,c);await admit(c);await pump(t,()=>!c.controller);
  assert.equal(c.completed,1);assert.equal(store.saved.pendingCapture,undefined);
  assert.equal(c.job,null,'完成后释放任务内的面部数据');
  assert.equal(store.artifacts[0].image,undefined,'截图不进入永久作品档案');
  assert.equal(store.artifacts[0].formation.observation.points,32);
  assert.equal(c.images.has(pending.captureId),true,'本地短期图片仍可显示');
  now.value+=120001;await c.tick();assert.equal(c.images.size,0,'原有两分钟TTL不因确认而延长');
});

test('旧版原始相机照片被拒绝，A视觉截屏带尺寸进入聊天',async t=>{
  const {c}=await harness(t);
  c.heartbeat({screen:'b',clientId:'chat-1'});
  await assert.rejects(c.accept({...observation(),imageSource:'camera'}),/只接收A观察屏/);
  await assert.rejects(c.accept({...observation(),imageWidth:721}),/只接收A观察屏/);
  assert.equal(c.serial,0);assert.equal(c.images.size,0);
  await c.accept(observation());await pump(t,()=>!!c.pendingCapture);
  assert.equal(c.pendingCapture.message.provenance,'a-screen');
  assert.equal(c.pendingCapture.message.width,720);assert.equal(c.pendingCapture.message.height,405);
});

test('停止后启动等待旧轮清理，清空会话并阻止旧图回流；重复启动不清场',async t=>{
  const {c,store,llm}=await harness(t,{mode:'live'});
  c.serial=20;c.completed=3;c.world=new World().snapshot();
  c.heartbeat({screen:'b',clientId:'chat-1'});
  await c.accept(observation());await pump(t,()=>!!c.pendingCapture);
  const old=c.pendingCapture;
  await c.control('stop-system');
  const restart=c.control('start-system');await pump(t,()=>!c.controller);await restart;
  assert.equal(c.serial,21);assert.equal(c.completed,0);assert.equal(c.world,null);assert.equal(c.worldEpoch,1);
  assert.equal(c.messages.length,0);assert.equal(c.images.size,0);assert.equal(c.pendingCapture,null);
  assert.equal(c.job,null);assert.equal(c.phase,'waiting');assert.equal(llm.history.length,0);
  assert.throws(()=>c.capturePresented({...old,clientId:'chat-1',visibleMs:2200}),/回执/);
  await assert.rejects(c.snapshot({snapshot:new World().snapshot(),clientId:'canvas-1',worldEpoch:0}),/版本/);
  c.completed=1;c.world=new World().snapshot();const current=c.world;
  await c.control('start-system');assert.equal(c.world,current);assert.equal(c.completed,1);assert.equal(c.worldEpoch,1);
  assert.equal(store.checkpoints.length,1);
});

test('截图等待阶段取消立即撤销token；重启不恢复截图或继续旧采样',async t=>{
  const {c,now,store,llm}=await harness(t,{mode:'live'});
  c.heartbeat({screen:'b',clientId:'chat-1'});
  await c.accept(observation());await pump(t,()=>!!c.pendingCapture);
  const pending=structuredClone(c.pendingCapture);
  await c.control('cancel');assert.equal(c.pendingCapture,null);
  await pump(t,()=>!c.controller);now.value+=pending.holdMs;
  assert.throws(()=>c.capturePresented({...pending,clientId:'chat-1',visibleMs:pending.holdMs}),/回执已过期/);
  assert.equal(llm.history.length,0);assert.equal(c.completed,0);assert.equal(c.pendingAdmission,null);
  const restored=await new Coordinator({store:fakeStore(store.saved),llm:fakeLlm(),clock:()=>now.value,demoDelay:0}).init();
  assert.equal(restored.pendingCapture,null);assert.equal(restored.job,null);assert.equal(restored.images.size,0);
});

for(const screen of ['b','c'])for(const unavailable of ['missing','hidden','expired']){
  test(`真实采样在${screen.toUpperCase()}屏${unavailable}时不分配轮次，显示恢复后才受理`,async t=>{
    const {c,llm,now,store,renew}=await harness(t,{mode:'live'});
    c.heartbeat({screen:'b',clientId:'chat-1'});
    const clientId=screen==='b'?'chat-1':'canvas-1',other=screen==='b'?'c':'b';
    if(unavailable==='missing')c.leave({screen,clientId});
    else if(unavailable==='hidden')c.heartbeat({screen,clientId,visible:false});
    else{
      now.value+=12001;
      c.heartbeat({screen:'a',clientId:'camera-1'});
      c.heartbeat({screen:other,clientId:other==='b'?'chat-1':'canvas-1'});
    }
    const saves=store.saves.length;
    await assert.rejects(c.accept(observation()),new RegExp(`${screen.toUpperCase()}屏`));
    assert.equal(c.serial,0);assert.equal(c.job,null);assert.equal(c.controller,null);
    assert.equal(c.pendingCapture,null);assert.equal(c.images.size,0);assert.equal(store.saves.length,saves);
    assert.equal(llm.calls,0);assert.equal(c.events.some(event=>event.type==='round-failed'),false);
    renew();c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
    assert.equal((await c.accept(observation())).accepted,true);await pump(t,()=>!!c.pendingCapture);
    assert.equal(c.serial,1);assert.equal(c.job.source,'camera');
    c.heartbeat({screen,clientId,visible:false});
    assert.equal(c.controller.signal.aborted,false,'受理后隐藏依然由原显示确认等待处理');
    assert.ok(c.pendingCapture);assert.equal(llm.calls,0);
  });
}

for(const failure of ['leave','heartbeat-expired','timeout']){
  test(`截图${failure}明确终止本轮，不静默进入模型生成`,async t=>{
    const {c,llm,now,store}=await harness(t,{mode:'live'});
    c.heartbeat({screen:'b',clientId:'chat-1'});
    await c.accept(observation());
    await pump(t,()=>!!c.pendingCapture);
    if(failure==='leave')c.leave({screen:'b',clientId:'chat-1'});
    if(failure==='heartbeat-expired'){now.value+=12001;await c.tick();}
    if(failure==='timeout')t.mock.timers.tick(45001);
    await pump(t,()=>!c.controller);
    assert.match(c.error,/B屏/);assert.equal(c.pendingCapture,null);assert.equal(c.pendingAdmission,null);
    assert.equal(llm.history.length,0);assert.equal(store.artifacts.length,0);assert.equal(c.completed,0);
    assert.ok(c.events.some(e=>e.type==='round-failed'));
  });
}

test('恢复未完成接入后，取消仍执行冷却，禁止立即采集', async t => {
  const { c, now } = await harness(t, { saved: { pendingAdmission: recoveredPending(), serial: 4, running: true } });
  assert.equal(c.job.recovered, true);
  assert.equal(c.controller, null);
  await c.control('cancel');
  assert.equal(c.job, null);
  assert.equal(c.pendingAdmission, null);
  assert.equal(c.cooldownUntil, now.value + c.config.cooldownSec * 1000);
  assert.equal(c.phase, 'cooldown');
  await assert.rejects(c.accept(observation(), {synthetic:true}), /尚未开放/);
});

test('C保存候选快照后离线，取消将正常或恢复任务中的未ACK作品持久化为消解，旧ACK不算成功', async t => {
  const active = await harness(t);
  await active.c.accept(observation(), {synthetic:true});
  await waitAdmission(t, active.c);

  const pending = recoveredPending();
  const recoveredWorld = new World();
  recoveredWorld.addArtifact(pending.artifact);
  const recoveredStore = fakeStore({ config: { mode: 'rehearsal' }, running: true, serial: 4,
    pendingAdmission: pending, latestArtifact: pending.artifact, world: recoveredWorld.snapshot() });
  const recovered = await new Coordinator({ store: recoveredStore, llm: fakeLlm(),
    clock: () => active.now.value, demoDelay: 0 }).init();
  recovered.heartbeat({ screen: 'c', clientId: 'canvas-1' });
  assert.equal(recovered.controller, null);
  assert.equal(recovered.job.recovered, true);

  for (const { c, store } of [active, { c: recovered, store: recoveredStore }]) {
    const candidate = c.pendingAdmission;
    const world = new World();
    const item = world.addArtifact(candidate.artifact);
    await c.snapshot({ snapshot: world.snapshot(), clientId: 'canvas-1', worldEpoch: c.worldEpoch });
    assert.equal(store.saved.world.items.find(x => x.artifactId === candidate.artifact.id).phase, 'birth');
    c.leave({ screen: 'c', clientId: 'canvas-1' });
    assert.equal(c.screens().c, undefined);
    await c.control('cancel');
    await pump(t, () => !c.controller);
    if (c.roundPromise) await c.roundPromise;
    assert.equal(c.pendingAdmission, null);
    assert.equal(c.completed, 0);
    assert.equal(c.world.items.find(x => x.artifactId === candidate.artifact.id).phase, 'dissolving');
    assert.equal(store.saved.world.items.find(x => x.artifactId === candidate.artifact.id).phase, 'dissolving');
    assert.equal(store.saved.pendingAdmission, null);

    const oldReceipt = { token: candidate.token, artifactId: candidate.artifact.id, worldId: item.id, clientId: 'canvas-reconnected' };
    c.heartbeat({ screen: 'c', clientId: oldReceipt.clientId });
    await assert.rejects(c.acknowledge(oldReceipt), /没有等待接入/);
    assert.equal(c.completed, 0);

    const restarted = await new Coordinator({ store, llm: fakeLlm(), clock: () => active.now.value, demoDelay: 0 }).init();
    const restoredWorld = new World(restarted.world);
    assert.equal(restoredWorld.getByArtifact(candidate.artifact.id).phase, 'dissolving');
    for (let i = 0; i < 150; i++) restoredWorld.step(0.05);
    assert.equal(restoredWorld.getByArtifact(candidate.artifact.id).phase, 'archived');
    restarted.heartbeat({ screen: 'c', clientId: oldReceipt.clientId });
    await assert.rejects(restarted.acknowledge(oldReceipt), /没有等待接入/);
    assert.equal(restarted.completed, 0);
  }
});

test('恢复未完成接入后，C拒绝显示也执行冷却并保留真实错误', async t => {
  const { c, now } = await harness(t, { saved: { pendingAdmission: recoveredPending(), serial: 4, running: true } });
  c.reject({ token: 'recovered-token', artifactId: 'work-000004', clientId: 'canvas-1', error: '绘图校验失败' });
  assert.equal(c.completed, 0);
  assert.match(c.error, /绘图校验失败/);
  assert.equal(c.cooldownUntil, now.value + c.config.cooldownSec * 1000);
  assert.equal(c.phase, 'cooldown');
  await assert.rejects(c.accept(observation(), {synthetic:true}), /尚未开放/);
});

test('恢复接入可凭当前C身份和快照完成，重启不要求重做一次生成', async t => {
  const { c, store, llm } = await harness(t, { saved: { pendingAdmission: recoveredPending(), serial: 4, completed: 3, running: true } });
  await admit(c);
  assert.equal(c.completed, 4);
  assert.equal(c.job, null);
  assert.equal(c.phase, 'cooldown');
  assert.equal(store.artifacts.length, 0);
  assert.equal(llm.history.length, 0);
});

test('正确artifactId不足以确认同一作品：版本、种子、程序、轮廓与继承都须一致', async t => {
  const { c } = await harness(t, { saved: { pendingAdmission: recoveredPending(), serial: 4, running: true } });
  const pending = c.pendingAdmission;
  const original = pending.artifact;
  const variants = [
    { label: 'version', patch: { version: 2 } },
    { label: 'seed', patch: { seed: original.seed + 1 } },
    { label: 'program', patch: { program: { ...original.program, tempo: 0.29 } } },
    { label: 'face', patch: { face: original.face.map(p => ({ x: p.x * 0.8, y: p.y })) } },
    { label: 'inherited', patch: { inherited: [{ x: 0.1, y: 0.2, r: 0.03, tone: 1, shape: 'circle' }] } },
  ];
  for (const { label, patch } of variants) {
    const world = new World();
    const item = world.addArtifact({ ...original, ...patch });
    await c.snapshot({ snapshot: world.snapshot(), clientId: 'canvas-1', worldEpoch: c.worldEpoch });
    await assert.rejects(c.acknowledge({ token: pending.token, artifactId: original.id,
      worldId: item.id, clientId: 'canvas-1' }), undefined, `${label}不一致应拒绝`);
    assert.equal(c.completed, 0);
    assert.equal(c.pendingAdmission.artifact.id, original.id);
  }
  await admit(c, pending);
  assert.equal(c.completed, 1);
  assert.equal(c.pendingAdmission, null);
});

test('新建展场增加epoch并拒绝旧快照；接入中的展场不能重置', async t => {
  const { c, store } = await harness(t);
  await c.snapshot({ snapshot: new World().snapshot(), clientId: 'canvas-1', worldEpoch: 0 });
  await c.control('reset-world');
  assert.equal(c.worldEpoch, 1);
  assert.equal(c.world, null);
  assert.equal(store.checkpoints.length, 1);
  await assert.rejects(c.snapshot({ snapshot: { items: [{ id: 'stale' }] }, clientId: 'canvas-1', worldEpoch: 0 }), /版本已变化/);
  assert.equal(c.world, null);
  await c.control('start');
  await c.accept(observation(), {synthetic:true});
  await assert.rejects(c.control('reset-world'), /当前轮/);
});

test('非空继承ACK按规范化结构值比较：对象键顺序和JSON省略默认值不会阻断接入',async t=>{
  const pending=recoveredPending();
  pending.artifact.inherited=[{id:'fragment-1',from:'w020',x:.12,y:-.08,r:undefined,tone:undefined,shape:undefined}];
  const {c}=await harness(t,{saved:{pendingAdmission:JSON.parse(JSON.stringify(pending)),serial:4,running:true}});
  const world=new World();const item=world.addArtifact(c.pendingAdmission.artifact);
  assert.deepEqual(item.inherited[0],{x:.12,y:-.08,r:.03,tone:1,shape:'circle',id:'fragment-1',from:'w020'});
  assert.notEqual(JSON.stringify(item.inherited),JSON.stringify(c.pendingAdmission.artifact.inherited));
  await c.snapshot({snapshot:JSON.parse(JSON.stringify(world.snapshot())),clientId:'canvas-1',worldEpoch:c.worldEpoch});
  await c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'});
  assert.equal(c.completed,1);assert.equal(c.pendingAdmission,null);
});

test('非空继承的坐标或来源被改动，以及seed改动，仍然拒绝ACK',async t=>{
  const pending=recoveredPending();
  pending.artifact.inherited=[{id:'fragment-1',from:'w020',x:.12,y:-.08,r:.03,tone:1,shape:'circle'}];
  const {c}=await harness(t,{saved:{pendingAdmission:pending,serial:4,running:true}});
  const world=new World();const item=world.addArtifact(pending.artifact);
  const baseline=world.snapshot();
  const receipt={token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'};
  for(const change of [value=>{value.items[0].inherited[0].x+=.01;},value=>{value.items[0].inherited[0].from='w021';},value=>{value.items[0].seed++;}]){
    const altered=structuredClone(baseline);change(altered);
    await c.snapshot({snapshot:altered,clientId:'canvas-1',worldEpoch:c.worldEpoch});
    await assert.rejects(c.acknowledge(receipt),/与本轮作品不一致/);
    assert.equal(c.completed,0);assert.ok(c.pendingAdmission);
  }
  await c.snapshot({snapshot:baseline,clientId:'canvas-1',worldEpoch:c.worldEpoch});
  await c.acknowledge(receipt);assert.equal(c.completed,1);
});

test('C心跳过期后旧客户端不能快照或ACK，新客户端可接管', async t => {
  const { c, now } = await harness(t, { saved: { pendingAdmission: recoveredPending(), running: true } });
  now.value += 12001;
  await assert.rejects(c.snapshot({ snapshot: { items: [] }, clientId: 'canvas-1', worldEpoch: 0 }), /当前C屏/);
  await assert.rejects(c.acknowledge({ token: 'recovered-token', artifactId: 'work-000004', worldId: 'x', clientId: 'canvas-1' }), /身份/);
  assert.equal(c.heartbeat({ screen: 'c', clientId: 'canvas-2' }).leader, true);
  assert.equal(c.heartbeat({ screen: 'c', clientId: 'canvas-1' }).leader, false);
});

test('模型两次规则失败后明确结束，不产出排练替代品或接入成功消息', async t => {
  const { c, llm, store } = await harness(t, { mode: 'live', overrides: { generate: () => ({ version: 1, family: 'branch', variant: 'tree', count: 999, operations: [] }) } });
  await c.accept(observation(), {synthetic:true});
  await pump(t, () => !c.controller);
  assert.equal(llm.history.filter(h => h.stage === 'generate').length, 2);
  assert.equal(store.artifacts.length, 0);
  assert.equal(c.latestArtifact, null);
  assert.equal(c.pendingAdmission, null);
  assert.equal(c.completed, 0);
  assert.match(c.error, /count/);
  assert.equal(c.messages.filter(m => m.provenance === 'validator').length, 2);
  assert.equal(c.messages.some(m => m.kind === 'artwork'), false);
  assert.equal(c.events.some(e => e.type === 'admitted'), false);
  assert.ok(c.events.some(e => e.type === 'round-failed'));
});

test('非法评审决定记录为缺席，保留已通过硬检查的作品且不冒称accept', async t => {
  const { c, store } = await harness(t, { mode: 'live', overrides: { review: () => ({ action: 'maybe', message: '尚不确定。' }) } });
  await c.accept(observation(), {synthetic:true});
  const pending=await waitAdmission(t,c);
  assert.equal(pending.artifact.review.decision,'unavailable');
  assert.equal(pending.artifact.review.provenance,'system');
  assert.match(pending.artifact.review.error,/action/);
  assert.equal(store.artifacts.length, 1);
  assert.equal(c.completed, 0);
  assert.equal(c.error,null);
});

test('非法编排模式由明确宿主规则接手，仍然等待真实C回执', async t => {
  const { c } = await harness(t, { mode: 'live', overrides: { arrange: () => ({ mode: 'teleport', targets: [], message: '不能假定这一模式存在。' }) } });
  c.world=twoSockets();
  await c.accept(observation(), {synthetic:true});
  const pending=await waitAdmission(t,c);
  assert.equal(pending.arrangement.mode,'cluster');
  assert.deepEqual(pending.arrangement.targets,['w001']);
  assert.equal(pending.arrangement.provenance,'system');
  assert.match(pending.arrangement.error,/mode/);
  assert.ok(c.messages.some(m=>m.role==='arrange'&&m.provenance==='validated-proposal'&&m.decisionProvenance==='system'&&/编排规则接手/.test(m.displayText)),'合并后的可见建议仍明确标记本地规则接手');
  assert.equal(c.completed, 0);
  assert.equal(c.events.some(e=>e.type==='admitted'),false);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.equal(c.completed,1);
});

for(const [label,review]of [['空评语',()=>({action:'keep',message:''})],['评审超时',()=>{throw Error('review request timed out');}]]){
  test(`${label}不会作废已通过结构检查的9B程序`,async t=>{
    const {c,llm,store}=await harness(t,{mode:'live',overrides:{review}});
    await c.accept(observation(), {synthetic:true});
    const pending=await waitAdmission(t,c);
    assert.equal(pending.artifact.provenance,'model');
    assert.equal(pending.artifact.review.decision,'unavailable');
    assert.equal(pending.artifact.review.provenance,'system');
    assert.ok(pending.artifact.review.error);
    assert.equal(store.artifacts[0].review.decision,'unavailable');
    assert.equal(llm.history.filter(h=>h.stage==='generate').length,1);
    assert.equal(llm.history.filter(h=>h.stage==='review').length,1);
    assert.ok(c.messages.some(m=>m.role==='review'&&m.provenance==='system'&&/本次评审未给出有效意见/.test(m.text)));
    assert.equal(c.completed,0);
    await admit(c,pending);await pump(t,()=>!c.controller);
    assert.equal(c.completed,1);assert.equal(c.error,null);
  });
}

for(const phase of ['review','arrange']){
  test(`${phase}咨询期间取消仍中止本轮，不用宿主建议绕过取消`,async t=>{
    let started=false;
    const {c}=await harness(t,{mode:'live',overrides:{[phase]:request=>new Promise((resolve,reject)=>{
      started=true;request.signal.addEventListener('abort',()=>reject(Error('request canceled')),{once:true});
    })}});
    if(phase==='arrange')c.world=twoSockets();
    await c.accept(observation(), {synthetic:true});
    if(phase==='arrange'){await pump(t,()=>!!c.pendingPreview);await presentPreview(t,c);}
    await pump(t,()=>started);
    await c.control('cancel');await pump(t,()=>!c.controller);
    assert.equal(c.pendingAdmission,null);assert.equal(c.completed,0);
    assert.equal(c.events.some(e=>e.type==='admitted'),false);
    assert.equal(c.messages.some(m=>/本次评审未给出有效意见|编排规则接手/.test(m.text)),false);
    assert.match(c.error,/取消/);
  });
}

test('编排返回时目标已消解，改用无陈旧引用的宿主候选',async t=>{
  const {c}=await harness(t,{mode:'live',overrides:{arrange:()=>{
    const moved=new World(c.world);moved.retire('w001');c.world=moved.snapshot();
    return {mode:'cluster',targets:['w001'],message:'建议接到已有结构。'};
  }}});
  c.world=twoSockets();
  await c.accept(observation(), {synthetic:true});const pending=await waitAdmission(t,c);
  assert.equal(pending.arrangement.provenance,'system');
  assert.deepEqual(pending.arrangement.targets,['w002']);
  assert.match(pending.arrangement.error,/失效/);
  assert.equal(c.completed,0);
});

test('有脸或无效观测不反复打断闲聊，真正受理后立即抢占且模型调用保持串行', async t => {
  let idleStarted = false, idleAborted = false;
  const { c, llm } = await harness(t, { mode: 'live', overrides: {
    idle: request => new Promise((resolve, reject) => {
      idleStarted = true;
      request.signal.addEventListener('abort', () => { idleAborted = true; reject(Error('idle preempted')); }, { once: true });
    }),
  } });
  c.heartbeat({ screen: 'b', clientId: 'chat-1' });
  const idlePromise = c.tick();
  await pump(t, () => idleStarted);
  assert.equal(c.phase, 'idle');
  for(const present of [true,false,null,true])c.presence({ clientId: 'camera-1', present });
  assert.equal(idleAborted, false);
  await assert.rejects(c.accept({ ...observation(), face: [] }), /32个/);
  assert.equal(idleAborted, false);
  await c.accept(observation(), {synthetic:true});
  assert.equal(idleAborted, true);
  await pump(t, () => !!c.pendingPreview);
  await presentPreview(t,c,'chat-1');
  await waitAdmission(t, c);
  await idlePromise;
  assert.equal(c.messages.some(m => m.text === 'IDLE_SHOULD_YIELD'), false);
  assert.equal(llm.history[0].stage, 'idle');
  assert.ok(llm.history.some(h => h.stage === 'generate'));
  assert.equal(c.phase, 'admitting');
});

test('仅B在线且采样暂停也立即开场，三句一轮并跨轮覆盖六角色回应前文', async t => {
  const { c, llm, now } = await harness(t, { mode: 'live', overrides: {
    idle: (request, model) => ({ message: ['截图展示先留足两秒，再往下说。','轮廓比例只是这一帧的输入。','我先检查显示回执，生成放在后面。','建议用一条跨接改变内部关系。','端点编号需要落在实际节点范围内。','我保留这项小改动，先看它独立运动。','接入前要核对邻居是否仍然有效。','我倾向于逐渐增加连接的牵引。','完成要等到大画布实际显示。'][model.history.filter(h=>h.stage==='idle').length-1] }),
  } });
  await c.control('pause');
  c.leave({ screen: 'a', clientId: 'camera-1' });
  c.leave({ screen: 'c', clientId: 'canvas-1' });
  c.heartbeat({ screen: 'b', clientId: 'chat-1' });
  assert.equal(c.running, false);
  assert.equal(c.messages.length, 1);
  assert.equal(c.messages[0].provenance, 'system-opening');
  assert.match(c.messages[0].caption, /非模型/);
  assert.equal(llm.history.length, 0, '开场不能冒称调用模型');
  const exchange=c.tick();
  await pump(t,()=>!c.idleController);await exchange;
  let replies=c.messages.filter(m=>m.provenance==='model-dialogue');
  assert.equal(replies.length, 3);
  assert.equal(new Set(replies.map(m=>m.role)).size, 3);
  assert.match(llm.history[1].request.prompt, /截图展示先留足两秒/);
  assert.ok(llm.history.every(h=>h.request.tokens<=100&&h.request.timeoutSec<=12));
  assert.ok(llm.history.every(h=>h.request.compute==='shared'&&/工作群里交流/.test(h.request.system)),
    '闲聊三角色共用4B聊天配置，生成角色也不能切换到结构推理配置');
  assert.ok(replies.every(m=>m.jobId===null));
  assert.equal(c.nextIdleAt,now.value+30000);
  await c.tick();assert.equal(llm.history.length,3,'轮间不重复占用模型');
  now.value=c.nextIdleAt-1;c.heartbeat({screen:'b',clientId:'chat-1'});
  await c.tick();assert.equal(llm.history.length,3,'距上一组结束未满30秒不提前请求');
  now.value=c.nextIdleAt;c.heartbeat({screen:'b',clientId:'chat-1'});
  const second=c.tick();await pump(t,()=>!c.idleController);await second;
  replies=c.messages.filter(m=>m.provenance==='model-dialogue');
  assert.equal(replies.length,6);
  assert.equal(replies.filter(m=>m.role==='director').length,2);
  now.value=c.nextIdleAt;c.heartbeat({screen:'b',clientId:'chat-1'});
  const third=c.tick();await pump(t,()=>!c.idleController);await third;
  replies=c.messages.filter(m=>m.provenance==='model-dialogue');
  assert.equal(replies.length,9);
  assert.equal(new Set(replies.map(m=>m.role)).size,6);
  assert.equal(replies.filter(m=>m.role==='director').length,3);
  assert.equal(c.completed,0);
  assert.equal(c.serial,0);
  const generationRoleChat=llm.history.find(call=>call.request.system.includes('的生成角色'));
  assert.ok(generationRoleChat);assert.equal(generationRoleChat.request.compute,'shared');
  assert.doesNotMatch(generationRoleChat.request.system,/只引用提供的节点编号/);
});

for(const resume of ['absent','unknown','expired']){
  test(`新鲜有人状态不启动闲聊，${resume}后可恢复且不改采样节奏`,async t=>{
    const {c,llm,now}=await harness(t,{mode:'live'});
    c.heartbeat({screen:'b',clientId:'chat-1'});
    c.presence({clientId:'camera-1',present:true});await c.tick();
    assert.equal(llm.calls,0);assert.equal(c.idleController,null);
    assert.equal(c.cooldownUntil,0);assert.equal(c.nextIdleAt,0);
    if(resume==='expired'){
      now.value+=6000;c.heartbeat({screen:'b',clientId:'chat-1'});
      await c.tick();assert.equal(llm.calls,0);
      now.value++;
    }else c.presence({clientId:'camera-1',present:resume==='absent'?false:null});
    const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
    assert.equal(llm.calls,3);assert.equal(c.cooldownUntil,0);
    assert.equal(c.state().nextIdleAt,now.value+30000);
  });
}

test('闲聊30秒等待不延长创作后的8秒采样冷却',async t=>{
  const {c,llm,now,renew}=await harness(t,{mode:'live'});
  c.heartbeat({screen:'b',clientId:'chat-1'});
  const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  const idleDeadline=c.nextIdleAt;
  await c.accept(observation(),{synthetic:true});const pending=await waitAdmission(t,c);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.equal(c.cooldownUntil,now.value+8000);assert.equal(c.config.idleAfterSec,0);
  assert.equal(c.nextIdleAt,idleDeadline,'创作结束不另设闲聊等待');
  now.value=c.cooldownUntil;renew();c.heartbeat({screen:'b',clientId:'chat-1'});
  assert.ok(now.value<c.nextIdleAt);
  assert.equal((await c.accept(observation(),{synthetic:true})).accepted,true);
  assert.equal(llm.history.filter(call=>call.stage==='idle').length,3);
});

test('结构生成及修复显式使用结构推理，同名角色对话仍执行聊天校验',async t=>{
  const {c,llm}=await harness(t,{mode:'live',overrides:{generate:()=>({...program(),count:100000})}});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!c.controller);
  const generation=llm.history.filter(call=>call.stage==='generate');
  assert.equal(generation.length,2,'初次及修复尝试都走显式结构用途');
  for(const {request}of generation){
    assert.equal(request.compute,'structure');assert.equal(request.model,c.config.codeModel);
    assert.equal(request.timeoutSec,90);assert.match(request.system,/只引用提供的节点编号/);
  }
  llm.chat=async request=>{assert.equal(request.compute,'shared');assert.equal(request.timeoutSec,45);return {text:'{"wrong":"不是聊天回答"}'};};
  await assert.rejects(c.speak('generate',{prompt:'解释一个想法',schema:{type:'object',required:['message'],properties:{message:{type:'string'}}}},new AbortController().signal),/缺少message/);
});

test('闲聊模型不可用时用明确本地编排维持对话，退避期间不反复调用模型', async t => {
  const { c, llm, now, store } = await harness(t, { mode:'live',overrides:{idle:()=>{throw Error('fake model offline');}} });
  c.heartbeat({screen:'b',clientId:'chat-1'});
  const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  assert.equal(llm.history.length,1);
  const replies=c.messages.filter(m=>m.provenance==='local-dialogue');
  assert.equal(replies.length,3);
  assert.equal(new Set(replies.map(m=>m.role)).size,3);
  assert.ok(replies.every(m=>/非模型输出/.test(m.caption)&&m.dialogue&&m.jobId===null));
  assert.equal(c.messages.some(m=>m.provenance==='model-dialogue'),false);
  assert.ok(c.events.some(e=>e.type==='chat-fallback'));
  now.value=c.nextIdleAt;c.heartbeat({screen:'b',clientId:'chat-1'});
  const second=c.tick();await pump(t,()=>!c.idleController);await second;
  assert.equal(llm.history.length,1,'一分钟退避期间只使用有来源标记的本地短句');
  assert.equal(c.messages.filter(m=>m.provenance==='local-dialogue').length,6);
  assert.equal(store.artifacts.length,0);
  assert.equal(c.completed,0);
  assert.equal(c.error,null,'闲聊故障不污染创作结果');
});

test('闲聊每轮分配三个具体工作任务，总设计师占三分之一，提示不由哲学反问驱动',async t=>{
  const {c,llm,now}=await harness(t,{mode:'live',overrides:{idle:()=>({message:'建议先检查这一项。'})}});
  for(let round=0;round<6;round++){
    now.value=Math.max(now.value,c.nextIdleAt);c.heartbeat({screen:'b',clientId:'chat-1'});
    const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  }
  assert.equal(llm.history.length,18);
  const topics=[];
  for(let round=0;round<6;round++){
    const prompts=llm.history.slice(round*3,round*3+3).map(h=>h.request.prompt);
    const names=prompts.map(p=>p.match(/本轮事项：([^。]+)/)[1]);
    assert.equal(new Set(names).size,1);topics.push(names[0]);
    prompts.forEach((prompt,seat)=>{
      assert.match(prompt,new RegExp(`第${seat+1}/3句`));
      assert.match(prompt,/真实状态摘要/);
      assert.match(prompt,/不据此判断现场有无人/);
      assert.match(prompt,/不能编造现场人数、检测数值或新作品/);
      assert.doesNotMatch(prompt,/核心问题|谁有权|分类的权力/);
    });
    assert.equal(dialoguePlan(round,{world:{items:[]}}).roles.filter(r=>r==='director').length,1);
  }
  assert.equal(new Set(topics).size,6);
  assert.equal(c.completed,0);assert.equal(c.serial,0);
});

test('模型连续完全复读时只替换当前句为明确本地编排，不追加重试或模型退避',async t=>{
  const {c,llm,now}=await harness(t,{mode:'live',overrides:{idle:()=>({message:'空着挺好。'})}});
  for(let round=0;round<10;round++){
    now.value=Math.max(now.value,c.nextIdleAt);c.heartbeat({screen:'b',clientId:'chat-1'});
    const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  }
  assert.equal(llm.history.length,30,'每席最多一次模型调用');
  const replies=c.events.filter(e=>e.type==='message'&&e.payload.dialogue).map(e=>e.payload);
  assert.equal(replies.filter(m=>m.text==='空着挺好。').length,1);
  assert.equal(replies.filter(m=>m.provenance==='local-dialogue').length,29);
  assert.ok(replies.filter(m=>m.provenance==='local-dialogue').every(m=>/非模型输出/.test(m.caption)));
  const fallbacks=c.events.filter(e=>e.type==='chat-fallback');
  assert.equal(fallbacks.length,29);
  assert.ok(fallbacks.every(e=>['near-repeat','jargon-missing-term'].includes(e.payload.reason)),
    '重复回复也可能先触发获配首席缺词检查，仍只回退当前句');
  assert.equal(c.idleBackoffUntil,0);
  assert.ok(c.idleHistory.length<=64);
});

test('工作群护栏识别近义复述、连续反问、附和和虚构执行；最终消息统一我们',async t=>{
  assert.equal(normalizeChat('  咱们先看一帧，咱再继续。  '),'我们先看一帧，我们再继续。');
  assert.equal(similarChat('我们先校验节点编号，再提交结构。','我们先校验节点编号，然后提交结构。'),true);
  assert.equal(assessChat('谁来定义系统呢？'), 'question-turn');
  assert.equal(assessChat('同意，这样确实很合理。'), 'agreement-only');
  assert.equal(assessChat('我们已经执行了新代码。'), 'unsupported-execution');
  assert.equal(assessChat('端点是否还有效，需要接入时再检查。'), null);
  assert.equal(assessChat('那节点怎么办？',{allowQuestion:true,history:['连接怎么办？']}),'question-turn');
  const outputs=['既然系统被删掉了，谁有权决定它存在呢？','咱们先校验节点编号，再提交结构。','我们先校验节点编号，然后提交结构。'];
  const {c,llm}=await harness(t,{mode:'live',overrides:{idle:()=>({message:outputs.shift()})}});
  c.heartbeat({screen:'b',clientId:'chat-1'});
  const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  const replies=c.messages.filter(m=>m.dialogueSeat);
  assert.equal(llm.history.length,3,'每个席位只有一次模型调用，护栏不重试');
  assert.deepEqual(replies.map(m=>m.provenance),['local-dialogue','model-dialogue','local-dialogue']);
  assert.equal(replies[1].text,'我们先校验节点编号，再提交结构。');
  assert.equal(replies[2].dialogueGuard,'near-repeat');
  assert.ok(replies.filter(m=>m.provenance==='local-dialogue').every(m=>/非模型输出/.test(m.caption)));
  assert.ok(replies.every(m=>!/[?？咱]/.test(m.text)));
  c.message('director','咱们留着这一版。',{provenance:'model'});
  assert.equal(c.messages.at(-1).text,'我们留着这一版。');
  assert.equal(c.idleBackoffUntil,0);
});

test('camera-retry递增可轮询版本且不改变正在进行的job',async t=>{
  const {c}=await harness(t);
  const job={id:'existing-round',status:'working'};c.job=job;
  assert.equal(c.state().cameraRevision,0);
  await c.control('camera-retry');await c.control('camera-retry');
  assert.equal(c.state().cameraRevision,2);
  assert.equal(c.job,job);
  assert.deepEqual(c.events.filter(e=>e.type==='camera-retry').map(e=>e.payload.cameraRevision),[1,2]);
  c.job=null;
});

test('B离线不启动闲聊；在线后并发tick不会重复开启交流', async t => {
  let started=0,finish;
  const {c,llm}=await harness(t,{mode:'live',overrides:{idle:request=>new Promise((resolve,reject)=>{
    started++;finish=()=>resolve({message:'这一句还没讲完。'});
    request.signal.addEventListener('abort',()=>reject(Error('abort')),{once:true});
  })}});
  await c.tick();assert.equal(llm.history.length,0);
  c.heartbeat({screen:'b',clientId:'chat-1'});
  const first=c.tick();await pump(t,()=>started===1);
  await c.tick();assert.equal(started,1);
  c.leave({screen:'b',clientId:'chat-1'});
  await pump(t,()=>!c.idleController);await first;
  finish();await Promise.resolve();
  assert.equal(c.messages.filter(m=>m.provenance==='model-dialogue').length,0);
});

test('B在线但隐藏时不开始闲聊或开场，可见后恢复三句交流',async t=>{
  const {c,llm,now}=await harness(t,{mode:'live'});
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  await c.tick();await c.tick();
  assert.equal(llm.calls,0);assert.equal(c.messages.length,0);assert.equal(c.idleController,null);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  const exchange=c.tick();await pump(t,()=>!c.idleController);await exchange;
  assert.equal(llm.calls,3);assert.equal(c.messages[0].provenance,'system-opening');
  now.value=c.nextIdleAt;c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  await c.tick();assert.equal(llm.calls,3);
});

test('只有当前B隐藏才及时取消闲聊，不发迟到回复、不退避，可见后再次交流',async t=>{
  let started=false,aborted=false,finish;
  const {c,llm}=await harness(t,{mode:'live',overrides:{idle:request=>{
    if(started)return {message:'这次先保留已确认的结构。'};
    started=true;
    return new Promise((resolve,reject)=>{
      finish=()=>resolve({message:'不应发出的迟到回复。'});
      request.signal.addEventListener('abort',()=>{aborted=true;reject(Error('hidden'));},{once:true});
    });
  }}});
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  const exchange=c.tick();await pump(t,()=>started);
  assert.equal(c.heartbeat({screen:'b',clientId:'old-chat',visible:false}).leader,false);
  assert.equal(aborted,false,'未取得B身份的隐藏页面不能抢占现有聊天');
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});
  assert.equal(aborted,true,'不等到下一次tick才取消进行中的推理');
  await pump(t,()=>!c.idleController);await exchange;finish();await Promise.resolve();
  assert.equal(llm.active,null);assert.equal(llm.calls,1);
  assert.equal(c.messages.some(message=>message.text==='不应发出的迟到回复。'),false);
  assert.equal(c.idleBackoffUntil,0);assert.equal(c.error,null);
  await c.tick();assert.equal(llm.calls,1);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  const resumed=c.tick();await pump(t,()=>!c.idleController);await resumed;
  assert.equal(llm.calls,4);
});

test('B隐藏不取消已受理轮次，完成推理后仍等可见预览与C回执',async t=>{
  let planning,finish;
  const {c,llm}=await harness(t,{mode:'live',overrides:{director:request=>new Promise(resolve=>{
    planning=request;finish=()=>resolve({design:request.schema.properties.design.enum[0],message:'我保留这组机构的连接方式。'});
  })}});
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!planning);
  const acceptedController=c.controller,jobId=c.job.id;
  c.heartbeat({screen:'b',clientId:'chat-1',visible:false});await c.tick();
  assert.equal(acceptedController.signal.aborted,false);assert.equal(planning.signal.aborted,false);
  assert.equal(c.job.id,jobId);finish();await pump(t,()=>!!c.pendingPreview);
  assert.equal(c.pendingAdmission,null);assert.equal(c.completed,0);
  assert.throws(()=>c.previewPresented({...c.pendingPreview,clientId:'chat-1',visibleMs:8000,frames:24}),/可见身份/);
  assert.equal(llm.history.some(call=>call.stage==='idle'),false);
  await presentPreview(t,c,'chat-1');const pending=await waitAdmission(t,c);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.equal(c.completed,1);assert.equal(c.error,null);
});

test('规划摘要区分空场、消解与归档，保留真实连接群组而不暴露逐件坐标',async t=>{
  const {c}=await harness(t);
  assert.deepEqual(c.planningWorldDigest(),{empty:true,paused:false,visibleWorks:0});
  c.worldPaused=true;
  c.world={items:[
    {id:'existing-a',phase:'active',program:{family:'gear'},arrangement:{mode:'cluster'},x:1.25,y:-.35},
    {id:'existing-b',phase:'birth',program:{family:'gear'},arrangement:{mode:'bridge'},x:-.4,y:.5},
    {id:'existing-c',phase:'dissolving',program:{family:'rack'},arrangement:{mode:'cluster'},x:.2,y:.3},
    {id:'existing-d',phase:'active',program:{family:'register'},arrangement:{mode:'independent'},x:.4,y:.1},
    {id:'archived-e',phase:'archived',program:{family:'switchboard'},arrangement:{mode:'cluster'}},
  ],connections:[{a:'existing-a',b:'existing-b'},{a:'existing-b',b:'existing-c'}]};
  assert.deepEqual(c.planningWorldDigest(),{empty:false,paused:true,visibleWorks:4,residentWorks:3,dissolvingWorks:1,
    familyCounts:{gear:2,rack:1,register:1},arrangementCounts:{cluster:2,bridge:1,independent:1},connections:2,connectedGroupSizes:[3,1]});
  assert.doesNotMatch(JSON.stringify(c.planningWorldDigest()),/existing-|archived-|1\.25|switchboard/);
  c.world.items=c.world.items.filter(item=>item.phase==='archived');c.world.connections=[];
  assert.equal(c.planningWorldDigest().empty,true,'历史归档不能冒充当前仍有作品');
});

test('规划与编排各用紧凑事实，完整世界图留给审计',async t=>{
  const {c,llm}=await harness(t,{mode:'live'}),world=new World();
  for(let i=0;i<18;i++)world.addArtifact({id:`existing-${i}`,jobId:`existing-round-${i}`,seed:i,program:makeProgram(i,{family:'gear'}),face:[]});
  c.world=world.snapshot();const compact=c.planningWorldDigest(),full=c.worldDigest();
  assert.equal(compact.visibleWorks,18);
  assert.ok(JSON.stringify(compact).length<JSON.stringify(full).length*.35,'摘要不随逐件坐标/连接列表膨胀');
  await c.accept(observation(),{synthetic:true});await waitAdmission(t,c);
  const director=llm.history.find(call=>call.stage==='director').request;
  assert.ok(director.prompt.includes(JSON.stringify(compact)));
  assert.doesNotMatch(director.prompt,/w001|当前世界：/);
  assert.match(director.prompt,/作品数量，不是现场人数/);
  assert.match(director.prompt,/本轮候选/);
  for(const design of director.schema.properties.design.enum)assert.ok(director.prompt.includes(design+' '));
  assert.doesNotMatch(director.prompt,/regionSpans|coordinateSystem|sampleWidth|sampleHeight|"variants":/);
  assert.ok(director.prompt.length<1500,'完整画布仍只发送紧凑候选与几何摘要');
  const arrange=llm.history.find(call=>call.stage==='arrange')?.request;
  if(arrange){
    assert.match(arrange.prompt,/宿主已试放/);
    assert.ok(arrange.prompt.length<800);
    assert.ok(!arrange.prompt.includes(JSON.stringify(full)));
  }else assert.equal(c.pendingAdmission.arrangement.provenance,'system','没有可绑定的旧端口时无需模型');
  assert.deepEqual(c.worldDigest(),full,'编排压缩不修改完整审计图');
});

test('编排摘要提供安装尺度和真实群落，占用明确只估算常驻安装面积',async t=>{
  const {c}=await harness(t);
  c.world={items:[
    {id:'w001',kind:'generated',phase:'active',scale:.33,x:-.5,y:-.2,arrangement:{mode:'cluster'}},
    {id:'w002',kind:'generated',phase:'birth',scale:.20,x:-.1,y:-.2,arrangement:{mode:'cluster'}},
    {id:'w003',kind:'generated',phase:'active',scale:.23,x:.6,y:.3,arrangement:{mode:'independent'}},
    {id:'w004',kind:'generated',phase:'dissolving',scale:.26,x:.1,y:.3,arrangement:{mode:'bridge'}},
    {id:'w005',kind:'generated',phase:'archived',scale:.33,x:.4,y:-.3,arrangement:{mode:'cluster'}},
  ],connections:[{a:'w001',b:'w002'},{a:'w001',b:'w004'}]};
  c.worldSummary={active:[{id:'untrusted-summary',scale:999}]};
  const digest=c.worldDigest(),byId=new Map(digest.items.map(item=>[item.id,item]));
  assert.equal(byId.get('w001').mountRole,'anchor');assert.equal(byId.get('w001').scale,.33);
  assert.equal(byId.get('w001').availableLinks,1);
  assert.equal(byId.get('w002').mountRole,'cluster');assert.equal(byId.get('w002').group,'w001');
  assert.equal(byId.get('w003').availableLinks,0);assert.equal(byId.get('w003').eligibleTarget,false);
  assert.equal(byId.get('w004').group,null);assert.equal(byId.get('w004').eligibleTarget,false);
  assert.deepEqual(digest.groups.map(group=>group.members),[['w001','w002'],['w003']]);
  assert.equal(digest.groups[0].largestScale,.33);
  assert.equal(digest.occupancy.regions.upperLeft.count,2);
  assert.equal(digest.occupancy.regions.lowerRight.count,1);
  assert.match(digest.occupancy.basis,/overlaps not removed.*not visible pixel/);
  assert.equal(digest.occupancy.mountAreaRatio,Math.round(Math.PI*(.33**2+.20**2+.23**2)/(4*1.25*.78)*1000)/1000);
  assert.doesNotMatch(JSON.stringify(digest),/w005|untrusted-summary/);
  assert.deepEqual(digest.items.filter(item=>item.eligibleTarget).map(item=>item.id),['w001','w002']);
});

test('模型依据两组选择的跨接保留到真实连线，宿主意图只在完整B预览后发布',async t=>{
  const {c,llm}=await harness(t,{mode:'live',overrides:{arrange:request=>{
    assert.match(request.prompt,/"mode":"bridge","targets":\["w001","w002"\]/);
    return {mode:'bridge',targets:['w001','w002'],message:'两组尚未联结，建议用新件跨接。'};
  }}});
  const original=new World();original.add('orbit',{portIds:['p0']});original.add('orbit',{portIds:['p0']});c.world=original.snapshot();
  await c.accept(observation(),{synthetic:true});
  await pump(t,()=>!!c.pendingPreview&&llm.history.some(call=>call.stage==='arrange')&&!llm.active);
  assert.equal(c.pendingPreview.holdMs,8000);assert.equal(c.pendingPreview.minFrames,24);
  assert.equal(c.pendingAdmission,null);
  assert.equal(c.messages.some(message=>message.provenance==='validated-proposal'),false);
  await presentPreview(t,c);const pending=await waitAdmission(t,c);
  assert.deepEqual(pending.arrangement.targets,['w001','w002']);assert.equal(pending.arrangement.mode,'bridge');
  const intent=c.messages.find(message=>message.provenance==='validated-proposal');
  assert.ok(intent);assert.equal(intent.artifactId,pending.artifact.id);
  assert.equal(intent.displayText,'两组尚未联结，建议用新件跨接。');
  assert.equal(intent.decisionProvenance,'model');
  assert.equal(c.messages.filter(message=>message.role==='arrange'&&message.text==='两组尚未联结，建议用新件跨接。').length,0,'同一建议不再连续出现两次');
  assert.deepEqual(intent.arrangement,{mode:'bridge',targets:['w001','w002']});
  assert.match(intent.text,/中等尺度跨接件.*尝试/);assert.match(intent.text,/受控机构/);
  assert.doesNotMatch(intent.text,/已接入|已进入|已经|已移动|已落位/);
  const mounted=new World(c.world),before=mounted.items.map(({id,x,y,scale})=>({id,x,y,scale}));
  const item=mounted.addArtifact(pending.artifact,pending.arrangement);
  const edges=mounted.connections.filter(edge=>edge.a===item.id||edge.b===item.id);
  assert.deepEqual(edges.map(edge=>edge.a===item.id?edge.b:edge.a).sort(),['w001','w002']);
  assert.ok(edges.every(edge=>edge.mode==='bridge'));
  assert.deepEqual(mounted.items.slice(0,2).map(({id,x,y,scale})=>({id,x,y,scale})),before);
  assert.equal(llm.history.filter(call=>call.stage==='arrange').length,1);
  assert.equal(c.completed,0,'意图与本地试放不能冒充C接入回执');
});

test('宿主接入意图区分首件、从属与长期独立，不承诺移动旧件或全部机构停驻',async t=>{
  const {c}=await harness(t);
  const first=c.arrangementIntent({mode:'cluster',targets:[]});
  assert.match(first,/首件主件/);assert.match(first,/先自主运行/);
  const independent=c.arrangementIntent({mode:'independent',targets:[]});
  assert.match(independent,/留出间隔/);assert.match(independent,/不接受后续连接/);
  assert.doesNotMatch(independent,/主件|等待许可/);
  const isolatedWorld=new World();isolatedWorld.add('orbit',{arrangement:{mode:'independent',targets:[]}});c.world=isolatedWorld.snapshot();
  const separateAnchor=c.arrangementIntent({mode:'cluster',targets:[]});
  assert.match(separateAnchor,/现有各件保持独立.*另起一个主件/);
  const world=new World();world.add('orbit');c.world=world.snapshot();
  const attached=c.arrangementIntent({mode:'cluster',targets:['w001']});
  assert.match(attached,/尝试作为较小从属件/);assert.match(attached,/w001/);assert.match(attached,/受控机构/);
  const fallback=c.arrangementIntent(c.screenedFallback({menu:[{mode:'independent',targets:[]}]}));
  assert.match(fallback,/不接邻居/);
  for(const message of [first,independent,attached,fallback])assert.doesNotMatch(message,/已接入|已进入|已移动|全部.*等待|所有.*停驻/);
});

test('pause只暂停采样；stop-system取消任务并暂停三部分，start-system恢复', async t => {
  let aborted=false,started=false;
  const {c,now,renew}=await harness(t,{mode:'live',overrides:{idle:request=>new Promise((resolve,reject)=>{
    started=true;request.signal.addEventListener('abort',()=>{aborted=true;reject(Error('stopped'));},{once:true});
  })}});
  c.heartbeat({screen:'b',clientId:'chat-1'});
  const exchange=c.tick();await pump(t,()=>started);
  await c.control('pause');assert.equal(aborted,false);assert.equal(c.running,false);
  await c.control('stop-system');await pump(t,()=>!c.idleController);await exchange;
  assert.equal(aborted,true);assert.equal(c.worldPaused,true);assert.equal(c.config.idleEnabled,false);
  const before=c.messages.length;await c.tick();assert.equal(c.messages.length,before);
  await c.control('start-system');
  assert.equal(c.running,true);assert.equal(c.worldPaused,false);assert.equal(c.config.idleEnabled,true);
  now.value=c.cooldownUntil;renew();
  await c.accept(observation(), {synthetic:true});
  await c.control('stop-system');await pump(t,()=>!c.controller);
  assert.equal(c.job,null);assert.equal(c.pendingAdmission,null);assert.equal(c.completed,0);
  assert.equal(c.running,false);assert.equal(c.worldPaused,true);assert.equal(c.config.idleEnabled,false);
});

test('新数据目录默认自动接纳，旧存档明确暂停状态保留', async()=>{
  const fresh=await new Coordinator({store:fakeStore(),llm:fakeLlm(),demoDelay:0}).init();
  assert.equal(fresh.running,true);assert.equal(fresh.phase,'waiting');
  const saved=await new Coordinator({store:fakeStore({running:false,config:{idleEnabled:false}}),llm:fakeLlm(),demoDelay:0}).init();
  assert.equal(saved.running,false);assert.equal(saved.config.idleEnabled,false);
});

test('可见窗口接管隐藏owner，两个可见窗口不能相互抢占',async t=>{
  const {c}=await harness(t);
  for(const screen of ['a','b','c']){
    const old=c.clients[screen]?.clientId||`${screen}-old`;
    c.heartbeat({screen,clientId:old,visible:false});
    assert.equal(c.heartbeat({screen,clientId:`${screen}-hidden`,visible:false}).leader,false);
    assert.equal(c.heartbeat({screen,clientId:`${screen}-visible`,visible:true}).leader,true);
    assert.equal(c.owns(screen,old),false);
    assert.equal(c.heartbeat({screen,clientId:`${screen}-another`,visible:true}).leader,false);
    assert.equal(c.heartbeat({screen,clientId:old,visible:true}).leader,false);
    assert.equal(c.clients[screen].clientId,`${screen}-visible`);
  }
});

test('暂停采集允许当前接入完成，完成后仍保持停止状态', async t => {
  const { c } = await harness(t);
  await c.accept(observation(), {synthetic:true});
  const pending = await waitAdmission(t, c);
  await c.control('pause');
  assert.equal(c.running, false);
  assert.equal(c.phase, 'admitting');
  await admit(c, pending);
  await pump(t, () => !c.controller);
  assert.equal(c.completed, 1);
  assert.equal(c.phase, 'stopped');
  await assert.rejects(c.accept(observation(), {synthetic:true}), /尚未开放/);
});

test('评审选择确实修改最终程序，B差异、归档、小样与C接入使用同一修改版',async t=>{
  const {c,store,llm}=await harness(t,{mode:'live',overrides:{review:request=>({
    action:request.schema.properties.action.enum.find(action=>action.startsWith('remove-operation')||action.startsWith('reduce-branch')),
    message:'去掉这项附加连接，保留基础机构。',
  })}});
  await c.accept(observation(),{synthetic:true});
  const pending=await waitAdmission(t,c),artifact=pending.artifact,review=artifact.review;
  assert.equal(review.decision,'revise');assert.equal(review.changed,true);assert.equal(review.programChanged,true);
  assert.equal(review.before.program.operations.length,1);assert.equal(review.after.program.operations.length,0);
  assert.deepEqual(artifact.program,review.after.program);assert.equal(artifact.version,2);
  assert.notDeepEqual(review.before.summary,review.after.summary);
  assert.deepEqual(store.artifacts[0].review,review);
  assert.equal(artifact.source,compileProgram(artifact.program,{seed:artifact.seed,face:artifact.face,inherited:artifact.inherited,provenance:'model'}).source);
  const diff=c.messages.find(message=>message.language==='diff');
  assert.deepEqual(diff.revisionChanges,review.changes);assert.match(diff.text,/program.operations/);
  assert.equal(diff.provenance,'review-applied');assert.equal(diff.version,2);
  assert.ok(c.messages.some(message=>message.kind==='artwork'&&message.version===2));
  assert.deepEqual(llm.history.map(call=>call.stage),['director','generate','review'],'首件只可能留口，宿主直接执行');
  assert.equal(llm.history.find(call=>call.stage==='generate').request.tokens,450);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.equal(c.completed,1);
});

test('保留决定不伪造修改；普通完成保持模型短驻留，显式停止才释放',async t=>{
  const {c,llm}=await harness(t,{mode:'live'});
  await c.accept(observation(),{synthetic:true});const pending=await waitAdmission(t,c);
  const review=pending.artifact.review;
  assert.equal(review.action,'keep');assert.equal(review.changed,false);assert.equal(review.applied,false);
  assert.deepEqual(review.before.program,review.after.program);assert.deepEqual(review.changes,[]);
  assert.equal(c.messages.some(message=>message.language==='diff'),false);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.equal(llm.unloads,0,'成功后交由60秒keep_alive控制驻留');
  await c.control('stop-system');assert.equal(llm.unloads,1);
});

test('评审选择独立就成为真实编排约束，不再调用另一个模型推翻它',async t=>{
  const {c,llm}=await harness(t,{mode:'live',overrides:{review:()=>({action:'independent',message:'保留它自己的节奏，接入后也先独立运行。'})}});
  const world=new World();
  for(let i=0;i<5;i++)world.add('orbit',{portIds:['p0']});
  for(let i=0;i<40;i++)world.step(.1);
  c.world=world.snapshot();
  await c.accept(observation(),{synthetic:true});
  await pump(t,()=>!!c.pendingPreview);
  assert.equal(c.pendingAdmission,null);
  await presentPreview(t,c);const pending=await waitAdmission(t,c);
  assert.equal(pending.artifact.review.changed,true);assert.equal(pending.artifact.review.programChanged,false);
  assert.deepEqual(pending.artifact.review.before.program,pending.artifact.review.after.program);
  assert.equal(pending.arrangement.mode,'independent');assert.deepEqual(pending.arrangement.targets,[]);
  assert.equal(pending.arrangement.provenance,'review-constraint');
  assert.equal(llm.history.some(call=>call.stage==='arrange'),false);
  const diff=c.messages.find(message=>message.language==='diff');assert.match(diff.text,/arrangementConstraint/);
});

test('编排在B播放期间已完成，接入前仍重新检查期间消解的目标',async t=>{
  const {c,llm}=await harness(t,{mode:'live',overrides:{arrange:()=>({mode:'cluster',targets:['w001'],message:'建议接到这件现有结构。'})}});
  c.world=twoSockets();
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!c.pendingPreview&&llm.history.some(call=>call.stage==='arrange')&&!llm.active);
  await Promise.resolve();await Promise.resolve();
  assert.equal(c.pendingAdmission,null,'得到模型编排不等于获得接入许可');
  const changed=new World(c.world);changed.retire('w001');c.world=changed.snapshot();
  await presentPreview(t,c);const pending=await waitAdmission(t,c);
  assert.equal(pending.arrangement.provenance,'system');assert.deepEqual(pending.arrangement.targets,['w002']);
  assert.match(pending.arrangement.error,/失效/);
});

test('B播放与编排准备同时等待时取消，两条等待均清理且无迟到接入',async t=>{
  let started=false,aborted=false;
  const {c,llm}=await harness(t,{mode:'live',overrides:{arrange:request=>new Promise((resolve,reject)=>{
    started=true;request.signal.addEventListener('abort',()=>{aborted=true;reject(Error('编排已取消'));},{once:true});
  })}});
  c.world=twoSockets();
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!c.pendingPreview&&started);
  assert.equal(c.pendingAdmission,null);await c.control('cancel');await pump(t,()=>!c.controller);
  assert.equal(aborted,true);assert.equal(llm.active,null);
  assert.equal(c.pendingPreview,null);assert.equal(c.previewWaiter,null);assert.equal(c.pendingAdmission,null);
  assert.equal(c.messages.some(message=>message.provenance==='validated-proposal'),false);
});

test('停止时释放尚未确认会如实记录，不能报告已经释放',async t=>{
  const {c,llm}=await harness(t,{mode:'live'});
  llm.unload=async()=>false;
  await c.control('stop-system');
  assert.match(c.error,/模型释放尚未确认/);
  assert.equal(c.events.at(-1).type,'model-release-pending');
  assert.equal(c.running,false);assert.equal(c.worldPaused,true);
});

for(const order of ['正常','确认后到期','到期后确认','确认后旧写入失败']){
test(`C接入保存延迟，按真实回执与整轮期限的先后结算：${order}`,async t=>{
  const deadline=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>deadline.signal);
  const {c,store}=await harness(t);
  const save=store.save.bind(store);let releaseSave,blocked=false;
  const gate=new Promise(resolve=>{releaseSave=resolve;});
  store.save=async value=>{
    if(value.pendingAdmission&&!blocked){
      blocked=true;await gate;
      if(order==='确认后旧写入失败')throw Error('stale pending write failed');
    }
    return save(value);
  };
  await c.accept(observation(),{synthetic:true});
  const pending=await waitAdmission(t,c);assert.equal(blocked,true);
  const expire=()=>deadline.abort(new DOMException('round expired','TimeoutError'));
  if(order==='到期后确认'){
    const world=new World(),item=world.addArtifact(pending.artifact);
    await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
    expire();
    await assert.rejects(c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'}),/没有等待接入|过期/);
    releaseSave();await pump(t,()=>!c.controller);await c.roundPromise;
    assert.equal(c.completed,0);assert.equal(c.roundOutcomes.failed,1);
    assert.match(c.error,/240 秒/);assert.equal(store.saved.pendingAdmission,null);
    assert.equal(store.saved.world.items[0].phase,'dissolving');
    return;
  }
  await admit(c,pending);assert.equal(c.completed,1);
  if(order==='确认后到期')expire();
  releaseSave();await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.error,null);assert.equal(c.phase,'cooldown');
  assert.equal(c.events.some(event=>event.type==='round-failed'),false);
  assert.equal(store.saved.pendingAdmission,null);assert.equal(store.saved.completed,1);
});
}

test('B未确认小样即离线，整轮到期能说明等待阶段，不能跳过展示',async t=>{
  const deadline=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>deadline.signal);
  const {c}=await harness(t);
  c.heartbeat({screen:'b',clientId:'chat-1',visible:true});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!c.pendingPreview);
  c.leave({screen:'b',clientId:'chat-1'});
  deadline.abort(new DOMException('round expired','TimeoutError'));
  await pump(t,()=>!c.controller);await c.roundPromise;
  assert.match(c.error,/240 秒.*B屏.*离线.*小样/);
  assert.equal(c.pendingAdmission,null);assert.equal(c.completed,0);
  assert.equal(c.roundOutcomes.failed,1);
});

test('接入状态保存期间取消会清理早装入的回执，迟到保存不重新开放C',async t=>{
  const {c,store}=await harness(t);
  const save=store.save.bind(store);let releaseSave,blocked=false;
  const gate=new Promise(resolve=>{releaseSave=resolve;});
  store.save=async value=>{
    if(value.pendingAdmission&&!blocked){blocked=true;await gate;}
    return save(value);
  };
  await c.accept(observation(),{synthetic:true});await waitAdmission(t,c);
  await c.control('cancel');releaseSave();await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.pendingAdmission,null);assert.equal(c.waiter,null);assert.equal(c.completed,0);
  assert.equal(store.saved.pendingAdmission,null);assert.match(c.error,/取消/);
});

test('作品归档等待中取消，归档完成后不再向B推送代码或小样',async t=>{
  const {c,store}=await harness(t);let releaseArchive,archiving=false;
  const gate=new Promise(resolve=>{releaseArchive=resolve;});
  store.artifact=async()=>{archiving=true;await gate;};
  await c.accept(observation(),{synthetic:true});await pump(t,()=>archiving);
  await c.control('cancel');releaseArchive();await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.latestArtifact,null);assert.equal(c.pendingPreview,null);assert.equal(c.pendingAdmission,null);
  assert.equal(c.messages.some(message=>message.kind==='artwork'||message.kind==='code'),false);
});

test('采样初次保存期间取消，迟到保存不会重新开始捕捉或推理',async t=>{
  const {c,store,llm}=await harness(t,{mode:'live'});c.heartbeat({screen:'b',clientId:'chat-1'});
  const save=store.save.bind(store);let releaseSave,blocked=false;
  const gate=new Promise(resolve=>{releaseSave=resolve;});
  store.save=async value=>{if(!blocked){blocked=true;await gate;}return save(value);};
  const accepted=c.accept(observation());await pump(t,()=>blocked);
  await c.control('cancel');releaseSave();await accepted;await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.pendingCapture,null);assert.equal(c.pendingPreview,null);assert.equal(llm.calls,0);
  assert.equal(c.messages.some(message=>message.kind==='image'),false);assert.equal(c.job,null);
});

test('新轮能等待超过5秒的旧模型释放，仍然只允许一个推理调用',async t=>{
  const {c,llm}=await harness(t,{mode:'live'});llm.active={};let result=null;
  llm.chat=async()=>{assert.equal(llm.active,null);return {text:'{"message":"继续本轮。"}'};};
  const pending=c.speak('director',{prompt:'',schema:{type:'object',properties:{message:{type:'string'}},required:['message']}},new AbortController().signal);
  const observed=pending.then(value=>{result=value;},error=>{result=error;});
  for(let elapsed=0;elapsed<5500;elapsed+=50){t.mock.timers.tick(50);await Promise.resolve();await Promise.resolve();}
  assert.equal(result,null,'旧卸载尚未完成时不可提前调用新推理');
  llm.active=null;t.mock.timers.tick(50);await observed;
  assert.deepEqual(result,{message:'继续本轮。'});assert.equal(c.roleCalls.size,0);
});

test('轮次清理保存失败仍发布空闲和真实磁盘错误，后续保存恢复后可再采样',async t=>{
  const {c,store,now,renew}=await harness(t);const save=store.save.bind(store);
  let observed=null,fail=true;c.listeners.add((type,state)=>{if(type==='state')observed=structuredClone(state);});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!!c.pendingPreview);
  store.save=async value=>{if(fail&&!c.job){fail=false;throw Error('fake disk full');}return save(value);};
  await c.control('cancel');await pump(t,()=>!c.controller);await c.roundPromise;
  assert.match(c.error,/状态未保存.*fake disk full/);assert.equal(observed.job,null);
  assert.match(observed.error,/fake disk full/);assert.equal(c.pendingPreview,null);
  now.value=c.cooldownUntil;renew();
  assert.equal((await c.accept(observation(),{synthetic:true})).accepted,true);
});

test('恢复任务被C拒绝且存储失败时消费保存拒绝，错误可见且不留任务',async t=>{
  const {c,store}=await harness(t,{saved:{pendingAdmission:recoveredPending(),serial:4,running:true}});
  const save=store.save.bind(store);store.save=async()=>{throw Error('fake disk full');};
  c.reject({token:'recovered-token',artifactId:'work-000004',clientId:'canvas-1',error:'帧校验失败'});
  await pump(t,()=>/状态未保存/.test(c.error));
  assert.equal(c.job,null);assert.equal(c.pendingAdmission,null);assert.match(c.error,/fake disk full/);
  store.save=save;
});

test('结构推理失败归档本次请求指标，下一轮清空提示仍保留失败计数',async t=>{
  const failure=Object.assign(Error('结构生成超时：模型 structure-9b 未在 90 秒内返回完整结果'),{
    code:'OLLAMA_REQUEST_TIMEOUT',metrics:{model:'structure-9b',compute:'structure',timeoutSec:90,contentChars:57,thinkingChars:0,firstTokenSeconds:18,seconds:90,ok:false},
  });
  const {c,store,llm,now,renew}=await harness(t,{mode:'live',overrides:{generate:()=>{throw failure;}}});
  const rounds=[];store.round=async value=>{rounds.push(structuredClone(value));};
  llm.last={model:'unrelated-previous-result',ok:true};
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(rounds.length,1);assert.equal(rounds[0].trace.length,2);
  const [planning,failed]=rounds[0].trace;
  assert.equal(planning.ok,true);assert.equal(failed.ok,false);assert.equal(failed.role,'generate');
  assert.equal(failed.compute,'structure');assert.equal(failed.timeoutSec,90);
  assert.equal(failed.requestId,llm.history[1].request.requestId);assert.ok(failed.requestId);
  assert.equal(failed.errorCode,'OLLAMA_REQUEST_TIMEOUT');assert.deepEqual(failed.metrics,failure.metrics);
  assert.equal(Object.hasOwn(failed,'response'),false,'半成品没有冒充模型成功回答');
  assert.equal(store.artifacts.length,0);assert.equal(c.pendingAdmission,null);assert.equal(c.completed,0);
  assert.equal(c.messages.some(message=>message.kind==='artwork'),false);
  assert.equal(c.state().roundOutcomes.failed,1);
  const scope=c.state().roundOutcomes.scope;
  now.value=c.cooldownUntil;renew();
  await c.accept(observation(),{synthetic:true});
  assert.equal(c.error,null);assert.deepEqual(c.state().roundOutcomes,{scope,succeeded:0,failed:1});
  await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.state().roundOutcomes.failed,2);
});

test('回答格式验证失败同样只归档一次失败，不借用上次推理指标',async t=>{
  const {c,llm}=await harness(t,{mode:'live',overrides:{director:()=>'{invalid-json'}});
  llm.last={ok:true,model:'old'};
  await c.accept(observation(),{synthetic:true});await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.roundTrace.length,1);assert.equal(c.roundTrace[0].ok,false);
  assert.equal(c.roundTrace[0].role,'director');assert.equal(c.roundTrace[0].metrics,null);
  assert.equal(c.roundTrace[0].response,'{invalid-json','完整但不合法的回答留作诊断证据');
  assert.equal(c.state().roundOutcomes.failed,1);assert.equal(c.completed,0);
});

test('整轮上限和主动取消准确区分，不能报成单次模型超时',async t=>{
  const deadlines=[];
  t.mock.method(AbortSignal,'timeout',milliseconds=>{const controller=new AbortController();deadlines.push({milliseconds,controller});return controller.signal;});
  let called=false;
  const {c}=await harness(t,{mode:'live',overrides:{director:request=>new Promise((resolve,reject)=>{
    called=true;request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true});
  })}});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>called);
  deadlines.find(item=>item.milliseconds===240000).controller.abort(new DOMException('native timeout', 'TimeoutError'));
  await pump(t,()=>!c.controller);await c.roundPromise;
  assert.match(c.error,/本轮超过 240 秒等待上限/);assert.doesNotMatch(c.error,/本轮已取消|模型/);
  assert.equal(c.state().roundOutcomes.failed,1);assert.equal(c.roundTrace[0].ok,false);
});

test('单次请求先超时、释放期间再超过整轮上限时保留最初失败原因',async t=>{
  const deadlines=[];
  t.mock.method(AbortSignal,'timeout',milliseconds=>{const controller=new AbortController();deadlines.push({milliseconds,controller});return controller.signal;});
  let release,started=false;
  const failure=Object.assign(Error('结构生成超时：模型 test 未在 90 秒内返回完整结果'),{
    code:'OLLAMA_REQUEST_TIMEOUT',metrics:{ok:false,errorCode:'OLLAMA_REQUEST_TIMEOUT',contentChars:12},
  });
  const {c}=await harness(t,{mode:'live',overrides:{generate:()=>new Promise((resolve,reject)=>{
    started=true;release=()=>reject(failure);
  })}});
  await c.accept(observation(),{synthetic:true});await pump(t,()=>started);
  deadlines.find(item=>item.milliseconds===240000).controller.abort(new DOMException('later round deadline','TimeoutError'));
  release();await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.error,failure.message);assert.equal(c.state().roundOutcomes.failed,1);
});

test('真实C回执只计一次成功，重建展场不清零进程统计',async t=>{
  const {c}=await harness(t);
  const before=c.state().roundOutcomes;
  await c.accept(observation(),{synthetic:true});const pending=await waitAdmission(t,c);
  assert.equal(c.state().roundOutcomes.succeeded,0,'B小样完成还不是成功接入');
  const world=new World(),item=world.addArtifact(pending.artifact);
  await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
  const receipt={token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'};
  await c.acknowledge(receipt);await c.acknowledge(receipt);
  await pump(t,()=>!c.controller);await c.roundPromise;
  assert.deepEqual(c.state().roundOutcomes,{scope:before.scope,succeeded:1,failed:0});
  await c.control('stop-system');await c.control('start-system');
  assert.equal(c.completed,0);assert.deepEqual(c.state().roundOutcomes,{scope:before.scope,succeeded:1,failed:0});
  assert.equal(before.succeeded,0,'state复制统计，不让历史样本被后续修改');
});

test('恢复任务拒绝或取消只计一次失败，空闲取消不计失败',async t=>{
  const {c}=await harness(t,{saved:{pendingAdmission:recoveredPending(),serial:4,running:true}});
  c.reject({token:'recovered-token',artifactId:'work-000004',clientId:'canvas-1',error:'帧校验失败'});
  assert.equal(c.state().roundOutcomes.failed,1);
  await c.control('cancel');assert.equal(c.state().roundOutcomes.failed,1);
  c.job={id:'recovered-2',recovered:true};
  await c.control('cancel');assert.equal(c.state().roundOutcomes.failed,2);
  await c.control('cancel');assert.equal(c.state().roundOutcomes.failed,2);
});

test('C已确认显示后保存失败，不能把一次成功同时计成失败',async t=>{
  const {c,store}=await harness(t);
  await c.accept(observation(),{synthetic:true});const pending=await waitAdmission(t,c);
  const world=new World(),item=world.addArtifact(pending.artifact);
  await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
  const save=store.save;store.save=async()=>{throw Error('fake disk full after ACK');};
  await assert.rejects(c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'}),/disk full/);
  await pump(t,()=>!c.controller);await c.roundPromise;
  assert.equal(c.state().roundOutcomes.succeeded,1);assert.equal(c.state().roundOutcomes.failed,0);
  assert.match(c.error,/状态未保存/);store.save=save;
});

test('加速8小时：720轮真实协调流程保留B显示门槛，事件、图片和任务资源保持有界',async t=>{
  const {c,store,llm,now,renew}=await harness(t,{mode:'live'});
  c.config.idleEnabled=false;
  const started=now.value,world=new World();let peakEvents=0,peakMessages=0,peakImages=0;
  const heartbeat=()=>{renew();c.heartbeat({screen:'b',clientId:'chat-soak',visible:true});};
  for(let cycle=0;cycle<720;cycle++){
    now.value=started+cycle*40000;heartbeat();
    // Carry an already full world, including its bounded archive, through every
    // round. The model is deterministic test input; no inference is simulated
    // as a real hardware or elapsed-duration stability result.
    for(let step=0;step<160;step++)world.step(.25);
    await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
    await c.accept(observation());await pump(t,()=>!!c.pendingCapture);
    const capture=structuredClone(c.pendingCapture);
    now.value+=capture.holdMs;heartbeat();
    c.capturePresented({...capture,clientId:'chat-soak',visibleMs:capture.holdMs});
    await pump(t,()=>!!c.pendingPreview);
    assert.equal(c.pendingAdmission,null,'没有B预览回执就没有C接入');
    await presentPreview(t,c,'chat-soak');
    await pump(t,()=>!!c.pendingAdmission);
    const pending=c.pendingAdmission,item=world.addArtifact(pending.artifact,pending.arrangement);
    await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
    await c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'});
    await pump(t,()=>!c.controller);await c.roundPromise;
    assert.equal(c.error,null);assert.equal(c.completed,cycle+1);assert.equal(c.serial,cycle+1);
    assert.equal(c.job,null);assert.equal(c.waiter,null);assert.equal(c.previewWaiter,null);assert.equal(c.captureWaiter,null);
    assert.equal(c.pendingAdmission,null);assert.equal(c.pendingPreview,null);assert.equal(c.pendingCapture,null);
    assert.equal(c.roleCalls.size,0);assert.equal(llm.active,null);
    peakEvents=Math.max(peakEvents,c.events.length);peakMessages=Math.max(peakMessages,c.messages.length);peakImages=Math.max(peakImages,c.images.size);
    assert.ok(c.events.length<=100);assert.ok(c.messages.length<=16);assert.ok(c.images.size<=4);
    assert.ok(world.items.length<=99);assert.ok(world.active.length<=19);
    // These arrays are test recording, not production history.
    store.saves.length=0;store.artifacts.length=0;llm.history.length=0;
  }
  now.value=started+8*60*60*1000;heartbeat();await c.tick();
  assert.equal(c.phase,'waiting');assert.equal(c.completed,720);
  t.diagnostic(JSON.stringify({kind:'accelerated-coordinator',virtualHours:8,completed:c.completed,modelCalls:llm.calls,peakEvents,peakMessages,peakImages,worldItems:world.items.length,activeItems:world.active.length}));
});

test('加速8小时无人闲聊：960组结束后历史和推理占用有界，组间不积压请求',async t=>{
  const {c,llm,now,renew}=await harness(t,{mode:'live'}),started=now.value;
  for(let exchange=0;exchange<960;exchange++){
    now.value=started+exchange*30000;renew();
    c.heartbeat({screen:'b',clientId:'chat-idle-soak',visible:true});
    c.presence({clientId:'camera-1',present:false});
    const before=llm.calls,pending=c.tick();await pump(t,()=>!c.idleController);await pending;
    assert.equal(llm.calls-before,3);assert.equal(c.nextIdleAt,now.value+30000);
    await c.tick();assert.equal(llm.calls-before,3,'组间等待不能补发积压闲聊');
    assert.equal(c.roleCalls.size,0);assert.equal(llm.active,null);assert.equal(c.job,null);
    assert.ok(c.idleHistory.length<=64);assert.ok(c.messages.length<=16);assert.ok(c.events.length<=100);
    llm.history.length=0;
  }
  now.value=started+8*60*60*1000;
  assert.equal(c.idleTurn,960);assert.equal(c.idleHistory.length,64);assert.equal(c.images.size,0);
  t.diagnostic(JSON.stringify({kind:'accelerated-idle',virtualHours:8,exchanges:c.idleTurn,modelCalls:llm.calls,history:c.idleHistory.length,messages:c.messages.length,events:c.events.length}));
});


test('完整五官输入严格验证，规范副本进入任务和档案但不重复进入提示词与消息', async t => {
  const { c, store, llm } = await harness(t, { mode: 'live' });
  for (const facialFeatures of [{version: 1, points: []}, {version: 2, points: Array(478).fill([0,0,0])}, false]) {
    await assert.rejects(c.accept({...observation(),facialFeatures},{synthetic:true}));
    assert.equal(c.serial,0);assert.equal(c.job,null);
  }
  const facialFeatures=syntheticFacialFeatures(),expected=validateFacialFeatures(facialFeatures);
  await c.accept({...observation(),facialFeatures},{synthetic:true});
  assert.deepEqual(c.job.facialFeatures,expected);
  facialFeatures.points[0][0]+=.01;
  assert.deepEqual(c.job.facialFeatures,expected,'capture input cannot mutate accepted data');
  const pending=await waitAdmission(t,c),artifact=pending.artifact;
  assert.deepEqual(artifact.facialFeatures,expected);
  assert.equal(artifact.compilerVersion,3);
  const measurement=c.messages.find(message=>message.kind==='data');
  assert.deepEqual(Object.keys(measurement.data),['facialLandmarks','eyeDistance','eyeRollDegrees','mouthOpenRatio','noseWidth','relativeNoseDepth']);
  assert.ok(Object.values(measurement.data).every(Number.isFinite),'all six visible measurements must be finite');
  assert.deepEqual(JSON.parse(c.messages.find(message=>message.kind==='code'&&message.language==='json').text),artifact.program,'compact state retains complete visible rule code');
  assert.deepEqual(store.artifacts.at(-1).facialFeatures,expected);
  assert.ok(c.messages.every(message=>!message.facialFeatures&&!message.encoding?.facialFeatures),'landmarks do not multiply across chat history');
  for(const {request} of llm.history)assert.ok(!request.prompt.includes(JSON.stringify(expected.points)),'full mesh must not inflate model context');
  await admit(c,pending);
  assert.equal(c.completed,1);
});

test('完整五官档案的回执拒绝替换、遗漏和降级，旧无五官档案保持兼容', async t => {
  const pending=recoveredPending();pending.artifact.facialFeatures=syntheticFacialFeatures();pending.artifact.compilerVersion=2;
  const { c }=await harness(t,{saved:{pendingAdmission:pending,serial:4,running:true}});
  assert.deepEqual(c.job.facialFeatures,validateFacialFeatures(pending.artifact.facialFeatures));
  const changed=structuredClone(pending.artifact.facialFeatures);changed.points[0][0]+=.01;
  for(const facialFeatures of [changed,null]){
    const world=new World(),value={...pending.artifact,facialFeatures,compilerVersion:facialFeatures?2:1};
    const item=world.addArtifact(value);
    await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
    await assert.rejects(c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'}),/与本轮作品不一致/);
  }
  await admit(c,pending);assert.equal(c.completed,1);
});

test('screen state projects heavy artifact fields while archived evidence and world revision remain intact', async t => {
  const pending=recoveredPending();Object.assign(pending.artifact,{modelTrace:[{prompt:'full proof'}],runtimeSources:{runtime:'full runtime'},facialFeatures:syntheticFacialFeatures(),compilerVersion:2});
  const { c }=await harness(t,{saved:{pendingAdmission:pending,latestArtifact:pending.artifact,serial:4,running:true}});
  const first=c.state();
  for(const artifact of [first.latestArtifact,first.pendingAdmission.artifact]){
    for(const key of ['source','ruleSource','modelTrace','runtimeSources'])assert.equal(Object.hasOwn(artifact,key),false);
    assert.deepEqual(artifact.facialFeatures,pending.artifact.facialFeatures);
    assert.deepEqual(artifact.program,pending.artifact.program);
  }
  for(const artifact of [c.persisted().latestArtifact,c.persisted().pendingAdmission.artifact]){
    assert.equal(artifact.source,pending.artifact.source);assert.deepEqual(artifact.modelTrace,pending.artifact.modelTrace);
  }
  assert.equal(c.state().worldRevision,first.worldRevision);
  const world=new World();world.addArtifact(pending.artifact);
  await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
  const second=c.state();assert.ok(second.worldRevision>first.worldRevision);
  c.message('review','只变更聊天，不更改世界。');assert.equal(c.state().worldRevision,second.worldRevision);
});

test('编译版本恢复保留旧未标档案',async t=>{
  const legacy=recoveredPending();legacy.artifact.facialFeatures=syntheticFacialFeatures();delete legacy.artifact.compilerVersion;
  const old=await harness(t,{saved:{pendingAdmission:legacy,latestArtifact:legacy.artifact,serial:4,running:true}});
  assert.equal(old.c.pendingAdmission.artifact.compilerVersion,2);
  assert.equal(old.c.latestArtifact.compilerVersion,2);
  await admit(old.c,old.c.pendingAdmission);assert.equal(old.c.completed,1);
});

test('新版编译版本接入回执拒绝降级',async t=>{
  const pending=recoveredPending();pending.artifact.facialFeatures=syntheticFacialFeatures();pending.artifact.compilerVersion=3;
  const {c}=await harness(t,{saved:{pendingAdmission:pending,serial:4,running:true}});
  const world=new World(),item=world.addArtifact({...pending.artifact,compilerVersion:2});
  await c.snapshot({snapshot:world.snapshot(),clientId:'canvas-1',worldEpoch:c.worldEpoch});
  await assert.rejects(c.acknowledge({token:pending.token,artifactId:pending.artifact.id,worldId:item.id,clientId:'canvas-1'}),/compilerVersion/);
  await admit(c,pending);assert.equal(c.completed,1);
});

test('一轮只申请一次独立名额，先发 B 契约，展示期间名额失效时撤销评审许可',async t=>{
  const {c,store}=await harness(t,{mode:'live',overrides:{
    review:()=>({action:'independent',message:'这次保留独立。'})}});
  let calls=0,archive;
  store.round=async record=>{archive=record;};
  c.quotaRunner=async input=>{
    calls++;assert.equal(input.n,5);assert.equal(input.linked,true);
    return {allowed:true,contract:'requires n <= 17'};
  };
  const world=new World();
  for(let i=0;i<5;i++)world.add('orbit',{portIds:['p0']});
  for(let i=0;i<40;i++)world.step(.1);
  c.world=world.snapshot();
  await c.accept(observation(),{synthetic:true});
  await pump(t,()=>!!c.pendingPreview);
  const first=c.messages.findIndex(m=>m.kind==='quota');
  assert.ok(first>=0&&first<c.messages.findIndex(m=>m.role==='review'));
  assert.equal(c.messages[first].card.verdict,'允许独立');
  assert.equal(c.pendingAdmission,null);
  assert.equal(store.artifacts[0].reviewQuota.engine,'truss');
  assert.equal(store.artifacts[0].review.action,'independent');
  world.retire('w001');c.world=world.snapshot();
  await presentPreview(t,c);const pending=await waitAdmission(t,c);
  assert.equal(calls,1);
  assert.notEqual(pending.arrangement.mode,'independent');
  const correction=c.messages.filter(m=>m.kind==='quota').at(-1);
  assert.match(correction.card.title,/复核/);assert.match(correction.card.verdict,/拒绝独立/);
  assert.equal(correction.card.contract,undefined);
  await admit(c,pending);await pump(t,()=>!c.controller);
  assert.deepEqual(archive.quotaHistory.map(q=>q.allowed),[true,false]);
});

test('原生程序不可用时B明确回退，拒绝主动独立不会封死无接口时的被动独立',async t=>{
  const {c}=await harness(t);
  c.quotaRunner=()=>{throw Error('executable missing');};
  const world=new World();world.add('orbit',{portIds:[]});c.world=world.snapshot();
  await c.accept(observation(),{synthetic:true});
  const pending=await waitAdmission(t,c);
  const card=c.messages.find(m=>m.kind==='quota').card;
  assert.match(card.title,/JavaScript 回退/);assert.match(card.verdict,/拒绝独立/);
  assert.equal(pending.arrangement.mode,'independent');
  assert.match(pending.arrangement.message,/没有可用接法/);
});
