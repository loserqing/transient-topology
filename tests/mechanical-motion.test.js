import test from 'node:test';
import assert from 'node:assert/strict';
import {GeometryWork,prepareGraph} from '../src/generation/work.js';
import {validateGeometry} from '../src/contract.js';

const TAU=Math.PI*2,period=2.4/(.7+.14*2);
const part=(id,x,y,motion,extra={})=>({id,x,y,r:.025,shape:'square',tone:1,rings:2,motion,axisX:0,axisY:0,phase:0,direction:1,...extra});
const graph=nodes=>({nodes,edges:[],surfaces:[],orbits:[],ports:[nodes[0].id]});
const make=nodes=>new GeometryWork(graph(nodes),{seed:71,tempo:.14});
const at=(work,time,signals)=>{work.update({time,signals});return work.geometry().nodes;};
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const almost=(a,b,epsilon=1e-9)=>assert.ok(Math.abs(a-b)<epsilon,`${a} != ${b}`);

test('shared-axis rotors preserve rigid distances and paired gears counter-rotate at one common speed',()=>{
  const work=make([part('a',.5,0,'rotor'),part('b',0,.4,'rotor'),part('c',.5,0,'rotor',{direction:-1})]);
  for(const time of [-10,0,.1,1,7,36000,1e8]){
    const [a,b,c]=at(work,time);almost(distance(a,b),Math.hypot(.5,.4));almost(a.x,c.x);almost(a.y,-c.y);
    almost(Math.hypot(a.x,a.y),.5);
  }
});

test('indexers have visible dwell and advance exactly one sixth-turn before locking',()=>{
  const work=make([part('a',.5,0,'index')]);
  let before=at(work,0)[0],held=0,moving=0;const stops=new Set();
  for(let step=1;step<1600;step++){
    const node=at(work,step*period/200)[0];
    if(distance(before,node)<1e-10){held++;const angle=((Math.atan2(node.y,node.x)%TAU)+TAU)%TAU;
      almost(angle/(TAU/6),Math.round(angle/(TAU/6)),1e-8);stops.add(Math.round(angle/(TAU/6))%6);
    }else moving++;
    before=node;
  }
  assert.ok(held>600&&moving>600);assert.equal(stops.size,6);
});

test('sliders and latches only travel along their configured guide and hold both endpoints',()=>{
  for(const [motion,amplitude]of [['slider',.12],['latch',.10]]){
    const work=make([part('a',.2,-.3,motion,{axisX:0,axisY:1})]);
    let lower=0,upper=0;
    for(let step=0;step<400;step++){
      const node=at(work,step*period/200)[0];almost(node.x,.2);
      assert.ok(node.y>=-.3-amplitude-1e-10&&node.y<=-.3+amplitude+1e-10);
      if(Math.abs(node.y-(-.3-amplitude))<1e-10)lower++;
      if(Math.abs(node.y-(-.3+amplitude))<1e-10)upper++;
    }
    assert.ok(lower>=50&&upper>=50,`${motion} must lock at both stations`);
  }
});

test('gates turn around a shared fixed hinge, hold their angle, and never stretch their linkage',()=>{
  const work=make([part('a',.2,-.4,'gate',{axisX:.2,axisY:.1}),part('b',.6,-.4,'gate',{axisX:.2,axisY:.1})]);
  let held=0,before;
  for(let step=0;step<500;step++){
    const [a,b]=at(work,step*.01);almost(distance(a,b),.4);almost(Math.hypot(a.x-.2,a.y-.1),.5);
    assert.ok(Math.abs(a.rotation)<=.23+1e-12);
    if(before&&distance(before,a)<1e-10)held++;
    before=a;
  }
  assert.ok(held>200);
});

test('conveyors use a closed four-stage return track with no wrap teleport or diagonal shortcut',()=>{
  const work=make([part('a',0,0,'conveyor',{axisX:1,axisY:0})]);
  let before=at(work,0)[0];const sides=new Set();
  for(let step=1;step<=3000;step++){
    const node=at(work,step*period/1000)[0];
    assert.ok(distance(before,node)<.012);
    assert.ok(Math.abs(node.x)<=.14+1e-10&&Math.abs(node.y)<=.045+1e-10);
    const horizontal=Math.abs(Math.abs(node.y)-.045)<1e-10,vertical=Math.abs(Math.abs(node.x)-.14)<1e-10;
    assert.ok(horizontal||vertical);if(horizontal)sides.add(node.y>0?'bottom':'top');if(vertical)sides.add(node.x>0?'right':'left');
    before=node;
  }
  assert.equal(sides.size,4);
});

