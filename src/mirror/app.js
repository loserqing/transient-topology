import './style.css';
import {openRoleLights,visibleRole} from '../exhibition/role-light.js';
const roleLights=openRoleLights();
let roleCue=null;
if(roleLights)roleLights.onmessage=({data})=>{if(leader&&!document.hidden)roleCue=data;};
import { MirrorRenderer } from './renderer.js';
import { ROLE_IDS, clamp, cropRect, demoField, follow, orbitLights, orbitRegion, fitOrbitToView } from './math.js';
import { VisionClient } from './vision-client.js';
import { CaptureGate } from './capture-gate.js';
import { freezeCameraFrame } from './snapshot.js';
import { hasRecentPose, hasRecentPresence } from './presence.js';
import { CameraRecoveryPolicy, cameraConstraints, cameraMissing, chooseCamera } from './camera-policy.js';
import { nextFrameSlot } from '../frame-cadence.js';
import { MirrorPerformance, depthRequestInterval } from './performance.js';
import { RecoveryBackoff } from './recovery.js';
import { connectScreen, api } from '../exhibition/client.js';

const $=id=>document.getElementById(id),calibration=new URLSearchParams(location.search).get('calibration')==='1';
if(calibration)$('calibration').hidden=false;
let renderer=new MirrorRenderer();const gate=new CaptureGate();
const cameraPolicy=new CameraRecoveryPolicy();
const performancePolicy=new MirrorPerformance();
const sensorRecovery=Object.fromEntries(['face','vision','depth'].map(kind=>[kind,new RecoveryBackoff()]));
const rendererRecovery=new RecoveryBackoff({baseMs:2000});
let rendererStarting=false,disposed=false;
let renderBudget=performancePolicy.profile(),lastLumaAt=-Infinity;
const W=336,H=252,video=$('camera'),capture=document.createElement('canvas');capture.width=W;capture.height=H;
const ctx=capture.getContext('2d',{willReadFrequently:true});
const body=orbitRegion();let bodyTarget={...body};
const lights=orbitLights(body,0);
let latestFaceSample=null;
const health={camera:calibration?'calibration':'offline',calibration,ready:false,depthMs:0,faceMs:0,visionMs:0,errors:[],sensors:{face:'idle',vision:'idle',depth:'idle'},status:'正在连接系统',faceCount:0,faceQuality:0,faceBox:null,faceReason:'not-started',lastFrameAt:0,depthSource:null};
const detection={faceCount:0,faceAt:0,posePresent:false,poseAt:0,poseMaskCoverage:0};
const frameStats={fps:0,rafFps:0,renderAttempts:0,droppedFrames:0,renderCpuMs:0};
let serverState=null,connected=false,leader=false,cameraRevision=null,stream,visionClient,faceClient,depthWorker;
let generation=0,visibilityEpoch=0,starting=false,attempted=false,visionBusy=false,faceBusy=false,depthReady=false,pendingDepth=null,queuedDepth=null;
let previousDepth=null,previousMask=null,targetPresence=0,presence=0,lastPose=0,lastFace=0,lastDepthRequested=-Infinity;
let lastTime=performance.now(),lastRender=null,lastStats=0,statsFrames=0,lastPresence=0,presenceBusy=false,animation,depthTimer,initTimer;
let statsRafs=0,statsAttempts=0,statsRenderMs=0;
const status=text=>{health.status=text;};
function fault(message){health.errors.push(String(message));health.errors=health.errors.slice(-4);publishStats();}
function publishStats(){connection.setStats({camera:health.camera,calibration,webgpu:health.ready?'ready':'offline',...frameStats,
  gpuPending:renderer.inFlight||0,gpu:renderer.adapterInfo,renderWidth:renderer.canvas?.width,renderHeight:renderer.canvas?.height,
  lightRadii:lights.map(light=>Number(light.radius?.toFixed(4)||0)),queueLatencyMs:renderer.queueLatencyMs||0,performanceLevel:performancePolicy.level,activeSample:!document.hidden&&leader&&health.ready,
  captureCpuMs:health.captureCpuMs||0,captureTotalMs:health.captureTotalMs||0,faceRoundtripMs:health.faceRoundtripMs||0,visionRoundtripMs:health.visionRoundtripMs||0,screenCaptureMs:health.screenCaptureMs||0,
  sensorCpu:{face:health.faceMs,vision:health.visionMs,depthPrep:health.depthPrepMs||0,depthPost:health.depthPostMs||0},depthRunMs:health.depthRunMs||0,
  faceLight:latestFaceSample && Date.now()-latestFaceSample.at<1200 ? {x:lights[1].x,y:lights[1].y,z:lights[1].z,strength:lights[1].strength} : null,
  viewCenter:renderer.lastSubjectFrame?.view ? [renderer.lastSubjectFrame.view.x,renderer.lastSubjectFrame.view.y] : null,
  poseMs:health.poseMs||0,subjectAgeMs:renderer.subjectAgeMs,subjectUpdateMs:health.subjectUpdateMs||0,subjectCoverage:renderer.subject?.coverage||0,snapshotReady:renderer.canCaptureSubject({faceBox:health.faceBox}),
  depthMs:health.depthMs,faceMs:health.faceMs,visionMs:health.visionMs,lastError:health.errors.at(-1)||null,present:calibration?null:hasRecentPresence(detection,performance.now()),leader,
  status:health.status,cameraDevice:health.cameraDevice||null,sensors:{...health.sensors},faceCount:health.faceCount,facialLandmarks:health.facialLandmarks||0,faceQuality:health.faceQuality,faceBox:health.faceBox,faceReason:health.faceReason,
  posePresent:detection.posePresent,poseMaskCoverage:detection.poseMaskCoverage,lastFrameAt:health.lastFrameAt,frameLuma:health.frameLuma,depthSource:health.depthSource,gate:gate.diagnostics(serverState),
  video:{width:video.videoWidth,height:video.videoHeight,readyState:video.readyState,currentTime:video.currentTime,paused:video.paused,trackState:stream?.getVideoTracks()[0]?.readyState,muted:stream?.getVideoTracks()[0]?.muted}});}
