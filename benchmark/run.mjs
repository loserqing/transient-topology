import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import os from 'node:os';
import { CASES } from './cases.mjs';
import { KERNEL_CASES, wrapKernel } from './kernels.mjs';
const ALL_CASES=[...CASES,...KERNEL_CASES];

const API = 'http://127.0.0.1:11434';
const mode = process.argv[2] || 'baseline';
const ROOT = resolve(mode.startsWith('q9-') ? 'benchmark/results/2026-09-19-qwen9b' : 'benchmark/results/2026-09-19-capability');
const OUT_TOKENS = { plan:1024, motion:1536, builder:2048, class:3072 };
const qwen = 'qwen3.5:4b', larger = 'deepseek-r1:8b', qwen9 = 'qwen3.5:9b-q4_K_M';
const OFFICIAL_NONTHINK={temperature:0.7,top_p:0.8,top_k:20,min_p:0,presence_penalty:1.5,repeat_penalty:1};
const OFFICIAL_THINK_CODING={temperature:0.6,top_p:0.95,top_k:20,min_p:0,presence_penalty:0,repeat_penalty:1};
const groups = {
  'q9-thinking': [{caseSpec:CASES.find(c=>c.task==='class'&&c.variant==='orbit'),model:qwen9,think:true,repeat:1,group:'q9-thinking',sampling:OFFICIAL_THINK_CODING,timeoutMs:240000}],
  'q9-official': ['motion','builder','class'].map(task=>({caseSpec:CASES.find(c=>c.task===task&&c.variant==='face'),model:qwen9,think:false,repeat:1,group:'q9-official',sampling:OFFICIAL_NONTHINK})),
  'q9-official-q4': ['motion','builder','class'].map(task=>({caseSpec:CASES.find(c=>c.task===task&&c.variant==='face'),model:qwen,think:false,repeat:1,group:'q4-official',sampling:OFFICIAL_NONTHINK})),
  'q9-baseline': CASES.filter(c=>c.task!=='plan').map(caseSpec=>({caseSpec,model:qwen9,think:false,repeat:1,group:'q9-base'})),
  'q9-kernels': [1,2].flatMap(repeat=>KERNEL_CASES.map(caseSpec=>({caseSpec,model:qwen9,think:false,repeat,group:'q9-kernel'}))),
  baseline: CASES.map(caseSpec=>({caseSpec,model:qwen,think:false,repeat:1,group:'q4-base'})),
  repeat: CASES.filter(c=>['motion','builder'].includes(c.task)).map(caseSpec=>({caseSpec,model:qwen,think:false,repeat:2,group:'q4-repeat'})),
  compare: CASES.filter(c=>['motion','builder'].includes(c.task)).map(caseSpec=>({caseSpec,model:larger,think:false,repeat:1,group:'r8-base'})),
  thinking: ['motion','builder','class'].map(task=>({caseSpec:CASES.find(c=>c.task===task),model:qwen,think:true,repeat:1,group:'q4-think'})),
  kernels: [1,2].flatMap(repeat=>KERNEL_CASES.map(caseSpec=>({caseSpec,model:qwen,think:false,repeat,group:'q4-kernel'}))),
};
await mkdir(ROOT,{recursive:true});

async function api(path,body,timeout=15000) {
  const response=await fetch(API+path,{...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(timeout)});
  const text=await response.text();
  if(!response.ok)throw new Error(`Ollama ${response.status}: ${text.slice(0,800)}`);
  return JSON.parse(text);
}
async function generate(request,timeout) {
  const start=performance.now();
  let content='',thinking='',buffer='',last={},firstTokenSeconds=null,firstAnswerSeconds=null;
  try{
    const response=await fetch(API+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request),signal:AbortSignal.timeout(timeout)});
    if(!response.ok)throw new Error(`Ollama ${response.status}: ${(await response.text()).slice(0,800)}`);
    const decoder=new TextDecoder();
    for await(const bytes of response.body){
      buffer+=decoder.decode(bytes,{stream:true});
      let newline;
      while((newline=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);if(!line)continue;
        const part=JSON.parse(line);if(part.error)throw new Error(part.error);
        const message=part.message||{};
        if(firstTokenSeconds===null&&(message.content||message.thinking))firstTokenSeconds=(performance.now()-start)/1000;
        if(firstAnswerSeconds===null&&message.content)firstAnswerSeconds=(performance.now()-start)/1000;
        content+=message.content||'';thinking+=message.thinking||'';last=part;
      }
    }
    if(buffer.trim()){const part=JSON.parse(buffer);content+=part.message?.content||'';thinking+=part.message?.thinking||'';last=part;}
    if(!last.done)throw new Error('Generation stream ended without a completion receipt');
    return {...last,message:{role:'assistant',content,thinking},timing:{firstTokenSeconds,firstAnswerSeconds}};
  }catch(error){error.partial={content,thinking,firstTokenSeconds,firstAnswerSeconds};throw error;}
}
async function save(name,value) {await writeFile(join(ROOT,name),JSON.stringify(value,null,2)+'\n');}
function sourceOnly(text='') {
  const match=text.trim().match(/^```(?:javascript|js|json)?\s*\n([\s\S]*?)\n```$/i);
  return match?match[1]:text.trim();
}

