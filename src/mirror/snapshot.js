import { cropRect } from './math.js';
function encodeJpeg(canvas){
  if(!canvas.toBlob)return Promise.resolve(canvas.toDataURL('image/jpeg',.84));
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    if(!blob){reject(new Error('JPEG encoding failed'));return;}
    const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error||new Error('JPEG read failed'));reader.readAsDataURL(blob);
  },'image/jpeg',.84));
}
/** Detector input stays bound to one camera frame. Camera pixels are never encoded for chat. */
export async function freezeCameraFrame(video, { now=Date.now, id=()=>crypto.randomUUID(),
  canvasFactory=()=>document.createElement('canvas'), bitmapFactory=createImageBitmap,diagnostics=false }={}) {
  if(video.readyState<2 || !video.videoWidth || !video.videoHeight)throw new Error('Camera frame is unavailable');
  const started=performance.now();
  const canvas=canvasFactory();canvas.width=512;canvas.height=384;
  const crop=cropRect(video.videoWidth,video.videoHeight);
  const ctx=canvas.getContext('2d');ctx.drawImage(video,crop.x,crop.y,crop.width,crop.height,0,0,canvas.width,canvas.height);
  const capturedAt=now(),captureId=id();
  let frameLuma=null;
  if(diagnostics){
    const small=canvasFactory();small.width=16;small.height=12;const read=small.getContext('2d',{willReadFrequently:true});read.drawImage(canvas,0,0,16,12);
    const pixels=read.getImageData(0,0,16,12).data;let sum=0,min=255,max=0,count=0;
    for(let i=0;i<pixels.length;i+=4){const value=.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];sum+=value;min=Math.min(min,value);max=Math.max(max,value);count++;}
    frameLuma={mean:Math.round(sum/count),min:Math.round(min),max:Math.round(max)};
  }
  const captureCpuMs=performance.now()-started;
  const bitmap=await bitmapFactory(canvas);
  return {captureId,capturedAt,bitmap,width:canvas.width,height:canvas.height,frameLuma,source:'camera',captureCpuMs,captureTotalMs:performance.now()-started};
}

/** Called synchronously just after A submits its rendered frame. Freeze the
 * displayed canvas before the first await; encoding cannot observe a later frame.
 */
export async function freezeRenderedFrame(source,{maxSide=720,now=Date.now,canvasFactory=()=>document.createElement('canvas'),encodeCanvas=encodeJpeg}={}){
  if(!source?.width||!source?.height)throw new Error('观察画面尚未绘制');
  const ratio=Math.min(1,maxSide/Math.max(source.width,source.height));
  const canvas=canvasFactory();canvas.width=Math.max(1,Math.round(source.width*ratio));canvas.height=Math.max(1,Math.round(source.height*ratio));
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('观察画面无法截取');
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  const imageCapturedAt=now(),image=await encodeCanvas(canvas);
  if(typeof image!=='string'||!image.startsWith('data:image/jpeg;base64,'))throw new Error('观察画面编码失败');
  return {image,imageSource:'a-screen',imageWidth:canvas.width,imageHeight:canvas.height,imageCapturedAt};
}
