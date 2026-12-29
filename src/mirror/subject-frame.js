const REAL_SOURCES = new Set(['pose-segmentation', 'face-contour']);
const maskValue = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

function validMask(mask, width, height) {
  return (Array.isArray(mask) || ArrayBuffer.isView(mask))
    && Number.isSafeInteger(width) && width > 0
    && Number.isSafeInteger(height) && height > 0
    && Number.isSafeInteger(width * height) && mask.length === width * height;
}

/** Summarize the already mirrored, real segmentation field once on upload.
 * The caller owns the mask; no camera pixels or substitute geometry are made.
 */
export function summarizeSubjectMask(mask, width, height) {
  let foreground = 0, left = width, top = height, right = -1, bottom = -1;
  if (validMask(mask, width, height)) {
    for (let index = 0; index < mask.length; index++) if (maskValue(mask[index]) > .25) {
      foreground++;
      const x = index % width, y = Math.floor(index / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  const bounds = foreground ? { left: left / width, top: top / height, right: (right + 1) / width, bottom: (bottom + 1) / height } : null;
  return { mask, width, height, coverage: foreground ? foreground / mask.length : 0, bounds };
}

/** A detector's unmirrored face box must overlap the real head in this field.
 * Pixel centers inside the box's middle 60% avoid soft segmentation edges.
 */
export function subjectFrameEligible(field, {
  now = Date.now(), faceBox, presence, minCapturedAt, maxAgeMs = 900,
} = {}) {
  if (!field || !REAL_SOURCES.has(field.source)
    || !validMask(field.mask, field.width, field.height)
    || !Number.isFinite(field.coverage) || field.coverage <= .015 || field.coverage > 1
    || !Number.isFinite(presence) || presence < .85 || presence > 1
    || !Number.isFinite(now) || !Number.isFinite(field.capturedAt)
    || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) return false;
  const age = now - field.capturedAt;
  if (age > maxAgeMs || age < -100
    || (minCapturedAt !== undefined && (!Number.isFinite(minCapturedAt) || field.capturedAt < minCapturedAt))) return false;
  if (!faceBox) return false;
  const { x, y, w, h } = faceBox;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w > 1 || y + h > 1) return false;

  const { width, height, mask } = field;
  const mirroredX = 1 - x - w;
  const left = Math.max(0, Math.ceil((mirroredX + w * .2) * width - .5));
  const right = Math.min(width, Math.ceil((mirroredX + w * .8) * width - .5));
  const top = Math.max(0, Math.ceil((y + h * .2) * height - .5));
  const bottom = Math.min(height, Math.ceil((y + h * .8) * height - .5));
  const count = (right - left) * (bottom - top);
  if (right <= left || bottom <= top || count <= 0) return false;
  let sum = 0;
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) sum += maskValue(mask[row * width + column]);
  }
  return sum / count >= .5;
}
