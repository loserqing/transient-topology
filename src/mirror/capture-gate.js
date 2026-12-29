export function canAcceptObservation(state, now = Date.now()) {
  return Boolean(state?.running && !state.worldPaused && !state.job && ['waiting','idle'].includes(state.phase)
    && now >= (state.cooldownUntil || 0)
    && state.screens?.b?.online && state.screens.b.visible !== false
    && state.screens?.c?.online && state.screens.c.visible !== false);
}
/** One stable observation per server cycle. No identity, replacement or revisit logic. */
export class CaptureGate {
  constructor(){this.reset();}
  reset(){this.previous=null;this.sample=null;this.stableSince=0;this.lastCheck=-Infinity;this.pending=false;this.accepted=false;this.sawBusy=false;}
  updateServer(state,now=Date.now()){
    // SSE may deliver the whole server cycle before the POST response arrives.
    if(!this.accepted&&!this.pending)return;
    if(!canAcceptObservation(state,now))this.sawBusy=true;
    if(this.accepted && this.sawBusy && canAcceptObservation(state,now)){this.accepted=false;this.sawBusy=false;this.previous=null;this.sample=null;this.stableSince=0;}
  }
  observe(sample){
    const at=sample?.capturedAt;
    if(!sample?.detection?.box || sample.source!=='camera' || !Number.isFinite(at) || sample.detection.quality<.65){this.sample=null;this.previous=null;this.stableSince=0;return;}
    if(this.previous && at<=this.previous.capturedAt)return;
    const before=this.previous,box=sample.detection.box;
    const dt=before?(at-before.capturedAt)/1000:0;
    const stable=before && dt>0 && dt<=1.6
      && Math.hypot(box.cx-before.detection.box.cx,box.cy-before.detection.box.cy)/dt<.1
      && Math.abs(box.h-before.detection.box.h)/dt<.12;
    if(!stable)this.stableSince=at;
    this.previous=sample;this.sample=sample;
  }
  claim(state,now=Date.now()){
    const interval=Math.max(1,Number(state?.config?.captureIntervalSec)||1)*1000;
    if(now-this.lastCheck<interval)return null;
    this.lastCheck=now;
    if(this.pending || this.accepted || !canAcceptObservation(state,now))return null;
    const stable=Math.max(1,Math.min(2,Number(state.config?.stableSec)||1.5))*1000;
    if(!this.sample || now-this.sample.capturedAt>1500 || this.sample.capturedAt-this.stableSince<stable)return null;
    this.pending=true;this.sawBusy=false;
    return this.sample;
  }
  settle(accepted){this.pending=false;this.accepted=Boolean(accepted);if(!this.accepted)this.sawBusy=false;this.previous=null;this.sample=null;this.stableSince=0;}
  diagnostics(state,now=Date.now()){
    const age=this.sample?now-this.sample.capturedAt:null,stable=this.sample?Math.max(0,this.sample.capturedAt-this.stableSince):0;
    return {pending:this.pending,accepted:this.accepted,stableMs:stable,sampleAgeMs:age,
      reason:this.pending?'submitting':this.accepted?'waiting-server-cycle':!state?.running?'paused':state.worldPaused?'world-paused':!state.screens?.c?.online?'c-offline':state.screens.c.visible===false?'c-hidden':!state.screens?.b?.online?'b-offline':state.screens.b.visible===false?'b-hidden':state.job?'busy':now<(state.cooldownUntil||0)?'cooldown':!this.sample?'no-quality-face':age>1500?'stale-frame':stable<Math.max(1,Math.min(2,Number(state.config?.stableSec)||1.5))*1000?'stabilizing':'ready'};
  }
}
