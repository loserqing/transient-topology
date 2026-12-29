import { validateGeometry } from '../src/contract.js';
import { CandidateRuntime, DEFAULT_BUDGET } from './runtime-lib.mjs';

const NEUTRAL = Object.freeze({ pullX: 0, pullY: 0, coupling: 0, phase: 0 });
const BOUNDARIES = [
  { pullX: 1, pullY: -1, coupling: 1, phase: Math.PI },
  { pullX: -1, pullY: 1, coupling: 1, phase: -Math.PI },
];
// A non-boundary phase is essential: sin(±PI) is zero and would falsely reject
// a legitimate implementation whose signal response uses coupling*sin(phase).
const SIGNAL_CASES = [...BOUNDARIES, { pullX: 0.35, pullY: -0.25, coupling: 0.5, phase: 1.1 }];
const SEEDS = [1, 42, 0xffffffff];
const TIMES = [0, 0.03, 0.8, 2.1, 7.25, 31.4];
const stable = (value) => JSON.stringify(value);
const canonicalPair = (a, b) => [a, b].sort().join(':');
const topology = (frame) => stable({ nodes: frame.nodes.map(n => n.id).sort(), ports: [...frame.ports].sort() });
const difference = (a, b) => Math.max(...a.nodes.map((n, i) => Math.hypot(n.x - b.nodes[i].x, n.y - b.nodes[i].y)));
const clippedError = error => String(error?.message || error).slice(0, 700);

function checkPlan(plan, spec) {
  const expected = ['family', 'nodeCount', 'motion', 'speed', 'amplitude', 'edges', 'surfaces', 'ports'];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)
      || stable(Object.keys(plan).sort()) !== stable([...expected].sort())) throw new Error('Plan requires exactly the eight specified fields');
  if (plan.family !== spec.variant || plan.nodeCount !== spec.nodeCount || plan.motion !== spec.motion) throw new Error('Plan family/nodeCount/motion does not match the task');
  if (!Number.isFinite(plan.speed) || plan.speed < 0.05 || plan.speed > 0.5
      || !Number.isFinite(plan.amplitude) || plan.amplitude < 0.01 || plan.amplitude > 0.25) throw new Error('Plan speed/amplitude out of range');
  const validIndex = n => Number.isInteger(n) && n >= 0 && n < spec.nodeCount;
  if (!Array.isArray(plan.edges) || plan.edges.length > 96) throw new Error('Plan edge budget exceeded');
  const edges = new Set();
  for (const pair of plan.edges) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(validIndex) || pair[0] === pair[1]) throw new Error('Invalid plan edge reference');
    const id = canonicalPair(...pair);
    if (edges.has(id)) throw new Error('Duplicate undirected plan edge');
    edges.add(id);
  }
  if (!spec.requiredEdges.every(pair => edges.has(canonicalPair(...pair)))) throw new Error('Plan omitted required topology');
  if (!Array.isArray(plan.surfaces) || plan.surfaces.length < spec.minSurfaces || plan.surfaces.length > 12) throw new Error('Plan surface count does not match task');
  const surfaces = new Set();
  for (const surface of plan.surfaces) {
    if (!Array.isArray(surface) || surface.length < 3 || surface.length > 32 || !surface.every(validIndex)
        || new Set(surface).size !== surface.length) throw new Error('Invalid plan membrane references');
    const key = [...surface].sort((a, b) => a - b).join(':');
    if (surfaces.has(key)) throw new Error('Duplicate plan membrane');
    surfaces.add(key);
  }
  if (stable(plan.ports) !== stable(spec.requiredPorts)) throw new Error('Plan ports do not match the requested ports');
}

function checkTopology(frame, spec) {
  if (frame.nodes.length !== spec.nodeCount
      || frame.nodes.some((node, index) => node.id !== `n${index}`)) throw new Error('Expected ordered nodes n0..n(nodeCount-1)');
  if (frame.nodes.some(node => Math.abs(node.x) > 1.25 || Math.abs(node.y) > 1.25)) throw new Error('Task coordinates exceed [-1.25,1.25]');
  if (spec.task === 'motion') return; // These edges are host wrapping, not model-authored topology.
  const edges = new Set(frame.edges.map(e => canonicalPair(e.a, e.b)));
  if (!spec.requiredEdges.every(pair => edges.has(canonicalPair(`n${pair[0]}`, `n${pair[1]}`)))) throw new Error('Missing required edge topology');
  if (!spec.requiredPorts.every(index => frame.ports.includes(`n${index}`))) throw new Error('Missing required connection port');
  const surfaces = new Set(frame.surfaces.map(s => [...s.ids].sort().join(':')));
  if (surfaces.size < spec.minSurfaces || surfaces.size !== frame.surfaces.length) throw new Error('Not enough distinct membranes');
}

