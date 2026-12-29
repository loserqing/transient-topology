import { TopologyExposure } from './topology-exposure.js';
import './c-light-demo.css';
import { ExhibitionSession } from './runtime/exhibition-session.js';
import { createCanvases } from './renderer.js';
import { LightRehearsal, rehearsalWorld } from './demo/light-rehearsal.js';
import { assemblyGroups } from './demo/assembly-groups.js';
import { faultAt } from './topology-fault.js';
import { AmbientFaultController } from './ambient-fault.js';
import { TopologySynth } from './audio/synth.js';
import { WorldSoundPolicy } from './audio/world-policy.js';
import { World } from './world.js';

// Standalone visual trial: no API connection, camera, persistence or LLM calls.
const $=id=>document.getElementById(id),params=new URLSearchParams(location.search);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let look=['original','white','field','exposure'].includes(params.get('look'))?params.get('look'):reduced.matches?'white':'field';
let holdPopulation=look==='exposure';
let paused=false,disposed=false,epoch=0,sequence,view,soundEnabled=false,uiAt=0,failure='',groupView;
const exposure=new TopologyExposure({firstAfter:1.5});
let exposureFrame=null;
let ambient,ambientCut,ambientEvent,ambientIds=new Set();
const errors=[],samples=[];
const session=new ExhibitionSession({clientId:'light-demo',isLeader:()=>true,api:async()=>({ok:true}),
  worldFactory:snapshot=>new World(snapshot,{motionProfile:'scored'}),onError:error=>fail(error)});
const synth=new TopologySynth({onStatus:status=>{
  if(status.error){$('sound').textContent='声音未就绪 · 重试';$('sound').title=status.error;}
}});
const sound=new WorldSoundPolicy({scene:scene=>synth.setScene(scene),cue:cue=>synth.cue({...cue,source:'c-light-demo'})});
function fail(error){failure=error?.message||String(error);errors.push(failure);if(errors.length>16)errors.shift();
  $('loading').hidden=false;$('loading').dataset.error='true';$('loading').textContent=`画布未就绪：${failure}`;sound.interrupt();synth.setActive(false);}
