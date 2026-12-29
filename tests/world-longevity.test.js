import test from 'node:test';
import assert from 'node:assert/strict';
import {World,MAX_RESIDENTS,MAX_ARCHIVED,MAX_CONNECTIONS,MAX_DRIFT_SPEED} from '../src/world.js';
import {ExhibitionSession} from '../src/runtime/exhibition-session.js';
import {createGeneratedWork,makeProgram,FAMILIES} from '../src/generation/index.js';
import {validateGeometry} from '../src/contract.js';

const flush=async()=>{for(let n=0;n<12;n++)await Promise.resolve();};

test('eight logical hours and 480 admissions keep population, runtime caches and snapshots bounded',async t=>{
  // This is an accelerated logical soak, not an eight-hour browser/thermal test.
  // Physics advances at 10Hz for every second. Real trusted geometry is sampled
  // at 10Hz through each admission/fade, then every five logical seconds.
  const liveRunners=new Set(),errors=[],counts={created:0,disposed:0,ack:0,snapshots:0};
  const peaks={active:0,items:0,runners:0,frames:0,clocks:0,motionClocks:0,connections:0,fragments:0,bytes:0};
  let clock=0;
  const session=new ExhibitionSession({clientId:'eight-hour-logical-test',isLeader:()=>true,now:()=>clock,
    onError:error=>errors.push(error.message),api:async(path)=>{
      if(path==='/api/world/snapshot')counts.snapshots++;
      if(path==='/api/world/ack')counts.ack++;
      return {ok:true};
    },runnerFactory:options=>{
      const work=createGeneratedWork(options.program,options);
      const runner={work,geometry:work.geometry(),initialized:true,failed:false,onError:options.onError,
        setPaused(){},step(input){work.update(input);this.geometry=work.geometry();return this.geometry;},
        evaluateOnce(input){return this.step(input);},
        dispose(){if(this.disposed)return;this.disposed=true;liveRunners.delete(this);counts.disposed++;}};
      runner.ready=Promise.resolve(runner);liveRunners.add(runner);counts.created++;return runner;
    }});
  t.after(()=>session.dispose());
  let state={world:null,worldEpoch:1,worldPaused:false,running:true,pendingAdmission:null};
  session.updateState(state);
  const variants=new Set();
  function inspect(){
    const world=session.world,snapshot=world.snapshot();
    const current={active:world.active.length,items:world.items.length,runners:session.runners.size,
      frames:session.frames.size,clocks:session._geometryClocks.size,motionClocks:world._motionClocks.size,
      connections:world.connections.length,fragments:world.fragments.length,bytes:JSON.stringify(snapshot).length};
    for(const key of Object.keys(peaks))peaks[key]=Math.max(peaks[key],current[key]);
    assert.ok(current.active<=MAX_RESIDENTS+1);
    assert.ok(current.items<=MAX_ARCHIVED+MAX_RESIDENTS+1);
    assert.equal(current.runners,current.active);assert.equal(current.frames,current.active);
    assert.equal(liveRunners.size,current.runners);
    assert.ok(current.clocks<=current.active);assert.ok(current.motionClocks<=current.active);
    assert.ok(current.connections<=MAX_CONNECTIONS);assert.ok(current.fragments<=48);
    assert.ok(current.bytes<350000);assert.ok(session._completedTokens.size<=256);
    for(const item of world.active){
      assert.ok([item.x,item.y,item.vx,item.vy,...Object.values(world.signals(item.id))].every(Number.isFinite));
      assert.ok(Math.hypot(item.vx,item.vy)<=MAX_DRIFT_SPEED+1e-12);
      validateGeometry(session.frames.get(item.id));
    }
    for(const pulse of world.permitPulses){
      assert.ok(world.connections.some(edge=>edge.id===pulse.edgeId));
      assert.ok(Number.isFinite(pulse.receivedAt)&&pulse.progress>=0&&pulse.progress<=1);
    }
    return snapshot;
  }
  for(let minute=0;minute<480;minute++){
    const seed=minute+1,program=makeProgram(seed);
    variants.add(`${program.family}/${program.variant}`);
    const artifact={id:`soak-${minute}`,jobId:`round-${minute}`,seed,program,face:[],inherited:[],provenance:'rehearsal'};
    const token=`receipt-${minute}`;
    state={...state,pendingAdmission:{token,artifact,arrangement:{mode:minute%19===0?'independent':'cluster',targets:[]}}};
    session.updateState(state);await flush();
    const item=session.world.getByArtifact(artifact.id);
    assert.ok(item);session.markDrawn([item.id]);await flush();
    state={...state,pendingAdmission:null,lastAdmission:{token,artifactId:artifact.id,worldId:item.id}};
    session.updateState(state);
    inspect();
    for(let step=0;step<600;step++){
      clock+=100;
      if(step<65)session.tick(.1);
      else {session.world.step(.1);if(step%50===0)session.tick(0);}
      if(step%50===0)await flush();
    }
    session.tick(0);await flush();inspect();
    if(minute%60===59){
      // Reconnect at each hour and ensure the full saved mechanical clock,
      // permission schedule and all programs survive a real restoration.
      const snapshot=session.world.snapshot();
      assert.deepEqual(new World(snapshot).snapshot(),snapshot);
      state={...state,world:snapshot};session.requireResync();session.updateState(state);await flush();
      assert.deepEqual(session.world.snapshot(),snapshot);inspect();
    }
  }
  assert.ok(Math.abs(session.world.time-8*60*60)<1e-6);
  assert.equal(counts.ack,480);assert.equal(counts.created,480);
  assert.equal(variants.size,FAMILIES.flatMap(f=>f.variants).length);assert.equal(session.world.active.length,18);
  assert.equal(session.world.items.filter(item=>item.phase==='archived').length,80);
  assert.deepEqual(errors,[]);session.dispose();
  assert.equal(liveRunners.size,0);assert.equal(counts.disposed,counts.created);
  assert.equal(session.runners.size,0);assert.equal(session.frames.size,0);assert.equal(session._geometryClocks.size,0);
  t.diagnostic(JSON.stringify({logicalSeconds:session.world.time,admissions:480,variants:variants.size,counts,peaks}));
});

test('all mechanical variants stay finite with stable identities and visible motion after eight logical hours',()=>{
  for(const [familyIndex,family]of FAMILIES.entries())for(const [variantIndex,variant]of family.variants.entries()){
    const program={...makeProgram(familyIndex+1,{family:family.id}),variant};
    const work=createGeneratedWork(program,{seed:familyIndex*3+variantIndex+1});
    const initial=work.geometry(),ids=initial.nodes.map(node=>node.id),ports=initial.ports;
    let before,moved=false;
    for(let sample=0;sample<160;sample++){
      const time=28800+sample/20;
      work.update({time,dt:.05,signals:{motionTime:14400+sample/40,permitGate:1,pullX:.3,pullY:-.2,coupling:.6,phase:time}});
      const geometry=validateGeometry(work.geometry());
      assert.deepEqual(geometry.nodes.map(node=>node.id),ids);assert.deepEqual(geometry.ports,ports);
      if(!before)before=geometry.nodes;
      moved||=geometry.nodes.some((node,index)=>Math.hypot(node.x-before[index].x,node.y-before[index].y)>.02);
    }
    assert.ok(moved,`${family.id}/${variant} still moves visibly at an eight-hour clock`);
  }
});
