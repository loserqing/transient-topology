import { captureTopology } from './topology-fault.js';

const PERIOD = 40;
const ease = x => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

// Rank only real, bound relations. A closing edge needs an actual retained path.
export function exposurePlan(world, frames) {
  const edges = captureTopology(world).edges.filter(edge => frames.has(edge.a) && frames.has(edge.b));
  if (edges.length < 2) return null;
  const weights = new Map(world.connections.map(edge => [edge.id,
    (edge.mode === 'bridge' ? .35 : 0) + edge.strength]));
  edges.sort((a, b) => weights.get(b.id) - weights.get(a.id));
  const tree = new Map();
  function path(a, b, previous = null) {
    if (a === b) return [];
    for (const { to, edge } of tree.get(a) || []) {
      if (to === previous) continue;
      const rest = path(to, b, a);
      if (rest) return [edge, ...rest];
    }
    return null;
  }
  let link, retained;
  for (const edge of edges) {
    const existing = path(edge.a, edge.b);
    if (existing) { link = edge; retained = existing; break; }
    for (const [a, b] of [[edge.a, edge.b], [edge.b, edge.a]]) {
      if (!tree.has(a)) tree.set(a, []);
      tree.get(a).push({ to: b, edge });
    }
  }
  const cycle = Boolean(link);
  if (!link) {
    for (const edge of edges) {
      const neighbor = edges.find(other => other !== edge
        && (other.a === edge.a || other.a === edge.b || other.b === edge.a || other.b === edge.b));
      if (neighbor) { link = edge; retained = [neighbor]; break; }
    }
  }
  if (!link) return null;
  return { linkId: link.id, cycle, heldEdges: new Set(retained.map(edge => edge.id)),
    heldItems: new Set([link, ...retained].flatMap(({ a, b }) => [a, b])) };
}

/** Optics only: graph, animation clocks and admission stay intact. */
export class TopologyExposure {
  constructor({ firstAfter = 19 } = {}) {
    this.firstAfter = firstAfter;
    this.serial = 0;
    this.reset();
  }
  reset() { this.world = null; this.active = null; this.nextAt = null; this.lastTime = null; }
  update(world, frames, { blocked = false } = {}) {
    const now = world.time;
    if (world !== this.world || (this.lastTime !== null && (now < this.lastTime || now - this.lastTime > 1))) {
      this.world = world;
      this.active = null;
      this.nextAt = now + this.firstAfter;
    }
    this.lastTime = now;
    if (blocked) {
      if (this.active) this.nextAt = now + PERIOD;
      this.active = null;
      this.nextAt = Math.max(this.nextAt, now + 2.5);
      return null;
    }
    if (this.active && (now - this.active.at >= 8 || this.active.revision !== world.revision)) this.active = null;
    if (!this.active && now >= this.nextAt) {
      const plan = exposurePlan(world, frames);
      this.nextAt = now + (plan ? PERIOD : 6);
      if (plan) this.active = { ...plan, at: now, revision: world.revision, id: 'exposure-' + ++this.serial };
    }
    if (!this.active) return null;
    const t = now - this.active.at;
    const entrance = ease(t / 1.45), exit = ease((t - 6.45) / 1.55);
    const focus = entrance * (1 - exit);
    const closing = ease((t - 2.05) / .48);
    return { ...this.active, focus, closing, cueAt: this.active.at + 2.29,
      itemGain: 1 - .96 * focus, otherEdgeGain: 1 - focus,
      heldGain: 1 - .86 * focus * ease((t - 3.8) / 1.55),
      linkGain: t < 2.05 ? 1 - entrance : closing };
  }
}
