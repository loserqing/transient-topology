// The visual renderer supplies only a small sample of what it just painted.
// Geometry stays local. Only aggregate motion, travel and score reach the mix.
// No extra animation clock or per-work audio node.
export const MOTION_LIMITS = Object.freeze({ items: 19, nodes: 12, lights: 48, gapMs: 250 });
const clamp = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const smooth = value => { const t = clamp(value); return t * t * (3 - 2 * t); };
const angle = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const blank = () => ({ mechanism: 0, light: 0, assembly: 0 });

/** Called after painting. Sampled nodes use local coordinates so a camera
 * adjustment cannot masquerade as every mechanism moving at once. */
export function captureMotionFrame({ world, frames, ids, layout, width, height, lights = [], waiting = false }) {
  const visible = new Set(ids), items = [];
  for (const item of world.active) {
    if (items.length >= MOTION_LIMITS.items) break;
    if (!visible.has(item.id)) continue;
    const frame = frames.get(item.id);
    if (!frame?.nodes?.length) continue;
    const count = Math.min(MOTION_LIMITS.nodes, frame.nodes.length), nodes = [];
    for (let slot = 0; slot < count; slot++) {
      const index = count === 1 ? 0 : Math.floor(slot * (frame.nodes.length - 1) / (count - 1));
      const node = frame.nodes[index];
      if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
      nodes.push({ id: node.id, x: node.x, y: node.y, r: Math.max(0, finite(node.r)), rotation: finite(node.rotation) });
    }
    items.push({ id: item.id, nodes, x: finite(item.x), y: finite(item.y), scale: finite(item.scale, 1), rotation: finite(item.rotation),
      birth: item.phase === 'birth' ? smooth((world.time - item.phaseAt) / 2.5) : 1,
      dissolve: item.phase === 'dissolving' ? clamp((world.time - item.phaseAt) / 6) : 0 });
  }
  width = Math.max(1, finite(width, 1)); height = Math.max(1, finite(height, 1));
  const diagonal = Math.hypot(width, height);
  return { width, height, waiting: Boolean(waiting), items,
    layout: { x: finite(layout?.cx) / width, y: finite(layout?.cy) / height, unit: Math.max(.001, finite(layout?.unit, 1) / diagonal) },
    lights: lights.slice(0, MOTION_LIMITS.lights).filter(point =>
      Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= -point.radius && point.x <= width + point.radius
      && point.y >= -point.radius && point.y <= height + point.radius).map((point, index) => ({
        id: point.id || `light-${index}`, x: point.x / diagonal, y: point.y / diagonal,
        radius: Math.max(0, finite(point.radius)) / diagonal, gain: clamp(point.gain) })) };
}

/** Integrate small visible changes between completed frames, then consume one
 * short window. Repeated geometry is still, rotations count, gaps do not catch
 * up. Buffers are replaced, never accumulated across the exhibition. */
export class RenderedMotion {
  constructor() { this.reset(); }
  reset() { this.previous = null; this.lastAt = null; this.seconds = 0; this.energy = blank(); }
  observe(frame, now) {
    if (!frame || !Number.isFinite(now)) { this.reset(); return; }
    const previous = this.previous, elapsed = this.lastAt === null ? 0 : now - this.lastAt;
    this.previous = frame; this.lastAt = now;
    if (!previous || elapsed <= 0 || elapsed > MOTION_LIMITS.gapMs
      || previous.width !== frame.width || previous.height !== frame.height) {
      this.seconds = 0; this.energy = blank(); return;
    }
    const dt = elapsed / 1000, beforeItems = new Map(previous.items.map(item => [item.id, item]));
    let mechanismSquared = 0, mechanisms = 0, change = 0;
    for (const item of frame.items) {
      const before = beforeItems.get(item.id);
      if (!before) continue;
      const oldNodes = new Map(before.nodes.map(node => [node.id, node]));
      let travel = 0, count = 0;
      for (const node of item.nodes) {
        const old = oldNodes.get(node.id); if (!old) continue;
        travel += Math.hypot(node.x - old.x, node.y - old.y)
          + Math.max(node.r, old.r) * angle(node.rotation, old.rotation) + Math.abs(node.r - old.r);
        count++;
      }
      if (count) { const speed = travel / count / dt * 5; mechanismSquared += speed * speed; mechanisms++; }
      change += Math.hypot(item.x - before.x, item.y - before.y) * .2
        + Math.abs(item.scale - before.scale) + angle(item.rotation, before.rotation) * .08
        + Math.abs(item.birth - before.birth) * .08 + Math.abs(item.dissolve - before.dissolve) * .12;
    }
    const mechanism = clamp(Math.sqrt(mechanismSquared / Math.max(1, mechanisms)));
    const camera = Math.hypot(frame.layout.x - previous.layout.x, frame.layout.y - previous.layout.y)
      + Math.abs(Math.log(frame.layout.unit / previous.layout.unit)) * .15;
    const assembly = clamp((camera + change / Math.max(1, frame.items.length)) / dt * 3);
    const oldLights = new Map(previous.lights.map(point => [point.id, point]));
    let lightTravel = 0;
    for (const point of frame.lights) {
      const old = oldLights.get(point.id);
      if (old) {
        lightTravel += Math.hypot(point.x - old.x, point.y - old.y) * Math.max(point.gain, old.gain)
          + Math.abs(point.radius - old.radius) * point.gain + Math.abs(point.gain - old.gain) * .035;
        oldLights.delete(point.id);
      } else lightTravel += point.gain * .012;
    }
    for (const point of oldLights.values()) lightTravel += point.gain * .012;
    // Empty-room index steps are deliberately much quieter than a work's light.
    const light = clamp(lightTravel / Math.max(1, frame.lights.length, previous.lights.length) / dt * 4)
      * (frame.waiting ? .035 : 1);
    this.seconds += dt;
    this.energy.mechanism += mechanism * dt;
    this.energy.light += light * dt;
    this.energy.assembly += assembly * dt;
  }
  take() {
    const result = Object.fromEntries(Object.entries(this.energy).map(([key, value]) =>
      [key, this.seconds > 0 ? clamp(value / this.seconds) : 0]));
    this.seconds = 0; this.energy = blank(); return result;
  }
}
