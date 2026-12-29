import './composition-study.css';
import { World } from './world.js';
import { makeProgram, FAMILIES, compileProgram } from './generation/index.js';
import { ExhibitionSession } from './runtime/exhibition-session.js';
import { createCanvases } from './renderer.js';
import { drawGeometry, ART_BACKGROUND } from './drawing.js';
import { createPreviewFraming } from './screens/preview-framing.js';
import { PreviewPresentation } from './screens/preview-presentation.js';
import { createFaceFormation, drawFaceFormation } from './screens/face-formation.js';
import { assemblyRole } from './assembly-layout.js';
import { syntheticFacialFeatures } from '../tests/fixtures/facial-features.js';

// This page exercises production World/Workers/drawing. It neither opens a
// camera nor connects to the exhibition server, and makes no model claims.
const $ = id => document.getElementById(id), params = new URLSearchParams(location.search);
const errors = [], admissions = [], samples = [], clock = new PreviewPresentation();
let sequence = 0, epoch = 0, paused = false, pending, last = 0, disposed = false;
const full = params.get('view') === 'full';
if(full)document.body.classList.add('full-view');
const session = new ExhibitionSession({clientId:'composition-rehearsal',isLeader:()=>true,api:async()=>({ok:true}),onError:error=>errors.push(error.message)});
const specimenCanvas = $('specimen'), specimenCtx = specimenCanvas.getContext('2d');
const planFamilies = ['radial','mesh','rack','ring','weave','gear','bridge','register','islands','switchboard','chain','branch'];
function artifact() {
  const n = ++sequence, seed = Math.imul(n,2654435761)>>>0;
  const face = Array.from({length:32},(_,i)=>{const angle=i*Math.PI/16;return{x:Math.cos(angle)*(.43+.024*Math.sin(angle*3+n)),y:Math.sin(angle)*.61};});
  const facialFeatures = syntheticFacialFeatures({mouthOpen:.03+(n%5)*.012,eyeTilt:(n%9)-4,
    width:.86+(n%7)*.018,noseDepth:-.12-(n%4)*.025});
  const program = makeProgram(seed,{family:planFamilies[(n-1)%planFamilies.length],face});
  // Membranes are existing, checked operations, included as explicit rehearsal
  // choices, never inferred from the face or claimed as model output.
  if(['radial','ring','gear','bridge'].includes(program.family))program.operations.push({op:'membrane',nodes:[0,2,4,6],tone:1+(n%3)});
  const built = compileProgram(program,{seed,face,facialFeatures,provenance:'rehearsal'});
  return {id:`study-${String(n).padStart(6,'0')}`,jobId:`synthetic-${n}`,version:1,seed,face,facialFeatures,
    compilerVersion:built.compilerVersion,program:built.program,provenance:{type:'rehearsal'},built};
}
function eligible(world) {
  return world.active.filter(item=>['birth','active'].includes(item.phase)&&item.arrangement?.mode!=='independent'
    && world.connections.filter(edge=>edge.a===item.id||edge.b===item.id).length<3);
}
function proposal(world,mode) {
  const candidates=eligible(world);
  if(mode==='independent')return{mode,targets:[]};
  if(mode==='cluster')return{mode,targets:candidates.length?[candidates.at(-1).id]:[]};
  if(candidates.length<2)return{mode:'cluster',targets:candidates.map(item=>item.id)};
  // The preset bridge spans the most separated eligible pair. Production
  // makes this bounded choice in the arrangement agent, not this demo helper.
  let pair=[candidates[0],candidates[1]],distance=-1;
  for(let i=0;i<candidates.length;i++)for(let j=i+1;j<candidates.length;j++){
    const d=Math.hypot(candidates[i].x-candidates[j].x,candidates[i].y-candidates[j].y);
    if(d>distance){distance=d;pair=[candidates[i],candidates[j]];}
  }
  return{mode,targets:pair.map(item=>item.id)};
}
function populate(count) {
  sequence=0;const world=new World();
  for(let i=0;i<count;i++){
    const art=artifact(),mode=i===4?'independent':i%5===3?'bridge':'cluster';
    const arrangement=mode==='cluster'?{mode,targets:[]}:proposal(world,mode);
    const item=world.addArtifact(art,arrangement);world.setPorts(item.id,art.built.create().geometry().ports);
    for(let k=0;k<30;k++)world.step(.1);
  }
  for(let k=0;k<60;k++)world.step(.1);
  session.updateState({world:world.snapshot(),worldEpoch:++epoch,worldPaused:paused});
  next();
}
function next() {
  const art=artifact(),work=art.built.create(),framing=createPreviewFraming(work);
  pending={art,work,time:0,drawnAt:null,framing:framing.solo,
    formation:createFaceFormation({artifact:art,work,framing}),formationTime:0,formationState:null,
    arrangement:proposal(session.world,$('arrangement').value),admitted:false,admittedAt:null};
  clock.reset(art.id);$('arrangement').disabled=false;
  $('specimen-id').textContent=art.id.replace('study-','');
  const definition=FAMILIES.find(item=>item.id===art.program.family);
  $('specimen-title').textContent=definition.title;
  $('formation').textContent='合成五官取样跨区归并、量化为机械关节；同一份抽象结构在左侧独立运行，再进入右侧整体。';
  $('program').textContent=JSON.stringify(art.program,null,2);showProposal();
}
function showProposal() {
  const {mode,targets}=pending.arrangement;
  $('proposal').textContent=mode==='independent'?'保留间隔，独立运行':`${mode==='bridge'?'跨接两个安装位置':'贴近已有构件'}${targets.length?' · '+targets.join(' / '):' · 建立起点'}`;
  $('consequence').textContent=mode==='independent'?'不建立外部连接；受控机构也使用自己的时钟。':mode==='bridge'?'以中型跨接件参与构图；两条实际连线改变许可的传递路线。':'按当前主次分配尺寸与固定安装位；接入后，受控机构参与轮流推进。';
}
function admit(now) {
  if(pending.admitted||!clock.ready())return;
  const item=session.world.addArtifact(pending.art,pending.arrangement);
  session.world.setPorts(item.id,pending.work.geometry().ports);
  pending.admitted=true;pending.admittedAt=now;pending.itemId=item.id;$('arrangement').disabled=true;
  admissions.push({artifact:pending.art.id,itemId:item.id,visibleMs:clock.visibleMs,frames:clock.frames,mode:pending.arrangement.mode,role:assemblyRole(item),programMatches:JSON.stringify(item.program)===JSON.stringify(pending.art.program)});
  if(admissions.length>64)admissions.shift();
}
populate([1,6,12,18].includes(Number(params.get('count')))?Number(params.get('count')):6);
$('population').value=String(session.world.active.length);
const view=createCanvases({host:$('world'),exhibition:true,frameRate:30,maxPixels:2600000,
  read:()=>({world:session.world,frames:session.frames,exhibition:true,paused}),
  tick(dt){if(!document.hidden&&!paused)session.tick(dt);},onError:error=>errors.push(error.message)});
