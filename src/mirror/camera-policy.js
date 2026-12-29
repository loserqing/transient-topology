const videos=devices=>(Array.isArray(devices)?devices:[]).filter(d=>d.kind==='videoinput'&&d.deviceId);
const builtIn=/macbook|facetime|built[ -]?in|integrated|内置|内建/i;
const usb=/\busb\b|\buvc\b/i;
const phone=/iphone|ipad|continuity|手机|接力/i;
export function chooseCamera(devices){
  const labeled=videos(devices).filter(d=>d.label?.trim());
  if(!labeled.length)return null; // Labels are normally hidden until permission is granted.
  const rank=d=>builtIn.test(d.label)?0:usb.test(d.label)?1:phone.test(d.label)?3:2;
  // MediaDeviceInfo exposes prototype getters, so spreading it loses label/id.
  const chosen=labeled.map((device,index)=>({device,index,rank:rank(device)})).sort((a,b)=>a.rank-b.rank||a.index-b.index)[0];
  return {deviceId:chosen.device.deviceId,label:chosen.device.label,selection:chosen.rank===0?'built-in':chosen.rank===1?'usb':'available-camera'};
}
export function cameraConstraints(selected){
  return {audio:false,video:{width:{ideal:640,max:1280},height:{ideal:480,max:720},frameRate:{ideal:30,max:30},
    ...(selected?.deviceId?{deviceId:{exact:selected.deviceId}}:{facingMode:'user'})}};
}
export function cameraMissing(devices,deviceId){return Boolean(deviceId&&!videos(devices).some(d=>d.deviceId===deviceId));}

/** Progress-based recovery. Brightness is deliberately not an input. */
export class CameraRecoveryPolicy{
  constructor(){this.lastCheck=-Infinity;this.checking=false;this.restarts=0;this.retryAfter=0;this.deviceCheckPending=false;this.resetClock(0,0);}
  noteDeviceChange(){this.deviceCheckPending=true;}
  consumeDeviceChange(){this.deviceCheckPending=false;}
  resetClock(time,now){this.lastVideoTime=time;this.progressStart=time;this.lastAdvance=now;}
  observe(time,now,{visible=true,live=true}={}){
    if(!visible||!live||!Number.isFinite(time)){this.resetClock(time,now);return false;}
    if(!Number.isFinite(this.lastVideoTime)||time<this.lastVideoTime){this.resetClock(time,now);return false;}
    if(time>this.lastVideoTime+.0001){this.lastAdvance=now;if(time-this.progressStart>=5)this.resetRetries();}
    this.lastVideoTime=time;
    return now-this.lastAdvance>=8000;
  }
  beginCheck(now,{force=false}={}){
    if(this.checking||now<this.retryAfter||now-this.lastCheck<(force?1000:15000))return false;
    this.checking=true;this.lastCheck=now;return true;
  }
  endCheck(){this.checking=false;}
  allowRestart(now=0){
    if(this.restarts>=2){if(now<this.retryAfter)return false;this.restarts=0;}
    this.restarts++;if(this.restarts>=2)this.retryAfter=now+60000;return true;
  }
  resetRetries(){this.restarts=0;this.retryAfter=0;}
}
