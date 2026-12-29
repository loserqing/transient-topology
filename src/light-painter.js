import { TONES, MONO_TONES, FAULT_TONES, paletteFor } from './drawing.js';
import { dissolvedNodePosition } from './geometry-transforms.js';
import { routeSlice } from './light-score.js';

const clamp = value => Math.max(0, Math.min(1, value));
const MAX_LIT_EDGES = 8;

/** Tiny reusable light stamps; monochrome adds one. No full-screen blur. */
export function createLightPainter({ onGlow } = {}) {
  const stamps = new Map();
  function stamp(tone) {
    tone = TONES.includes(tone) || FAULT_TONES.includes(tone) || tone === MONO_TONES[0] ? tone : TONES[3];
    if (stamps.has(tone)) return stamps.get(tone);
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 96;
    const ctx = canvas.getContext('2d');
    const color = tone.slice(1), r = parseInt(color.slice(0, 2), 16), g = parseInt(color.slice(2, 4), 16), b = parseInt(color.slice(4, 6), 16);
    const gradient = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    for (const [at, alpha] of [[0, 1], [.09, .95], [.23, .48], [.5, .13], [1, 0]]) gradient.addColorStop(at, `rgba(${r},${g},${b},${alpha})`);
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 96, 96); stamps.set(tone, canvas);
    return canvas;
  }
  function glow(ctx, point, radius, intensity = 1, tone = TONES[3], id) {
    if (intensity <= .005) return;
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = clamp(intensity);
    ctx.drawImage(stamp(tone), point.x - radius, point.y - radius, radius * 2, radius * 2);
    // A white-hot square makes small lights readable at exhibition distance.
    // Its size is in screen pixels, independent of camera zoom and work count.
    const core = 2.4 + 1.5 * clamp(intensity);
    ctx.globalAlpha = clamp(intensity * 1.6); ctx.fillStyle = tone === MONO_TONES[0] ? '#ffffff' : '#fff9e8';
    ctx.fillRect(point.x - core / 2, point.y - core / 2, core, core);
    ctx.restore();
    // Optional C-only observation of a light already painted, never an extra
    // light clock or a dependency of the visible rendering.
    if (onGlow) { try { onGlow({ id, x: point.x, y: point.y, radius, gain: clamp(intensity) }); } catch { /* Sound cannot interrupt painting. */ } }
  }
  function trace(ctx, points, start, end, intensity = 1, tone = TONES[3]) {
    const segment = routeSlice(points, start, end);
    if (segment.length < 2 || intensity <= .005) return;
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(segment[0].x, segment[0].y);
    for (const point of segment.slice(1)) ctx.lineTo(point.x, point.y);
    for (const [width, alpha, color] of [[12, .12, tone], [5, .43, tone], [1.8, 1, tone === MONO_TONES[0] ? '#ffffff' : '#fff8e5']]) {
      ctx.lineWidth = width; ctx.globalAlpha = clamp(intensity) * alpha; ctx.strokeStyle = color; ctx.stroke();
    }
    ctx.restore();
  }
  function mechanism(ctx, frame, item, entry, { transform, size, visualStyle }) {
    if (!frame || !entry || entry.gain <= .005) return;
    const nodes = new Map(frame.nodes.map((node, i) => [node.id, transform(dissolvedNodePosition(node, i, entry.release))]));
    const count = Math.min(MAX_LIT_EDGES, frame.edges.length);
    const clock = Math.floor(entry.motionTime * 1.2 + (item.seed % 17));
    const center = transform({ x: 0, y: 0 });
    for (let slot = 0; slot < count; slot++) {
      const index = Math.floor(slot * frame.edges.length / count), edge = frame.edges[index];
      const a = nodes.get(edge.a), end = nodes.get(edge.b);
      if (!a || !end) continue;
      const release = clamp(entry.release * 1.5 - (index % 7) * .08);
      const b = { x: a.x + (end.x - a.x) * (1 - release), y: a.y + (end.y - a.y) * (1 - release) };
      // Registration advances once. The settled highlights follow the actual
      // machine clock, including its pauses while another machine has a permit.
      const reveal = clamp(entry.progress * count - slot);
      const active = ((slot - clock) % count + count) % count < 1;
      const outer = Math.max(Math.hypot(a.x - center.x, a.y - center.y), Math.hypot(b.x - center.x, b.y - center.y));
      const envelope = Math.max(1, size);
      const withdrawal = entry.retiring ? clamp((1 - entry.release) * 1.5 - outer / envelope * entry.release) : 1;
      // Settled pigment carries the composition. Only one indexed contact gets
      // a small highlight; the brightest travelling light belongs to the real
      // external permit, so many specimens cannot become competing glow clouds.
      const intensity = entry.gain * withdrawal * (entry.registration * .62
        + (active ? (entry.running ? .28 : .045) : .012) + entry.received * .18);
      if (intensity <= .015) continue;
      const colors = paletteFor(item.seed, visualStyle);
      const tone = visualStyle === 'mono' ? colors[0] : colors[3];
      trace(ctx, [a, b], 0, reveal, intensity, visualStyle === 'mono' ? tone : entry.registration > .1 ? colors[3] : colors[0]);
      if (active || (reveal > 0 && reveal < 1)) {
        const tip = { x: a.x + (b.x - a.x) * reveal, y: a.y + (b.y - a.y) * reveal };
        glow(ctx, tip, 27 + 10 * entry.registration, intensity * 1.15, tone, `contact:${item.id}:${slot}`);
      }
    }
  }
  return { glow, trace, mechanism, getStats: () => ({ lightStamps: stamps.size }),
    dispose() { for (const canvas of stamps.values()) canvas.width = canvas.height = 0; stamps.clear(); } };
}