test('all mechanical modes remain continuous, deterministic and bounded at large absolute clocks',()=>{
  const motions=['rotor','index','slider','gate','conveyor','latch'];
  const work=make(motions.map((motion,index)=>part(`n${index}`,.4,.2,motion)));
  for(const time of [-10,0,3.4,36000,1e8]){
    const baseline=structuredClone(at(work,time));validateGeometry(work.geometry());
    const nearby=at(work,time+1e-5);nearby.forEach((node,index)=>assert.ok(distance(node,baseline[index])<.001));
    at(work,time+9999);assert.deepEqual(at(work,time),baseline);
    const coupled=at(work,time,{pullX:1,pullY:-1,coupling:1,phase:.4});
    assert.ok(coupled.some((node,index)=>distance(node,baseline[index])>.04));
    assert.deepEqual(at(work,time),baseline);
  }
});

test('legacy motion names execute mechanical aliases and discard archived organic node-phase jitter',()=>{
  for(const [legacy,modern]of Object.entries({orbit:'rotor',hinge:'gate',wave:'slider',weave:'conveyor',drift:'latch',pulse:'index'})){
    const before=make([part('a',.3,.2,legacy,{phase:18.712})]),after=make([part('a',.3,.2,modern)]);
    for(const time of [0,1,19,1e8])assert.deepEqual(at(before,time),at(after,time));
  }
});

test('compilation keeps deliberate group phases and applies the shared visible contour mapping',()=>{
  const topology=graph([part('a',.3,.2,'index',{phase:.8}),part('b',-.3,.2,'index',{phase:.8})]);
  const face=Array.from({length:32},(_,i)=>({x:Math.cos(i*TAU/32)*.6,y:Math.sin(i*TAU/32)*.8}));
  const prepared=prepareGraph(topology,{seed:42,face,inherited:[],openness:1});
  assert.deepEqual(prepared.nodes.map(n=>n.phase),[.8,.8]);
  almost(prepared.nodes[0].x,.3+.75*.055);almost(prepared.nodes[0].y,.2);
  assert.equal(prepared.observation.observed,true);
});

test('permission holds one complete root mechanism including its anchored descendants while other axes remain autonomous',()=>{
  const work=make([part('a',.5,0,'rotor'),part('b',0,.4,'rotor'),
    part('c',.6,0,'gate',{axisX:.5,axisY:0,anchorId:'a'}),
    part('d',1.1,0,'rotor',{axisX:.8,axisY:0})]);
  const first=structuredClone(at(work,2,{motionTime:2,permitGate:0}));
  const held=at(work,3,{motionTime:2,permitGate:0});
  assert.deepEqual(held.slice(0,3),first.slice(0,3));
  assert.notDeepEqual(held[3],first[3]);
  const granted=at(work,3.4,{motionTime:2.4,permitGate:1});
  assert.notDeepEqual(granted[0],first[0]);
  almost(distance(granted[0],granted[1]),Math.hypot(.5,.4));
  almost(distance(granted[0],granted[2]),.1);
  const saved=work.exportState(), restored=make(work.graph.nodes).importState(saved);
  assert.deepEqual(restored.geometry(),work.geometry());
});

test('all thirty-six forms have a visibly moving controlled mechanism, including families with stationary central ports',async()=>{
  const {FAMILIES,createGeneratedWork}=await import('../src/generation/index.js');
  for(const family of FAMILIES)for(const variant of family.variants){
    const work=createGeneratedWork({version:1,family:family.id,variant,count:22,tempo:.14,operations:[]},{seed:49});
    const baseline=structuredClone(at(work,2,{motionTime:1,permitGate:0}));
    const held=at(work,3,{motionTime:1,permitGate:0});
    for(let index=0;index<held.length;index++)if(work.controlledIds.has(held[index].id))assert.deepEqual(held[index],baseline[index]);
    let excursion=0;
    for(let time=1.1;time<=4;time+=.1){
      at(work,2,{motionTime:time,permitGate:1}).forEach((node,index)=>{
        if(work.controlledIds.has(node.id))excursion=Math.max(excursion,distance(node,baseline[index]));
      });
    }
    assert.ok(excursion>.04,`${family.id}/${variant} controlled excursion ${excursion}`);
  }
});

