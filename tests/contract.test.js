import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG } from '../src/artworks/catalog.js';
import { PROTOCOL_VERSION, GEOMETRY_LIMITS, validateGeometry } from '../src/contract.js';

const neutral = { pullX: 0, pullY: 0, coupling: 0, phase: 0 };
const inherited = [
  { x: -0.4, y: 0.2, r: 0.03, tone: 1, shape: 'circle' },
  { x: 0.1, y: -0.6, r: 0.02, tone: 2, shape: 'square' },
];

function minimalFrame() {
  return {
    nodes: [
      { id: 'a', x: 0, y: 0, r: 0.1, shape: 'circle', tone: 0, rings: 2 },
      { id: 'b', x: 0.5, y: 0, r: 0.05, shape: 'square', tone: 1, rings: 3 },
      { id: 'c', x: 0, y: 0.5, r: 0.02, shape: 'circle', tone: 2, rings: 1 },
    ],
    edges: [{ a: 'a', b: 'b' }],
    surfaces: [{ ids: ['a', 'b', 'c'], tone: 1, alpha: 0.12 }],
    orbits: [{ x: 0, y: 0, rx: 0.2, ry: 0.3 }],
    ports: ['b', 'c'],
  };
}

for (const entry of CATALOG) {
  test(`${entry.id}: 多种种子、时刻及编排信号都遵守几何协议与稳定拓扑`, () => {
    const signals = [neutral,
      { pullX: 1, pullY: -1, coupling: 1, phase: Math.PI },
      { pullX: -1, pullY: 1, coupling: 0.45, phase: -Math.PI },
      { pullX: 0.3, pullY: 0.8, coupling: 0.75, phase: 1.4 },
    ];
    for (const seed of [0, 1, 72, 90210, 0xFFFFFFFF, 'visitor-A']) {
      const instance = new entry.Class({ seed, inherited });
      const first = validateGeometry(instance.geometry());
      const nodeIds = first.nodes.map(({ id }) => id);
      for (const time of [-5, 0, 0.016, 0.5, 12, 51, 300, 36000]) {
        for (const signal of signals) {
          instance.update({ time, dt: 1 / 60, signals: signal });
          const geometry = validateGeometry(instance.geometry());
          assert.deepEqual(geometry.nodes.map(({ id }) => id), nodeIds);
          assert.deepEqual(geometry.ports, first.ports);
          assert.ok(geometry.nodes.length >= 20 && geometry.nodes.length <= 35);
          assert.ok(geometry.nodes.every(({ x, y }) => Math.abs(x) < 1.25 && Math.abs(y) < 1.25));
          assert.ok(geometry.nodes.length <= GEOMETRY_LIMITS.nodes);
          assert.equal(geometry.ports.length, 4);
        }
      }
    }
  });

  test(`${entry.id}: 同种子和绝对时钟可复现，跳帧不改变状态`, () => {
    const first = new entry.Class({ seed: 813, inherited });
    const second = new entry.Class({ seed: 813, inherited });
    first.update({ time: 14.2, signals: neutral });
    for (const time of [0, 0.1, 0.5, 3, 8, 14.2]) second.update({ time, dt: 99, signals: neutral });
    assert.deepEqual(first.geometry(), second.geometry());
    second.update({ time: 8, signals: neutral });
    second.update({ time: 14.2, signals: neutral });
    assert.deepEqual(first.geometry(), second.geometry());
    const different = new entry.Class({ seed: 814, inherited });
    different.update({ time: 14.2, signals: neutral });
    assert.notDeepEqual(first.geometry(), different.geometry());
  });

  test(`${entry.id}: 编排信号实际改变运动，中性信号恢复独立作品`, () => {
    const instance = new entry.Class({ seed: 8 });
    instance.update({ time: 9, signals: neutral });
    const original = structuredClone(instance.geometry());
    instance.update({ time: 9, signals: { pullX: 0.5, pullY: -0.7, coupling: 0.8, phase: 1 } });
    assert.notDeepEqual(instance.geometry().nodes, original.nodes);
    instance.update({ time: 9, signals: neutral });
    assert.deepEqual(instance.geometry(), original);
  });

  test(`${entry.id}: 保存与恢复包含种子、时钟、信号和继承材料`, () => {
    const instance = new entry.Class({ seed: 892, inherited });
    instance.update({ time: 18.98, signals: { pullX: -0.4, pullY: 0.9, coupling: 0.2, phase: 0.75 } });
    const state = JSON.parse(JSON.stringify(instance.exportState()));
    const recovered = new entry.Class({ seed: 2 });
    recovered.importState(state);
    assert.deepEqual(recovered.geometry(), instance.geometry());
    assert.deepEqual(recovered.exportState(), instance.exportState());
    for (const work of [instance, recovered]) work.update({ time: 22.12, signals: neutral });
    assert.deepEqual(recovered.geometry(), instance.geometry());
    assert.equal(instance.geometry().nodes.filter(({ id }) => id.startsWith('inherited-')).length, 2);
    state.inherited[0].x = 100;
    assert.notEqual(recovered.exportState().inherited[0].x, 100);
    assert.throws(() => recovered.importState({ version: 9 }), /作品状态/);
  });

  test(`${entry.id}: 初始化约束不允许无效输入污染几何`, () => {
    const instance = new entry.Class({ seed: 'input', inherited: Array.from({ length: 99 }, () => ({
      x: Infinity, y: -900, r: 19, tone: 99, shape: 'script',
    })) });
    instance.update({ time: NaN, signals: { pullX: Infinity, pullY: 8, phase: Infinity, coupling: 999 } });
    const geometry = validateGeometry(instance.geometry());
    assert.equal(geometry.nodes.filter(({ id }) => id.startsWith('inherited-')).length, 6);
    assert.ok(geometry.nodes.length <= 35);
  });
}

