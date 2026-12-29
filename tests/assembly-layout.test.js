import test from 'node:test';
import assert from 'node:assert/strict';
import { assemblyRole, placeAssembly } from '../src/assembly-layout.js';
import { World, WORLD_LIMITS, MAX_RESIDENTS } from '../src/world.js';
import { makeProgram } from '../src/generation/index.js';
import { measureMountEnvelope, mountingBox, mountingGap } from '../src/mount-envelope.js';
const mount = (id, x, y, scale = .33, mode = 'cluster') => ({ id, x, y, scale, phase: 'active',
  arrangement: { mode, targets: [] } });
const gap = (a, b) => Math.hypot(a.x-b.x, a.y-b.y)-a.scale-b.scale;
const step = (world, seconds=3) => { for(let n=0;n<seconds*10;n++)world.step(.1); };
const artifact = seed => ({ id:`artifact-${seed}`,jobId:`job-${seed}`,seed,program:makeProgram(seed),face:[],inherited:[] });

test('roles derive from existing persisted fields, with independent and bridge overriding size', () => {
  assert.equal(assemblyRole(mount('a',0,0,.33)),'anchor');
  assert.equal(assemblyRole(mount('a',0,0,.2)),'cluster');
  assert.equal(assemblyRole(mount('a',0,0,.33,'bridge')),'bridge');
  assert.equal(assemblyRole(mount('a',0,0,.33,'independent')),'independent');
  assert.equal(assemblyRole({scale:.33}),'anchor');
});

test('first cluster establishes a visible anchor without overriding a first independent choice', () => {
  const anchor=placeAssembly({seed:10,proposal:{mode:'cluster',targets:[]}});
  const independent=placeAssembly({seed:10,proposal:{mode:'independent',targets:[]}});
  assert.ok(anchor.scale>=.30&&anchor.scale<=.35);
  assert.ok(independent.scale>=.2&&independent.scale<=.24);
  assert.ok(anchor.scale/independent.scale>1.4);
  assert.notEqual(anchor.x,independent.x);
});

test('changing a selected target changes the actual installed position on that target axis', () => {
  const items=[mount('left',-.75,0),mount('right',.75,0)], original=structuredClone(items);
  const place=id=>placeAssembly({items,seed:42,sequence:3,proposal:{mode:'cluster',targets:[id]}});
  const left=place('left'),right=place('right');
  assert.equal(left.y,items[0].y);assert.equal(right.y,items[1].y);
  assert.ok(left.x<0&&right.x>0);
  assert.ok(right.x-left.x>.35);
  assert.ok(Math.abs(gap(left,items[0])-.044)<1e-8);
  assert.ok(Math.abs(gap(right,items[1])-.044)<1e-8);
  assert.deepEqual(items,original);
});

test('bridge occupies the interval between distant targets at a distinct intermediate scale', () => {
  const items=[mount('left',-.75,0),mount('right',.75,0)];
  const bridge=placeAssembly({items,seed:42,sequence:3,proposal:{mode:'bridge',targets:['left','right']}});
  const cluster=placeAssembly({items,seed:42,sequence:3,proposal:{mode:'cluster',targets:['left']}});
  assert.ok(Math.abs(bridge.x)<.02&&Math.abs(bridge.y)<.02);
  assert.ok(bridge.scale>=.24&&bridge.scale<=.28);
  assert.ok(bridge.scale>cluster.scale+.03);
  assert.ok(items.every(item=>gap(bridge,item)>0));
});

test('a close target pair gets a visible offset bridge instead of a coincident mounting', () => {
  const items=[mount('left',-.25,0,.19),mount('right',.25,0,.19)];
  const bridge=placeAssembly({items,seed:12,sequence:3,proposal:{mode:'bridge',targets:['left','right']}});
  assert.ok(Math.abs(bridge.x)<.02);
  assert.ok(Math.abs(bridge.y)>.30);
  assert.ok(items.every(item=>gap(bridge,item)>=0));
});

test('independent choice retains a clear gap, including when a subsequent cluster is mounted', () => {
  const items=[mount('anchor',-.4,.025),mount('child',.15,.025,.19)];
  const independent=placeAssembly({items,seed:19,sequence:3,proposal:{mode:'independent',targets:[]}});
  assert.ok(items.every(item=>gap(independent,item)>=.105-1e-8));
  items.push({...independent,id:'alone',phase:'active',arrangement:{mode:'independent',targets:[]}});
  const child=placeAssembly({items,seed:92,sequence:4,proposal:{mode:'cluster',targets:['child']}});
  assert.ok(gap(child,items[2])>=.105-1e-8);
});

