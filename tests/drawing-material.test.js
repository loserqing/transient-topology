import test from 'node:test';
import assert from 'node:assert/strict';
import { drawGeometry, TONES, FAULT_TONES, STRUCTURE_COLOR } from '../src/drawing.js';
import { createGeneratedWork } from '../src/generation/index.js';
import { validateGeometry } from '../src/contract.js';
import { materialFor } from '../src/render-material.js';

// Record the actual Canvas drawing commands issued by the production renderer.
// Closed move/line paths are real frame surfaces; circles/rects are node glyphs.
function recordingContext() {
  let path = [];
  const fills = [], nodeFills = [], strokes = [];
  return {
    fills, nodeFills, strokes, fillStyle: '', strokeStyle: '', globalAlpha: 1,
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, fillRect() {},
    stroke() { strokes.push({style:this.strokeStyle,width:this.lineWidth,alpha:this.globalAlpha,path:structuredClone(path)}); },
    beginPath() { path = []; },
    moveTo(x, y) { path.push(['move', x, y]); },
    lineTo(x, y) { path.push(['line', x, y]); },
    closePath() { path.push(['close']); },
    arc(...args) { path.push(['arc', ...args]); },
    rect(...args) { path.push(['rect', ...args]); },
    ellipse(...args) { path.push(['ellipse', ...args]); },
    fill() {
      if (['arc', 'rect'].includes(path[0]?.[0])) nodeFills.push({style:this.fillStyle,alpha:this.globalAlpha,path:structuredClone(path)});
      if (path[0]?.[0] === 'move' && path.at(-1)?.[0] === 'close') {
        fills.push({ style: this.fillStyle, alpha: this.globalAlpha, path: structuredClone(path) });
      }
    },
  };
}

function membraneFrame(tone) {
  const work = createGeneratedWork({ version: 1, family: 'branch', variant: 'tree', count: 20,
    operations: [{ op: 'membrane', nodes: [0, 1, 3], tone }],
  }, { seed: 71 });
  work.update({ time: 8 });
  return validateGeometry(work.geometry());
}

test('the generated membrane tone reaches the actual polygon fill command for all four choices', () => {
  const observed = [];
  for (let tone = 0; tone < 4; tone++) {
    const frame = membraneFrame(tone);
    assert.equal(frame.surfaces.at(-1).tone, tone);
    const before = structuredClone(frame), ctx = recordingContext();
    drawGeometry(ctx, frame, { x: 140, y: 140, size: 115, seed: 71, time: 8,
      appearance: { dominantTone: 3, role: 'anchor', emphasis: 1.12 } });
    assert.equal(ctx.fills.length, frame.surfaces.length);
    const fill = ctx.fills.at(-1);
    assert.equal(fill.style, TONES[tone], 'host dominantTone must not mask the program operation');
    assert.ok(fill.alpha >= .035 && fill.alpha <= .82, 'authored pigment remains visible within the layered material bounds');
    observed.push(fill.style);
    assert.deepEqual(frame, before, 'drawing must not rewrite the generated graph');
  }
  assert.equal(new Set(observed).size, 4);
});

test('B specimen and C assembly preserve membrane pigments under different visual emphasis', () => {
  for (let tone = 0; tone < 4; tone++) {
    const frame = membraneFrame(tone), b = recordingContext(), c = recordingContext();
    drawGeometry(b, frame, { x: 140, y: 140, size: 115, seed: 71, time: 8 });
    drawGeometry(c, frame, { x: 720, y: 430, size: 82, seed: 71, time: 8,
      appearance: { dominantTone: 1, role: 'support', emphasis: .8 } });
    assert.deepEqual(c.fills.map(fill => fill.style), b.fills.map(fill => fill.style));
    assert.notDeepEqual(c.fills.map(fill => fill.alpha), b.fills.map(fill => fill.alpha));
  }
});


