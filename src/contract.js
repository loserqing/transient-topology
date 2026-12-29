export const PROTOCOL_VERSION = 1;

export const GEOMETRY_LIMITS = Object.freeze({
  nodes: 64,
  edges: 128,
  surfaces: 12,
  orbits: 24,
  ports: 8,
  coordinates: 2,
  radius: 0.25,
  surfacePoints: 32,
});

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

function fail(path, message) {
  throw new Error(`几何协议 v${PROTOCOL_VERSION}：${path} ${message}`);
}

function record(value, path, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail(path, '必须是普通对象');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > fields.length) fail(path, '包含过多字段');
  for (const key of keys) {
    if (typeof key !== 'string' || !fields.includes(key)) fail(path, `包含未定义字段 ${String(key)}`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.get || descriptor.set) fail(`${path}.${key}`, '不允许访问器');
  }
}

function array(value, path, maximum, minimum = 0) {
  if (!Array.isArray(value)) fail(path, '必须是数组');
  if (value.length < minimum || value.length > maximum) fail(path, `数量须在 ${minimum}–${maximum} 之间`);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail(path, '必须是无附加字段的连续数组');
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || descriptor.get || descriptor.set) fail(`${path}[${index}]`, '不允许空项或访问器');
  }
}

function number(value, path, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, '必须是有限数值');
  if (value < min || value > max) fail(path, `须在 ${min}–${max} 之间`);
  return value;
}

function integer(value, path, min, max) {
  number(value, path, min, max);
  if (!Number.isInteger(value)) fail(path, '必须是整数');
  return value;
}

function id(value, path) {
  if (typeof value !== 'string' || !ID.test(value)) fail(path, '必须是 1–48 位安全节点 ID');
  return value;
}

function choice(value, path, choices) {
  if (!choices.includes(value)) fail(path, `只允许 ${choices.join(' / ')}`);
  return value;
}

/** Validate at the host boundary after a structured-clone message.
 *  This is a geometry validator, not a sandbox for executing untrusted JS.
 */
export function validateGeometry(input) {
  record(input, 'frame', ['nodes', 'edges', 'surfaces', 'orbits', 'ports']);
  array(input.nodes, 'nodes', GEOMETRY_LIMITS.nodes, 1);
  array(input.edges, 'edges', GEOMETRY_LIMITS.edges);
  array(input.surfaces, 'surfaces', GEOMETRY_LIMITS.surfaces);
  array(input.orbits, 'orbits', GEOMETRY_LIMITS.orbits);
  array(input.ports, 'ports', GEOMETRY_LIMITS.ports);

  const ids = new Set();
  const reference = (value, path) => {
    id(value, path);
    if (!ids.has(value)) fail(path, `引用不存在的节点 ${value}`);
    return value;
  };
  const nodes = input.nodes.map((item, index) => {
    const path = `nodes[${index}]`;
    record(item, path, ['id', 'x', 'y', 'r', 'shape', 'tone', 'rings', 'rotation']);
    const nodeId = id(item.id, `${path}.id`);
    if (ids.has(nodeId)) fail(`${path}.id`, `重复 ID ${nodeId}`);
    ids.add(nodeId);
    return {
      id: nodeId,
      x: number(item.x, `${path}.x`, -2, 2),
      y: number(item.y, `${path}.y`, -2, 2),
      r: number(item.r, `${path}.r`, 0.001, 0.25),
      shape: choice(item.shape, `${path}.shape`, ['circle', 'square']),
      tone: integer(item.tone, `${path}.tone`, 0, 3),
      rings: integer(item.rings, `${path}.rings`, 1, 4),
      ...(item.rotation === undefined ? {} : {
        rotation: number(item.rotation, `${path}.rotation`, -1e6, 1e6),
      }),
    };
  });

  const edges = input.edges.map((item, index) => {
    const path = `edges[${index}]`;
    record(item, path, ['a', 'b', 'kind']);
    const a = reference(item.a, `${path}.a`);
    const b = reference(item.b, `${path}.b`);
    if (a === b) fail(path, '连杆两端须为不同节点');
    return { a, b, kind: choice(item.kind ?? 'rod', `${path}.kind`, ['rod', 'thread']) };
  });

  const surfaces = input.surfaces.map((item, index) => {
    const path = `surfaces[${index}]`;
    record(item, path, ['ids', 'tone', 'alpha']);
    array(item.ids, `${path}.ids`, GEOMETRY_LIMITS.surfacePoints, 3);
    const surfaceIds = item.ids.map((value, j) => reference(value, `${path}.ids[${j}]`));
    if (new Set(surfaceIds).size !== surfaceIds.length) fail(`${path}.ids`, '不允许重复节点');
    return {
      ids: surfaceIds,
      tone: integer(item.tone, `${path}.tone`, 0, 3),
      alpha: number(item.alpha, `${path}.alpha`, 0, 0.22),
    };
  });

  const orbits = input.orbits.map((item, index) => {
    const path = `orbits[${index}]`;
    record(item, path, ['x', 'y', 'rx', 'ry', 'rotation']);
    return {
      x: number(item.x, `${path}.x`, -2, 2),
      y: number(item.y, `${path}.y`, -2, 2),
      rx: number(item.rx, `${path}.rx`, 0.001, 2),
      ry: number(item.ry, `${path}.ry`, 0.001, 2),
      ...(item.rotation === undefined ? {} : {
        rotation: number(item.rotation, `${path}.rotation`, -1e6, 1e6),
      }),
    };
  });

  const ports = input.ports.map((value, index) => reference(value, `ports[${index}]`));
  if (new Set(ports).size !== ports.length) fail('ports', '不允许重复端口');
  return { nodes, edges, surfaces, orbits, ports };
}