const tags=await api('/api/tags');
const available=new Map(tags.models.map(model=>[model.name,model]));
const SAMPLING={temperature:0.2,top_p:0.95,top_k:20,presence_penalty:0,repeat_penalty:1};
const meta={date:new Date().toISOString(),mode,host:{platform:os.platform(),arch:os.arch(),chip:os.cpus()[0]?.model,memoryBytes:os.totalmem()},ollama:await api('/api/version'),models:tags.models,policy:{num_ctx:8192,...SAMPLING,...(mode.includes('official')?OFFICIAL_NONTHINK:{}),...(mode==='q9-thinking'?OFFICIAL_THINK_CODING:{}),normalTokens:OUT_TOKENS,thinkingTokens:4096,normalTimeoutMs:120000,thinkingTimeoutMs:mode==='q9-thinking'?240000:180000}};
await save(`environment-${mode}.json`,meta);

let evaluator;
async function evaluate(result) {
  evaluator ||= (await import('./evaluator.mjs')).evaluateCandidate;
  const caseSpec=ALL_CASES.find(c=>c.id===result.caseId);
  let evaluated;
  if(caseSpec.generationUnit==='single-point-deformation'){
    const {evaluateKernel}=await import('./kernel-evaluator.mjs');
    result.hostWrapper=wrapKernel(result.source);
    evaluated=await evaluateKernel({source:result.source,caseSpec});
    result.generationUnit=caseSpec.generationUnit;
  }else evaluated=await evaluator({source:result.source,caseSpec});
  result.evaluation=evaluated;
  delete result.evaluatorPending;
  result.accepted=Boolean(evaluated.passed && result.doneReason!=='length' && !result.requestError);
  await save(`${result.id}.json`,result);
  return result;
}

if(mode==='evaluate'||mode==='q9-evaluate') {
  const files=(await readdir(ROOT)).filter(name=>name.endsWith('.json')&&!name.startsWith('environment-'));
  for(const file of files){
    const result=JSON.parse(await readFile(join(ROOT,file),'utf8'));
    if(result.task==='smoke'||!result.caseId||!result.source)continue;
    try{await evaluate(result);console.log(`${result.id}: ${result.accepted?'PASS':'FAIL'} ${result.evaluation.errors?.slice(0,2).join('; ')||''}`);}
    catch(error){console.log(`${result.id}: evaluator error: ${error.message}`);throw error;}
  }
  process.exit(0);
}

