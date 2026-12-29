// Classic worker: MediaPipe's local WASM loader uses importScripts.
let model, canvas, ctx;
self.onmessage = async ({data}) => {
  let bitmap=data.bitmap;
  try {
    if(data.type==='init') {
      const {createPoseModel}=await import('./vision.js');
      model=await createPoseModel(); self.postMessage({type:'ready'}); return;
    }
    if(data.type!=='analyze')return;
    const start=performance.now(), {width,height,id}=data;
    if(!canvas || canvas.width!==width || canvas.height!==height){
      canvas=new OffscreenCanvas(width,height);ctx=canvas.getContext('2d');
    }
    ctx.drawImage(bitmap,0,0,width,height);
    const output={type:'result',id,poseMs:0,elapsed:0};
    const transfer=[];
    const poseStarted=performance.now();
    const result=model.detectForVideo(canvas,start);
    output.present=!!result.landmarks.length;
    const mask=new Float32Array(width*height);
    try {
      const m=result.segmentationMasks?.[0];
      if(output.present && m){
        const raw=m.getAsFloat32Array();
        for(let y=0;y<height;y++)for(let x=0;x<width;x++){
          mask[y*width+x]=raw[Math.min(m.height-1,Math.floor(y*m.height/height))*m.width+Math.min(m.width-1,Math.floor(x*m.width/width))];
        }
      }
    }finally{for(const m of result.segmentationMasks||[])m.close();}
    output.mask=mask;transfer.push(mask.buffer);
    let foreground=0;for(const value of mask)if(value>.25)foreground++;
    output.maskCoverage=foreground/mask.length;
    if(output.present){output.bitmap=bitmap;transfer.push(bitmap);bitmap=null;}
    output.poseMs=performance.now()-poseStarted;
    output.elapsed=performance.now()-start;
    self.postMessage(output,transfer);
  }catch(error){self.postMessage({type:'error',id:data.id,message:String(error.message||error)});}
  finally{bitmap?.close();}
};
