// Count only foreground frames that actually show the complete, decoded image.
// A stalled/hidden tab must not turn wall-clock time into viewing time.
export class CapturePresentation {
  constructor(){this.reset(null);}
  reset(token){this.token=token;this.visibleMs=0;this.last=null;}
  tick({token,now,visible}){
    if(token!==this.token)this.reset(token);
    const delta=this.last===null?0:now-this.last;
    if(visible&&this.last!==null&&delta>=0&&delta<=250)this.visibleMs+=delta;
    this.last=visible?now:null;
    return this.visibleMs;
  }
  interrupt(){this.last=null;}
}
