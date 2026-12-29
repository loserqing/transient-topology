import { mountingBox, mountingGap } from './mount-envelope.js';
/** Fixed host-owned mounting layout. Programs and agents may choose relations;
 * this module turns those existing choices into size and installation axes. */
const DEFAULT_LIMITS = Object.freeze({ x: 1.25, y: .78 });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const living = item => item.phase === 'birth' || item.phase === 'active';
const occupying = item => living(item) || item.phase === 'dissolving';
const SECOND_CENTER = Object.freeze({ x: .64, y: -.18 });
// Legacy classes without measured envelopes retain their old mounting proxy.
// New generated works use their full mechanical AABB; glows may share a field.
const footprint = item => item.scale + .01;

/** Derived from fields already persisted in version-one world snapshots. */
export function assemblyRole(item) {
  if (item.arrangement?.mode === 'independent') return 'independent';
  if (item.arrangement?.mode === 'bridge') return 'bridge';
  return item.scale >= .29 ? 'anchor' : 'cluster';
}

function randomSource(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function radicalInverse(index, base) {
  let value = 0, place = 1 / base;
  while (index > 0) { value += index % base * place; index = Math.floor(index / base); place /= base; }
  return value;
}

/** Pure and bounded. Existing mounts are never changed or repacked. */
export function placeAssembly({ items = [], connections = [], proposal = { mode: 'cluster', targets: [] },
  seed = 1, sequence = 1, limits = DEFAULT_LIMITS, packingScale, envelope = null, envelopes = new Map() } = {}) {
  const residents = items.filter(living), occupied = items.filter(occupying), random = randomSource(seed ^ Math.imul(sequence, 2654435761));
  const mode = proposal?.mode || 'cluster', requested = proposal?.targets || [];
  const degree = new Map();
  for (const edge of connections) for (const id of [edge.a, edge.b]) degree.set(id, (degree.get(id) || 0) + 1);
  const connected = residents.filter(item => assemblyRole(item) !== 'independent');
  const anchors = connected.filter(item => assemblyRole(item) === 'anchor');
  let role = mode;
  if (mode === 'cluster' && !requested.length && (!connected.length
      || (!anchors.length && residents.length >= 6) || (anchors.length === 1 && connected.length >= 6))) role = 'anchor';
  const sample = random();
  const desiredScale = role === 'anchor' ? (anchors.length ? .305 : .33)
    : role === 'bridge' ? (residents.length < 6 ? .27 : residents.length < 11 ? .255 : .24)
      : role === 'independent' ? (residents.length < 10 ? .23 : .21)
        : Math.max(.17, Math.round(([.225, .20, .18, .215, .19][Math.floor(sample * 5)]
          - (residents.length >= 12 ? .035 : residents.length >= 6 ? .02 : 0)) * 1000) / 1000);
  const scale = packingScale ?? desiredScale;
  const shapeAware = Boolean(envelope);
  const radius = footprint({ scale });
  const occupiedBoxes = new Map(occupied.map(item => [item.id, mountingBox(item, envelopes.get(item.id))]));
  const boxAt = (x,y,rotation=0) => mountingBox({x,y,scale,rotation},envelope);
  const gapTo = (candidate, other) => shapeAware ? mountingGap(candidate.box, occupiedBoxes.get(other.id))
    : distance(candidate, other) - radius - footprint(other);
  const eligible = connected.filter(item => (degree.get(item.id) || 0) < 3);
  let targets = requested.map(id => residents.find(item => item.id === id)).filter(Boolean);
  const rootOf = item => anchors.reduce((best, anchor) => !best || distance(item, anchor) < distance(item, best) ? anchor : best, null);
  let preferredRoot = null;
  if (!requested.length && (role === 'cluster' || role === 'bridge' || (role === 'anchor' && anchors.length))) {
    if (role === 'anchor') {
      // The second dense region retains one real link to the first assembly.
      targets = [...eligible].sort((a,b) => distance(a, SECOND_CENTER) - distance(b, SECOND_CENTER)).slice(0,1);
    } else if (role === 'bridge' && anchors.length > 1) {
      targets = anchors.flatMap(anchor => eligible.filter(item => rootOf(item)?.id === anchor.id)
        .sort((a,b) => distance(a, {x:0,y:0}) - distance(b, {x:0,y:0})).slice(0,1)).slice(0,2);
    } else {
      preferredRoot = [...anchors].filter(anchor => eligible.some(item => rootOf(item)?.id === anchor.id))
        .sort((a,b) => connected.filter(item => rootOf(item)?.id === a.id).length
          - connected.filter(item => rootOf(item)?.id === b.id).length)[0] || null;
    }
    if (!targets.length) targets = [...eligible].filter(item => !preferredRoot || rootOf(item)?.id === preferredRoot.id).sort((a, b) => {
      const rank = item => (assemblyRole(item) === 'anchor' ? -2.3 : 0)
        + Math.max(degree.get(item.id) || 0, residents.filter(other => other !== item
          && distance(item, other) < item.scale + other.scale + .11).length) * .8
        + residents.indexOf(item) * .045;
      return rank(a) - rank(b);
    }).slice(0, role === 'bridge' ? 2 : 1);
  }
  if (!occupied.length) return { x: role === 'independent' ? .58 : -.40, y: .025, scale, rotation: 0, targets: [] };
  const smallRadius = shapeAware ? Math.min((envelope.maxX-envelope.minX)*scale/2,
    (envelope.maxY-envelope.minY)*scale/2)+.01 : radius;
  const xMax = limits.x - smallRadius, yMax = limits.y - smallRadius;
  const candidates = [], seen = new Set();
  const add = (x, y, rotation) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (shapeAware && preferredRoot && rootOf({x,y})?.id !== preferredRoot.id) return;
    const target=targets[0];
    rotation ??= target && Math.abs(y-target.y)>Math.abs(x-target.x) ? Math.PI/2 : 0;
    const box=shapeAware?boxAt(x,y,rotation):null;
    if(shapeAware ? box.minX < -limits.x-1e-9 || box.maxX > limits.x+1e-9 || box.minY < -limits.y-1e-9 || box.maxY > limits.y+1e-9
      : Math.abs(x) > xMax+1e-9 || Math.abs(y) > yMax+1e-9) return;
    const key = `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}:${shapeAware?rotation:0}`;
    if (!seen.has(key)) { seen.add(key); candidates.push({ x, y, ...(shapeAware?{rotation,box}:{}) }); }
  };
  const gap = role === 'independent' ? .115 : role === 'anchor' ? .055 : .024;
  // An existing axis is a real mounting datum. Adjacent candidates share X or Y
  // exactly; their varying sizes prevent these local axes becoming one grid.
  const axes = targets.length ? [...targets, ...occupied.filter(item => !targets.includes(item))] : occupied;
  for (const other of axes) {
    if(shapeAware){
      const b=occupiedBoxes.get(other.id),space=Math.max(gap,assemblyRole(other)==='independent'?.115:0);
      for(const rotation of [0,Math.PI/2]){
        const own=boxAt(0,0,rotation);
        for(const extension of [0,.06]){
          add(b.maxX+space+extension-own.minX,other.y,rotation);
          add(b.minX-space-extension-own.maxX,other.y,rotation);
          add(other.x,b.maxY+space+extension-own.minY,rotation);
          add(other.x,b.minY-space-extension-own.maxY,rotation);
        }
      }
    }else{
      const spacing = radius + footprint(other) + Math.max(gap, assemblyRole(other) === 'independent' ? .115 : 0);
      for (const extension of [0, .06, .14]) for (const sign of [-1, 1]) {
        add(other.x + sign * (spacing + extension), other.y);
        add(other.x, other.y + sign * (spacing + extension));
      }
    }
  }
  if (targets.length >= 2) {
    const [a, b] = targets, dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    add(middle.x, middle.y); add(a.x, b.y); add(b.x, a.y);
    // A close pair needs a bridge on an offset crossbar, not on top of either
    // specimen. Distant pairs can mount the bridge directly in their interval.
    const reach = radius + Math.max(footprint(a), footprint(b)) + gap;
    const height = Math.sqrt(Math.max(0, reach ** 2 - (length / 2) ** 2));
    for (const offset of [height, height + .07]) for (const sign of [-1, 1]) {
      add(middle.x - dy / length * offset * sign, middle.y + dx / length * offset * sign);
      add(middle.x, middle.y + offset * sign); add(middle.x + offset * sign, middle.y);
    }
  }
  // Local axis intersections complete missing corners without imposing a
  // uniform whole-canvas grid. Boundary projections preserve axes near edges.
  for (const a of occupied) {
    add(clamp(a.x, -xMax, xMax), -yMax); add(clamp(a.x, -xMax, xMax), yMax);
    add(-xMax, clamp(a.y, -yMax, yMax)); add(xMax, clamp(a.y, -yMax, yMax));
    for (const b of occupied) add(a.x, b.y);
  }
  // Exact disk tangencies find narrow remaining pockets which the sparse
  // packing reserve can miss. At most 19 occupants; admission-only work.
  if(shapeAware){
    // Rectangle tangencies fill narrow mechanical pockets without moving old
    // mounts. Both quarter-turns are evaluated with their true oriented bounds.
    for(const rotation of [0,Math.PI/2]){
      const own=boxAt(0,0,rotation),xs=[-limits.x-own.minX,limits.x-own.maxX],ys=[-limits.y-own.minY,limits.y-own.maxY];
      for(const other of occupied){const b=occupiedBoxes.get(other.id);xs.push(b.maxX+.006-own.minX,b.minX-.006-own.maxX);ys.push(b.maxY+.006-own.minY,b.minY-.006-own.maxY);}
      for(const x of xs)for(const y of ys)add(x,y,rotation);
    }
  }
  for (let index = 0; !shapeAware && index < occupied.length; index++) {
    const a = occupied[index], ra = radius + footprint(a) + .006;
    for (const x of [-xMax, xMax]) {
      const square = ra * ra - (x - a.x) ** 2;
      if (square >= 0) { add(x, a.y + Math.sqrt(square)); add(x, a.y - Math.sqrt(square)); }
    }
    for (const y of [-yMax, yMax]) {
      const square = ra * ra - (y - a.y) ** 2;
      if (square >= 0) { add(a.x + Math.sqrt(square), y); add(a.x - Math.sqrt(square), y); }
    }
    for (const b of occupied.slice(index + 1)) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), rb = radius + footprint(b) + .006;
      if (d < 1e-8 || d > ra + rb || d < Math.abs(ra - rb)) continue;
      const along = (ra * ra - rb * rb + d * d) / (2 * d), height = Math.sqrt(Math.max(0, ra * ra - along * along));
      for (const sign of [-1, 1]) add(a.x + dx / d * along - dy / d * height * sign,
        a.y + dy / d * along + dx / d * height * sign);
    }
  }
  add(-.40, .025); add(SECOND_CENTER.x, SECOND_CENTER.y); add(.67, -.27); add(.77, .30);
  // Deterministic packing reserve for a full 18-piece scene. These points are
  // fallbacks; at ordinary density explicit target axes dominate the score.
  const offset = 1 + (seed >>> 0) % 127;
  for (let index = offset; index < offset + 320; index++) {
    add((radicalInverse(index, 2) * 2 - 1) * xMax, (radicalInverse(index, 3) * 2 - 1) * yMax);
  }
  let best = null;
  for (const candidate of candidates) {
    let clearance = Infinity, overlap = 0, isolationPenalty = 0, closest = Infinity;
    for (const other of occupied) {
      const d = distance(candidate, other), edgeGap = gapTo(candidate,other);
      const isolated = role === 'independent' || assemblyRole(other) === 'independent';
      clearance = Math.min(clearance, edgeGap); closest = Math.min(closest, d);
      overlap += Math.max(0, -edgeGap) ** 2;
      if (isolated) isolationPenalty += Math.max(0, .105 - edgeGap) ** 2;
    }
    let score = -overlap * 180 - Math.max(0, -clearance) * 70 - isolationPenalty * 38;
    const targetDistances = targets.map(other => distance(candidate, other));
    if (role === 'independent') {
      score += Math.min(clearance, .27) * 2.6;
      score -= Math.hypot(candidate.x - .72, candidate.y + .16) * .11;
    } else if (role === 'bridge' && targets.length >= 2) {
      const [a, b] = targets, [da, db] = targetDistances;
      score -= (da + db - distance(a, b)) * 1.12 + Math.abs(da - db) * .40;
      score += Math.min(clearance, .035) * .6;
    } else if (role === 'cluster' && targets.length) {
      const errors = targets.map((other,index) => Math.abs((shapeAware?gapTo(candidate,other):targetDistances[index]-radius-footprint(other))-.024));
      score -= Math.min(...errors) * 2.5;
      score += Math.min(clearance, .035) * .5;
      if (preferredRoot) score -= distance(candidate, preferredRoot) * .38;
    } else {
      score += Math.min(clearance, .095) * 1.35;
      score -= distance(candidate, anchors.length ? SECOND_CENTER : {x:-.40,y:.025}) * 1.1;
      score -= Math.max(0, closest - .76) * .5;
    }
    if (role === 'cluster' && anchors.length === 1 && connected.length < 6 && !requested.length) {
      // Leave the forthcoming secondary region open while the first grows.
      score -= Math.max(0, radius + .36 - distance(candidate, SECOND_CENTER)) * 2.8;
    }
    // Strong axis preference for the actual selected group, weaker for another
    // occupied axis. No time-dependent jitter and no forces after admission.
    const ownAxis = targets.some(other => Math.min(Math.abs(candidate.x - other.x), Math.abs(candidate.y - other.y)) < 1e-7);
    const sharedAxis = residents.some(other => Math.min(Math.abs(candidate.x - other.x), Math.abs(candidate.y - other.y)) < 1e-7);
    if(shapeAware && targets[0]){
      const vertical=Math.abs(candidate.y-targets[0].y)>Math.abs(candidate.x-targets[0].x);
      score += candidate.rotation===(vertical?Math.PI/2:0) ? .025 : 0;
    }
    score += ownAxis ? (role === 'anchor' ? .055 : .17) : sharedAxis ? .055 : 0;
    // Leave an asymmetric notch in the upper-right whenever capacity permits.
    const voidCost = Math.exp(-((candidate.x - .72) ** 2 / .095 + (candidate.y - .38) ** 2 / .065));
    if (role !== 'independent') score -= voidCost * .095;
    score -= (Math.abs(candidate.x) / xMax + Math.abs(candidate.y) / yMax) * .009;
    const feasible = clearance >= -1e-8 ? 2 + (isolationPenalty <= 1e-10 ? 1 : 0) : 0;
    if (!best || feasible > best.feasible || (feasible === best.feasible && score > best.score))
      best = { ...candidate, score, feasible };
  }
  // Never relocate old work or reject a visitor because packing is exhausted.
  // A bounded second pass reduces only the incoming piece, retaining hierarchy.
  const minimum = role === 'anchor' ? .295 : .12;
  if (!best) {
    // Corruptly crowded legacy mounts can leave no candidate in the preferred
    // region. Preserve the bounded incoming-only fallback instead of throwing.
    const own=boxAt(0,0,0);
    best={x:clamp(0,-limits.x-own.minX,limits.x-own.maxX),
      y:clamp(0,-limits.y-own.minY,limits.y-own.maxY),rotation:0,feasible:0};
  }
  if (best.feasible < 3 && scale > minimum + 1e-8) return placeAssembly({ items, connections, proposal,
    seed, sequence, limits, envelope, envelopes, packingScale: Math.max(minimum, scale - .025) });
  const target = targets[0];
  // Align the local mechanism with its mounting axis; a bridge reads as a
  // crossbar. Quarter turns retain right-angle construction, never oblique drift.
  const vertical = target && Math.abs(best.y - target.y) > Math.abs(best.x - target.x);
  return { x: best.x, y: best.y, scale, rotation: shapeAware ? best.rotation : vertical ? Math.PI / 2 : 0, targets: targets.map(item => item.id) };
}
