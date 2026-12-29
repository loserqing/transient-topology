// Read-only wall-clock monitor. It does not generate visitors, alter state or
// mistake simulated world time for elapsed time. Run alongside a real exhibit.
import {mkdir,appendFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {RoundOutcomeTracker} from './round-outcome-tracker.mjs';
const args=Object.fromEntries(process.argv.slice(2).map(value=>value.replace(/^--/,'').split('=')));
const hours=Number(args.hours??8),interval=Number(args.interval??30);
if(!Number.isFinite(hours)||hours<=0||hours>72||!Number.isFinite(interval)||interval<1||interval>300)throw Error('使用 --hours=8 --interval=30（秒）');
const base=args.url||'http://127.0.0.1:18130';
const out=resolve(args.out||`artifacts/endurance-${new Date().toISOString().replace(/[:.]/g,'-')}`);
await mkdir(out,{recursive:true});
const started=Date.now(),deadline=started+hours*3600000,controller=new AbortController();
process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());
let samples=0,failures=0,maxRss=0,maxHeap=0,restarts=0,lastPid=null;
let issueSamples=0,snapshotIssueSamples=0,roundFailureSamples=0,cameraSamples=0,modelBusySamples=0,rehearsalSamples=0,maxInstances=0;
const outcomes=new RoundOutcomeTracker({startedAt:started});
const warnings=new Set();
console.log(`只读持续监测 ${hours} 小时：${base}；记录 ${out}`);
while(!controller.signal.aborted){
 const sampledAt=Date.now();
 let record;
 try{
  const [state,health]=await Promise.all(['/api/state','/api/health'].map(async path=>{
   const r=await fetch(base+path,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
   if(!r.ok)throw Error(`${path}: HTTP ${r.status}`);return r.json();
  }));
  const c=state.screens?.c?.stats||{},b=state.screens?.b?.stats||{};
  const issues=[];
  if(lastPid!==null&&health.pid!==lastPid)restarts++;lastPid=health.pid;
  const roundOutcomes=outcomes.observe(state,{pid:health.pid});
  if(health.roundAgeSeconds>(state.config.roundTimeoutSec||240)+15)issues.push('创作轮次超过截止时间');
  if((c.runtimes||0)>20)issues.push('作品运行时超过预算');
  if(!state.worldPaused&&state.screens?.c?.visible!==false&&c.frameAgeMs>12000)issues.push('C屏超过12秒没有完成绘制');
  if(c.lastError)issues.push(`C屏：${String(c.lastError).slice(0,140)}`);
  if((b.previews||0)>18||(b.visibleMessages||0)>18||(b.queuedMessages||0)>32)issues.push('聊天保留内容超过预算');
  if(health.messages>16||health.images>4)issues.push('服务端临时记录超过预算');
  for(const screen of ['a','b','c'])if(!state.screens?.[screen]?.online||state.screens[screen].visible===false)issues.push(`${screen.toUpperCase()}屏未在线可见`);
  if(state.error)issues.push(String(state.error).slice(0,180));
  const snapshotIssues=[...issues];if(snapshotIssues.length)snapshotIssueSamples++;
  if(roundOutcomes.delta.failed>0){roundFailureSamples++;issues.push(`两次采样之间记录 ${roundOutcomes.delta.failed} 轮创作失败，监测累计 ${roundOutcomes.observed.failed} 轮`);}
  if(issues.length)issueSamples++;
  if(state.screens?.a?.stats?.camera==='live')cameraSamples++;
  if(health.inferenceBusy)modelBusySamples++;
  if(state.config.mode==='rehearsal')rehearsalSamples++;
  maxInstances=Math.max(maxInstances,c.instances||0);
  for(const issue of issues)if(!warnings.has(issue)&&warnings.size<100){warnings.add(issue);console.log(`[${new Date().toLocaleTimeString()}] ${issue}`)}
  maxRss=Math.max(maxRss,health.memory.rss);maxHeap=Math.max(maxHeap,health.memory.heapUsed);
  record={sampledAt,elapsedSeconds:(sampledAt-started)/1000,health,completed:state.completed,phase:state.phase,
   worldEpoch:state.worldEpoch,items:state.world?.items?.length||0,fragments:state.world?.fragments?.length||0,
   screens:state.screens,roundOutcomes,snapshotIssues,issues};
 }catch(error){if(controller.signal.aborted)break;failures++;record={sampledAt,elapsedSeconds:(sampledAt-started)/1000,error:error.message};}
 await appendFile(join(out,'samples.jsonl'),JSON.stringify(record)+'\n');samples++;
 if(Date.now()>=deadline)break;
 await delay(Math.min(interval*1000,deadline-Date.now()),undefined,{signal:controller.signal}).catch(()=>{});
}
const seconds=(Date.now()-started)/1000;
const roundSummary=outcomes.summary();
const summary={startedAt:new Date(started).toISOString(),endedAt:new Date().toISOString(),targetHours:hours,
 actualElapsedSeconds:seconds,reachedTarget:seconds>=hours*3600&&!controller.signal.aborted,
 samples,requestFailures:failures,processRestarts:restarts,completedDuringMonitor:roundSummary.successfulRounds,...roundSummary,
 issueSamples,snapshotIssueSamples,roundFailureSamples,cameraSamples,modelBusySamples,rehearsalSamples,maxInstances,
 maxServerRssBytes:maxRss,maxServerHeapBytes:maxHeap,warnings:[...warnings],
 note:'只读实际时长监测。轮次成功/失败按首样本之后的累计计数增量统计，与采样瞬间的snapshot错误分开。旧服务仅能给出失败下界；scope变化或计数回退标为覆盖不完整。是否使用真实摄像头、真实模型及M4三块物理屏须结合现场确认。'};
summary.cleanRun=summary.reachedTarget&&failures===0&&restarts===0&&issueSamples===0&&summary.failedRounds===0&&summary.roundCountCoverage==='complete';
await writeFile(join(out,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
if(!summary.cleanRun)process.exitCode=1;
