import test from 'node:test';
import assert from 'node:assert/strict';
import { FAMILIES, PROGRAM_SCHEMA, normalizeProgram } from '../src/generation/program.js';
import { buildTopology } from '../src/generation/topology.js';
import { compileProgram } from '../src/generation/index.js';
import { validateGeometry, GEOMETRY_LIMITS } from '../src/contract.js';

const addedFamilies = FAMILIES.filter(f => ['gear', 'rack', 'switchboard', 'register'].includes(f.id));
const mechanicalMotions = new Set(['still', 'rotor', 'index', 'slider', 'gate', 'conveyor', 'latch']);
const program = (family, variant, count, operations = [], ports) => normalizeProgram({
  version: 1, family, variant, count, operations, ...(ports ? { ports } : {}),
});
const inherited = Array.from({ length: 6 }, (_, i) => ({
  id: `material-${i}`, from: 'test-source', x: (i - 3) * .16, y: i * .04,
  r: .025, shape: 'square', tone: i % 4,
}));
// Deliberately generated test geometry, never an audience observation.
const faceFixture = Array.from({ length: 32 }, (_, i) => ({
  x: Math.cos(i / 32 * Math.PI * 2) * .9,
  y: Math.sin(i / 32 * Math.PI * 2) * .65,
}));
const edgeKey = (a, b) => [a, b].sort().join(':');

test('version 1 retains the original eight families and exposes eighteen families with fifty-four described forms', () => {
  assert.deepEqual(FAMILIES.slice(0, 8).map(f => f.id), ['radial', 'chain', 'ring', 'branch', 'mesh', 'weave', 'islands', 'bridge']);
  assert.equal(FAMILIES.length, 18);
  assert.equal(FAMILIES.flatMap(f => f.variants).length, 54);
  assert.deepEqual(PROGRAM_SCHEMA.properties.family.enum, FAMILIES.map(f => f.id));
  assert.deepEqual(PROGRAM_SCHEMA.properties.variant.enum, FAMILIES.flatMap(f => f.variants));
  for (const family of FAMILIES) {
    assert.equal(family.variants.length, 3);
    assert.ok(family.description.length > 5);
    for (const variant of family.variants) {
      assert.ok(family.variantDescriptions[variant].length > 5);
      const normalized = program(family.id, variant, 8);
      assert.equal(normalized.version, 1);
      assert.equal(normalized.tempo, .14);
      assert.equal(normalized.openness, .9);
    }
  }
});

test('all base forms allocate bounded mechanical axes and phases, including the original eight families', () => {
  for (const family of FAMILIES) for (const variant of family.variants) {
    const graph = buildTopology(program(family.id, variant, 24, [{ op: 'branch', at: 0, count: 3 }]));
    for (const node of graph.nodes) {
      assert.ok(mechanicalMotions.has(node.motion), `${family.id}/${variant}: ${node.motion}`);
      assert.ok([node.axisX, node.axisY, node.phase, node.direction].every(Number.isFinite));
      assert.ok(Math.abs(node.direction) === 1);
      if (['slider', 'conveyor', 'latch'].includes(node.motion)) {
        assert.ok(Math.hypot(node.axisX, node.axisY) > .5, `${family.id}/${variant}: translation requires an explicit direction`);
      }
    }
  }
});

test('the twelve added variants differ in both geometry and edge allocation at the smallest and largest base sizes', () => {
  for (const count of [8, 24]) {
    const geometries = new Set(), edgeSets = new Set();
    for (const family of addedFamilies) for (const variant of family.variants) {
      const graph = buildTopology(program(family.id, variant, count));
      assert.equal(graph.nodes.length, count, `${family.id}/${variant}`);
      geometries.add(JSON.stringify(graph.nodes.map(({ x, y, shape, motion, axisX, axisY }) => ({ x, y, shape, motion, axisX, axisY }))));
      edgeSets.add(JSON.stringify(graph.edges.map(e => edgeKey(e.a, e.b)).sort()));
      assert.equal(new Set(graph.edges.map(e => edgeKey(e.a, e.b))).size, graph.edges.length);
    }
    assert.equal(geometries.size, 12, `geometry at count=${count}`);
    assert.equal(edgeSets.size, 12, `edge allocation at count=${count}`);
  }
});

