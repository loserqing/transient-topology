import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../public/mirror-runtime/vision-worker.js',import.meta.url),'utf8');
function workerHarness({present=true,maskThrows=false}={}){
  const calls=[],messages=[];let closedMasks=0,closedFrames=0,tick=0;
  const model={detectForVideo(){calls.push('pose');return {landmarks:present?[[]]:[],segmentationMasks:[{
    width:2,height:2,getAsFloat32Array:()=>{if(maskThrows)throw Error('mask unavailable');return Float32Array.from([1,1,0,0]);},close(){closedMasks++;},
  }]};}};
  const context=vm.createContext({
    performance:{now:()=>++tick},Float32Array,
    OffscreenCanvas:class {constructor(width,height){this.width=width;this.height=height;}getContext(){return {drawImage(){calls.push('draw');}};}},
    self:{postMessage:(data,transfer)=>messages.push({data,transfer})},
  });
  vm.runInContext(`${source}\nself.setModel=value=>model=value;`,context);
  context.self.setModel(model);
  return {calls,messages,get closedMasks(){return closedMasks;},get closedFrames(){return closedFrames;},
    analyze:()=>context.self.onmessage({data:{type:'analyze',id:1,width:4,height:4,bitmap:{close(){closedFrames++;}}}}),
  };
}

test('body segmentation transfers the same real foreground image and its mask',async()=>{
  const worker=workerHarness();await worker.analyze();
  assert.deepEqual(worker.calls,['draw','pose']);
  const {data,transfer}=worker.messages[0];
  assert.equal(data.present,true);
  assert.equal(data.maskCoverage,.5);assert.equal(data.mask.length,16);
  assert.ok(data.poseMs>0);
  assert.ok(transfer.includes(data.bitmap));assert.ok(transfer.includes(data.mask.buffer));
  assert.equal(worker.closedMasks,1);assert.equal(worker.closedFrames,0);
});

test('an empty body result closes the unused input and sends an empty real mask',async()=>{
  const worker=workerHarness({present:false});await worker.analyze();
  assert.deepEqual(worker.calls,['draw','pose']);
  const {data}=worker.messages[0];
  assert.equal(data.present,false);assert.equal(data.maskCoverage,0);assert.equal(data.bitmap,undefined);
  assert.equal(worker.closedMasks,1);assert.equal(worker.closedFrames,1);
});

test('mask read failure releases both segmentation storage and the camera bitmap',async()=>{
  const worker=workerHarness({maskThrows:true});await worker.analyze();
  assert.equal(worker.messages[0].data.type,'error');
  assert.match(worker.messages[0].data.message,/mask unavailable/);
  assert.equal(worker.closedMasks,1);assert.equal(worker.closedFrames,1);
});
