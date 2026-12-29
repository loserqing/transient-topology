import { identityFor, identityMotif } from '../shared/identity.js';

export function drawIdentityMark(ctx, { id, face = [], x, y, size = 32, alpha = 1, label = true, color }) {
  const identity = identityFor(id), motif = identityMotif(face);
  ctx.save(); ctx.translate(x, y); ctx.globalAlpha = alpha;
  ctx.strokeStyle = color || identity.color; ctx.fillStyle = color || identity.color; ctx.lineWidth = 1.25;
  if (motif.valid) {
    ctx.beginPath();
    motif.points.forEach((p, i) => i ? ctx.lineTo(p.x * size * .38, p.y * size * .38) : ctx.moveTo(p.x * size * .38, p.y * size * .38));
    ctx.closePath(); ctx.stroke();
    for (const point of motif.points) ctx.fillRect(point.x * size * .38 - 1, point.y * size * .38 - 1, 2, 2);
  }
  if (label) { ctx.font = '11px ui-monospace, monospace'; ctx.textBaseline = 'middle'; ctx.fillText(identity.label, size * .65, 0); }
  ctx.restore();
}
