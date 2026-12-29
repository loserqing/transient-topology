import test from 'node:test';
import assert from 'node:assert/strict';
import { orbitLights, orbitRegion, fitOrbitToView, cropRect, demoField, follow, ROLE_IDS, mirrorFraming, steadyMirrorFraming, mirrorFaceVisible, mirrorReveal } from '../src/mirror/math.js';
import { normalizeDepth, packDepthInput } from '../public/mirror-runtime/depth-math.js';

test('camera crop preserves 4:3 proportions',()=>{
  assert.deepEqual(cropRect(1920,1080),{x:240,y:0,width:1440,height:1080});
  assert.equal(cropRect(480,640).height,360);
});
test('close framing preserves proportions and retains a real head in portrait and landscape views',()=>{
  for(const screenAspect of [9/16,3/4,1,16/9]){
    const view=mirrorFraming(screenAspect,4/3,{left:.18,right:.82,top:.10,bottom:1});
    assert.ok(Math.abs(view.scaleX/view.scaleY-screenAspect/(4/3))<1e-12);
    assert.ok(view.scaleX<1&&view.scaleY<1);
    assert.equal(mirrorFaceVisible(view,{x:.37,y:.13,w:.26,h:.38}),true);
    const displayedCentre=.5+(.5-view.x)/view.scaleX;
    assert.ok(Math.abs(displayedCentre-.4)<1e-12);
  }
  const view=mirrorFraming(9/16,4/3,{left:.18,right:.82,top:.1,bottom:1});
  assert.equal(mirrorFaceVisible(view,{x:.03,y:.2,w:.15,h:.3}),false);
  assert.equal(mirrorFaceVisible(view,{x:.35,y:.85,w:.3,h:.14}),false);
  for(const box of [null,{}, {x:NaN,y:.2,w:.2,h:.3},{x:.2,y:.2,w:0,h:.3}])assert.equal(mirrorFaceVisible(view,box),false);
  for(const face of [{x:.02,y:.05,w:.21,h:.4},{x:.76,y:.3,w:.23,h:.4},{x:.02,y:.02,w:.94,h:.96}]){
    const tracked=mirrorFraming(9/16,4/3,{left:0,right:1,top:0,bottom:1},face);
    assert.equal(mirrorFaceVisible(tracked,face),true);
    assert.ok(Math.abs(tracked.scaleX/tracked.scaleY-(9/16)/(4/3))<1e-12);
  }
});
test('steady mirror holds through landmark noise and reveal rotation, follows a real step, and handles resize',()=>{
  const face={x:.35,y:.2,w:.25,h:.34};
  const target=box=>mirrorFraming(9/16,4/3,null,box,true);
  const initial=target(face);
  let view=initial;
  for(let frame=0;frame<1800;frame++){
    const box={...face,x:face.x+.009*Math.sin(frame),y:face.y+.015*Math.cos(frame)};
    const next=mirrorFraming(9/16,4/3,null,box,mirrorReveal(frame/30,28));
    view=steadyMirrorFraming(view,next,1/30);
    assert.equal(view.x,initial.x);assert.equal(view.y,initial.y);
  }
  const moved={...face,x:.02}, next=target(moved);
  const first=steadyMirrorFraming(view,next,1/30);
  assert.ok(first.x>view.x && first.x<next.x);
  for(let frame=0;frame<90;frame++)view=steadyMirrorFraming(view,next,1/30);
  assert.ok(mirrorFaceVisible(view,moved));
  const landscape=mirrorFraming(16/9,4/3,null,moved,true);
  assert.deepEqual(steadyMirrorFraming(view,landscape,1/30),landscape);
});
test('six lights pass in front of and behind the body and follow its measured position',()=>{
  const body={x:.5,y:.5,z:.3,rx:.2,ry:.35},lights=orbitLights(body,0);
  assert.equal(lights.length,6);assert.equal(new Set(lights.map(light=>light.role)).size,6);
  assert.ok(lights.some(l=>l.z<body.z));assert.ok(lights.some(l=>l.z>body.z));
  const moved=orbitLights({...body,x:.60},0);
  for(let i=0;i<6;i++)assert.ok(Math.abs(moved[i].x-lights[i].x-.10)<1e-8);
  assert.ok(Math.max(...lights.map(l=>l.y))-Math.min(...lights.map(l=>l.y))>.35);
});
test('reveal directions hold, change on both axes and remain continuous at shot boundaries',()=>{
  const first=mirrorReveal(0,731);
  assert.deepEqual(mirrorReveal(7,731),first);
  assert.deepEqual(mirrorReveal(13.9,731),first);
  assert.notDeepEqual(mirrorReveal(0,732),first);
  const directions=Array.from({length:12},(_,i)=>mirrorReveal(i*21,731));
  assert.ok(directions.some(p=>p.nx<-.7)&&directions.some(p=>p.nx>.7));
  assert.ok(directions.some(p=>p.ny<-.7)&&directions.some(p=>p.ny>.7));
  for(const time of [0,14,21,35,42,36000,1e8]){
    const before=mirrorReveal(time-.001,731),after=mirrorReveal(time+.001,731);
    assert.ok(Math.hypot(before.nx-after.nx,before.ny-after.ny)<.002);
    assert.ok(Math.abs(before.cut-after.cut)<.001);
    assert.ok(Math.abs(Math.hypot(after.nx,after.ny)-1)<1e-12);
  }
});
test('all changing camera windows retain the real head and leave orbit paths in their visible region',()=>{
  for(const aspect of [9/16,3/4,1,16/9])for(const face of [
    {x:.37,y:.13,w:.26,h:.38},{x:.02,y:.05,w:.21,h:.4},
    {x:.76,y:.3,w:.23,h:.4},{x:.02,y:.02,w:.94,h:.96},
  ])for(let time=0;time<210;time+=7){
    const view=mirrorFraming(aspect,4/3,{left:.1,right:.9,top:.1,bottom:1},face,mirrorReveal(time,28));
    assert.equal(mirrorFaceVisible(view,face),true);
    const region=fitOrbitToView(orbitRegion({left:.1,right:.9,top:.1,bottom:1}),view);
    for(const light of orbitLights(region,time)){
      const x=.5+(light.x-view.x)/view.scaleX,y=.5+(light.y-view.y)/view.scaleY;
      assert.ok(x>=0&&x<=1&&y>=0&&y<=1);
    }
  }
});
test('with a measured face, one of the six lights sweeps across the mirrored cheeks above all relief',()=>{
  for(const face of [{x:.04,y:.18,w:.22,h:.36},{x:.64,y:.13,w:.30,h:.48}]){
    const xs=[];
    for(let t=0;t<100;t+=.25){
      const body=orbitRegion(), idle=orbitLights(body,t), lit=orbitLights(body,t,face);
      assert.deepEqual(lit.map(l=>l.role),ROLE_IDS);
      const light=lit.find(l=>l.role==='measure');
      assert.ok(light.z>.65+.025 && light.strength>=.9);
      const x=(light.x-(1-face.x-face.w))/face.w,y=(light.y-face.y)/face.h;
      assert.ok(x>.20&&x<.80&&y>.37&&y<.67);
      xs.push(x);
      assert.deepEqual(lit.filter(l=>l.role!=='measure'),idle.filter(l=>l.role!=='measure'));
    }
    assert.ok(Math.max(...xs)-Math.min(...xs)>.50);
  }
});
test('the same real mask rule adapts to a full body or a face close-up',()=>{
  const face=orbitRegion({left:.4,right:.6,top:.2,bottom:.5});
  const body=orbitRegion({left:.18,right:.82,top:.1,bottom:1});
  assert.ok(body.rx>face.rx);assert.ok(body.ry>face.ry);
  assert.equal(body.y,.55);assert.equal(face.x,.5);
  for(const invalid of [null,{}, {left:NaN,right:1,top:0,bottom:1}, {left:.8,right:.2,top:0,bottom:1}]){
    assert.deepEqual(orbitRegion(invalid),orbitRegion());
  }
});
test('wandering paths stay continuous when their random targets change',()=>{
  const body=orbitRegion();
  for(const rate of [.032,.047,.039,.045,.035,.052,.11])for(const cell of [1,2,3,4]){
    const t=cell/rate,a=orbitLights(body,t-.001),b=orbitLights(body,t+.001);
    for(let i=0;i<6;i++){
      assert.ok(Math.hypot(a[i].x-b[i].x,a[i].y-b[i].y,a[i].z-b[i].z)<.005);
      assert.ok(Math.abs(a[i].radius-b[i].radius)<.0001);
    }
  }
});
test('the six observers have distinguishable ten-second paths and visibly changing individual core sizes',()=>{
  const body={x:.5,y:.5,z:.3,rx:.2,ry:.35};
  const samples=Array.from({length:201},(_,i)=>orbitLights(body,i/20));
  assert.deepEqual(samples[0].map(light=>light.role),ROLE_IDS);
  for(let role=0;role<6;role++){
    const radii=samples.map(frame=>frame[role].radius);
    assert.ok(Math.max(...radii)/Math.min(...radii)>1.30,`${ROLE_IDS[role]} size excursion`);
    assert.ok(samples.every(frame=>frame[role].radius>=.006&&frame[role].radius<=.058));
    assert.ok(samples.every(frame=>frame[role].sizeScale===frame[role].radius/.018));
  }
  // Compare displacement after removing starting position. Different offsets
  // alone cannot pass this check; each role must actually trace a different path.
  for(let a=0;a<6;a++)for(let b=a+1;b<6;b++){
    const difference=Math.max(...samples.map(frame=>Math.hypot(
      (frame[a].x-samples[0][a].x-frame[b].x+samples[0][b].x)/body.rx,
      (frame[a].y-samples[0][a].y-frame[b].y+samples[0][b].y)/body.ry,
    )));
    assert.ok(difference>.20,`${ROLE_IDS[a]} and ${ROLE_IDS[b]} need different trajectories`);
  }
  const upper=samples.map(frame=>frame[1]),vertical=samples.map(frame=>frame[4]);
  assert.ok(upper.every(light=>light.y<body.y-body.ry*.45));
  assert.ok(Math.max(...vertical.map(l=>l.y))-Math.min(...vertical.map(l=>l.y))>.30);
  assert.ok(Math.max(...vertical.map(l=>l.x))-Math.min(...vertical.map(l=>l.x))<.05);
});
test('light hierarchy has large scale differences and independent bright and dim holds',()=>{
  const frames=Array.from({length:1201},(_,i)=>orbitLights(orbitRegion(),i/10));
  const scaleRatios=frames.map(frame=>Math.max(...frame.map(l=>l.radius))/Math.min(...frame.map(l=>l.radius)));
  // Perspective can briefly bring two nominal sizes closer, while the overall
  // six-light hierarchy must remain varied throughout the passage.
  assert.ok(scaleRatios.every(ratio=>ratio>2));
  assert.ok(scaleRatios.filter(ratio=>ratio>2.3).length>scaleRatios.length*.95);
  assert.ok(frames.some(frame=>Math.max(...frame.map(l=>l.radius))/Math.min(...frame.map(l=>l.radius))>5));
  assert.ok(frames.some(frame=>frame.some(l=>l.strength>.9)&&frame.some(l=>l.strength<.15)));
  for(let role=0;role<6;role++){
    const levels=frames.map(frame=>frame[role].strength);
    assert.ok(Math.max(...levels)/Math.min(...levels)>3);
  }
});
test('each light makes substantial front and rear depth passages with a visible perspective size change',()=>{
  const body=orbitRegion(),ranges=ROLE_IDS.map(()=>({front:[],rear:[]}));
  for(let time=0;time<180;time+=.1)orbitLights(body,time).forEach((light,i)=>{
    if(light.z>body.z+.25)ranges[i].front.push(light.radius);
    if(light.z<body.z-.25)ranges[i].rear.push(light.radius);
  });
  const mean=values=>values.reduce((sum,value)=>sum+value,0)/values.length;
  ranges.forEach((range,i)=>{
    assert.ok(range.front.length>100&&range.rear.length>100,ROLE_IDS[i]);
    assert.ok(mean(range.front)>mean(range.rear)*1.5,`${ROLE_IDS[i]} foreground must appear larger`);
  });
});
test('absolute clocks stay deterministic and continuous after pauses, reversals and long exhibition runtimes',()=>{
  const body=orbitRegion(),times=[0,.25,10,91,36000,1e8];
  const expected=times.map(time=>orbitLights(body,time));
  for(let index=times.length-1;index>=0;index--){
    const time=times[index];
    assert.deepEqual(orbitLights(body,time),expected[index]);
    const before=orbitLights(body,time-.001),after=orbitLights(body,time+.001);
    for(let role=0;role<6;role++){
      assert.ok(Math.hypot(after[role].x-before[role].x,after[role].y-before[role].y,after[role].z-before[role].z)<.005);
      assert.ok(Math.abs(after[role].radius-before[role].radius)<.0001);
    }
  }
  const ranges=ROLE_IDS.map(()=>({front:false,rear:false,slow:false,moving:false}));
  for(let time=0;time<180;time+=.2){
    const frame=orbitLights(body,time),next=orbitLights(body,time+.01);
    frame.forEach((light,i)=>{
      ranges[i].front ||= light.z>body.z+.15;
      ranges[i].rear ||= light.z<body.z-.15;
      const speed=Math.hypot(light.x-next[i].x,light.y-next[i].y)/.01;
      ranges[i].slow ||= speed<.005;
      ranges[i].moving ||= speed>.015;
    });
  }
  ranges.forEach((range,i)=>assert.ok(Object.values(range).every(Boolean),`${ROLE_IDS[i]} must cross depth and vary its pace`));
});
test('all six autonomous lights stay in view for ten minutes including edge-positioned visitors',()=>{
  for(const body of [orbitRegion(),orbitRegion({left:0,right:.6,top:0,bottom:1}),orbitRegion({left:.6,right:1,top:.6,bottom:1})]){
    for(let step=0;step<6000;step++)for(const light of orbitLights(body,step/10)){
      assert.ok(Number.isFinite(light.x+light.y+light.z));
      assert.ok(light.x>=.035&&light.x<=.965&&light.y>=.035&&light.y<=.965);
      assert.ok(light.x-light.radius>=0&&light.x+light.radius<=1&&light.y-light.radius>=0&&light.y+light.radius<=1);
      assert.ok(light.radius>=.006&&light.radius<=.058&&light.strength>=.055&&light.strength<=1.30);
    }
  }
});
test('depth worker normalization rejects invalid output and bounds flat/extreme fields',()=>{
  assert.throws(()=>normalizeDepth(new Float32Array([NaN,Infinity])));
  for(const values of [new Float32Array(200).fill(2),Float32Array.from({length:200},(_,i)=>i*100)]){
    const {depth}=normalizeDepth(values);assert.ok(depth.every(v=>Number.isFinite(v)&&v>=0&&v<=1));
  }
});
test('analytic bust has a substantial foreground and actual relief',()=>{
  const {depth,mask}=demoField();
  assert.ok(mask.filter(v=>v>.5).length>mask.length*.2);
  assert.ok(depth.reduce((a,b)=>Math.max(a,b),-Infinity)-depth.reduce((a,b)=>Math.min(a,b),Infinity)>.6);
});
test('smoothing stays time-based across different display frame rates',()=>{
  const once=follow(0,1,5,.1);let twice=follow(0,1,5,.05);twice=follow(twice,1,5,.05);
  assert.ok(Math.abs(once-twice)<1e-10);
});

test('depth preprocessing and trimmed range match the original math bit for bit', () => {
  const rgba = Uint8ClampedArray.from({length:1024}, (_,i)=>(i>>2)+i%4 & 255);
  const packed = new Float32Array(768);
  packDepthInput(rgba, packed);
  for (let c=0;c<3;c++) for (let i=0;i<256;i++)
    assert.equal(packed[c*256+i], Math.fround((rgba[i*4+c]/255-[.485,.456,.406][c])/[.229,.224,.225][c]));
  const raw=Float32Array.from({length:336*252},(_,i)=>i%111===0?NaN:Math.sin(i*.307));
  const values=Array.from(raw).filter((v,i)=>i%8===0&&Number.isFinite(v)).sort((a,b)=>a-b);
  const [lo,hi]=[.02,.98].map(q=>values[Math.floor(q*values.length)]);
  const range=[-.9*.65+lo*.35,.9*.65+hi*.35];
  const result=normalizeDepth(raw,[-.9,.9]);
  assert.deepEqual(result.range,range);
  assert.deepEqual(result.depth,Float32Array.from(raw,v=>Number.isFinite(v)?Math.min(1,Math.max(0,(v-range[0])/(range[1]-range[0]))):0));
});
