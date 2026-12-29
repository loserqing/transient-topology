import { World, WORLD_LIMITS } from '../world.js';
import { mountingBox, mountingGap } from '../mount-envelope.js';

// Fixed installation regions, exclusive to this C-screen study. Membership is
// recoverable from the persisted mount, so snapshots need no parallel schema.
const REGIONS = Object.freeze([
  Object.freeze({ id: 'primary', x: -.52, y: .045, minX: -1.22, maxX: -.025, minY: -.72, maxY: .72, capacity: 10 }),
  Object.freeze({ id: 'secondary', x: .52, y: .045, minX: .025, maxX: 1.22, minY: -.68, maxY: .68, capacity: 8 }),
]);
const plans = new WeakMap();
const living = item => item.phase === 'active' || item.phase === 'birth';
const occupying = item => living(item) || item.phase === 'dissolving';
const regionOf = item => item.x < 0 ? REGIONS[0] : REGIONS[1];
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const degreeOf = (connections, id) => connections.filter(edge => edge.a === id || edge.b === id).length;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function components(items, connections) {
  const ids = new Set(items.map(item => item.id)), found = new Map();
  for (const id of ids) {
    if (found.has(id)) continue;
    const queue = [id]; found.set(id, id);
    for (const current of queue) for (const edge of connections) {
      const next = edge.a === current ? edge.b : edge.b === current ? edge.a : null;
      if (ids.has(next) && !found.has(next)) { found.set(next, id); queue.push(next); }
    }
  }
  return found;
}

function chooseRegion(items, hint) {
  const old = hint?.oldMount || items.find(item => item.id === hint?.oldId);
  if (old && Number.isFinite(old.x)) return regionOf(old);
  const residents = items.filter(living);
  const counts = REGIONS.map(region => residents.filter(item => regionOf(item) === region).length);
  if (counts[0] < 3 && counts[1] === 0) return REGIONS[0];
  if (counts[1] === 0) return REGIONS[1];
  return REGIONS[counts[0] / REGIONS[0].capacity <= counts[1] / REGIONS[1].capacity ? 0 : 1];
}

/** Only real, available, local endpoints become requested World relations. */
export function assemblyProposal(world, _sequence, replacementHint) {
  const region = chooseRegion(world.items, replacementHint);
  const members = world.active.filter(item => living(item) && regionOf(item) === region);
  const eligible = world.active.filter(item => living(item) && item.arrangement?.mode !== 'independent'
    && degreeOf(world.connections, item.id) < 3);
  const old = replacementHint?.oldMount || world.get(replacementHint?.oldId);
  const reference = old && regionOf(old) === region ? old : region;
  const neighbors = new Set(replacementHint?.neighborIds || []);
  const local = eligible.filter(item => regionOf(item) === region).sort((a, b) =>
    (neighbors.has(b.id) - neighbors.has(a.id)) || distance(a, reference) - distance(b, reference) || a.id.localeCompare(b.id));
  let targets = [];
  if (!members.length) {
    // Exactly one initial cross-group shaft connects the secondary assembly.
    const roots = eligible.filter(item => item.scale >= .29);
    targets = [...(roots.length ? roots : eligible)].sort((a, b) => distance(a, region) - distance(b, region)).slice(0, 1);
  } else if (local.length) {
    targets = [local[0]];
    if (local.length >= 2) {
      const parts = components(members, world.connections);
      let best = null;
      for (let i = 0; i < local.length; i++) for (const b of local.slice(i + 1)) {
        const a = local[i], span = distance(a, b);
        const repairsSplit = parts.get(a.id) !== parts.get(b.id);
        if (span > .67 && !repairsSplit) continue;
        const joined = world.connections.some(edge => (edge.a === a.id && edge.b === b.id) || (edge.a === b.id && edge.b === a.id));
        const score = span + (distance(a, reference) + distance(b, reference)) * .35
          - (joined ? .12 : 0) - (neighbors.has(a.id) ? .12 : 0) - (neighbors.has(b.id) ? .12 : 0)
          - (repairsSplit ? 4 : 0);
        if (!best || score < best.score) best = { a, b, score };
      }
      if (best) targets = [best.a, best.b];
    }
  }
  plans.set(world, { region, hint: replacementHint, root: !members.length });
  return { mode: targets.length === 2 ? 'bridge' : 'cluster', targets: targets.map(item => item.id) };
}

