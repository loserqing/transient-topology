import './style.css';
import { CATALOG } from './artworks/catalog.js';
import orbitSource from './artworks/orbit.js?raw';
import traverseSource from './artworks/traverse.js?raw';
import membraneSource from './artworks/membrane.js?raw';
import mathSource from './artworks/math.js?raw';
import { WorkRunner } from './runtime/WorkRunner.js';
import { World, MAX_RESIDENTS } from './world.js';
import { createCanvases } from './renderer.js';

const $ = id => document.getElementById(id);
const SOURCES = { orbit: orbitSource, traverse: traverseSource, membrane: membraneSource };
const META = Object.fromEntries(CATALOG.map(work => [work.id, work]));
const SESSION_KEY = 'human-system.c.session.v1';
const CHECKPOINT_KEY = 'human-system.c.checkpoint.v1';
const PHASES = { birth: '接入中', active: '运行', dissolving: '解体中', archived: '已归档' };
let world, selected, nextKind = 'orbit', solo = false;
let paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
let exhibition = new URLSearchParams(location.search).get('view') === 'exhibition';
let runners = new Map(), frames = new Map(), failures = new Map(), uiElapsed = 0;
let optionSignature = '', currentSourceId = '';

function notify(message) { $('status').textContent = message; }
function initialWorld() {
  const created = new World();
  ['orbit','traverse','membrane','traverse','orbit','membrane'].forEach((kind,i) => {
    created.add(kind,{seed:[1739,8127,3261,9171,5013,7297][i],source:SOURCES[kind]});
  });
  // A populated study opens as a composition; subsequent arrivals visibly grow.
  for (let i = 0; i < 50; i++) created.step(.1);
  return created;
}

function parseSnapshot(text) {
  if (typeof text !== 'string' || text.length > 2_000_000) throw new Error('档案超过 2 MB');
  return new World(JSON.parse(text));
}
function store(key, snapshot) {
  try { localStorage.setItem(key, JSON.stringify(snapshot)); return true; }
  catch { notify('浏览器存储不可用，请使用“导出”保存文件。'); return false; }
}
function installWorld(candidate) {
  for (const runner of runners.values()) runner.dispose();
  world = candidate; runners = new Map();frames = new Map();failures = new Map();
  selected = world.active[0]?.id || world.items.at(-1)?.id;
  optionSignature = '';currentSourceId = '';syncRunners();refreshUI();
}

function ensureRunner(item) {
  if (runners.has(item.id)) return runners.get(item.id);
  const owner = world;
  const runner = new WorkRunner({
    kind:item.kind,seed:item.seed,inherited:item.inherited,
    onError(error,failedRunner) {
      if (owner !== world) return;
      failures.set(item.id,error.message);
      if (failedRunner.geometry) { frames.set(item.id,failedRunner.geometry);world.storeFragments(item.id,failedRunner.geometry); }
      world.retire(item.id);
      notify(`${item.id.toUpperCase()} 已停止：计算结果异常，其他个体继续运行。`);
      refreshUI();
    },
  });
  runners.set(item.id,runner);runner.setPaused(paused);
  runner.ready.then(() => {
    if (owner !== world) return;
    frames.set(item.id,runner.geometry);
    runner.evaluateOnce({time:Math.max(0,world.time-item.bornAt),dt:0,signals:world.signals(item.id),preview:item.id===selected});
  }).catch(() => {});
  return runner;
}

function syncRunners() {
  for (const id of failures.keys()) if (!world.get(id)) failures.delete(id);
  const needed = new Set(world.active.map(item => item.id));
  if (selected && world.get(selected)) needed.add(selected);
  for (const [id,runner] of runners) {
    if (!needed.has(id)) {runner.dispose();runners.delete(id);frames.delete(id);}
  }
  for (const id of needed) ensureRunner(world.get(id));
}

function select(id) {
  if (!world.get(id)) return;
  selected = id;syncRunners();refreshUI();
  const item=world.get(id);
  runners.get(id)?.evaluateOnce({time:Math.max(0,world.time-item.bornAt),dt:0,signals:world.signals(id),preview:true});
}

function retire(id = selected) {
  const item = world.get(id);
  if (!item || !['active','birth'].includes(item.phase)) return false;
  const frame = frames.get(id);
  if (frame) world.storeFragments(id,frame);
  world.retire(id);refreshUI();
  notify(`${id.toUpperCase()} 正在解体，留下的结构将参与下一次生成。`);
  return true;
}

