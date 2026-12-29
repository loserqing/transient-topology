import test from 'node:test';
import assert from 'node:assert/strict';
import { compositionBounds, composeLayout } from '../src/composition.js';

const node = (id, x, y, r = .03) => ({ id, x, y, r, shape: 'circle', rotation: 0 });
const item = (id, x = 0, y = 0) => ({ id, x, y, scale: .25, rotation: 0, phase: 'active', phaseAt: 0 });
const geometry = () => ({ nodes: [node('a', -.6, -.4), node('b', .6, -.4), node('c', .5, .5)],
  surfaces: [{ ids: ['a', 'b', 'c'] }], orbits: [] });
const inside = (bounds, point) => point.x >= bounds.minX - 1e-10 && point.x <= bounds.maxX + 1e-10
  && point.y >= bounds.minY - 1e-10 && point.y <= bounds.maxY + 1e-10;
function transform(point, work) {
  const c = Math.cos(work.rotation), s = Math.sin(work.rotation);
  return { x: work.x + (point.x * c - point.y * s) * work.scale,
    y: work.y + (point.x * s + point.y * c) * work.scale };
}

test('composition encloses rotated elliptical orbits and square corners, without changing graph or world', () => {
  const work = { ...item('a', .4, -.2), rotation: .72 }, frame = geometry();
  frame.nodes[0] = { ...node('a', -1.1, .3, .2), shape: 'square', rotation: .9 };
  frame.orbits.push({ x: .3, y: -.2, rx: 1.45, ry: .34, rotation: -.6 });
  const world = { active: [work], time: 4 }, frames = new Map([['a', frame]]);
  const original = JSON.stringify({ world, frame }), bounds = compositionBounds(world, frames);
  for (let sample = 0; sample < 360; sample++) {
    const orbit = frame.orbits[0], theta = sample * Math.PI / 180;
    const x = Math.cos(theta) * orbit.rx, y = Math.sin(theta) * orbit.ry;
    const point = transform({ x: orbit.x + x * Math.cos(orbit.rotation) - y * Math.sin(orbit.rotation),
      y: orbit.y + x * Math.sin(orbit.rotation) + y * Math.cos(orbit.rotation) }, work);
    assert.ok(inside(bounds, point));
  }
  for (const x of [-.2, .2]) for (const y of [-.2, .2]) {
    const n = frame.nodes[0], point = transform({ x: n.x + x * Math.cos(n.rotation) - y * Math.sin(n.rotation),
      y: n.y + x * Math.sin(n.rotation) + y * Math.cos(n.rotation) }, work);
    assert.ok(inside(bounds, point));
  }
  assert.equal(JSON.stringify({ world, frame }), original);
});

test('faceted panels remain inside the camera bounds at every edge', () => {
  const work = { ...item('a'), rotation: 1.1 }, frame = geometry();
  frame.nodes = [node('a', -1, -.3), node('b', -1, .2), node('c', .8, .3), node('d', 1, -.3)];
  frame.surfaces = [{ ids: ['a', 'b', 'c', 'd'] }];
  const bounds = compositionBounds({ active: [work], time: 0 }, new Map([['a', frame]]));
  for (let i = 0; i < frame.nodes.length; i++) {
    const a=frame.nodes[i],b=frame.nodes[(i+1)%frame.nodes.length];
    for(let step=0;step<=100;step++){
      const t=step/100;
      assert.ok(inside(bounds,transform({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t},work)));
    }
  }
});

test('one real sample is enlarged and centered without manufacturing more works', () => {
  const world = { active: [item('a', -.32, -.055)], time: 0 }, frames = new Map([['a', geometry()]]);
  const before = JSON.stringify(world), layout = composeLayout({ world, frames, width: 1920, height: 1080 });
  assert.ok(layout.unit >= 540 * 2.5);
  const center = { x: (layout.bounds.minX + layout.bounds.maxX) / 2, y: (layout.bounds.minY + layout.bounds.maxY) / 2 };
  assert.ok(Math.abs(layout.cx + center.x * layout.unit - 960) < 1e-8);
  assert.ok(Math.abs(layout.cy + center.y * layout.unit - 540) < 1e-8);
  assert.equal(JSON.stringify(world), before);
});

test('first Worker geometry releases the temporary loading envelope, then holds its camera',()=>{
  const work={...item('a',-.4,.025),scale:.33},world={active:[work],time:0},frames=new Map();
  let layout=composeLayout({world,frames,width:1280,height:720});
  const placeholder=layout.unit;
  frames.set(work.id,geometry());
  for(let i=0;i<20;i++)layout=composeLayout({world,frames,width:1280,height:720,previousState:layout.state,dt:1/30});
  assert.ok(layout.unit>placeholder*1.2,'the real small silhouette is no longer locked to its loading bounds');
  const settled=structuredClone(layout.state);
  for(let i=0;i<40;i++)layout=composeLayout({world,frames,width:1280,height:720,previousState:layout.state,dt:1/30});
  assert.deepEqual(layout.state,settled);assertFits(layout,1280,720);
});

