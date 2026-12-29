import test from 'node:test';
import assert from 'node:assert/strict';
import { assemblyRoute, mechanismClock } from '../src/assembly-route.js';
import { routePoint, drawGeometry } from '../src/drawing.js';
import { World } from '../src/world.js';
import { compileProgram, makeProgram } from '../src/generation/index.js';

test('moving ports retain the mounting axis, orthogonal path and exact packet destination',()=>{
  for(const [a,b,axis]of [[{x:0,y:0},{x:1,y:.2},'x'],[{x:0,y:0},{x:.1,y:1},'y']]){
    for(const [start,end]of [[{x:10,y:20},{x:30,y:80}],[{x:40,y:70},{x:-20,y:25}]]){
      const route=assemblyRoute(start,end,a,b);
      assert.deepEqual(route[0],start);assert.deepEqual(route.at(-1),end);
      assert.equal(route[1][axis],route[2][axis]);
      for(let i=1;i<route.length;i++)assert.ok(route[i].x===route[i-1].x||route[i].y===route[i-1].y);
      assert.deepEqual(routePoint(route,0),start);assert.deepEqual(routePoint(route,1),end);
    }
  }
});

const drawingCommands=(frame,time,seed)=>{
  const commands=[];
  const ctx=new Proxy({}, {get:(_target,key)=>(...args)=>commands.push([key,...args]),set:(_target,key,value)=>{commands.push([key,value]);return true;}});
  drawGeometry(ctx,frame,{x:300,y:300,size:160,time,seed});return commands;
};
test('host bearing and carriage marks wait on the same persisted permit clock',()=>{
  const world=new World(),works=[];
  for(let i=0;i<2;i++){
    const art=compileProgram(makeProgram(29+i,{family:'radial'}),{seed:29+i});
    const item=world.addArtifact({id:`clock-${i}`,jobId:`round-${i}`,version:1,program:art.program,seed:art.seed,provenance:{type:'rehearsal'}});
    world.setPorts(item.id,art.create().geometry().ports);works.push({item,art});
  }
  for(let i=0;i<36;i++)world.step(.1);
  let observed=false;
  for(let i=0;i<200&&!observed;i++){
    const waiting=works.find(({item})=>!world.permitState(item.id).running);
    if(waiting){
      const {item,art}=waiting,clock=mechanismClock(world,item),frame=art.create().geometry();
      const before=drawingCommands(frame,clock,art.seed);world.step(.02);
      if(mechanismClock(world,item)===clock){
        assert.deepEqual(drawingCommands(frame,mechanismClock(world,item),art.seed),before);
        assert.equal(mechanismClock(new World(world.snapshot()),item),clock);observed=true;
      }
    }else world.step(.02);
  }
  assert.ok(observed,'a connected mechanism has a genuine held interval');
});
