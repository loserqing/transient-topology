import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStructuralForm } from '../src/generation/structural-forms.js';
import { compileProgram } from '../src/generation/index.js';
import { validateGeometry } from '../src/contract.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';

const forms = {
  simplicial: ['truss', 'tetrahedral', 'truncated'], cellular: ['hexagonal', 'irregular', 'dual'],
  aperture: ['frame', 'double', 'slit'], fold: ['accordion', 'fanfold', 'layers'],
  lattice3d: ['box', 'prism', 'stack'], junction: ['tree', 'rejoined', 'bottleneck'],
};
function build(family, variant, count) {
  const graph = { nodes: [], edges: [], surfaces: [] }, edges = new Set();
  const helpers = {
    graph,
    node(x, y, options) { const id = graph.nodes.length; graph.nodes.push({ x, y, ...options }); return id; },
    edge(a, b, kind) { const key = [a, b].sort((a, b) => a - b).join(':'); assert.ok(a !== b && !edges.has(key)); edges.add(key); graph.edges.push({ a, b, kind }); return true; },
    surface(ids, tone, alpha) { graph.surfaces.push({ ids, tone, alpha }); return true; },
  };
  assert.equal(buildStructuralForm({ family, variant, count }, helpers), true);
  return graph;
}
function components(graph, excludedEdge = -1) {
  const neighbors = graph.nodes.map(() => []);
  graph.edges.forEach(({ a, b }, i) => { if (i !== excludedEdge) { neighbors[a].push(b); neighbors[b].push(a); } });
  const seen = new Set(); let count = 0;
  for (let start = 0; start < graph.nodes.length; start++) if (!seen.has(start)) {
    count++; const stack = [start]; seen.add(start);
    while (stack.length) for (const next of neighbors[stack.pop()]) if (!seen.has(next)) { seen.add(next); stack.push(next); }
  }
  return count;
}
const rank = graph => graph.edges.length - graph.nodes.length + components(graph);
const area = (graph, ids) => Math.abs(ids.reduce((sum, id, i) => {
  const a = graph.nodes[id], b = graph.nodes[ids[(i + 1) % ids.length]];
  return sum + a.x * b.y - b.x * a.y;
}, 0)) / 2;

test('18 structural forms retain exact node budgets, connected graphs and valid bounded faces at every allowed size', () => {
  for (const [family, variants] of Object.entries(forms)) for (const variant of variants) for (let count = 8; count <= 24; count++) {
    const graph = build(family, variant, count), label = `${family}/${variant}/${count}`;
    assert.equal(graph.nodes.length, count, label);
    assert.equal(components(graph), 1, label);
    assert.ok(graph.edges.length <= 63, `${label}: reserves edge budget for operations and face data`);
    assert.ok(graph.surfaces.length <= 6, label);
    const faceKeys = new Set();
    for (const node of graph.nodes) {
      assert.ok(Math.abs(node.x) <= .85 && Math.abs(node.y) <= .85, label);
      assert.ok([node.x, node.y, node.r, node.axisX, node.axisY, node.phase, node.direction].every(Number.isFinite), label);
      assert.ok(['still', 'slider', 'gate', 'latch', 'index', 'rotor', 'conveyor'].includes(node.motion), label);
      assert.ok(['square', 'circle'].includes(node.shape), label);
      if (['slider', 'latch', 'conveyor'].includes(node.motion)) assert.ok(Math.hypot(node.axisX, node.axisY) > .5, label);
    }
    for (const face of graph.surfaces) {
      assert.ok(face.ids.length >= 3 && face.ids.length <= 32, label);
      assert.equal(new Set(face.ids).size, face.ids.length, label);
      assert.ok(face.ids.every(id => Number.isInteger(id) && id >= 0 && id < count), label);
      assert.ok(area(graph, face.ids) > 1e-7, label);
      const key = [...face.ids].sort((a, b) => a - b).join(':');
      assert.ok(!faceKeys.has(key), label); faceKeys.add(key);
    }
  }
});