test('三件参考类拥有不同的拓扑与运动机制', () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(CATALOG.length, 3);
  const [orbit, traverse, membrane] = CATALOG.map(({ Class }) => new Class({ seed: 1 }).geometry());
  assert.ok(orbit.orbits.length > 0);
  assert.equal(traverse.orbits.length, 0);
  assert.ok(traverse.nodes.filter(({ shape }) => shape === 'square').length >= 9);
  assert.ok(membrane.surfaces.some(({ ids }) => ids.length === 12));
  assert.notDeepEqual(orbit.edges, membrane.edges);
});

test('校验器返回深拷贝并补全可选连杆类型', () => {
  const input = minimalFrame();
  const output = validateGeometry(input);
  assert.equal(output.edges[0].kind, 'rod');
  output.nodes[0].x = 1;
  output.surfaces[0].ids[0] = 'b';
  assert.equal(input.nodes[0].x, 0);
  assert.equal(input.surfaces[0].ids[0], 'a');
});

const invalidCases = [
  ['非有限坐标', (frame) => { frame.nodes[0].x = NaN; }],
  ['非数值坐标', (frame) => { frame.nodes[0].y = '1'; }],
  ['超出局部坐标', (frame) => { frame.nodes[0].x = 2.01; }],
  ['非法半径', (frame) => { frame.nodes[0].r = 0.26; }],
  ['非法色调', (frame) => { frame.nodes[0].tone = 0.5; }],
  ['非法环数量', (frame) => { frame.nodes[0].rings = 5; }],
  ['重复节点', (frame) => { frame.nodes[1].id = 'a'; }],
  ['不安全 ID', (frame) => { frame.nodes[0].id = '__proto__'; }],
  ['悬空连接', (frame) => { frame.edges[0].b = 'missing'; }],
  ['自连接', (frame) => { frame.edges[0].b = 'a'; }],
  ['重复面节点', (frame) => { frame.surfaces[0].ids = ['a', 'b', 'a']; }],
  ['面不透明度超限', (frame) => { frame.surfaces[0].alpha = 0.3; }],
  ['悬空面节点', (frame) => { frame.surfaces[0].ids[0] = 'missing'; }],
  ['面节点预算', (frame) => { frame.surfaces[0].ids = Array(33).fill('a'); }],
  ['重复端口', (frame) => { frame.ports = ['a', 'a']; }],
  ['悬空端口', (frame) => { frame.ports = ['missing']; }],
  ['非有限轨道', (frame) => { frame.orbits[0].rotation = Infinity; }],
  ['轨道半径超限', (frame) => { frame.orbits[0].rx = 9; }],
  ['节点预算', (frame) => { frame.nodes = Array(65).fill(frame.nodes[0]); }],
  ['边预算', (frame) => { frame.edges = Array(GEOMETRY_LIMITS.edges + 1).fill(frame.edges[0]); }],
  ['面预算', (frame) => { frame.surfaces = Array(13).fill(frame.surfaces[0]); }],
  ['轨道预算', (frame) => { frame.orbits = Array(25).fill(frame.orbits[0]); }],
  ['端口预算', (frame) => { frame.ports = Array(9).fill('a'); }],
  ['未知顶层字段', (frame) => { frame.script = 'code'; }],
  ['未知节点字段', (frame) => { frame.nodes[0].image = 'https://external.example/image'; }],
  ['稀疏数组', (frame) => { delete frame.nodes[1]; }],
  ['数组额外字段', (frame) => { frame.nodes.extra = []; }],
  ['读取访问器', (frame) => { Object.defineProperty(frame.nodes[0], 'x', { get() { throw new Error('getter ran'); } }); }],
  ['数组访问器', (frame) => { Object.defineProperty(frame.nodes, '0', { get() { throw new Error('getter ran'); } }); }],
];

for (const [name, mutate] of invalidCases) {
  test(`拒绝 ${name}`, () => {
    const frame = minimalFrame();
    mutate(frame);
    assert.throws(() => validateGeometry(frame), /几何协议 v1/);
  });
}
