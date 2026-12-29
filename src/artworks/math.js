// Shared, deterministic geometry helpers. These reference works are hand-written.
export const TAU = Math.PI * 2;
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const lerp = (a, b, amount) => a + (b - a) * amount;

export function seedValue(seed = 1) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
  const text = String(seed);
  let value = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  }
  return value >>> 0;
}

export function randomFrom(seed) {
  let value = seedValue(seed);
  return () => {
    value += 0x6D2B79F5;
    let result = Math.imul(value ^ (value >>> 15), 1 | value);
    result ^= result + Math.imul(result ^ (result >>> 7), 61 | result);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

export function rotate(x, y, angle) {
  return {
    x: x * Math.cos(angle) - y * Math.sin(angle),
    y: x * Math.sin(angle) + y * Math.cos(angle),
  };
}

export function ellipse(cx, cy, rx, ry, angle, rotation = 0) {
  const point = rotate(rx * Math.cos(angle), ry * Math.sin(angle), rotation);
  return { x: cx + point.x, y: cy + point.y };
}

export function frame() {
  return { nodes: [], edges: [], surfaces: [], orbits: [], ports: [] };
}

export function node(target, id, point, options = {}) {
  target.nodes.push({
    id, x: point.x, y: point.y,
    r: options.r ?? 0.035,
    shape: options.shape ?? 'circle',
    tone: options.tone ?? 0,
    rings: options.rings ?? 1,
    ...(options.rotation === undefined ? {} : { rotation: options.rotation }),
  });
  return id;
}

export function edge(target, a, b, kind = 'rod') {
  target.edges.push({ a, b, kind });
}

// An eased square perimeter: each corner has a real dwell, then the carriage
// accelerates to the next corner. The function depends only on its argument.
export function squarePosition(turns, halfWidth, halfHeight = halfWidth) {
  const perimeter = ((turns % 1) + 1) % 1 * 4;
  const side = Math.floor(perimeter);
  const travel = clamp((perimeter - side - 0.13) / 0.74, 0, 1);
  const t = travel * travel * (3 - 2 * travel);
  const corners = [
    [-halfWidth, -halfHeight], [halfWidth, -halfHeight],
    [halfWidth, halfHeight], [-halfWidth, halfHeight],
  ];
  const a = corners[side];
  const b = corners[(side + 1) % 4];
  return { x: lerp(a[0], b[0], t), y: lerp(a[1], b[1], t) };
}

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function readSignals(signals = {}) {
  return {
    pullX: clamp(finite(signals.pullX), -1, 1),
    pullY: clamp(finite(signals.pullY), -1, 1),
    coupling: clamp(finite(signals.coupling), 0, 1),
    phase: finite(signals.phase),
  };
}

export function readInherited(inherited = []) {
  if (!Array.isArray(inherited)) return [];
  return inherited.slice(0, 6).map((material, index) => ({
    x: clamp(finite(material?.x, Math.cos(index * 2.4) * 0.4), -0.7, 0.7),
    y: clamp(finite(material?.y, Math.sin(index * 2.4) * 0.4), -0.7, 0.7),
    r: clamp(finite(material?.r, 0.025), 0.012, 0.055),
    tone: Math.round(clamp(finite(material?.tone, 1), 0, 3)),
    shape: material?.shape === 'square' ? 'square' : 'circle',
  }));
}

export class WorkState {
  constructor({ seed = 1, inherited = [] } = {}) {
    this.seed = seedValue(seed);
    this.inherited = readInherited(inherited);
    this.time = 0;
    this.signals = readSignals();
  }

  setClock({ time = 0, signals = {} } = {}) {
    this.time = finite(time);
    this.signals = readSignals(signals);
  }

  get clock() {
    // A bounded phase displacement stays continuous across the neighbor phase's
    // ±π wrap. Changing a connection never multiplies the whole elapsed clock.
    return this.time + Math.sin(this.time * 0.11 + this.signals.phase)
      * this.signals.coupling * 0.65;
  }

  // The force is local and bounded. Neutral signals preserve the original work.
  force(point, weight = 1) {
    return {
      x: point.x + this.signals.pullX * 0.075 * weight,
      y: point.y + this.signals.pullY * 0.075 * weight,
    };
  }

  addInherited(target, rootId) {
    this.inherited.forEach((material, index) => {
      const drift = rotate(material.x, material.y, Math.sin(this.clock * 0.09) * 0.12);
      const id = node(target, `inherited-${index}`, this.force(drift, 0.5), {
        ...material, rings: 2,
      });
      edge(target, rootId, id, 'thread');
    });
  }

  geometry() {
    return this.currentFrame;
  }

  exportState() {
    return {
      version: 1,
      seed: this.seed,
      inherited: this.inherited.map((material) => ({ ...material })),
      time: this.time,
      signals: { ...this.signals },
    };
  }

  importState(state) {
    if (!state || state.version !== 1 || !Number.isFinite(state.time)
        || !Number.isInteger(state.seed) || state.seed < 0 || state.seed > 0xFFFFFFFF
        || !Array.isArray(state.inherited)) {
      throw new Error('作品状态格式无效或版本不兼容');
    }
    this.seed = state.seed;
    this.inherited = readInherited(state.inherited);
    this.configure();
    this.update({ time: state.time, signals: state.signals });
    return this;
  }
}
