// Explicit synthetic observations with real server inference and real B/C ACKs.
// This script never changes exhibition settings, fabricates receipts, or cancels
// a round. Stop triggering five minutes before its wall-clock deadline.
import {mkdir,appendFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const QUIET_TAIL_MS=300000,RECENT_AUDIENCE_MS=45000,PRESENCE_MAX_AGE_MS=6000;
const HELP='node scripts/exercise-exhibition.mjs --url=http://127.0.0.1:18132 --hours=8 --out=artifacts/real-soak [--allow-no-camera]\n默认要求A在线、camera=live且近期明确无人；B/C必须在线可见。显式合成观测调用真实模型，保留全部B/C展示确认。最后5分钟不发新轮；结束或SIGTERM不取消已有轮次。18130始终禁止。';

export function parseExerciseArgs(argv){
  const args={};
  for(let i=0;i<argv.length;i++){
    const part=argv[i];if(part==='--help'||part==='-h')return {help:true};
    if(part==='--allow-no-camera'){args.allowNoCamera=true;continue;}
    const match=/^--(url|hours|out)(?:=(.*))?$/.exec(part);
    if(!match)throw Error(`未知参数：${part}`);
    const value=match[2]??argv[++i];if(!value||value.startsWith('--'))throw Error(`参数缺少值：${match[1]}`);
    args[match[1]]=value;
  }
  if(!args.url)throw Error('必须明确提供隔离服务 --url；禁止使用18130');
  const url=new URL(args.url),port=Number(url.port);
  if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/'||!Number.isInteger(port)||port<1024||port>65535||port===18130)throw Error('只允许明确端口的本机隔离服务URL，禁止18130');
  const hours=Number(args.hours??8);if(!Number.isFinite(hours)||hours<=0||hours>72)throw Error('--hours必须大于0且不超过72');
  return {url:url.origin,hours,out:resolve(args.out||`artifacts/exercise-${new Date().toISOString().replace(/[:.]/g,'-')}`),allowNoCamera:!!args.allowNoCamera};
}

export function recentAudienceAt(state,now,previous=-Infinity){
  let at=previous;
  if(state.presence?.present===true&&Number.isFinite(state.presence.at)&&state.presence.at<=now+2000)at=Math.max(at,state.presence.at);
  if(state.job?.source==='camera')at=Math.max(at,now);
  if(state.latestArtifact?.observationSource==='camera'&&Number.isFinite(state.latestArtifact.createdAt)&&state.latestArtifact.createdAt<=now+2000)at=Math.max(at,state.latestArtifact.createdAt);
  return at;
}

export function exerciseBlockReason(state,now,lastAudienceAt,{allowNoCamera=false}={}){
  if(state.config?.mode!=='live')return 'mode-not-live';
  if(!state.running||state.worldPaused)return 'system-not-running';
  if(state.job||state.pendingAdmission||state.pendingCapture||state.pendingPreview)return 'round-in-progress';
  if(now<state.cooldownUntil)return 'capture-cooldown';
  for(const screen of ['b','c'])if(!state.screens?.[screen]?.online||state.screens[screen].visible===false)return `${screen}-not-visible`;
  if(state.presence?.present===true||now-lastAudienceAt<RECENT_AUDIENCE_MS)return 'real-audience-priority';
  const a=state.screens?.a,cameraLive=!!a?.online&&a.visible!==false&&a.stats?.camera==='live';
  if(!cameraLive)return allowNoCamera?null:'camera-not-live';
  const presence=state.presence;
  if(presence?.present!==false||!Number.isFinite(presence.at)||now-presence.at<0||now-presence.at>PRESENCE_MAX_AGE_MS)return 'absence-not-confirmed';
  return null;
}

function modelEvidence(artifact){
  return artifact?.modelTrace?.slice(0,8).map(call=>({role:call.role,model:call.model,seconds:call.metrics?.seconds,ok:call.metrics?.ok}))||[];
}

export async function runExercise(options,platform={}){
  const now=platform.now||(()=>Date.now()),sleep=platform.sleep||((ms,signal)=>delay(ms,undefined,{signal})),random=platform.random||Math.random;
  const signal=platform.signal||new AbortController().signal;
  const request=platform.request||async function(path,body){
    const response=await fetch(options.url+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),cache:'no-store'});
    const result=await response.json();if(!response.ok){const error=Error(`${path}: HTTP ${response.status} ${String(result.error||'').slice(0,220)}`);error.status=response.status;throw error;}return result;
  };
  if(!platform.writeEvent)await mkdir(options.out,{recursive:true});
  const writeEvent=platform.writeEvent||(event=>appendFile(join(options.out,'exercise.jsonl'),JSON.stringify(event)+'\n'));
  const writeSummary=platform.writeSummary||(summary=>writeFile(join(options.out,'exercise-summary.json'),JSON.stringify(summary,null,2)));
  const started=now(),deadline=started+options.hours*3600000,cutoff=deadline-QUIET_TAIL_MS;
  const summary={startedAt:new Date(started).toISOString(),targetHours:options.hours,url:options.url,allowNoCamera:options.allowNoCamera,
    observationSource:'synthetic',requiredModelMode:'live',submitted:0,admitted:0,endedWithoutAdmission:0,sessionRestartsDuringOwnedRound:0,requestFailures:0,uncertainSubmissions:0,polls:0,lastErrors:[]};
  const jitter=()=>90000+Math.floor(Math.max(0,Math.min(.999999,random()))*30001);
  let nextAttemptAt=started+jitter(),lastAudienceAt=-Infinity,lastLogAt=-Infinity,lastReason=null,failures=0,owned=null,submitting=false;
  const log=async(type,details={})=>writeEvent({at:new Date(now()).toISOString(),elapsedSeconds:(now()-started)/1000,type,...details});
  await log('started',{url:options.url,targetHours:options.hours,allowNoCamera:options.allowNoCamera,observationSource:'synthetic',inference:'actual-server-models',newRoundsStopAt:new Date(cutoff).toISOString(),note:'不伪造截图、不发送显示回执、不调整设置、不取消轮次'});
  try{
    while(!signal.aborted&&now()<deadline){
      let waitMs=5000;
      try{
        const state=await request('/api/state');if(signal.aborted)break;
        summary.polls++;failures=0;lastAudienceAt=recentAudienceAt(state,now(),lastAudienceAt);
        if(owned&&(state.worldEpoch!==owned.worldEpoch||state.job?.id!==owned.jobId)){
          const artifact=state.latestArtifact?.jobId===owned.jobId?state.latestArtifact:null;
          const restarted=state.worldEpoch!==owned.worldEpoch;
          const admitted=!restarted&&artifact&&state.lastAdmission?.artifactId===artifact.id;
          if(restarted)summary.sessionRestartsDuringOwnedRound++;else if(admitted)summary.admitted++;else summary.endedWithoutAdmission++;
          await log('owned-round-ended',{...owned,outcome:restarted?'session-restarted':admitted?'admitted':'ended-without-observed-admission',artifactId:artifact?.id,artifactProvenance:artifact?.provenance,modelEvidence:modelEvidence(artifact),error:state.error?String(state.error).slice(0,400):null});
          owned=null;
        }
        const block=exerciseBlockReason(state,now(),lastAudienceAt,options);
        const reason=now()>=cutoff?'final-five-minutes':block||(now()<nextAttemptAt?'waiting-for-next-slot':null);
        if(reason!==lastReason||now()-lastLogAt>=60000){
          await log('observed',{reason,phase:state.phase,worldEpoch:state.worldEpoch,jobId:state.job?.id||null,jobSource:state.job?.source||null,ownedJobId:owned?.jobId||null,completed:state.completed,
            camera:state.screens?.a?.stats?.camera||null,presence:state.presence?.present??null,modelMode:state.config?.mode,models:{chat:state.config?.chatModel,code:state.config?.codeModel}});
          lastLogAt=now();lastReason=reason;
        }
        if(!reason){
          // The coordinator performs its own current busy/cooldown checks; any
          // camera round accepted first makes this POST fail without a queue.
          submitting=true;const accepted=await request('/api/admin/simulate',{});submitting=false;
          if(accepted.accepted!==true||!/^round-\d{6,12}$/.test(accepted.jobId))throw Error('合成观测未返回有效轮次编号');
          owned={jobId:accepted.jobId,worldEpoch:state.worldEpoch,submittedAt:new Date(now()).toISOString(),observationSource:'synthetic',requestedModelMode:'live'};
          summary.submitted++;nextAttemptAt=now()+jitter();
          await log('submitted',{...owned,nextAttemptAt:new Date(nextAttemptAt).toISOString(),note:'沿用服务端真实模型与B/C显示确认流程'});
        }
      }catch(error){
        if(submitting){if(!Number.isInteger(error.status))summary.uncertainSubmissions++;submitting=false;}
        if(signal.aborted){await log('interrupted-request',{error:String(error.message).slice(0,400),note:'停止触发；未尝试取消任何服务端轮次'});break;}
        summary.requestFailures++;failures++;const message=String(error.message).slice(0,400);
        summary.lastErrors.push(message);summary.lastErrors=summary.lastErrors.slice(-20);
        waitMs=Math.min(120000,10000*2**Math.min(failures-1,4));nextAttemptAt=Math.max(nextAttemptAt,now()+waitMs);
        await log('request-error',{error:message,retryAfterSeconds:waitMs/1000,uncertainSubmissions:summary.uncertainSubmissions});
      }
      const remaining=deadline-now();if(remaining<=0)break;
      await sleep(Math.min(waitMs,remaining),signal).catch(error=>{if(!signal.aborted)throw error;});
    }
  }finally{
    const ended=now();Object.assign(summary,{endedAt:new Date(ended).toISOString(),actualElapsedSeconds:(ended-started)/1000,reachedTarget:ended>=deadline&&!signal.aborted,interrupted:signal.aborted,unfinishedOwnedRound:owned,
      note:'显式合成观测；模型与显示结果须结合服务日志和modelEvidence验证。停止仅结束负载循环，已有轮次由服务端原有超时收尾；未取消或更改任何展览任务。'});
    await log('finished',{...summary});await writeSummary(summary);
  }
  return summary;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const options=parseExerciseArgs(process.argv.slice(2));
    if(options.help)console.log(HELP);
    else{
      const controller=new AbortController();const stop=()=>controller.abort();
      process.once('SIGINT',stop);process.once('SIGTERM',stop);
      console.log(`真实时间访客负载 ${options.hours} 小时：${options.url}；日志 ${options.out}；观测明确标为synthetic，要求live模型。`);
      try{console.log(JSON.stringify(await runExercise(options,{signal:controller.signal}),null,2));}
      finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
    }
  }catch(error){console.error(error.message);process.exitCode=1;}
}