let jobs=groups[mode];
if(mode==='repair'){
  const previous=[];
  for(const file of await readdir(ROOT)){
    if(!file.startsWith('q4-base')||!file.endsWith('.json'))continue;
    const result=JSON.parse(await readFile(join(ROOT,file),'utf8'));
    if(result.evaluation&&!result.accepted&&!result.requestError&&result.task!=='plan')previous.push(result);
  }
  // At most one repair per tier, only after the untouched baseline is evaluated.
  jobs=['motion','builder','class'].map(task=>previous.find(r=>r.task===task)).filter(Boolean).map(original=>({caseSpec:CASES.find(c=>c.id===original.caseId),model:qwen,think:false,repeat:1,group:'q4-repair',original}));
}
if(mode==='q9-repair'||mode==='q9-verify'){
  const baseline=[];
  for(const caseSpec of CASES.filter(c=>c.task!=='plan')){
    const path=join(ROOT,`q9-base-${caseSpec.id}-r1.json`);
    try{baseline.push(JSON.parse(await readFile(path,'utf8')));}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  const repairing=mode==='q9-repair';
  // Predeclared selection: first eligible baseline case in CASES order, one per tier.
  const selected=['motion','builder','class'].map(task=>baseline.find(r=>r.task===task&&r.evaluation&&!r.requestError&&(repairing?!r.accepted:r.accepted))).filter(Boolean);
  jobs=selected.map(original=>({caseSpec:CASES.find(c=>c.id===original.caseId),model:qwen9,think:false,repeat:repairing?1:2,group:repairing?'q9-repair':'q9-verify',...(repairing?{original}:{verificationOf:original.id})}));
}
if(!jobs)throw new Error(`Unknown mode: ${mode}`);
let currentModel;
try{
  for(const [index,job] of jobs.entries()){
    const {caseSpec,model,think,repeat,group,original,verificationOf,sampling,timeoutMs}=job;
    if(!available.has(model))throw new Error(`Model is not installed: ${model}; benchmark will not download it.`);
    const id=`${group}-${caseSpec.id}-r${repeat}`;
    try{const prior=JSON.parse(await readFile(join(ROOT,`${id}.json`),'utf8'));if(prior.doneReason||prior.requestError){console.log(`SKIP ${id}`);continue;}}catch(error){if(error.code!=='ENOENT')throw error;}
    if(currentModel&&currentModel!==model)await api('/api/generate',{model:currentModel,keep_alive:0});
    currentModel=model;
    const messages=[{role:'system',content:caseSpec.systemPrompt},{role:'user',content:caseSpec.prompt}];
    if(original){
      messages.push({role:'assistant',content:original.content});
      messages.push({role:'user',content:`The untouched candidate failed actual tests. Correct the source and return the complete replacement, without explanation. Do not relax the original requirements. Test failures:\n${original.evaluation.errors.join('\n').slice(0,2200)}`});
    }
    const request={model,messages,stream:true,think,keep_alive:'5m',options:{...SAMPLING,...sampling,seed:271828+repeat*997,num_ctx:8192,num_predict:think?4096:caseSpec.budget?.maxOutputTokens||OUT_TOKENS[caseSpec.task]}};
    if(caseSpec.task==='plan')request.format=caseSpec.schema||'json';
    const result={id,caseId:caseSpec.id,task:caseSpec.task,variant:caseSpec.variant,model,modelDigest:available.get(model).digest,think,repeat,group,repairOf:original?.id,verificationOf,timeoutMs:timeoutMs||(think?180000:120000),startedAt:new Date().toISOString(),request};
    console.log(`START ${index+1}/${jobs.length} ${id}`);
    const start=performance.now();
    try{
      const response=await generate(request,result.timeoutMs);
      result.wallSeconds=(performance.now()-start)/1000;
      result.raw=response;result.content=response.message?.content||'';
      result.source=sourceOnly(result.content);result.doneReason=response.done_reason;
      result.metrics={loadSeconds:response.load_duration/1e9,promptSeconds:response.prompt_eval_duration/1e9,evalSeconds:response.eval_duration/1e9,promptTokens:response.prompt_eval_count,outputTokens:response.eval_count,thinkingChars:response.message?.thinking?.length||0,...response.timing};
    }catch(error){result.wallSeconds=(performance.now()-start)/1000;result.requestError=error.message;result.partial=error.partial;result.source='';result.accepted=false;}
    await save(`${id}.json`,result);
    if(result.source){
      await writeFile(join(ROOT,`${id}.${caseSpec.task==='plan'?'txt':'js'}`),result.source+'\n');
      try{await evaluate(result);}catch(error){result.evaluatorPending=error.message;await save(`${id}.json`,result);}
    }
    console.log(`DONE ${id} ${result.wallSeconds.toFixed(2)}s ${result.accepted?'PASS':result.evaluation?'FAIL':result.requestError?'REQUEST_ERROR':result.doneReason==='length'||!result.source?'UNDELIVERED':'PENDING'} ${result.evaluation?.errors?.slice(0,2).join('; ')||result.requestError||''}`);
  }
}finally{
  if(currentModel){try{await api('/api/generate',{model:currentModel,keep_alive:0},30000);}catch(error){console.error(`Unload: ${error.message}`);}}
}
console.log(`Saved ${ROOT}`);