test('each family changes geometry and adjacency among its three forms at small, default and maximum budgets', () => {
  for (const count of [8, 20, 24]) for (const [family, variants] of Object.entries(forms)) {
    const graphs = variants.map(variant => build(family, variant, count));
    assert.equal(new Set(graphs.map(g => JSON.stringify(g.nodes.map(n => [n.x, n.y])))).size, 3, `${family}/${count} geometry`);
    assert.equal(new Set(graphs.map(g => JSON.stringify(g.edges.map(e => [Math.min(e.a, e.b), Math.max(e.a, e.b)]).sort()))).size, 3, `${family}/${count} adjacency`);
  }
});

test('tree, rejoined paths and apertures have actual distinct cycle structures that subdivisions preserve', () => {
  for (let count = 8; count <= 24; count++) {
    assert.equal(rank(build('junction', 'tree', count)), 0);
    assert.ok(rank(build('junction', 'rejoined', count)) > 0);
    assert.equal(rank(build('aperture', 'frame', count)), 5);
    assert.equal(rank(build('aperture', 'double', count)), 2);
    assert.equal(rank(build('aperture', 'slit', count)), 1);
    const zones = build('junction', 'bottleneck', count);
    assert.ok(zones.edges.some((_, index) => components(zones, index) === 2), `real bridge at count=${count}`);
  }
});

test('hex cells share physical sides and dual edges are precisely nearest axial-cell neighbors', () => {
  for (const count of [8, 20, 24]) {
    const primal = build('cellular', 'hexagonal', count);
    if (count >= 20) assert.ok(primal.surfaces.some((face, i) => primal.surfaces.some((other, j) => i !== j && face.ids.filter(id => other.ids.includes(id)).length === 2)));
    const dual = build('cellular', 'dual', count);
    const distances = dual.edges.map(({ a, b }) => Math.hypot(dual.nodes[a].x - dual.nodes[b].x, dual.nodes[a].y - dual.nodes[b].y));
    assert.ok(distances.length > count);
    assert.ok(Math.max(...distances) - Math.min(...distances) < 1e-8);
    assert.ok(dual.surfaces.every(face => face.ids.length === 3));
  }
});

test('all structural forms compile with the full branch, facial and inheritance budget and retain finite long-clock geometry', () => {
  const inherited = Array.from({ length: 6 }, (_, i) => ({ id: `prior-${i}`, from: 'fixture',
    x: (i - 3) * .12, y: i * .025, r: .022, shape: 'square', tone: i % 4 }));
  const face = Array.from({ length: 32 }, (_, i) => ({ x: Math.cos(i / 32 * Math.PI * 2) * .7,
    y: Math.sin(i / 32 * Math.PI * 2) * .6 }));
  for (const [family, variants] of Object.entries(forms)) for (const variant of variants) for (const count of [8, 24]) {
    for (const compilerVersion of [2, 3]) {
      const artifact = compileProgram({ version: 1, family, variant, count,
        operations: Array.from({ length: 4 }, (_, i) => ({ op: 'branch', at: i, count: 3 })) },
      { seed: 0xFFFFFFFF, inherited, face, facialFeatures: syntheticFacialFeatures(), compilerVersion, provenance: 'rehearsal' });
      const work = artifact.create(), initial = work.geometry();
      for (const time of [0, .5, 27, 36000, 1e8]) {
        work.update({ time, signals: { pullX: 1, pullY: -1, coupling: 1, phase: .7 } });
        const geometry = validateGeometry(work.geometry());
        assert.equal(geometry.nodes.length, count + (compilerVersion === 2 ? 40 : 29));
        assert.deepEqual(geometry.nodes.map(node => node.id), initial.nodes.map(node => node.id));
        assert.deepEqual(geometry.ports, initial.ports);
      }
    }
  }
});

test('unrecognized families leave the supplied graph alone; malformed recognized forms fail', () => {
  assert.equal(buildStructuralForm({ family: 'unknown' }, {}), false);
  assert.throws(() => buildStructuralForm({ family: 'fold', variant: 'unknown', count: 8 }, {}));
  assert.throws(() => buildStructuralForm({ family: 'fold', variant: 'layers', count: 25 }, {}));
});
