import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureGate, canAcceptObservation } from '../src/mirror/capture-gate.js';
import { freezeCameraFrame, freezeRenderedFrame } from '../src/mirror/snapshot.js';
import { MirrorRenderer } from '../src/mirror/renderer.js';
import { describeFace, faceReliefRegion } from '../public/mirror-runtime/measurements.js';
import { hasRecentPose, hasRecentPresence } from '../src/mirror/presence.js';

const available = () => ({running:true,phase:'waiting',job:null,cooldownUntil:0,screens:{b:{online:true,visible:true},c:{online:true,visible:true}},config:{stableSec:1.5,captureIntervalSec:1}});
const sample = (capturedAt, extra={}) => ({captureId:`frame-${capturedAt}`,capturedAt,image:`frozen-${capturedAt}`,source:'camera',detection:{quality:1,box:{cx:.5,cy:.4,h:.5},face:[]},...extra});
const stabilize = (gate,start=10000) => {for(let i=0;i<4;i++)gate.observe(sample(start+i*500));};

test('capture requires 1.5 seconds of fresh stability and becomes single-flight',()=>{
  const gate=new CaptureGate(),state=available();
  gate.observe(sample(10000));gate.observe(sample(10500));assert.equal(gate.claim(state,10500),null);
  gate.observe(sample(11000));gate.observe(sample(11500));
  const claimed=gate.claim(state,11500);assert.equal(claimed.captureId,'frame-11500');
  assert.equal(claimed.image,'frozen-11500');assert.equal(gate.claim(state,13000),null);
});

test('server cooldown releases another round without identity/revisit matching',()=>{
  const gate=new CaptureGate(),state=available();stabilize(gate);assert.ok(gate.claim(state,11500));gate.settle(true);
  stabilize(gate,13000);assert.equal(gate.claim(state,14500),null);
  gate.updateServer({...state,phase:'working',job:{id:'job-1'}},15000);
  gate.updateServer({...state,phase:'cooldown',cooldownUntil:23000},16000);
  assert.equal(gate.claim(state,17000),null);
  gate.updateServer({...state,cooldownUntil:23000},24000);
  stabilize(gate,24000);assert.ok(gate.claim({...state,cooldownUntil:23000},25500));
});

test('a completed server cycle received before the POST reply cannot leave capture latched',()=>{
  const gate=new CaptureGate(),state=available();stabilize(gate);assert.ok(gate.claim(state,11500));
  gate.updateServer({...state,phase:'working',job:{id:'job-1'}},12000);
  gate.updateServer({...state,phase:'cooldown',cooldownUntil:21000},13000);
  gate.updateServer({...state,cooldownUntil:21000},22000);
  assert.equal(gate.pending,true);
  gate.settle(true);gate.updateServer({...state,cooldownUntil:21000},22000);
  stabilize(gate,22000);assert.ok(gate.claim(state,23500));
});

test('stopped, occupied, disconnected C, cooldown and synthetic input cannot be admitted',()=>{
  const base=available();
  for(const state of [{...base,running:false},{...base,job:{}},{...base,phase:'admitting'},{...base,cooldownUntil:999999},{...base,screens:{c:{online:false}}}]){
    const gate=new CaptureGate();stabilize(gate);assert.equal(gate.claim(state,11500),null);assert.equal(canAcceptObservation(state,11500),false);
  }
  const gate=new CaptureGate();for(let i=0;i<5;i++)gate.observe(sample(10000+i*500,{source:'calibration'}));assert.equal(gate.claim(base,12000),null);
});

test('motion, missing observations and stale frames reset readiness',()=>{
  for(const interruption of [null,sample(12000,{detection:{quality:1,box:{cx:.85,cy:.4,h:.5}}}),sample(15000)]){
    const gate=new CaptureGate();stabilize(gate);gate.observe(interruption);assert.equal(gate.claim(available(),15000),null);
  }
  const gate=new CaptureGate();stabilize(gate);assert.equal(gate.claim(available(),14000),null);
});

test('capture waits for visible B and C without claiming a face, then resumes with a fresh stable sample',()=>{
  for(const [screen,reason] of [['b','b-hidden'],['c','c-hidden']]){
    const gate=new CaptureGate(),state=available();stabilize(gate);
    state.screens[screen].visible=false;
    assert.equal(gate.claim(state,11500),null);assert.equal(gate.pending,false);
    assert.equal(gate.diagnostics(state,11500).reason,reason);
    state.screens[screen].visible=true;
    assert.equal(gate.claim(state,14000),null,'the old face must not be admitted after the screen returns');
    stabilize(gate,15000);assert.ok(gate.claim(state,16500));
  }
  const gate=new CaptureGate(),state=available();stabilize(gate);delete state.screens.b;
  assert.equal(gate.claim(state,11500),null);assert.equal(gate.diagnostics(state,11500).reason,'b-offline');
});

