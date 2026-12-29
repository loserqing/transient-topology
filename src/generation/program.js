export const PROGRAM_VERSION = 1;

export const FAMILIES = Object.freeze([
  { id: 'radial', title: '核辐', variants: ['sun', 'paired', 'eclipse'],
    description: '共同轴心驱动的径向杆件', variantDescriptions: {
      sun: '单轴辐条分度转动，推进后停驻', paired: '双轴反向传动，两组辐条相互牵接', eclipse: '偏心长短辐条连续扫转',
    } },
  { id: 'chain', title: '链列', variants: ['spine', 'zigzag', 'suspended'],
    description: '连续杆链沿固定轨迹输送、往返或开合', variantDescriptions: {
      spine: '弯曲主链沿直角回路输送', zigzag: '折线方形关节沿竖直导轨往返', suspended: '悬链围绕上方固定支点开闭',
    } },
  { id: 'ring', title: '闭环', variants: ['necklace', 'rosette', 'nested'],
    description: '闭合轮廓的同轴转动机构', variantDescriptions: {
      necklace: '带跨径弦的单环匀速转动', rosette: '交替长短径的辐盘分度停驻', nested: '内外两环沿各自轴心反向转动',
    } },
  { id: 'branch', title: '分枝', variants: ['tree', 'fan', 'forked'],
    description: '分级杆件、扇形连杆或对向滑动的叉架', variantDescriptions: {
      tree: '二叉层级杆架围绕底部支点开合', fan: '三扇区连杆交替开合', forked: '中央脊柱两侧的叉架对向平移',
    } },
  { id: 'mesh', title: '膜网', variants: ['triangulated', 'ladder', 'lattice'],
    description: '带膜面的规则桁架与滑轨网格', variantDescriptions: {
      triangulated: '三角撑杆网整体分度转动', ladder: '双列梯架沿水平导轨往返', lattice: '方形格点逐排进行两位锁存',
    } },
  { id: 'weave', title: '编织带', variants: ['ribbon', 'braid', 'pleated'],
    description: '两至三条带状传送机构', variantDescriptions: {
      ribbon: '双带以相反相位沿直角回路输送', braid: '三带按三相节拍依次输送', pleated: '折叠双轨在竖直方向对向往返',
    } },
  { id: 'islands', title: '分区群岛', variants: ['triad', 'archipelago', 'satellites'],
    description: '多个独立轴心组成的机械分区', variantDescriptions: {
      triad: '三个等径轮组分别转动', archipelago: '四个大小交替的反向轮组', satellites: '中心轮组与四个外围轮组分区转动',
    } },
  { id: 'bridge', title: '双区桥接', variants: ['twin', 'offset', 'relay'],
    description: '两组反向轮环以杆件或中继锁存器传动', variantDescriptions: {
      twin: '并列双环以单杆相连', offset: '错位双环由双杆与膜面桥接', relay: '双环经过中央两位中继相连',
    } },
  { id: 'gear', title: '齿轮组', variants: ['planetary', 'differential', 'escapement'],
    description: '多轴轮盘、差动桥架和间歇擒纵机构', variantDescriptions: {
      planetary: '中央轮盘与两侧小轮反向传动', differential: '左右轮组通过中央差动桥架耦合', escapement: '单个分度轮盘与侧置开合棘爪交替动作',
    } },
  { id: 'rack', title: '齿条', variants: ['single', 'opposed', 'transfer'],
    description: '带齿滑架的直线往返与直角换向', variantDescriptions: {
      single: '固定导轨上的单列齿架整体往返', opposed: '上下两列齿架沿平行导轨对向运动', transfer: '水平与竖直齿架以直角连杆换向',
    } },
  { id: 'switchboard', title: '交换阵列', variants: ['bus', 'matrix', 'crossbar'],
    description: '触点沿总线、矩阵或交叉开关分配连接', variantDescriptions: {
      bus: '固定主总线向多排两位触点分配支路', matrix: '正交触点矩阵按行列节拍切换', crossbar: '四边触点阵列以跨场连线成对交换',
    } },
  { id: 'register', title: '寄存机构', variants: ['serial', 'parallel', 'cascade'],
    description: '有顺序、有停驻的机械存取单元', variantDescriptions: {
      serial: '单条串行链的存取单元逐站输送', parallel: '三个并行通道以错相锁存共同推进', cascade: '阶梯级联单元在水平和竖直方向交替锁存',
    } },
  { id: 'simplicial', title: '三角复形', variants: ['truss', 'tetrahedral', 'truncated'],
    description: '三角单元共边、跨接并形成棱面投影', variantDescriptions: {
      truss: '连续三角共边形成带状桁架', tetrahedral: '四面棱架的平面投影与附接单元', truncated: '截角轮廓与内部三角撑杆交替连接',
    } },
  { id: 'cellular', title: '胞腔网络', variants: ['hexagonal', 'irregular', 'dual'],
    description: '多边形胞腔与它们的邻接关系', variantDescriptions: {
      hexagonal: '六边形胞腔共边排列', irregular: '不等宽多边格以共享边连接', dual: '把蜂巢胞腔中心作为节点，按共边邻接连线',
    } },
  { id: 'aperture', title: '孔隙框架', variants: ['frame', 'double', 'slit'],
    description: '围绕空隙组织边界、桥接与断口', variantDescriptions: {
      frame: '内外多边边界围出贯穿空隙', double: '两个有孔框架通过细桥相连', slit: '打开边界形成狭缝与两端接点',
    } },
  { id: 'fold', title: '折面', variants: ['accordion', 'fanfold', 'layers'],
    description: '折线与面片沿实际关节错相开合', variantDescriptions: {
      accordion: '连续折面呈现交替折向', fanfold: '扇状折面围绕共同接点分区开合', layers: '错位层片以穿层杆件连接',
    } },
  { id: 'lattice3d', title: '空间棱架', variants: ['box', 'prism', 'stack'],
    description: '棱柱、盒架与层间连接的二维投影', variantDescriptions: {
      box: '前后盒框以对应棱边贯通', prism: '斜切棱柱的三角面与纵向棱边', stack: '多层框架以贯穿支路相连',
    } },
  { id: 'junction', title: '分合网络', variants: ['tree', 'rejoined', 'bottleneck'],
    description: '分叉、重联和瓶颈改变路径与连通关系', variantDescriptions: {
      tree: '无闭环的分叉树向多个端点分配路径', rejoined: '分支重新汇合，形成可替代的闭合路径', bottleneck: '两片网络仅经细桥相连',
    } },
].map(family => Object.freeze({ ...family, variants: Object.freeze(family.variants),
  variantDescriptions: Object.freeze(family.variantDescriptions) })));

