import { dissolvedNodePosition } from './geometry-transforms.js';

// Art material shared by the independent B sample and the C ecosystem.
// Palette is an authorial choice, never a claim about a viewer's personality.
// Colour reference: garabatospr, “11082025” (OpenProcessing / 2779601).
// One shared material: coloured structural plates, open bearings and thin membranes.
// Primary parts carry the colour mass; subordinate layers keep their transparency.
export const ART_BACKGROUND = '#000000';
export const TONES = Object.freeze(['#f5f3ec', '#337fc2', '#e84445', '#f4c94f']);
export const MONO_TONES = Object.freeze(['#ffffff', '#d6d6d6', '#a0a0a0', '#ffffff']);
export const FAULT_TONES = Object.freeze(['#e8e4d9', '#6f8580', '#916b5c', '#9a9fa3']);
export const STRUCTURE_COLOR = '#aeb6bd';
// This opt-in material belongs to the C study. Authored tones remain intact.
export const paletteFor = (_seed, visualStyle) => visualStyle === 'mono' ? MONO_TONES : visualStyle === 'fault' ? FAULT_TONES : TONES;
export const fiberCount = count => count <= 1 ? 10 : count <= 3 ? 8 : count <= 6 ? 6 : count <= 12 ? 4 : 3;
const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const TAU = Math.PI * 2;

// Only three bearings and six conductors receive emphasis. Keep those few
// entries in descending order instead of sorting the complete graph each
// paint. Equal scores retain their input order, as in the authored material.
function keepStrongest(entries, id, score, limit) {
  if (entries.length === limit && score <= entries[limit - 1].score) return;
  let position = entries.length;
  while (position > 0 && score > entries[position - 1].score) position--;
  entries.splice(position, 0, { id, score });
  if (entries.length > limit) entries.pop();
}

function platePath(ctx, points) {
  if (points.length < 3) return;
  ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}
function nodePath(ctx, node, radius) {
  ctx.beginPath();
  if (node.shape === 'square') ctx.rect(-radius, -radius, radius * 2, radius * 2);
  else ctx.arc(0, 0, radius, 0, TAU);
}
// The assembled field reads as conductors, plates and contact marks. Small
// contacts keep their exact graph centre without repeating a bearing around
// every endpoint. A major circular joint retains two open arcs at its radius.
function contactPath(ctx, node, radius, important, index, size) {
  ctx.beginPath();
  if (important && node.shape === 'circle') {
    const start = (index % 4) * Math.PI / 2 + .18;
    for (let side = 0; side < 2; side++) {
      const angle = start + side * Math.PI;
      ctx.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      ctx.arc(0, 0, radius, angle, angle + Math.PI * .66);
    }
  } else if (important) ctx.rect(-radius, -radius, radius * 2, radius * 2);
  else {
    const half = Math.min(radius * .65, 3.5 / size);
    ctx.moveTo(-half, 0); ctx.lineTo(half, 0);
    ctx.moveTo(0, -half); ctx.lineTo(0, half);
  }
}
const fraction = value => ((value % 1) + 1) % 1;
// Continuous travel between exact stops: no instantaneous geometry jumps.
export function indexedPosition(value, stops = 12) {
  const cycle = value * stops, step = Math.floor(cycle), u = fraction(cycle);
  const travel = clamp((u - .36) / .42);
  return (step + travel * travel * (3 - 2 * travel)) / stops;
}
export function routePoint(points, progress) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  let distance = clamp(progress) * lengths.reduce((sum, n) => sum + n, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (distance <= lengths[i] || i === lengths.length - 1) {
      const t = lengths[i] ? distance / lengths[i] : 0;
      return { x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t };
    }
    distance -= lengths[i];
  }
  return points[0];
}

/** Shared 2D material. Geometry, ports and mount positions are never changed.
 * appearance changes only pigment / visual weight. All animation uses time. */
