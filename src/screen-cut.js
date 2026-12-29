/** One compositing pass on the completed image. No pixel readback or allocation. */
export function drawScreenCut(ctx, { inverted = false, width, height, drawnCount = 0 } = {}) {
  if (!inverted || drawnCount <= 0 || !(width > 0 && height > 0)) return false;
  ctx.save();
  ctx.globalCompositeOperation = 'difference'; ctx.globalAlpha = 1; ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
  return true;
}