function checkSpatial(frame, input, spec) {
  const semantic = spec.semantic;
  if (semantic.kind === 'counter_orbit') {
    for (let i = 0; i < frame.nodes.length; i++) {
      const center = semantic.centers[Math.floor(i / semantic.groupSize)];
      const r = Math.hypot(frame.nodes[i].x - center[0], frame.nodes[i].y - center[1]);
      if (r < semantic.radialRange[0] - 1e-7 || r > semantic.radialRange[1] + 1e-7) throw new Error(`Node n${i} escaped its required orbit radius`);
    }
  } else if (semantic.kind === 'square_traverse') {
    for (const n of frame.nodes) {
      if (Math.abs(Math.max(Math.abs(n.x), Math.abs(n.y)) - semantic.halfSize) > semantic.perimeterTolerance) throw new Error('Square traversal substituted an interior/circular/off-boundary path');
    }
    if (new Set(frame.nodes.map(n => `${n.x.toFixed(4)},${n.y.toFixed(4)}`)).size < 8) throw new Error('Square phases are not distributed across the perimeter');
  } else if (semantic.kind === 'face_fidelity') {
    for (let i = 0; i < frame.nodes.length; i++) {
      if (Math.hypot(frame.nodes[i].x - input.face[i].x, frame.nodes[i].y - input.face[i].y) > semantic.maxDisplacement + 1e-7) throw new Error(`Node n${i} does not follow its corresponding face point`);
    }
  } else throw new Error(`Unknown task semantics: ${semantic.kind}`);
}

function checkCounterRotation(first, second, spec) {
  if (spec.semantic.kind !== 'counter_orbit') return;
  const { centers, groupSize, minAngularMotion = 0.0001 } = spec.semantic;
  const deltas = first.nodes.map((node, i) => {
    const center = centers[Math.floor(i / groupSize)];
    const ax = node.x - center[0], ay = node.y - center[1];
    const bx = second.nodes[i].x - center[0], by = second.nodes[i].y - center[1];
    return Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  });
  const signs = [0, 1].map(group => {
    const values = deltas.slice(group * groupSize, (group + 1) * groupSize);
    if (values.some(value => Math.abs(value) < minAngularMotion)) throw new Error('Orbit has stationary or insufficiently moving nodes');
    const sign = Math.sign(values[0]);
    if (values.some(value => Math.sign(value) !== sign)) throw new Error('Orbit group does not keep a common rotation direction');
    return sign;
  });
  if (signs[0] === signs[1]) throw new Error('The two orbit groups do not rotate in opposite directions');
}

