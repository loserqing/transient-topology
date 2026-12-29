import { descriptorOf, faceMapping } from '../../shared/face-mapping.js';
import { appendFacialTopology } from './facial-mapping.js';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const clone = value => JSON.parse(JSON.stringify(value));
function finite(value, fallback = 0) { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }

// A compatibility fingerprint, not a cryptographic identity or security check.
function graphSignature(graph) {
  const text = JSON.stringify(graph);
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length}:${value.toString(16)}`;
}

export function normalizeSeed(value = 1) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xFFFFFFFF) {
    throw new Error('作品种子必须是 0–4294967295 的整数');
  }
  return value;
}

function hash(seed, index) {
  let value = (seed ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

export function faceDescriptor(face) {
  return descriptorOf(face);
}

/** Fix the observation and inherited material into an immutable artifact graph. */
export function prepareGraph(topology, { seed, face, inherited, openness, facialFeatures = null, compilerVersion = 3 }) {
  const graph = clone(topology);
  const { descriptor, scaleX: sx, scaleY: sy, contourWeight, asymmetryOffset } = faceMapping(face, openness);
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i];
    const p = descriptor.outline.length ? descriptor.outline[i % 32] : { x: 0, y: 0 };
    // Only measurable proportions/contour are used. No psychological attributes.
    node.x = node.x * sx + p.x * contourWeight + asymmetryOffset;
    node.y = node.y * sy + p.y * contourWeight;
    node.axisX *= sx; node.axisY *= sy;
    node.r *= 0.92 + hash(seed, i) * 0.16;
    // Explicit assembly phase stays shared by every node in a rigid group.
  }
  // A branch's hinge is the mapped parent point, including its real contour
  // offset. Keep the child's mapped initial position so its local rod length
  // derives from the same observation rather than an unwarped pivot.
  const preparedNodes = new Map();
  for (const node of graph.nodes) {
    if (node.anchorId !== undefined) {
      const parent = preparedNodes.get(node.anchorId);
      if (!parent) throw new Error('Mechanical anchor must reference an earlier node');
      node.axisX = parent.x; node.axisY = parent.y;
    }
    preparedNodes.set(node.id, node);
  }
  graph.orbits = graph.orbits.map(o => ({ ...o, x: o.x * sx, y: o.y * sy, rx: o.rx * sx, ry: o.ry * sy }));
  appendFacialTopology(graph, facialFeatures, { openness, compilerVersion });
  inherited.forEach((material, i) => {
    const id = `n${graph.nodes.length}`;
    graph.nodes.push({ id, x: clamp(material.x, -0.80, 0.80) * openness,
      y: clamp(material.y, -0.80, 0.80) * openness, r: clamp(material.r, 0.018, 0.065),
      shape: material.shape, tone: material.tone, rings: 2, motion: 'latch',
      axisX: 1, axisY: 0, phase: i % 2 ? Math.PI : 0, direction: 1 });
    graph.edges.push({ a: graph.ports[i % graph.ports.length], b: id, kind: 'thread' });
  });
  graph.observation = { observed: descriptor.observed, ratio: descriptor.ratio, asymmetry: descriptor.asymmetry };
  return graph;
}

function signalsOf(signals = {}) {
  return {
    pullX: clamp(finite(signals.pullX), -1, 1), pullY: clamp(finite(signals.pullY), -1, 1),
    coupling: clamp(finite(signals.coupling), 0, 1), phase: finite(signals.phase),
    ...(Number.isFinite(signals.motionTime) ? { motionTime: Math.max(0, signals.motionTime) } : {}),
    ...(Number.isFinite(signals.assemblyTime) ? { assemblyTime: Math.max(0, signals.assemblyTime) } : {}),
    ...(Number.isFinite(signals.permitGate) ? { permitGate: clamp(signals.permitGate, 0, 1) } : {}),
  };
}

const TAU = Math.PI * 2;
const positiveModulo = (value, divisor = 1) => ((value % divisor) + divisor) % divisor;
const LEGACY_MOTIONS = Object.freeze({ orbit:'rotor', hinge:'gate', wave:'slider', weave:'conveyor', drift:'latch', pulse:'index' });
export const canonicalMotion = motion => Object.hasOwn(LEGACY_MOTIONS, motion) ? LEGACY_MOTIONS[motion] : motion;

// Fixed acceleration, constant travel, then braking. No spring overshoot.
function driveRamp(value) {
  const t = clamp(value, 0, 1), acceleration = .12, distance = 1 - acceleration;
  if (t < acceleration) return t * t / (2 * acceleration * distance);
  if (t > 1 - acceleration) return 1 - (1 - t) ** 2 / (2 * acceleration * distance);
  return (t - acceleration / 2) / distance;
}
function advance(cycle, start = .18, end = .70) {
  return driveRamp((positiveModulo(cycle) - start) / (end - start));
}
function shuttle(cycle) {
  const p = positiveModulo(cycle);
  if (p < .16) return -1;
  if (p < .38) return -1 + 2 * driveRamp((p - .16) / .22);
  if (p < .62) return 1;
  if (p < .84) return 1 - 2 * driveRamp((p - .62) / .22);
  return -1;
}
function axisDirection(node) {
  const x = finite(node.axisX), y = finite(node.axisY), length = Math.hypot(x, y);
  return length > 1e-8 ? {x:x / length, y:y / length} : {x:1, y:0};
}

/** Trusted mechanical runtime for a data-only compiled graph.
 * Positions come directly from an absolute clock: pause, seeking and replay
 * never accumulate numerical drift or execute archived source code. */
export class GeometryWork {
  constructor(graph, { seed = 1, tempo = 0.14 } = {}) {
    this.seed = normalizeSeed(seed);
    if (!Number.isFinite(tempo) || tempo < 0.03 || tempo > 0.3) throw new Error('作品节奏超出允许范围');
    this.tempo = tempo;
    this.graph = clone(graph);
    const knownIds = new Set();
    for (const node of this.graph.nodes) {
      if (node.anchorId !== undefined && !knownIds.has(node.anchorId)) throw new Error('Mechanical anchor must reference an earlier node');
      knownIds.add(node.id);
    }
    // A port's root mechanism and all its same-axis peers share permission.
    // Descendants follow their root clock, preserving nested rigid linkages.
    // Other root mechanisms retain the class's autonomous motion, including
    // counter-rotating gears; a one-axis work visibly pauses as a whole.
    const roots = new Map(), groupOf = new Map();
    for (const node of this.graph.nodes) {
      const root = node.anchorId === undefined ? node : roots.get(node.anchorId);
      roots.set(node.id, root);
      groupOf.set(node.id, JSON.stringify([canonicalMotion(root.motion), finite(root.axisX), finite(root.axisY)]));
    }
    const movingGroups = new Set(this.graph.nodes.filter(node => {
      const motion = canonicalMotion(node.motion);
      return ['slider', 'latch', 'conveyor'].includes(motion)
        || (['rotor', 'index', 'gate'].includes(motion)
          && Math.hypot(node.x - finite(node.axisX), node.y - finite(node.axisY)) > 1e-6);
    }).map(node => groupOf.get(node.id)));
    // A central axle may be the first port yet have no moving arm. Prefer the
    // first port's visibly moving mechanism, then another complete root group.
    const controlGroup = this.graph.ports.map(id => groupOf.get(id)).find(group => movingGroups.has(group))
      ?? [...movingGroups][0] ?? groupOf.get(this.graph.nodes[0].id);
    this.controlledIds = new Set(this.graph.nodes.filter(node => groupOf.get(node.id) === controlGroup).map(node => node.id));
    this.graphSignature = graphSignature(this.graph);
    this.time = 0;
    this.signals = signalsOf();
    this.update({ time: 0 });
  }

  update({ time = 0, dt = 0, signals = {} } = {}) {
    if (!Number.isFinite(time)) throw new Error('作品时间必须是有限秒数');
    this.time = time;
    this.signals = signalsOf(signals);
    const signal = this.signals;
    // A controlled mechanism receives a host-owned clock. No per-node phase
    // jitter or frame accumulation can tear a rigid assembly apart.
    const period = 2.4 / (.7 + this.tempo * 2);
    const assemblyCycle = (signal.assemblyTime ?? time) / period + hash(this.seed, 311);
    const permittedCycle = (signal.motionTime ?? time) / period + hash(this.seed, 311);
    const reaction = .065 * (.75 + hash(this.seed, 203) * .25);
    const coupledShift = signal.coupling * .014 * shuttle(signal.phase / TAU);
    const resolvedParts = new Map();
    const nodes = this.graph.nodes.map(node => {
      const legacy = Object.hasOwn(LEGACY_MOTIONS, node.motion);
      const motion = canonicalMotion(node.motion);
      // Old compiled graphs contain per-node organic phase jitter. Ignore that
      // legacy phase so a common pivot remains a coherent mechanical assembly.
      const cycle = (this.controlledIds.has(node.id) ? permittedCycle : assemblyCycle)
        + (legacy ? 0 : finite(node.phase) / TAU);
      const direction = node.direction < 0 ? -1 : 1;
      let x = node.x, y = node.y, rotation = 0;
      if (motion === 'rotor' || motion === 'index' || motion === 'gate') {
        let angle;
        if (motion === 'rotor') angle = positiveModulo(cycle / 4) * TAU * direction;
        else if (motion === 'index') angle = (positiveModulo(Math.floor(cycle), 6) + advance(cycle)) * TAU / 6 * direction;
        else angle = shuttle(cycle) * .23 * direction;
        const axisX = finite(node.axisX), axisY = finite(node.axisY);
        const dx = x - axisX, dy = y - axisY;
        x = axisX + dx * Math.cos(angle) - dy * Math.sin(angle);
        y = axisY + dx * Math.sin(angle) + dy * Math.cos(angle);
        rotation = angle;
      } else if (motion === 'slider' || motion === 'latch') {
        const axis = axisDirection(node);
        // Latches dwell longer and switch quickly; sliders have a full stroke.
        const p = positiveModulo(cycle);
        const locked = p < .22 ? -1 : p < .34 ? -1 + 2 * driveRamp((p - .22) / .12)
          : p < .72 ? 1 : p < .84 ? 1 - 2 * driveRamp((p - .72) / .12) : -1;
        const displacement = (motion === 'slider' ? shuttle(cycle) * .12 : locked * .10) * direction;
        x += axis.x * displacement; y += axis.y * displacement;
      } else if (motion === 'conveyor') {
        const axis = axisDirection(node), segmentClock = cycle * 4;
        const segment = positiveModulo(Math.floor(segmentClock), 4), position = advance(segmentClock, .14, .82);
        // A closed return track: feed, transfer, return, transfer. Each corner
        // includes a dwell and every position is continuous across cycle wraps.
        const stations = [[-.14,-.045],[.14,-.045],[.14,.045],[-.14,.045]];
        const a = stations[segment], b = stations[(segment + 1) % 4];
        const along = (a[0] + (b[0] - a[0]) * position) * direction;
        const across = a[1] + (b[1] - a[1]) * position;
        x += axis.x * along - axis.y * across;
        y += axis.y * along + axis.x * across;
      }
      if (node.anchorId !== undefined) {
        const parent = resolvedParts.get(node.anchorId);
        const dx = x - node.axisX, dy = y - node.axisY;
        const c = Math.cos(parent.rotation), s = Math.sin(parent.rotation);
        x = parent.x + dx * c - dy * s;
        y = parent.y + dx * s + dy * c;
        rotation += parent.rotation;
      }
      // Resolve child hinges before applying the world's displacement so an
      // external pull translates a nested assembly once, not once per joint.
      resolvedParts.set(node.id, {x,y,rotation});
      // The world applies a uniform coupling displacement to the assembly;
      // its rigid groups keep their local distances and reverse exactly when
      // that external signal is removed.
      x += signal.pullX * reaction + coupledShift;
      y += signal.pullY * reaction;
      return { id: node.id, x, y, r: node.r, shape: node.shape, tone: node.tone, rings: node.rings,
        rotation: node.shape === 'square' ? rotation : 0 };
    });
    this.currentFrame = {
      nodes, edges: this.graph.edges.map(e => ({ ...e })),
      surfaces: this.graph.surfaces.map(s => ({ ...s, ids: [...s.ids] })),
      orbits: this.graph.orbits.map(o => ({ ...o })), ports: [...this.graph.ports],
    };
  }

  geometry() { return this.currentFrame; }

  exportState() {
    return { version: 1, graphSignature: this.graphSignature, seed: this.seed, tempo: this.tempo, time: this.time, signals: { ...this.signals } };
  }

  importState(state) {
    if (!state || state.version !== 1 || state.graphSignature !== this.graphSignature
        || !Number.isFinite(state.time) || state.tempo !== this.tempo) {
      throw new Error('结构作品状态无效或构形、节奏版本不匹配');
    }
    this.seed = normalizeSeed(state.seed);
    this.update({ time: state.time, signals: state.signals });
    return this;
  }
}