const index = { type: 'integer', minimum: 0, maximum: 63 };
const list = { type: 'array', items: index, minItems: 3, maxItems: 8, uniqueItems: true };
export const PROGRAM_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['version', 'family', 'variant', 'count', 'operations'],
  properties: {
    version: { type: 'integer', const: 1 },
    family: { type: 'string', enum: FAMILIES.map(f => f.id) },
    variant: { type: 'string', enum: FAMILIES.flatMap(f => f.variants) },
    count: { type: 'integer', minimum: 8, maximum: 24 },
    tempo: { type: 'number', minimum: 0.03, maximum: 0.3 },
    openness: { type: 'number', minimum: 0.65, maximum: 1 },
    operations: {
      type: 'array', maxItems: 4,
      items: { oneOf: [
        { type: 'object', additionalProperties: false, required: ['op', 'at', 'count'], properties: { op: { const: 'branch' }, at: index, count: { type: 'integer', minimum: 1, maximum: 3 } } },
        { type: 'object', additionalProperties: false, required: ['op', 'a', 'b'], properties: { op: { const: 'bridge' }, a: index, b: index } },
        { type: 'object', additionalProperties: false, required: ['op', 'nodes'], properties: { op: { const: 'close' }, nodes: list } },
        { type: 'object', additionalProperties: false, required: ['op', 'nodes', 'tone'], properties: { op: { const: 'membrane' }, nodes: list, tone: { type: 'integer', minimum: 0, maximum: 3 } } },
      ] },
    },
    ports: { type: 'array', items: index, minItems: 1, maxItems: 4, uniqueItems: true },
  },
};

function fail(path, message) { throw new Error(`结构程序：${path} ${message}`); }
function record(raw, path, fields) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) fail(path, '必须是普通对象');
  const keys = Reflect.ownKeys(raw);
  if (keys.length > fields.length) fail(path, '字段过多');
  for (const key of keys) {
    if (!fields.includes(key)) fail(path, `不支持字段 ${String(key)}`);
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d || d.get || d.set) fail(path, '不允许访问器');
  }
}
function array(raw, path, min, max) {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max) fail(path, `必须是 ${min}–${max} 项数组`);
  if (Object.getPrototypeOf(raw) !== Array.prototype) fail(path, '必须是普通数组');
  if (Reflect.ownKeys(raw).length !== raw.length + 1) fail(path, '必须是连续普通数组');
  for (let i = 0; i < raw.length; i++) {
    const d = Object.getOwnPropertyDescriptor(raw, String(i));
    if (!d || d.get || d.set) fail(path, '不允许空项或访问器');
  }
}
function number(value, path, min, max, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max
      || (integer && !Number.isInteger(value))) fail(path, `须为 ${min}–${max} 的${integer ? '整数' : '有限数值'}`);
  return value;
}
function nodeIndex(value, path, count) { return number(value, path, 0, count - 1, true); }
function nodeList(raw, path, count, min = 3, max = 8) {
  array(raw, path, min, max);
  const values = raw.map((value, i) => nodeIndex(value, `${path}[${i}]`, count));
  if (new Set(values).size !== values.length) fail(path, '节点索引不能重复');
  return values;
}

