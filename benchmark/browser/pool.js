import {makeProgram} from '../../src/generation/index.js';
import {validateGeometry} from '../../src/contract.js';

const count=18, period=1000/18;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const works=Array.from({length:count},(_,i)=>({
  type:'init',kind:'generated',requestId:1,seed:i+18,program:makeProgram(i+18)
}));

async function trial(size) {
  const single=size===count,start=performance.now();
  const groups=Array.from({length:size},(_,index)=>({
    worker:new Worker(single?'/src/runtime/artwork-worker.js':'/benchmark/browser/pool-worker.js',{type:'module'}),
    slots:works.map((_,i)=>i).filter(i=>i%size===index)
  }));
  const request=(payload,ready=false)=>Promise.all(groups.map(({worker,slots})=>new Promise((resolve,reject)=>{
    worker.onerror=e=>reject(Error(e.message));
    worker.onmessage=({data})=>{
      try{
        const batch=single?[data]:data;
        if(batch.length!==slots.length)throw Error('Missing result');
        for(const frame of batch){
          if(frame.type!==(ready?'ready':'frame'))throw Error(frame.error||frame.type);
          validateGeometry(frame.geometry);
          if(ready)validateGeometry(frame.previewGeometry);
        }
        resolve(batch);
      }catch(e){reject(e);}
    };
    worker.postMessage(single?payload[slots[0]]:slots.map(i=>payload[i]));
  })));
  try{
    await request(works,true);
    const init=performance.now()-start,times=[],snapshots=[];
    for(let i=1;i<=60;i++){
      const payload=works.map((_,j)=>({type:'step',requestId:i+1,time:i/18,dt:1/18,preview:false,
        signals:{pullX:Math.sin(j)*.2,pullY:-.1,coupling:.4,phase:i/60}}));
      const t=performance.now(),batches=await request(payload),elapsed=performance.now()-t;
      if(i>6)times.push(elapsed);
      if(i===1||i%20===0)snapshots.push(works.map((_,n)=>JSON.stringify(batches[n%size][Math.floor(n/size)].geometry)));
      await wait(Math.max(0,period-(performance.now()-t)));
    }
    times.sort((a,b)=>a-b);
    return {size,init,p50:times[26],p95:times[51],missed:times.filter(t=>t>period).length,
      maxAffectedByHang:Math.max(...groups.map(g=>g.slots.length)),snapshots};
  }finally{for(const {worker} of groups)worker.terminate();}
}
export async function run(){
  const results=[];
  let expected;
  for(const size of [18,4,4,18]){
    const {snapshots,...metrics}=await trial(size);
    const signature=JSON.stringify(snapshots);
    expected??=signature;
    if(signature!==expected)throw Error('Geometry mismatch');
    results.push(metrics);
  }
  return results;
}