export function drawGeometry(ctx, frame, { x, y, size, rotation = 0, opacity = 1,
  dissolve = 0, time = 0, seed = 0, fibers = 6, appearance = {}, visualStyle, background = ART_BACKGROUND }) {
  if (!frame || size <= 0 || opacity <= 0) return;
  const numericSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : 0;
  const mono = visualStyle === 'mono', structureColor = mono ? '#8c8c8c' : STRUCTURE_COLOR;
  const etched = appearance.etching === true;
  const colors = paletteFor(seed, visualStyle), phase = fraction(numericSeed / 997) * TAU;
  const requestedTone = Math.trunc(appearance?.dominantTone);
  const dominant = requestedTone >= 1 && requestedTone <= 3 ? requestedTone : Math.abs(numericSeed) % 3 + 1;
  const accent = dominant === 1 ? (Math.abs(numericSeed) % 2 ? 3 : 2) : 1;
  const emphasis = clamp(Number.isFinite(appearance?.emphasis) ? appearance.emphasis : 1, .55, 1.45);
  const roleWeight = appearance?.role === 'anchor' ? 1.08 : appearance?.role === 'support' ? .86 : 1;
  const weight = emphasis * roleWeight;
  const strokeScale = clamp(Math.sqrt(weight), .78, 1.23);
  const fade = clamp(1 - dissolve);
  const fiberLayers = clamp(Math.floor(fibers), 1, 3);
  const nodes = new Map();
  const degrees = new Map();
  for (let i = 0; i < frame.nodes.length; i++) {
    const node = frame.nodes[i];
    nodes.set(node.id, { ...node, ...dissolvedNodePosition(node, i, dissolve) });
    degrees.set(node.id, 0);
  }
  for (const edge of frame.edges) {
    degrees.set(edge.a, (degrees.get(edge.a) || 0) + 1);
    degrees.set(edge.b, (degrees.get(edge.b) || 0) + 1);
  }
  // Importance follows authored radii, ring counts and actual graph degree.
  // Stable ties use input order, never a moving coordinate or the wall clock.
  const focusCount = Math.min(3, Math.max(1, Math.ceil(frame.nodes.length / 24)));
  const ranked = [];
  for (const node of frame.nodes) {
    const score = node.r * 36 + (degrees.get(node.id) || 0) * .11 + node.rings * .06;
    keepStrongest(ranked, node.id, score, focusCount);
  }
  const mainId = ranked[0]?.id;
  const focus = new Set(ranked.map(entry => entry.id));
  const strongest = [];
  for (let index = 0; index < frame.edges.length; index++) {
    const edge = frame.edges[index];
    const score = (edge.kind === 'rod' ? 3 : 0) + (focus.has(edge.a) ? 2 : 0) +
      (focus.has(edge.b) ? 2 : 0) + ((degrees.get(edge.a) || 0) + (degrees.get(edge.b) || 0)) * .025;
    if (score >= 5) keepStrongest(strongest, index, score, 6);
  }
  const strongEdges = new Set(strongest.map(entry => entry.id));
  let primarySurface = -1, surfaceScore = -Infinity;
  for (let i = 0; i < frame.surfaces.length; i++) {
    const surface = frame.surfaces[i];
    if (surface.alpha <= 0) continue;
    const score = surface.alpha * 4 + surface.ids.length * .06 +
      (surface.ids.includes(mainId) ? .45 : 0);
    if (score > surfaceScore) { surfaceScore = score; primarySurface = i; }
  }

  ctx.save(); ctx.translate(x, y); ctx.rotate(rotation); ctx.scale(size, size);
  ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';

  // The primary authored plate carries colour at viewing distance; the other
  // surfaces remain translucent. Existing perimeters supply the folds.
  for (let index = 0; index < frame.surfaces.length; index++) {
    const surface = frame.surfaces[index];
    if (surface.alpha <= 0) continue;
    const points = surface.ids.map(id => nodes.get(id));
    const primary = index === primarySurface;
    const second = !primary && index === (primarySurface + 1) % frame.surfaces.length;
    // Authored pigment is part of the generated program. Host composition may
    // change coverage, never replace membrane.tone with its own dominant hue.
    const tone = surface.tone;
    const authored = Math.sqrt(clamp(surface.alpha / .22));
    const coverage = primary ? .30 + authored * .36 : second ? .13 + authored * .18 : .025 + authored * .075;
    ctx.globalAlpha = clamp(coverage * weight, .02, primary ? .82 : second ? .45 : .20) * opacity * fade;
    ctx.fillStyle = colors[tone];
    platePath(ctx, points);
    if (!mono) ctx.fill();
    else if (appearance.etching) { ctx.globalAlpha *= primary ? .12 : .045; ctx.fill(); }
    ctx.globalAlpha = opacity * fade * (mono ? (primary ? .25 : .12) : (primary ? .82 : second ? .43 : .24)) * clamp(weight, .65, 1.15);
    ctx.strokeStyle = mono ? structureColor : primary ? colors[tone] : STRUCTURE_COLOR;
    ctx.lineWidth = (primary ? 1.05 : second ? .72 : .48) * strokeScale / size; ctx.stroke();
  }

  // Authored orbits remain fine registrations. Only their existing carriage
  // indicates the clock; no loose dots or ambient movement are introduced.
  for (let index = 0; index < frame.orbits.length; index++) {
    const orbit = frame.orbits[index];
    // A few discontinuous registration arcs support the mechanism. Repeated
    // complete guide ellipses otherwise dominate a densely enlarged field.
    if (etched && index % 3 !== 0) continue;
    ctx.globalAlpha = (etched ? .13 : .23) * opacity * fade;
    ctx.strokeStyle = structureColor; ctx.lineWidth = .68 * strokeScale / size;
    const start = etched ? (index % 4) * Math.PI / 2 : 0;
    ctx.beginPath(); ctx.ellipse(orbit.x, orbit.y, orbit.rx, orbit.ry, orbit.rotation || 0, start, start + (etched ? Math.PI * .55 : TAU)); ctx.stroke();
    if (index % 3 !== 0 || index >= 9) continue;
    const t = indexedPosition(time * (.055 + index % 3 * .012) + phase / TAU, 16) * TAU;
    const c = Math.cos(orbit.rotation || 0), s = Math.sin(orbit.rotation || 0);
    const px = Math.cos(t) * orbit.rx, py = Math.sin(t) * orbit.ry;
    ctx.globalAlpha = opacity * fade * .92;
    ctx.fillStyle = index % 4 === 0 ? colors[accent] : colors[0];
    const r = (index % 4 === 0 ? 2.1 : 1.5) * strokeScale / size;
    ctx.fillRect(orbit.x + px * c - py * s - r, orbit.y + px * s + py * c - r, r * 2, r * 2);
  }

  for (let index = 0; index < frame.edges.length; index++) {
    const edge = frame.edges[index], a = nodes.get(edge.a), original = nodes.get(edge.b);
    const release = clamp(dissolve * 1.5 - (index % 7) * .08);
    const dx = (original.x - a.x) * (1 - release), dy = (original.y - a.y) * (1 - release);
    const length = Math.hypot(dx, dy) || 1;
    const b = { x: a.x + dx, y: a.y + dy };
    const strong = strongEdges.has(index), rod = edge.kind === 'rod';
    const edgeAlpha = opacity * (1 - release) * clamp(weight, .60, 1.13);
    // The checked edge is a metal link; hierarchy follows real connectivity.
    // A few primary links carry pigment with a silver spine; the rest stay quiet.
    ctx.globalAlpha = edgeAlpha * (strong ? .94 : rod ? .74 : .31);
    ctx.strokeStyle = strong ? (mono ? colors[0] : colors[dominant]) : rod ? colors[0] : structureColor;
    ctx.lineWidth = (strong ? (mono ? 1.75 : 2.25) : rod ? 1.02 : .56) * strokeScale / size;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    if (strong) {
      ctx.globalAlpha = edgeAlpha * .70; ctx.strokeStyle = colors[0];
      ctx.lineWidth = .55 * strokeScale / size;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    } else if (rod && fiberLayers > 1 && index % 7 === 0) {
      // At most two bounded material traces, converging at the same endpoints.
      const nx = -dy / length, ny = dx / length;
      const spread = Math.min(.022, length * .065, 2.5 / size);
      for (let side = -1; side <= 1; side += 2) {
        ctx.globalAlpha = edgeAlpha * .10; ctx.strokeStyle = structureColor;
        ctx.lineWidth = .45 / size;
        ctx.beginPath(); ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + dx * .18 + nx * spread * side, a.y + dy * .18 + ny * spread * side);
        ctx.lineTo(a.x + dx * .82 + nx * spread * side, a.y + dy * .82 + ny * spread * side);
        ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    if (strong || (rod && index % 17 === 0)) {
      const progress = fraction(indexedPosition(time * (.12 + (index % 5) * .012) + index * .173 + phase / TAU, 8));
      const packetLength = Math.min(length * .10, (strong ? 9 : 5) / size);
      const packetHalf = packetLength / length / 2;
      const start = clamp(progress - packetHalf), end = clamp(progress + packetHalf);
      ctx.globalAlpha = edgeAlpha; ctx.strokeStyle = mono || strong ? colors[0] : colors[accent];
      ctx.lineWidth = (strong ? 2.6 : 1.6) * strokeScale / size;
      ctx.beginPath(); ctx.moveTo(a.x + dx * start, a.y + dy * start);
      ctx.lineTo(a.x + dx * end, a.y + dy * end); ctx.stroke();
    }
  }

  let index = 0;
  for (const node of nodes.values()) {
    ctx.save(); ctx.translate(node.x, node.y); ctx.rotate(node.rotation || 0);
    const primary = node.id === mainId, important = focus.has(node.id);
    const nodeTone = Number.isInteger(node.tone) && node.tone >= 0 && node.tone < colors.length
      ? node.tone : primary ? dominant : important ? accent : 0;
    const nodeAlpha = opacity * fade * (important ? 1 : .66) * clamp(weight, .68, 1.1);
    // A bearing has an open centre. Keep its true radius/shape, but never use
    // that radius for a large solid colour disk: connected rods remain readable.
    // Closed black disks used to erase the conductors behind every joint.
    // In the field, keep overlapping geometry visible through open contacts.
    if (!etched) {
      ctx.globalAlpha = clamp(nodeAlpha * .88);
      ctx.fillStyle = mono ? background : ART_BACKGROUND;
      nodePath(ctx, node, node.r); ctx.fill();
    }
    ctx.globalAlpha = clamp(nodeAlpha * (important ? .94 : .72));
    ctx.strokeStyle = important ? colors[0] : mono ? '#bcbcbc' : colors[nodeTone];
    ctx.lineWidth = (important ? 1.3 : .75) * strokeScale / size;
    if (etched) contactPath(ctx, node, node.r, important, index, size);
    else nodePath(ctx, node, node.r);
    ctx.stroke();
    const visibleRings = etched ? 1 : important ? Math.min(3, node.rings) : Math.min(2, node.rings);
    for (let ring = 1; ring < visibleRings; ring++) {
      const radius = node.r * (1 - ring / (node.rings + .45));
      ctx.globalAlpha = nodeAlpha * (important ? .74 : .30);
      ctx.strokeStyle = colors[nodeTone]; ctx.lineWidth = .55 * strokeScale / size;
      nodePath(ctx, node, radius); ctx.stroke();
    }
    // A small pigment insert records the authored colour. The luminous core
    // is fixed to this actual graph node and bounded in screen pixels.
    const insert = Math.min(node.r * .35, (important ? 3.1 : 1.65) / size);
    ctx.globalAlpha = nodeAlpha * .92; ctx.fillStyle = mono ? colors[0] : colors[nodeTone];
    if (etched) ctx.fillRect(-insert, -insert, insert * 2, insert * 2);
    else { nodePath(ctx, node, insert); ctx.fill(); }
    if (important) {
      const core = Math.min(node.r * .24, 2.1 / size);
      ctx.fillStyle = mono ? '#ffffff' : '#fff9e8';
      for (const [radius, alpha] of [[core * 3.2, .05], [core * 1.9, .14], [core, 1]]) {
        ctx.globalAlpha = nodeAlpha * alpha;
        if (etched) ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
        else { nodePath(ctx, node, radius); ctx.fill(); }
      }
    }
    if (node.rings > 1 && (important || (index % 9 === 0 && node.r >= .028))) {
      const angle = indexedPosition(time * (.07 + (index % 4) * .012) + phase / TAU, 8) * TAU * (index % 2 ? 1 : -1) + index;
      ctx.globalAlpha = nodeAlpha * (important ? .80 : .22);
      ctx.strokeStyle = colors[0]; ctx.lineWidth = (important ? .95 : .5) / size;
      ctx.beginPath(); ctx.moveTo(Math.cos(angle) * node.r * .38, Math.sin(angle) * node.r * .38);
      ctx.lineTo(Math.cos(angle) * node.r * .85, Math.sin(angle) * node.r * .85); ctx.stroke();
    }
    ctx.restore(); index++;
  }
  ctx.restore();
}
