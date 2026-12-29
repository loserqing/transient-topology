function timings(samples) {
  return Object.fromEntries(['elapsed','prepMs','runMs','postMs'].map(key=>{
    const values=samples.map(x=>x[key]).sort((a,b)=>a-b);
    return [key,[.5,.95].map(q=>+values[Math.ceil(values.length*q)-1].toFixed(2))];
  }));
}
export async function run() {
  const adapter=await navigator.gpu?.requestAdapter();
  if(!adapter)throw Error('No WebGPU adapter');
  const width=336,height=252,canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d');
  const reference=[],runs=[];
  for(const mode of ['standard','bound','capture']){
    const worker=new Worker('/mirror-runtime/depth-worker.js',{type:'module'});
    const request=data=>new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>data.type==='error'?reject(Error(data.message)):resolve(data);
      worker.postMessage(data,data.bitmap?[data.bitmap]:[]);
    });
    try{
      const init=await request({type:'init',mode});
      if(init.mode!==mode)throw Error('Requested mode unavailable');
      const samples=[];let maxDiff=0;
      for(let i=0;i<29;i++){
        const g=ctx.createLinearGradient(0,0,width,height);
        g.addColorStop(0,'#07141d');g.addColorStop(1,'#aacade');
        ctx.fillStyle=g;ctx.fillRect(0,0,width,height);
        ctx.fillStyle='#34424d';ctx.beginPath();ctx.ellipse(116+i*3,110,49,79,.2,0,2*Math.PI);ctx.fill();
        ctx.fillStyle='#c8a471';ctx.fillRect(40+i*4,180,134,70);
        const frame=await request({type:'infer',id:i,width,height,bitmap:canvas.transferToImageBitmap()});
        if(frame.depth.length!==width*height||frame.depth.some(x=>!Number.isFinite(x)))throw Error('Invalid depth');
        if(mode==='standard')reference.push(frame.depth);
        else for(let j=0;j<frame.depth.length;j++)maxDiff=Math.max(maxDiff,Math.abs(frame.depth[j]-reference[i][j]));
        if(i>=5)samples.push(frame);
      }
      runs.push({mode,maxDiff,msP50P95:timings(samples)});
    }catch(e){runs.push({mode,error:String(e)});}
    finally{worker.terminate();}
  }
  return {adapter:adapter.info.vendor,runs};
}
