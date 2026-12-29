// Real structure-generation comparison; deliberately does not run B/C rounds.
// Importing this module only exposes the fixed corpus, never starts inference.
import {mkdir,readFile,writeFile,appendFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Coordinator} from '../server/coordinator.js';
import {Ollama} from '../server/ollama.js';
import {generationPlan,rehearsalProgram,validateGenerationSelection} from '../server/selection.js';
import {FAMILIES} from '../src/generation/index.js';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const QA='http://127.0.0.1:18132';
const hash=value=>createHash('sha256').update(value).digest('hex');
const fixtureFace=seed=>Array.from({length:32},(_,i)=>{const a=i*Math.PI/16-Math.PI/2;return{x:Math.cos(a)*(.45+.025*Math.sin(a*3+seed)),y:Math.sin(a)*.64};});

/** Read the exact trusted production template, including its empty first-try
 * repair suffix. A production edit that changes its location fails loudly.
 * The model output is never evaluated as JavaScript.
 */
export async function buildCases(){
  const source=await readFile(join(ROOT,'server/coordinator.js'),'utf8');
  const match=source.match(/const candidate=await this\.speak\('generate',\{purpose:'structure',model:cfg\.codeModel,tokens:450,schema:ruleSchema,prompt:([\s\S]*?),demo:sample\},signal\);/);
  if(!match||!match[1].startsWith('`')||!match[1].endsWith('`'))throw Error('Production generate prompt changed; update this extractor before comparing models');
  const promptFor=new Function('plan','direction','data','ruleSchema','lastError','program',`return ${match[1]};`);
  const cases=[],history=[];
  const layers=Math.max(...FAMILIES.map(family=>family.variants.length));
  for(let variantIndex=0;variantIndex<layers;variantIndex++)for(const family of FAMILIES){
    if(variantIndex>=family.variants.length)continue;
    const serial=cases.length+1,variant=family.variants[variantIndex],design=`${family.id}/${variant}`;
    const plan=generationPlan({design,history,serial}),face=fixtureFace(serial);
    const width=Math.max(...face.map(p=>p.x))-Math.min(...face.map(p=>p.x));
    const height=Math.max(...face.map(p=>p.y))-Math.min(...face.map(p=>p.y));
    const measurements={source:'synthetic',contourPoints:32,widthHeightRatio:Number((width/height).toFixed(4))};
    const direction={design,message:`我选择${family.title}，因为它的结构适合呈现${family.description}。`};
    const prompt=promptFor(plan,direction,JSON.stringify(measurements),plan.schema,'',undefined);
    cases.push({id:`${String(serial).padStart(2,'0')}-${family.id}-${variant}`,serial,design,direction,face,measurements,
      seed:serial*2654435761>>>0,inherited:[],history:structuredClone(history),plan,prompt,promptSha256:hash(prompt)});
    const baseline=rehearsalProgram(plan);
    history.push({family:family.id,variant,operations:baseline.operations.map(operation=>operation.op)});
    // Match the planner history's production representation; no model result
    // changes the later corpus, so every compared model receives identical tasks.
  }
  return {cases,productionSourceSha256:hash(source),templateSha256:hash(match[1])};
}

