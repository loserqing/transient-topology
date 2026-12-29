import { validateProgram, validateFace, validateInherited, resolveCompilerVersion } from './generation/index.js';
import { permitGroups, grantedTime, grantedAdvance, permitRunning, permitPulses } from './permission-flow.js';
import { workAdvance } from './presentation-score.js';
import { placeAssembly } from './assembly-layout.js';
import { measureMountEnvelope } from './mount-envelope.js';
import { validateFacialFeatures } from '../shared/facial-features.js';

/** The world owns composition and relationships; artwork classes own local form. */
export const WORLD_VERSION = 1;
export const WORLD_LIMITS = Object.freeze({ x: 1.25, y: 0.78 });
export const MAX_RESIDENTS = 18;
export const MAX_CONNECTIONS = Math.floor((MAX_RESIDENTS + 1) * 3 / 2);
export const MAX_ARCHIVED = 80;
export const BIRTH_SECONDS = 2.5;
export const DISSOLVE_SECONDS = 6;
// Version-one archives may contain old transport velocities. Retain their
// validation budget, then discard velocity when mounting a restored work.
export const MAX_DRIFT_SPEED = 0.014;

const KINDS = new Set(['orbit', 'traverse', 'membrane', 'generated']);
const PHASES = new Set(['birth', 'active', 'dissolving', 'archived']);
const MAX_FRAGMENTS = 48;
const MAX_INHERITED = 12;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const copy = (value) => JSON.parse(JSON.stringify(value));

function finite(value, name, low = -Infinity, high = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new TypeError(`Invalid ${name}`);
  }
  return value;
}

