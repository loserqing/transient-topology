import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorPerformance,packDepthMask,depthRequestInterval} from '../src/mirror/performance.js';
import {MirrorRenderer} from '../src/mirror/renderer.js';
const decode=(r,g)=>(r*256+g)/65535;
const sample={active:true,elapsedMs:2000,fps:30,rafFps:60,attempts:60,dropped:0,queueMs:5};

test('packed depth retains 16-bit precision and linear filtering across byte carry boundaries',()=>{
  const depth=[0,.49999,.50001,.123456,1],mask=[0,.1,.5,.9,1],bytes=packDepthMask(depth,mask);
  depth.forEach((value,i)=>{assert.ok(Math.abs(decode(bytes[i*4],bytes[i*4+1])-value)<=.5/65535);assert.ok(Math.abs(bytes[i*4+2]/255-mask[i])<=.5/255);});
  const t=.37,filtered=decode(bytes[4]*(1-t)+bytes[8]*t,bytes[5]*(1-t)+bytes[9]*t);
  assert.ok(Math.abs(filtered-(depth[1]*(1-t)+depth[2]*t))<=.5/65535);
  assert.equal(packDepthMask(depth,mask,bytes),bytes);
  assert.deepEqual([...packDepthMask([NaN,Infinity,-1],[NaN,2,-1])],[0,0,0,255,0,0,255,255,0,0,0,255]);
});

test('active sustained load reduces resolution first; a single slow window does not oscillate quality',()=>{
  const policy=new MirrorPerformance(),initial=policy.profile().maxPixels;
  assert.equal(policy.observe({...sample,fps:20}),false);assert.equal(policy.profile().maxPixels,initial);
  assert.equal(policy.observe({...sample,fps:20}),true);assert.ok(policy.profile().maxPixels<initial);
  for(let i=0;i<5;i++)assert.equal(policy.observe(sample),false);
  assert.equal(policy.observe(sample),true);assert.equal(policy.profile().maxPixels,initial);
  assert.equal(policy.profile(true).depthInterval,185);
});

test('explicit hidden, standby and interrupted sample windows do not lower quality',()=>{
  const policy=new MirrorPerformance(),initial=policy.level;
  for(let i=0;i<20;i++){
    policy.observe({...sample,active:false,fps:0,rafFps:0});
    policy.observe({...sample,elapsedMs:15000,fps:4});
  }
  assert.equal(policy.level,initial);
  for(let i=0;i<20;i++)policy.observe({...sample,fps:12,queueMs:80});
  assert.equal(policy.profile().maxPixels,640*360);assert.ok(policy.profile().faceInterval<=350);
});

test('quality reduction preserves responsive pose sampling instead of slowing the person to one frame per second',()=>{
  const policy=new MirrorPerformance();
  for(let level=0;level<4;level++){
    policy.level=level;
    assert.ok(policy.profile().poseInterval<=250);
    assert.ok(policy.profile().depthInterval<=300);
    assert.ok(policy.profile(true).depthInterval<=300);
  }
});

test('single-flight depth budget leaves headroom without another full inference period of dead time',()=>{
  const profile=new MirrorPerformance().profile();
  assert.equal(depthRequestInterval(profile,70),145);
  assert.equal(depthRequestInterval(profile,NaN),145);
  assert.equal(depthRequestInterval(profile,Infinity),145);
  assert.equal(depthRequestInterval(profile,-100),145);
  assert.equal(depthRequestInterval(profile,600),630);
  assert.equal(depthRequestInterval(profile,1200),1260);
});

test('real sustained 4fps and even 1fps GPU overload are not silently treated as a locked page',()=>{
  for(const fps of [4,1]){
    const policy=new MirrorPerformance();
    assert.equal(policy.observe({...sample,fps,rafFps:fps,queueMs:160}),false);
    assert.equal(policy.observe({...sample,fps,rafFps:fps,queueMs:160}),true);assert.equal(policy.level,2);
  }
});

test('visibility generation discards old latency without leaking the GPU in-flight counter',async()=>{
  const renderer=new MirrorRenderer();renderer.inFlight=0;renderer.queueCompleted=0;renderer.resetLatency();
  let finishOld;const oldDone=renderer.watchSubmission(new Promise(resolve=>{finishOld=resolve;}),performance.now()-100000);
  assert.equal(renderer.inFlight,1);renderer.queueLatencyMs=160;renderer.resetLatency();renderer.resetLatency();
  assert.equal(renderer.queueLatencyMs,0);finishOld();await oldDone;
  assert.equal(renderer.inFlight,0);assert.equal(renderer.queueLatencyMs,0);
  await renderer.watchSubmission(Promise.resolve(),performance.now()-10);
  assert.ok(renderer.queueLatencyMs>=10&&renderer.queueLatencyMs<100);const before=renderer.queueLatencyMs;
  await renderer.watchSubmission(Promise.reject(new Error('device lost')),performance.now()-100000);
  assert.equal(renderer.inFlight,0);assert.equal(renderer.queueLatencyMs,before);
});
