export class VisionClient {
  constructor(path='/mirror-runtime/vision-worker.js'){
    this.worker=new Worker(path);this.closed=false;this.sequence=0;
    this.ready=new Promise((resolve,reject)=>{this.resolveReady=resolve;this.rejectReady=reject;});this.ready.catch(()=>{});
    this.initTimer=setTimeout(()=>this.close(Error('Vision initialization timed out')),60000);
    this.worker.onmessage=({data})=>{
      if(this.closed){data.bitmap?.close();data.depthBitmap?.close();return;}
      if(data.type==='ready'){clearTimeout(this.initTimer);this.resolveReady();return;}
      if(data.type==='error'){data.bitmap?.close();data.depthBitmap?.close();this.close(Error(data.message));return;}
      if(this.pending && data.id===this.pending.id){const p=this.pending;this.pending=null;clearTimeout(this.timer);p.resolve(data);}
      else {data.bitmap?.close();data.depthBitmap?.close();}
    };
    this.worker.onerror=e=>this.close(Error(e.message));
    try{this.worker.postMessage({type:'init'});}catch(error){this.close(error);}
  }
  analyze(bitmap,width,height,options={}){
    if(this.closed){bitmap.close();return Promise.reject(Error('Vision closed'));}
    if(this.pending){bitmap.close();return Promise.reject(Error('Vision queue must remain single-flight'));}
    return new Promise((resolve,reject)=>{
      const id=++this.sequence;this.pending={id,resolve,reject};
      // A timed-out native inference must never share its worker with a retry.
      this.timer=setTimeout(()=>this.close(Error('Vision analysis timed out')),10000);
      try{this.worker.postMessage({type:'analyze',...options,id,bitmap,width,height},[bitmap]);}
      catch(error){bitmap.close();this.close(error);}
    });
  }
  close(error=Error('Vision closed')){
    if(this.closed)return;this.closed=true;
    clearTimeout(this.initTimer);clearTimeout(this.timer);this.worker.terminate();
    this.rejectReady(error);this.pending?.reject(error);this.pending=null;
  }
}