function options(args,corpusSize){
  const result={models:['qwen3.5:4b','qwen3.5:9b-q4_K_M'],limit:corpusSize,offset:0,out:join(ROOT,'artifacts/model-choice-2026-09-20')};
  for(const argument of args){
    const match=argument.match(/^--(models|limit|offset|out)=(.+)$/);
    if(!match)throw Error('Use --models=qwen3.5:4b,qwen3.5:9b-q4_K_M --limit=N --offset=0 --out=directory');
    if(match[1]==='models')result.models=[...new Set(match[2].split(',').map(value=>value.trim()).filter(Boolean))];
    else if(match[1]==='limit')result.limit=Number(match[2]);
    else if(match[1]==='offset')result.offset=Number(match[2]);
    else result.out=resolve(match[2]);
  }
  if(!result.models.length||result.models.length>8||result.models.some(model=>model.length>100))throw Error('Provide 1–8 model names');
  if(!Number.isInteger(result.limit)||result.limit<1||result.limit>corpusSize)throw Error(`--limit must be an integer from 1 to ${corpusSize}`);
  if(!Number.isInteger(result.offset)||result.offset<0||result.offset>=corpusSize||result.offset+result.limit>corpusSize)throw Error(`Selected range exceeds the ${corpusSize}-case corpus`);
  return result;
}
function assertQuiet(state){
  if(state.running!==false||state.job!==null||state.inference?.busy!==false||state.config?.idleEnabled!==false){
    const error=Error('18132 must have running:false, job:null, inference.busy:false and config.idleEnabled:false; this script never changes those settings');
    error.code='QA_NOT_QUIET';throw error;
  }
}
async function qaState(signal){
  const response=await fetch(`${QA}/api/state`,{signal:AbortSignal.any([AbortSignal.timeout(8000),...(signal?[signal]:[])]),cache:'no-store'});
  if(!response.ok)throw Error(`QA state HTTP ${response.status}`);return response.json();
}
function performanceSample(state,question){
  const screen=id=>{const value=state.screens?.[id];return value?{online:value.online,visible:value.visible,at:value.at,stats:value.stats}:null;};
  return {at:new Date().toISOString(),question:question?{id:question.caseId,model:question.model}:null,serverTime:state.serverTime,
    running:state.running,worldPaused:state.worldPaused,phase:state.phase,job:state.job?.id||null,
    coordinatorInferenceBusy:state.inference?.busy,worldItems:state.world?.items?.length||0,a:screen('a'),c:screen('c')};
}
async function collectRaw(response,record){
  if(!response.body)return;
  const reader=response.body.getReader(),decoder=new TextDecoder();let size=0;
  record.rawStream='';
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>1024*1024){record.rawReadError='raw log capped at 1 MiB';await reader.cancel();break;}
      record.rawStream+=decoder.decode(value,{stream:true});
    }
    record.rawStream+=decoder.decode();
  }catch(error){record.rawReadError=String(error.message||error);}
  finally{reader.releaseLock();}
  record.modelText='';record.thinking='';
  for(const line of record.rawStream.split('\n')){
    if(!line.trim())continue;
    try{const row=JSON.parse(line);record.modelText+=row.message?.content||'';record.thinking+=row.message?.thinking||'';
      if(row.done)record.finalChunk=row;
    }catch{/* Preserve the raw malformed/incomplete line above. */}
  }
}
const slug=value=>value.replace(/[^a-zA-Z0-9._-]+/g,'_');
export function modelSummary(records){
  const evaluated=records.filter(row=>row.outcome!=='interrupted');
  const numbers=evaluated.map(row=>row.elapsedSeconds).filter(Number.isFinite).sort((a,b)=>a-b);
  const percentile=p=>numbers.length?numbers[Math.min(numbers.length-1,Math.ceil(numbers.length*p)-1)]:null;
  return {attempted:records.length,evaluated:evaluated.length,interrupted:records.length-evaluated.length,
    firstAttemptPassed:evaluated.filter(row=>row.passed).length,firstAttemptFailed:evaluated.filter(row=>!row.passed).length,
    invalidResponses:evaluated.filter(row=>row.outcome==='invalid').length,
    modelRequestErrors:evaluated.filter(row=>row.outcome==='request-error').length,
    medianSeconds:percentile(.5),p95Seconds:percentile(.95),maxSeconds:numbers.at(-1)??null,
    firstAttemptOnly:true,automaticRepair:false};
}

