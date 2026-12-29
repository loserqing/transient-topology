import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {RecoveryBackoff} from '../src/mirror/recovery.js';
import {CameraRecoveryPolicy} from '../src/mirror/camera-policy.js';
import {MirrorRenderer} from '../src/mirror/renderer.js';

const source=await readFile(new URL('../src/mirror/vision-client.js',import.meta.url),'utf8');
function clientHarness(){
  const timers=new Map(),workers=[];let sequence=0;
  class Worker{
    constructor(){this.messages=0;this.terminated=0;workers.push(this);}
    postMessage(data){if(this.throwNext){this.throwNext=false;throw Error('transfer failed');}this.messages++;this.last=data;}
    terminate(){this.terminated++;}
    deliver(data){this.onmessage({data});}
  }
  const Client=vm.runInNewContext(`${source.replace('export class','class')}\nVisionClient;`,{
    Worker,setTimeout:(callback,ms)=>{const id=++sequence;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id),
  });
  return {Client,workers,timers,expire(ms){for(const [id,timer] of [...timers])if(timer.ms===ms){timers.delete(id);timer.callback();}}};
}
const bitmap=()=>({closed:0,close(){this.closed++;}});

test('inference timeout terminates native worker, closes late frames and rejects reuse',async()=>{
  const h=clientHarness(),client=new h.Client(),worker=h.workers[0];worker.deliver({type:'ready'});await client.ready;
  const work=client.analyze(bitmap(),4,4),rejection=assert.rejects(work,/timed out/);
  h.expire(10000);await rejection;
  assert.equal(worker.terminated,1);assert.equal(client.pending,null);assert.equal(h.timers.size,0);
  const late=bitmap(),depth=bitmap();worker.deliver({type:'result',id:1,bitmap:late,depthBitmap:depth});
  assert.equal(late.closed,1);assert.equal(depth.closed,1);
  const input=bitmap();await assert.rejects(client.analyze(input,4,4),/closed/);assert.equal(input.closed,1);
  client.close();assert.equal(worker.terminated,1);
});

test('failed bitmap transfer releases untransferred ownership and clears pending timers',async()=>{
  const h=clientHarness(),client=new h.Client(),worker=h.workers[0];worker.deliver({type:'ready'});await client.ready;
  worker.throwNext=true;const input=bitmap();await assert.rejects(client.analyze(input,4,4),/transfer failed/);
  assert.equal(input.closed,1);assert.equal(worker.terminated,1);assert.equal(h.timers.size,0);assert.equal(client.pending,null);
});

test('worker initialization error and timeout terminate once without retaining callbacks',async()=>{
  for(const timeout of [true,false]){
    const h=clientHarness(),client=new h.Client(),rejection=assert.rejects(client.ready,/timed out|load failed/);
    if(timeout)h.expire(60000);else h.workers[0].deliver({type:'error',message:'load failed'});
    await rejection;assert.equal(h.workers[0].terminated,1);assert.equal(h.timers.size,0);assert.equal(client.closed,true);
  }
});

test('eight virtual hours of face requests remain one worker and one request with no timer growth',async()=>{
  const h=clientHarness(),client=new h.Client(),worker=h.workers[0];worker.deliver({type:'ready'});await client.ready;
  const frames=Math.ceil(8*60*60*1000/220);
  for(let i=0;i<frames;i++){
    const pending=client.analyze(bitmap(),512,384);assert.equal(h.timers.size,1);
    worker.deliver({type:'result',id:worker.last.id});await pending;
    assert.equal(client.pending,null);assert.equal(h.timers.size,0);
  }
  assert.equal(worker.messages,frames+1);assert.equal(h.workers.length,1);
  client.close();assert.equal(worker.terminated,1);
});

test('recovery retries remain bounded for eight hours and reset only after sustained progress',()=>{
  const retry=new RecoveryBackoff();let time=0,count=0;
  while(time<8*60*60*1000){
    const next=retry.fail(time);assert.ok(next-time>=1000&&next-time<=60000);
    assert.equal(retry.due(next-1),false);assert.equal(retry.due(next),true);
    retry.started();retry.succeeded(next);time=next;count++;
  }
  assert.ok(count<490);assert.equal(retry.failures,16);
  retry.succeeded(time+29999);assert.equal(retry.failures,16);
  retry.succeeded(time+30000);assert.equal(retry.failures,0);
  assert.equal(retry.fail(time+30001),time+31001);
});

test('camera retry cooldown recovers automatically without unrestricted reconnect loops',()=>{
  const policy=new CameraRecoveryPolicy();
  assert.equal(policy.allowRestart(1000),true);assert.equal(policy.allowRestart(2000),true);
  assert.equal(policy.allowRestart(61999),false);assert.equal(policy.beginCheck(61999,{force:true}),false);
  assert.equal(policy.beginCheck(62000,{force:true}),true);policy.endCheck();
  assert.equal(policy.allowRestart(62000),true);
  policy.resetClock(0,62000);policy.observe(5,67000);assert.equal(policy.restarts,0);assert.equal(policy.retryAfter,0);
});

test('GPU watchdog detects a stuck queue but ignores hidden time and progressing queues',async()=>{
  const renderer=new MirrorRenderer();renderer.inFlight=2;renderer.resetLatency();
  assert.equal(renderer.queueStalled(1000),false);assert.equal(renderer.queueStalled(15999),false);
  assert.equal(renderer.queueStalled(16000),true);
  renderer.resetLatency();assert.equal(renderer.queueStalled(8000000),false);
  renderer.inFlight=1;assert.equal(renderer.queueStalled(9000000),false);
  let complete;const work=renderer.watchSubmission(new Promise(resolve=>{complete=resolve;}),performance.now());
  assert.equal(renderer.queueStalled(9000001),false);complete();await work;
  assert.equal(renderer.stallSince,null);assert.equal(renderer.inFlight,1);
});

test('closing the mirror during device acquisition destroys a late WebGPU device',async()=>{
  const rendererSource=await readFile(new URL('../src/mirror/renderer.js',import.meta.url),'utf8');
  let acquire,destroyed=0;
  const Renderer=vm.runInNewContext(`${rendererSource.replace(/^import .*;\n/gm,'').replace('export class','class')}\nMirrorRenderer;`,{
    navigator:{gpu:{requestAdapter:async()=>({requestDevice:()=>new Promise(resolve=>{acquire=resolve;})})}},
  });
  const renderer=new Renderer(),initialization=renderer.init({});
  await new Promise(setImmediate);renderer.dispose();acquire({destroy(){destroyed++;}});
  await assert.rejects(initialization,/初始化已取消/);assert.equal(destroyed,1);
});