/** Pure schema/reference checks; graph-specific duplicate operations are checked
 *  by the topology compiler before a generated work can be instantiated. */
export function normalizeProgram(raw) {
  record(raw, 'program', ['version', 'family', 'variant', 'count', 'tempo', 'openness', 'operations', 'ports']);
  if (raw.version !== PROGRAM_VERSION) fail('version', '不支持的版本');
  const family = FAMILIES.find(f => f.id === raw.family);
  if (!family) fail('family', '不支持的构形家族');
  if (!family.variants.includes(raw.variant)) fail('variant', '与构形家族不匹配');
  const count = number(raw.count, 'count', 8, 24, true);
  array(raw.operations, 'operations', 0, 4);
  let currentCount = count;
  const operations = raw.operations.map((operation, i) => {
    const path = `operations[${i}]`;
    const fields = { branch: ['op', 'at', 'count'], bridge: ['op', 'a', 'b'], close: ['op', 'nodes'], membrane: ['op', 'nodes', 'tone'] };
    record(operation, path, ['op', 'at', 'count', 'a', 'b', 'nodes', 'tone']);
    if (typeof operation.op !== 'string' || !Object.hasOwn(fields, operation.op)) fail(path, '不支持的操作');
    record(operation, path, fields[operation.op]);
    if (operation.op === 'branch') {
      const at = nodeIndex(operation.at, `${path}.at`, currentCount);
      const amount = number(operation.count, `${path}.count`, 1, 3, true);
      currentCount += amount;
      return { op: 'branch', at, count: amount };
    }
    if (operation.op === 'bridge') {
      const a = nodeIndex(operation.a, `${path}.a`, currentCount);
      const b = nodeIndex(operation.b, `${path}.b`, currentCount);
      if (a === b) fail(path, '不能自连接');
      return { op: 'bridge', a, b };
    }
    const nodes = nodeList(operation.nodes, `${path}.nodes`, currentCount);
    return operation.op === 'close' ? { op: 'close', nodes }
      : { op: 'membrane', nodes, tone: number(operation.tone, `${path}.tone`, 0, 3, true) };
  });
  const ports = raw.ports === undefined ? [0, Math.floor(currentCount / 2)]
    : nodeList(raw.ports, 'ports', currentCount, 1, 4);
  return {
    version: PROGRAM_VERSION, family: family.id, variant: raw.variant, count,
    tempo: number(raw.tempo === undefined ? 0.14 : raw.tempo, 'tempo', 0.03, 0.3),
    openness: number(raw.openness === undefined ? 0.9 : raw.openness, 'openness', 0.65, 1),
    operations, ports,
  };
}

export function validateFace(raw = []) {
  array(raw, 'face', 0, 32);
  if (raw.length !== 0 && raw.length !== 32) fail('face', '须为空数组或 32 个归一化点');
  const points = raw.map((point, i) => {
    record(point, `face[${i}]`, ['x', 'y']);
    return { x: number(point.x, `face[${i}].x`, -2, 2), y: number(point.y, `face[${i}].y`, -2, 2) };
  });
  if (points.length) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    if (Math.max(...xs) - Math.min(...xs) < 1e-6 || Math.max(...ys) - Math.min(...ys) < 1e-6) {
      fail('face', '人脸几何退化：轮廓宽度或高度为零');
    }
  }
  return points;
}

export function validateInherited(raw = []) {
  array(raw, 'inherited', 0, 6);
  return raw.map((point, i) => {
    record(point, `inherited[${i}]`, ['id', 'from', 'x', 'y', 'r', 'tone', 'shape']);
    const result = {
      x: number(point.x, `inherited[${i}].x`, -2, 2),
      y: number(point.y, `inherited[${i}].y`, -2, 2),
      r: number(point.r ?? 0.03, `inherited[${i}].r`, 0.001, 0.25),
      tone: number(point.tone ?? 1, `inherited[${i}].tone`, 0, 3, true),
      shape: point.shape ?? 'circle',
    };
    if (!['circle', 'square'].includes(result.shape)) fail('inherited.shape', '不支持的节点形状');
    for (const key of ['id', 'from']) if (point[key] !== undefined) {
      if (typeof point[key] !== 'string' || point[key].length > 100) fail(`inherited.${key}`, '来源标识过长或无效');
      result[key] = point[key];
    }
    return result;
  });
}
