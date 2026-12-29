import test from 'node:test';
import assert from 'node:assert/strict';
import {PresentationAsset,loadPresentationImage} from '../src/screens/presentation-asset.js';

const settle=()=>new Promise(setImmediate);
test('default timers preserve the browser Window receiver',async t=>{
  const set=globalThis.setTimeout,clear=globalThis.clearTimeout;
  t.after(()=>{globalThis.setTimeout=set;globalThis.clearTimeout=clear;});
  globalThis.setTimeout=function(...args){assert.equal(this,globalThis);return set(...args);};
  globalThis.clearTimeout=function(...args){assert.equal(this,globalThis);return clear(...args);};
  let loaded=false;
  const asset=new PresentationAsset({load:async()=>true,onLoad:()=>{loaded=true;},onError:assert.fail,
    currentToken:()=> 'current',isPresent:()=>true});
  asset.start();await settle();assert.equal(loaded,true);assert.equal(asset.loading,false);asset.cancel();
});
function harness({token='current',load=async()=>({ok:true}),onLoad}={}){
  let current=token,present=true,sequence=0;const timers=new Map(),loaded=[],errors=[],signals=[];
  const asset=new PresentationAsset({load:signal=>{signals.push(signal);return load(signal);},
    onLoad:onLoad||((value)=>loaded.push(value)),onError:(error,state)=>errors.push({error,...state}),
    currentToken:()=>current,isPresent:()=>present,
    setTimer:(callback,ms)=>{const id=++sequence;timers.set(id,{callback,ms});return id;},clearTimer:id=>timers.delete(id)});
  return {asset,timers,loaded,errors,signals,setToken:value=>{current=value;asset.sync();},remove:()=>{present=false;asset.sync();},
    expire(ms){for(const [id,timer]of [...timers])if(timer.ms===ms){timers.delete(id);timer.callback();}}};
}

test('current presentation retries transient reads, stays single-flight and clears timers on success',async()=>{
  let calls=0;const h=harness({load:async()=>{if(!calls++)throw Error('offline');return {image:'restored'};}});
  h.asset.start();h.asset.start();await settle();assert.equal(calls,1);assert.equal(h.errors[0].retrying,true);
  h.asset.start();assert.equal(calls,1,'scheduled retries cannot be bypassed');
  h.expire(1000);await settle();assert.equal(calls,2);assert.deepEqual(h.loaded,[{image:'restored'}]);assert.equal(h.timers.size,0);
  h.asset.start();assert.equal(calls,2);
});

test('historical chat assets never retry; current retries have a finite limit',async()=>{
  const old=harness({token:null,load:async()=>{throw Error('old image unavailable');}});old.asset.start();await settle();
  assert.equal(old.asset.attempts,1);assert.equal(old.errors[0].retrying,false);assert.equal(old.timers.size,0);
  const h=harness({load:async()=>{throw Error('offline');}});h.asset.start();await settle();
  h.expire(1000);await settle();h.expire(2500);await settle();
  assert.equal(h.asset.attempts,3);assert.deepEqual(h.errors.map(e=>e.retrying),[true,true,false]);assert.equal(h.timers.size,0);
});

test('expired presentation tokens, removed rows and unload cancellation abort current reads',async()=>{
  for(const action of ['token','row','unload']){
    let finish;const h=harness({load:()=>new Promise(resolve=>{finish=resolve;})});h.asset.start();
    if(action==='token')h.setToken('new-token');else if(action==='row')h.remove();else h.asset.cancel();
    assert.equal(h.signals[0].aborted,true);finish({late:true});await settle();
    assert.equal(h.loaded.length,0);assert.equal(h.errors.length,0);assert.equal(h.timers.size,0);
  }
});

test('a token expiring during backoff cancels the retry without fetching again',async()=>{
  const h=harness({load:async()=>{throw Error('offline');}});h.asset.start();await settle();h.setToken(null);
  assert.equal(h.timers.size,0);h.expire(1000);assert.equal(h.asset.attempts,1);
});

test('a pending presentation arriving after its message can own the bounded retry',async()=>{
  let fail;const h=harness({token:null,load:()=>new Promise((resolve,reject)=>{fail=reject;})});h.asset.start();
  h.setToken('new-presentation');fail(Error('offline'));await settle();
  assert.equal(h.errors[0].retrying,true);assert.equal(h.asset.token,'new-presentation');h.asset.cancel();
});

test('a failed message read can adopt its later pending state without reopening completed or expired rows',async()=>{
  let calls=0;const h=harness({token:null,load:async()=>{if(!calls++)throw Error('image arrived before pending state');return {restored:true};}});
  h.asset.start();await settle();assert.equal(h.asset.done,true);assert.equal(h.timers.size,0);
  h.setToken('late-presentation');h.setToken('late-presentation');
  assert.equal(h.asset.done,false);assert.equal(h.timers.size,1);assert.equal(calls,1);
  h.expire(1000);await settle();assert.equal(calls,2);assert.deepEqual(h.loaded,[{restored:true}]);
  h.setToken('late-presentation');h.asset.start();assert.equal(calls,2);assert.equal(h.timers.size,0);

  const expired=harness({token:null,load:async()=>{throw Error('offline');}});
  expired.asset.start();await settle();expired.setToken('first');expired.setToken(null);expired.setToken('second');
  assert.equal(expired.asset.closed,true);assert.equal(expired.timers.size,0);assert.equal(expired.asset.attempts,1);
});

test('each request has a deadline and rendering validation errors are not retried',async()=>{
  const h=harness({load:signal=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
  h.asset.start();h.expire(6000);await settle();assert.equal(h.signals[0].aborted,true);assert.equal(h.errors[0].retrying,true);h.asset.cancel();
  const invalid=harness({onLoad:()=>{throw Error('invalid geometry');}});invalid.asset.start();await settle();
  assert.equal(invalid.errors[0].retrying,false);assert.equal(invalid.timers.size,0);
});

test('image decoding events release handlers; an aborted request clears its source',async()=>{
  class Image extends EventTarget{removeAttribute(name){if(name==='src'){delete this.src;this.removed=true;}}}
  const img=new Image(),controller=new AbortController(),pending=loadPresentationImage(img,'/image',controller.signal);
  assert.equal(img.src,'/image');img.dispatchEvent(new Event('load'));assert.equal(await pending,img);
  controller.abort();assert.equal(img.src,'/image','finished image remains visible');
  const next=new Image(),cancel=new AbortController(),request=loadPresentationImage(next,'/image',cancel.signal);
  cancel.abort();await assert.rejects(request);assert.equal(next.removed,true);next.dispatchEvent(new Event('load'));
});
