// A bounded, deterministic transport. A permit travels on an admitted edge,
// then lets its receiving machine advance before departing on the next edge.
export const PERMIT_TRAVEL_SECONDS = .72;
export const PERMIT_RUN_SECONDS = 1.08;
export const PERMIT_SLOT_SECONDS = PERMIT_TRAVEL_SECONDS + PERMIT_RUN_SECONDS;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const pairId = (a, b) => [a, b].sort().join(':');
const sequence = id => Number(id.slice(1));

export function permitGroups(items, connections, time, profile = 'steady') {
  const eligible = new Set(items.filter(item => item.kind === 'generated' && item.phase === 'active').map(item => item.id));
  const edges = connections.filter(edge => eligible.has(edge.a) && eligible.has(edge.b)
    && edge.aPort && edge.bPort && edge.formedAt <= time);
  const adjacent = new Map();
  for (const edge of edges) for (const [a, b] of [[edge.a, edge.b], [edge.b, edge.a]]) {
    if (!adjacent.has(a)) adjacent.set(a, []);
    adjacent.get(a).push(b);
  }
  // Newer neighbours enter earlier in the local route. Admission therefore
  // changes who must wait even when an existing object's own program is fixed.
  for (const neighbors of adjacent.values()) neighbors.sort((a, b) => sequence(b) - sequence(a));
  const visited = new Set(), groups = [];
  for (const root of [...adjacent.keys()].sort((a, b) => sequence(a) - sequence(b))) {
    if (visited.has(root)) continue;
    const route = [root], members = [];
    const visit = id => {
      visited.add(id); members.push(id);
      for (const next of adjacent.get(id)) if (!visited.has(next)) {
        route.push(next); visit(next); route.push(id);
      }
    };
    visit(root); route.pop(); // The final edge wraps back to the first node.
    members.sort((a, b) => sequence(a) - sequence(b));
    const memberIds = new Set(members);
    const signature = edges.filter(edge => memberIds.has(edge.a))
      .map(edge => `${edge.id}/${edge.aPort}/${edge.bPort}`).sort().join('|');
    groups.push({ signature, members, route, startedAt: time, profile });
  }
  return groups;
}

function tokenOffsets(group) {
  // One permit for up to four machines: larger assemblies stay legible without
  // making every member wait for the entire exhibition to take a turn.
  const count = Math.ceil(group.members.length / 4);
  return Array.from({ length: count }, (_, index) => Math.floor(index * group.route.length / count));
}

// Routes are immutable for a given group. Cache relative intervals so paint,
// audio and worker updates can read the same gate without sorting every tick.
const schedules = new WeakMap();
function scheduleFor(group, id) {
  let members = schedules.get(group);
  if (!members) { members = new Map(); schedules.set(group, members); }
  if (members.has(id)) return members.get(id);
  const arrivals = new Set();
  const period = group.route.length * PERMIT_SLOT_SECONDS;
  for (const offset of tokenOffsets(group)) for (let index = 0; index < group.route.length; index++) {
    if (group.route[(index + 1) % group.route.length] !== id) continue;
    const slot = (index - offset + group.route.length) % group.route.length;
    arrivals.add(slot * PERMIT_SLOT_SECONDS + PERMIT_TRAVEL_SECONDS);
  }
  const starts = [...arrivals].sort((a,b) => a-b);
  const first = [], repeat = [];
  for (const [i,start] of starts.entries()) {
    const next = starts[i+1] ?? starts[0] + period;
    // In C the packet releases a stroke that continues after it departs.
    // Each receiver brakes before its next arrival, including at wraparound.
    const duration = group.profile === 'scored' ? .80 * (next-start) : PERMIT_RUN_SECONDS;
    const end = start + duration, range = [start, Math.min(end, period)];
    first.push(range); repeat.push(range);
    if (end > period + 1e-9) repeat.push([0,end-period]);
  }
  const result = {first,repeat};
  members.set(id,result);
  return result;
}

/** Exact granted seconds, independent of rendering or worker sampling rate. */
export function grantedTime(group, id, time) {
  const elapsed = Math.max(0, time - group.startedAt), period = group.route.length * PERMIT_SLOT_SECONDS;
  const cycles = Math.floor(elapsed / period), remainder = elapsed - cycles * period;
  const {first,repeat} = scheduleFor(group,id);
  const sum = (ranges,until) => ranges.reduce((total,[start,end]) => total + clamp(until-start,0,end-start),0);
  if (!cycles) return sum(first,remainder);
  return sum(first,period) + (cycles-1)*sum(repeat,period) + sum(repeat,remainder);
}

/** Integrate a host-authored rate only within this mechanism's real permits. */
export function grantedAdvance(group, id, from, to, advance) {
  const period = group.route.length * PERMIT_SLOT_SECONDS;
  if (!(period > 0) || to <= from) return 0;
  const first = Math.max(0, Math.floor((from - group.startedAt) / period));
  const last = Math.max(first, Math.floor((to - group.startedAt) / period));
  const schedule = scheduleFor(group, id);
  let result = 0;
  for (let cycle = first; cycle <= last; cycle++) for (const [start, end] of (cycle === 0 ? schedule.first : schedule.repeat)) {
    const origin = group.startedAt + cycle * period;
    const a = Math.max(from, origin + start), b = Math.min(to, origin + end);
    if (b > a) result += advance(a, b);
  }
  return result;
}

export function permitRunning(group, id, time) {
  const elapsed = Math.max(0, time - group.startedAt), period = group.route.length * PERMIT_SLOT_SECONDS;
  const remainder = elapsed % period;
  const schedule = scheduleFor(group, id);
  return (elapsed < period ? schedule.first : schedule.repeat).some(([start, end]) => remainder >= start && remainder < end);
}

/** The renderer consumes this same schedule; it has no decorative pulse clock. */
export function permitPulses(groups, time) {
  return groups.flatMap(group => tokenOffsets(group).map(offset => {
    const elapsed = Math.max(0, time - group.startedAt), cycle = elapsed / PERMIT_SLOT_SECONDS;
    const stage = Math.floor(cycle), within = elapsed - stage * PERMIT_SLOT_SECONDS;
    const index = (stage + offset) % group.route.length;
    const from = group.route[index], to = group.route[(index + 1) % group.route.length];
    return { edgeId: pairId(from, to), from, to,
      progress: clamp(within / PERMIT_TRAVEL_SECONDS, 0, 1),
      received: within >= PERMIT_TRAVEL_SECONDS,
      receivedAt: group.startedAt + stage * PERMIT_SLOT_SECONDS + PERMIT_TRAVEL_SECONDS };
  }));
}
