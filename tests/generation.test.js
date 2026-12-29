import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGeometry, GEOMETRY_LIMITS } from '../src/contract.js';
import {
  PROGRAM_VERSION, PROGRAM_SCHEMA, FAMILIES, validateProgram, validateFace, validateInherited,
  compileProgram, createGeneratedWork, makeProgram,
} from '../src/generation/index.js';

const neutral = { pullX: 0, pullY: 0, coupling: 0, phase: 0 };
const world = { pullX: 1, pullY: -1, coupling: 1, phase: 1.4 };
const face = (width = 0.65, height = 0.85) => Array.from({ length: 32 }, (_, i) => ({
  x: Math.cos(i / 32 * Math.PI * 2) * width,
  y: Math.sin(i / 32 * Math.PI * 2) * height,
}));
const base = (family = 'branch', variant = 'tree', extra = {}) => ({
  version: 1, family, variant, count: 20, operations: [], ...extra,
});
const fragments = Array.from({ length: 6 }, (_, i) => ({
  id: `old-${i}`, from: 'previous', x: (i - 3) / 5, y: i / 10,
  r: 0.03, shape: i % 2 ? 'square' : 'circle', tone: i % 4,
}));

test('各家族在三秒内有可读的内部运动，而非仅浮点数变化', () => {
  // 100 CSS pixels per local unit approximates a small work in a 1080p C
  // composition. B's solo preview is larger. Track excursions throughout the
  // interval so a completed oscillation cannot masquerade as a still frame.
  const localPixels = 100;
  for (const family of FAMILIES) for (const variant of family.variants) {
    for (const seed of [49, 1013904226, 3668339987]) for (const start of [0, 9, 91, 3500]) {
      const work = createGeneratedWork(base(family.id, variant, { count: 22, tempo: .14 }), { seed });
      work.update({ time: start, signals: neutral });
      const before = structuredClone(work.geometry().nodes), excursions = before.map(() => 0);
      for (let offset = .25; offset <= 3; offset += .25) {
        work.update({ time: start + offset, signals: neutral });
        work.geometry().nodes.forEach((node, index) => {
          excursions[index] = Math.max(excursions[index],
            Math.hypot(node.x - before[index].x, node.y - before[index].y) * localPixels);
        });
      }
      const meanPixels = excursions.reduce((a, b) => a + b, 0) / excursions.length;
      assert.ok(meanPixels >= 5, `${family.id}/${variant} seed=${seed} t=${start}: ${meanPixels.toFixed(2)}px`);
      assert.deepEqual(work.geometry().nodes.map(node => node.id), before.map(node => node.id));
    }
  }
});

test('现有链与花环即使选最慢节奏，五秒内也形成可辨位移', () => {
  for (const [family, variant, count] of [['chain', 'spine', 22], ['ring', 'rosette', 20]]) {
    for (const start of [0, 31, 3239]) {
      const work = createGeneratedWork(base(family, variant, { count, tempo: .03 }), { seed: 1013904226 });
      work.update({ time: start });
      const before = structuredClone(work.geometry().nodes), excursions = before.map(() => 0);
      // A mechanism may return to its starting detent; measure its whole
      // stroke rather than incorrectly treating equal endpoints as no motion.
      for (let offset = .25; offset <= 5; offset += .25) {
        work.update({ time: start + offset });
        work.geometry().nodes.forEach((node, index) => {
          excursions[index] = Math.max(excursions[index], Math.hypot(node.x - before[index].x, node.y - before[index].y) * 100);
        });
      }
      const meanPixels = excursions.reduce((sum, value) => sum + value, 0) / before.length;
      assert.ok(meanPixels >= 5, `${family} slow t=${start}: ${meanPixels.toFixed(2)}px`);
    }
  }
});

