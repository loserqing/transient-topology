import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {MAX_RESIDENTS} from '../src/world.js';
import {canChooseIndependent} from './arrangement-screen.js';

const directory=new URL('../native/quota/',import.meta.url);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

// Counts precede eviction. Only the endpoints of the surviving graph count.
export function quotaInput(world){
  const live=(world?.items||[]).filter(x=>x.phase==='birth'||x.phase==='active');
  const solo=x=>x?.arrangement?.mode==='independent';
  const keep=new Set(live.slice(1-MAX_RESIDENTS).map(x=>x.id));
  return {n:live.length,solo:live.filter(solo).length,oldest:solo(live[0]),last:solo(live.at(-1)),
    linked:(world?.connections||[]).some(({a,b})=>keep.has(a)&&keep.has(b))};
}

function invoke(file,bytes,signal){
  return new Promise((resolve,reject)=>{
    const child=execFile(file,[],{signal,timeout:500,killSignal:'SIGKILL',maxBuffer:256,encoding:'buffer'},
      (error,stdout)=>{
        if(error)return reject(error);
        if(stdout.length!==1||![48,49].includes(stdout[0]))return reject(Error('output'));
        resolve(stdout[0]===49);
      });
    child.stdin.on('error',reject);
    child.stdin.end(bytes);
  });
}

// Neither the binary path nor the displayed contract is supplied by the model.
// Read the same source that was checked in the developer build.
export async function nativeQuota({n,solo,oldest,last,linked},signal,root=directory){
  if(process.platform!=='darwin'||process.arch!=='arm64'||MAX_RESIDENTS!==18)throw Error('unsupported');
  const file=new URL('quota-darwin-arm64',root);
  const [source,binary,metadata]=await Promise.all([readFile(new URL('main.truss',root),'utf8'),
    readFile(file),readFile(new URL('manifest.json',root),'utf8')]);
  const manifest=JSON.parse(metadata);
  if(sha(source)!==manifest.source||sha(binary)!==manifest.executable)throw Error('mismatch');
  const contract=source.match(/^    requires [^\n]+\n    ensures result == \([\s\S]*?^    \)$/m)?.[0].replace(/^    /gm,'');
  if(!contract)throw Error('contract');
  signal?.throwIfAborted();
  const allowed=await invoke(fileURLToPath(file),Buffer.from([n,solo,+oldest,+last,+linked]),signal);
  return {allowed,contract,sourceHash:manifest.source};
}

export function localQuota(world,reason){
  return {input:quotaInput(world),allowed:canChooseIndependent(world),engine:'javascript',reason};
}

export async function evaluateQuota(world,runner,signal){
  signal?.throwIfAborted();
  if(!runner)return localQuota(world,'unavailable');
  const input=quotaInput(world);
  try{
    const result=await runner(input,signal);
    signal?.throwIfAborted();
    if(result.allowed!==canChooseIndependent(world))return localQuota(world,'disagreement');
    return {...result,input,engine:'truss'};
  }catch(error){
    signal?.throwIfAborted();
    return localQuota(world,error.killed?'timeout':error.code||'invalid');
  }
}

// Never carry permission over a change in a decision input. No second spawn.
export function refreshQuota(world,previous){
  return isDeepStrictEqual(quotaInput(world),previous.input)?previous:localQuota(world,'changed');
}

export function quotaMessage(quota){
  const {input:{n,solo,oldest,last,linked},allowed,engine,contract,reason}=quota;
  const full=n===MAX_RESIDENTS;
  const retained=n-Number(full),independent=solo-Number(full&&oldest);
  const next=retained+1;
  const summary=allowed?'允许独立':n===0?'首件留口':last?'上件已独立':
    !linked?'缺少在场连线':next<6?'尚未满六件':'独立名额已满';
  const title=engine==='truss'?'Truss · 主动独立契约':reason==='changed'?'画布变更 · JavaScript 复核':'JavaScript 回退 · 接入规则';
  const inputs=[
    full?'满载 · 试算移出最早'+(oldest?'独立件':'非独立件'):'',
    '保留 '+retained+' 件，其中独立 '+independent+' 件',
    (last?'上件独立':n?'上件非独立':'暂无上件')+' · '+(linked?'有连线':'无连线')
  ].filter(Boolean);
  return {title,contract,inputs,share:'若独立接入  '+(independent+1)+' / '+next,
    verdict:allowed?summary:'拒绝独立 · '+summary};
}
