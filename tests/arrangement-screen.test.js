import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/world.js';
import { compileProgram, makeProgram } from '../src/generation/index.js';
import { Coordinator } from '../server/coordinator.js';
import { canChooseIndependent, inArrangementMenu, screenArrangement } from '../server/arrangement-screen.js';

const artifact={id:'new-work',jobId:'new-round',seed:37,program:makeProgram(37,{family:'branch'}),face:[]};
const positions=[[-.75,-.3],[.62,-.3],[-.79,.38],[.66,.4]];
function sample(){
  const world=new World();
  for(const [index,[x,y]] of positions.entries())
    Object.assign(world.add('orbit',{portIds:index===0?[]:['p0']}),{x,y,scale:.16});
  const coordinator=Object.create(Coordinator.prototype);
  coordinator.world=world.snapshot();
  return coordinator;
}

test('留白筛选实际试放：宽窗边的接线被过滤，保留的接法真能绑定且不挪旧件',()=>{
  const c=sample(), before=structuredClone(c.world);
  const plan=screenArrangement(c.world,artifact,c.worldDigest());
  assert.equal(plan.reserve,true);
  assert.equal(inArrangementMenu({mode:'cluster',targets:['w001']},plan.menu),false,'未绑定的目标不能进候选');
  assert.equal(inArrangementMenu({mode:'bridge',targets:['w002','w004']},plan.menu),false,'这条真实跨接会侵入窗口');
  const chosen=plan.menu.find(choice=>choice.mode==='cluster'&&choice.targets[0]==='w003');
  assert.ok(chosen,'窗外仍有可用接法');
  const ports=compileProgram(artifact.program,{seed:artifact.seed}).create().geometry().ports;
  const dry=new World(c.world);
  const crossing=dry.addArtifact({...artifact,portIds:ports},{mode:'bridge',targets:['w002','w004']});
  assert.equal(dry.connections.filter(edge=>edge.a===crossing.id&&edge.aPort&&edge.bPort).length,2,'被拒的是可绑定方案，而非虚假目标');
  const actual=new World(c.world);
  const incoming=actual.addArtifact({...artifact,portIds:ports},chosen);
  assert.ok(actual.connections.some(edge=>edge.a===incoming.id&&edge.b==='w003'&&edge.aPort&&edge.bPort));
  assert.deepEqual(actual.snapshot().items.slice(0,4),before.items);
  assert.deepEqual(c.world,before);
});

test('只有一个安全候选时直接采用；无可绑定旧件时不生成隐式连接',async()=>{
  const c=sample();
  c.speak=()=>{throw Error('不应调用模型');};
  const review={after:{}},signal=new AbortController().signal;
  const choice=await c.prepareArrangement(artifact,review,signal,'model');
  assert.equal(choice.provenance,'system');
  assert.deepEqual(choice.targets,['w003']);
  for(const item of c.world.items)delete item.portIds;
  const disconnected=await c.prepareArrangement(artifact,review,signal,'model');
  assert.deepEqual([disconnected.mode,disconnected.targets,disconnected.provenance],['independent',[],'system']);
});

test('首件留口，次件实际绑定；已有独立作品保持独立',()=>{
  for(const legacy of [false,true]){
    const world=new World(), c=Object.create(Coordinator.prototype);
    const ports=compileProgram(artifact.program,{seed:artifact.seed}).create().geometry().ports;
    if(legacy)world.addArtifact({...artifact,id:'solo',jobId:'solo',portIds:ports},{mode:'independent',targets:[]});
    c.world=world.snapshot();
    const first=screenArrangement(c.world,artifact,c.worldDigest()).menu;
    assert.deepEqual(first.map(p=>[p.mode,p.targets]),[['cluster',[]]]);
    const anchor=world.addArtifact({...artifact,portIds:ports},first[0]);
    c.world=world.snapshot();
    const next={...artifact,id:'next',jobId:'next',portIds:ports};
    const menu=screenArrangement(c.world,next,c.worldDigest()).menu;
    assert.deepEqual(menu.map(p=>[p.mode,p.targets]),[['cluster',[anchor.id]]]);
    world.addArtifact(next,menu[0]);
    assert.equal(world.connections.length,1);
    assert.ok(world.connections[0].aPort && world.connections[0].bPort);
  }
});

test('在场独立名额随数量、换班和连续接入重新计算',()=>{
  const snapshot={items:[],connections:[{a:'w1',b:'w2'}]};
  const append=(mode='cluster')=>snapshot.items.push({id:'w'+snapshot.items.length,phase:'active',arrangement:{mode}});
  for(let i=0;i<4;i++)append();
  assert.equal(canChooseIndependent(snapshot),false);
  append();assert.equal(canChooseIndependent(snapshot),true);
  append('independent');
  for(let i=0;i<4;i++)append();
  assert.equal(canChooseIndependent(snapshot),false);
  append();assert.equal(canChooseIndependent(snapshot),true);
  snapshot.items.at(-1).arrangement.mode='independent';
  assert.equal(canChooseIndependent(snapshot),false);
  snapshot.connections=[];
  assert.equal(canChooseIndependent(snapshot),false);
});