test('large authored bearings retain open centres and pigment is confined to small inserts', () => {
  const frame = validateGeometry({
    nodes: [
      {id:'pivot',x:0,y:0,r:.2,shape:'circle',tone:2,rings:4},
      {id:'joint',x:.5,y:0,r:.04,shape:'square',tone:1,rings:2},
      {id:'tip',x:0,y:.4,r:.025,shape:'circle',tone:3,rings:1},
    ],
    edges:[{a:'pivot',b:'joint',kind:'rod'},{a:'pivot',b:'tip',kind:'rod'}],
    surfaces:[],orbits:[],ports:['pivot'],
  });
  const ctx=recordingContext(),size=100;
  drawGeometry(ctx,frame,{x:0,y:0,size,time:2});
  const pigment=ctx.nodeFills.filter(fill=>TONES.slice(1).includes(fill.style));
  assert.ok(pigment.length>=3,'authored blue/red/yellow inserts remain legible');
  for(const fill of pigment){
    const path=fill.path[0],radius=path[0]==='arc'?path[3]:path[3]/2;
    assert.ok(radius*size<=3.1,'no large saturated disk can obscure the supporting topology');
  }
  assert.ok(ctx.strokes.some(stroke=>stroke.path[0]?.[0]==='arc'&&stroke.path[0][3]===.2),
    'hollowing the bearing must retain its actual authored radius');
  const links=ctx.strokes.filter(stroke=>stroke.path.length===2&&stroke.path[0][0]==='move');
  assert.ok(links.some(stroke=>stroke.style===TONES[0]||stroke.style===STRUCTURE_COLOR));
  assert.ok(links.every(stroke=>stroke.width*size<=2.7),'strong links stay bounded while finer ties remain legible');
});

test('surface alpha zero stays absent and layered drawing preserves every input endpoint', () => {
  const frame=membraneFrame(3);frame.surfaces[0].alpha=0;
  const original=structuredClone(frame),ctx=recordingContext();
  drawGeometry(ctx,frame,{x:0,y:0,size:100,opacity:.8,time:7});
  assert.equal(ctx.fills.length,frame.surfaces.filter(s=>s.alpha>0).length);
  assert.ok(ctx.fills.every(fill=>fill.alpha<=.82*.8));
  assert.deepEqual(frame,original);
  const segments=ctx.strokes.map(stroke=>stroke.path).filter(path=>path.length===2&&path[0][0]==='move'&&path[1][0]==='line');
  const nodes=new Map(frame.nodes.map(node=>[node.id,node]));
  for(const edge of frame.edges){const a=nodes.get(edge.a),b=nodes.get(edge.b);
    assert.ok(segments.some(path=>path[0][1]===a.x&&path[0][2]===a.y&&Math.abs(path[1][1]-b.x)<1e-12&&Math.abs(path[1][2]-b.y)<1e-12),
      `material must still draw the checked edge ${edge.a}:${edge.b}`);
  }
});


test('one primary plate carries colour mass while auxiliary membranes stay translucent', () => {
  const frame = validateGeometry({
    nodes: [
      {id:'a',x:0,y:0,r:.08,rings:2,shape:'circle',tone:2}, {id:'b',x:.7,y:0,r:.02,rings:1,shape:'circle',tone:1},
      {id:'c',x:.5,y:.5,r:.02,rings:1,shape:'square',tone:3}, {id:'d',x:0,y:.5,r:.02,rings:1,shape:'circle',tone:0},
    ],
    edges:[{a:'a',b:'b',kind:'rod'},{a:'b',b:'c',kind:'rod'},{a:'c',b:'d',kind:'rod'}],
    surfaces:[
      {ids:['a','b','c'],tone:2,alpha:.22},
      {ids:['a','c','d'],tone:1,alpha:.11},
      {ids:['b','c','d'],tone:3,alpha:.08},
    ],
    orbits:[],ports:['a'],
  });
  const ctx=recordingContext();
  drawGeometry(ctx,frame,{x:0,y:0,size:100});
  assert.equal(ctx.fills.length,3);
  const [primary,secondary,membrane]=ctx.fills;
  assert.ok(primary.alpha>=.60,'the primary plate must read at exhibition viewing distance');
  assert.ok(secondary.alpha>=.20&&secondary.alpha<=.45,'the second plate supports the colour without becoming opaque');
  assert.ok(membrane.alpha<=.15,'auxiliary membranes keep the graph visible');
  assert.deepEqual(ctx.fills.map(fill=>fill.style),[TONES[2],TONES[1],TONES[3]]);
});

