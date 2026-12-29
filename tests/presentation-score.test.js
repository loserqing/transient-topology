import test from 'node:test';
import assert from 'node:assert/strict';
import { presentationAt, presentationAdvance, workAdvance, SCORE_SECONDS } from '../src/presentation-score.js';
import { composeLayout } from '../src/composition.js';
import { World } from '../src/world.js';
import { createFrameProjection } from '../src/geometry-transforms.js';
import { makeProgram } from '../src/generation/index.js';
import { segmentInViewport } from '../src/field-composition.js';
import { createGeneratedWork } from '../src/generation/index.js';

function add(world, seed) {
  const program={version:1,family:'gear',variant:'planetary',count:20,tempo:.14,operations:[]};
  const artifact={id:`score-${seed}`,jobId:`score-job-${seed}`,seed,program,face:[],inherited:[]};
  const work=createGeneratedWork(program,artifact);
  const item=world.addArtifact({...artifact,portIds:work.geometry().ports});
  return {item,work};
}
const step=(world,seconds,dt=.05)=>{for(let left=seconds;left>1e-9;left-=dt)world.step(Math.min(left,dt));};

test('a cropped diagonal outside a corner cannot masquerade as a displayed work',()=>{
  assert.equal(segmentInViewport({x:-10,y:5},{x:5,y:-10},100,100),false);
  assert.equal(segmentInViewport({x:-10,y:10},{x:10,y:-10},100,100),true);
  assert.equal(segmentInViewport({x:-20,y:50},{x:120,y:50},100,100),true);
  assert.equal(segmentInViewport({x:-1,y:20},{x:-1,y:80},100,100),false);
  assert.equal(segmentInViewport({x:50,y:50},{x:50,y:50},100,100),true);
});

test('absolute presentation holds, gathers and fractures with finite bounded output',()=>{
  assert.equal(presentationAt(3).phase,'hold');
  assert.equal(presentationAt(16).phase,'friction');
  assert.equal(presentationAt(21.3).phase,'fracture');
  assert.equal(presentationAt(24).phase,'settle');
  assert.ok(presentationAdvance(2,3)<.03);
  assert.ok(presentationAdvance(21.1,21.5)>1.4);
  for(let t=0;t<8*3600;t+=13.91){const p=presentationAt(t);assert.ok(p.energy>=0&&p.energy<=1);assert.ok(Number.isFinite(p.motionRate));}
  assert.equal(presentationAt(SCORE_SECONDS+3).cycle,1);
});

test('every lane has a readable low gear while neighbouring lanes keep cruising',()=>{
  const ids=['w001','w002','w003','w004','w005'];
  const lowSeconds=ids.map(()=>0);
  for(let i=0;i<370;i++){
    const t=i/10;
    const rates=ids.map(id=>workAdvance(t,t+.1,id)*10);
    assert.ok(rates.filter(rate=>rate<.65).length<=1);
    rates.forEach((rate,n)=>{if(rate<.42)lowSeconds[n]+=.1;});
  }
  assert.ok(lowSeconds.every(seconds=>seconds>=2));
});

test('score integration is additive at all phase boundaries and never rewinds',()=>{
  for(const point of [0,10.99,11,20.99,21,21.7,26.7,37,3700]){
    const a=presentationAdvance(point,point+.099);
    const b=presentationAdvance(point,point+.04)+presentationAdvance(point+.04,point+.099);
    assert.ok(Math.abs(a-b)<1e-9);
    assert.ok(a>=0);
  }
  assert.equal(presentationAdvance(5,4),0);
  assert.equal(presentationAdvance(NaN,4),0);
});