function add(kind = nextKind) {
  // Capture the departing resident before the world's admission policy retires it.
  const residents = world.items.filter(item => ['active','birth'].includes(item.phase));
  if (residents.length >= MAX_RESIDENTS) {
    const oldest = residents[0];
    if (frames.has(oldest.id)) world.storeFragments(oldest.id,frames.get(oldest.id));
  }
  const inherited = world.fragments.slice(-6).map(f => ({
    id:f.id,from:f.sourceId,x:f.localX,y:f.localY,tone:f.tone,r:f.r,shape:f.shape,
  }));
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  const item = world.add(kind,{seed,inherited,source:SOURCES[kind]});
  selected = item.id;syncRunners();refreshUI();
  notify(`${item.id.toUpperCase()} 接入 · ${META[kind].title}${inherited.length ? ` · 继承 ${inherited.length} 个局部结构` : ''}`);
  return item;
}

function tick(dt) {
  if (!paused && !document.hidden) {
    world.step(dt);
    for (const [id,runner] of runners) {
      const item = world.get(id); if (!item) continue;
      if (runner.geometry) frames.set(id,runner.geometry);
      runner.step({time:Math.max(0,world.time-item.bornAt),dt,signals:world.signals(id),preview:id===selected});
    }
  }
  // Initialization still becomes visible when reduced-motion begins paused.
  for (const [id,runner] of runners) if (runner.geometry) frames.set(id,runner.geometry);
  uiElapsed += dt;
  if (uiElapsed > .25) {uiElapsed=0;syncRunners();refreshUI();}
}

function refreshUI() {
  const signature = world.items.map(item=>`${item.id}:${item.phase}`).join('|');
  if (signature !== optionSignature) {
    optionSignature = signature;
    $('work-select').replaceChildren(...world.items.map(item => {
      const option = document.createElement('option');option.value=item.id;
      option.textContent=`${item.id.toUpperCase()} / ${META[item.kind].title}${item.phase==='archived'?' · 归档':''}`;
      return option;
    }));
  }
  $('work-select').value = selected || '';
  const item = world.get(selected);
  $('selected-id').textContent = item?.id.toUpperCase() || '—';
  $('selected-title').textContent = item ? META[item.kind].title : '等待个体';
  $('selected-phase').textContent = failures.has(selected) ? '运行异常' : PHASES[item?.phase] || '—';
  $('selected-seed').textContent = item?.seed ?? '—';
  $('selected-description').textContent = item ? META[item.kind].description + (item.inherited.length ? ` 含 ${item.inherited.length} 个继承结构。` : '') : '接入一个个体，让系统重新开始。';
  $('retire-button').disabled = !item || !['active','birth'].includes(item.phase);
  $('export-specimen').disabled = !item;
  $('source-button').disabled = !item;
  if (item?.id !== currentSourceId) {
    currentSourceId = item?.id;
    $('source-code').textContent = item ? (item.source || SOURCES[item.kind]) : '';
  }
  $('active-count').textContent = world.items.filter(item => ['birth','active'].includes(item.phase)).length;
  $('link-count').textContent = world.connections.length;
  $('archive-count').textContent = world.items.filter(item => item.phase==='archived').length;
  $('pause-button').textContent = paused ? '继续' : '暂停';
  $('pause-button').setAttribute('aria-pressed',String(paused));
  $('mode-button').textContent = solo ? '返回系统' : '独立观看';
  $('view-label').textContent = solo ? '个体 / SPECIMEN' : '系统 / SYSTEM';
  $('stage-note').textContent = solo ? '相同的类与种子 · 独立运行' : '缓慢漂移 · 连接牵引 · 近距避让';
  $('world-rule').textContent = `手写研究样本 · ${MAX_RESIDENTS} 位常驻，后来者触发解体。`;
}

function setPaused(value) {
  paused = value;for(const runner of runners.values()) runner.setPaused(paused);
  refreshUI();notify(paused ? '系统时间已暂停。' : '系统继续运行。');
}
function setExhibition(value) {
  exhibition=value;document.body.classList.toggle('exhibition',value);
  $('leave-exhibit').hidden=!value;
}
function download(filename, value) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download=filename;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

let restored = false;
try { const text = localStorage.getItem(SESSION_KEY);if(text){world=parseSnapshot(text);restored=true;} }
catch { notify('上次会话无法恢复，已建立新的研究样本。'); }
world ||= initialWorld();
installWorld(world);
setExhibition(exhibition);

const canvases=createCanvases({
  host:$('world-canvas'),previewHost:$('preview-canvas'),tick,onSelect:select,
  read:()=>({world,frames,selected,solo,exhibition,paused,selectedSeed:world.get(selected)?.seed,previewTime:Math.max(0,world.time-(world.get(selected)?.bornAt||0)),preview:runners.get(selected)?.previewGeometry}),
});