function populate(count){
  const world=rehearsalWorld(count);
  session.updateState({world:world.snapshot(),worldEpoch:++epoch,worldPaused:paused});
  sequence=new LightRehearsal(session.world,count);$('population').value=String(count);sound.interrupt();
  ambient=new AmbientFaultController({seed:0x74504f+count});ambientCut=null;ambientEvent=null;ambientIds=new Set();
  $('loading').hidden=false;$('loading').textContent='正在装配结构';failure='';delete $('loading').dataset.error;
}
function syncSound(){
  const eligible=!disposed&&!document.hidden&&!paused&&!failure&&soundEnabled;
  synth.setActive(eligible);
  // A fresh local presentation state is intentional: no fake server heartbeat.
  sound.update({state:{worldEpoch:epoch,worldPaused:paused},world:session.world,eligible,clientId:'light-demo'});
}
function setLook(value){
  if(look!==value){exposure.reset();exposureFrame=null;}
  look=value;if(look==='exposure')holdPopulation=true;
  $('trial-note').textContent=holdPopulation?'对照沿用同一批构件。可先打开声音，再切换到阈值显影。':'局部显色与偶发色场穿插在运行中；约每 30 秒更替一次。';
  for(const button of document.querySelectorAll('[data-look]'))button.setAttribute('aria-pressed',String(button.dataset.look===look));
  $('world').setAttribute('aria-label',look==='original'?'原版彩色机械拓扑动态画布':'白色机械拓扑动态画布');
}
function groups(){
  const world=session.world;
  if(groupView?.world!==world||groupView.revision!==world.revision){
    const summary=assemblyGroups(world);
    groupView={world,revision:world.revision,spineEdges:new Set(summary.crossEdgeIds),
      count:summary.groups.filter(group=>group.memberIds.length).length};
  }
  return groupView;
}
function faultDescription(fault){
  const reasons={'local-admission':'局部接入','local-link-change':'局部换接','unchanged':'连接保持',
    'component-split':'连接分组改变','multiple-links-removed':'多条连接拆除','components-bridged':'重新跨接机构',
    'cycle-closed':'新回路闭合','reorganization-cooldown':'局部重组'};
  return `${reasons[fault.reason]||'连接更新'} · ${fault.level==='full'?'色场错切':'局部显色'}`;
}
function togglePause(){paused=!paused;session.state.worldPaused=paused;session.tick(0);$('pause').textContent=paused?'继续':'暂停';$('pause').setAttribute('aria-pressed',String(paused));syncSound();}
function stage(){document.body.dataset.stage=String(document.body.dataset.stage!=='true');}
populate([6,12,18].includes(Number(params.get('count')))?Number(params.get('count')):18);setLook(look);
if(params.get('view')==='full')document.body.dataset.stage='true';
view=createCanvases({host:$('world'),exhibition:true,frameRate:30,maxPixels:2600000,observeMotion:true,
  read:()=>{const enabled=look==='field'&&!reduced.matches&&!paused&&!document.hidden;
    const topology=enabled?faultAt(session.world.time,sequence.fault):null;
    const actual=topology?.active;
    const fault=actual?topology:enabled?ambientCut:null;
    return {world:session.world,exposure:look==='exposure'?exposureFrame:null,frames:session.frames,exhibition:true,paused:paused||document.hidden,
      framing:look==='original'?'immersive':'field',visualStyle:look==='original'?'original':'mono',
      spineEdges:groups().spineEdges,
      pigmentIds:fault?.active&&fault.visualStyle==='fault'?(actual?sequence.pigmentIds:ambientIds):undefined,
      pigmentStyle:'fault',inverted:Boolean(fault?.inverted),fault:fault?.fault||null,
      background:fault?.background||'#000000'};},
  tick(dt){
    if(disposed)return;
    if(!document.hidden){session.tick(paused?0:dt);if(!paused&&(!holdPopulation||sequence.event))sequence.update(session.frames,{lastFullAt:ambient.lastFullAt});}
    ambientCut=ambient.update(session.world,{frames:session.frames,visible:!document.hidden,paused,
      reducedMotion:reduced.matches,blocked:look!=='field'||Boolean(sequence.event)||Boolean(failure),lastFullAt:sequence.lastFullAt});
    if(ambient.event!==ambientEvent){ambientEvent=ambient.event;ambientIds=new Set(ambientEvent?.affectedIds||[]);}
    exposureFrame=exposure.update(session.world,session.frames,{blocked:look!=='exposure'||reduced.matches
      ||paused||document.hidden||Boolean(failure||sequence.event)
      ||session.world.active.some(item=>item.phase!=='active'||!session.frames.has(item.id))});
    syncSound();
    const now=performance.now();if(now-uiAt<300)return;uiAt=now;
    const stats=view?.getStats();if(stats){samples.push({...stats,count:session.world.active.length});if(samples.length>60)samples.shift();}
    $('event-label').textContent=paused?'已暂停':exposureFrame?'阈值显影':ambientCut?.active?'运行瞬变':sequence.label;
    $('event-detail').textContent=look==='exposure'?'同一批构件 · 断开、接合、退隐':sequence.fault&&look==='field'&&session.world.time-sequence.fault.at<6
      ?faultDescription(sequence.fault):sequence.event?'同一机构组中的消解与接入':holdPopulation?'构件已锁定 · 切换样式对照':`运行许可沿实际连接传递 · 下次更替 ${Math.max(0,Math.ceil(sequence.nextAt-session.world.time))} 秒`;
    $('scene-count').textContent=`${groups().count} 机构组 / ${session.world.active.filter(i=>i.phase!=='dissolving').length} 构件 / ${session.world.connections.length} 连接`;
    $('cycle').disabled=paused||Boolean(sequence.event)||Boolean(failure);
    $('stats').textContent=stats?`${stats.fps} FPS`:'载入中';
  },
  onDrawn(ids,visual){if(disposed)return;if(ids.length&&!failure)$('loading').hidden=true;
    if(!document.hidden&&!paused)sound.drawn(ids,sequence.pending,visual);},
  onError:fail,
});
for(const button of document.querySelectorAll('[data-look]'))button.onclick=()=>setLook(button.dataset.look);
$('population').onchange=event=>populate(Number(event.target.value));
$('cycle').onclick=()=>{if(!paused)sequence.begin();};
$('pause').onclick=togglePause;$('stage').onclick=stage;$('leave-stage').onclick=stage;
$('sound').onclick=async()=>{
  if(soundEnabled){soundEnabled=false;sound.interrupt();syncSound();}
  else{$('sound').disabled=true;const unlocked=await synth.unlock();$('sound').disabled=false;
    if(disposed)return;soundEnabled=unlocked;syncSound();}
  $('sound').textContent=soundEnabled?'声音：开':synth.status.error?'声音未就绪 · 重试':'声音：关';
  $('sound').setAttribute('aria-pressed',String(soundEnabled));
};
function key(event){if(event.target.matches('button,select,input,textarea')||event.metaKey||event.ctrlKey||event.altKey)return;
  if(event.key.toLowerCase()==='h')stage();if(event.code==='Space'){event.preventDefault();togglePause();}}
function visibility(){sound.interrupt();exposure.reset();exposureFrame=null;ambient.update(session.world,{frames:session.frames,visible:!document.hidden,paused,blocked:true});syncSound();}
function cleanup(){if(disposed)return;disposed=true;document.removeEventListener('keydown',key);document.removeEventListener('visibilitychange',visibility);
  sound.interrupt();synth.dispose();session.dispose();void view.dispose();}
document.addEventListener('keydown',key);document.addEventListener('visibilitychange',visibility);
window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
window.cLightDemo={session,view,errors,samples,synth,populate,setLook,get sequence(){return sequence;},get ambient(){return ambient;},get look(){return look;},get paused(){return paused;},get exposure(){return exposureFrame;}};
