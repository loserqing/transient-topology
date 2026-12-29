const PROFILES=Object.freeze([
  {maxPixels:1280*720,fluidWidth:512,fluidHeight:288,fluidFps:10,faceInterval:220,poseInterval:95,depthInterval:110},
  {maxPixels:960*540,fluidWidth:384,fluidHeight:216,fluidFps:10,faceInterval:250,poseInterval:120,depthInterval:145},
  {maxPixels:768*432,fluidWidth:384,fluidHeight:216,fluidFps:8,faceInterval:300,poseInterval:200,depthInterval:250},
  {maxPixels:640*360,fluidWidth:320,fluidHeight:180,fluidFps:6,faceInterval:350,poseInterval:250,depthInterval:300},
]);
/** Inference is already single-flight. Reserve a little headroom, without an
 * additional full inference period of dead time after every completed frame.
 * Measured depth cost, rather than a fixed LLM penalty, handles GPU contention.
 */
export function depthRequestInterval(profile,elapsedMs=0){
  const measured=Number.isFinite(elapsedMs)?Math.max(0,elapsedMs):0;
  return Math.max(profile.depthInterval,measured*1.05);
}
/** Slow quality recovery and quick load reduction, based only on active samples. */
export class MirrorPerformance{
  constructor(){this.level=1;this.slow=0;this.good=0;}
  profile(modelBusy=false){const p=PROFILES[this.level];return {...p,depthInterval:Math.max(p.depthInterval,modelBusy?185:0)};}
  observe({active,elapsedMs,fps,rafFps,attempts,dropped,queueMs=0,targetFps=30}){
    // Only explicit inactivity / interrupted sample windows are excluded.
    // A low RAF rate alone cannot establish that the page is locked or hidden.
    if(!active||elapsedMs<1000||elapsedMs>3500){this.slow=this.good=0;return false;}
    const overloaded=fps<targetFps*.8||(attempts>0&&dropped/attempts>.12)||queueMs>40;
    this.slow=overloaded?this.slow+1:0;
    this.good=!overloaded&&fps>=targetFps*.93&&queueMs<25?this.good+1:0;
    if(this.slow>=2&&this.level<PROFILES.length-1){this.level++;this.slow=this.good=0;return true;}
    if(this.good>=6&&this.level>0){this.level--;this.slow=this.good=0;return true;}
    return false;
  }
}

/** RG contains a 16-bit normalized depth, B an 8-bit mask. Hardware filtering
 * commutes with the RG decode, including across a low-byte carry boundary.
 */
export function packDepthMask(depth,mask,target){
  if(depth.length!==mask.length)throw Error('Depth/mask lengths differ');
  const out=target?.length===depth.length*4?target:new Uint8Array(depth.length*4);
  for(let i=0;i<depth.length;i++){
    const value=Number.isFinite(depth[i])?Math.max(0,Math.min(1,depth[i])):0;
    const code=Math.round(value*65535),offset=i*4;
    out[offset]=code>>>8;out[offset+1]=code&255;
    out[offset+2]=Math.round((Number.isFinite(mask[i])?Math.max(0,Math.min(1,mask[i])):0)*255);out[offset+3]=255;
  }
  return out;
}
