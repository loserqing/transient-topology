import test from 'node:test';
import assert from 'node:assert/strict';
import { drawGeometry } from '../src/drawing.js';
import { validateGeometry } from '../src/contract.js';

function recordingContext() {
  const strokes = [], stack = [];
  let origin = { x: 0, y: 0 }, path = [];
  return {
    strokes,
    save() { stack.push(origin); },
    restore() { origin = stack.pop(); },
    translate(x, y) { origin = { x: origin.x + x, y: origin.y + y }; },
    rotate() {}, scale() {}, fill() {}, fillRect() {},
    beginPath() { path = []; },
    moveTo(...p) { path.push(['move', ...p]); },
    lineTo(...p) { path.push(['line', ...p]); },
    arc(...p) { path.push(['arc', ...p]); },
    rect(...p) { path.push(['rect', ...p]); },
    ellipse(...p) { path.push(['ellipse', ...p]); },
    closePath() { path.push(['close']); },
    stroke() { strokes.push({ origin, path, width: this.lineWidth }); },
  };
}

function frameWithNodes(count) {
  return validateGeometry({
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `n${i}`, x: (i + 1) / 100, y: 0, r: .025,
      rings: 1, shape: 'square', tone: 0,
    })),
    edges: [], surfaces: [], orbits: [], ports: [],
  });
}

function draw(frame) {
  const ctx = recordingContext();
  drawGeometry(ctx, frame, { x: 0, y: 0, size: 100, time: 4,
    visualStyle: 'mono', appearance: { etching: true } });
  return ctx.strokes;
}

test('equal bearing scores retain input order at each focus budget, including a reordered live frame', () => {
  for (const [count, focusCount] of [[24, 1], [25, 2], [49, 3], [64, 3]]) {
    const frame = frameWithNodes(count);
    for (let order = 0; order < 2; order++) {
      const emphasized = draw(frame).filter(stroke => stroke.width === 1.3 / 100);
      assert.deepEqual(emphasized.map(stroke => stroke.origin.x),
        frame.nodes.slice(0, focusCount).map(node => node.x));
      frame.nodes.reverse();
    }
  }
});

test('the six-conductor emphasis budget follows edge order and current connectivity after mutation', () => {
  const frame = frameWithNodes(24);
  frame.nodes[0].r = .2;
  frame.edges = frame.nodes.slice(1).map(node => ({ a: 'n0', b: node.id, kind: 'rod' }));
  const byId = new Map(frame.nodes.map(node => [node.id, node]));
  const emphasizedEndpoints = () => draw(frame)
    .filter(stroke => stroke.width === 1.75 / 100)
    .map(stroke => stroke.path[1].slice(1));
  const endpoints = edges => edges.map(edge => [byId.get(edge.b).x, byId.get(edge.b).y]);

  assert.deepEqual(emphasizedEndpoints(), endpoints(frame.edges.slice(0, 6)));
  frame.edges.reverse();
  assert.deepEqual(emphasizedEndpoints(), endpoints(frame.edges.slice(0, 6)));
  frame.edges[0].kind = 'thread';
  assert.deepEqual(emphasizedEndpoints(), endpoints(frame.edges.slice(1, 7)));

  // Geometry objects may be reused by a work. A newly dominant leaf makes
  // its sole incident rod the primary link without retaining old emphasis.
  frame.nodes[0].r = .001;
  frame.nodes[12].r = .25;
  assert.deepEqual(emphasizedEndpoints(), endpoints(frame.edges.filter(edge => edge.b === 'n12')));
});
