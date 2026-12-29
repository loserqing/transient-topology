export const FULL_COOLDOWN_SECONDS = 50;
export const MAX_FAULT_AFFECTED = 8;

const livePhase = phase => phase === 'birth' || phase === 'active';
const sorted = values => [...new Set(values)].sort();
const finite = Number.isFinite;

function components(nodeIds, edges) {
  const adjacent = new Map(nodeIds.map(id => [id, []]));
  for (const { a, b } of edges) {
    if (!adjacent.has(a) || !adjacent.has(b)) continue;
    adjacent.get(a).push(b); adjacent.get(b).push(a);
  }
  const visited = new Set(), groups = [];
  for (const root of nodeIds) {
    if (visited.has(root)) continue;
    const group = [], pending = [root]; visited.add(root);
    while (pending.length) {
      const id = pending.pop(); group.push(id);
      for (const next of adjacent.get(id)) if (!visited.has(next)) {
        visited.add(next); pending.push(next);
      }
    }
    groups.push(group.sort());
  }
  return groups;
}

function membership(groups) {
  return new Map(groups.flatMap((group, index) => group.map(id => [id, index])));
}

/** Copy the admitted, bound graph. Births belong to the topology even while
 * their permit/birth protection has not ended; retiring machines do not.
 * Render strength, position and clocks do not change graph identity. */
