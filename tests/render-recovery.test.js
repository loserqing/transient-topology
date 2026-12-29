import test from 'node:test';
import assert from 'node:assert/strict';
import {RenderRecovery} from '../src/screens/render-recovery.js';

test('failed renderer retries with capped backoff rather than spinning or stopping permanently',()=>{
 const r=new RenderRecovery(0);
 let now=0;
 for(const delay of [1000,2000,4000,8000,16000,32000,60000,60000]){
  r.fail(now);r.fail(now+1);
  assert.equal(r.due(now+delay-1),false);
  assert.equal(r.due(now+delay),true);
  r.restarted(now+delay);now+=delay;
 }
 assert.equal(r.restarts,8);
 r.frame(now);r.frame(now+10001);r.fail(now+10002);
 assert.equal(r.retryAt,now+11002,'sustained good frames reset backoff');
});

test('long hidden or paused intervals never trigger a restart storm on return',()=>{
 const r=new RenderRecovery(0);
 for(let t=1000;t<=8*3600000;t+=1000)assert.equal(r.due(t,{visible:false}),false);
 assert.equal(r.due(8*3600000+100),false);
 assert.equal(r.due(9*3600000,{paused:true}),false);
 assert.equal(r.due(9*3600000+100),false);
});

test('a silent drawing stall is detected and fresh frames prevent false recovery',()=>{
 const r=new RenderRecovery(0);
 for(let t=1;t<120000;t+=40){r.frame(t);assert.equal(r.due(t),false)}
 assert.equal(r.due(133000),false);
 assert.equal(r.pending,true);
 assert.equal(r.due(134000),true);
 r.restarted(134000);r.frame(134040);assert.equal(r.due(134100),false);
});

test('a frame returning during backoff cancels a now-unnecessary reconstruction',()=>{
 const r=new RenderRecovery(0);
 r.due(13000);assert.equal(r.pending,true);
 r.frame(13040);assert.equal(r.pending,false);
 assert.equal(r.due(14000),false);
 assert.equal(r.failures,1,'a single good frame does not erase repeated-failure history');
 r.fail(14001);assert.equal(r.retryAt,16001);
});

test('a final queued frame cannot cancel an explicit context loss',()=>{
 const r=new RenderRecovery(0);
 r.frame(20);r.fail(30,{forced:true});r.frame(40);
 assert.equal(r.pending,true);
 assert.equal(r.due(1030),true,'use the original 1s retry, not a later 12s stall');
 r.restarted(1030);r.frame(1070);
 assert.equal(r.pending,false);assert.equal(r.forced,false);
});
