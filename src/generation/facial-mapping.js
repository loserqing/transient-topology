import { FEATURE_GROUPS, describeFacialFeatures } from '../../shared/facial-features.js';

// These are anatomical source indices, not newly estimated or invented points.
// The legacy 22 additional joints preserve the authored mechanical forms.
export const FACIAL_NODE_GROUPS = Object.freeze([
  ['leftEye', [263, 386, 362, 374], true, 1],
  ['rightEye', [33, 159, 133, 145], true, 1],
  ['leftBrow', [300, 336], false, 0],
  ['rightBrow', [70, 107], false, 0],
  ['nose', [168, 98, 1, 327], false, 3],
  ['outerLips', [61, 0, 291, 17], true, 2],
  ['innerLips', [13, 14], false, 2],
].map(([id, sourceIndices, closed, tone]) => Object.freeze({
  id, label: id === 'nose' ? '鼻梁与鼻翼' : FEATURE_GROUPS.find(group => group.id === id).label,
  sourceIndices: Object.freeze(sourceIndices), closed, tone,
})));

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
function limitVector(x, y, maximum) {
  const length = Math.hypot(x, y), scale = length > maximum ? maximum / length : 1;
  return { x: x * scale, y: y * scale };
}

// Conservative whole-cycle radial bound before world pull (at most .08/axis).
// Attach only to original roots: nested operation hinges remain unmodified.
function rootReach(node) {
  if (['rotor', 'index', 'gate'].includes(node.motion)) {
    return Math.hypot(node.axisX, node.axisY) + Math.hypot(node.x - node.axisX, node.y - node.axisY);
  }
  return Math.hypot(node.x, node.y) + (node.motion === 'conveyor' ? .15 : ['slider', 'latch'].includes(node.motion) ? .12 : 0);
}

/** Add measured feature linkages to the already mapped authored mechanism.
 * Geometry follows source xy; model-relative z changes the joint radius only.
 * Every attachment is an actual edge and a rigid parent in GeometryWork. */
