import test from 'node:test';
import assert from 'node:assert/strict';
import { FAMILIES, compileProgram } from '../src/generation/index.js';
import { validateGeometry } from '../src/contract.js';
import { SPECIMEN_CATALOG, createCatalogSpecimen, catalogOverviewLayout } from '../src/specimen-catalog.js';

test('基础小样目录完整覆盖正式注册家族与变体，不重复、不增加假构形', () => {
  const expected = FAMILIES.flatMap(family => family.variants.map(variant => `${family.id}/${variant}`));
  assert.equal(SPECIMEN_CATALOG.length, expected.length);
  assert.equal(new Set(SPECIMEN_CATALOG.map(entry => entry.id)).size, expected.length);
  assert.deepEqual(SPECIMEN_CATALOG.map(entry => entry.id), expected);
  for (const entry of SPECIMEN_CATALOG) {
    const family = FAMILIES.find(definition => definition.id === entry.family);
    assert.equal(entry.familyTitle, family.title);
    assert.equal(entry.description, family.variantDescriptions[entry.variant]);
    assert.match(entry.variantTitle, /[\u4e00-\u9fff]/u);
    assert.ok(entry.label.includes(entry.familyTitle) && entry.label.includes(entry.variantTitle));
  }
});

test('全部基础小样使用同一中性输入及正式类，保持基础节点和连接，在完整节拍中均合法', () => {
  const signatures = new Set();
  for (const entry of SPECIMEN_CATALOG) {
    const built = createCatalogSpecimen(entry);
    assert.equal(built.seed, 71);
    assert.equal(built.program.count, 20);
    assert.equal(built.program.tempo, .14);
    assert.equal(built.program.openness, .9);
    assert.deepEqual(built.program.operations, []);
    assert.deepEqual(built.face, []);
    assert.deepEqual(built.inherited, []);
    assert.deepEqual(built.provenance, { type: 'rehearsal' });
    assert.equal(built.summary.operationsApplied, 0);
    assert.equal(built.summary.observationUsed, false);

    const actual = built.create();
    const direct = compileProgram(built.program, {
      seed: 71, face: [], inherited: [], provenance: 'rehearsal',
    }).create();
    const first = validateGeometry(actual.geometry());
    assert.equal(first.nodes.length, 20, entry.id);
    signatures.add(JSON.stringify(first));
    // A complete 1 / .14-second cycle also checks the holds and transfers.
    for (const time of [0, .5, 1.8, 3.7, 5.4, 7.2, 9]) {
      actual.update({ time });
      direct.update({ time });
      const frame = validateGeometry(actual.geometry());
      assert.deepEqual(frame, direct.geometry(), entry.id);
      assert.deepEqual(frame.edges, first.edges, entry.id);
      assert.deepEqual(frame.ports, first.ports, entry.id);
    }
  }
  assert.equal(signatures.size, SPECIMEN_CATALOG.length, '每条目录项都必须对应不同的实际基础构形');
});

test('图鉴导出根据条目数增高，54 项及新增的末尾半排都不会裁掉', () => {
  for (const count of [1, 36, 54, 55, SPECIMEN_CATALOG.length]) {
    const layout = catalogOverviewLayout(count);
    const lastRow = Math.floor((count - 1) / layout.columns);
    const lastBottom = layout.top + lastRow * (layout.cellH + layout.gap) + layout.cellH;
    assert.equal(layout.rows, Math.ceil(count / layout.columns));
    assert.ok(lastBottom < layout.footerY && layout.footerY < layout.height);
    assert.ok(layout.left + layout.columns * layout.cellW + (layout.columns - 1) * layout.gap <= layout.width);
  }
  assert.ok(catalogOverviewLayout(54).height > catalogOverviewLayout(36).height);
  assert.throws(() => catalogOverviewLayout(0), /正整数/);
});

test('带轴向的中文名称对应实际机构：竖轨只纵向往返、梯架只横向往返', () => {
  for (const [id, title, fixedCoordinate, movingCoordinate] of [
    ['chain/zigzag', '竖轨往返', 'x', 'y'],
    ['mesh/ladder', '双列梯架', 'y', 'x'],
    ['weave/pleated', '竖向折轨', 'x', 'y'],
  ]) {
    const entry = SPECIMEN_CATALOG.find(candidate => candidate.id === id);
    assert.equal(entry.variantTitle, title);
    const work = createCatalogSpecimen(entry).create();
    const before = structuredClone(work.geometry().nodes);
    let excursion = 0;
    for (let time = .25; time <= 7.25; time += .25) {
      work.update({ time });
      work.geometry().nodes.forEach((node, index) => {
        assert.equal(node[fixedCoordinate], before[index][fixedCoordinate], id);
        excursion = Math.max(excursion, Math.abs(node[movingCoordinate] - before[index][movingCoordinate]));
      });
    }
    assert.ok(excursion > .05, `${id} 必须有对应方向的可见行程`);
  }
});

test('目录入口不能注入额外生成操作或伪造不存在的基础构形', () => {
  const entry = SPECIMEN_CATALOG[0];
  const injected = createCatalogSpecimen({ ...entry, family: 'branch', variant: 'tree',
    operations: [{ op: 'branch', at: 0, count: 3 }] });
  assert.equal(injected.program.family, entry.family);
  assert.equal(injected.program.variant, entry.variant);
  assert.deepEqual(injected.program.operations, []);
  assert.throws(() => createCatalogSpecimen({ id: 'invented/form' }), /不存在/);
});
