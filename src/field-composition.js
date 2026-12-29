const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

// Clip the actual segment, not its bounding box: a diagonal just outside a
// screen corner must never confirm that a visitor's work was really shown.
export function segmentInViewport(a, b, width, height) {
  let lo=0,hi=1;
  for(const [origin,delta,minimum,maximum] of [[a.x,b.x-a.x,0,width],[a.y,b.y-a.y,0,height]]){
    if(Math.abs(delta)<1e-12){if(origin<minimum||origin>maximum)return false;continue;}
    const first=(minimum-origin)/delta,last=(maximum-origin)/delta;
    lo=Math.max(lo,Math.min(first,last));hi=Math.min(hi,Math.max(first,last));
    if(lo>hi)return false;
  }
  return true;
}

/** A fixed optical mounting, derived from actual works. It changes neither
 * their programs nor their archived positions. Every port uses this same map. */
export function composeField({ world, width, height, previousState, dt = 1 / 30 }) {
  const items = world?.active || [], count = items.length;
  const target = Math.max(width / 1.95, height / 1.12) * (count === 1 ? 1.12 : count < 4 ? 1.05 : 1);
  const previous = previousState?.framing === 'field' && previousState.width === width && previousState.height === height;
  const elapsed = Number.isFinite(dt) ? clamp(dt, 0, .1) : 0;
  const unit = previous ? previousState.unit + clamp(target - previousState.unit, -target * elapsed * 1.5, target * elapsed * 1.5) : target;
  const cx = width * .51, cy = height * .51, mounts = new Map();
  for (const item of items) {
    const mark = ((item.seed >>> 5) % 19) / 18;
    const anchor = item.scale >= .29;
    const sequence = Number(String(item.id).replace(/^\D+/, '')) || 0;
    const ratio = anchor ? sequence % 8 < 4 ? 3.15 : 1.75 : mark < .22 ? .55 : mark > .75 ? 1.72 : 1.08;
    mounts.set(item.id, { ...item,
      x: clamp(item.x * .73, -width * .43 / unit, width * .43 / unit),
      y: clamp(item.y * .83, -height * .42 / unit, height * .42 / unit),
      scale: item.scale * ratio });
  }
  return { cx, cy, unit, mounts, bounds: null, targetUnit: target,
    state: { framing: 'field', width, height, unit } };
}
