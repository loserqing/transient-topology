// One bounded, absolute score for the C image and sound. The exhibition's
// admissions and lifecycle keep real time; only mechanical travel is scored.
export const SCORE_SECONDS = 37;
const clamp = value => Math.max(0, Math.min(1, value));
const parts = [
  { phase: 'hold', duration: 11, from: .025, to: .025 },
  { phase: 'friction', duration: 10, from: .10, to: .85 },
  { phase: 'fracture', duration: .7, from: 3.8, to: 3.8 },
  { phase: 'settle', duration: 5, from: .50, to: .035 },
  { phase: 'hold', duration: 10.3, from: .025, to: .025 },
];
const cycleTravel = parts.reduce((sum, p) => sum + p.duration * (p.from + p.to) / 2, 0);

export function presentationAt(time = 0) {
  time = Number.isFinite(time) ? Math.max(0, time) : 0;
  const cycle = Math.floor(time / SCORE_SECONDS);
  let position = time - cycle * SCORE_SECONDS;
  for (const part of parts) {
    if (position < part.duration || part === parts.at(-1)) {
      const progress = clamp(position / part.duration);
      const energy = part.phase === 'hold' ? .025 : part.phase === 'friction' ? .12 + progress * .62
        : part.phase === 'fracture' ? 1 : .66 * (1 - progress) ** 2 + .025;
      return { phase: part.phase, progress, energy, cycle,
        motionRate: part.from + (part.to - part.from) * progress,
        accent: part.phase === 'fracture' };
    }
    position -= part.duration;
  }
}

function travelAt(time) {
  time = Math.max(0, time);
  const cycle = Math.floor(time / SCORE_SECONDS);
  let result = cycle * cycleTravel, remaining = time - cycle * SCORE_SECONDS;
  for (const part of parts) {
    const duration = Math.min(remaining, part.duration);
    result += part.from * duration + (part.to - part.from) * duration * duration / (2 * part.duration);
    remaining -= duration;
    if (remaining <= 0) break;
  }
  return result;
}

export function presentationAdvance(from, to) {
  if (![from, to].every(Number.isFinite) || to <= from) return 0;
  return Math.max(0, travelAt(to) - travelAt(from));
}

// Integral of one brake envelope: 1.5 s easing down, 3 s on the low
// gear, 1.5 s easing up. Its six seconds fit between adjacent lane offsets.
function brakingTravel(time) {
  const cycle = Math.floor(time / SCORE_SECONDS);
  const local = time - cycle * SCORE_SECONDS;
  const down = Math.min(local, 1.5);
  const hold = Math.min(Math.max(local - 1.5, 0), 3);
  const up = Math.min(Math.max(local - 4.5, 0), 1.5);
  return cycle * 4.5 + down * down / 3 + hold + up - up * up / 3;
}

// Neighbouring works enter the phrase at different points. A common short
// accent can still be heard, while autonomous mechanisms keep travelling.
export function workAdvance(from, to, id) {
  if (to <= from) return 0;
  const lane = Number(id.slice(1)) % 5;
  const offset = (lane * 2 % 5) * SCORE_SECONDS / 5;
  const cruise = .94 + lane * .06;
  const brake = brakingTravel(to + offset) - brakingTravel(from + offset);
  return (to - from) * cruise - brake * (cruise - .23)
    + .50 * presentationAdvance(from + offset, to + offset)
    + .18 * presentationAdvance(from, to);
}
