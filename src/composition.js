import { composeField } from './field-composition.js';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = Number.isFinite;

function maximumZoom(count) {
  if (count <= 1) return 2.8;
  if (count === 2) return 2.2;
  if (count === 3) return 1.9;
  if (count <= 6) return 2 - count * .1;
  if (count <= 9) return 1.25;
  return count <= 12 ? 1.15 : 1.05;
}

/** Bounds in world coordinates. Include stroke widths separately through the
 * viewport margin; no audience instance or world position is created here.
 */
export function compositionBounds(world, frames = new Map()) {
  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  const add = (x, y, rx = 0, ry = rx) => {
    if (![x, y, rx, ry].every(finite)) return;
    bounds.minX = Math.min(bounds.minX, x - rx); bounds.maxX = Math.max(bounds.maxX, x + rx);
    bounds.minY = Math.min(bounds.minY, y - ry); bounds.maxY = Math.max(bounds.maxY, y + ry);
  };
  const items = world?.active || [];
  for (const item of items) {
    const frame = frames.get(item.id), scale = item.scale;
    const c = Math.cos(item.rotation), s = Math.sin(item.rotation);
    const transform = point => ({ x: item.x + (point.x * c - point.y * s) * scale,
      y: item.y + (point.x * s + point.y * c) * scale });
    if (!frame?.nodes?.length) { add(item.x, item.y, scale * 1.25); continue; }
    const dissolve = item.phase === 'dissolving' ? clamp((world.time - item.phaseAt) / 6, 0, 1) : 0;
    frame.nodes.forEach((node, index) => {
      const point = transform({ x: node.x + dissolve ** 2 * (node.x * .7 + Math.sin(index * 2.4) * .32),
        y: node.y + dissolve ** 2 * (node.y * .5 + Math.cos(index * 2.4) * .28) });
      const angle = item.rotation + (node.rotation || 0);
      const radius = node.r * scale * (node.shape === 'square' ? Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle)) : 1);
      // Space for host-owned parallel traces and bearing marks.
      add(point.x, point.y, radius + scale * .12);
    });
    // Faceted panels are polygons inside their vertex bounds; unlike the old
    // curved membranes, they need no Bezier control-point overshoot budget.
    for (const orbit of frame.orbits || []) {
      const center = transform(orbit), angle = item.rotation + (orbit.rotation || 0);
      const rx = Math.hypot(orbit.rx * Math.cos(angle), orbit.ry * Math.sin(angle)) * scale;
      const ry = Math.hypot(orbit.rx * Math.sin(angle), orbit.ry * Math.cos(angle)) * scale;
      add(center.x, center.y, rx + scale * .12, ry + scale * .12);
    }
  }
  return finite(bounds.minX) ? bounds : null;
}

const REFRAME_SECONDS = .48;
const union = (a, b) => !a ? b : !b ? a : ({
  minX: Math.min(a.minX, b.minX), maxX: Math.max(a.maxX, b.maxX),
  minY: Math.min(a.minY, b.minY), maxY: Math.max(a.maxY, b.maxY),
});
const validBounds = value => value && [value.minX, value.maxX, value.minY, value.maxY].every(finite)
  && value.minX <= value.maxX && value.minY <= value.maxY;
// A short carriage movement with a finite stop, instead of a spring which
// continually follows the changing silhouette of the internal machinery.
function carriage(value) {
  const t = clamp(value, 0, 1), ramp = .12;
  if (t < ramp) return t * t / (2 * ramp * (1 - ramp));
  if (t > 1 - ramp) return 1 - (1 - t) ** 2 / (2 * ramp * (1 - ramp));
  return (t - ramp / 2) / (1 - ramp);
}

/** Mounts and the camera share one stable reference. For an unchanged set of
 * works the observed envelope can only expand: rotating/sliding parts cannot
 * repeatedly zoom or recenter the view. Population/viewport changes permit
 * one short two-axis reframing. The optional immersive study permits a small
 * crop of the same envelope; it never rearranges mounts or tracks animation.
 */