export function captureTopology(world) {
  const nodes = new Map((world?.active || []).filter(item => livePhase(item.phase)
    && typeof item.id === 'string').map(item => [item.id, item]));
  const nodeIds = sorted(nodes.keys()), unique = new Map();
  for (const edge of world?.connections || []) {
    if (!nodes.has(edge.a) || !nodes.has(edge.b) || edge.a === edge.b
      || typeof edge.aPort !== 'string' || !edge.aPort.length
      || typeof edge.bPort !== 'string' || !edge.bPort.length) continue;
    if (['a', 'b'].some(side => {
      const portIds = nodes.get(edge[side]).portIds;
      return Array.isArray(portIds) && !portIds.includes(edge[`${side}Port`]);
    })) continue;
    const forward = edge.a < edge.b;
    const a = forward ? edge.a : edge.b, b = forward ? edge.b : edge.a;
    const aPort = forward ? edge.aPort : edge.bPort, bPort = forward ? edge.bPort : edge.aPort;
    const key = JSON.stringify([a, aPort, b, bPort]);
    unique.set(key, { id: typeof edge.id === 'string' ? edge.id : `${a}:${b}`, a, b, aPort, bPort, key });
  }
  const edges = [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { time: finite(world?.time) ? world.time : 0, nodeIds, edges,
    components: components(nodeIds, edges), signature: JSON.stringify([nodeIds, edges.map(edge => edge.key)]) };
}

function graphVariant(before, after) {
  let hash = 2166136261;
  for (const char of `${before.signature}>${after.signature}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  return hash % 3;
}

function closedCycles(nodeIds, retainedEdges, addedEdges) {
  const parents = new Map(nodeIds.map(id => [id, id]));
  const root = id => {
    let found = id;
    while (parents.get(found) !== found) found = parents.get(found);
    return found;
  };
  const join = edge => {
    const a = root(edge.a), b = root(edge.b);
    if (a === b) return false;
    parents.set(b, a); return true;
  };
  for (const edge of retainedEdges) join(edge);
  let count = 0;
  for (const edge of addedEdges) if (!join(edge)) count++;
  return count;
}

/** Classify actual edge changes, with removals applied before additions.
 * Isolated arrivals and leaf replacements remain local. A split is counted
 * only when surviving old nodes lose their former connecting paths.
 * The caller owns lastFullAt and updates it only after a full event. */
export function classifyTopologyChange(before, after, { oldId, newId, now = after.time, lastFullAt } = {}) {
  const beforeIds = new Set(before.nodeIds), afterIds = new Set(after.nodeIds);
  const oldEdges = new Map(before.edges.map(edge => [edge.key, edge]));
  const newEdges = new Map(after.edges.map(edge => [edge.key, edge]));
  const addedNodeIds = after.nodeIds.filter(id => !beforeIds.has(id));
  const removedNodeIds = before.nodeIds.filter(id => !afterIds.has(id));
  const addedEdges = after.edges.filter(edge => !oldEdges.has(edge.key));
  const removedEdges = before.edges.filter(edge => !newEdges.has(edge.key));
  const retainedEdges = after.edges.filter(edge => oldEdges.has(edge.key));
  const survivors = after.nodeIds.filter(id => beforeIds.has(id));
  const survivingGroups = components(survivors, retainedEdges);
  const survivorGroup = membership(survivingGroups);
  let splitComponents = 0;
  for (const group of before.components) {
    if (new Set(group.filter(id => afterIds.has(id)).map(id => survivorGroup.get(id))).size > 1) splitComponents++;
  }

  // A connected group of new pieces bridges components only if its actual
  // external bound edges reach at least two surviving groups.
  const arrivals = new Set(addedNodeIds);
  const arrivalGroups = components(addedNodeIds, after.edges.filter(edge => arrivals.has(edge.a) && arrivals.has(edge.b)));
  let bridgedComponents = 0;
  for (const group of arrivalGroups) {
    const ids = new Set(group), reached = new Set();
    for (const { a, b } of after.edges) {
      if (ids.has(a) && survivorGroup.has(b)) reached.add(survivorGroup.get(b));
      if (ids.has(b) && survivorGroup.has(a)) reached.add(survivorGroup.get(a));
    }
    if (reached.size > 1) bridgedComponents += reached.size;
  }
  const cycles = closedCycles(after.nodeIds, retainedEdges, addedEdges);
  const neighbors = (edges, id) => sorted(edges.flatMap(edge => edge.a === id ? [edge.b] : edge.b === id ? [edge.a] : []));
  const otherEdges = (edges, id) => edges.filter(edge => edge.a !== id && edge.b !== id).map(edge => edge.key);
  // Replacing one label in an otherwise identical graph is an ordinary
  // admission. Its intermediate removal can split a group or open a loop;
  // reconnecting exactly the same neighbours is not another reorganization.
  const sameNeighborhoodSubstitution = addedNodeIds.length === 1 && addedNodeIds[0] === newId
    && removedNodeIds.length === 1 && removedNodeIds[0] === oldId
    && JSON.stringify(neighbors(before.edges, oldId)) === JSON.stringify(neighbors(after.edges, newId))
    && JSON.stringify(otherEdges(before.edges, oldId)) === JSON.stringify(otherEdges(after.edges, newId));
  const structuralReason = sameNeighborhoodSubstitution ? null
    : cycles ? 'cycle-closed' : bridgedComponents > 1 ? 'components-bridged'
    : splitComponents ? 'component-split' : removedEdges.length >= 2 ? 'multiple-links-removed' : null;
  const elapsed = finite(now) && finite(lastFullAt) ? now - lastFullAt : Infinity;
  const cooldown = Boolean(structuralReason && elapsed < FULL_COOLDOWN_SECONDS);

  // New work, its direct neighbours and changed endpoints take priority.
  // Never expand those endpoints into a second ring of otherwise unchanged
  // machines: a local pigment leak must remain local to this admission.
  const affected = new Set();
  const include = id => { if (afterIds.has(id) && affected.size < MAX_FAULT_AFFECTED) affected.add(id); };
  include(newId);
  addedNodeIds.forEach(include);
  for (const edge of after.edges) {
    if (edge.a === newId) include(edge.b);
    if (edge.b === newId) include(edge.a);
  }
  for (const edge of [...removedEdges, ...addedEdges]) { include(edge.a); include(edge.b); }
  if (addedEdges.length || removedEdges.length || addedNodeIds.length || removedNodeIds.length) include(oldId);
  const changed = Boolean(addedEdges.length || removedEdges.length || addedNodeIds.length || removedNodeIds.length);
  return { level: structuralReason && !cooldown ? 'full' : 'local',
    reason: cooldown ? 'reorganization-cooldown' : structuralReason || (addedNodeIds.length ? 'local-admission' : changed ? 'local-link-change' : 'unchanged'),
    structuralReason, sameNeighborhoodSubstitution, cooldown, cooldownRemaining: cooldown ? FULL_COOLDOWN_SECONDS - elapsed : 0,
    affectedIds: changed ? [...affected] : [], variant: graphVariant(before, after),
    counts: { addedNodes: addedNodeIds.length, removedNodes: removedNodeIds.length,
      addedEdges: addedEdges.length, removedEdges: removedEdges.length,
      splitComponents, bridgedComponents, closedCycles: cycles,
      componentsBefore: before.components.length, componentsAfter: after.components.length,
      oldDegree: before.edges.filter(edge => edge.a === oldId || edge.b === oldId).length,
      newDegree: after.edges.filter(edge => edge.a === newId || edge.b === newId).length } };
}

const QUIET = Object.freeze({ background: '#000000', gain: 0, inverted: false, phase: 'quiet', active: false,
  visualStyle: 'mono', affectedIds: Object.freeze([]) });
const FULL_SECONDS = Object.freeze([.82, .86, .90]);
const LOCAL_SECONDS = Object.freeze([.38, .42, .46]);
const variantOf = event => Number.isInteger(event?.variant) && event.variant >= 0 && event.variant < 3 ? event.variant : 0;

export function faultDuration(event) {
  return event?.level === 'full' ? FULL_SECONDS[variantOf(event)]
    : event?.level === 'local' ? LOCAL_SECONDS[variantOf(event)] : 0;
}

const FULL_CUTS = Object.freeze([
  { end: .045, phase: 'gap' },
  { end: .165, phase: 'invert', inverted: true },
  { end: .24, phase: 'gap' },
  { end: .31, phase: 'pigment', visualStyle: 'fault' },
  { end: .86, phase: 'settle' },
]);
const LOCAL_CUTS = Object.freeze([
  { end: .07, phase: 'pigment', visualStyle: 'fault' },
  { end: .15, phase: 'gap' },
  { end: .24, phase: 'pigment', visualStyle: 'fault' },
  { end: .42, phase: 'settle' },
]);

/** Stable, small metadata travels with the completed visual frame. The cut's
 * World timestamp lets audio reject stale frames without sampling a fleeting
 * inversion through the slower continuous-motion channel. */
export function faultMetadata(event, cut, phase, cutAt) {
  const source = event.source === 'ambient' ? 'ambient' : 'topology';
  const id = `${source}:${event.at}:${variantOf(event)}:${(event.affectedIds || []).join(',')}`;
  return { id: id.slice(0, 192), at: event.at, cutAt, cut, phase, source, level: event.level };
}

/** Read one present cut from World time; never queue missed cuts. For local
 * events pigment applies ONLY to affectedIds, with a mono global scene.
 * A full event contains one genuine final-composite inversion. Neither level
 * moves geometry or replaces the background with a saturated colour field. */
export function faultAt(time, event) {
  const duration = faultDuration(event);
  if (!finite(time) || !finite(event?.at) || !duration) return QUIET;
  if (time < event.at || time >= event.at + duration) return QUIET;
  const affectedIds = [...new Set((event.affectedIds || []).filter(id => typeof id === 'string'))].slice(0, MAX_FAULT_AFFECTED);
  if (event.level === 'local' && !affectedIds.length) return QUIET;
  const full = event.level === 'full', cuts = full ? FULL_CUTS : LOCAL_CUTS;
  const unit = duration / (full ? .86 : .42);
  const index = cuts.findIndex(value => time < event.at + value.end * unit);
  const cutIndex = index < 0 ? cuts.length - 1 : index, cut = cuts[cutIndex];
  return { background: '#000000', gain: 0, inverted: cut.inverted === true,
    phase: cut.phase, active: true, visualStyle: cut.visualStyle || 'mono', affectedIds,
    fault: faultMetadata(event, cutIndex, cut.phase, event.at + (cuts[cutIndex - 1]?.end || 0) * unit) };
}