for (const family of addedFamilies) {
  test(`${family.id}: all three forms accept the full growth/inheritance budget and long absolute clocks`, () => {
    for (const variant of family.variants) for (const count of [8, 24]) {
      const operations = Array.from({ length: 4 }, (_, i) => ({ op: 'branch', at: i, count: 3 }));
      const artifact = compileProgram(program(family.id, variant, count, operations, [0, count - 1, count + 11]), {
        seed: 0xFFFFFFFF, inherited, face: faceFixture, provenance: 'rehearsal',
      });
      assert.equal(artifact.summary.nodeCount, count + 18);
      assert.ok(artifact.summary.nodeCount <= 42);
      const work = artifact.create();
      const initial = structuredClone(work.geometry());
      for (const time of [-10, 0, .21, 3, 31, 36000, 1e8]) {
        work.update({ time, signals: { pullX: -1, pullY: 1, coupling: 1, phase: .7 } });
        const frame = validateGeometry(work.geometry());
        assert.equal(frame.nodes.length, count + 18);
        assert.deepEqual(frame.nodes.map(n => n.id), initial.nodes.map(n => n.id));
        assert.deepEqual(frame.ports, initial.ports);
        assert.ok(frame.edges.length <= GEOMETRY_LIMITS.edges);
        assert.ok(frame.surfaces.length <= GEOMETRY_LIMITS.surfaces);
      }
    }
  });

  test(`${family.id}: the four existing structural operations keep their actual effects and stable ports`, () => {
    for (const variant of family.variants) for (const count of [8, 24]) {
      const base = buildTopology(program(family.id, variant, count));
      const existing = new Set(base.edges.map(e => edgeKey(e.a, e.b)));
      let bridge;
      for (let a = 0; a < count && !bridge; a++) for (let b = a + 1; b < count; b++) {
        if (!existing.has(edgeKey(`n${a}`, `n${b}`))) { bridge = { op: 'bridge', a, b }; break; }
      }
      assert.ok(bridge, 'bounded base graph leaves room for meaningful model connections');
      const operations = [
        { op: 'branch', at: 1, count: 3 }, bridge,
        { op: 'close', nodes: [0, count, count + 1] },
        { op: 'membrane', nodes: [1, count, count + 1], tone: 2 },
      ];
      const artifact = compileProgram(program(family.id, variant, count, operations, [count, count + 1, count + 2]));
      assert.equal(artifact.summary.nodeCount, count + 3);
      assert.equal(artifact.summary.edgeCount, base.edges.length + 7);
      assert.equal(artifact.summary.surfaceCount, base.surfaces.length + 1);
      assert.equal(artifact.summary.operationsApplied, 4);
      assert.deepEqual(artifact.create().geometry().ports, [`n${count}`, `n${count + 1}`, `n${count + 2}`]);
    }
  });
}

test('gear rims use shared rigid-group clocks and rack banks have explicit opposing drive directions', () => {
  const gears = buildTopology(program('gear', 'planetary', 24));
  const groups = new Map();
  for (const node of gears.nodes.filter(n => n.motion === 'rotor')) {
    const key = `${node.axisX}/${node.axisY}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }
  assert.equal(groups.size, 3);
  for (const nodes of groups.values()) {
    assert.equal(new Set(nodes.map(n => n.phase)).size, 1);
    assert.equal(new Set(nodes.map(n => n.direction)).size, 1);
  }
  const rack = buildTopology(program('rack', 'opposed', 24));
  assert.ok(rack.nodes.slice(0, 12).every(n => n.direction === 1 && n.axisX === 1 && n.axisY === 0));
  assert.ok(rack.nodes.slice(12).every(n => n.direction === -1 && n.axisX === 1 && n.axisY === 0));
  assert.equal(new Set(rack.nodes.map(n => n.phase)).size, 1);
});