test('new arrivals reframe once, never clip, and stop the carriage within half a second', () => {
  const world = { active: [item('a', -.9, -.3)], time: 0 }, frames = new Map([['a', geometry()], ['b', geometry()]]);
  let layout = composeLayout({ world, frames, width: 1920, height: 1080 });
  const previous = layout;
  world.active.push({ ...item('b', 1, .45), phase: 'birth' });
  layout = composeLayout({ world, frames, width: 1920, height: 1080, previousState: layout.state, dt: 1 / 30 });
  assert.ok(layout.unit < previous.unit);
  assert.ok(layout.state.transition, 'arrival starts a finite two-axis carriage move');
  for (let frame = 0; frame < 16; frame++) {
    assertFits(layout, 1920, 1080);
    layout = composeLayout({ world, frames, width: 1920, height: 1080, previousState: layout.state, dt: 1 / 30 });
  }
  assert.equal(layout.state.transition, null);
  const settled = layout.state;
  for (let frame = 0; frame < 60; frame++) {
    layout = composeLayout({ world, frames, width: 1920, height: 1080, previousState: layout.state, dt: 1 / 30 });
    assert.deepEqual(layout.state, settled);
  }
  assert.ok(layout.cx + layout.bounds.minX * layout.unit > 140);
  assert.ok(layout.cx + layout.bounds.maxX * layout.unit < 1780);
  assert.ok(layout.cy + layout.bounds.minY * layout.unit > 75);
  assert.ok(layout.cy + layout.bounds.maxY * layout.unit < 1005);
});

test('dissolving works remain framed and pause cannot move the camera', () => {
  const work = { ...item('a', .6, -.2), phase: 'dissolving' }, world = { active: [work], time: 5.5 };
  const frames = new Map([['a', geometry()]]), bounds = compositionBounds(world, frames);
  assert.ok(bounds.maxX > .85, 'release fragments extend beyond the original .6 + .25 × .6 extent');
  const previousState = { centerX: 0, centerY: 0, zoom: 1 };
  const layout = composeLayout({ world, frames, width: 720, height: 1080, previousState, dt: 0 });
  assert.deepEqual(layout.state, previousState);
  const empty = composeLayout({ world: { active: [] }, width: 0, height: 0 });
  assert.ok([empty.cx, empty.cy, empty.unit].every(Number.isFinite));
  assert.equal(empty.bounds, null);
});

function assertFits(layout, width, height) {
  if (!layout.bounds) return;
  const marginX = Math.max(24, width * .095), marginY = Math.max(24, height * .095);
  assert.ok(layout.cx + layout.bounds.minX * layout.unit >= marginX - 1e-8);
  assert.ok(layout.cx + layout.bounds.maxX * layout.unit <= width - marginX + 1e-8);
  assert.ok(layout.cy + layout.bounds.minY * layout.unit >= marginY - 1e-8);
  assert.ok(layout.cy + layout.bounds.maxY * layout.unit <= height - marginY + 1e-8);
}

test('a changing silhouette cannot recenter or breathe the mounted composition', () => {
  const work = item('a', .4, -.2), world = { active: [work], time: 0 };
  const frame = geometry(), frames = new Map([['a', frame]]);
  let layout = composeLayout({ world, frames, width: 1280, height: 720 });
  const center = [layout.state.centerX, layout.state.centerY];
  // Find a larger envelope, then alternate closed/open poses for many cycles.
  frame.nodes = [node('a', -1.9, -.4, .2), node('b', 1.9, .4, .2)];
  layout = composeLayout({ world, frames, width: 1280, height: 720, previousState: layout.state });
  const opened = layout.state;
  for (let step = 0; step < 180; step++) {
    frame.nodes = step % 2 ? geometry().nodes : [node('a', -1.9, -.4, .2), node('b', 1.9, .4, .2)];
    layout = composeLayout({ world, frames, width: 1280, height: 720, previousState: layout.state });
    assert.deepEqual([layout.state.centerX, layout.state.centerY], center);
    assert.deepEqual(layout.state, opened);
    assertFits(layout, 1280, 720);
  }
});

test('resize, disassembly and removal remain framed while the camera settles to a finite stop', () => {
  const a = item('a', -.7, -.25), b = item('b', .65, .25);
  const world = { active: [a, b], time: 0 }, frames = new Map([['a', geometry()], ['b', geometry()]]);
  let layout = composeLayout({ world, frames, width: 1920, height: 1080 });
  a.phase = 'dissolving';
  for (let step = 0; step < 180; step++) {
    world.time = step / 30;
    layout = composeLayout({ world, frames, width: 720, height: 1080, previousState: layout.state, dt: 1 / 30 });
    assertFits(layout, 720, 1080);
  }
  world.active = [b];
  for (let step = 0; step < 30; step++) {
    layout = composeLayout({ world, frames, width: 720, height: 1080, previousState: layout.state, dt: 1 / 30 });
    assertFits(layout, 720, 1080);
  }
  assert.equal(layout.state.transition, null);
  assert.ok(layout.unit > 720 / 3.05 * 2, 'one remaining specimen is enlarged again');
  const before = JSON.stringify(layout.state);
  layout = composeLayout({ world, frames, width: 720, height: 1080, previousState: JSON.parse(before) });
  assert.equal(JSON.stringify(layout.state), before, 'view state can resume without drift');
});


