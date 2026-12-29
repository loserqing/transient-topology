// A draw call is not a presentation. Confirm it on a later animation frame,
// while the whole sample is visible, and require uninterrupted animated time.
export class PreviewPresentation {
  constructor(){this.reset(null);}
  reset(token){this.token=token;this.interrupt();}
  interrupt(){this.visibleMs=0;this.frames=0;this.last=null;this.drawnAt=null;}
  tick({token,now,visible,drawnAt}){
    if(token!==this.token)this.reset(token);
    if(!visible||!Number.isFinite(now)||!Number.isFinite(drawnAt)||drawnAt>=now||now-drawnAt>250){
      this.interrupt();return this.visibleMs;
    }
    if(drawnAt===this.drawnAt)return this.visibleMs;
    const delta=this.last===null?0:now-this.last;
    if(delta<0||delta>250)this.interrupt();
    if(this.last!==null)this.visibleMs+=delta;
    this.frames++;this.last=now;this.drawnAt=drawnAt;
    return this.visibleMs;
  }
  ready({holdMs=8000,minFrames=24}={}){return this.visibleMs>=holdMs&&this.frames>=minFrames;}
}