$('work-select').addEventListener('change',event=>select(event.target.value));
document.querySelectorAll('[data-kind]').forEach(button=>button.addEventListener('click',()=>{
  nextKind=button.dataset.kind;
  document.querySelectorAll('[data-kind]').forEach(other=>other.setAttribute('aria-pressed',String(other===button)));
}));
$('add-button').addEventListener('click',()=>add());
$('retire-button').addEventListener('click',()=>retire());
$('pause-button').addEventListener('click',()=>setPaused(!paused));
$('mode-button').addEventListener('click',()=>{solo=!solo;refreshUI();});
$('exhibit-button').addEventListener('click',()=>setExhibition(true));
$('leave-exhibit').addEventListener('click',()=>setExhibition(false));
document.addEventListener('keydown',event=>{if(event.key==='Escape')setExhibition(false);});
$('source-button').addEventListener('click',()=>{
  const show=$('source-panel').hidden;$('source-panel').hidden=!show;
  $('source-button').setAttribute('aria-expanded',String(show));
  $('source-button').textContent=show?'收起类代码 ↙':'查看类代码 ↗';
});
$('save-button').addEventListener('click',()=>{
  if(store(CHECKPOINT_KEY,world.snapshot()))notify('世界已保存：时间、个体、连接与余迹。');
});
$('restore-button').addEventListener('click',()=>{
  try {
    const text=localStorage.getItem(CHECKPOINT_KEY);
    if(!text){notify('还没有保存的世界。');return;}
    const candidate=parseSnapshot(text);installWorld(candidate);notify('已恢复保存的世界。');
  } catch {notify('保存的档案无效，当前世界保持不变。');}
});
$('export-world').addEventListener('click',()=>{
  download('human-system-world.json',world.snapshot());notify('已导出世界记录，可在本实验台重新导入。');
});
$('export-specimen').addEventListener('click',()=>{
  const item=world.get(selected);if(!item)return;
  download(`${item.id}-specimen.json`,{
    format:'human-system/specimen',version:1,provenance:'handwritten-reference',
    id:item.id,kind:item.kind,seed:item.seed,inherited:item.inherited,
    time:Math.max(0,world.time-item.bornAt),signals:{pullX:0,pullY:0,coupling:0,phase:0},
    files:{[`${item.kind}.js`]:item.source||SOURCES[item.kind],'math.js':mathSource},
  });notify('已导出小样的类代码、依赖、种子与独立运行状态。');
});
$('import-world').addEventListener('change',async event=>{
  const file=event.target.files[0];if(!file)return;
  try {
    if(file.size>2_000_000)throw new Error('档案过大');
    const candidate=parseSnapshot(await file.text());installWorld(candidate);
    notify('已导入世界记录。档案中的源代码仅用于查阅。');
  } catch {notify('导入失败：档案无效或超出预算，当前世界保持不变。');}
  event.target.value='';
});
window.addEventListener('pagehide',()=>store(SESSION_KEY,world.snapshot()));
document.addEventListener('visibilitychange',()=>{if(document.hidden)store(SESSION_KEY,world.snapshot());});
notify(restored?'已恢复上次会话。':'六个手写研究样本已接入。点击个体，查看它的独立形态。');

// Development instrumentation is omitted from production builds.
if(import.meta.env.DEV){
  window.__C_SCREEN__={
    snapshot:()=>world.snapshot(),
    inspect:()=>({time:world.time,selected,solo,paused,failures:[...failures],runners:[...runners].map(([id,r])=>({id,ready:r.initialized,failed:r.failed,nodes:r.geometry?.nodes.length})),preview:runners.get(selected)?.previewGeometry,frame:frames.get(selected)}),
    add,retire,select,pause:setPaused,
    restore:value=>{const candidate=new World(value);installWorld(candidate);},
    reset:()=>installWorld(initialWorld()),
    testFault:async(kind)=>{
      const started=performance.now();
      let resolveError;
      const result=new Promise(resolve=>{resolveError=resolve;});
      const runner=new WorkRunner({kind,seed:42,allowTestFixtures:true,frameTimeoutMs:300,
        onError:error=>resolveError({failed:true,error:error.message,elapsed:performance.now()-started})});
      try {
        await runner.ready;runner.step({time:1,dt:.025,signals:{},preview:true});
        return await result;
      } finally {runner.dispose();}
    },
  };
}
if(import.meta.hot){
  import.meta.hot.dispose(()=>{store(SESSION_KEY,world.snapshot());canvases.dispose();for(const runner of runners.values())runner.dispose();});
}