test('a paused canvas resizes safely without advancing any mechanical or camera clock', () => {
  const world = { active: [item('a', -.8, -.3), item('b', .8, .3)], time: 4 };
  const frames = new Map([['a', geometry()], ['b', geometry()]]);
  const wide = composeLayout({ world, frames, width: 1920, height: 1080 });
  const tall = composeLayout({ world, frames, width: 720, height: 1080, previousState: wide.state, dt: 0 });
  assertFits(tall, 720, 1080);
  assert.equal(tall.state.transition, null);
  assert.equal(world.time, 4);
  assert.equal(composeLayout({ world, frames, width: 720, height: 1080, previousState: tall.state, dt: 0 }).state, tall.state);
});

test('immersive framing enlarges the same assembly with bounded peripheral cropping', () => {
  const world = { active: [item('left', -1, -.3), item('center'), item('right', 1, .3)], time: 4 };
  const frames = new Map(world.active.map(work => [work.id, geometry()]));
  const before = structuredClone({ world, frames });
  for (const [width, height] of [[1920, 1080], [3440, 1440], [720, 1080]]) {
    const normal = composeLayout({ world, frames, width, height });
    const view = composeLayout({ world, frames, width, height, framing: 'immersive' });
    assert.ok(view.unit > normal.unit * 1.35, 'the existing composition fills substantially more of the viewport');
    assert.deepEqual([view.state.centerX, view.state.centerY], [normal.state.centerX, normal.state.centerY]);
    assert.deepEqual(view.state.envelope, normal.state.envelope, 'framing reuses the same mechanical envelope');
    const { minX, maxX, minY, maxY } = view.state.envelope;
    const extent = [(view.cx + minX * view.unit) / width, (view.cx + maxX * view.unit) / width,
      (view.cy + minY * view.unit) / height, (view.cy + maxY * view.unit) / height];
    assert.ok(extent[0] >= -.06 - 1e-9 && extent[1] <= 1.06 + 1e-9);
    assert.ok(extent[2] >= -.06 - 1e-9 && extent[3] <= 1.06 + 1e-9);
    assert.ok(Math.abs(Math.max(extent[1] - extent[0], extent[3] - extent[2]) - 1.12) < 1e-9);
    assert.ok(view.cx > width * .2 && view.cx < width * .8 && view.cy > height * .2 && view.cy < height * .8,
      'the central mounting remains well within the window');
  }
  assert.deepEqual({ world, frames }, before, 'crop never changes the graph, positions or mechanical clock');
});

test('immersive framing locks its camera after an enlarged silhouette is observed', () => {
  const work = item('a', .4, -.2), world = { active: [work], time: 0 };
  const frame = geometry(), frames = new Map([['a', frame]]);
  const options = { world, frames, width: 1280, height: 720, framing: 'immersive' };
  let layout = composeLayout(options);
  frame.nodes = [node('a', -2.8, -.8, .2), node('b', 2.8, .8, .2)];
  layout = composeLayout({ ...options, previousState: layout.state });
  const opened = structuredClone(layout.state);
  for (let step = 0; step < 90; step++) {
    frame.nodes = step % 2 ? geometry().nodes : [node('a', -2.8, -.8, .2), node('b', 2.8, .8, .2)];
    layout = composeLayout({ ...options, previousState: layout.state });
    assert.deepEqual(layout.state, opened, 'moving parts cannot make the immersive camera breathe');
  }
});

test('framing changes are explicit, preserve the locked envelope and work while paused', () => {
  const world = { active: [item('a', -.8, -.3), item('b', .8, .3)], time: 4 };
  const frames = new Map([['a', geometry()], ['b', geometry()]]);
  const options = { world, frames, width: 1920, height: 1080 };
  const normal = composeLayout(options);
  assert.deepEqual(composeLayout({ ...options, framing: 'unknown' }), normal);
  const enlarged = composeLayout({ ...options, previousState: normal.state, framing: 'immersive', dt: 0 });
  assert.ok(enlarged.unit > normal.unit);
  assert.deepEqual(enlarged.state.envelope, normal.state.envelope);
  assert.equal(enlarged.state.transition, null);
  assert.equal(composeLayout({ ...options, previousState: enlarged.state, framing: 'immersive', dt: 0 }).state, enlarged.state);
  const restored = composeLayout({ ...options, previousState: enlarged.state, dt: 0 });
  assert.equal(restored.unit, normal.unit);
  assert.equal(restored.state.transition, null);
  assertFits(restored, 1920, 1080);
  assert.equal(world.time, 4);
});
