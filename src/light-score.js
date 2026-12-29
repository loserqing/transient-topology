import { BIRTH_SECONDS, DISSOLVE_SECONDS } from './world.js';

export const LIGHT_BUDGET = 5.5;
export const REGISTRATION_SECONDS = 3.6;
const clamp = value => Math.max(0, Math.min(1, value));
const smooth = value => { const t = clamp(value); return t * t * (3 - 2 * t); };

// The incoming work and its new wire stay legible while nearby mounts recede.
// Evaluate in field coordinates, since edge cropping can bring distant works together.
export function arrivalFocus(active, time, frames, mounts) {
  const incoming = active.at(-1);
  if (active.length < 2 || incoming.kind !== 'generated' || incoming.phase === 'dissolving'
    || !frames.has(incoming.id) || !mounts?.has(incoming.id)) return null;
  const age = time - incoming.bornAt;
  const strength = smooth((age - .35) / .85) * (1 - smooth((age - BIRTH_SECONDS - .25) / 1.15));
  if (!strength) return null;

  const center = mounts.get(incoming.id), gains = new Map();
  for (const item of active) {
    const mount = mounts.get(item.id);
    if (!mount || item === incoming || item.phase === 'dissolving') continue;
    const gap = Math.hypot(center.x - mount.x, center.y - mount.y) - center.scale - mount.scale;
    const proximity = 1 - smooth(gap / .65);
    gains.set(item.id, 1 - strength * (.18 + .55 * proximity));
  }
  return { id: incoming.id, strength, gains };
}

/** Lighting reads the world clock and real links; it never advances a machine.
 * Reconstructed every frame, so pause, restore and retirement need no timers. */
export function scoreLight(world) {
  const active = world.active, items = new Map(), releases = [];
  for (const item of active) {
    const age = Math.max(0, world.time - item.bornAt);
    const retiring = item.phase === 'dissolving';
    const release = retiring ? clamp((world.time - item.phaseAt) / DISSOLVE_SECONDS) : 0;
    const permit = world.permitState(item.id);
    const registration = retiring ? 0 : 1 - smooth((age - REGISTRATION_SECONDS) / 1.8);
    items.set(item.id, { age, retiring, release, registration,
      progress: clamp(age / REGISTRATION_SECONDS), motionTime: permit.motionTime,
      running: permit.running, connected: permit.connected, received: 0,
      weight: (.22 + (permit.running ? .72 : .06) + registration * 1.4) * (1 - release) });
  }
  for (const edge of world.connections) {
    if (!edge.aPort || !edge.bPort || edge.strength <= 0) continue;
    const a = world.get(edge.a), b = world.get(edge.b);
    if (!a || !b || (a.phase === 'dissolving') === (b.phase === 'dissolving')) continue;
    const from = a.phase === 'dissolving' ? a : b, to = from === a ? b : a;
    if (!items.has(to.id) || items.get(to.id).retiring) continue;
    const age = world.time - from.phaseAt;
    if (age < .6 || age >= 4.8) continue;
    const progress = clamp((age - .6) / 2.4);
    const strength = (1 - smooth((age - 3) / 1.8)) * clamp((age - .6) / .25);
    releases.push({ edgeId: edge.id, from: from.id, to: to.id, progress, strength, received: progress >= 1 });
    if (progress >= 1) {
      const target = items.get(to.id);
      target.received = Math.max(target.received, strength);
      target.weight += strength * .7;
    }
  }
  const demand = [...items.values()].reduce((sum, item) => sum + item.weight, 0);
  const allocation = Math.min(1, LIGHT_BUDGET / Math.max(demand, .001));
  for (const item of items.values()) item.gain = item.weight * allocation;
  return { items, releases, allocation, total: demand * allocation };
}

/** Preserve bends when drawing a travelling segment along an orthogonal link. */
export function routeSlice(points, start, end) {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point.x - points[i].x, point.y - points[i].y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const low = Math.min(clamp(start), clamp(end)) * total, high = Math.max(clamp(start), clamp(end)) * total;
  if (!total || high <= low) return [];
  let offset = 0;
  const result = [];
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i], a = Math.max(low, offset), b = Math.min(high, offset + length);
    if (length > 0 && b > a) {
      for (const distance of [a, b]) {
        const t = (distance - offset) / length;
        const point = { x: points[i].x + (points[i + 1].x - points[i].x) * t,
          y: points[i].y + (points[i + 1].y - points[i].y) * t };
        const previous = result.at(-1);
        if (!previous || previous.x !== point.x || previous.y !== point.y) result.push(point);
      }
    }
    offset += length;
  }
  return result;
}