test('detector bitmap stays bound to frozen camera pixels despite later video changes',async()=>{
  const video={readyState:2,videoWidth:640,videoHeight:480,frame:1};
  let pixels;
  const canvas={getContext:()=>({drawImage:source=>{pixels=source.frame;}}),toDataURL:()=>`jpeg-${pixels}`};
  const frozen=await freezeCameraFrame(video,{now:()=>1234,id:()=> 'capture-1',canvasFactory:()=>canvas,
    bitmapFactory:async()=>{video.frame=2;await Promise.resolve();return {pixels};}});
  assert.equal(frozen.image,undefined);assert.equal(frozen.encodeImage,undefined);assert.equal(frozen.bitmap.pixels,1);assert.equal(video.frame,2);
  assert.equal(frozen.captureId,'capture-1');assert.equal(frozen.capturedAt,1234);
  assert.equal(frozen.width,512);assert.equal(frozen.height,384);assert.equal(frozen.source,'camera');
});

test('camera measurements never encode or expose raw camera JPEG',async()=>{
  const video={readyState:2,videoWidth:640,videoHeight:480,frame:1};let encoded=0;
  const canvasFactory=()=>{const canvas={pixels:null,getContext:()=>({drawImage:source=>{canvas.pixels=source.frame;}})};return canvas;};
  const options={canvasFactory,bitmapFactory:async canvas=>({pixels:canvas.pixels}),encodeCanvas:async canvas=>{encoded++;return `jpeg-${canvas.pixels}`;}};
  const one=await freezeCameraFrame(video,options);video.frame=2;const two=await freezeCameraFrame(video,options);
  video.frame=3;assert.equal(encoded,0);assert.equal(one.bitmap.pixels,1);assert.equal(two.bitmap.pixels,2);
  assert.equal(one.encodeImage,undefined);assert.equal(two.encodeImage,undefined);assert.equal(one.image,undefined);assert.equal(encoded,0);
});

test('A screenshot preserves displayed frame through delayed JPEG encoding and caps the longest edge',async()=>{
  const source={width:1920,height:1080,pixels:'render-A'};
  const canvas={getContext:()=>({drawImage:input=>{canvas.pixels=input.pixels;}})};
  const result=await freezeRenderedFrame(source,{now:()=>5678,canvasFactory:()=>canvas,encodeCanvas:async frozen=>{
    source.pixels='render-B';await Promise.resolve();assert.equal(frozen.pixels,'render-A');return 'data:image/jpeg;base64,QQ==';
  }});
  assert.equal(result.imageSource,'a-screen');assert.equal(result.imageWidth,720);assert.equal(result.imageHeight,405);assert.equal(result.imageCapturedAt,5678);
  assert.equal(result.image,'data:image/jpeg;base64,QQ==');
  await assert.rejects(freezeRenderedFrame({width:0,height:0}),/尚未绘制/);
});

test('unavailable or hidden A screenshot rejects without a raw camera fallback',async()=>{
  const renderer=new MirrorRenderer();await assert.rejects(renderer.captureNextFrame(),/尚未就绪/);
  renderer.group={};const pending=renderer.captureNextFrame();renderer.cancelSnapshot('观察窗口已隐藏');
  await assert.rejects(pending,/隐藏/);assert.equal(renderer.pendingSnapshot,null);
});

test('snapshot waits through background frames and freezes only a matching rendered subject',async()=>{
  const renderer=new MirrorRenderer(),now=Date.now(),faceBox={x:.2,y:.2,w:.4,h:.5};
  renderer.group={};renderer.canvas={width:640,height:480,pixels:'background'};
  let copied=0;
  const originalDocument=globalThis.document;
  globalThis.document={createElement:()=>{const canvas={getContext:()=>({drawImage:source=>{canvas.pixels=source.pixels;copied++;}}),toDataURL:()=>`data:image/jpeg;base64,${canvas.pixels}`};return canvas;}};
  try{
    const pending=renderer.captureNextFrame({faceBox,minCapturedAt:now-500});
    renderer.lastSubjectFrame={field:{source:'pose-segmentation',capturedAt:now,mask:new Float32Array(100),width:10,height:10,coverage:0},presence:1};
    renderer.snapshotSubmittedFrame(now);assert.equal(copied,0);assert.equal(renderer.pendingSnapshot.capturing,false);
    renderer.lastSubjectFrame.field={source:'pose-segmentation',capturedAt:now,mask:new Float32Array(100).fill(1),width:10,height:10,coverage:1};
    renderer.lastSubjectFrame.presence=.2;renderer.snapshotSubmittedFrame(now);assert.equal(copied,0);
    renderer.lastSubjectFrame.presence=1;renderer.canvas.pixels='real-A';renderer.snapshotSubmittedFrame(now);
    renderer.canvas.pixels='later-background';
    const result=await pending;assert.equal(copied,1);assert.equal(result.image,'data:image/jpeg;base64,real-A');
    assert.equal(result.imageSource,'a-screen');assert.equal(result.subjectCapturedAt,now);assert.equal(result.subjectCoverage,1);
    renderer.invalidateSubject();assert.equal(renderer.canCaptureSubject({faceBox}),false);
  }finally{globalThis.document=originalDocument;renderer.cancelSnapshot('test cleanup');}
});