test('C keeps an autonomous drive during the quiet phrase and lifecycles use wall time',()=>{
  const world=new World(undefined,{motionProfile:'scored'}),{item,work}=add(world,1);
  step(world,3);
  assert.equal(item.phase,'active');
  assert.ok(world.signals(item.id).assemblyTime>2.7);
  work.update({time:3,signals:world.signals(item.id)});
  assert.ok(work.geometry().nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
  world.retire(item.id);step(world,6.01);
  assert.equal(item.phase,'archived');
});

test('weighted real permits and assembly time restore without a jump or frame-rate drift',()=>{
  const original=new World(undefined,{motionProfile:'scored'});
  add(original,11);step(original,3);add(original,12);step(original,13);
  const snapshot=original.snapshot(),restored=new World(snapshot),differentRate=new World(snapshot);
  assert.equal(restored.motionProfile,'scored');
  assert.deepEqual(restored.snapshot(),snapshot);
  step(original,12,.025);step(restored,12,.05);step(differentRate,12,.1);
  for(const item of original.active){
    for(const other of [restored,differentRate]){
      assert.ok(Math.abs(original.signals(item.id).motionTime-other.signals(item.id).motionTime)<1e-7);
      assert.ok(Math.abs(original.signals(item.id).assemblyTime-other.signals(item.id).assemblyTime)<1e-7);
    }
  }
  const bad=structuredClone(snapshot);bad.mechanics.profile='unknown';
  assert.throws(()=>new World(bad),/profile/);
});

test('field uses actual IDs with extreme optical scales and never changes archived mounts',()=>{
  const world=new World();for(let n=1;n<=12;n++){add(world,n);step(world,3);}
  const before=world.snapshot();
  const a=composeLayout({world,width:1920,height:1080,framing:'field'});
  const b=composeLayout({world,width:1920,height:1080,framing:'field',previousState:a.state});
  assert.deepEqual(b,a);
  const sizes=[...a.mounts.values()].map(item=>item.scale);
  assert.ok(Math.max(...sizes)/Math.min(...sizes)>4,'a large partial mechanism and fine detail coexist');
  assert.equal(a.mounts.size,world.active.length);
  assert.deepEqual(world.snapshot(),before);
  step(world,1);
  const after=composeLayout({world,width:1920,height:1080,framing:'field',previousState:a.state});
  for(const item of world.active){const x=a.mounts.get(item.id),y=after.mounts.get(item.id);assert.deepEqual([x.x,x.y,x.scale,x.rotation],[y.x,y.y,y.scale,y.rotation]);}
});

test('field pause freezes its optical camera and finite resize keeps actual mount centres visible',()=>{
  const world=new World();add(world,2);step(world,3);
  const a=composeLayout({world,width:1280,height:720,framing:'field'});
  add(world,3);
  const paused=composeLayout({world,width:1280,height:720,framing:'field',previousState:a.state,dt:0});
  assert.equal(paused.unit,a.unit);
  for(const [width,height] of [[1280,720],[720,1080],[3440,1440]]){
    const layout=composeLayout({world,width,height,framing:'field',previousState:a.state,dt:0});
    for(const item of layout.mounts.values()){
      assert.ok(layout.cx+item.x*layout.unit>0&&layout.cx+item.x*layout.unit<width);
      assert.ok(layout.cy+item.y*layout.unit>0&&layout.cy+item.y*layout.unit<height);
    }
  }
});

test('most visible works move in a connected field across two full score cycles',()=>{
  for(const count of [3,6,12,18]){
    const world=new World(undefined,{motionProfile:'scored'}), residents=[];
    for(let n=1;n<=count;n++){
      const seed=n*37, program=makeProgram(seed);
      const artifact={id:'sample'+n,jobId:'job'+n,seed,face:[],program};
      const work=createGeneratedWork(program,artifact);
      const neighbor=residents.at(-1)?.item;
      const item=world.addArtifact({...artifact,portIds:work.geometry().ports},
        {mode:'cluster',targets:neighbor?[neighbor.id]:[]});
      residents.push({item,work});step(world,3,.1);
    }
    const layout=composeLayout({world,width:1920,height:1080,framing:'field'});
    const projection=createFrameProjection(layout);
    const visible=p=>p.x>0&&p.x<1920&&p.y>0&&p.y<1080;
    let previous=null, majority=0;
    for(let sample=0;sample<=148;sample++){
      step(world,.5,.1);
      const current=residents.map(({item,work})=>{
        work.update({time:world.time-item.bornAt,signals:world.signals(item.id)});
        return work.geometry().nodes.map(projection.forItem(item));
      });
      if(previous){
        let seen=0,moving=0;
        current.forEach((nodes,i)=>{
          const distances=nodes.flatMap((p,j)=>{
            const last=previous[i][j];
            return visible(p)&&visible(last)?[Math.hypot(p.x-last.x,p.y-last.y)]:[];
          });
          if(distances.length){seen++;if(Math.max(...distances)>=3)moving++;}
        });
        if(seen && 2*moving>=seen)majority++;
      }
      previous=current;
    }
    assert.ok(majority>=148*(count===3?.75:.92),count+' connected works, '+majority+'/148 samples');
  }
});

test('a C pair waits for its first delivery, then has overlapping strokes and a real dwell',()=>{
  const world=new World(undefined,{motionProfile:'scored'});
  const {item:a}=add(world,3),{item:b}=add(world,4);
  while(!world.permitPulses.length)world.step(.025);
  const running=()=>[a,b].map(item=>world.permitState(item.id).running);
  assert.deepEqual(running(),[false,false]);
  step(world,.8);assert.deepEqual(running(),[false,true]);
  step(world,1.8);assert.deepEqual(running(),[true,true]);
  step(world,1.2);assert.deepEqual(running(),[true,false]);
  const restored=new World(world.snapshot());
  assert.deepEqual(restored.permitState(a.id),world.permitState(a.id));
  assert.deepEqual(restored.permitState(b.id),world.permitState(b.id));
});
