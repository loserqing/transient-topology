// Classic worker preserves MediaPipe's local importScripts WASM loader.
let model,describe,reliefRegion,canvas,ctx;
self.onmessage=async({data})=>{
  try{
    if(data.type==='init'){
      const {createFaceModel}=await import('./vision.js');
      ({describeFace:describe,faceReliefRegion:reliefRegion}=await import('./measurements.js'));
      model=await createFaceModel();self.postMessage({type:'ready'});return;
    }
    if(data.type!=='analyze')return;
    if(!canvas||canvas.width!==data.width||canvas.height!==data.height){canvas=new OffscreenCanvas(data.width,data.height);ctx=canvas.getContext('2d');}
    ctx.drawImage(data.bitmap,0,0,data.width,data.height);
    const start=performance.now(),result=model.detectForVideo(canvas,start),count=result.faceLandmarks.length;
    const face=count===1?describe(result.faceLandmarks[0],data.width,data.height):null;
    const output={type:'result',id:data.id,face,faceCount:count,faceReason:count===0?'no-face':count>1?'multiple-faces':face?'measured':'face-outside-measurement-range',elapsed:performance.now()-start};
    const transfer=[];
    if(count===1&&data.depthFallback){
      const {width,height}=data.depthFallback,region=reliefRegion(result.faceLandmarks[0],width,height);
      if(region){
        output.depthBitmap=await createImageBitmap(data.bitmap,{resizeWidth:width,resizeHeight:height,resizeQuality:'low'});
        output.mask=region.mask;output.head=region.head;transfer.push(output.depthBitmap,region.mask.buffer);
      }
    }
    self.postMessage(output,transfer);
  }catch(error){self.postMessage({type:'error',id:data.id,message:String(error.message||error)});}
  finally{data.bitmap?.close();}
};