test('six legacy small mounts can receive a new anchor without resizing or relocating any old work', () => {
  const items=Array.from({length:6},(_,i)=>mount(`w${i}`, -.8+(i%3)*.55,-.35+Math.floor(i/3)*.7,.17));
  const original=structuredClone(items);
  const added=placeAssembly({items,seed:83,sequence:7,proposal:{mode:'cluster',targets:[]}});
  assert.equal(added.scale,.33);
  assert.deepEqual(items,original);
  const withAnchor=[...items,{...added,id:'new',phase:'active',arrangement:{mode:'cluster',targets:[]}}];
  const next=placeAssembly({items:withAnchor,seed:83,sequence:8,proposal:{mode:'cluster',targets:[]}});
  assert.ok(next.scale>=.295,'a second anchor may now establish a separate dense region');
  const withTwo=[...withAnchor,{...next,id:'second',phase:'active',arrangement:{mode:'cluster',targets:[]}}];
  assert.ok(placeAssembly({items:withTwo,seed:83,sequence:9,proposal:{mode:'cluster',targets:[]}}).scale<=.23);
});

test('fixed-axis composition remains deterministic and bounded at 18 pieces across seeds and modes', () => {
  for(const seed of[1,932,80021])for(const mode of['cluster','bridge','independent']){
    const world=new World();
    for(let i=0;i<MAX_RESIDENTS;i++){
      const before=world.active.map(({id,x,y,scale,rotation})=>({id,x,y,scale,rotation}));
      world.add('orbit',{seed:seed+i*73,arrangement:{mode,targets:[]}});step(world);
      for(const saved of before){const value=world.get(saved.id);assert.deepEqual({id:value.id,x:value.x,y:value.y,scale:value.scale,rotation:value.rotation},saved);}
      for(const item of world.active){
        assert.ok(Math.abs(item.x)+item.scale<=WORLD_LIMITS.x+1e-9);
        assert.ok(Math.abs(item.y)+item.scale<=WORLD_LIMITS.y+1e-9);
        assert.ok(item.scale>=.12&&item.scale<=.35);
        assert.ok([0,Math.PI/2].includes(item.rotation));
      }
    }
    assert.equal(world.active.length,18);
    assert.ok(world.active.filter(item=>assemblyRole(item)==='anchor').length<=2);
    assert.deepEqual(new World(world.snapshot()).snapshot(),world.snapshot());
    assert.ok(JSON.stringify(world.snapshot()).length<100000);
  }
});

test('generated mode/targets, mounting and permit clocks survive restoration and identical future admission', () => {
  const world=new World();
  const anchor=world.addArtifact(artifact(7));
  const child=world.addArtifact(artifact(8),{mode:'cluster',targets:[anchor.id]});
  const alone=world.addArtifact(artifact(9),{mode:'independent',targets:[]});
  const bridge=world.addArtifact(artifact(10),{mode:'bridge',targets:[anchor.id,child.id]});
  step(world,5);
  assert.equal(assemblyRole(anchor),'anchor');assert.equal(assemblyRole(bridge),'bridge');
  assert.ok(!world.connections.some(edge=>edge.a===alone.id||edge.b===alone.id));
  const copy=new World(world.snapshot());
  step(world,4);step(copy,4);
  assert.deepEqual(copy.snapshot(),world.snapshot());
  const proposal={mode:'cluster',targets:[]};
  assert.deepEqual(copy.addArtifact(artifact(11),proposal),world.addArtifact(artifact(11),proposal));
  assert.deepEqual(copy.snapshot(),world.snapshot());
});

test('default admissions establish exactly two dense regions, with a real link between the anchors', () => {
  for (const seed of [1,932,80021]) {
    const world=new World();
    for(let i=0;i<12;i++) {
      const before=world.active.map(({id,x,y,scale,rotation})=>({id,x,y,scale,rotation}));
      world.addArtifact(artifact(seed+i*73));step(world);
      before.forEach(saved=>{const item=world.get(saved.id);assert.deepEqual({id:item.id,x:item.x,y:item.y,scale:item.scale,rotation:item.rotation},saved);});
      assert.ok(world.active.every(item=>item.scale>=.17),'ordinary density does not shrink existing or new specimens');
    }
    const anchors=world.active.filter(item=>assemblyRole(item)==='anchor');
    assert.equal(anchors.length,2);
    assert.ok(Math.hypot(anchors[0].x-anchors[1].x,anchors[0].y-anchors[1].y)>.8);
    assert.equal(anchors[1].id,'w007');
    assert.equal(anchors[1].arrangement.targets.length,1);
    assert.ok(world.connections.some(edge=>[edge.a,edge.b].includes(anchors[1].id)));
    const nearestRoot=item=>anchors.reduce((a,b)=>Math.hypot(item.x-a.x,item.y-a.y)<Math.hypot(item.x-b.x,item.y-b.y)?a:b);
    const groups=anchors.map(anchor=>world.active.filter(item=>nearestRoot(item).id===anchor.id));
    assert.ok(groups.every(group=>group.length>=4),'both regions contain a group, not an isolated oversized icon');
    for(const item of world.active.filter(item=>Number(item.id.slice(1))>7)) {
      assert.equal(item.arrangement.targets.length,1);
      assert.equal(nearestRoot(world.get(item.arrangement.targets[0])).id,nearestRoot(item).id);
    }
  }
});