function animate(now) {
  if(disposed)return;requestAnimationFrame(animate);
  const dt=Math.min(.1,last?(now-last)/1000:0);last=now;
  if(document.hidden||paused){clock.interrupt();pending.drawnAt=null;return;}
  if(!full){
    const rect=specimenCanvas.getBoundingClientRect(),clip=document.querySelector('.specimen').getBoundingClientRect();
    const visible=rect.top>=Math.max(0,clip.top)&&rect.bottom<=Math.min(innerHeight,clip.bottom)
      &&rect.left>=Math.max(0,clip.left)&&rect.right<=Math.min(innerWidth,clip.right);
    specimenCtx.fillStyle=ART_BACKGROUND;specimenCtx.fillRect(0,0,580,580);
    if(pending.formation&&pending.formationTime<pending.formation.duration){
      if(visible)pending.formationTime=Math.min(pending.formation.duration,pending.formationTime+dt);
      pending.formationState=drawFaceFormation(specimenCtx,pending.formation,pending.formationTime);
      clock.interrupt();pending.drawnAt=null;
    }else{
      pending.formationState=null;
      if(!pending.admitted)clock.tick({token:pending.art.id,now,visible,drawnAt:pending.drawnAt});
      pending.time+=dt;pending.work.update({time:pending.time});
      drawGeometry(specimenCtx,pending.work.geometry(),{...pending.framing,time:pending.time,seed:pending.art.seed,fibers:8});
      pending.drawnAt=now;
    }
    if(clock.ready())admit(now);
    if(pending.admitted&&now-pending.admittedAt>16000)next();
  }
  if(now-(animate.uiAt||0)>400){
    animate.uiAt=now;
    $('progress').style.width=`${pending.admitted?100:Math.min(100,clock.visibleMs/80)}%`;
    $('phase').textContent=pending.admitted?`已接入 ${pending.itemId} · 原程序和独立小样保持一致`:
      pending.formationState?pending.formationState.label:`先完整呈现小样 · ${(clock.visibleMs/1000).toFixed(1)} / 8 秒`;
    $('world-count').textContent=`${session.world.active.length} 构件 / ${session.world.connections.length} 连接`;
    const stats={...view.getStats(),workers:session.runners.size,works:session.world.active.length};
    samples.push(stats);if(samples.length>90)samples.shift();
    $('stats').textContent=`${stats.fps} FPS / ${stats.drawCpuMs} ms / ${stats.workers} workers`;
  }
}
requestAnimationFrame(animate);
$('population').onchange=event=>populate(Number(event.target.value));
$('arrangement').onchange=()=>{pending.arrangement=proposal(session.world,$('arrangement').value);showProposal();};
$('next').onclick=next;
$('pause').onclick=()=>{paused=!paused;session.state.worldPaused=paused;$('pause').textContent=paused?'继续':'暂停';};
const cleanup=()=>{disposed=true;void view.dispose();session.dispose();};
window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
window.compositionStudy={session,view,errors,admissions,samples,populate,next,get pending(){return pending;},get clock(){return clock;}};