const connection=connectScreen('a',{
  onState(state){serverState=state;gate.updateServer(state);const wasLeader=leader;leader=connection.isLeader;
    if(wasLeader!==leader)renderer.resetLatency();
    const retry=cameraRevision!==null&&cameraRevision!==(state.cameraRevision||0);cameraRevision=state.cameraRevision||0;
    if(wasLeader&&!leader){stopCamera();status('备用观察屏，摄像头由另一窗口使用');}
    if(retry&&leader&&!calibration){cameraPolicy.resetRetries();attempted=false;stopCamera();maybeStart();}
    else if(!wasLeader&&leader){attempted=false;maybeStart();}
  },
  onConnection(ok){connected=ok;if(!ok)status('本机连接中断，观察画面继续运行');else if(health.status==='本机连接中断，观察画面继续运行')status(health.camera==='live'?'摄像头已连接，正在观察':'系统连接已恢复');},
});
publishStats();

function idleField(){
  bodyTarget=orbitRegion();targetPresence=presence=0;
  renderer.invalidateSubject();latestFaceSample=null;
  if(health.ready)renderer.setField({depth:new Float32Array(W*H),mask:new Float32Array(W*H),width:W,height:H});
  previousDepth=null;previousMask=null;
}
async function reportPresence(present,quality=0,force=false){
  if(calibration || !connection.isLeader || !connected || presenceBusy || (!force&&Date.now()-lastPresence<1000))return;
  lastPresence=Date.now();presenceBusy=true;
  try{await api('/api/presence',{clientId:connection.clientId,present,quality,at:lastPresence});}catch{/* Heartbeat exposes service disconnection. */}finally{presenceBusy=false;}
}
function stopCamera(){
  generation++;starting=false;health.camera=calibration?'calibration':'offline';
  renderer.cancelSnapshot('观察采集已停止，本次暂不提交');
  stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;
  if(health.cameraDevice)health.cameraDevice={...health.cameraDevice,active:false};
  cameraPolicy.resetClock(0,performance.now());
  visionClient?.close();faceClient?.close();visionClient=faceClient=null;visionBusy=faceBusy=false;
  depthWorker?.terminate();depthWorker=null;depthReady=false;pendingDepth=null;clearQueuedDepth();lastDepthRequested=-Infinity;
  for(const recovery of Object.values(sensorRecovery))recovery.reset();
  clearTimeout(depthTimer);clearTimeout(initTimer);
  gate.reset();health.sensors={face:'idle',vision:'idle',depth:'idle'};
  Object.assign(detection,{faceCount:0,faceAt:0,posePresent:false,poseAt:0,poseMaskCoverage:0});
  Object.assign(health,{faceCount:0,faceQuality:0,faceBox:null,faceReason:'stopped',depthSource:null});
  if(!calibration)idleField();void reportPresence(null,0,true);publishStats();
}
function acceptDepth(data){
  if(!pendingDepth || data.id!==pendingDepth.id)return;
  clearTimeout(depthTimer);const source=pendingDepth;pendingDepth=null;
  health.depthMs=Math.round(data.elapsed);health.depthPrepMs=data.prepMs;health.depthRunMs=data.runMs;health.depthPostMs=data.postMs;
  if(document.hidden||!connection.isLeader||source.generation!==generation||source.visibilityEpoch!==visibilityEpoch||Date.now()-source.capturedAt>1400)return;
  if(data.width!==W||data.height!==H||data.depth?.length!==W*H)throw new Error('深度输出尺寸不匹配');
  const depth=previousDepth||new Float32Array(W*H),mask=previousMask||new Float32Array(W*H);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const to=y*W+x,from=y*W+(W-1-x),m=source.mask[from],d=data.depth[from];
    const alpha=previousDepth&&Math.abs(m-previousMask[to])<.2?clamp(.78+Math.abs(d-previousDepth[to])*5,.78,1):1;
    depth[to]=previousDepth?previousDepth[to]+(d-previousDepth[to])*alpha:d;mask[to]=m;
  }
  previousDepth=depth;previousMask=mask;renderer.setField({depth,mask,width:W,height:H,source:source.source,capturedAt:source.capturedAt});health.depthMs=Math.round(data.elapsed);health.depthSource=source.source;
  bodyTarget=orbitRegion(renderer.subject.bounds);
  health.subjectUpdateMs=Date.now()-source.capturedAt;
  sensorRecovery.depth.succeeded(performance.now());
}
function failSensor(kind,message){
  if(health.sensors[kind]==='recovering')return;
  health.sensors[kind]='recovering';sensorRecovery[kind].fail(performance.now());
  if(kind==='face'){faceClient?.close();faceClient=null;faceBusy=false;gate.observe(null);detection.faceCount=0;health.faceCount=0;health.faceQuality=0;health.faceBox=null;health.faceReason='sensor-error';}
  if(kind==='vision'){visionClient?.close();visionClient=null;visionBusy=false;detection.posePresent=false;}
  if(kind==='depth'){depthWorker?.terminate();depthWorker=null;depthReady=false;pendingDepth=null;clearQueuedDepth();renderer.invalidateSubject();clearTimeout(depthTimer);clearTimeout(initTimer);}
  fault(`${{face:'人脸测量',vision:'人体分割',depth:'深度'}[kind]}暂时中断，将自动恢复：${message}`);
}
function initializeVision(kind,token){
  health.sensors[kind]='loading';sensorRecovery[kind].started();
  try{
    const client=new VisionClient(kind==='face'?'/mirror-runtime/face-worker.js':undefined);
    if(kind==='face')faceClient=client;else visionClient=client;
    const current=()=>token===generation&&client===(kind==='face'?faceClient:visionClient);
    client.ready.then(()=>{if(current()){health.sensors[kind]='ready';publishStats();}})
      .catch(error=>{if(current())failSensor(kind,error.message);});
  }catch(error){if(token===generation)failSensor(kind,error.message);}
}
function initializeDepth(token){
  health.sensors.depth='loading';sensorRecovery.depth.started();depthWorker=new Worker('/mirror-runtime/depth-worker.js',{type:'module'});
  const worker=depthWorker;
  initTimer=setTimeout(()=>{if(token===generation&&worker===depthWorker)failSensor('depth','本地模型加载超时');},60000);
  depthWorker.onerror=event=>{if(token===generation&&worker===depthWorker)failSensor('depth',event.message);};
  depthWorker.onmessage=({data})=>{
    if(token!==generation||worker!==depthWorker)return;
    if(data.type==='ready'){clearTimeout(initTimer);depthReady=true;health.sensors.depth='ready';publishStats();}
    if(data.type==='error')failSensor('depth',data.message);
    if(data.type==='depth'){try{acceptDepth(data);}catch(error){failSensor('depth',error.message);}}
  };depthWorker.postMessage({type:'init'});
}
function depthTimedOut(id){
  if(pendingDepth?.id!==id)return;
  // A suspended page must not permanently lose its sensor on return. Dispose
  // the old session before restarting; never overlap two inferences in it.
  failSensor('depth','计算超时');
}
function clearQueuedDepth(){queuedDepth?.bitmap.close();queuedDepth=null;}
function requestDepth(bitmap,mask,source,capturedAt){
  if(!bitmap)return;
  if(!depthReady||document.hidden||!connection.isLeader){bitmap.close();return;}
  if(queuedDepth&&queuedDepth.capturedAt>=capturedAt){bitmap.close();return;}
  clearQueuedDepth();queuedDepth={bitmap,mask,source,capturedAt,generation,visibilityEpoch};
  flushDepth();
}
function flushDepth(){
  if(!queuedDepth)return;
  if(document.hidden||!connection.isLeader||queuedDepth.generation!==generation||queuedDepth.visibilityEpoch!==visibilityEpoch||Date.now()-queuedDepth.capturedAt>600){clearQueuedDepth();return;}
  const now=performance.now();
  const interval=depthRequestInterval(performancePolicy.profile(!!serverState?.inference?.busy),health.depthMs);
  if(!depthReady||pendingDepth||renderer.inFlight>=2||now-lastDepthRequested<interval)return;
  const {bitmap,...source}=queuedDepth;queuedDepth=null;
  lastDepthRequested=now;pendingDepth={id:now,...source};
  try{
    depthWorker.postMessage({type:'infer',id:now,width:W,height:H,bitmap},[bitmap]);
    depthTimer=setTimeout(()=>depthTimedOut(now),15000);
  }catch(error){bitmap.close();failSensor('depth',error.message);}
}
function maybeStart(){if(!document.hidden&&health.ready&&leader&&!calibration&&!attempted&&!starting&&health.camera!=='live')void startCamera();}
async function checkCameraDevices(reason='stalled'){
  if(document.hidden||calibration||!connection.isLeader||starting||!navigator.mediaDevices?.enumerateDevices)return;
  if(!cameraPolicy.beginCheck(performance.now(),{force:reason==='devicechange'}))return;
  if(reason==='devicechange')cameraPolicy.consumeDeviceChange();
  const token=generation;
  try{
    const devices=await navigator.mediaDevices.enumerateDevices();
    if(token!==generation||document.hidden||!connection.isLeader){if(reason==='devicechange')cameraPolicy.noteDeviceChange();return;}
    const track=stream?.getVideoTracks()[0],currentId=track?.getSettings().deviceId;
    const missing=cameraMissing(devices,currentId),selected=chooseCamera(devices);
    if(!missing&&health.camera==='live'&&reason!=='stalled')return;
    // A later frame may have arrived while enumerateDevices was pending.
    if(!missing&&reason==='stalled'&&!cameraPolicy.observe(video.currentTime,performance.now(),{live:health.camera==='live'}))return;
    if(!selected){
      if(missing)stopCamera();
      status('未找到可重连的摄像头，等待设备接入');publishStats();return;
    }
    if(!cameraPolicy.allowRestart(performance.now())){cameraPolicy.noteDeviceChange();status('摄像头恢复暂缓，稍后自动重试');publishStats();return;}
    stopCamera();attempted=false;status(missing?'原摄像头已移除，切换可用设备':'视频时间未推进，重新连接摄像头');
    await startCamera();
  }catch(error){fault(`摄像头设备检查失败：${error.message}`);}
  finally{cameraPolicy.endCheck();}
}
async function startCamera(){
  if(document.hidden||!health.ready||!connection.isLeader||calibration||starting||health.camera==='live')return;
  attempted=true;starting=true;const token=++generation;
  status('连接摄像头');health.errors=[];
  try{
    let devices=[];try{devices=await navigator.mediaDevices.enumerateDevices();}catch{/* Before permission, use the browser permission flow. */}
    if(token!==generation||document.hidden||!connection.isLeader){if(token===generation){starting=false;attempted=false;}return;}
    const selected=chooseCamera(devices);
    const acquired=await navigator.mediaDevices.getUserMedia(cameraConstraints(selected));
    if(token!==generation||document.hidden||!connection.isLeader){acquired.getTracks().forEach(t=>t.stop());if(token===generation){starting=false;attempted=false;}return;}
    stream=acquired;video.srcObject=stream;await video.play();
    if(token!==generation||!connection.isLeader)return;
    health.camera='live';starting=false;idleField();
    const cameraTrack=stream.getVideoTracks()[0];
    health.cameraDevice={label:cameraTrack.label||selected?.label||'默认摄像头',deviceId:cameraTrack.getSettings().deviceId||selected?.deviceId||null,selection:selected?.selection||'default',active:true};
    cameraPolicy.resetClock(video.currentTime,performance.now());
    cameraTrack.addEventListener('ended',()=>{if(token===generation&&health.camera==='live'){stopCamera();fault('摄像头已断开 · 背景继续运行');cameraPolicy.noteDeviceChange();void checkCameraDevices('devicechange');}});
    status('摄像头已连接，感知模型分别载入');
    for(const kind of ['vision','face'])initializeVision(kind,token);
    try{initializeDepth(token);}catch(error){failSensor('depth',error.message);}
    publishStats();
  }catch(error){
    if(token!==generation)return;stopCamera();
    if(!['NotAllowedError','SecurityError'].includes(error.name))cameraPolicy.noteDeviceChange();
    fault(error.name==='NotAllowedError'?'摄像头未授权，请授权后在总控重试。':`摄像头离线：${error.message||error}`);
  }
}
async function captureFace(token){
  let frozen;const epoch=visibilityEpoch;
  try{
    const measureLuma=performance.now()-lastLumaAt>=2000;if(measureLuma)lastLumaAt=performance.now();
    frozen=await freezeCameraFrame(video,{diagnostics:measureLuma});
    if(token!==generation||epoch!==visibilityEpoch||document.hidden||!connection.isLeader){frozen.bitmap.close();return;}
    const detectionStarted=performance.now(),client=faceClient,result=await client.analyze(frozen.bitmap,frozen.width,frozen.height,
      depthReady&&!hasRecentPose(detection,performance.now())?{depthFallback:{width:W,height:H}}:{});
    if(token!==generation||epoch!==visibilityEpoch||document.hidden||!connection.isLeader){result.depthBitmap?.close();return;}
    health.faceMs=Math.round(result.elapsed);sensorRecovery.face.succeeded(performance.now());
    health.captureCpuMs=frozen.captureCpuMs;health.captureTotalMs=frozen.captureTotalMs;health.faceRoundtripMs=performance.now()-detectionStarted;
    health.faceCount=result.faceCount;health.faceQuality=result.face?.quality||0;health.faceBox=result.face?.box||null;health.faceReason=result.faceReason;health.lastFrameAt=frozen.capturedAt;if(frozen.frameLuma)health.frameLuma=frozen.frameLuma;
    if(result.face?.box)latestFaceSample={box:result.face.box,at:frozen.capturedAt};
    health.facialLandmarks=result.face?.facialFeatures?.points.length||0;
    detection.faceCount=result.faceCount;detection.faceAt=performance.now()-Math.max(0,Date.now()-frozen.capturedAt);
    if(result.depthBitmap){
      if(!hasRecentPose(detection,performance.now())){requestDepth(result.depthBitmap,result.mask,'face-contour',frozen.capturedAt);}
      else result.depthBitmap.close();
    }
    const sample={captureId:frozen.captureId,capturedAt:frozen.capturedAt,source:'camera',detection:result.face};
    gate.observe(sample);
    void reportPresence(hasRecentPresence(detection,performance.now()),result.face?.quality||0);
    // Keep detecting until a fresh rendering covers this face; never reserve a
    // round on the strength of an idle/background-only canvas.
    const captureOptions={faceBox:result.face?.box,minCapturedAt:frozen.capturedAt-700};
    const claimed=connected&&renderer.canCaptureSubject(captureOptions)?gate.claim(serverState):null;
    if(claimed&&connection.isLeader&&!calibration)void submitObservation(claimed,captureOptions,token,epoch);
  }catch(error){if(token===generation&&epoch===visibilityEpoch&&!document.hidden){gate.observe(null);void reportPresence(null,0,true);failSensor('face',error.message);}}
  finally{if(token===generation)faceBusy=false;}
}
async function submitObservation(claimed,captureOptions,token,epoch){
  // CaptureGate owns round submission; face inference keeps tracking while JPEG
  // encoding or a local HTTP reply is pending.
  try{
    const encodingStarted=performance.now(),screen=await renderer.captureNextFrame(captureOptions);health.screenCaptureMs=performance.now()-encodingStarted;
    if(token!==generation||epoch!==visibilityEpoch||document.hidden||!connection.isLeader){if(token===generation)gate.settle(false);return;}
    const accepted=await api('/api/observation',{clientId:connection.clientId,...screen,face:claimed.detection.face,facialFeatures:claimed.detection.facialFeatures??null,
      measurements:{...claimed.detection.measurements,captureId:claimed.captureId,capturedAt:claimed.capturedAt},
      captureId:claimed.captureId,capturedAt:claimed.capturedAt,source:'camera'});
    if(token!==generation)return;
    gate.settle(accepted.accepted!==false);gate.updateServer(serverState);status('本次观测已交给系统');
  }catch(error){if(token!==generation)return;gate.settle(false);if(error.status!==409)fault(`观测未受理：${error.message}`);}
}
function captureFrame(now){
  if(health.camera!=='live'||!connection.isLeader||video.readyState<2)return;
  const token=generation,epoch=visibilityEpoch;
  if(health.sensors.face==='ready'&&!faceBusy&&now-lastFace>=renderBudget.faceInterval){faceBusy=true;lastFace=now;void captureFace(token);}
  if(health.sensors.vision!=='ready'||visionBusy)return;
  if(now-lastPose<renderBudget.poseInterval)return;
  lastPose=now;
  const capturedAt=Date.now(),crop=cropRect(video.videoWidth,video.videoHeight);ctx.drawImage(video,crop.x,crop.y,crop.width,crop.height,0,0,W,H);
  visionBusy=true;const client=visionClient;
  const visionStarted=performance.now();
  createImageBitmap(capture).then(bitmap=>{if(token!==generation||epoch!==visibilityEpoch||document.hidden){bitmap.close();return null;}return client.analyze(bitmap,W,H);}).then(result=>{
    if(!result)return;if(token!==generation||epoch!==visibilityEpoch||document.hidden||!connection.isLeader){result.bitmap?.close();return;}
    health.visionMs=Math.round(result.elapsed);health.poseMs=result.poseMs||0;sensorRecovery.vision.succeeded(performance.now());
    health.visionRoundtripMs=performance.now()-visionStarted;
    detection.poseAt=now;detection.posePresent=result.present;detection.poseMaskCoverage=result.maskCoverage||0;
    if(result.present&&result.maskCoverage>.005)requestDepth(result.bitmap,result.mask,'pose-segmentation',capturedAt);
    else if(result.bitmap)result.bitmap.close();
    else if(!hasRecentPresence(detection,performance.now())){previousDepth=null;previousMask=null;if(depthReady&&!pendingDepth)depthWorker.postMessage({type:'reset'});}
    if(health.sensors.face!=='ready')void reportPresence(hasRecentPresence(detection,performance.now()),0);
  }).catch(error=>{if(token===generation&&epoch===visibilityEpoch&&!document.hidden)failSensor('vision',error.message);}).finally(()=>{if(token===generation)visionBusy=false;});
}
function animate(now){
  if(disposed)return;
  // Keep the recovery supervisor alive even if a browser/device API throws.
  animation=requestAnimationFrame(animate);
  const dt=Math.min((now-lastTime)/1000,.1);lastTime=now;
  if(!document.hidden&&leader&&!health.ready&&!rendererStarting&&rendererRecovery.due(now))void initializeRenderer();
  if(!document.hidden&&leader&&health.ready&&renderer.queueStalled(now))failRenderer('GPU 队列超时');
  if(!document.hidden&&leader&&health.ready){
    statsRafs++;
    if(health.camera==='live')for(const kind of ['face','vision','depth']){
      if(health.sensors[kind]!=='recovering'||!sensorRecovery[kind].due(now))continue;
      try{if(kind==='depth')initializeDepth(generation);else initializeVision(kind,generation);}
      catch(error){failSensor(kind,error.message);}
    }
    const stalled=cameraPolicy.observe(video.currentTime,now,{live:health.camera==='live'});
    if(cameraPolicy.deviceCheckPending)void checkCameraDevices('devicechange');
    else if(stalled)void checkCameraDevices();
    if(!calibration)targetPresence=hasRecentPresence(detection,now)?1:0;
    try{captureFrame(now);flushDepth();}
    catch(error){stopCamera();cameraPolicy.noteDeviceChange();fault(`采集画面暂时中断：${error.message}`);}
    if(!targetPresence)bodyTarget=orbitRegion();
    for(const key of ['x','y','rx','ry'])body[key]=follow(body[key],bodyTarget[key],10,dt);
    body.z=follow(body.z,Math.max(.16,renderer.heightAt(body.x,body.y)-.08),10,dt);
    const faceBox=latestFaceSample && Date.now()-latestFaceSample.at<1200 ? latestFaceSample.box : null;
    const orbit=orbitLights(fitOrbitToView(body,renderer.lastSubjectFrame?.view),now/1000,faceBox);
    const speaker=roleCue&&visibleRole(roleCue,serverState,Date.now());
    frameStats.lightRole=speaker;
    if(!speaker)roleCue=null;
    for(let i=0;i<ROLE_IDS.length;i++){
      const target=orbit[i],activity=speaker===ROLE_IDS[i]?'speaking':serverState?.roles?.[ROLE_IDS[i]]?.status||'idle';
      // Role activity accents an independent light, rather than replacing all
      // six autonomous envelopes with the same brightness pulse.
      const accent=activity==='speaking'?1.24:activity==='working'?1.10:activity==='error'?.55:1;
      target.strength=clamp(target.strength*accent,faceBox && target.role==='measure' ? .88 : .06,1.22);
      target.radius=clamp((target.radius??.018)*(activity==='speaking'?1.06:1),.006,.058);
      for(const key of ['x','y','z','strength','radius']){
        const from=Number.isFinite(lights[i][key])?lights[i][key]:target[key];
        lights[i][key]=follow(from,target[key],key==='radius'?4:7,dt);
      }
    }
    presence=follow(presence,targetPresence,targetPresence?12:6,dt);
    const fps=Math.max(10,Math.min(30,Number(serverState?.config?.mirrorFps)||30));
    const slot=nextFrameSlot(lastRender,now,fps);
    if(slot!==null){
      const started=performance.now();
      try{if(renderer.render(lights,now/1000,{presence,faceBox})){statsFrames++;rendererRecovery.succeeded(now);}}
      catch(error){failRenderer(error.message);}
      statsRenderMs+=performance.now()-started;statsAttempts++;lastRender=slot;
    }
  }
  if(now-lastStats>=2000){
    const elapsed=(now-lastStats)/1000;frameStats.fps=statsFrames/elapsed;frameStats.rafFps=statsRafs/elapsed;
    frameStats.renderAttempts=statsAttempts;frameStats.droppedFrames=statsAttempts-statsFrames;frameStats.renderCpuMs=statsAttempts?statsRenderMs/statsAttempts:0;
    if(performancePolicy.observe({active:!document.hidden&&leader&&health.ready,elapsedMs:now-lastStats,fps:frameStats.fps,rafFps:frameStats.rafFps,attempts:statsAttempts,dropped:frameStats.droppedFrames,queueMs:renderer.queueLatencyMs||0,targetFps:Math.max(10,Math.min(30,Number(serverState?.config?.mirrorFps)||30))})){
      renderBudget=performancePolicy.profile();
      try{renderer.setPerformance(renderBudget);}catch(error){failRenderer(error.message);}
    }
    publishStats();statsFrames=statsRafs=statsAttempts=statsRenderMs=0;lastStats=now;
  }
}
document.addEventListener('visibilitychange',()=>{
  visibilityEpoch++;lastTime=performance.now();gate.observe(null);
  renderer.resetLatency();performancePolicy.observe({active:false});
  lastStats=performance.now();statsFrames=statsRafs=statsAttempts=statsRenderMs=0;
  cameraPolicy.resetClock(video.currentTime,performance.now());
  Object.assign(detection,{faceCount:0,faceAt:0,posePresent:false,poseAt:0});
  if(document.hidden){renderer.cancelSnapshot('观察窗口已隐藏，本次暂不提交');clearQueuedDepth();renderer.invalidateSubject();if(!calibration)idleField();void reportPresence(null,0,true);}
  else {lastFace=lastPose=0;if(health.camera==='live'&&health.sensors.depth==='idle')initializeDepth(generation);if(health.camera==='live'&&video.paused)void video.play().catch(error=>fault(`视频恢复失败：${error.message}`));if(cameraPolicy.deviceCheckPending)void checkCameraDevices('devicechange');else maybeStart();}
});
navigator.permissions?.query({name:'camera'}).then(permission=>{permission.onchange=()=>{if(permission.state==='granted'&&!calibration){cameraPolicy.resetRetries();attempted=false;maybeStart();}};}).catch(()=>{});
navigator.mediaDevices?.addEventListener('devicechange',()=>{cameraPolicy.noteDeviceChange();void checkCameraDevices('devicechange');});
function dispose(){if(disposed)return;disposed=true;roleLights?.close();cancelAnimationFrame(animation);stopCamera();connection.close();renderer.dispose();}
window.addEventListener('pagehide',dispose);
function failRenderer(message){
  if(disposed||renderer.disposed)return;
  health.ready=false;rendererStarting=false;stopCamera();renderer.dispose();rendererRecovery.fail(performance.now());
  fault(message);status('观察渲染暂时中断，将自动恢复');
}
async function initializeRenderer(){
  if(disposed||rendererStarting)return;
  rendererStarting=true;rendererRecovery.started();
  renderer.dispose();const candidate=new MirrorRenderer();renderer=candidate;
  const timer=setTimeout(()=>{if(renderer===candidate&&!health.ready)failRenderer('WebGPU 初始化超时');},45000);
  candidate.onError=message=>{if(renderer===candidate)failRenderer(message);};
  try{
    await candidate.init($('mirror'));
    if(disposed||candidate.disposed||renderer!==candidate){candidate.dispose();return;}
    candidate.setPerformance(renderBudget);health.ready=true;idleField();
    if(calibration){$('calibration').hidden=false;candidate.setField(demoField(W,H));bodyTarget=orbitRegion(candidate.subject.bounds);targetPresence=1;status('合成校准，不采集摄像头、不提交观测');}
    attempted=false;publishStats();maybeStart();
  }catch(error){if(renderer===candidate&&!disposed)failRenderer(`WebGPU 未能启动：${error.message}`);}
  finally{clearTimeout(timer);if(renderer===candidate)rendererStarting=false;}
}
animation=requestAnimationFrame(animate);
await initializeRenderer();
if(import.meta.hot)import.meta.hot.dispose(dispose);
