import { FAMILIES, PROGRAM_VERSION, compileProgram } from './generation/index.js';

// Display names describe the existing compiler's mechanisms. The inventory and
// descriptions remain owned by FAMILIES, rather than a second list of shapes.
const VARIANT_TITLES = Object.freeze({
  radial: { sun: '单轴分度', paired: '双轴反转', eclipse: '偏心扫转' },
  chain: { spine: '回路输送', zigzag: '竖轨往返', suspended: '悬链开合' },
  ring: { necklace: '弦线单环', rosette: '长短辐盘', nested: '内外反转' },
  branch: { tree: '二叉杆架', fan: '三扇连杆', forked: '对向叉架' },
  mesh: { triangulated: '三角撑网', ladder: '双列梯架', lattice: '逐排锁存' },
  weave: { ribbon: '双带输送', braid: '三相编带', pleated: '竖向折轨' },
  islands: { triad: '三轮分区', archipelago: '四轮错径', satellites: '中心与卫轮' },
  bridge: { twin: '并列单桥', offset: '错位双桥', relay: '中继双环' },
  gear: { planetary: '中央与侧轮', differential: '差动桥架', escapement: '分度棘爪' },
  rack: { single: '单列滑架', opposed: '对向双列', transfer: '直角换向' },
  switchboard: { bus: '总线分配', matrix: '行列切换', crossbar: '四边交换' },
  register: { serial: '逐站输送', parallel: '三路锁存', cascade: '阶梯级联' },
  simplicial: { truss: '三角共边', tetrahedral: '四面棱架', truncated: '截角撑网' },
  cellular: { hexagonal: '蜂巢共边', irregular: '不规则胞格', dual: '胞腔对偶' },
  aperture: { frame: '贯穿孔隙', double: '双孔桥接', slit: '边界裂缝' },
  fold: { accordion: '交替折面', fanfold: '扇状折面', layers: '错位层片' },
  lattice3d: { box: '前后盒架', prism: '斜切棱柱', stack: '贯穿层架' },
  junction: { tree: '无环分叉', rejoined: '分叉重联', bottleneck: '瓶颈细桥' },
});

export const SPECIMEN_CATALOG = Object.freeze(FAMILIES.flatMap(family =>
  family.variants.map(variant => {
    const variantTitle = VARIANT_TITLES[family.id]?.[variant];
    if (!variantTitle) throw new Error(`基础小样缺少名称：${family.id}/${variant}`);
    return Object.freeze({
      id: `${family.id}/${variant}`,
      family: family.id,
      familyTitle: family.title,
      variant,
      variantTitle,
      label: `${family.title} · ${variantTitle}`,
      description: family.variantDescriptions[variant],
    });
  }),
));

/** Every row, including the final partial row, has room in the exported sheet. */
export function catalogOverviewLayout(count = SPECIMEN_CATALOG.length) {
  if (!Number.isInteger(count) || count < 1) throw new Error('图鉴总览数量必须是正整数');
  const columns = 6, cellW = 348, cellH = 307, gap = 7, left = 22, top = 127;
  const rows = Math.ceil(count / columns), footerY = top + rows * (cellH + gap) + 9;
  return { width: 2160, height: footerY + 20, columns, rows, cellW, cellH, gap, left, top, footerY };
}

/** Compile an unmodified base form with the same input for every catalogue tile.
 * This is an explicit rehearsal, with no face observation or model invocation.
 * Return the normal compiler artifact so previews use the production class.
 */
export function createCatalogSpecimen(entry) {
  const definition = SPECIMEN_CATALOG.find(candidate => candidate.id === entry?.id);
  if (!definition) throw new Error('基础小样目录中不存在此条目');
  return compileProgram({
    version: PROGRAM_VERSION,
    family: definition.family,
    variant: definition.variant,
    count: 20,
    tempo: 0.14,
    openness: 0.9,
    operations: [],
  }, {
    seed: 71,
    face: [],
    inherited: [],
    provenance: 'rehearsal',
  });
}