test('a fresh real matte cannot authorize a screenshot after its head has been cropped out',()=>{
  const renderer=new MirrorRenderer(),now=Date.now(),faceBox={x:.05,y:.2,w:.2,h:.4};
  renderer.lastSubjectFrame={field:{source:'pose-segmentation',capturedAt:now,mask:new Float32Array(100).fill(1),width:10,height:10,coverage:1},presence:1,
    view:{x:.4,y:.4,scaleX:.35,scaleY:.88}};
  assert.equal(renderer.canCaptureSubject({now,faceBox}),false);
  assert.equal(renderer.canCaptureSubject({now,faceBox:{x:.4,y:.2,w:.2,h:.4}}),true);
  assert.equal(renderer.canCaptureSubject({now:now+901,faceBox:{x:.4,y:.2,w:.2,h:.4}}),false);
});

test('face measurements return 32 finite normalized contour points without identity fingerprints',()=>{
  const oval=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
  const points=Array.from({length:478},()=>({x:.5,y:.4}));
  oval.forEach((id,i)=>{const a=-Math.PI/2+i/oval.length*Math.PI*2;points[id]={x:.5+Math.cos(a)*.16,y:.45+Math.sin(a)*.3};});
  points[33]={x:.43,y:.37};points[263]={x:.57,y:.37};points[13]={x:.5,y:.52};points[14]={x:.5,y:.54};
  const result=describeFace(points,512,384);assert.ok(result);assert.equal(result.face.length,32);
  assert.ok(result.face.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&Math.abs(p.x)<=.640000000001&&Math.abs(p.y)<=.640000000001));
  assert.equal(result.fp,undefined);assert.equal(result.measurements.imageRollDegrees,0);assert.ok(result.measurements.mouthOpenRatio>0);
  assert.equal(describeFace([{x:NaN,y:0}],512,384),null);
});

test('close-up face presence survives absent body pose, but stale or absent detections do not',()=>{
  const state={faceCount:1,faceAt:1000,posePresent:false,poseAt:1000,poseMaskCoverage:0};
  assert.equal(hasRecentPresence(state,1500),true);assert.equal(hasRecentPose(state,1500),false);
  assert.equal(hasRecentPresence(state,2600),false);
  assert.equal(hasRecentPresence({...state,faceCount:0},1500),false);
  assert.equal(hasRecentPose({...state,posePresent:true,poseMaskCoverage:0},1500),false);
  assert.equal(hasRecentPose({...state,posePresent:true,poseMaskCoverage:.15},1500),true);
});

test('face relief matte follows actual landmark position and clips safely without inventing a body',()=>{
  const oval=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
  const points=Array.from({length:478},()=>({x:.5,y:.4}));
  oval.forEach((id,i)=>{const a=-Math.PI/2+i/oval.length*Math.PI*2;points[id]={x:.35+Math.cos(a)*.14,y:.4+Math.sin(a)*.25};});
  const {mask,head}=faceReliefRegion(points,336,252);
  assert.equal(mask.length,336*252);assert.ok(mask.every(x=>Number.isFinite(x)&&x>=0&&x<=1));
  assert.ok(mask[101*336+118]>.9);assert.equal(mask[101*336+240],0);assert.equal(mask[240*336+118],0);
  assert.ok(Math.abs(head.x-.65)<1e-9);
  const shifted=points.map(p=>({x:p.x+.3,y:p.y}));
  const changed=faceReliefRegion(shifted,336,252);assert.equal(changed.mask[101*336+118],0);assert.ok(changed.mask[101*336+219]>.9);
  const clipped=points.map(p=>({x:p.x,y:p.y-.3}));
  assert.equal(describeFace(clipped,512,384),null);assert.ok(faceReliefRegion(clipped,336,252));
  assert.equal(faceReliefRegion([],336,252),null);assert.equal(faceReliefRegion(points,99999,252),null);
});

test('admin gate diagnosis distinguishes no face, stability, world pause, and in-flight submission',()=>{
  const gate=new CaptureGate(),state=available();assert.equal(gate.diagnostics(state,11500).reason,'no-quality-face');
  gate.observe(sample(10000));assert.equal(gate.diagnostics(state,10500).reason,'stabilizing');
  stabilize(gate);assert.equal(gate.diagnostics(state,11500).reason,'ready');
  assert.equal(gate.diagnostics({...state,worldPaused:true},11500).reason,'world-paused');
  gate.claim(state,11500);assert.equal(gate.diagnostics(state,11500).reason,'submitting');
});