for (const family of FAMILIES) {
  test(`${family.title}：三个变体、多种子、最大结构操作与继承在长时钟下遵守协议`, () => {
    const variantSignatures = new Set();
    for (const variant of family.variants) {
      variantSignatures.add(JSON.stringify(compileProgram(base(family.id, variant)).create().geometry()));
      for (const count of [8, 16, 24]) for (const seed of [0, 71, 0xFFFFFFFF]) {
        const program = base(family.id, variant, { count, openness: 1, tempo: 0.3,
          operations: Array.from({ length: 4 }, (_, i) => ({ op: 'branch', at: i, count: 3 })),
          ports: [0, count - 1, count + 11],
        });
        const artifact = compileProgram(program, { seed, face: seed ? face() : [], inherited: fragments });
        const work = artifact.create();
        const first = validateGeometry(work.geometry());
        assert.equal(first.nodes.length, count + 18);
        for (const time of [-10, 0, 0.016, 5.7, 93, 36000, 1e8]) {
          for (const signals of [neutral, world, { pullX: -1, pullY: 1, coupling: 0.5, phase: -Math.PI }]) {
            work.update({ time, dt: 999, signals });
            const frame = validateGeometry(work.geometry());
            assert.deepEqual(frame.nodes.map(n => n.id), first.nodes.map(n => n.id));
            assert.deepEqual(frame.ports, first.ports);
            assert.deepEqual(frame.edges, first.edges);
            assert.ok(frame.nodes.length <= GEOMETRY_LIMITS.nodes);
            assert.ok(frame.edges.length <= GEOMETRY_LIMITS.edges);
            assert.ok(frame.surfaces.length <= GEOMETRY_LIMITS.surfaces);
            assert.ok(frame.nodes.every(n => Math.abs(n.x) <= 2 && Math.abs(n.y) <= 2));
          }
        }
      }
    }
    assert.equal(variantSignatures.size, 3, '变体必须改变实际构形');
  });

  test(`${family.title}：独立小样与世界使用同类同种子，外部信号可逆且时间可跳转`, () => {
    const artifact = compileProgram(base(family.id, family.variants[0]), { seed: 49, face: face() });
    const specimen = new artifact.Class({ seed: 49 });
    const incorporated = artifact.create({ seed: 49 });
    specimen.update({ time: 29, signals: neutral });
    for (const time of [0, 0.1, 0.3, 10, 29]) incorporated.update({ time, dt: 9000, signals: neutral });
    assert.deepEqual(incorporated.geometry(), specimen.geometry());
    const still = structuredClone(specimen.geometry());
    incorporated.update({ time: 29, signals: world });
    assert.notDeepEqual(incorporated.geometry().nodes, still.nodes);
    incorporated.update({ time: 29, signals: neutral });
    assert.deepEqual(incorporated.geometry(), still);
    specimen.update({ time: 0 });
    assert.notDeepEqual(specimen.geometry().nodes, still.nodes, '中性信号下本体持续运动');
    const anotherSeed = compileProgram(artifact.program, { seed: 50, face: face() }).create();
    assert.notDeepEqual(anotherSeed.geometry(), specimen.geometry());
  });
}

test('四种操作改变节点、连通分量、独立回路、膜面，而不是仅替换参数', () => {
  const tree = compileProgram(base());
  const grown = compileProgram(base('branch', 'tree', { operations: [{ op: 'branch', at: 3, count: 3 }] }));
  assert.equal(grown.summary.nodeCount, tree.summary.nodeCount + 3);
  assert.equal(grown.summary.edgeCount, tree.summary.edgeCount + 3);
  assert.equal(grown.summary.independentCycles, tree.summary.independentCycles);
  const closed = compileProgram(base('branch', 'tree', { operations: [{ op: 'close', nodes: [3, 7, 8] }] }));
  assert.equal(closed.summary.independentCycles, tree.summary.independentCycles + 1);
  const membrane = compileProgram(base('branch', 'tree', { operations: [{ op: 'membrane', nodes: [0, 1, 3], tone: 3 }] }));
  assert.equal(membrane.summary.surfaceCount, tree.summary.surfaceCount + 1);
  const islands = compileProgram(base('islands', 'triad', { count: 18 }));
  const joined = compileProgram(base('islands', 'triad', { count: 18, operations: [{ op: 'bridge', a: 0, b: 6 }] }));
  assert.equal(islands.summary.components, 3);
  assert.equal(joined.summary.components, 2);
  assert.equal(joined.summary.edgeCount, islands.summary.edgeCount + 1);
});