function placeGroupedAssembly({ items, proposal, envelope, envelopes, limits = WORLD_LIMITS }, plan, margin = 0) {
  const region = plan?.region || chooseRegion(items);
  // A wider new form may not fit the narrow pocket left by its predecessor.
  // Search a bounded outer band before rejecting it; keep the shared divider,
  // all old mounts and the complete collision/motion envelope unchanged.
  const area = { minX: region.minX - (region === REGIONS[0] ? margin : 0),
    maxX: region.maxX + (region === REGIONS[1] ? margin : 0),
    minY: region.minY - margin, maxY: region.maxY + margin };
  const occupied = items.filter(occupying);
  const members = occupied.filter(item => regionOf(item) === region);
  const root = plan?.root ?? !members.length;
  const requested = proposal.targets.map(id => items.find(item => item.id === id)).filter(Boolean);
  const boxes = new Map(occupied.map(item => [item.id, mountingBox(item, envelopes?.get(item.id))]));
  const hint = plan?.hint, old = hint?.oldMount || items.find(item => item.id === hint?.oldId);
  const vacant = items.filter(item => item.phase === 'archived' && regionOf(item) === region).slice(-20);
  const nominal = members.length < 4 ? .215 : members.length < 7 ? .195 : .175;
  // A replacement starts at a normal component size again. Inheriting only a
  // previously reduced mount would make every subsequent generation smaller.
  const desired = root ? (region === REGIONS[0] ? .325 : .295)
    : old ? Math.max(old.scale || 0, nominal, .19) : nominal;
  const minimum = root ? .29 : .12;
  const scales = [];
  for (let scale = desired; scale > minimum + 1e-8; scale -= .015) scales.push(scale);
  scales.push(minimum);
  let best = null;
  for (const scale of scales) {
    const candidates = [], seen = new Set();
    const add = (x, y, rotation) => {
      if (![x, y, rotation].every(Number.isFinite)) return;
      if (Math.abs(x) > limits.x || Math.abs(y) > limits.y) return;
      const key = `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}:${rotation}`;
      if (seen.has(key)) return;
      seen.add(key);
      const mount = { x, y, scale, rotation }, box = mountingBox(mount, envelope);
      if (box.minX < area.minX - 1e-9 || box.maxX > area.maxX + 1e-9
        || box.minY < area.minY - 1e-9 || box.maxY > area.maxY + 1e-9) return;
      if (occupied.some(item => mountingGap(box, boxes.get(item.id)) < .006 - 1e-9)) return;
      candidates.push({ ...mount, box });
    };
    for (const rotation of [0, Math.PI / 2]) {
      const own = mountingBox({ x: 0, y: 0, scale, rotation }, envelope);
      add(region.x, region.y, rotation);
      if (old) add(old.x, old.y, rotation);
      for (const slot of vacant) add(slot.x, slot.y, rotation);
      const xs = [region.x, area.minX - own.minX, area.maxX - own.maxX];
      const ys = [region.y, area.minY - own.minY, area.maxY - own.maxY];
      for (const item of members) {
        const box = boxes.get(item.id);
        const left = box.minX - .014 - own.maxX, right = box.maxX + .014 - own.minX;
        const top = box.minY - .014 - own.maxY, bottom = box.maxY + .014 - own.minY;
        add(left, item.y, rotation); add(right, item.y, rotation);
        add(item.x, top, rotation); add(item.x, bottom, rotation);
        xs.push(left, right, item.x); ys.push(top, bottom, item.y);
      }
      // Tangency intersections fill an existing local pocket; they do not move
      // any old mount. Both orientations use the complete motion envelope.
      for (const x of xs) for (const y of ys) add(x, y, rotation);
      if (root && requested[0]) add(region.x, clamp(requested[0].y, area.minY - own.minY, area.maxY - own.maxY), rotation);
    }
    for (const candidate of candidates) {
      const localTargets = requested.filter(item => regionOf(item) === region);
      const reference = old || region;
      const bounds = members.reduce((b, item) => { const box = boxes.get(item.id); return {
        minX: Math.min(b.minX, box.minX), maxX: Math.max(b.maxX, box.maxX),
        minY: Math.min(b.minY, box.minY), maxY: Math.max(b.maxY, box.maxY),
      }; }, candidate.box);
      const area = (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY);
      const axis = localTargets.some(item => Math.min(Math.abs(item.x - candidate.x), Math.abs(item.y - candidate.y)) < 1e-8);
      const nearestGap = members.length ? Math.min(...members.map(item => mountingGap(candidate.box, boxes.get(item.id)))) : 0;
      let score = distance(candidate, reference) * (old ? 2.8 : .6) + area * 1.5 + nearestGap * 2
        + localTargets.reduce((sum, item) => sum + distance(candidate, item), 0) * 1.2 - (axis ? .16 : 0);
      if (root) score = distance(candidate, region) + (requested[0] ? Math.abs(candidate.y - requested[0].y) * .6 : 0);
      if (!best || score < best.score) best = { ...candidate, score };
    }
    if (best) break;
  }
  if (!best && margin < .28) return placeGroupedAssembly({ items, proposal, envelope, envelopes, limits }, plan, margin + .14);
  if (!best) throw new Error('C demo assembly has no collision-free mounting pocket');
  return { x: best.x, y: best.y, scale: best.scale, rotation: best.rotation, targets: requested.map(item => item.id) };
}

/** A real World with an explicitly selected host placement policy. */
export function createAssemblyWorld(snapshot) {
  let world;
  world = new World(snapshot, { placeAssembly: args => {
    const plan = plans.get(world);
    const result = placeGroupedAssembly(args, plan);
    plans.delete(world);
    return result;
  } });
  return world;
}

/** Detached, frozen read model, derived solely from mounts and actual edges. */
export function assemblyGroups(world) {
  const groups = REGIONS.map(region => {
    const members = world.active.filter(item => regionOf(item) === region);
    const ids = new Set(members.map(item => item.id));
    const anchor = [...members].sort((a, b) => b.scale - a.scale || a.id.localeCompare(b.id))[0];
    return Object.freeze({ id: region.id, anchorId: anchor?.id || null,
      center: Object.freeze({ x: region.x, y: region.y }),
      memberIds: Object.freeze(members.map(item => item.id)),
      edgeIds: Object.freeze(world.connections.filter(edge => ids.has(edge.a) && ids.has(edge.b)).map(edge => edge.id)),
    });
  });
  const crossEdgeIds = world.connections.filter(edge => {
    const a = world.get(edge.a), b = world.get(edge.b);
    return a && b && regionOf(a) !== regionOf(b);
  }).map(edge => edge.id);
  return Object.freeze({ groups: Object.freeze(groups), crossEdgeIds: Object.freeze(crossEdgeIds) });
}