export async function main(args=process.argv.slice(2)){
  const corpus=await buildCases(),cfg=options(args,corpus.cases.length),cases=corpus.cases.slice(cfg.offset,cfg.offset+cfg.limit);
  // Refuse an occupied exhibit before creating any Ollama request or log run.
  const initial=await qaState();assertQuiet(initial);
  await mkdir(cfg.out,{recursive:true});
  const started=Date.now(),abort=new AbortController(),monitorAbort=new AbortController();
  let current=null,monitor,interrupted=false,fatal=null,unloaded=false,telemetryError=null,manifestWritten=false;
  const records=[],requests=[],readers=new Set();
  const productionFetch=globalThis.fetch;
  const llm=new Ollama({fetch:async(url,init={})=>{
    let body=init.body?JSON.parse(init.body):null,originalRequest=body?structuredClone(body):null;
    if(String(url).endsWith('/api/chat')){
      // The sole transport overrides: same ctx/batch/sampling/token budget,
      // automatic GPU placement for both models and two CPU threads each.
      delete body.options.num_gpu;body.options.num_thread=2;
      init={...init,body:JSON.stringify(body)};
    }
    const record={at:new Date().toISOString(),caseId:current?.caseId||null,model:body?.model||null,url:String(url),
      method:init.method||'GET',originalRequest,actualRequest:body};requests.push(record);current?.requests.push(record);
    let response;
    try{response=await productionFetch(url,init);record.status=response.status;}
    catch(error){record.error=String(error.message||error);throw error;}
    if(String(url).endsWith('/api/chat')){
      const pending=collectRaw(response.clone(),record);readers.add(pending);pending.finally(()=>readers.delete(pending));
    }
    return response;
  }});
  const coordinator=new Coordinator({store:{},llm});
  const stop=()=>{interrupted=true;abort.abort(new Error('Comparison interrupted'));llm.cancel();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  const manifest={startedAt:new Date(started).toISOString(),models:cfg.models,limit:cfg.limit,offset:cfg.offset,
    corpusSize:corpus.cases.length,order:'variant layer, then family catalog order',productionSourceSha256:corpus.productionSourceSha256,
    templateSha256:corpus.templateSha256,qa:QA,
    validation:'production generationPlan.schema + Coordinator.speak structure prompt/system + validateGenerationSelection + Coordinator.check',
    overrides:{removeOption:'num_gpu',num_thread:2},tokens:450,timeoutSec:coordinator.config.generationTimeoutSec,
    scope:'Offline synthetic structure first-attempt compliance. A/C heartbeats measure concurrent rendering only; not a B/C creation, presentation or admission test.',
    firstAttemptOnly:true,automaticRepair:false,liveCameraInput:false};
  try{
    // Distinct --out directories preserve pilot and comparison runs.
    await writeFile(join(cfg.out,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
    manifestWritten=true;
    await writeFile(join(cfg.out,'cases.json'),JSON.stringify(cases,null,2));
    await appendFile(join(cfg.out,'screen-samples.jsonl'),JSON.stringify(performanceSample(initial,null))+'\n');
    console.log(`Structure first-attempt comparison: ${cfg.models.join(', ')} × ${cases.length}; ${cfg.out}`);
    const installed=await llm.models();
    for(const model of cfg.models)if(!installed.some(item=>item.name===model||item.model===model))throw Error(`Model not installed: ${model}; no download attempted`);
    monitor=(async()=>{
      let consecutiveFailures=0;
      while(!monitorAbort.signal.aborted){
        await delay(2000,undefined,{signal:monitorAbort.signal}).catch(()=>{});if(monitorAbort.signal.aborted)break;
        try{
          const state=await qaState(monitorAbort.signal);assertQuiet(state);consecutiveFailures=0;
          await appendFile(join(cfg.out,'screen-samples.jsonl'),JSON.stringify(performanceSample(state,current))+'\n');
        }catch(error){
          if(monitorAbort.signal.aborted)break;
          telemetryError=String(error.message||error);
          consecutiveFailures++;
          await appendFile(join(cfg.out,'screen-samples.jsonl'),JSON.stringify({at:new Date().toISOString(),error:telemetryError,
            consecutiveFailures,preconditionChanged:error.code==='QA_NOT_QUIET'})+'\n');
          // A delayed HTTP response does not establish that another job began.
          // An actual non-quiet state stops immediately; two unavailable reads
          // stop the comparison as a harness interruption, not a model failure.
          if(error.code==='QA_NOT_QUIET'||consecutiveFailures>=2){
            abort.abort(new Error(`QA monitoring interrupted comparison: ${telemetryError}`));llm.cancel();break;
          }
        }
      }
    })();
    for(const model of cfg.models){
      const directory=join(cfg.out,slug(model));await mkdir(directory,{recursive:true});
      for(const item of cases){
        abort.signal.throwIfAborted();assertQuiet(await qaState(abort.signal));
        current={caseId:item.id,model,requests:[]};const began=performance.now();
        const result={caseId:item.id,serial:item.serial,model,design:item.design,count:item.plan.count,
          operationCandidates:item.plan.operations.map(value=>value.op),promptSha256:item.promptSha256,
          beganAt:new Date().toISOString(),passed:false,outcome:null,firstAttemptOnly:true,automaticRepair:false,stage:'inference'};
        console.log(`[START] ${model} ${item.id} count=${item.plan.count} ops=${result.operationCandidates.join(',')}`);
        try{
          const candidate=await coordinator.speak('generate',{purpose:'structure',model,tokens:450,
            schema:item.plan.schema,prompt:item.prompt,recordRound:false},abort.signal);
          result.candidate=candidate;result.stage='selection';
          const program=validateGenerationSelection(candidate,item.plan);result.stage='compile-and-geometry';
          const built=coordinator.check(program,{seed:item.seed,face:item.face,inherited:item.inherited,provenance:'model'});
          result.program=program;result.summary=built.summary;result.compiledSourceSha256=hash(built.source);
          result.passed=true;result.outcome='passed';result.stage='passed';
        }catch(error){
          result.error=String(error.message||error);result.errorName=error.name;
          result.outcome=abort.signal.aborted?'interrupted':result.stage!=='inference'||error instanceof SyntaxError?'invalid':'request-error';
          if(result.outcome==='interrupted')result.passed=null;
        }
        finally{
          await Promise.allSettled([...readers]);
          result.elapsedSeconds=(performance.now()-began)/1000;result.metrics=llm.last;
          result.requests=current.requests;
          result.rawModelText=current.requests.filter(request=>request.modelText!==undefined).map(request=>request.modelText).join('');
          records.push(result);await writeFile(join(directory,`${item.id}.json`),JSON.stringify(result,null,2));
          await appendFile(join(cfg.out,'progress.jsonl'),JSON.stringify({at:new Date().toISOString(),...result,requests:undefined,program:undefined,candidate:undefined,rawModelText:undefined})+'\n');
          console.log(`[${result.outcome==='interrupted'?'INTERRUPTED':result.passed?'PASS':'FAIL'}] ${model} ${item.id} ${result.elapsedSeconds.toFixed(2)}s${result.error?` ${result.stage}: ${result.error}`:''}`);
          current=null;
        }
        abort.signal.throwIfAborted();
      }
    }
  }catch(error){fatal=String(error.message||error);console.error(`[STOP] ${fatal}`);}
  finally{
    monitorAbort.abort();if(monitor)await monitor;
    unloaded=await llm.unload();await Promise.allSettled([...readers]);
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
    const summary={...manifest,endedAt:new Date().toISOString(),elapsedSeconds:(Date.now()-started)/1000,
      complete:records.length===cfg.models.length*cases.length&&!fatal&&!abort.signal.aborted,
      interrupted:interrupted||abort.signal.aborted,fatal,telemetryError,unloaded,
      byModel:Object.fromEntries(cfg.models.map(model=>[model,modelSummary(records.filter(row=>row.model===model))]))};
    if(manifestWritten){
      await writeFile(join(cfg.out,'summary.json'),JSON.stringify(summary,null,2));
      await writeFile(join(cfg.out,'actual-requests.json'),JSON.stringify(requests,null,2));
    }
    console.log(JSON.stringify(summary,null,2));
    if(fatal||!unloaded)process.exitCode=1;
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