test('操作按序执行，后来操作可以引用新增节点，端口对应最终图结构', () => {
  const artifact = compileProgram(base('branch', 'tree', { operations: [
    { op: 'branch', at: 0, count: 2 },
    { op: 'branch', at: 20, count: 1 },
    { op: 'bridge', a: 21, b: 22 },
    { op: 'membrane', nodes: [0, 20, 21], tone: 1 },
  ], ports: [20, 21, 22] }));
  const frame = artifact.create().geometry();
  assert.equal(frame.nodes.length, 23);
  assert.deepEqual(frame.ports, ['n20', 'n21', 'n22']);
  assert.ok(frame.edges.some(e => e.a === 'n20' && e.b === 'n22'));
  assert.throws(() => validateProgram(base('branch', 'tree', { operations: [
    { op: 'bridge', a: 21, b: 22 }, { op: 'branch', at: 0, count: 3 },
  ] })), /operations/);
});

test('重复或没有结构作用的操作会失败，而非伪装成生成成功', () => {
  assert.throws(() => validateProgram(base('branch', 'tree', { operations: [{ op: 'bridge', a: 0, b: 1 }] })), /已经存在/);
  assert.throws(() => validateProgram(base('ring', 'necklace', { count: 8,
    operations: [{ op: 'close', nodes: [0, 1, 2, 3, 4, 5, 6, 7] }] })), /已经存在/);
  assert.throws(() => validateProgram(base('branch', 'tree', { operations: [
    { op: 'membrane', nodes: [0, 1, 3], tone: 1 }, { op: 'membrane', nodes: [3, 1, 0], tone: 2 },
  ] })), /膜面已经存在/);
});

test('宿主使用32个观测点的比例和轮廓，改变脸形会改变同程序同种子的几何', () => {
  const program = base('mesh', 'triangulated');
  const absent = compileProgram(program, { seed: 91 });
  const narrow = compileProgram(program, { seed: 91, face: face(0.45, 0.90) });
  const wide = compileProgram(program, { seed: 91, face: face(0.90, 0.60) });
  assert.equal(absent.summary.observationUsed, false);
  assert.equal(narrow.summary.observationUsed, true);
  assert.notDeepEqual(narrow.create().geometry().nodes, wide.create().geometry().nodes);
  assert.notDeepEqual(narrow.create().geometry().nodes, absent.create().geometry().nodes);
  assert.deepEqual(narrow.create().geometry().edges, wide.create().geometry().edges);
  const sourceFace = face();
  const copy = validateFace(sourceFace);
  copy[0].x = 0;
  assert.notEqual(sourceFace[0].x, copy[0].x);
  for (const invalid of [face().slice(0, 31), [...face(), { x: 0, y: 0 }],
    Array.from({ length: 32 }, () => ({ x: 0, y: 0 })),
    face().map((p, i) => i ? p : { x: NaN, y: 0 }),
    face().map((p, i) => i ? p : { x: 3, y: 0 }),
    face().map(p => ({ ...p, emotion: 'calm' }))]) assert.throws(() => validateFace(invalid), /face/);
});

test('继承材料成为有来源档案的真实节点和连接，且不改变稳定端口', () => {
  const original = compileProgram(base(), { seed: 1 });
  const continued = compileProgram(base(), { seed: 1, inherited: fragments });
  assert.equal(continued.summary.nodeCount, original.summary.nodeCount + 6);
  assert.equal(continued.summary.edgeCount, original.summary.edgeCount + 6);
  assert.deepEqual(continued.inherited, fragments);
  assert.deepEqual(continued.create().geometry().ports, original.create().geometry().ports);
  assert.throws(() => validateInherited([...fragments, fragments[0]]), /inherited/);
  assert.throws(() => validateInherited([{ x: Infinity, y: 0 }]), /inherited/);
  assert.throws(() => validateInherited([{ x: 0, y: 0, shape: 'script' }]), /shape/);
});

test('快照恢复绝对时间、种子及系统信号；拒绝不同构形的快照', () => {
  const artifact = compileProgram(makeProgram(13), { seed: 13, face: face(), inherited: fragments });
  const original = artifact.create();
  original.update({ time: 145.5, signals: world });
  const state = JSON.parse(JSON.stringify(original.exportState()));
  const restoredArtifact = compileProgram(artifact.program, { seed: artifact.seed, face: artifact.face, inherited: artifact.inherited });
  const restored = restoredArtifact.create().importState(state);
  assert.deepEqual(restored.geometry(), original.geometry());
  assert.throws(() => compileProgram(base()).create().importState(state), /状态无效/);
  assert.throws(() => restored.importState({ ...state, time: NaN }), /状态无效/);
  assert.throws(() => restored.update({ time: Infinity }), /有限秒数/);
});

