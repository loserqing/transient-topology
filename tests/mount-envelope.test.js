import test from 'node:test';
import assert from 'node:assert/strict';
import {measureMountEnvelope,mountingBox,mountingGap} from '../src/mount-envelope.js';
import {createGeneratedWork,makeProgram,FAMILIES} from '../src/generation/index.js';
import {syntheticFacialFeatures} from './fixtures/facial-features.js';
import {World} from '../src/world.js';
const face=Array.from({length:32},(_,i)=>({x:.46*Math.cos(i*Math.PI/16),y:.64*Math.sin(i*Math.PI/16)}));
function artifact(seed,family='radial',variant='sun',version=3){const program=makeProgram(seed,{family});program.variant=variant;return {id:`density-${seed}`,jobId:`density-job-${seed}`,kind:'generated',seed,program,face,facialFeatures:syntheticFacialFeatures({mouthOpen:.07,eyeTilt:4}),compilerVersion:version};}
const contains=(box,x,y,r)=>x-r>=box.minX-1e-8&&x+r<=box.maxX+1e-8&&y-r>=box.minY-1e-8&&y+r<=box.maxY+1e-8;

test('all 36 v3 motion envelopes include independently delayed permission clocks and maximum world pull',()=>{
 let sequence=0;
 for(const family of FAMILIES)for(const variant of family.variants){
  const input=artifact(101+sequence++,family.id,variant),env=measureMountEnvelope(input),work=createGeneratedWork(input.program,input);
  for(const rotation of [0,Math.PI/2])for(let index=0;index<48;index++){
   work.update({time:index*.937+3.73,signals:{motionTime:index*.391+83.191,pullX:index%2?.32:-.32,pullY:index%3?.32:-.32,coupling:1,phase:index*1.11}});
   const mount={x:.19,y:-.03,scale:.29,rotation},box=mountingBox(mount,env),c=Math.cos(rotation),s=Math.sin(rotation);
   for(const node of work.geometry().nodes){const x=mount.x+(node.x*c-node.y*s)*mount.scale,y=mount.y+(node.x*s+node.y*c)*mount.scale,r=node.r*mount.scale*(node.shape==='square'?Math.SQRT2:1);
    assert.ok(contains(box,x,y,r),`${family.id}/${variant} node ${node.id} escaped delayed clock bounds`);
   }
  }
 }
});

test('explicit historical compiler 2 and new compiler 3 get separate cached measurements',()=>{
 const original=artifact(812,'chain','spine',2),modern={...original,compilerVersion:3};
 const oldBounds=measureMountEnvelope(original),newBounds=measureMountEnvelope(modern);
 assert.equal(measureMountEnvelope(structuredClone(original)),oldBounds);
 assert.equal(measureMountEnvelope(structuredClone(modern)),newBounds);
 assert.notEqual(oldBounds,newBounds);
 assert.ok(Object.isFrozen(oldBounds)&&Object.isFrozen(newBounds));
 for(const input of [original,modern]){const work=createGeneratedWork(input.program,input);work.update({time:19,signals:{motionTime:100.4,pullX:.32,pullY:-.32,coupling:1,phase:3}});const box=mountingBox({x:0,y:0,scale:1,rotation:Math.PI/2},measureMountEnvelope(input));for(const n of work.geometry().nodes)assert.ok(contains(box,-n.y,n.x,n.r*(n.shape==='square'?Math.SQRT2:1)));}
});

test('quarter-turn mounting swaps real axes and no graph/state metadata leaks into the snapshot',()=>{
 const bounds={minX:-.8,maxX:.6,minY:-.2,maxY:.3},item={x:0,y:0,scale:1,rotation:Math.PI/2};
 const rotated=mountingBox(item,bounds,0);
 assert.ok(Math.abs(rotated.minX+.3)<1e-12&&Math.abs(rotated.maxX-.2)<1e-12);
 assert.ok(Math.abs(rotated.minY+.8)<1e-12&&Math.abs(rotated.maxY-.6)<1e-12);
 const world=new World();world.addArtifact(artifact(1));const snapshot=world.snapshot();
 assert.equal(JSON.stringify(snapshot).includes('mountEnvelope'),false);
 assert.deepEqual(new World(snapshot).snapshot(),snapshot);
});

test('full v3 scenes pack motion envelopes without moving old mounts or shrinking ordinary small specimens',()=>{
 for(const seed of [91,932,80021]){
  const world=new World();
  for(let i=0;i<18;i++){
   const family=FAMILIES[i%12],before=world.active.map(({id,x,y,scale,rotation})=>({id,x,y,scale,rotation}));
   world.addArtifact(artifact(seed+i*73,family.id,family.variants[i%3]));for(let n=0;n<31;n++)world.step(.1);
   for(const old of before){const now=world.get(old.id);for(const key of ['x','y','scale','rotation'])assert.equal(now[key],old[key]);}
   if(i<12)assert.ok(world.active.every(item=>item.scale>=.17));
  }
  const boxes=new Map(world.active.map(item=>[item.id,mountingBox(item,measureMountEnvelope(item))]));
  for(let i=0;i<world.active.length;i++)for(const other of world.active.slice(i+1))assert.ok(mountingGap(boxes.get(world.active[i].id),boxes.get(other.id))>=-1e-8,`${seed}: ${world.active[i].id}/${other.id}`);
 }
});


test('v3 explicit relations, independent clearance and future admission survive a world restore',()=>{
 const world=new World();const first=world.addArtifact(artifact(21,'ring','necklace'));
 for(let n=0;n<31;n++)world.step(.1);
 const independent=world.addArtifact(artifact(22,'chain','spine'),{mode:'independent',targets:[]});
 for(let n=0;n<31;n++)world.step(.1);
 const third=world.addArtifact(artifact(23,'gear','planetary'),{mode:'cluster',targets:[first.id]});
 const ib=mountingBox(independent,measureMountEnvelope(independent));
 for(const other of [first,third])assert.ok(mountingGap(ib,mountingBox(other,measureMountEnvelope(other)))>=.105-1e-8);
 assert.deepEqual(third.arrangement.targets,[first.id]);
 assert.equal(world.connections.some(edge=>edge.a===independent.id||edge.b===independent.id),false);
 const restored=new World(world.snapshot()),incoming=artifact(24,'rack','opposed');
 assert.deepEqual(restored.addArtifact(incoming),world.addArtifact(incoming));
 assert.deepEqual(restored.snapshot(),world.snapshot());
});
