import {randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ROLES,DEFAULT_CONFIG} from '../shared/roles.js';
import {validateFacialFeatures,describeFacialFeatures} from '../shared/facial-features.js';
import {compileProgram,validateProgram,validateFace,validateInherited,resolveCompilerVersion,FAMILIES} from '../src/generation/index.js';
import {validateGeometry} from '../src/contract.js';
import {World,MAX_RESIDENTS,WORLD_LIMITS} from '../src/world.js';
import {assemblyRole} from '../src/assembly-layout.js';
import {normalizeChat,assessChat,dialoguePlan,dialoguePrompt,localDialogue} from './dialogue.js';
import {newExhibitionSession} from './profile.js';
import {formationLogic} from './formation.js';
import {restoreArtifactVersion} from './store.js';
import {reviewCandidates,applyReview,reviewDiff,directorReply} from './review.js';
import {evaluateQuota,refreshQuota,quotaMessage} from './quota.js';
import {arrangementBasis,inArrangementMenu,screenArrangement} from './arrangement-screen.js';
import {generationHistory,designCandidates,generationPlan,validateGenerationSelection,rehearsalProgram} from './selection.js';

const copy=x=>structuredClone(x);
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted)return reject(new Error('任务已取消'));const abort=()=>{clearTimeout(timer);reject(new Error('任务已取消'));};const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);signal?.addEventListener('abort',abort,{once:true});});
const objectSchema=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const textSchema={type:'string'};
function validateResponse(value,schema,path='回答'){
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${path}须为对象`);
    for(const key of schema.required||[])if(!(key in value))throw Error(`${path}缺少${key}`);
    for(const [key,item]of Object.entries(value)){if(!schema.properties[key])throw Error(`${path}包含未知字段${key}`);validateResponse(item,schema.properties[key],key);}
  }else if(schema.type==='array'){
    if(!Array.isArray(value)||value.length>(schema.maxItems??24))throw Error(`${path}列表无效`);
    value.forEach(item=>validateResponse(item,schema.items,path));
  }else if(schema.type==='string'&&(typeof value!=='string'||!value.trim()||value.length>1200))throw Error(`${path}文字无效`);
  if(schema.enum&&!schema.enum.includes(value))throw Error(`${path}选项无效`);
  return value;
}
export function validateConfig(input,current=DEFAULT_CONFIG){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('设置格式无效');const next={...current};
  const bounds={captureIntervalSec:[1,10],stableSec:[1,2],cooldownSec:[3,120],idleAfterSec:[0,120],idleIntervalSec:[3,180],mirrorFps:[15,30],canvasFps:[15,40],previewFps:[10,24],generationTimeoutSec:[15,120],roundTimeoutSec:[60,360]};
  for(const [key,value] of Object.entries(input)){
    if(!(key in DEFAULT_CONFIG))throw Error(`未知设置：${key}`);
    if(bounds[key]){if(typeof value!=='number'||!Number.isFinite(value)||value<bounds[key][0]||value>bounds[key][1])throw Error(`${key} 超出范围`);}
    else if(key==='mode'){if(!['live','rehearsal'].includes(value))throw Error('运行模式无效');}
    else if(key==='idleEnabled'){if(typeof value!=='boolean')throw Error('闲聊设置无效');}
    else if(typeof value!=='string'||!value.trim()||value.length>(key==='designerNote'?1500:100))throw Error(`${key} 格式无效`);
    next[key]=value;
  }return next;
}
// Generated modules and inference traces stay in the full artifact archive.
// Screens compile canonical program/data locally and never execute source text.
export function wireArtifact(artifact){if(!artifact)return null;const {source,ruleSource,modelTrace,runtimeSources,...wire}=artifact;return wire;}
function familyEntries(){return Array.isArray(FAMILIES)?FAMILIES:Object.entries(FAMILIES).map(([id,x])=>({id,...(typeof x==='object'?x:{name:x})}));}

export class Coordinator{
  constructor({store,llm,clock=()=>Date.now(),demoDelay=900,quotaRunner=null}){
    this.quotaRunner=quotaRunner;
    this.store=store;this.llm=llm;this.clock=clock;this.demoDelay=demoDelay;this.listeners=new Set();this.clients={};this.images=new Map();this.events=[];this.messages=[];this.seq=0;this.stateRevision=0;this.worldRevision=0;this._worldReference=null;this.sessionId=randomUUID().slice(0,8);this.roundOutcomes={scope:this.sessionId,succeeded:0,failed:0};this.serial=0;this.controller=null;this.idleController=null;this.waiter=null;this.lastIdle=0;this.nextIdleAt=0;this.idleTurn=0;this.idleBackoffUntil=0;this.chatOpened=false;this.roleCalls=new Map();this.lastPresence={present:null,at:0};this.cameraRevision=0;this.absentSince=null;this.error=null;this.roles=Object.fromEntries(ROLES.map(r=>[r.id,{status:'idle'}]));this.config={...DEFAULT_CONFIG};this.running=false;this.worldPaused=false;this.world=null;this.worldEpoch=0;this.worldSummary=null;this.job=null;this.pendingAdmission=null;this.pendingPreview=null;this.previewWaiter=null;this.pendingCapture=null;this.captureWaiter=null;this.latestArtifact=null;this.lastAdmission=null;this.completed=0;this.cooldownUntil=0;this.phase='stopped';}
  async init(){const saved=await this.store.load();this.config=validateConfig(saved.config||{});this.running=saved.running===undefined?true:saved.running===true;this.worldPaused=saved.worldPaused===true;this.world=saved.world||null;this.worldEpoch=saved.worldEpoch||0;this.serial=saved.serial||0;this.completed=saved.completed||0;this.pendingAdmission=saved.pendingAdmission?{...saved.pendingAdmission,artifact:restoreArtifactVersion(saved.pendingAdmission.artifact)}:null;this.latestArtifact=restoreArtifactVersion(saved.latestArtifact)||null;this.lastAdmission=saved.lastAdmission||null;this.phase=this.pendingAdmission?'admitting':this.running?'waiting':'stopped';if(this.pendingAdmission)this.job={id:this.pendingAdmission.artifact.jobId,status:'admitting',startedAt:this.clock(),recovered:true,source:this.pendingAdmission.artifact.observationSource,face:copy(this.pendingAdmission.artifact.face||[]),facialFeatures:validateFacialFeatures(this.pendingAdmission.artifact.facialFeatures)};return this;}
  persisted(){return {version:1,config:this.config,running:this.running,worldPaused:this.worldPaused,world:this.world,worldEpoch:this.worldEpoch,serial:this.serial,completed:this.completed,pendingAdmission:this.pendingAdmission,latestArtifact:this.latestArtifact,lastAdmission:this.lastAdmission};}
  async save(){await this.store.save(this.persisted());}
  screens(){return Object.fromEntries(Object.entries(this.clients).map(([id,x])=>[id,{...x,online:this.clock()-x.at<12000}]));}
  currentWorldRevision(){if(this._worldReference!==this.world){this._worldReference=this.world;this.worldRevision++;}return this.worldRevision;}
  state(){return {version:1,stateRevision:++this.stateRevision,worldRevision:this.currentWorldRevision(),serverTime:this.clock(),running:this.running,worldPaused:this.worldPaused,config:this.config,phase:this.phase,job:this.job,pendingAdmission:this.pendingAdmission?{...this.pendingAdmission,artifact:wireArtifact(this.pendingAdmission.artifact)}:null,pendingPreview:this.pendingPreview,pendingCapture:this.pendingCapture,latestArtifact:wireArtifact(this.latestArtifact),lastAdmission:this.lastAdmission,world:this.world,worldEpoch:this.worldEpoch,worldSummary:this.worldSummary,roles:this.roles,screens:this.screens(),messages:this.messages,cooldownUntil:this.cooldownUntil,nextIdleAt:this.nextIdleAt,completed:this.completed,roundOutcomes:{...this.roundOutcomes},error:this.error,presence:this.lastPresence,cameraRevision:this.cameraRevision,inference:{busy:!!this.llm.active,last:this.llm.last,calls:this.llm.calls},families:familyEntries()};}
  publish(){if(this.listeners.size){const state=this.state();for(const f of this.listeners)f('state',state);}}
  emit(type,payload={}){const event={id:++this.seq,type,payload,at:this.clock()};this.events.push(event);if(this.events.length>100)this.events.shift();for(const f of this.listeners)f('event',event);return event;}
  message(role,text,extra={}){if(extra.kind!=='code')text=normalizeChat(text);const message={id:`${this.sessionId}-m${++this.seq}`,role,text,kind:'text',at:this.clock(),jobId:this.job?.id||null,observationSource:this.job?.source||null,provenance:this.config.mode==='rehearsal'?'rehearsal':'system',...extra};this.messages.push(message);this.messages=this.messages.slice(-16);this.emit('message',message);this.publish();return message;}
  role(id,status){this.roles[id]={status,at:this.clock()};this.publish();}
  heartbeat({screen,clientId,visible,stats}){
    if(!['a','b','c','admin'].includes(screen)||typeof clientId!=='string'||clientId.length>80)throw Error('屏幕身份无效');
    const old=this.clients[screen],takeover=old?.visible===false&&visible!==false;
    if(!old||old.clientId===clientId||this.clock()-old.at>12000||takeover){
      this.clients[screen]={clientId,visible:visible!==false,at:this.clock(),stats:stats&&typeof stats==='object'?JSON.parse(JSON.stringify(stats).length<=8000?JSON.stringify(stats):'{}'): {}};
      // Hidden chat has no audience. Cancel only its idle request; an accepted
      // observation keeps its own controller and all presentation requirements.
      if(screen==='b'&&visible===false)this.idleController?.abort();
      if(!old||old.clientId!==clientId){if(screen==='b'&&old)this.idleController?.abort();this.publish();}
      if(screen==='b')this.openChat();
    }
    return {leader:this.clients[screen].clientId===clientId,clientId:this.clients[screen].clientId};
  }
  openChat(){
    if(this.chatOpened||!this.config.idleEnabled||this.job||this.pendingAdmission||!this.chatVisible())return;
    this.chatOpened=true;
    this.message('director','我想先把随机种子固定，看看差异从哪来。',
      {provenance:'system-opening',caption:'本地开场 · 非模型输出',dialogue:true,jobId:null});
  }
  chatVisible(){const screen=this.screens().b;return !!screen?.online&&screen.visible!==false;}
  owns(screen,id){const c=this.clients[screen];return !!c&&c.clientId===id&&this.clock()-c.at<12000;}
  leave({screen,clientId}){if(this.clients[screen]?.clientId===clientId){delete this.clients[screen];if(screen==='b'){this.idleController?.abort();this.captureWaiter?.reject(new Error('B屏已离线，截图尚未确认显示'));}this.publish();}}
  presence(input){if(!this.owns('a',input.clientId))return {ignored:true};if(![true,false,null].includes(input.present))throw Error('在场状态无效');const at=this.clock();this.lastPresence={present:input.present,quality:Number.isFinite(input.quality)?input.quality:0,at};if(input.present===false)this.absentSince??=at;else this.absentSince=null;return {ok:true};}
  async setConfig(input){if(this.job)throw Error('当前轮完成后才能修改设置');this.config=validateConfig(input,this.config);this.idleController?.abort();await this.save();this.publish();return this.state();}
  withdrawPending(){
    const artifactId=this.pendingAdmission?.artifact.id;
    if(artifactId&&this.world){const world=new World(this.world);const item=world.getByArtifact(artifactId);if(item){world.retire(item.id);this.world=world.snapshot();this.worldSummary=null;}}
    this.pendingAdmission=null;
  }
  async control(action){
    if(action==='start'){this.running=true;this.error=null;if(!this.job)this.phase='waiting';}
    else if(action==='pause'){this.running=false;if(!this.job&&!this.idleController)this.phase='stopped';}
    else if(action==='start-system'){
      if(this.restarting)return this.restarting;
      if(!this.running&&this.worldPaused&&!this.config.idleEnabled){
        this.restarting=(async()=>{
          await this.roundPromise;await this.idleSettled;
          if(this.world||this.latestArtifact)await this.store.checkpoint(this.persisted());
          Object.assign(this,newExhibitionSession(this.persisted()));
          this.messages=[];this.images.clear();this.events=[];this.idleHistory=[];this.idleTurn=0;this.chatOpened=false;
          this.pendingCapture=this.pendingPreview=this.job=null;this.cooldownUntil=0;this.idleBackoffUntil=0;
          this.lastPresence={present:null,at:0};this.absentSince=null;
          this.running=true;this.worldPaused=false;this.config.idleEnabled=true;this.nextIdleAt=0;this.error=null;this.phase='waiting';
          this.emit('world.reset',{worldEpoch:this.worldEpoch});await this.save();this.publish();return this.state();
        })();
        try{return await this.restarting;}finally{this.restarting=null;}
      }
      this.running=true;this.worldPaused=false;this.config.idleEnabled=true;this.error=null;if(!this.job)this.phase='waiting';
    }
    else if(action==='pause-world')this.worldPaused=true;
    else if(action==='resume-world')this.worldPaused=false;
    else if(action==='cancel'||action==='stop-system'){if(action==='stop-system'){this.running=false;this.worldPaused=true;this.config.idleEnabled=false;}if(!this.controller)this.countRoundOutcome('failed');this.withdrawPending();this.controller?.abort();this.idleController?.abort();this.waiter?.reject(new Error('管理员结束了当前轮'));this.previewWaiter?.reject(new Error('管理员结束了当前轮'));this.captureWaiter?.reject(new Error('管理员结束了当前轮'));this.pendingCapture=null;if(!this.controller){this.job=null;this.cooldownUntil=this.clock()+this.config.cooldownSec*1000;this.phase=this.running?'cooldown':'stopped';}}
    else if(action==='camera-retry'){this.cameraRevision++;this.emit('camera-retry',{cameraRevision:this.cameraRevision});}
    else if(action==='checkpoint'){this.emit('checkpoint');}
    else if(action==='reset-world'){if(this.job||this.pendingAdmission)throw Error('当前轮结束后才能新建展场');await this.store.checkpoint(this.persisted());this.running=false;this.world=null;this.worldSummary=null;this.lastAdmission=null;this.worldEpoch++;this.phase='stopped';this.emit('world.reset',{worldEpoch:this.worldEpoch});}
    else throw Error('未知控制操作');
    if(action==='stop-system'){await Promise.allSettled([this.roundPromise,this.idleSettled]);if(await this.llm.unload()===false){this.error='停止完成，但模型释放尚未确认';this.emit('model-release-pending',{error:this.error});}}
    await this.save();this.publish();return this.state();
  }
  async snapshot({snapshot, progress, baseRevision, summary, clientId, worldEpoch=0}){
    if(worldEpoch!==this.worldEpoch)throw Error('世界版本已变化，请重新同步');
    if(!this.owns('c',clientId))throw Error('只有当前C屏可保存世界');
    if(progress){
      if(!this.world || baseRevision!==this.currentWorldRevision() || progress.revision!==this.world.revision
        || progress.nextId!==this.world.nextId || progress.version!==this.world.version)return {resync:true};
      const saved=this.world.items;
      if(!Array.isArray(progress.items)||progress.items.length!==saved.length
        ||progress.items.some((item,i)=>item?.id!==saved[i].id))return {resync:true};
      // Mounts and source geometry belong to the confirmed snapshot. Only these
      // item fields can change between structural saves.
      snapshot={...progress,items:progress.items.map(({phase,phaseAt,portIds},i)=>({
        ...saved[i],phase,phaseAt,portIds
      }))};
    }
    if(!snapshot||!Array.isArray(snapshot.items)||snapshot.items.length>100||JSON.stringify(snapshot).length>2500000)throw Error('世界快照无效');
    this.world=new World(snapshot).snapshot();
    const snapshotRevision=this.currentWorldRevision();
    this.worldSummary=summary||null;
    await this.save();this.publish();return {ok:true,snapshotRevision};
  }
  async acknowledge({token,artifactId,worldId,clientId}){if(!this.owns('c',clientId))throw Error('C屏身份已过期');if(!this.pendingAdmission){if(this.lastAdmission?.token===token&&this.lastAdmission.artifactId===artifactId&&this.lastAdmission.worldId===worldId&&this.world?.items?.some(x=>x.id===worldId&&x.artifactId===artifactId))return {ok:true,duplicate:true};throw Error('没有等待接入的作品');}if(this.pendingAdmission.token!==token||this.pendingAdmission.artifact.id!==artifactId)throw Error('接入回执与当前作品不一致');const item=this.world?.items?.find(x=>x.id===worldId&&x.artifactId===artifactId);if(!item)throw Error('请先保存含本作品的世界快照，再确认显示');const artifact=this.pendingAdmission.artifact;const expected={seed:artifact.seed,version:artifact.version,program:validateProgram(artifact.program),face:validateFace(artifact.face===undefined?[]:artifact.face),facialFeatures:validateFacialFeatures(artifact.facialFeatures),compilerVersion:resolveCompilerVersion(artifact.facialFeatures,(artifact.compilerVersion===undefined?(artifact.facialFeatures?2:1):artifact.compilerVersion)),inherited:validateInherited(artifact.inherited===undefined?[]:artifact.inherited)};for(const key of ['seed','version','program','face','facialFeatures','compilerVersion','inherited'])if(!isDeepStrictEqual(item[key],expected[key]))throw Error(`画布中的${key}与本轮作品不一致`);this.countRoundOutcome('succeeded');this.pendingAdmission=null;this.completed++;this.latestArtifact=artifact;this.lastAdmission={token,artifactId,worldId};this.message('arrange',`${artifact.title||'这件作品'}已进入画布。`,{artifactId,version:artifact.version,provenance:'system'});this.emit('admitted',{artifactId,worldId});this.waiter?.resolve({worldId});if(!this.controller){this.job=null;this.cooldownUntil=this.clock()+this.config.cooldownSec*1000;this.phase=this.running?'cooldown':'stopped';this.role('arrange','idle');}await this.save();this.publish();return {ok:true};}
  reject({token,artifactId,clientId,error}){if(!this.owns('c',clientId)||this.pendingAdmission?.token!==token||this.pendingAdmission?.artifact.id!==artifactId)throw Error('拒绝回执已过期');this.waiter?.reject(new Error(`C屏未接入：${String(error).slice(0,180)}`));if(!this.controller){this.countRoundOutcome('failed');this.withdrawPending();this.job=null;this.error=String(error);this.cooldownUntil=this.clock()+this.config.cooldownSec*1000;this.phase=this.running?'cooldown':'stopped';void this.save().catch(error=>{this.error=`状态未保存：${error.message}`;this.publish();});}return {ok:true};}
  async accept(input,{synthetic=false}={}){
    if(!this.running||this.worldPaused||this.job||this.pendingAdmission||this.clock()<this.cooldownUntil)throw Error('尚未开放下一轮采样');
    const screens=this.screens();
    if(!screens.c?.online)throw Error('请先打开C屏');
    if(!synthetic&&(!screens.b?.online||screens.b.visible===false))throw Error('请先打开并显示B屏');
    if(!synthetic&&screens.c.visible===false)throw Error('请先显示C屏');
    if(!synthetic&&!this.owns('a',input.clientId))throw Error('采集屏身份已过期');
    if(!synthetic&&(input.imageSource!=='a-screen'||!Number.isInteger(input.imageWidth)||!Number.isInteger(input.imageHeight)||input.imageWidth<1||input.imageHeight<1||Math.max(input.imageWidth,input.imageHeight)>720))throw Error('只接收A观察屏的视觉截屏，请刷新A屏');
    const face=validateFace(input.face);if(face.length!==32)throw Error('需要32个有效轮廓点');
    const facialFeatures=validateFacialFeatures(input.facialFeatures);
    if(!synthetic&&(typeof input.image!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(input.image)||input.image.length>600000))throw Error('截图不是有效的本地JPEG');
    const measurements=input.measurements&&typeof input.measurements==='object'?input.measurements:{};if(JSON.stringify(measurements).length>4000)throw Error('特征数据过长');
    this.idleController?.abort();this.error=null;const id=`round-${String(++this.serial).padStart(6,'0')}`;const controller=new AbortController();this.controller=controller;this.job={id,status:'working',startedAt:this.clock(),source:synthetic?'synthetic':'camera',face:copy(face),facialFeatures:copy(facialFeatures)};this.phase='working';
    const observation={id,face,facialFeatures,compilerVersion:resolveCompilerVersion(facialFeatures),measurements,source:synthetic?'synthetic':'camera',capturedAt:Number.isFinite(input.capturedAt)?input.capturedAt:this.clock()};
    if(input.image&&!synthetic){this.images.set(id,{data:input.image,at:this.clock(),source:'a-screen',width:input.imageWidth,height:input.imageHeight,imageCapturedAt:input.imageCapturedAt,renderedAt:input.renderedAt});while(this.images.size>4)this.images.delete(this.images.keys().next().value);}
    this.roundTrace=[];this.publish();
    try{await this.save();}catch(error){this.countRoundOutcome('failed');this.controller=null;this.job=null;this.images.delete(id);this.error=`无法保存本轮：${error.message}`;this.cooldownUntil=this.clock()+this.config.cooldownSec*1000;this.phase=this.running?'cooldown':'stopped';this.publish();throw error;}
    this.roundPromise=this.runRound(observation,controller).catch(error=>{console.error('创作流程异常',error);});
    return {accepted:true,jobId:id};
  }
  async speak(role,{prompt,schema,demo,model,tokens=160,timeoutSec,recordRound=true,purpose='dialogue'},signal){
    const structure=purpose==='structure';
    const call=Symbol(role),roundId=recordRound?this.job?.id:null;this.roleCalls.set(role,call);
    const requestId=randomUUID(),requestedModel=model||this.config.chatModel,compute=structure?'structure':'shared';
    const deadlineSec=Math.min(this.config.generationTimeoutSec,timeoutSec??(structure?90:45)),startedAt=this.clock();
    const trace={requestId,role,model:requestedModel,purpose,compute,timeoutSec:deadlineSec,prompt,startedAt};
    let result;
    this.role(role,'working');
    try{
      if(this.config.mode==='rehearsal'){await sleep(this.demoDelay,signal);return structure?copy(demo):validateResponse(copy(demo),schema);}
      // An interrupted idle request must release the single inference slot first.
      // Ollama's cancellation cleanup can take its full 8-second release
      // deadline. Do not reject a new visitor after only 5 seconds of that wait.
      for(let i=0;this.llm.active&&i<200;i++)await sleep(50,signal);
      signal?.throwIfAborted();
      const pending=this.llm.chat({model:requestedModel,system:structure?'你编写受约束的生成艺术结构。遵守JSON schema，只输出JSON，只引用提供的节点编号。':`你是实验艺术装置暂态拓扑的${ROLES.find(x=>x.id===role)?.name}角色。像软件工程师在熟悉的工作群里交流，用一句具体简短中文，只说当前取舍，默认其他人知道上下文，不向观众讲解完整流程。以陈述、建议、回应和决定为主，避免反问、哲学追问、反复附和和故作深奥。称呼只用我们，不用咱或咱们；总设计师用我明确表达判断。可以轻微自嘲，少用职场套话，避免报告腔和口号。依据提供的真实数据发言，不推断观众的性格、情绪或身份，不嘲笑外貌，不编造执行成功。只返回要求的JSON。`,prompt,schema,tokens,compute,timeoutSec:deadlineSec,signal,requestId,role,task:structure?'结构生成':`${ROLES.find(x=>x.id===role)?.name||role}对话`});
      // Ollama reserves the shared slot synchronously, after the working cue.
      if(this.llm.active)this.publish();
      result=await pending;
      signal?.throwIfAborted();
      const parsed=JSON.parse(result.text),value=structure?parsed:validateResponse(parsed,schema);
      if(roundId&&this.job?.id===roundId)this.roundTrace?.push({...trace,ok:true,response:result.text,metrics:result.metrics,finishedAt:this.clock()});
      return value;
    }catch(error){
      if(this.config.mode!=='rehearsal'&&roundId&&this.job?.id===roundId)this.roundTrace?.push({...trace,ok:false,error:String(error.message),errorCode:error.code||null,metrics:error.metrics||result?.metrics||null,...(result?{response:result.text}:{}),finishedAt:this.clock()});
      throw error;
    }finally{if(this.roleCalls.get(role)===call){this.roleCalls.delete(role);this.role(role,'idle');}}
  }
  check(program,options){const built=compileProgram(program,options);const work=built.create?built.create():new built.Class(options);for(const time of [0,.1,2,8,60,3600]){work.update({time,dt:0,signals:{pullX:.3,pullY:-.2,coupling:.4,phase:.6}});validateGeometry(work.geometry());}return built;}
  async runRound(observation,controller){
    const cfg=copy(this.config),deadline=AbortSignal.timeout(cfg.roundTimeoutSec*1000);
    const id=observation.id,signal=AbortSignal.any([controller.signal,deadline]);const provenance=cfg.mode==='rehearsal'?'rehearsal':'model';
    const quotaHistory=[];
    let timeoutDetail='';
    const onDeadline=()=>{
      // Capture the pending stage before its finally block removes the token.
      if(this.pendingPreview){
        const b=this.screens().b;
        const state=!b?.online?'已离线':b.visible===false?'不可见':'在线';
        timeoutDetail=`，B屏${state}，尚未确认小样完整播放`;
      }
      // C can see the pending token while the initial save is still in flight.
      // Invalidate it at expiry, before any later ACK can count as a success.
      if(this.pendingAdmission)this.withdrawPending();
    };
    deadline.addEventListener('abort',onDeadline,{once:true});
    try{
      if(signal.aborted)throw Error('任务已取消');
      this.role('capture','speaking');this.message('capture',observation.source==='synthetic'?'来一组排练数据。':'这帧拿到了。',{provenance:observation.source==='synthetic'?'synthetic':'system'});
      if(observation.source==='camera'){const image=this.images.get(id);if(!image)throw Error('本轮截图已不可用');const message=this.message('capture','',{kind:'image',src:`/api/images/${id}`,captureId:id,provenance:'a-screen',width:image.width,height:image.height,encoding:{type:'normalized-contour-32',points:copy(observation.face)}});await this.awaitCapture({jobId:id,captureId:id,message},signal);}this.role('capture','idle');
      const featureSummary=describeFacialFeatures(observation.facialFeatures);
      const measured=Object.fromEntries(Object.entries(observation.measurements).filter(([key])=>!['captureId','capturedAt'].includes(key)));
      // The compiler consumes the full observation. The model only needs a compact
      // set of measured proportions, not version tags, device metadata or point arrays.
      const {regionSpans,version,...features}=featureSummary||{};
      const data=JSON.stringify(Object.fromEntries(Object.entries({...measured,...features})
        .filter(([key,value])=>Number.isFinite(value)&&!['sampleWidth','sampleHeight','quality'].includes(key))
        .map(([key,value])=>[key,Number(value.toFixed(4))])));
      this.message('measure',observation.facialFeatures?'这一帧记录外轮廓与眼、眉、鼻、口的位置比例，不据此判断身份或情绪。':'这一帧只记录外轮廓和比例，不据此判断身份或情绪。',{kind:'data',data:(featureSummary?{facialLandmarks:featureSummary.landmarks,eyeDistance:featureSummary.eyeDistance,eyeRollDegrees:featureSummary.eyeRollDegrees,mouthOpenRatio:featureSummary.mouthOpenRatio,noseWidth:featureSummary.noseWidth,relativeNoseDepth:featureSummary.relativeNoseDepth}:{contourPoints:observation.face.length,...measured}),encoding:{type:'normalized-contour-32',points:copy(observation.face)},provenance:'measurement'});
      this.message('director',observation.source==='synthetic'?'我用这组排练数据做一版拓扑。':'我用这帧数据做一版拓扑。',{provenance:'author-policy'});
      const families=familyEntries(),history=generationHistory(this.world,this.pendingAdmission);
      const candidates=designCandidates(history,this.serial),designs=candidates.flatMap(family=>family.variants.map(variant=>variant.design));
      const menuText=candidates.map(({title,variants})=>
        title+' '+variants.map(v=>v.design+' '+v.description).join(' / ')).join('\n');
      const prompt=`作者原则：${cfg.designerNote}
观测几何：${data}
画布（作品数量，不是现场人数）：${JSON.stringify(this.planningWorldDigest())}
本轮候选（宿主已筛选少用构形）：
${menuText}
只规划新件。选择一个design，message用“我”开头，约18字，只给一个结构理由，别照抄作者原则。只谈所选机构的机械关系或运动，不串用其他候选。不要复述数字、推断人体动作或编造已执行效果。人像映射由宿主另述，不在此解释。`;
      const direction=await this.speak('director',{tokens:120,prompt,schema:objectSchema({design:{type:'string',enum:designs},message:textSchema}),demo:{design:designs[0],message:`我选择${candidates[0].title}，因为它的结构适合呈现${candidates[0].description}。`}},signal);
      if(!designs.includes(direction.design))throw Error('规划选择了本轮候选之外的构形');this.message('director',direction.message,{provenance});
      const plan=generationPlan({design:direction.design,history,serial:this.serial}),sample=rehearsalProgram(plan),ruleSchema=plan.schema;
      let program,built,lastError='';const inherited=(this.world?.fragments||[]).slice(-3).map(f=>({id:f.id,from:f.sourceId,x:f.localX,y:f.localY,r:f.r,tone:f.tone,shape:f.shape}));
      for(let attempt=0;attempt<2;attempt++){
        const candidate=await this.speak('generate',{purpose:'structure',model:cfg.codeModel,tokens:450,schema:ruleSchema,prompt:`生成一份完整受限结构程序JSON。family=${plan.family}，variant=${plan.variant}，基础节点count=${plan.count}，ports只可引用0至${plan.count-1}。面部关键点是宿主观测输入，不是作品节点编号；不要输出原始坐标或假造五官测量。方案：${direction.message}。观测几何：${data}。本轮实际图中可用的连接机会：${JSON.stringify(plan.operations)}。从中选1至${plan.operations.length}种操作，每种最多一次。branch选择一个anchors值作at、count为1至3；bridge使用一对完整的a/b；close或membrane使用一组完整nodes，保持顺序，membrane另选tone为0至3。不要添加候选之外的操作或节点组。tempo必须从${JSON.stringify(ruleSchema.properties.tempo.enum)}选择，openness必须从${JSON.stringify(ruleSchema.properties.openness.enum)}选择，两项都必须输出，分别决定推进节奏和展开尺度。直接输出程序，不用解释。${lastError?`上一份实际失败：${lastError}。请修正。上一程序：${JSON.stringify(program)}`:''}`,demo:sample},signal);
        program=candidate;try{program=validateGenerationSelection(candidate,plan);built=this.check(program,{seed:this.serial*2654435761>>>0,face:observation.face,facialFeatures:observation.facialFeatures,compilerVersion:observation.compilerVersion,inherited,provenance});break;}
        catch(error){lastError=error.message;this.message('review',`这版没有通过检查：${lastError.slice(0,160)}`,{provenance:'validator'});if(attempt===1)throw error;}
      }
      const compileOptions={seed:this.serial*2654435761>>>0,face:observation.face,facialFeatures:observation.facialFeatures,compilerVersion:observation.compilerVersion,inherited,provenance};
      // One bounded native call, placed before model review so B can read the
      // contract while the reviewer is thinking. Never extend a stale grant.
      let quota=await evaluateQuota(this.world,this.quotaRunner,signal);
      signal.throwIfAborted();
      const currentQuota=()=>{
        quota=refreshQuota(this.world,quota);
        if(quotaHistory.at(-1)!==quota){
          quotaHistory.push(quota);
          const card=quotaMessage(quota);
          this.message('arrange',card.verdict,{kind:'quota',card,provenance:quota.engine,holdMs:3600});
        }
        return quota;
      };
      const check=value=>this.check(value,compileOptions);
      const menu=reviewCandidates(program,{check,allowIndependent:currentQuota().allowed});
      let review;
      try{
        const demoAction=menu.find(item=>item.action.startsWith('reduce-branch')||item.action.startsWith('remove-operation'))||menu.find(item=>item.action.startsWith('tempo-'))||menu[0];
        const response=await this.speak('review',{tokens:100,prompt:`作者原则：${cfg.designerNote}。已通过几何检查的程序：${JSON.stringify(program)}。规划意见：${direction.message}。从评审操作菜单选择一个action：${JSON.stringify(menu.map(({action,description})=>({action,description})))}。你的决定会真实执行，只能选一项。必要时简化附加结构或调整推进节奏；结构合适就keep，不要为修改而修改。${menu.some(item=>item.action==='independent')?'本轮有一个独立名额，可保留本体并拒绝后续连接。':'本轮给作品保留接入其他结构的机会。'}你没有看过渲染画面，只依据规则作决定，不推测情绪或身份。内部边是连接图和视觉线条，不是力学约束；删边只改变连接图、相应回路数量和可见线条，不会自动改变预设动作、产生或解除受力，也不会解除C屏运行许可。理由尽量说明少一条跨接、减少回路、保留主机构等规则可知的事实，不说消除牵引依赖。不描述菜单外的改动，用30字以内的一句message解释理由，不声称已执行。`,schema:objectSchema({action:{type:'string',enum:menu.map(item=>item.action)},message:textSchema}),demo:{action:demoAction.action,message:'这次排练执行一项小改动，检查修改前后是否确实不同。'}},signal);
        if(response.action==='independent'&&!currentQuota().allowed)throw Error('独立名额已失效');
        const result=applyReview(program,response.action,menu,{check});
        program=result.program;built=result.built;
        review={...result.record,message:response.message,provenance};
      }catch(error){
        if(signal.aborted)throw error;
        const unchanged=applyReview(program,'keep',menu,{check});
        review={...unchanged.record,decision:'unavailable',message:'本次评审未给出有效意见，保留已通过结构检查的版本。',error:String(error.message).slice(0,300),provenance:'system'};
      }
      this.message('review',review.message,{provenance:review.provenance,...(review.decision==='unavailable'?{caption:'评审缺席 · 非模型意见'}:{})});
      this.message('director',directorReply(review,this.serial),{provenance:'author-policy'});
      const seed=this.serial*2654435761>>>0;const title=families.find(f=>f.id===program.family)?.title||program.family;
      const artifact={id:`work-${String(this.serial).padStart(6,'0')}`,jobId:id,version:review.changes.some(change=>change.path.startsWith('program.'))?2:1,createdAt:this.clock(),title,program,seed,face:observation.face,facialFeatures:observation.facialFeatures,inherited,source:built.source,ruleSource:built.ruleSource||JSON.stringify(program,null,2),summary:built.summary,provenance,observationSource:observation.source,review:copy(review),selection:{historyCount:history.length,candidates,design:direction.design,operationCandidates:plan.operations},modelTrace:copy(this.roundTrace||[]),compilerVersion:built.compilerVersion,codeHash:createHash('sha256').update(built.source).digest('hex')};
      artifact.reviewQuota=quota;
      artifact.formation=formationLogic({face:observation.face,facialFeatures:observation.facialFeatures,program,summary:built.summary,graph:built.create().graph});
      await this.store.artifact(artifact);if(signal.aborted)throw Error('任务已取消');this.latestArtifact=artifact;
      const formation=artifact.formation;
      const basis=formation.mapping.facialVersion===2?`五官点跨组配对，量化后并成${formation.observation.facialNodes}个关节，眼嘴的原形就不留了。`
        :formation.observation.facialNodes?`这次把${formation.observation.facialNodes}个五官节点挂进骨架。`
          :formation.observation.points?'这帧的比例用于骨架缩放，轮廓点再偏移节点。':'这轮用机构本身的比例。';
      this.message('generate',basis,{provenance:'formation-logic',artifactId:artifact.id,caption:'执行规则',holdMs:2400});
      const classAt=artifact.source.indexOf('export default class ');
      this.message('generate','结构程序。',{kind:'code',text:this.shortProgram(program),hostSource:classAt>=0?artifact.source.slice(classAt):'',artifactId:artifact.id,version:artifact.version,language:'json',provenance,caption:'结构程序 · 完整'});
      if(review.changed)this.message('review','',{kind:'code',text:reviewDiff(review),language:'diff',artifactId:artifact.id,version:artifact.version,revisionChanges:copy(review.changes),provenance:'review-applied',caption:'评审已执行 · 实际规则差异'});
      const previewMessage=this.message('generate','先看它独立运动。',{kind:'artwork',artifactId:artifact.id,version:artifact.version,holdMs:8000,provenance});
      // Inference stays serial, while B uses this time to present the specimen.
      // Preparing a proposal grants C no admission rights before the final ACK.
      const preparing=new AbortController(),stageSignal=AbortSignal.any([signal,preparing.signal]);
      const preview=this.awaitPreview(artifact,stageSignal,previewMessage);
      const proposal=this.prepareArrangement(artifact,review,stageSignal,provenance,currentQuota().allowed);
      let arrangement;
      try{[,arrangement]=await Promise.all([preview,proposal]);}
      finally{preparing.abort();await Promise.allSettled([preview,proposal]);}
      if(signal.aborted)throw Error('任务已取消');
      const {allowed}=currentQuota();
      if(arrangement.provenance==='review-constraint'&&!allowed){
        arrangement=this.screenedFallback(this.screenedArrangement(artifact,allowed),Error('画布变化，独立名额已失效'));
      }else if(arrangement.screeningBasis!==undefined){
        const {screeningBasis,...choice}=arrangement;
        arrangement=choice;
        if(screeningBasis!==arrangementBasis(this.world)){
          const updated=this.screenedArrangement(artifact,allowed);
          if(!inArrangementMenu(choice,updated.menu))arrangement=this.screenedFallback(updated,Error('原候选因画布变化而失效'));
        }
      }
      if(arrangement.mode==='independent'&&!allowed){
        arrangement.message='编排规则接手：没有可用接法，这件单独运行。';
      }
      const arrangementProvenance=arrangement.provenance;
      // Keep the complete checked intent for auditing; the group sees the one
      // actual proposal, rather than two consecutive explanations of it.
      this.message('arrange',this.arrangementIntent(arrangement),{provenance:'validated-proposal',displayText:arrangement.message,decisionProvenance:arrangementProvenance,artifactId:artifact.id,
        version:artifact.version,caption:'接入意图 · 宿主校验',arrangement:{mode:arrangement.mode,targets:[...arrangement.targets]}});this.role('arrange','working');
      // Install the receipt before pendingAdmission becomes visible to polling
      // clients. C can save and ACK while this initial save is still awaiting I/O.
      const receipt=new Promise((resolve,reject)=>{this.waiter={resolve,reject};});
      receipt.catch(()=>{}); // Cancellation may reject while save is pending.
      const quotaStop=quota.engine==='truss'&&!allowed&&quota.input.n>0;
      this.pendingAdmission={artifact,arrangement,quotaStop,token:randomUUID(),createdAt:this.clock()};this.job.status='admitting';this.phase='admitting';await this.save();
      if(signal.aborted)throw Error('任务已取消');this.publish();
      const ackTimer=new AbortController();try{await Promise.race([receipt,sleep(45000,AbortSignal.any([signal,ackTimer.signal])).then(()=>{throw Error('C屏没有在时限内确认显示');})]);}finally{ackTimer.abort();}
    }catch(error){
      // A confirmed C receipt wins over a later deadline or stale pending-save
      // failure. The final save below still persists the confirmed state.
      if(this.job?.outcome==='succeeded')return;
      this.countRoundOutcome('failed');
      // A request can fail first and spend several seconds releasing its model.
      // A later round deadline must not replace that already classified cause.
      const requestFailed=error.metrics&&!['UPSTREAM_TIMEOUT','INFERENCE_CANCELLED'].includes(error.code);
      this.error=signal.aborted&&!requestFailed?(signal.reason===deadline.reason?`本轮超过 ${cfg.roundTimeoutSec} 秒等待上限${timeoutDetail}，已结束`:'本轮已取消'):error.message;
      this.message('review',`本轮在这里结束：${this.error}`,{provenance:'system'});this.withdrawPending();this.emit('round-failed',{jobId:id,error:this.error});
    }
    finally{
      deadline.removeEventListener('abort',onDeadline);
      if(this.store.round)await this.store.round({id,source:observation.source,quotaHistory,trace:this.roundTrace||[],error:this.error,
        startedAt:this.job?.startedAt,finishedAt:this.clock()}).catch(error=>{this.error=`轮次记录未保存：${error.message}`;});
      this.waiter=null;this.previewWaiter=null;this.pendingPreview=null;this.captureWaiter=null;this.pendingCapture=null;
      this.job=null;if(this.controller===controller)this.controller=null;
      for(const role of Object.keys(this.roles))this.roles[role]={status:'idle'};
      this.cooldownUntil=this.clock()+cfg.cooldownSec*1000;this.phase=this.running?'cooldown':'stopped';
      try{await this.save();}catch(error){this.error=`状态未保存：${error.message}`;}
      this.publish();
    }
  }
  countRoundOutcome(outcome){
    // One accepted round has one terminal outcome, including recovered C ACKs.
    // These counters survive resets in this process; scope changes on restart.
    if(!this.job||this.job.outcome)return;
    this.job.outcome=outcome;this.roundOutcomes[outcome]++;
  }
  arrangementIntent(arrangement){
    // This is a verified proposal, not a claim that C has already mounted it.
    // Actual positions/scales are chosen by World at admission and reported in
    // its next snapshot; existing mounts must never be promised to move.
    const targets=arrangement.targets.join('、');
    if(arrangement.mode==='independent')return '接入意图：留出间隔，保持独立。将不接邻居、也不接受后续连接；机构将按自身节奏运行。';
    if(arrangement.mode==='bridge')return `接入意图：作为中等尺度跨接件，尝试落在 ${targets} 之间。将分别连接这两件；连接生效后，受控机构将进入同组的许可次序。`;
    const residents=(this.world?.items||[]).filter(item=>['birth','active'].includes(item.phase));
    if(!residents.length)return '接入意图：以首件主件起组，给后来者保留接入口。本轮先自主运行，后续连接生效时受控机构将参与轮流推进。';
    if(residents.every(item=>item.arrangement?.mode==='independent'))return '接入意图：现有各件保持独立，将另起一个主件并保留接入口。本轮先自主运行，未来连接生效时受控机构将参与轮流推进。';
    if(arrangement.targets.length)return `接入意图：尝试作为较小从属件，贴近 ${targets} 的安装方向。将连接指定对象；连接生效后，受控机构将等待许可再推进。`;
    return '接入意图：优先贴近可连接群体，主次与落点将由当前空间决定。将按就近规则选择有效邻居；没有连接时自主运动，有连接时受控机构轮流推进。';
  }
  screenedArrangement(artifact,allowIndependent){
    try{return screenArrangement(this.world,artifact,this.worldDigest(),allowIndependent);}
    catch(error){
      // On a malformed or older snapshot do not bypass the screen with an
      // implicit nearest-neighbor connection.
      return {basis:arrangementBasis(this.world),menu:[{mode:'independent',targets:[]}],error};
    }
  }
  screenedFallback(plan,error){
    const {mode,targets}=plan.menu[0]||{mode:'independent',targets:[]};
    return {mode,targets,provenance:'system',
      message:mode==='independent'?'编排规则接手：留出断口。':'编排规则接手：采用可行接法。',
      ...(error?{error:String(error.message).slice(0,300)}:{})};
  }
  async prepareArrangement(artifact,review,signal,provenance,allowIndependent){
    if(allowIndependent!==false&&review.after.arrangementConstraint?.mode==='independent')return {mode:'independent',targets:[],message:'按评审决定，这件作品保留自主运行，不加入后续连接。',provenance:'review-constraint'};
    const plan=this.screenedArrangement(artifact,allowIndependent);
    const selected=value=>({...value,screeningBasis:plan.basis});
    if(plan.menu.length<2)return selected(this.screenedFallback(plan,plan.error));
    const menu=plan.menu.map(({mode,targets})=>({mode,targets}));
    const {family,variant}=artifact.program;
    try{
      const answer=await this.speak('arrange',{tokens:80,
        prompt:`新件：${family}/${variant}。宿主已校验接口并优先保留构图空白。候选：${JSON.stringify(menu)}
规则：只从候选原样选一个mode和targets，保持目标顺序。cluster贴近现有机构或另起主件；bridge接两件；independent留出断口、不建立连接。message用一句简短中文说明取舍，只说意图。`,
        schema:objectSchema({mode:{type:'string',enum:[...new Set(menu.map(x=>x.mode))]},
          targets:{type:'array',items:{type:'string'},maxItems:2},message:textSchema}),
        demo:{...menu[0],message:'按这组位置试装，保留现有空白。'}},signal);
      if(!inArrangementMenu(answer,menu))throw Error('编排未选择宿主批准的候选');
      return selected({...answer,provenance});
    }catch(error){if(signal.aborted)throw error;return selected(this.screenedFallback(plan,error));}
  }
  async awaitCapture({jobId,captureId,message},signal){
    if(!this.screens().b?.online)throw Error('B屏未在线，本轮截图无法确认显示');
    this.pendingCapture={jobId,captureId,message:copy(message),token:randomUUID(),holdMs:2200,createdAt:this.clock()};
    const receipt=new Promise((resolve,reject)=>{this.captureWaiter={resolve,reject};});
    this.publish();const timer=new AbortController();
    try{await Promise.race([receipt,sleep(45000,AbortSignal.any([signal,timer.signal])).then(()=>{throw Error('B屏未在时限内确认截图完整显示');})]);}
    finally{timer.abort();this.captureWaiter=null;this.pendingCapture=null;this.publish();}
  }
  capturePresented({clientId,jobId,captureId,token,visibleMs}){
    if(!this.owns('b',clientId)||this.clients.b.visible===false)throw Error('B屏可见身份已过期');
    const pending=this.pendingCapture;
    if(!pending||pending.jobId!==jobId||pending.captureId!==captureId||pending.token!==token)throw Error('截图显示回执已过期');
    if(!this.images.has(captureId))throw Error('本轮截图已过期');
    if(!Number.isFinite(visibleMs)||visibleMs<pending.holdMs||visibleMs>60000||this.clock()-pending.createdAt<pending.holdMs)throw Error('截图完整显示时间不足');
    this.captureWaiter?.resolve({jobId,captureId});return {ok:true};
  }
  async awaitPreview(artifact,signal,message){
    // Keep the actual chat item outside the rolling message window so a B
    // reconnect can finish this stage. Offline B must never bypass the preview.
    this.pendingPreview={artifactId:artifact.id,token:randomUUID(),jobId:this.job?.id??null,worldEpoch:this.worldEpoch,
      message:copy(message||this.messages.find(item=>item.kind==='artwork'&&item.artifactId===artifact.id)||null),
      holdMs:8000,minFrames:24,createdAt:this.clock()};
    const visible=()=>{const screen=this.screens().b;return !!screen?.online&&screen.visible!==false;};
    const receipt=new Promise((resolve,reject)=>{this.previewWaiter={resolve:value=>{
      if(!visible())throw Error('B屏可见身份已过期');
      resolve(value);
    },reject};});
    this.publish();const timer=new AbortController();
    const deadline=async()=>{
      const waitingSignal=AbortSignal.any([signal,timer.signal]);
      let visibleMs=0,last=this.clock(),wasVisible=visible();
      while(visibleMs<60000){
        await sleep(250,waitingSignal);
        const now=this.clock(),isVisible=visible(),elapsed=now-last;
        // Hidden/offline B cannot drain its chat queue. Charge only observed
        // visible intervals; the original round signal still bounds total time.
        if(wasVisible&&isVisible&&elapsed>=0&&elapsed<=1000)visibleMs+=elapsed;
        last=now;wasVisible=isVisible;
      }
      throw Error('B屏未能确认独立小样已显示');
    };
    try{await Promise.race([receipt,deadline()]);}
    finally{timer.abort();this.previewWaiter=null;this.pendingPreview=null;this.publish();}
  }
  previewPresented({clientId,artifactId,token,jobId,worldEpoch,visibleMs,frames}){
    if(!this.owns('b',clientId)||this.clients.b.visible===false)throw Error('B屏可见身份已过期');
    const pending=this.pendingPreview;
    if(!pending||pending.artifactId!==artifactId||pending.token!==token||pending.jobId!==jobId||pending.worldEpoch!==worldEpoch
      ||pending.jobId!==(this.job?.id??null)||pending.worldEpoch!==this.worldEpoch)throw Error('小样显示回执已过期');
    if(!Number.isFinite(visibleMs)||visibleMs<pending.holdMs||visibleMs>60000||this.clock()-pending.createdAt<pending.holdMs)throw Error('独立小样连续可见播放时间不足');
    if(!Number.isInteger(frames)||frames<pending.minFrames||frames>10000)throw Error('独立小样实际绘制帧数不足');
    this.previewWaiter?.resolve({artifactId,jobId,worldEpoch,visibleMs,frames});return {ok:true};
  }
  shortProgram(p){return ['{',...Object.entries(p).map(([k,v],i,arr)=>`  "${k}": ${JSON.stringify(v)}${i<arr.length-1?',':''}`),'}'].join('\n');}
  planningWorldDigest(){
    // Candidate selection already accounts for historical family/variant use.
    // The planner needs current composition, not each object's identifiers,
    // coordinates and edge list; arrangement receives its own bounded mount table.
    const items=(this.world?.items||[]).filter(item=>item.phase!=='archived');
    if(!items.length)return {empty:true,paused:this.worldPaused,visibleWorks:0};
    const familyCounts={},arrangementCounts={},neighbors=new Map(items.map(item=>[item.id,[]]));
    for(const item of items){
      const family=item.program?.family||item.kind,mode=item.arrangement?.mode||'cluster';
      familyCounts[family]=(familyCounts[family]||0)+1;arrangementCounts[mode]=(arrangementCounts[mode]||0)+1;
    }
    let connections=0;
    for(const edge of this.world?.connections||[])if(neighbors.has(edge.a)&&neighbors.has(edge.b)){
      connections++;neighbors.get(edge.a).push(edge.b);neighbors.get(edge.b).push(edge.a);
    }
    const seen=new Set(),connectedGroupSizes=[];
    for(const id of neighbors.keys())if(!seen.has(id)){
      const pending=[id];seen.add(id);let size=0;
      while(pending.length){const at=pending.pop();size++;for(const next of neighbors.get(at))if(!seen.has(next)){seen.add(next);pending.push(next);}}
      connectedGroupSizes.push(size);
    }
    return {empty:items.length===0,paused:this.worldPaused,visibleWorks:items.length,
      residentWorks:items.filter(item=>['birth','active'].includes(item.phase)).length,
      dissolvingWorks:items.filter(item=>item.phase==='dissolving').length,
      familyCounts,arrangementCounts,connections,connectedGroupSizes:connectedGroupSizes.sort((a,b)=>b-a)};
  }
  worldDigest(){
    const round=value=>Number.isFinite(value)?Math.round(value*1000)/1000:null;
    const visible=(this.world?.items||[]).filter(item=>item.phase!=='archived');
    const ids=new Set(visible.map(item=>item.id));
    const edges=(this.world?.connections||[]).filter(edge=>ids.has(edge.a)&&ids.has(edge.b));
    const residents=visible.filter(item=>['birth','active'].includes(item.phase));
    const retiringNext=residents.length>=MAX_RESIDENTS?residents[0]?.id:null;
    const items=visible.map(item=>{
      const degree=edges.filter(edge=>edge.a===item.id||edge.b===item.id).length;
      const mode=item.arrangement?.mode||'cluster';
      const eligibleTarget=['birth','active'].includes(item.phase)&&mode!=='independent'&&degree<3&&item.id!==retiringNext;
      return {id:item.id,kind:item.kind,family:item.program?.family,count:item.program?.count,variant:item.program?.variant,
        mode,degree,phase:item.phase,x:round(item.x),y:round(item.y),scale:round(item.scale),mountRole:assemblyRole(item),
        availableLinks:eligibleTarget?Math.max(0,3-degree):0,eligibleTarget,
        group:null};
    });
    const byId=new Map(items.map(item=>[item.id,item]));
    const neighbors=new Map(residents.map(item=>[item.id,[]]));
    for(const edge of edges)if(neighbors.has(edge.a)&&neighbors.has(edge.b)){
      neighbors.get(edge.a).push(edge.b);neighbors.get(edge.b).push(edge.a);
    }
    const groups=[],seen=new Set();
    for(const id of neighbors.keys())if(!seen.has(id)){
      const pending=[id],members=[];seen.add(id);
      while(pending.length){const at=pending.pop();members.push(at);for(const next of neighbors.get(at))if(!seen.has(next)){seen.add(next);pending.push(next);}}
      members.sort();const group=members[0];for(const member of members)byId.get(member).group=group;
      groups.push({id:group,members,size:members.length,eligibleTargets:members.filter(member=>byId.get(member).eligibleTarget),
        largestScale:Math.max(...members.map(member=>byId.get(member).scale||0))});
    }
    const area=4*WORLD_LIMITS.x*WORLD_LIMITS.y;
    const regions=Object.fromEntries(['upperLeft','upperRight','lowerLeft','lowerRight'].map(key=>[key,{count:0,mountAreaRatio:0}]));
    let sum=0;
    for(const item of residents){
      const key=`${item.y<0?'upper':'lower'}${item.x<0?'Left':'Right'}`;
      const occupied=Number.isFinite(item.scale)?Math.PI*item.scale**2/area:0;
      regions[key].count++;regions[key].mountAreaRatio+=occupied*4;sum+=occupied;
    }
    for(const region of Object.values(regions))region.mountAreaRatio=round(region.mountAreaRatio);
    return {items,connections:edges.map(({a,b})=>({a,b})),groups,
      occupancy:{basis:'resident mount circles; summed area, overlaps not removed; not visible pixel coverage',
        mountAreaRatio:round(sum),regions},retiringNext};
  }
  async tick(){
    const now=this.clock();for(const [id,img] of this.images)if(now-img.at>120000)this.images.delete(id);
    if(this.pendingCapture&&!this.screens().b?.online)this.captureWaiter?.reject(new Error('B屏已离线，截图尚未确认显示'));
    if(this.lastPresence.at&&now-this.lastPresence.at>6000){this.lastPresence={present:null,at:0};this.absentSince=null;}
    if(this.phase==='cooldown'&&now>=this.cooldownUntil){this.phase=this.running?'waiting':'stopped';this.publish();}
    this.openChat();
    // A fresh positive observation reserves new inference for the visitor.
    // Presence never aborts an existing exchange; accepting a capture does.
    if(this.job||this.pendingAdmission||this.idleController||this.llm.active||!this.config.idleEnabled||!this.chatVisible()||this.lastPresence.present===true||now<this.nextIdleAt)return;
    const controller=new AbortController(),owner=this.clients.b.clientId;this.idleController=controller;let settleIdle;this.idleSettled=new Promise(resolve=>{settleIdle=resolve;});this.phase='idle';this.publish();
    const available=()=>!controller.signal.aborted&&!this.job&&!this.pendingAdmission&&this.config.idleEnabled&&this.owns('b',owner)&&this.chatVisible();
    try{
      // Three concrete speech acts, including one director turn per exchange.
      // The model gets facts and a job, never a philosophical question cascade.
      const exchange=this.idleTurn++,plan=dialoguePlan(exchange,{running:this.running,worldPaused:this.worldPaused,world:this.worldDigest(),completed:this.completed});
      const replies=[];this.idleHistory??=[];
      for(let turn=0;turn<3&&available();turn++){
        const role=plan.roles[turn],history=this.messages.filter(m=>m.kind==='text').map(m=>m.text);
        const localText=localDialogue(plan,turn,history,exchange);
        let reply=localText,provenance=this.config.mode==='rehearsal'?'rehearsal':'local-dialogue',guardReason;
        if(this.config.mode!=='rehearsal'&&this.clock()>=this.idleBackoffUntil){
          try{
            const data=await this.speak(role,{prompt:dialoguePrompt(plan,turn,replies,history),
              schema:objectSchema({message:textSchema}),tokens:100,timeoutSec:12,recordRound:false,demo:{message:localText}},controller.signal);
            const text=normalizeChat(data.message);
            guardReason=assessChat(text,{history:[...this.idleHistory,...history],answerRequired:/[?？]/.test(history.at(-1)||''),jargon:plan.jargon,emoji:plan.emoji,turn});
            if(guardReason)this.emit('chat-fallback',{source:'local-dialogue',reason:guardReason,topic:plan.id});
            else{reply=text;provenance='model-dialogue';}
          }catch(error){
            if(!available())break;
            this.idleBackoffUntil=this.clock()+60000;
            this.emit('chat-fallback',{source:'local-dialogue',error:String(error.message).slice(0,160),retryAt:this.idleBackoffUntil});
          }
        }
        if(!available())break;
        this.message(role,reply,{provenance,dialogue:true,jobId:null,topic:plan.id,dialogueSeat:turn+1,
          ...(guardReason?{dialogueGuard:guardReason}:{}),
          ...(provenance==='local-dialogue'?{caption:'本地编排 · 非模型输出'}:provenance==='rehearsal'?{caption:'排练编排 · 非模型输出'}:{})});
        replies.push({role:ROLES.find(r=>r.id===role)?.name||role,text:reply});
        this.idleHistory.push(normalizeChat(reply));this.idleHistory=this.idleHistory.slice(-64);
        if(turn<2)await sleep(this.demoDelay===0?0:2000,controller.signal);
      }
    }catch{ /* accepted observations, stop-system, and B handover cancel this exchange */ }
    finally{
      if(this.idleController===controller)this.idleController=null;settleIdle();
      this.lastIdle=this.clock();this.nextIdleAt=Math.max(this.nextIdleAt,controller.signal.aborted?this.lastIdle:this.lastIdle+this.config.idleIntervalSec*1000);
      if(!this.job&&!this.pendingAdmission)this.phase=this.running?(this.clock()<this.cooldownUntil?'cooldown':'waiting'):'stopped';
      this.publish();
    }
  }
}
