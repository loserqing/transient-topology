import test from 'node:test';
import assert from 'node:assert/strict';
import { drawGeometry } from '../src/drawing.js';
import { createFrameProjection, visiblePortPosition } from '../src/geometry-transforms.js';

test('bound ports follow the exact visible node positions throughout the six-second dissolve', () => {
  const frame = { nodes: [
    { id: 'n0', x: .4, y: -.3, r: .04, rings: 2, tone: 0, shape: 'circle' },
    { id: 'n1', x: -.2, y: .5, r: .03, rings: 2, tone: 1, shape: 'square' },
    { id: 'n2', x: .7, y: .2, r: .05, rings: 1, tone: 2, shape: 'circle' },
  ], edges: [{ a: 'n0', b: 'n1', kind: 'rod' }], surfaces: [], orbits: [], ports: ['n0', 'n2'] };
  for (const elapsed of [0, .5, 1.5, 3, 4.5, 5.9, 6]) {
    const translations = [], dissolve = elapsed / 6;
    const ctx = new Proxy({}, { get: (_target, name) => name === 'translate'
      ? (x, y) => translations.push({ x, y }) : () => {} });
    drawGeometry(ctx, frame, { x: 0, y: 0, size: 100, dissolve, time: 12, seed: 71 });
    // The first translation places the whole artwork. Every later one places
    // an actual drawn bearing, after its dissolve displacement has been applied.
    assert.equal(translations.length, frame.nodes.length + 1);
    frame.nodes.forEach((node, index) => assert.deepEqual(visiblePortPosition(frame, node.id, dissolve), translations[index + 1]));
  }
  assert.notDeepEqual(visiblePortPosition(frame, 'n2', .5), { x: frame.nodes[2].x, y: frame.nodes[2].y },
    'the regression must exercise a visibly displaced port, not only its original coordinate');
});

test('one paint projects body nodes and bound ports through the same optical mount', () => {
  const item = { id: 'work', x: -.5, y: .2, scale: .21, rotation: .4, seed: 71 };
  const mount = { ...item, x: .3, y: -.1, scale: .67, rotation: -.3 };
  const layout = { cx: 601, cy: 347, unit: 570, mounts: new Map([[item.id, mount]]) };
  const frame = { nodes: [{ id: 'a', x: -.7, y: .2 }, { id: 'b', x: .3, y: -.8 }], ports: ['b', 'a'] };
  const projection = createFrameProjection(layout);
  for (const dissolve of [0, .25, .8, 1]) {
    for (const id of ['a', 'b', 'missing']) {
      const node = visiblePortPosition(frame, id, dissolve);
      const expected = { x: layout.cx + (mount.x + (node.x * Math.cos(mount.rotation) - node.y * Math.sin(mount.rotation)) * mount.scale) * layout.unit,
        y: layout.cy + (mount.y + (node.x * Math.sin(mount.rotation) + node.y * Math.cos(mount.rotation)) * mount.scale) * layout.unit };
      assert.deepEqual(projection.forItem(item)(node), expected);
      assert.deepEqual(projection.port(frame, item, 'edge', id, dissolve), expected);
    }
  }
  assert.deepEqual(frame.ports, ['b', 'a'], 'painting cannot sort the runtime port list in place');
});

test('unbound legacy links retain their seeded port, including unicode connection names', () => {
  const item = { id: 'legacy', x: 0, y: 0, scale: 1, rotation: 0, seed: -27 };
  const projection = createFrameProjection({ cx: 0, cy: 0, unit: 1 });
  const frame = { nodes: [{ id: 'b', x: -.4, y: .2 }, { id: 'a', x: .6, y: .7 }], ports: ['b', 'a'] };
  for (const connection of ['edge-1', 'edge-2', '连接😀']) {
    const hash = [...connection].reduce((sum, char) => Math.imul(sum, 31) + char.charCodeAt(0) | 0, item.seed);
    const expected = [...frame.ports].sort()[(hash >>> 0) % frame.ports.length];
    assert.deepEqual(projection.port(frame, item, connection, undefined, .6), visiblePortPosition(frame, expected, .6));
  }
});

test('a new paint observes changed mounts, node order and port membership without retaining old lookups', () => {
  const item = { id: 'work', x: 0, y: 0, scale: 1, rotation: 0, seed: 1 };
  const layout = { cx: 0, cy: 0, unit: 1 }, frame = { nodes: [{ id: 'a', x: 1, y: 0 }], ports: ['a'] };
  const before = createFrameProjection(layout).port(frame, item, 'edge', 'a', 1);
  item.rotation = Math.PI / 2;
  frame.nodes.unshift({ id: 'b', x: 0, y: -1 }); frame.ports = ['b'];
  const projection = createFrameProjection(layout), node = visiblePortPosition(frame, 'a', 1);
  assert.deepEqual(projection.port(frame, item, 'edge', 'a', 1), projection.forItem(item)(node));
  assert.notDeepEqual(projection.port(frame, item, 'edge', 'a', 1), before);
  assert.deepEqual(projection.port(frame, item, 'edge', undefined), projection.forItem(item)(frame.nodes[0]));
});
