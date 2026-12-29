/** Only the current presentation may retry. Old chat rows get one attempt;
 * an expired token, removed row or page disposal cancels pending work.
 */
export class PresentationAsset {
  constructor({load,onLoad,onError,currentToken,isPresent,timeoutMs=6000,retryDelays=[1000,2500],
    setTimer=(fn,delay)=>globalThis.setTimeout(fn,delay),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{load,onLoad,onError,currentToken,isPresent,timeoutMs,retryDelays,setTimer,clearTimer});
    this.attempts=0;this.token=null;this.closed=false;this.done=false;this.loading=false;this.timer=null;this.controller=null;this.unownedFailure=false;
  }
  valid(){return !this.closed&&this.isPresent()&&(!this.token||this.currentToken()===this.token);}
  sync(){
    if(this.closed)return;
    if(!this.isPresent()){this.cancel('row-unavailable');return;}
    if(this.token&&this.currentToken()!==this.token){this.cancel('token-expired');return;}
    // The message event can precede the state announcing its presentation.
    // Adopt only a failed first read that has never belonged to a token; a
    // completed or expired presentation must never be resurrected.
    const token=this.currentToken();
    if(this.unownedFailure&&!this.token&&token&&this.attempts<=this.retryDelays.length){
      this.token=token;this.unownedFailure=false;this.done=false;
      this.onError(this.lastError,{retrying:true});this.scheduleRetry();
    }
  }
  scheduleRetry(){
    if(this.timer!==null||this.closed)return;
    this.timer=this.setTimer(()=>{this.timer=null;this.start();},this.retryDelays[this.attempts-1]);
  }
  diagnostics(){return {attempts:this.attempts,state:this.closed?'canceled':this.loading?'loading':this.timer!==null?'retrying':this.done?'done':'waiting',reason:this.cancelReason||null,error:this.lastError?.message||null};}
  cancel(reason='disposed'){
    if(this.closed)return;this.closed=true;
    this.cancelReason=reason;
    if(this.timer!==null)this.clearTimer(this.timer);this.timer=null;this.controller?.abort();
  }
  start(){
    if(this.closed||this.done||this.loading||this.timer!==null)return;
    if(!this.attempts)this.token=this.currentToken();
    if(!this.valid()){this.cancel();return;}
    void this.run();
  }
  async run(){
    this.loading=true;this.attempts++;
    const controller=new AbortController();this.controller=controller;
    const timeout=this.setTimer(()=>controller.abort(new Error('素材读取超时')),this.timeoutMs);
    try{
      const result=await this.load(controller.signal);
      if(!this.valid())return;
      this.done=true;
      // Rendering/validation failure is not a transient transport failure.
      try{this.onLoad(result);}catch(error){this.onError(error,{retrying:false});}
    }catch(error){
      if(!this.valid())return;
      this.lastError=error;
      this.token||=this.currentToken();
      const retrying=!!this.token&&this.currentToken()===this.token&&this.attempts<=this.retryDelays.length;
      this.onError(error,{retrying});
      if(retrying)this.scheduleRetry();
      else{this.done=true;this.unownedFailure=!this.token&&this.attempts===1;}
    }finally{this.clearTimer(timeout);if(this.controller===controller)this.controller=null;this.loading=false;}
  }
}

/** The browser's image request is aborted by clearing src; decoding must finish
 * before the existing screenshot presentation clock is allowed to advance.
 */
export function loadPresentationImage(img,src,signal){
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{img.removeEventListener('load',loaded);img.removeEventListener('error',failed);signal.removeEventListener('abort',aborted);};
    const loaded=()=>{cleanup();resolve(img);};
    const failed=()=>{cleanup();img.removeAttribute('src');reject(new Error('截图读取失败'));};
    const aborted=()=>{cleanup();img.removeAttribute('src');reject(signal.reason||new Error('截图读取已取消'));};
    img.addEventListener('load',loaded);img.addEventListener('error',failed);signal.addEventListener('abort',aborted,{once:true});
    if(signal.aborted){aborted();return;}
    img.src=src;
  });
}