test('a promised small targeted admission never turns into a second anchor and auto bridges join two regions',()=>{
  const world=new World();for(let i=0;i<6;i++){world.addArtifact(artifact(i+1));step(world);}
  const target=world.active.find(item=>world.connections.filter(edge=>edge.a===item.id||edge.b===item.id).length<3);
  const explicit=world.addArtifact(artifact(40),{mode:'cluster',targets:[target.id]});step(world);
  assert.ok(explicit.scale<=.225);assert.deepEqual(explicit.arrangement.targets,[target.id]);
  const second=world.addArtifact(artifact(41));step(world);assert.equal(assemblyRole(second),'anchor');
  const bridge=world.addArtifact(artifact(42),{mode:'bridge',targets:[]});step(world);
  const anchors=world.active.filter(item=>assemblyRole(item)==='anchor');
  const root=item=>anchors.reduce((a,b)=>Math.hypot(item.x-a.x,item.y-a.y)<Math.hypot(item.x-b.x,item.y-b.y)?a:b);
  assert.equal(bridge.arrangement.targets.length,2);
  assert.notEqual(...bridge.arrangement.targets.map(id=>root(world.get(id)).id));
  assert.equal(world.connections.filter(edge=>edge.a===bridge.id||edge.b===bridge.id).length,2);
});

test('the targets chosen for installation are the exact persisted connection targets',()=>{
  const world=new World();
  for(let i=1;i<=10;i++) {
    const proposal={mode:i===10?'bridge':'cluster',targets:[]};
    const expected=placeAssembly({items:world.items,connections:world.connections,proposal,seed:i,sequence:i,limits:WORLD_LIMITS});
    const item=world.addArtifact(artifact(i),proposal);
    assert.deepEqual(item.arrangement.targets,expected.targets);
    if(expected.targets.length)assert.deepEqual(world.connections.filter(edge=>edge.a===item.id||edge.b===item.id)
      .map(edge=>edge.a===item.id?edge.b:edge.a).sort(),[...expected.targets].sort());
    step(world);
  }
  const snapshot=world.snapshot(),restored=new World(snapshot);
  assert.deepEqual(restored.snapshot(),snapshot);
  assert.equal(JSON.stringify(snapshot).includes('mountTargets'),false,'existing arrangement schema records the decision');
  assert.deepEqual(restored.addArtifact(artifact(11)),world.addArtifact(artifact(11)));
});

test('dissolving mechanisms keep their mounting space during new admission',()=>{
  const items=[mount('w001',-.4,.025,.33),mount('w002',.2,.025,.2)];
  items[0].phase='dissolving';
  const next=placeAssembly({items,seed:18,sequence:3,proposal:{mode:'cluster',targets:['w002']}});
  assert.ok(items.every(item=>gap(next,item)>=.02-1e-8));
  const onlyFading=placeAssembly({items:[items[0]],seed:18,sequence:3});
  assert.ok(gap(onlyFading,items[0])>=.02-1e-8,'the first-placement shortcut cannot reuse a fading mount');
});

test('eighteen default works use small incoming infill only when needed, without mechanical-envelope overlap',()=>{
  for(const seed of [1,932,80021]) {
    const world=new World();
    for(let i=0;i<18;i++){world.addArtifact(artifact(seed+i*73));step(world);}
    assert.ok(world.active.slice(0,12).every(item=>item.scale>=.17));
    assert.ok(world.active.every(item=>item.scale>=.12));
    for(let i=0;i<world.active.length;i++)for(const other of world.active.slice(i+1)){
      const item=world.active[i];
      assert.ok(mountingGap(mountingBox(item,measureMountEnvelope(item)),mountingBox(other,measureMountEnvelope(other)))>=-1e-8,
        `${item.id}/${other.id} mechanical envelopes overlap`);
    }
    // Arbitrarily exhausted legacy packing must still return a bounded mount.
    const crowded=world.active.map(item=>({...item,scale:.35}));
    const fallback=placeAssembly({items:crowded,seed:seed+1,sequence:19});
    assert.ok(Number.isFinite(fallback.x)&&Number.isFinite(fallback.y));
    assert.ok(Math.abs(fallback.x)+fallback.scale<=WORLD_LIMITS.x);
    assert.ok(Math.abs(fallback.y)+fallback.scale<=WORLD_LIMITS.y);
  }
});
