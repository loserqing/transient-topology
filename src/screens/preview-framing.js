import { canonicalMotion, GeometryWork } from '../generation/work.js';

// Rotor (4 cycles) and indexer (6 cycles) repeat together every 12 cycles.
// Sampling once at admission keeps the camera fixed throughout playback.
const CYCLE_COUNT = 12;
const SAMPLES = 384;
const FIBER_MARGIN = .052;
const TAU = Math.PI * 2;
// Revisions and final B cards may reconstruct the same specimen. Keep only its
// measured bounds and structural key, never a live work or frame. Full graph text
// avoids treating the runtime's short compatibility fingerprint as an identity.
const ENVELOPE_CACHE_LIMIT = 32;
const ENVELOPE_CACHE_BYTES = 1024 * 1024;
const envelopeCache = new Map();
let envelopeCacheBytes = 0;
const trustedMethods = ['update', 'geometry', 'exportState', 'importState']
  .map(name => [name, GeometryWork.prototype[name]]);
function envelopeKey(work) {
  if (!(work instanceof GeometryWork) || trustedMethods.some(([name, method]) => work[name] !== method)) return null;
  if (!Number.isInteger(work.seed) || !Number.isFinite(work.tempo)) return null;
  const key = JSON.stringify([work.seed, work.tempo, work.graph]);
  return key.length * 2 + 64 <= ENVELOPE_CACHE_BYTES ? key : null;
}
function rememberEnvelope(key, bounds) {
  if (key === null) return;
  const bytes = key.length * 2 + 64;
  while (envelopeCache.size >= ENVELOPE_CACHE_LIMIT || envelopeCacheBytes + bytes > ENVELOPE_CACHE_BYTES) {
    const oldest = envelopeCache.keys().next().value;
    envelopeCacheBytes -= oldest.length * 2 + 64;
    envelopeCache.delete(oldest);
  }
  envelopeCache.set(key, bounds);
  envelopeCacheBytes += bytes;
}
const empty = () => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
const include = (bounds, x, y, rx, ry = rx) => {
  bounds.minX = Math.min(bounds.minX, x - rx); bounds.maxX = Math.max(bounds.maxX, x + rx);
  bounds.minY = Math.min(bounds.minY, y - ry); bounds.maxY = Math.max(bounds.maxY, y + ry);
};
const union = (a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });

/** Visible material includes square corners, trace bundles and rotated orbits. */
export function previewGeometryBounds(frame, motionMargins = new Map()) {
  const bounds = empty();
  for (const node of frame.nodes) {
    // The square's whole rotational envelope prevents corners clipping between
    // samples, even while its centre is a stationary bearing.
    const radius = node.r * (node.shape === 'square' ? Math.SQRT2 : 1);
    include(bounds, node.x, node.y, radius + FIBER_MARGIN + (motionMargins.get(node.id) || 0));
  }
  for (const orbit of frame.orbits || []) {
    const angle = orbit.rotation || 0;
    include(bounds, orbit.x, orbit.y,
      Math.hypot(orbit.rx * Math.cos(angle), orbit.ry * Math.sin(angle)),
      Math.hypot(orbit.rx * Math.sin(angle), orbit.ry * Math.cos(angle)));
  }
  if (!Object.values(bounds).every(Number.isFinite)) throw new Error('小样没有可取景的几何边界');
  return bounds;
}

function samplingMargins(graph) {
  const resolved = new Map(), margins = new Map();
  for (const node of graph.nodes) {
    const motion = canonicalMotion(node.motion);
    const radius = Math.hypot(node.x - (node.axisX || 0), node.y - (node.axisY || 0));
    // Upper bounds per assembly cycle match the trusted mechanical runtime's
    // acceleration ramp (maximum slope 1/.88), strokes and angular excursions.
    const angular = motion === 'rotor' ? TAU / 4 : motion === 'index' ? TAU / 6 / (.52 * .88)
      : motion === 'gate' ? .23 * 2 / (.22 * .88) : 0;
    const linear = motion === 'slider' ? .12 * 2 / (.22 * .88)
      : motion === 'latch' ? .10 * 2 / (.12 * .88)
        : motion === 'conveyor' ? .28 * 4 / (.68 * .88) : 0;
    const travel = motion === 'slider' ? .12 : motion === 'latch' ? .10
      : motion === 'conveyor' ? Math.hypot(.14, .045) : 0;
    const parent = node.anchorId === undefined ? null : resolved.get(node.anchorId);
    const speed = angular * radius + linear + (parent ? parent.speed + parent.angular * (radius + travel) : 0);
    resolved.set(node.id, { speed, angular: angular + (parent?.angular || 0) });
    // Every instant is at most half a sample interval from one sampled pose.
    margins.set(node.id, speed * CYCLE_COUNT / SAMPLES / 2);
  }
  return margins;
}

export function measurePreviewEnvelope(work) {
  const key = envelopeKey(work), cached = key === null ? undefined : envelopeCache.get(key);
  if (cached) {
    // LRU bounds remain fixed; retrieving them does not advance the live clock.
    envelopeCache.delete(key); envelopeCache.set(key, cached);
    return cached;
  }
  const saved = work.exportState(), period = 2.4 / (.7 + work.tempo * 2);
  const margins = samplingMargins(work.graph);
  let bounds = null;
  try {
    for (let index = 0; index < SAMPLES; index++) {
      work.update({ time: index / SAMPLES * period * CYCLE_COUNT, signals: {} });
      const current = previewGeometryBounds(work.geometry(), margins);
      bounds = bounds ? union(bounds, current) : current;
    }
  } finally {
    // Measuring the camera cannot change the specimen's clock or geometry.
    work.importState(saved);
  }
  const frozen = Object.freeze(bounds);
  rememberEnvelope(key, frozen);
  return frozen;
}

function fit(bounds, region) {
  const size = Math.min(region.width / Math.max(.01, bounds.maxX - bounds.minX),
    region.height / Math.max(.01, bounds.maxY - bounds.minY));
  return Object.freeze({ size,
    x: region.x + region.width / 2 - (bounds.minX + bounds.maxX) / 2 * size,
    y: region.y + region.height / 2 - (bounds.minY + bounds.maxY) / 2 * size,
    region: Object.freeze(region), bounds,
  });
}

export function createPreviewFraming(work, beforeWork = null, width = 580, height = 580) {
  const bounds = measurePreviewEnvelope(work);
  const margin = 18, identityHeight = 88;
  const solo = fit(bounds, { x: margin, y: margin, width: width - margin * 2, height: height - identityHeight - margin * 2 });
  if (!beforeWork) return Object.freeze({ solo });
  const shared = Object.freeze(union(bounds, measurePreviewEnvelope(beforeWork)));
  const panelWidth = (width - margin * 3) / 2;
  const comparisonHeight = height - identityHeight - margin * 2 - 36;
  // Both panels use the same bounds, scale and local origin. A change in the
  // structure stays measurable instead of being disguised by separate zooms.
  return Object.freeze({ solo,
    before: fit(shared, { x: margin, y: margin, width: panelWidth, height: comparisonHeight }),
    after: fit(shared, { x: margin * 2 + panelWidth, y: margin, width: panelWidth, height: comparisonHeight }),
  });
}