test('规则来源与宿主编译源码分别归档，默认绝不声称模型创作', () => {
  assert.equal(PROGRAM_VERSION, 1);
  assert.deepEqual(PROGRAM_SCHEMA.properties.family.enum, FAMILIES.map(f => f.id));
  const program = makeProgram(388);
  assert.deepEqual(program, makeProgram(388));
  const unattributed = compileProgram(program);
  assert.equal(unattributed.provenance.type, 'unattributed');
  for (const type of ['rehearsal', 'fallback', 'model', 'imported']) {
    const artifact = compileProgram(program, { provenance: { type, model: 'test-only', requestId: 'case-1' } });
    assert.equal(artifact.summary.provenance.type, type);
    assert.deepEqual(JSON.parse(artifact.ruleSource), artifact.program);
    assert.match(artifact.source, /class TransientTopologyWork extends GeometryWork/);
    assert.match(artifact.source, /const COMPILED_GRAPH =/);
    assert.match(artifact.source, /Host-compiled structure program/);
    assert.match(artifact.source, new RegExp(`"type": "${type}"`));
  }
  assert.throws(() => compileProgram(program, { provenance: 'pretend-ai' }), /规则来源/);
  assert.deepEqual(createGeneratedWork(program, { seed: 33 }).geometry(), compileProgram(program, { seed: 33 }).create().geometry());
});

test('程序输入有严格预算、类型、引用和家族配对校验，源码字段不被执行', () => {
  const invalid = [
    null, {}, { ...base(), version: 2 }, { ...base(), family: 'unknown' },
    { ...base(), variant: 'sun' }, { ...base(), count: 7 }, { ...base(), count: 25 },
    { ...base(), count: 8.5 }, { ...base(), tempo: null }, { ...base(), tempo: Infinity },
    { ...base(), openness: 0.1 }, { ...base(), operations: new Array(2) },
    { ...base(), operations: Array.from({ length: 5 }, () => ({ op: 'branch', at: 0, count: 1 })) },
    { ...base(), operations: [{ op: 'branch', at: -1, count: 1 }] },
    { ...base(), operations: [{ op: 'branch', at: 0, count: 4 }] },
    { ...base(), operations: [{ op: 'bridge', a: 1, b: 1 }] },
    { ...base(), operations: [{ op: 'close', nodes: [0, 0, 1] }] },
    { ...base(), operations: [{ op: 'membrane', nodes: [0, 1, 3], tone: 4 }] },
    { ...base(), operations: [{ op: 'execute', source: 'globalThis.GENERATION_EXECUTED = true' }] },
    { ...base(), source: 'globalThis.GENERATION_EXECUTED = true' },
    { ...base(), ports: [999] }, { ...base(), ports: [0, 0] }, { ...base(), ports: [] },
  ];
  for (const input of invalid) assert.throws(() => validateProgram(input), /结构程序/);
  let getterCalled = false;
  const getter = { ...base() };
  Object.defineProperty(getter, 'tempo', { enumerable: true, get() { getterCalled = true; return 0.1; } });
  assert.throws(() => validateProgram(getter), /访问器/);
  assert.equal(getterCalled, false);
  const inheritedObject = Object.assign(Object.create({ injected: true }), base());
  assert.throws(() => validateProgram(inheritedObject), /普通对象/);
  assert.equal(globalThis.GENERATION_EXECUTED, undefined);
  for (const seed of [-1, 0x100000000, '13', NaN]) assert.throws(() => compileProgram(base(), { seed }), /种子/);
});

test('返回程序和源输入不会作为可变共享运行状态', () => {
  const raw = base('branch', 'tree', { operations: [{ op: 'branch', at: 0, count: 1 }] });
  const artifact = compileProgram(raw, { seed: 2 });
  const before = structuredClone(artifact.create().geometry());
  raw.operations[0].count = 3;
  artifact.program.operations[0].count = 2;
  assert.deepEqual(artifact.create().geometry(), before);
});