function integer(value, name, low, high) {
  finite(value, name, low, high);
  if (!Number.isSafeInteger(value)) throw new TypeError(`Invalid ${name}`);
  return value;
}

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Invalid ${name}`);
  }
  return value;
}

function idNumber(id) {
  if (typeof id !== 'string' || !/^w\d{3,10}$/.test(id)) throw new TypeError('Invalid artwork id');
  return integer(Number(id.slice(1)), 'artwork id', 1, 9999999999);
}

function inheritedMaterial(input = []) {
  if (!Array.isArray(input) || input.length > MAX_INHERITED) throw new TypeError('Invalid inherited material');
  return input.map((raw, index) => {
    object(raw, 'inherited fragment');
    const result = {
      x: finite(raw.x, 'inherited x', -2, 2),
      y: finite(raw.y, 'inherited y', -2, 2),
    };
    if (raw.id !== undefined) {
      if (typeof raw.id !== 'string' || raw.id.length > 100) throw new TypeError('Invalid inherited id');
      result.id = raw.id;
    } else result.id = `fragment-${index}`;
    if (raw.tone !== undefined) {
      result.tone = integer(raw.tone, 'inherited tone', 0, 3);
    }
    if (raw.r !== undefined) result.r = finite(raw.r, 'inherited radius', 0.001, 0.25);
    if (raw.shape !== undefined) {
      if (!['circle', 'square'].includes(raw.shape)) throw new TypeError('Invalid inherited shape');
      result.shape = raw.shape;
    }
    if (raw.from !== undefined) {
      idNumber(raw.from);
      result.from = raw.from;
    }
    return result;
  });
}

function sourceCode(source) {
  if (source === undefined || source === null) return undefined;
  if (typeof source !== 'string' || source.length > 250000) throw new TypeError('Invalid artwork source');
  return source;
}

function pairId(a, b) {
  return [a, b].sort().join(':');
}

function naturalFrequency(seed) {
  return 0.36 + (seed % 997) / 997 * 0.7;
}

function shortText(value, name, maximum = 128) {
  if (typeof value !== 'string' || !value.length || value.length > maximum) throw new TypeError(`Invalid ${name}`);
  return value;
}

function ports(input = []) {
  if (!Array.isArray(input) || input.length > 8 || input.some(id => typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(id))
    || new Set(input).size !== input.length) throw new TypeError('Invalid connection ports');
  return [...input].sort();
}

function arrangement(input = { mode: 'cluster', targets: [] }) {
  object(input, 'arrangement');
  if (!['bridge', 'cluster', 'independent'].includes(input.mode) || !Array.isArray(input.targets) || input.targets.length > 2
    || new Set(input.targets).size !== input.targets.length) throw new TypeError('Invalid arrangement');
  input.targets.forEach(idNumber);
  if (input.mode === 'independent' && input.targets.length) throw new TypeError('Independent artwork cannot have targets');
  return { mode: input.mode, targets: [...input.targets] };
}

function generatedFields(raw, { restored = false } = {}) {
  const program = validateProgram(raw.program);
  const face = validateFace(raw.face || []);
  const facialFeatures = validateFacialFeatures(raw.facialFeatures);
  // Unversioned archives predate the abstract compiler; fresh rule data uses
  // the current compiler. Keep this distinction at the ingestion boundary.
  const compilerVersion = resolveCompilerVersion(facialFeatures, (raw.compilerVersion === undefined ? (restored ? (facialFeatures ? 2 : 1) : undefined) : raw.compilerVersion));
  const provenance = raw.provenance === undefined ? { type: 'unattributed' }
    : typeof raw.provenance === 'string' ? { type: raw.provenance } : copy(raw.provenance);
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)
    || !['model', 'rehearsal', 'fallback', 'imported', 'unattributed'].includes(provenance.type)) throw new TypeError('Invalid artwork provenance');
  for (const key of ['model', 'requestId', 'reason']) if (provenance[key] !== undefined
    && (typeof provenance[key] !== 'string' || provenance[key].length > 300)) throw new TypeError('Invalid artwork provenance detail');
  if (JSON.stringify(provenance).length > 8192) throw new TypeError('Artwork provenance exceeds budget');
  const version = raw.version ?? 1;
  if (!(typeof version === 'string' && version.length > 0 && version.length <= 64)
    && !(Number.isInteger(version) && version >= 1 && version <= 1000000)) throw new TypeError('Invalid artifact version');
  return { program, face, facialFeatures, compilerVersion, provenance, version,
    artifactId: shortText(raw.artifactId ?? raw.id, 'artifact id'),
    jobId: shortText(raw.jobId, 'job id'),
    // Full emitted modules live in the artifact store, keyed by artifactId.
    // Repeated world snapshots carry only the bounded, canonical rule program.
    ruleSource: JSON.stringify(program, null, 2),
  };
}

export class World {
  constructor(snapshot, { placeAssembly: placement = placeAssembly, motionProfile = snapshot?.mechanics?.profile || 'steady' } = {}) {
    if (!['steady', 'scored'].includes(motionProfile)) throw new TypeError('Unknown mechanical profile');
    this.motionProfile = motionProfile;
    this._placeAssembly = placement;
    this.time = 0;
    this.items = [];
    this.fragments = [];
    this._connections = [];
    this._permitGroups = [];
    this._motionClocks = new Map();
    this._nextId = 1;
    this.revision = 0;
    if (snapshot !== undefined) this._restore(snapshot);
  }

  /** Renderable items include the bounded, temporary dissolving population. */
  get active() {
    return this.items.filter((item) => item.phase !== 'archived');
  }

  get connections() {
    return this._connections;
  }

  get permitPulses() { return permitPulses(this._permitGroups, this.time); }

  permitState(id) {
    const group = this._permitGroups.find(value => value.members.includes(id));
    return { connected: Boolean(group), running: group ? permitRunning(group, id, this.time) : true,
      motionTime: this._motionClocks.get(id) ?? (this.motionProfile === 'scored'
        ? workAdvance(this.get(id)?.bornAt ?? this.time, this.time, id)
        : Math.max(0, this.time - (this.get(id)?.bornAt ?? this.time))) };
  }

  get(id) {
    return this.items.find((item) => item.id === id);
  }

  getByArtifact(artifactId) { return this.items.find(item => item.artifactId === artifactId); }

  addArtifact(artifact, proposal = { mode: 'cluster', targets: [] }) {
    object(artifact, 'artifact');
    artifact = { ...artifact, compilerVersion: resolveCompilerVersion(artifact.facialFeatures, (artifact.compilerVersion === undefined ? (artifact.facialFeatures ? 2 : 1) : artifact.compilerVersion)) };
    const existing = this.getByArtifact(artifact.id);
    if (existing) {
      if (JSON.stringify(existing.program) !== JSON.stringify(validateProgram(artifact.program)) || existing.seed !== artifact.seed
        || JSON.stringify(existing.face) !== JSON.stringify(validateFace(artifact.face || []))
        || JSON.stringify(existing.facialFeatures) !== JSON.stringify(validateFacialFeatures(artifact.facialFeatures))
        || existing.compilerVersion !== artifact.compilerVersion
        || JSON.stringify(existing.inherited) !== JSON.stringify(validateInherited(artifact.inherited || []))
        || existing.version !== (artifact.version ?? 1))
        throw new TypeError('Artifact id already belongs to another program');
      return existing;
    }
    return this.add('generated', { ...artifact, artifactId: artifact.id, arrangement: proposal });
  }

  setPorts(id, portIds) {
    const item = this.get(id);
    if (!item) return false;
    const checked = ports(portIds);
    if (item.portIds?.length && JSON.stringify(item.portIds) !== JSON.stringify(checked)) throw new TypeError('Artwork ports changed after admission');
    item.portIds = checked;
    this._bindPorts();
    return true;
  }

  add(kind, options = {}) {
    if (!KINDS.has(kind)) throw new TypeError('Unknown artwork kind');
    object(options, 'artwork options');
    const id = `w${String(this._nextId).padStart(3, '0')}`;
    const seed = options.seed === undefined
      ? Math.imul(this._nextId, 2654435761) >>> 0
      : integer(options.seed, 'seed', 0, 0xFFFFFFFF);
    const inherited = kind === 'generated' ? validateInherited(options.inherited || []) : inheritedMaterial(options.inherited);
    const source = kind === 'generated' ? undefined : sourceCode(options.source);
    const generated = kind === 'generated' ? generatedFields(options) : null;
    const proposed = options.arrangement ? arrangement(options.arrangement) : null;
    const portIds = ports(options.portIds);
    if (generated && this.getByArtifact(generated.artifactId)) throw new TypeError('Artifact has already been admitted');
    if (proposed) for (const id of proposed.targets) {
      const target = this.get(id);
      if (!target || !['birth', 'active'].includes(target.phase) || target.arrangement?.mode === 'independent'
        || this._connections.filter(edge => edge.a === id || edge.b === id).length >= 3) throw new TypeError(`Arrangement target is unavailable: ${id}`);
    }
    // Validate every input before changing a live world.
    const residents = this.items.filter((item) => item.phase === 'birth' || item.phase === 'active');
    if (residents.length >= MAX_RESIDENTS) this.retire(residents.find(item => !proposed?.targets.includes(item.id)).id);
    // Rapid admission still has a finite rendering budget. Keep the newest fade.
    while (this.active.length >= MAX_RESIDENTS + 1) {
      const oldestFade = this.items.find((item) => item.phase === 'dissolving');
      if (!oldestFade) break;
      this._archive(oldestFade);
    }
    const position = this._placeAssembly({ items: this.items, connections: this._connections,
      proposal: proposed || { mode: 'cluster', targets: [] }, seed, sequence: this._nextId, limits: WORLD_LIMITS,
      envelope: generated ? measureMountEnvelope({ kind, seed, inherited, ...generated }) : null,
      envelopes: generated ? new Map(this.active.map(item => [item.id, measureMountEnvelope(item)])) : undefined });
    const { scale } = position;
    const item = {
      id, kind, seed, bornAt: this.time, phase: 'birth', phaseAt: this.time,
      x: position.x, y: position.y, vx: 0, vy: 0, scale,
      rotation: position.rotation,
      inherited,
      ...(generated || {}), arrangement: { mode: proposed?.mode || 'cluster', targets: position.targets },
      ...(portIds.length ? { portIds } : {}),
    };
    if (source !== undefined) item.source = source;
    this._nextId += 1;
    this.items.push(item);
    this.revision += 1;
    // Reserve generated relationships at admission; their strength stays zero
    // until birth protection ends. Later motion cannot silently change targets.
    if (generated) this._connect(item);
    this._trimArchive();
    return item;
  }

  step(dt) {
    finite(dt, 'time step', 0);
    const elapsed = Math.min(dt, 0.1);
    const previousTime = this.time;
    this.time += elapsed;
    this._advancePermits(previousTime, this.time);
    const births = [];
    for (const item of this.items) {
      if (item.phase === 'birth' && this.time - item.phaseAt >= BIRTH_SECONDS) {
        item.phase = 'active';
        item.phaseAt = item.bornAt + BIRTH_SECONDS;
        births.push(item);
      } else if (item.phase === 'dissolving' && this.time - item.phaseAt >= DISSOLVE_SECONDS) {
        this._archive(item);
      }
    }
    // Activate all births before linking, so simultaneous arrivals are symmetric.
    for (const item of births) this._connect(item);
    this._updateConnections();
    this._syncPermits();
    // Mounts remain fixed. Motion belongs to each mechanism and its permit
    // clock, so relationships no longer pull the entire composition around.
    this._trimArchive();
  }

  retire(id) {
    const item = this.get(id);
    if (!item || item.phase === 'archived' || item.phase === 'dissolving') return false;
    item.phase = 'dissolving';
    item.phaseAt = this.time;
    this.revision += 1;
    this._syncPermits();
    return true;
  }

  /** Neighbor signals are bounded and expressed in the artwork's local axes. */
  signals(id) {
    const item = this.get(id);
    if (!item || item.phase === 'archived') return { pullX: 0, pullY: 0, coupling: 0, phase: 0 };
    let x = 0, y = 0, weight = 0, sin = 0, cos = 0;
    for (const edge of this._connections) {
      if (edge.a !== id && edge.b !== id) continue;
      const other = this.get(edge.a === id ? edge.b : edge.a);
      if (!other || other.phase === 'archived') continue;
      const dx = other.x - item.x, dy = other.y - item.y;
      const length = Math.hypot(dx, dy) || 1;
      x += dx / length * edge.strength;
      y += dy / length * edge.strength;
      const phase = this.time * naturalFrequency(other.seed) + (other.seed % 628) / 100;
      sin += Math.sin(phase) * edge.strength;
      cos += Math.cos(phase) * edge.strength;
      weight += edge.strength;
    }
    const motion = this._motionClocks.has(id) ? { motionTime: this._motionClocks.get(id),
      permitGate: this.permitState(id).running ? 1 : 0 } : {};
    if (this.motionProfile === 'scored') {
      motion.assemblyTime = workAdvance(this.get(id)?.bornAt ?? this.time, this.time, id);
      if (!this._motionClocks.has(id)) motion.motionTime = motion.assemblyTime;
    }
    if (weight === 0) return { pullX: 0, pullY: 0, coupling: 0, phase: 0, ...motion };
    const c = Math.cos(item.rotation), s = Math.sin(item.rotation);
    return {
      pullX: clamp((x * c + y * s) / weight * 0.32, -1, 1),
      pullY: clamp((-x * s + y * c) / weight * 0.32, -1, 1),
      coupling: clamp(weight / 2, 0, 1),
      phase: Math.atan2(sin, cos),
      ...motion,
    };
  }

  /** Capture a few stable geometric remains, never arbitrary executable code. */
  storeFragments(id, frame) {
    const item = this.get(id);
    if (!item || !frame || !Array.isArray(frame.nodes)) return [];
    if (this.fragments.some((fragment) => fragment.sourceId === id)) {
      return this.fragments.filter((fragment) => fragment.sourceId === id);
    }
    const valid = frame.nodes.filter((node) => node && Number.isFinite(node.x) && Number.isFinite(node.y)
      && Math.abs(node.x) <= 2 && Math.abs(node.y) <= 2);
    const sampled = valid.filter((_, index) => index % Math.max(1, Math.ceil(valid.length / 8)) === 0).slice(0, 8);
    const c = Math.cos(item.rotation), s = Math.sin(item.rotation);
    const added = sampled.map((node, index) => ({
      id: `${id}:fragment:${index}`,
      sourceId: id,
      x: item.x + (node.x * c - node.y * s) * item.scale,
      y: item.y + (node.x * s + node.y * c) * item.scale,
      localX: node.x,
      localY: node.y,
      tone: Number.isInteger(node.tone) ? clamp(node.tone, 0, 3) : 1,
      r: Number.isFinite(node.r) ? clamp(node.r, 0.001, 0.25) : 0.035,
      shape: node.shape === 'square' ? 'square' : 'circle',
      bornAt: this.time,
    }));
    this.fragments.push(...added);
    this.fragments = this.fragments.slice(-MAX_FRAGMENTS);
    return added;
  }

  snapshot({progressOnly = false} = {}) {
    return copy({
      version: WORLD_VERSION, time: this.time, nextId: this._nextId, revision: this.revision,
      items: this.items.map((item) => {
        if (progressOnly) return {id: item.id, phase: item.phase, phaseAt: item.phaseAt, portIds: item.portIds};
        const { id, kind, seed, bornAt, phase, phaseAt, x, y, vx, vy, scale, rotation, inherited, source } = item;
        const generated = item.kind === 'generated' ? { program: item.program, face: item.face, facialFeatures: item.facialFeatures, compilerVersion: item.compilerVersion, artifactId: item.artifactId,
          jobId: item.jobId, ruleSource: item.ruleSource, version: item.version, provenance: item.provenance } : {};
        return { id, kind, seed, bornAt, phase, phaseAt, x, y, vx, vy, scale, rotation, inherited, ...generated,
          ...(item.arrangement ? { arrangement: item.arrangement } : {}), ...(item.portIds ? { portIds: item.portIds } : {}),
          ...(kind !== 'generated' && source !== undefined ? { source } : {}) };
      }),
      connections: this._connections,
      fragments: this.fragments,
      mechanics: { version: 1, groups: this._permitGroups.map(({ signature, startedAt }) => ({ signature, startedAt })),
        clocks: [...this._motionClocks].map(([id, time]) => ({ id, time })),
        ...(this.motionProfile === 'scored' ? { profile: 'scored' } : {}) },
    });
  }

  _connect(item) {
    if (item.arrangement?.mode === 'independent') return;
    const degree = (id) => this._connections.filter((edge) => edge.a === id || edge.b === id).length;
    if (degree(item.id) >= 2) return;
    const requested = item.arrangement?.targets || [];
    const neighbors = this.items.filter((other) => other.id !== item.id && ['birth', 'active'].includes(other.phase)
      && other.arrangement?.mode !== 'independent' && (!requested.length || requested.includes(other.id)))
      .sort((a, b) => Math.hypot(a.x - item.x, a.y - item.y) - Math.hypot(b.x - item.x, b.y - item.y));
    for (const other of neighbors) {
      if (degree(item.id) >= 2) break;
      if (degree(other.id) >= 3 || (!requested.length && Math.hypot(other.x - item.x, other.y - item.y) > 1.45)) continue;
      const id = pairId(item.id, other.id);
      if (this._connections.some((edge) => edge.id === id)) continue;
      const mode = item.arrangement?.mode || 'cluster';
      const baseStrength = (mode === 'bridge' ? 0.36 : 0.48) + ((item.seed ^ other.seed) >>> 0) % 100 / 500;
      this._connections.push({ id, a: item.id, b: other.id, strength: 0, baseStrength,
        formedAt: Math.max(this.time, item.bornAt + BIRTH_SECONDS, other.bornAt + BIRTH_SECONDS), mode });
      this.revision += 1;
    }
    this._bindPorts();
  }

  _bindPorts() {
    for (const edge of this._connections) for (const side of ['a', 'b']) {
      if (edge[`${side}Port`]) continue;
      const item = this.get(edge[side]);
      if (!item?.portIds?.length) continue;
      const hash = [...edge.id].reduce((sum, char) => Math.imul(sum, 31) + char.charCodeAt(0) | 0, item.seed);
      edge[`${side}Port`] = item.portIds[(hash >>> 0) % item.portIds.length];
    }
    this._syncPermits();
  }

  _syncPermits() {
    const previous = new Map(this._permitGroups.map(group => [group.signature, group]));
    this._permitGroups = permitGroups(this.items, this._connections, this.time, this.motionProfile)
      .map(group => previous.get(group.signature) || group);
    for (const group of this._permitGroups) for (const id of group.members) {
      if (!this._motionClocks.has(id)) this._motionClocks.set(id, this.motionProfile === 'scored'
        ? workAdvance(this.get(id).bornAt, this.time, id) : Math.max(0, this.time - this.get(id).bornAt));
    }
    for (const id of this._motionClocks.keys()) {
      if (!this.get(id) || this.get(id).phase === 'archived') this._motionClocks.delete(id);
    }
  }

  _advancePermits(from, to) {
    if (from === to) return;
    for (const [id, clock] of this._motionClocks) {
      const group = this._permitGroups.find(value => value.members.includes(id));
      const elapsed = this.motionProfile === 'scored'
        ? group ? grantedAdvance(group, id, from, to, (a,b)=>workAdvance(a,b,id)) : workAdvance(from, to, id)
        : group ? grantedTime(group, id, to) - grantedTime(group, id, from) : to - from;
      this._motionClocks.set(id, clock + Math.max(0, elapsed));
    }
  }

  _updateConnections() {
    this._connections = this._connections.filter((edge) => {
      const a = this.get(edge.a), b = this.get(edge.b);
      if (!a || !b || a.phase === 'archived' || b.phase === 'archived') return false;
      const fade = (item) => item.phase === 'dissolving'
        ? clamp(1 - (this.time - item.phaseAt) / DISSOLVE_SECONDS, 0, 1) : 1;
      edge.strength = edge.baseStrength * Math.min(fade(a), fade(b)) * clamp((this.time - edge.formedAt) / 1.8, 0, 1);
      return true;
    });
  }

  _archive(item) {
    item.phase = 'archived';
    item.phaseAt = this.time;
    item.vx = 0;
    item.vy = 0;
    this.revision += 1;
    this._connections = this._connections.filter((edge) => edge.a !== item.id && edge.b !== item.id);
    this._motionClocks.delete(item.id);
  }

  _trimArchive() {
    const archived = this.items.filter((item) => item.phase === 'archived');
    const remove = new Set(archived.slice(0, Math.max(0, archived.length - MAX_ARCHIVED)).map((item) => item.id));
    if (remove.size) this.items = this.items.filter((item) => !remove.has(item.id));
  }

  _restore(raw) {
    object(raw, 'world snapshot');
    if (raw.version !== WORLD_VERSION) throw new TypeError('Unsupported world version');
    const time = finite(raw.time, 'world time', 0, 1e10);
    const nextId = integer(raw.nextId, 'next id', 1, 9999999999);
    const revision = integer(raw.revision ?? 0, 'world revision', 0, Number.MAX_SAFE_INTEGER);
    if (!Array.isArray(raw.items) || raw.items.length > MAX_ARCHIVED + MAX_RESIDENTS + 1) throw new TypeError('Invalid world items');
    const ids = new Set();
    const items = raw.items.map((rawItem) => {
      object(rawItem, 'artwork');
      const sequence = idNumber(rawItem.id);
      if (ids.has(rawItem.id) || sequence >= nextId) throw new TypeError('Duplicate or invalid artwork sequence');
      ids.add(rawItem.id);
      if (!KINDS.has(rawItem.kind) || !PHASES.has(rawItem.phase)) throw new TypeError('Invalid artwork type or phase');
      const bornAt = finite(rawItem.bornAt, 'birth time', 0, time);
      const result = {
        id: rawItem.id, kind: rawItem.kind,
        seed: integer(rawItem.seed, 'seed', 0, 0xFFFFFFFF),
        bornAt, phase: rawItem.phase,
        phaseAt: finite(rawItem.phaseAt, 'phase time', bornAt, time),
        x: finite(rawItem.x, 'world x', -WORLD_LIMITS.x, WORLD_LIMITS.x),
        y: finite(rawItem.y, 'world y', -WORLD_LIMITS.y, WORLD_LIMITS.y),
        vx: finite(rawItem.vx === undefined ? 0 : rawItem.vx, 'world vx', -MAX_DRIFT_SPEED, MAX_DRIFT_SPEED),
        vy: finite(rawItem.vy === undefined ? 0 : rawItem.vy, 'world vy', -MAX_DRIFT_SPEED, MAX_DRIFT_SPEED),
        scale: finite(rawItem.scale, 'artwork scale', 0.12, 0.35),
        rotation: finite(rawItem.rotation, 'artwork rotation', -Math.PI, Math.PI),
        inherited: rawItem.kind === 'generated' ? validateInherited(rawItem.inherited || []) : inheritedMaterial(rawItem.inherited),
      };
      if (Math.hypot(result.vx, result.vy) > MAX_DRIFT_SPEED + 1e-12) throw new TypeError('World speed exceeds budget');
      result.vx = 0; result.vy = 0;
      const source = rawItem.kind === 'generated' ? undefined : sourceCode(rawItem.source);
      if (source !== undefined) result.source = source;
      if (rawItem.kind === 'generated') Object.assign(result, generatedFields(rawItem, { restored: true }));
      if (rawItem.arrangement) result.arrangement = arrangement(rawItem.arrangement);
      if (rawItem.portIds) result.portIds = ports(rawItem.portIds);
      return result;
    });
    const artifactIds = items.filter(item => item.artifactId).map(item => item.artifactId);
    if (new Set(artifactIds).size !== artifactIds.length) throw new TypeError('Duplicate admitted artifact');
    if (items.filter((item) => item.phase === 'archived').length > MAX_ARCHIVED
      || items.filter((item) => item.phase !== 'archived').length > MAX_RESIDENTS + 1
      || items.filter((item) => item.phase === 'active' || item.phase === 'birth').length > MAX_RESIDENTS) {
      throw new TypeError('World population exceeds budget');
    }
    if (!Array.isArray(raw.connections) || raw.connections.length > MAX_CONNECTIONS) throw new TypeError('Invalid connections');
    const edgeIds = new Set();
    const degree = new Map();
    const connections = raw.connections.map((edge) => {
      object(edge, 'connection');
      if (!ids.has(edge.a) || !ids.has(edge.b) || edge.a === edge.b || edge.id !== pairId(edge.a, edge.b)
        || edgeIds.has(edge.id) || items.some((item) => (item.id === edge.a || item.id === edge.b) && item.phase === 'archived')) {
        throw new TypeError('Invalid connection reference');
      }
      edgeIds.add(edge.id);
      for (const endpoint of [edge.a, edge.b]) {
        degree.set(endpoint, (degree.get(endpoint) || 0) + 1);
        if (degree.get(endpoint) > 3) throw new TypeError('Connection degree exceeds budget');
      }
      const baseStrength = finite(edge.baseStrength, 'base strength', 0, 1);
      return {
        id: edge.id, a: edge.a, b: edge.b,
        strength: finite(edge.strength, 'connection strength', 0, baseStrength), baseStrength,
        formedAt: finite(edge.formedAt, 'connection time', 0, time + BIRTH_SECONDS),
        ...(edge.mode ? { mode: arrangement({ mode: edge.mode, targets: [] }).mode } : {}),
        ...Object.fromEntries(['a', 'b'].filter(side => edge[`${side}Port`] !== undefined).map(side => {
          const port = edge[`${side}Port`];
          ports([port]);
          if (!items.find(item => item.id === edge[side]).portIds?.includes(port)) throw new TypeError('Invalid connection port reference');
          return [`${side}Port`, port];
        })),
      };
    });
    if (!Array.isArray(raw.fragments) || raw.fragments.length > MAX_FRAGMENTS) throw new TypeError('Invalid fragments');
    const fragmentIds = new Set();
    const fragments = raw.fragments.map((fragment) => {
      object(fragment, 'fragment');
      idNumber(fragment.sourceId);
      if (typeof fragment.id !== 'string' || fragment.id.length > 100 || fragmentIds.has(fragment.id)) throw new TypeError('Invalid fragment id');
      fragmentIds.add(fragment.id);
      const tone = integer(fragment.tone, 'fragment tone', 0, 3);
      if (!['circle', 'square'].includes(fragment.shape)) throw new TypeError('Invalid fragment shape');
      return {
        id: fragment.id, sourceId: fragment.sourceId,
        x: finite(fragment.x, 'fragment x', -3, 3), y: finite(fragment.y, 'fragment y', -3, 3),
        localX: finite(fragment.localX, 'fragment local x', -2, 2), localY: finite(fragment.localY, 'fragment local y', -2, 2),
        tone, r: finite(fragment.r, 'fragment radius', 0.001, 0.25), shape: fragment.shape,
        bornAt: finite(fragment.bornAt, 'fragment time', 0, time),
      };
    });
    this.time = time;
    this._nextId = nextId;
    this.revision = revision;
    this.items = items;
    this._connections = connections;
    this.fragments = fragments;
    this._syncPermits();
    if (raw.mechanics !== undefined) {
      const mechanics = object(raw.mechanics, 'mechanical state');
      if (mechanics.profile !== undefined && !['steady', 'scored'].includes(mechanics.profile)) throw new TypeError('Invalid mechanical profile');
      if (mechanics.version !== 1 || !Array.isArray(mechanics.groups) || !Array.isArray(mechanics.clocks)
        || mechanics.groups.length !== this._permitGroups.length || mechanics.clocks.length > MAX_RESIDENTS + 1) {
        throw new TypeError('Invalid mechanical state');
      }
      const groupIds = new Set();
      for (const entry of mechanics.groups) {
        object(entry, 'permit group');
        const group = this._permitGroups.find(value => value.signature === entry.signature);
        if (!group || groupIds.has(entry.signature)) throw new TypeError('Invalid permit group reference');
        groupIds.add(entry.signature);
        group.startedAt = finite(entry.startedAt, 'permit start time', 0, time);
      }
      const clocks = new Map();
      for (const entry of mechanics.clocks) {
        object(entry, 'mechanical clock');
        const item = this.get(entry.id);
        if (!item || item.kind !== 'generated' || item.phase === 'archived' || clocks.has(entry.id)) {
          throw new TypeError('Invalid mechanical clock reference');
        }
        clocks.set(entry.id, finite(entry.time, 'mechanical clock', 0, 1e10));
      }
      if (this._permitGroups.some(group => group.members.some(id => !clocks.has(id)))) {
        throw new TypeError('Missing mechanical clock');
      }
      this._motionClocks = clocks;
    }
  }
}