/** Automatic bounded capability gates; passing never means artistic quality passed. */
export async function evaluateCandidate({ source, caseSpec, task = caseSpec?.task, budget = {} }) {
  const started = performance.now();
  const result = { passed: false, checks: [], errors: [], frames: [], metrics: {
    task, artisticAssessment: 'not-assessed', capabilityScope: task === 'plan' ? 'structured-plan-only' : task === 'motion' ? 'motion-function-only' : task === 'builder' ? 'geometry-builder-with-host-class' : 'complete-class',
    testedFrames: 0, seeds: SEEDS, times: TIMES, syntheticFaceOnly: true,
    previewGeometryOrigin: task === 'motion' ? 'model positions; host-authored nodes, edges, surfaces and ports' : task === 'plan' ? 'no executed geometry' : 'model-authored geometry under the fixed host protocol',
  } };
  const record = (name, passed, detail) => { result.checks.push({ name, passed, ...(detail ? { detail } : {}) }); };
  let runtime;
  let phase = 'source';
  try {
    if (!caseSpec || task !== caseSpec.task || !['plan', 'motion', 'builder', 'class'].includes(task)) throw new Error('Invalid case/task descriptor');
    const spec = caseSpec;
    if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > (budget.sourceBytes ?? DEFAULT_BUDGET.sourceBytes)) throw new Error('Candidate source empty or exceeds byte budget');
    if (!Number.isInteger(spec.nodeCount) || spec.nodeCount < 3 || spec.nodeCount > 64 || !Array.isArray(spec.face)) throw new Error('Invalid case geometry metadata');
    record('source_budget', true);
    if (task === 'plan') {
      phase = 'plan_json';
      const plan = JSON.parse(source);
      record('plan_json', true);
      phase = 'plan_schema_and_references';
      checkPlan(plan, spec);
      record(phase, true, 'JSON compliance only; no code was executed or artistic quality assessed.');
      result.metrics.plan = plan;
      result.passed = true;
      return result;
    }
    phase = 'syntax_and_entrypoint';
    runtime = await CandidateRuntime.create(source, spec, budget);
    record(phase, true);
    record('isolated_runtime', true, 'QuickJS WASM; bounded heap/stack/interrupt deadline; no host I/O or module loader.');
    const cache = new Map();
    const frameAt = (seed, time, signals = NEUTRAL, face = spec.face, instance) => {
      const input = { seed, time, dt: 0, signals, face };
      const frame = validateGeometry(runtime.frame(input, instance));
      if (result.frames.length < 3) {
        result.frames.push({ seed, time, face: face === spec.face ? 'synthetic-base' : 'synthetic-shifted', signals, geometry: frame });
      }
      checkTopology(frame, spec);
      result.metrics.testedFrames++;
      return { input, frame };
    };
    phase = 'geometry_protocol_and_task_topology';
    const topologyGroups = [];
    for (const seed of SEEDS) {
      for (const time of TIMES) {
        const item = frameAt(seed, time);
        cache.set(`${seed}:${time}`, item);
      }
      const boundaryFrames = [];
      for (const signals of SIGNAL_CASES) {
        for (const time of [0, 0.8, 31.4]) boundaryFrames.push(frameAt(seed, time, signals));
      }
      topologyGroups.push([...TIMES.map(t => cache.get(`${seed}:${t}`)), ...boundaryFrames]);
    }
    for (const time of [3600, 86400]) for (const signals of [NEUTRAL, ...BOUNDARIES]) {
      const item = frameAt(42, time, signals);
      topologyGroups[1].push(item);
      if (signals === NEUTRAL) cache.set(`42:${time}`, item);
    }
    record(phase, true, `${result.metrics.testedFrames} valid bounded frames; motion-level topology is host-generated and not credited to the model.`);
    phase = 'stable_node_and_port_ids';
    for (const group of topologyGroups) {
      const referenceTopology = topology(group[0].frame);
      if (group.some(x => topology(x.frame) !== referenceTopology)) throw new Error('Node or port identities change across time/signals');
    }
    record('stable_node_and_port_ids', true);
    phase = 'neutral_spatial_semantics';
    for (const item of cache.values()) checkSpatial(item.frame, item.input, spec);
    record('neutral_spatial_semantics', true, spec.semantic.kind);
    phase = 'task_motion_semantics';
    for (const seed of SEEDS) checkCounterRotation(cache.get(`${seed}:0`).frame, cache.get(`${seed}:0.03`).frame, spec);
    record(phase, true);
    phase = 'actual_time_and_seed_dependence';
    const timeDelta = Math.max(...TIMES.map(t => difference(cache.get('42:0').frame, cache.get(`42:${t}`).frame)));
    const seedDelta = Math.max(...SEEDS.map(seed => difference(cache.get('1:0.8').frame, cache.get(`${seed}:0.8`).frame)));
    result.metrics.maxTimeDisplacement = timeDelta;
    result.metrics.maxSeedDisplacement = seedDelta;
    if (timeDelta <= 1e-5) throw new Error('Coordinates do not actually move with time');
    if (seedDelta <= 1e-5) throw new Error('Coordinates ignore seed across widely separated seeds');
    record(phase, true);
    phase = 'actual_signal_dependence';
    const signalDelta = Math.max(...SIGNAL_CASES.map(signals => difference(cache.get('42:0.8').frame, frameAt(42, 0.8, signals).frame)));
    result.metrics.maxSignalDisplacement = signalDelta;
    if (signalDelta <= 1e-5) throw new Error('Nonzero signals have no geometric effect');
    record(phase, true);
    if (spec.variant === 'face') {
      phase = 'actual_face_input_dependence';
      let minResponse = Infinity;
      for (const seed of SEEDS) {
        for (const direction of [-1, 1]) {
          const shifted = spec.face.map(point => ({ x: point.x + direction * 0.06, y: point.y }));
          const sampled = frameAt(seed, 0.8, NEUTRAL, shifted);
          checkSpatial(sampled.frame, sampled.input, spec);
          const base = cache.get(`${seed}:0.8`).frame;
          const response = sampled.frame.nodes.reduce((sum, n, i) => sum + (n.x - base.nodes[i].x) * direction, 0) / spec.nodeCount;
          minResponse = Math.min(minResponse, response);
        }
      }
      result.metrics.minimumFaceShiftResponse = minResponse;
      if (minResponse < spec.semantic.inputSensitivityMin) throw new Error('The supplied face shift does not produce the required corresponding output shift');
      record(phase, true);
    }
    phase = 'determinism_and_absolute_time_reconstruction';
    for (const seed of SEEDS) {
      const baseline = cache.get(`${seed}:0.8`).frame;
      if (stable(frameAt(seed, 0.8).frame) !== stable(baseline)) throw new Error('Repeating the same input changed the output');
      if (task === 'class') {
        const instance = runtime.createInstance({ seed, face: spec.face });
        try {
          for (const time of [0, 7.25, 0.03, 31.4]) frameAt(seed, time, BOUNDARIES[0], spec.face, instance);
          if (stable(frameAt(seed, 0.8, NEUTRAL, spec.face, instance).frame) !== stable(baseline)) throw new Error('Class cannot reconstruct a saved absolute time after another update sequence');
        } finally { runtime.release(instance); }
      }
    }
    record(phase, true, 'Recreated seed/input + absolute-time state; this does not test arbitrary exportState/importState APIs.');
    result.frames = [0, 0.8, 7.25].map(time => ({ seed: 42, time, face: 'synthetic-base', signals: NEUTRAL, geometry: cache.get(`42:${time}`).frame }));
    result.passed = true;
  } catch (error) {
    const detail = clippedError(error);
    record(phase, false, detail);
    result.errors.push(`${phase}: ${detail}`);
  } finally {
    if (runtime) {
      Object.assign(result.metrics, runtime.metrics());
      runtime.dispose();
    }
    result.metrics.elapsedMs = performance.now() - started;
  }
  return result;
}
