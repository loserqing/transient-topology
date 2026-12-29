// Keep the fractional part of the display interval (e.g. 75 Hz to 30 fps).
// A long interruption skips missed slots without scheduling catch-up renders.
export function nextFrameSlot(previous, now, fps) {
  const interval = 1000 / fps;
  if (previous === null) return now;
  const steps = Math.floor((now - previous + .5) / interval);
  return steps > 0 ? previous + steps * interval : null;
}