test('nested branch rods stay attached to their moving parent after face mapping and external coupling',async()=>{
  const {compileProgram}=await import('../src/generation/index.js');
  for(const face of [[],Array.from({length:32},(_,i)=>({x:Math.cos(i*TAU/32)*.6,y:Math.sin(i*TAU/32)*.85}))]){
    const program={version:1,family:'gear',variant:'planetary',count:20,operations:[
      {op:'branch',at:1,count:1},{op:'branch',at:20,count:1},{op:'branch',at:21,count:1},
    ]};
    const work=compileProgram(program,{seed:49,face}).create();
    const baseline=work.graph.nodes;
    for(const index of [20,21,22]){
      const child=baseline[index],parent=baseline.find(node=>node.id===child.anchorId);
      assert.ok(parent);almost(child.axisX,parent.x);almost(child.axisY,parent.y);
    }
    for(const time of [0,.13,1,4,9,20,36000,1e8])for(const signals of [{},{pullX:1,pullY:-1,coupling:1,phase:2.4}]){
      const nodes=at(work,time,signals);validateGeometry(work.geometry());
      for(const index of [20,21,22]){
        const parentId=baseline[index].anchorId,parentIndex=baseline.findIndex(node=>node.id===parentId);
        almost(distance(nodes[index],nodes[parentIndex]),distance(baseline[index],baseline[parentIndex]));
      }
    }
  }
});

test('anchors reject missing parents and forward or cyclic dependencies',()=>{
  for(const nodes of [[part('a',.3,.2,'gate',{anchorId:'missing'})],
    [part('a',.3,.2,'gate',{anchorId:'b'}),part('b',.5,.3,'gate',{anchorId:'a'})]]){
    assert.throws(()=>make(nodes),/earlier node/);
  }
});

test('all 36 mounted forms keep world positions fixed while internal mechanisms and permits continue to run', async () => {
  const { World } = await import('../src/world.js');
  const { FAMILIES, createGeneratedWork } = await import('../src/generation/index.js');
  const { composeLayout } = await import('../src/composition.js');
  for (const family of FAMILIES) for (const variant of family.variants) {
    const world = new World(), program = { version: 1, family: family.id, variant, count: 22, tempo: .14, operations: [] };
    const options = { id: 'mounted-form', jobId: 'test-round', program, seed: 49, face: [], inherited: [] };
    const item = world.addArtifact(options), work = createGeneratedWork(program, options);
    world.setPorts(item.id, work.geometry().ports);
    const frame0 = structuredClone(work.geometry()), mounts = [item.x, item.y, item.rotation];
    let moved = false, layout;
    for (let sample = 0; sample < 180; sample++) {
      world.step(.1);
      work.update({ time: world.time, dt: .1, signals: world.signals(item.id) });
      const frame = work.geometry(), before = layout;
      moved ||= frame.nodes.some((node, index) => distance(node, frame0.nodes[index]) > .04);
      layout = composeLayout({ world, frames: new Map([[item.id, frame]]), width: 1920, height: 1080,
        previousState: before?.state, dt: .1 });
      assert.deepEqual([item.x, item.y, item.rotation], mounts);
      if (before) {
        almost(layout.state.centerX, before.state.centerX); almost(layout.state.centerY, before.state.centerY);
        assert.ok(layout.unit <= before.unit + 1e-9, 'same mounted participants cannot zoom in with a closed pose');
      }
      const bounds = layout.bounds;
      assert.ok(layout.cx + bounds.minX * layout.unit >= 1920 * .095 - 1e-8);
      assert.ok(layout.cx + bounds.maxX * layout.unit <= 1920 * .905 + 1e-8);
      assert.ok(layout.cy + bounds.minY * layout.unit >= 1080 * .095 - 1e-8);
      assert.ok(layout.cy + bounds.maxY * layout.unit <= 1080 * .905 + 1e-8);
    }
    assert.ok(moved, `${family.id}/${variant}: a stationary mount cannot freeze its mechanism`);
    assert.ok(world.permitState(item.id).motionTime > 17);
  }
});
