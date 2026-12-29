// All exhibition windows share one origin. Only the operator's sound owner
// creates an AudioContext; visual screens publish small, ephemeral events.
export const SOUND_CHANNEL = 'transient-topology-sound-v1';
export const SOUND_LOCK = 'transient-topology-sound-output-v1';
export const CUE_KINDS = new Set(['admission', 'permit', 'dissolve', 'fracture', 'fault', 'plate']);
export const MOTION_KEYS = Object.freeze(['density', 'mechanism', 'light', 'assembly']);
// Merge coincident arrivals, but allow distinct groups to sound in succession.
export const PERMIT_INTERVAL_MS = 240;
export function validTravel(value) {
  return Number.isFinite(value?.progress) && value.progress >= 0 && value.progress <= 1
    && Number.isFinite(value.pan) && Math.abs(value.pan) <= 1;
}
const SCORE_PHASES = new Set(['hold', 'friction', 'fracture', 'settle']);
const FAULT_PHASES = new Set(['pigment', 'invert']);
const FAULT_SOURCES = new Set(['topology', 'ambient']);
const FAULT_LEVELS = new Set(['local', 'full']);

/** Accepted only from a completed frame, never an inferred graph event. */
export function renderedFault(value) {
  if (!value || typeof value.id !== 'string' || !value.id.length || value.id.length > 192
    || !Number.isFinite(value.at) || value.at < 0 || !Number.isFinite(value.cutAt)
    || value.cutAt < value.at || value.cutAt > value.at + 1
    || !Number.isInteger(value.cut) || value.cut < 0 || value.cut > 7
    || !FAULT_PHASES.has(value.phase) || !FAULT_SOURCES.has(value.source) || !FAULT_LEVELS.has(value.level)
    || value.phase === 'invert' && value.level !== 'full') return null;
  return { id: value.id, at: value.at, cutAt: value.cutAt, cut: value.cut,
    phase: value.phase, source: value.source, level: value.level };
}

// Keep presentation metadata small and optional, so older C pages remain valid.
export function presentationScore(value) {
  if (!value || !SCORE_PHASES.has(value.phase) || !Number.isFinite(value.energy)
    || value.energy < 0 || value.energy > 1 || typeof value.accent !== 'boolean'
    || !Number.isSafeInteger(value.cycle) || value.cycle < 0
    || value.accent && value.phase !== 'fracture') return null;
  return { phase: value.phase, energy: value.energy, accent: value.accent, cycle: value.cycle };
}

export const SILENT_SCENE = Object.freeze({ density: 0, mechanism: 0, light: 0, assembly: 0 });

export function createSoundPublisher(source, { BroadcastChannel = globalThis.BroadcastChannel, now = () => Date.now() } = {}) {
  const channel = BroadcastChannel ? new BroadcastChannel(SOUND_CHANNEL) : null;
  let closed = false;
  function send(type, payload, metadata = {}) {
    if (closed || !channel || source !== 'c') return;
    channel.postMessage({ version: 1, type, source, at: now(), ...metadata, payload });
  }
  return {
    cue(payload, metadata) { send('cue', payload, metadata); },
    scene(payload, metadata) { send('scene', payload, metadata); },
    close() { closed = true; channel?.close(); },
  };
}

/** Reject a hidden/duplicate screen, old epoch, delayed playback or bad data. */
export function validSoundPacket(packet, state, now) {
  if (!packet || packet.version !== 1 || !state || packet.epoch !== state.worldEpoch
    || packet.source !== 'c' || !Number.isFinite(packet.at)
    || now - packet.at > 1600 || packet.at - now > 200) return false;
  const owner = state.screens?.[packet.source];
  if (!owner?.online || owner.visible === false || owner.clientId !== packet.clientId) return false;
  const payload = packet.payload;
  if (!payload || typeof payload !== 'object') return false;
  if (packet.type === 'scene') return MOTION_KEYS.every(key => Number.isFinite(payload[key]) && payload[key] >= 0 && payload[key] <= 1)
    && (payload.travel === undefined || validTravel(payload.travel))
    && (payload.score === undefined || presentationScore(payload.score) !== null);
  if (packet.type !== 'cue' || !CUE_KINDS.has(payload.kind)
    || typeof payload.id !== 'string' || !payload.id.length || payload.id.length > 256) return false;
  if (payload.contact !== undefined && (payload.kind !== 'admission' || !['free','stop','join'].includes(payload.contact))) return false;
  if (payload.timbre !== undefined && (!Number.isInteger(payload.timbre) || payload.timbre < 0 || payload.timbre > 0xffffffff)) return false;
  if (payload.kind === 'plate' && now - packet.at > 250) return false;
  if (payload.kind === 'fault' && (now - packet.at > 220 || !FAULT_PHASES.has(payload.phase)
    || !FAULT_SOURCES.has(payload.faultSource) || !FAULT_LEVELS.has(payload.faultLevel)
    || payload.phase === 'invert' && payload.faultLevel !== 'full')) return false;
  return (payload.seed === undefined || Number.isFinite(payload.seed))
    && (payload.strength === undefined || Number.isFinite(payload.strength) && payload.strength >= 0 && payload.strength <= 1);
}