function appendLegacyFacialTopology(graph, features, { openness = 1 } = {}) {
  if (!features) return;
  const roots = graph.nodes.filter(node => node.anchorId === undefined && rootReach(node) <= 1.55);
  if (!roots.length) throw new Error('Facial topology requires a bounded original mechanical root');
  const groups = [];
  for (const spec of FACIAL_NODE_GROUPS) {
    const points = spec.sourceIndices.map(index => features.points[index]);
    const centroid = [0, 1, 2].map(axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
    // The measured centroid selects the closest mechanical joint. This changes
    // actual graph connections when the observation crosses a joint boundary.
    const target = { x: centroid[0] * openness, y: centroid[1] * openness };
    const anchor = roots.reduce((best, node) => {
      const distance = Math.hypot(node.x - target.x, node.y - target.y);
      return distance < best.distance ? { node, distance } : best;
    }, { node: roots[0], distance: Infinity }).node;
    const offset = limitVector((target.x - anchor.x) * .18, (target.y - anchor.y) * .18, .08);
    const spread = Math.max(...points.map(point => Math.hypot(point[0] - centroid[0], point[1] - centroid[1])));
    // One scale per feature preserves measured angles/relative lengths, even
    // for bounded but extreme archived input. No point-by-point clamping.
    const localScale = Math.min(.65 * openness, .16 / Math.max(spread, 1e-9));
    const nodeIds = points.map((point, index) => {
      const id = `f_${spec.id}_${index}`;
      graph.nodes.push({ id,
        x: anchor.x + offset.x + (point[0] - centroid[0]) * localScale,
        y: anchor.y + offset.y + (point[1] - centroid[1]) * localScale,
        r: .018 + .006 * clamp(-point[2], -1, 1), shape: 'square', tone: spec.tone, rings: 1,
        motion: 'still', axisX: anchor.x, axisY: anchor.y, anchorId: anchor.id, phase: 0, direction: 1,
      });
      return id;
    });
    for (let index = 1; index < nodeIds.length; index++) graph.edges.push({a:nodeIds[index - 1], b:nodeIds[index], kind:'rod'});
    if (spec.closed) graph.edges.push({a:nodeIds.at(-1), b:nodeIds[0], kind:'rod'});
    const attachment = { a: anchor.id, b: nodeIds[0] };
    graph.edges.push({ ...attachment, kind: 'rod' });
    groups.push({ id: spec.id, label: spec.label, sourceIndices: [...spec.sourceIndices], nodeIds, closed: spec.closed,
      anchorId: anchor.id, centroid,
      projection: { localScale, offsetX: offset.x, offsetY: offset.y, maxOffset: .24 }, attachment });
  }
  graph.facialMapping = { version: 1, pointCount: 478, addedNodeCount: 22, groups,
    facts: { measurements: describeFacialFeatures(features),
      rule: 'measured-xy-to-rigid-linkages', attachmentRule: 'nearest-bounded-original-root-to-measured-centroid',
      depthRule: 'relative-z-to-joint-radius', maxLocalRadius: .24, additionalEdges: 25 } };
}

const round = value => Number(value.toFixed(6));
const TAU = Math.PI * 2;
export const FACIAL_COLLAPSE = Object.freeze({ distanceStep: .045, directionSteps: 8, relativeDepthStep: .08 });

/** Version three reduces 22 observations to 11 cross-region logic joints.
 * No output receives anatomical xy or a feature contour. Measurements become
 * discrete register values; those values choose rails, lengths and graph links. */
function appendCollapsedFacialTopology(graph, features, { openness = 1 } = {}) {
  const roots = graph.nodes.filter(node => node.anchorId === undefined && rootReach(node) <= 1.55);
  if (!roots.length) throw new Error('Facial topology requires a bounded original mechanical root');
  const sources = FACIAL_NODE_GROUPS.flatMap(group => group.sourceIndices.map(sourceIndex => ({ group: group.id, sourceIndex })));
  const joints = [], sourceToNode = new Map(), axes = [[1,0],[0,1],[-1,0],[0,-1]];
  for (let index = 0; index < 11; index++) {
    // Opposite halves of the source register always mix two different regions.
    const pair = [sources[index], sources[index + 11]];
    const [a,b] = pair.map(source => features.points[source.sourceIndex]);
    const dx = b[0] - a[0], dy = b[1] - a[1], relativeDepth = b[2] - a[2];
    const distance = Math.hypot(dx,dy), direction = (Math.atan2(dy,dx) + TAU) % TAU;
    const bins = { span: clamp(Math.round(distance / FACIAL_COLLAPSE.distanceStep), 1, 32),
      direction: Math.round(direction / (TAU / FACIAL_COLLAPSE.directionSteps)) % FACIAL_COLLAPSE.directionSteps,
      depth: clamp(Math.round(relativeDepth / FACIAL_COLLAPSE.relativeDepthStep) + 4, 0, 8) };
    // Slot order is authored and stable; all variable choices are measured.
    const anchor = roots[(bins.span * 3 + bins.direction + bins.depth + index * 2) % roots.length];
    const axis = (bins.direction + Math.floor(bins.span / 3) + index) % 4, [ux,uy] = axes[axis];
    const rodLength = (.055 + bins.span * .00475) * openness;
    const lateralOffset = (bins.depth % 3 - 1) * .024 * openness;
    const nodeId = `f_logic_${index}`;
    graph.nodes.push({ id: nodeId, x: anchor.x + ux * rodLength - uy * lateralOffset,
      y: anchor.y + uy * rodLength + ux * lateralOffset,
      r: .018 + (bins.depth % 3) * .004, shape: 'square', tone: (bins.span + bins.direction + index) % 4, rings: 1,
      motion: 'still', axisX: anchor.x, axisY: anchor.y, anchorId: anchor.id, phase: 0, direction: 1 });
    const attachment = { a: anchor.id, b: nodeId };
    graph.edges.push({ ...attachment, kind: 'rod' });
    // An acyclic cross-region register tree replaces every eye/lip loop.
    const predecessorId = index ? joints[(bins.span + bins.direction + bins.depth) % index].nodeId : null;
    if (predecessorId) graph.edges.push({ a: predecessorId, b: nodeId, kind: 'thread' });
    pair.forEach(source => sourceToNode.set(source.sourceIndex, nodeId));
    joints.push({ nodeId, sourceIndices: pair.map(source => source.sourceIndex), sourceGroups: pair.map(source => source.group),
      metrics: { distance: round(distance), direction: round(direction), relativeDepth: round(relativeDepth) },
      bins, anchorId: anchor.id, attachment, predecessorId, axis, rodLength, lateralOffset });
  }
  const groups = FACIAL_NODE_GROUPS.map(group => ({ id: group.id, label: group.label,
    sourceIndices: [...group.sourceIndices], nodeIds: group.sourceIndices.map(index => sourceToNode.get(index)), closed: false }));
  graph.facialMapping = { version: 2, pointCount: 478, selectedPointCount: 22, addedNodeCount: 11, groups, joints,
    facts: { measurements: describeFacialFeatures(features), rule: 'cross-feature-pairs-to-quantized-linkages',
      attachmentRule: 'measured-registers-select-bounded-original-root', depthRule: 'relative-depth-difference-to-discrete-register',
      quantization: { ...FACIAL_COLLAPSE }, sourceDimension: 66, outputJoints: 11, maxLocalRadius: .21, additionalEdges: 21 } };
}

export function appendFacialTopology(graph, features, { openness = 1, compilerVersion = 3 } = {}) {
  if (!features) return;
  if (compilerVersion === 2) appendLegacyFacialTopology(graph, features, { openness });
  else if (compilerVersion === 3) appendCollapsedFacialTopology(graph, features, { openness });
  else throw new Error('Unsupported facial compilerVersion');
}
