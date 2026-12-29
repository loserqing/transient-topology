import { validateGeometry } from '../contract.js';
import { FAMILIES, PROGRAM_SCHEMA, PROGRAM_VERSION, normalizeProgram, validateFace, validateInherited } from './program.js';
import { buildTopology } from './topology.js';
import { GeometryWork, normalizeSeed, prepareGraph } from './work.js';
import { validateFacialFeatures } from '../../shared/facial-features.js';

export { FAMILIES, PROGRAM_SCHEMA, PROGRAM_VERSION, validateFace, validateInherited };

/** New compilation defaults to v3; archive readers supply their recorded
 * version (or explicitly v2 for an old facial archive without a version). */
export function resolveCompilerVersion(facialFeatures, compilerVersion) {
  if (compilerVersion === undefined) compilerVersion = facialFeatures ? 3 : 1;
  if (facialFeatures ? ![2,3].includes(compilerVersion) : compilerVersion !== 1) throw new TypeError('Invalid compilerVersion for observed features');
  return compilerVersion;
}

function plainGeometry(graph) {
  return {
    nodes: graph.nodes.map(({ id, x, y, r, shape, tone, rings }) => ({ id, x, y, r, shape, tone, rings })),
    edges: graph.edges, surfaces: graph.surfaces, orbits: graph.orbits, ports: graph.ports,
  };
}

export function validateProgram(raw) {
  const program = normalizeProgram(raw);
  validateGeometry(plainGeometry(buildTopology(program)));
  return program;
}

function provenanceOf(input = 'unattributed') {
  const raw = typeof input === 'string' ? { type: input } : input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || !['model', 'rehearsal', 'fallback', 'imported', 'unattributed'].includes(raw.type)) {
    throw new Error('规则来源须明确为 model/rehearsal/fallback/imported/unattributed');
  }
  const result = { type: raw.type };
  for (const key of ['model', 'requestId', 'reason']) if (raw[key] !== undefined) {
    if (typeof raw[key] !== 'string' || raw[key].length > 300) throw new Error('规则来源说明过长或无效');
    result[key] = raw[key];
  }
  return result;
}

function summaryOf(program, graph, provenance) {
  const adjacency = new Map(graph.nodes.map(n => [n.id, []]));
  for (const edge of graph.edges) { adjacency.get(edge.a).push(edge.b); adjacency.get(edge.b).push(edge.a); }
  const seen = new Set(); let components = 0;
  for (const node of graph.nodes) if (!seen.has(node.id)) {
    components++; const todo = [node.id]; seen.add(node.id);
    while (todo.length) for (const id of adjacency.get(todo.pop())) if (!seen.has(id)) { seen.add(id); todo.push(id); }
  }
  return {
    family: program.family, variant: program.variant, familyTitle: FAMILIES.find(f => f.id === program.family).title,
    nodeCount: graph.nodes.length, edgeCount: graph.edges.length, surfaceCount: graph.surfaces.length,
    portCount: graph.ports.length, components, independentCycles: graph.edges.length - graph.nodes.length + components,
    operationsApplied: program.operations.length, observationUsed: graph.observation.observed,
    provenance: { ...provenance },
  };
}

/** Compile bounded rule DATA into a trusted class plus an auditable class module.
 *  The emitted source is never evaluated by this implementation. */
export function compileProgram(raw, { seed = 1, face = [], inherited = [], facialFeatures = null, compilerVersion, provenance = 'unattributed' } = {}) {
  const program = validateProgram(raw);
  seed = normalizeSeed(seed);
  face = validateFace(face);
  facialFeatures = validateFacialFeatures(facialFeatures);
  compilerVersion = resolveCompilerVersion(facialFeatures, compilerVersion);
  inherited = validateInherited(inherited);
  provenance = provenanceOf(provenance);
  const graph = prepareGraph(buildTopology(program), { seed, face, inherited, facialFeatures, compilerVersion, openness: program.openness });
  validateGeometry(plainGeometry(graph));
  const ruleSource = JSON.stringify(program, null, 2);
  const defaults = { seed, tempo: program.tempo };
  class CompiledWork extends GeometryWork {
    constructor(options = {}) { super(graph, { ...defaults, seed: options.seed ?? seed }); }
  }
  // This module records concrete anchors, node styles, edges, membranes, ports,
  // and allowed motion primitives. Authorship of rules and compiler stay distinct.
  const source = `// Host-compiled structure program v${PROGRAM_VERSION}; no model JavaScript is executed.\n`
    + `import { GeometryWork } from '/src/generation/work.js';\n\n`
    + `export const ruleProvenance = ${JSON.stringify(provenance, null, 2)};\n`
    + `export const program = ${ruleSource};\n`
    + `const COMPILED_GRAPH = ${JSON.stringify(graph, null, 2)};\n\n`
    + `export default class TransientTopologyWork extends GeometryWork {\n`
    + `  constructor({ seed = ${seed} } = {}) {\n`
    + `    super(COMPILED_GRAPH, { seed, tempo: ${program.tempo} });\n`
    + `  }\n}\n`;
  const artifact = {
    version: PROGRAM_VERSION, program, source, ruleSource, provenance,
    face, inherited, seed, compilerVersion, Class: CompiledWork,
    ...(facialFeatures ? { facialFeatures } : {}),
    create: options => new CompiledWork(options),
    summary: summaryOf(program, graph, provenance),
  };
  // Check actual runtime geometry as well as the compiler's static data.
  validateGeometry(artifact.create().geometry());
  return artifact;
}

export function createGeneratedWork(program, options = {}) {
  return compileProgram(program, options).create();
}

/** Deterministic developer baseline for rehearsal/explicit fallback ONLY.
 *  Calling this function does not claim a model was involved. */
export function makeProgram(seed = 1, { family, face = [] } = {}) {
  seed = normalizeSeed(seed); validateFace(face);
  const definition = family === undefined ? FAMILIES[seed % FAMILIES.length] : FAMILIES.find(f => f.id === family);
  if (!definition) throw new Error('排练程序：未知构形家族');
  const variant = definition.variants[Math.floor(seed / FAMILIES.length) % definition.variants.length];
  const count = 16 + (seed % 5) * 2;
  const program = {
    version: PROGRAM_VERSION, family: definition.id, variant, count,
    tempo: 0.10 + (seed % 7) * 0.017, openness: 0.84 + (seed % 5) * 0.035,
    operations: [{ op: 'branch', at: seed % count, count: 1 + seed % 3 }],
    ports: [0, Math.floor(count / 2), count],
  };
  return validateProgram(program);
}