export function composeLayout({ world, frames, width, height, previousState, dt = 1 / 30, framing }) {
  width = finite(width) ? Math.max(1, width) : 1;
  height = finite(height) ? Math.max(1, height) : 1;
  if (framing === 'field') return composeField({ world, width, height, previousState, dt });
  const baseUnit = Math.min(width / 3.05, height / 2);
  const bounds = compositionBounds(world, frames), items = world?.active || [], count = items.length;
  const immersive = framing === 'immersive';
  // 112% of the limiting viewport dimension gives peripheral mechanisms room
  // to cross the screen edge while retaining roughly 89% of their envelope.
  const marginX = immersive ? -width * .06 : Math.max(24, width * .095);
  const marginY = immersive ? -height * .06 : Math.max(24, height * .095);
  const fit = (envelope, centerX, centerY) => !envelope ? 1 : Math.min(maximumZoom(count) * (immersive ? 1.4 : 1),
    Math.max(1, width / 2 - marginX) / Math.max(.06, centerX - envelope.minX, envelope.maxX - centerX) / baseUnit,
    Math.max(1, height / 2 - marginY) / Math.max(.06, centerY - envelope.minY, envelope.maxY - centerY) / baseUnit);
  const validPrevious = previousState && [previousState.centerX, previousState.centerY, previousState.zoom].every(finite)
    && previousState.zoom > 0;
  const elapsed = finite(dt) ? clamp(dt, 0, .1) : 0;
  const resized = validPrevious && finite(previousState.width) && finite(previousState.height)
    && (previousState.width !== width || previousState.height !== height);
  const framingChanged = validPrevious && (previousState.framing === 'immersive') !== immersive;
  if (validPrevious && elapsed === 0 && !resized && !framingChanged) {
    const unit = baseUnit * previousState.zoom;
    return { cx: width / 2 - previousState.centerX * unit, cy: height / 2 - previousState.centerY * unit,
      unit, state: previousState, bounds, targetUnit: unit };
  }
  const key = JSON.stringify([width, height, items.map(({ id, seed, x, y, scale, rotation }) =>
    // First geometry is a one-time structural event, just like admission.
    // Otherwise a Worker's conservative loading placeholder permanently fixes
    // an oversized camera envelope and the real specimen stays too small.
    [id, seed, x, y, scale, rotation, Boolean(frames.get(id)?.nodes?.length)])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))]);
  const sameMounts = validPrevious && previousState.key === key
    && (validBounds(previousState.envelope) || previousState.envelope === null);
  const envelope = sameMounts ? union(previousState.envelope, bounds) : bounds;
  const anchorX = sameMounts ? previousState.anchorX : envelope ? (envelope.minX + envelope.maxX) / 2 : 0;
  const anchorY = sameMounts ? previousState.anchorY : envelope ? (envelope.minY + envelope.maxY) / 2 : 0;
  const targetZoom = fit(envelope, anchorX, anchorY);
  let centerX = anchorX, centerY = anchorY, zoom = targetZoom, transition = null;
  if (validPrevious) {
    transition = sameMounts && !framingChanged ? previousState.transition : {
      fromX: previousState.centerX, fromY: previousState.centerY, fromZoom: previousState.zoom, elapsed: 0,
    };
    if (transition) {
      const age = Math.min(REFRAME_SECONDS, transition.elapsed + ((resized || framingChanged) && elapsed === 0 ? REFRAME_SECONDS : elapsed));
      const progress = age / REFRAME_SECONDS;
      // Travel along X, then Y, and lock exactly at the destination.
      centerX = transition.fromX + (anchorX - transition.fromX) * carriage(progress * 2);
      centerY = transition.fromY + (anchorY - transition.fromY) * carriage(progress * 2 - 1);
      zoom = transition.fromZoom + (targetZoom - transition.fromZoom) * carriage(progress);
      transition = age < REFRAME_SECONDS ? { ...transition, elapsed: age } : null;
      if (!transition) { centerX = anchorX; centerY = anchorY; zoom = targetZoom; }
    } else if (sameMounts) {
      centerX = previousState.centerX; centerY = previousState.centerY;
      zoom = Math.min(previousState.zoom, targetZoom);
    }
  }
  // Keep the current view within its chosen crop budget during carriage travel.
  // A stable population only opens the envelope, never creates a zoom-in cycle.
  zoom = Math.min(zoom, fit(envelope, centerX, centerY));
  const state = { centerX, centerY, zoom, key, width, height, envelope, anchorX, anchorY, transition,
    ...(immersive ? { framing: 'immersive' } : {}) };
  const unit = baseUnit * zoom;
  return { cx: width / 2 - centerX * unit, cy: height / 2 - centerY * unit,
    unit, state, bounds, targetUnit: baseUnit * targetZoom };
}
