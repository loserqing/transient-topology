import { makeProgram, compileProgram } from '../generation/index.js';
import { assemblyRole } from '../assembly-layout.js';
import { syntheticFacialFeatures } from '../../tests/fixtures/facial-features.js';
import { createAssemblyWorld, assemblyProposal } from './assembly-groups.js';
import { captureTopology, classifyTopologyChange, faultDuration } from '../topology-fault.js';

const families=['aperture','fold','simplicial','cellular','junction','mesh','rack','weave','gear','register',
  'lattice3d','switchboard','chain','branch','radial','bridge','ring','islands'];
/** Explicit rehearsal inputs, not recorded visitors or model decisions. */
export function rehearsalArtifact(n){
  const seed=Math.imul(n,2654435761)>>>0;
  const face=Array.from({length:32},(_,i)=>{const a=i*Math.PI/16;return{x:Math.cos(a)*(.43+.024*Math.sin(a*3+n)),y:Math.sin(a)*.61};});
  const facialFeatures=syntheticFacialFeatures({mouthOpen:.03+(n%5)*.012,eyeTilt:(n%9)-4,width:.86+(n%7)*.018,noseDepth:-.12-(n%4)*.025});
  const program=makeProgram(seed,{family:families[(n-1)%families.length],face});
  if(['radial','ring','gear','bridge'].includes(program.family))program.operations.push({op:'membrane',nodes:[0,2,4,6],tone:1+n%3});
  const built=compileProgram(program,{seed,face,facialFeatures,provenance:'rehearsal'});
  return {artifact:{id:`light-${String(n).padStart(6,'0')}`,jobId:`synthetic-light-${n}`,version:1,
    seed,face,facialFeatures,compilerVersion:built.compilerVersion,program:built.program,provenance:{type:'rehearsal'}},
    ports:built.create().geometry().ports};
}
export function addRehearsal(world,n,replacementHint){
  const {artifact,ports}=rehearsalArtifact(n),item=world.addArtifact(artifact,assemblyProposal(world,n,replacementHint));
  world.setPorts(item.id,ports);return item;
}
export function rehearsalWorld(count=12){
  const world=createAssemblyWorld();
  for(let n=1;n<=count;n++){
    addRehearsal(world,n);for(let i=0;i<30;i++)world.step(.1);
  }
  for(let i=0;i<60;i++)world.step(.1);
  return world;
}

/** One real retirement/admission per cycle. It observes World time and frames,
 * so a paused/hidden page cannot catch up with a burst of colour events. */
export class LightRehearsal {
  constructor(world,count=12){this.world=world;this.sequence=count;this.event=null;this.nextAt=world.time+8;this.fault=null;this.pigmentIds=new Set();this.lastFullAt=-Infinity;this.history=[];}
  record(type,id,detail={}){this.history.push({type,id,time:this.world.time,...detail});if(this.history.length>64)this.history.shift();}
  begin(){
    if(this.event)return false;
    const active=this.world.active.filter(item=>item.phase==='active');
    const old=active.find(item=>assemblyRole(item)!=='anchor')||active[0];
    if(!old)return false;
    const before=captureTopology(this.world);
    const replacementHint={oldId:old.id,oldMount:{x:old.x,y:old.y,scale:old.scale,rotation:old.rotation},
      neighborIds:before.edges.filter(edge=>edge.a===old.id||edge.b===old.id).map(edge=>edge.a===old.id?edge.b:edge.a)};
    if(!this.world.retire(old.id))return false;
    this.event={stage:'release',oldId:old.id,at:this.world.time,newId:null,lockedAt:null,before,replacementHint};
    this.record('retire',old.id);return true;
  }
  update(frames,{lastFullAt=this.lastFullAt}={}){
    const now=this.world.time;
    if(!this.event&&now>=this.nextAt)this.begin();
    const event=this.event;if(!event)return;
    if(event.stage==='release'&&this.world.get(event.oldId)?.phase==='archived'){
      const item=addRehearsal(this.world,++this.sequence,event.replacementHint);
      event.newId=item.id;event.stage='admit';this.record('admit',item.id);
    }
    const current=this.world.get(event.newId);
    if(event.stage==='admit'&&current?.phase==='active'&&frames.has(current.id)){
      event.stage='locked';event.lockedAt=now;
      const change=classifyTopologyChange(event.before,captureTopology(this.world),
        {oldId:event.oldId,newId:current.id,now,lastFullAt:Math.max(this.lastFullAt,lastFullAt)});
      this.fault={...change,at:now};this.pigmentIds=new Set(change.affectedIds);
      if(change.level==='full')this.lastFullAt=now;
      this.nextAt=now+24;this.record('lock',current.id,{level:change.level,reason:change.reason,counts:change.counts});
    }
    if(event.stage==='locked'&&now-event.lockedAt>=faultDuration(this.fault)
      &&this.world.get(event.oldId)?.phase==='archived')this.event=null;
  }
  get pending(){return this.event?.newId?{worldId:this.event.newId,token:`light:${this.event.newId}`} :null;}
  get label(){return this.event?.stage==='release'?'释放旧结构':this.event?.stage==='admit'?'接入新构件':this.event?.stage==='locked'?'连接锁定':'机构运行';}
}