test('the optional monochrome material uses open surfaces and preserves the authored graph', () => {
  const frame = membraneFrame(2), before = structuredClone(frame), ctx = recordingContext();
  drawGeometry(ctx, frame, { x: 0, y: 0, size: 100, time: 8, visualStyle: 'mono', background: '#142ee0' });
  assert.equal(ctx.fills.length, 0, 'white study has no opaque membrane plates');
  const gray = /^#([a-f\d]{2})\1\1$/i;
  assert.ok(ctx.strokes.every(stroke => gray.test(stroke.style)), 'every structural stroke stays achromatic');
  assert.ok(ctx.nodeFills.every(fill => gray.test(fill.style) || fill.style === '#142ee0'),
    'open bearing centres take the colour field and their light stays white');
  assert.ok(ctx.strokes.some(stroke => stroke.style === '#ffffff'));
  assert.ok(ctx.strokes.some(stroke => stroke.style === '#8c8c8c'));
  assert.deepEqual(frame, before, 'a demo style cannot alter topology or authored tones');
  const restored = recordingContext();
  drawGeometry(restored, frame, { x: 0, y: 0, size: 100, time: 8 });
  assert.equal(restored.fills.at(-1).style, TONES[2], 'default material remains available on the same geometry');
});

test('a local fault restores pigment only on named work and its incident connection', () => {
  const frame=membraneFrame(2),original=structuredClone(frame);
  const state={visualStyle:'mono',pigmentIds:new Set(['new','neighbor'])};
  const local=recordingContext(),outside=recordingContext();
  drawGeometry(local,frame,{x:0,y:0,size:100,visualStyle:materialFor(state,'new')});
  drawGeometry(outside,frame,{x:0,y:0,size:100,visualStyle:materialFor(state,'other')});
  assert.ok(local.fills.some(fill=>fill.style===TONES[2]));
  assert.equal(outside.fills.length,0);
  assert.equal(materialFor(state,'new','other'),'original');
  assert.equal(materialFor(state,'remote','other'),'mono');
  assert.equal(materialFor({visualStyle:'original',pigmentIds:state.pigmentIds},'other'),'original');
  assert.equal(materialFor({},'new'),undefined,'formal default material is unchanged');
  assert.deepEqual(frame,original);
});

test('the enlarged field exposes every conductor without repeating closed bearing circles', () => {
  const frame=membraneFrame(2),before=structuredClone(frame),ctx=recordingContext();
  drawGeometry(ctx,frame,{x:0,y:0,size:360,time:8,visualStyle:'mono',appearance:{etching:true}});
  const circles=ctx.strokes.flatMap(stroke=>stroke.path).filter(path=>path[0]==='arc');
  assert.ok(circles.length>0,'major circular joints retain open arcs');
  assert.ok(circles.every(path=>path[5]-path[4]<Math.PI*2-.01),'no repeated complete bearing circles');
  assert.equal(ctx.nodeFills.length,0,'no large black disks erase the conductors beneath the joints');
  const segments=ctx.strokes.map(s=>s.path).filter(path=>path.length===2&&path[0][0]==='move'&&path[1][0]==='line');
  const nodes=new Map(frame.nodes.map(node=>[node.id,node]));
  for(const edge of frame.edges){const a=nodes.get(edge.a),b=nodes.get(edge.b);
    assert.ok(segments.some(path=>path[0][1]===a.x&&path[0][2]===a.y&&Math.abs(path[1][1]-b.x)<1e-12&&Math.abs(path[1][2]-b.y)<1e-12));
  }
  assert.deepEqual(frame,before);
});

test('fault pigment uses the limited mineral palette only on named works',()=>{
  const ctx=recordingContext(),frame=membraneFrame(2);
  const state={visualStyle:'mono',pigmentIds:new Set(['a']),pigmentStyle:'fault'};
  assert.equal(materialFor(state,'a'),'fault');assert.equal(materialFor(state,'b'),'mono');
  drawGeometry(ctx,frame,{x:0,y:0,size:200,visualStyle:materialFor(state,'a'),appearance:{etching:true}});
  assert.ok(ctx.fills.some(fill=>fill.style===FAULT_TONES[2]));
  assert.ok(!ctx.fills.some(fill=>TONES.slice(1).includes(fill.style)));
});
