import { captureTopology, FULL_COOLDOWN_SECONDS, faultMetadata } from './topology-fault.js';

export const MAX_AMBIENT_AFFECTED = 4;
export const AMBIENT_INTERVAL_SECONDS = Object.freeze([8, 16]);
const MAX_CONTINUOUS_STEP = 2;
const LOCAL_SECONDS = Object.freeze([.25, .31, .36]);
const EMPTY_IDS = Object.freeze([]);
const QUIET = Object.freeze({ background: '#000000', gain: 0, inverted: false, phase: 'quiet', active: false,
  visualStyle: 'mono', affectedIds: EMPTY_IDS, level: null, reason: 'ambient-idle' });
const variantOf = event => Number.isInteger(event?.variant) && event.variant >= 0 && event.variant < 3 ? event.variant : 0;

export function ambientFaultDuration(event) {
  return event?.level === 'full' ? [.12, .14, .16][variantOf(event)] : event?.level === 'local' ? LOCAL_SECONDS[variantOf(event)] : 0;
}

/** A running transient is a rendering interruption, never evidence that the
 * graph changed. Local original material applies only to affectedIds. The
 * occasional full event is one brief inversion, with no repeated global flashing. */
export function ambientFaultAt(time, event) {
  const duration = ambientFaultDuration(event);
  if (!Number.isFinite(time) || !Number.isFinite(event?.at) || !duration
    || time < event.at || time >= event.at + duration) return QUIET;
  const elapsed = time - event.at;
  const affectedIds = event.affectedIds || EMPTY_IDS;
  if (!affectedIds.length) return QUIET;
  const full = event.level === 'full';
  const localTime = elapsed / duration;
  const pigment = !full && (localTime < .17 || (localTime >= .40 && localTime < .66));
  const cut = full ? 0 : localTime < .17 ? 0 : localTime < .40 ? 1 : localTime < .66 ? 2 : 3;
  const phase = full ? 'invert' : pigment ? 'pigment' : 'gap';
  const cutAt = event.at + (full ? 0 : [0, .17, .40, .66][cut]) * duration;
  return { background: '#000000', gain: 0, inverted: full, phase, active: true,
    visualStyle: pigment ? 'fault' : 'mono', affectedIds,
    level: event.level, reason: event.reason, fault: faultMetadata(event, cut, phase, cutAt) };
}

/** Event-level deterministic randomness. update() reads World and current
 * frame availability; it does not move, add, retire or reconnect anything.
 * The host shares max(lastFullAt, topologyLastFullAt) with its topology path. */
export class AmbientFaultController {
  constructor({ seed = 0x746f706f } = {}) {
    this.seed = (Number(seed) >>> 0) || 0x746f706f;
    this.reset();
  }

  reset() {
    this.randomState = this.seed;
    this.lastTime = null;
    this.lastWorld = null;
    this.nextAt = null;
    this.event = null;
    this.lastFullAt = -Infinity;
  }

  random() {
    let value = this.randomState;
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    this.randomState = value >>> 0;
    return this.randomState / 0x100000000;
  }

  schedule(now) {
    this.nextAt = now + AMBIENT_INTERVAL_SECONDS[0]
      + this.random() * (AMBIENT_INTERVAL_SECONDS[1] - AMBIENT_INTERVAL_SECONDS[0]);
  }

  update(world, { frames, visible = true, paused = false, reducedMotion = false,
    blocked = false, lastFullAt = -Infinity } = {}) {
    const now = world?.time;
    if (!Number.isFinite(now)) { this.event = null; this.nextAt = null; return QUIET; }
    if ((this.lastWorld && this.lastWorld !== world) || (this.lastTime !== null && now < this.lastTime)) this.reset();
    const gap = this.lastTime === null ? 0 : now - this.lastTime;
    this.lastTime = now;
    this.lastWorld = world;
    if (!visible || paused || reducedMotion || blocked || gap > MAX_CONTINUOUS_STEP) {
      this.event = null;
      this.nextAt = null;
      return QUIET;
    }
    const eligible = (world.active || []).filter(item => item.phase === 'active'
      && typeof item.id === 'string' && frames?.has?.(item.id));
    if (!eligible.length) { this.event = null; this.nextAt = null; return QUIET; }
    if (this.nextAt === null) this.schedule(now);
    if (this.event && now >= this.event.at + ambientFaultDuration(this.event)) this.event = null;
    // Losing the selected frame cancels a local transient instead of silently
    // selecting a new part midway through the cut.
    if (this.event && !this.event.affectedIds.some(id => eligible.some(item => item.id === id))) this.event = null;
    if (!this.event && now >= this.nextAt) {
      const ids = [...new Set(eligible.map(item => item.id))].sort();
      const visibleIds = new Set(ids);
      const root = ids[Math.floor(this.random() * ids.length)];
      const neighbors = [...new Set(captureTopology(world).edges.flatMap(edge =>
        edge.a === root ? [edge.b] : edge.b === root ? [edge.a] : []))]
        .filter(id => visibleIds.has(id)).sort();
      // Shuffle at event creation only, keeping the chosen neighborhood fixed
      // throughout the short transient and independent of render frame rate.
      for (let index = neighbors.length - 1; index > 0; index--) {
        const other = Math.floor(this.random() * (index + 1));
        [neighbors[index], neighbors[other]] = [neighbors[other], neighbors[index]];
      }
      const affectedIds = Object.freeze([root, ...neighbors.slice(0, MAX_AMBIENT_AFFECTED - 1)]);
      const sharedFullAt = Math.max(this.lastFullAt, Number.isFinite(lastFullAt) ? lastFullAt : -Infinity);
      const fieldCandidate = this.random() < .18;
      const full = fieldCandidate && now - sharedFullAt >= FULL_COOLDOWN_SECONDS;
      this.event = Object.freeze({ at: now, level: full ? 'full' : 'local',
        reason: full ? 'ambient-field' : 'ambient-pigment', source: 'ambient',
        affectedIds, variant: Math.floor(this.random() * 3) });
      if (full) this.lastFullAt = now;
      this.schedule(now);
    }
    return ambientFaultAt(now, this.event);
  }
}
