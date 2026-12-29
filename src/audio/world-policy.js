import { PERMIT_INTERVAL_MS, presentationScore, renderedFault } from './channel.js';
import { MOTION_LIMITS, RenderedMotion } from './rendered-motion.js';

const SILENCE = Object.freeze({ density: 0, mechanism: 0, light: 0, assembly: 0 });
const clamp = value => Math.max(0, Math.min(1, value));
const packetId = packet => `${packet.edgeId}:${packet.from}:${packet.to}:${packet.receivedAt}`;
const seedOf = text => [...String(text)].reduce((seed, char) => Math.imul(seed ^ char.charCodeAt(0), 16777619), 2166136261) >>> 0;

const packetSnapshot = pulses => new Map(pulses.map(packet =>
  [packetId(packet), {received:packet.received, progress:packet.progress}]));

// Only follow moving, painted signal heads. Multiple simultaneous links share
// one friction layer. Coordinates in the motion frame use the screen diagonal.
function signalTravel(pulses, previous, visual) {
  if (!visual?.lights?.length || !pulses.length) return;
  const aspect = Math.hypot(visual.width, visual.height) / visual.width;
  let weight = 0, pan = 0, progress = 0;
  for (const pulse of pulses) {
    const id = packetId(pulse);
    if (pulse.received || !(pulse.progress > previous.get(id)?.progress)) continue;
    const head = visual.lights.find(point => point.id === 'permit:' + id);
    if (!head?.gain) continue;
    pan += (2 * clamp(head.x * aspect) - 1) * head.gain;
    progress += pulse.progress * head.gain;
    weight += head.gain;
  }
  if (weight) return {progress: clamp(progress / weight), pan: pan / weight};
}

/** Observes the very same world and completed frames that C renders. */
export class WorldSoundPolicy {
  constructor(publisher, { now = () => performance.now() } = {}) {
    this.publisher = publisher; this.now = now;
    this.world = null; this.state = null; this.metadata = null;
    this.needsBaseline = true; this.eligible = false;
    this.seenAdmissions = new Set(); this.restoredArtifacts = new Set();
    this.phases = new Map(); this.packets = new Map();
    this.lastDrawAt = -Infinity; this.lastSceneAt = -Infinity; this.lastPermitAt = -Infinity;
    this.stateAt = -Infinity; this.lastSilenceAt = -Infinity; this.silent = false;
    this.motion = new RenderedMotion(); this.presentation = null; this.seenFractures = new Set();
    this.seenFaultCuts = new Set(); this.lastPlateId = null; this.faultDrawReady = false;
  }

  update({ state, world, eligible, clientId }) {
    const now = this.now();
    if (this.state !== state) { this.state = state; this.stateAt = now; }
    const changed = this.world !== world || this.metadata?.epoch !== state?.worldEpoch;
    this.metadata = { epoch: state?.worldEpoch, clientId };
    if (changed) {
      this.world = world; this.seenAdmissions.clear(); this.restoredArtifacts.clear(); this.seenFractures.clear(); this.seenFaultCuts.clear(); this.lastPlateId = null;
      this.interrupt();
    }
    this.eligible = Boolean(eligible && state && world && !state.worldPaused && now - this.stateAt < 6500);
    if (!this.eligible) { this.interrupt(); return; }
    if (this.needsBaseline) this.baseline();
    // A missing canvas has no motion. Completed empty-room frames can instead
    // report their faint, real waiting-light steps without being silenced here.
    if (!world.active.length && now - this.lastDrawAt >= 1000) this.silence(now - this.lastSilenceAt >= 1000);
  }

  baseline() {
    this.needsBaseline = false;
    this.phases = new Map(this.world.active.map(item => [item.id, item.phase]));
    this.packets = packetSnapshot(this.world.permitPulses);
    for (const item of this.world.active) if (item.artifactId) this.restoredArtifacts.add(item.artifactId);
    while (this.restoredArtifacts.size > 256) this.restoredArtifacts.delete(this.restoredArtifacts.values().next().value);
    for (const token of [this.state?.pendingAdmission?.token, this.state?.lastAdmission?.token]) {
      if (token) this.seenAdmissions.add(token);
    }
    this.lastDrawAt = this.now(); this.lastPermitAt = this.now(); this.lastSceneAt = -Infinity;
  }

  silence(force = false) {
    if ((!this.silent || force) && this.metadata?.epoch !== undefined) {
      this.publisher.scene(SILENCE, this.metadata); this.lastSilenceAt = this.now();
    }
    this.silent = true;
  }

  interrupt() {
    this.needsBaseline = true; this.eligible = false;
    this.motion.reset(); this.presentation = null;
    this.faultDrawReady = false;
    this.silence();
  }

  drawn(ids, pending, visual) {
    if (!this.eligible || this.needsBaseline) return;
    const now = this.now(), world = this.world, visible = new Set(ids);
    const items = world.active, pulses = world.permitPulses;
    this.motion.observe(visual, now);
    const uninterrupted = now - this.lastDrawAt < 1500;
    const plate = visual?.plate;
    if (typeof plate?.id === 'string' && /^exposure-[0-9]{1,12}$/.test(plate.id)
      && plate.id !== this.lastPlateId && Number.isFinite(plate.at)
      && world.time >= plate.at && world.time - plate.at <= .22) {
      this.lastPlateId = plate.id;
      if (uninterrupted && this.faultDrawReady && visible.size) this.publisher.cue({
        kind: 'plate', id: `plate:${this.metadata.epoch}:${plate.id}:${plate.at}`, strength: .86,
      }, this.metadata);
    }
    const fault = renderedFault(visual?.fault), faultReady = this.faultDrawReady;
    this.faultDrawReady = true;
    if (fault) {
      const id = `fault:${this.metadata.epoch}:${fault.id}:${fault.cut}`;
      const fresh = !this.seenFaultCuts.has(id);
      this.seenFaultCuts.add(id);
      while (this.seenFaultCuts.size > 128) this.seenFaultCuts.delete(this.seenFaultCuts.values().next().value);
      // Short cuts bypass the 200 ms scene throttle. Missed cuts, restored
      // frames and hidden-window resumes never queue a later accent.
      const age = world.time - fault.cutAt;
      if (fresh && faultReady && uninterrupted && age >= -.001 && age <= .18
        && items.some(value => visible.has(value.id))) {
        this.publisher.cue({ kind: 'fault', id, phase: fault.phase,
          faultSource: fault.source, faultLevel: fault.level,
          strength: fault.phase === 'invert' ? .9 : fault.source === 'topology' ? .55 : .4 }, this.metadata);
      }
    }
    const score = presentationScore(visual?.presentation), beforeScore = this.presentation;
    this.presentation = score;
    if (score?.accent) {
      const fresh = !this.seenFractures.has(score.cycle);
      this.seenFractures.add(score.cycle);
      while (this.seenFractures.size > 64) this.seenFractures.delete(this.seenFractures.values().next().value);
      // A reconnect into an existing cut establishes a baseline, never a replay.
      if (fresh && uninterrupted && beforeScore?.cycle === score.cycle
        && items.some(value => visible.has(value.id))) {
        this.publisher.cue({ kind: 'fracture', id: `fracture:${this.metadata.epoch}:${score.cycle}`,
          strength: .65 + score.energy * .35 }, this.metadata);
      }
    }
    const item = pending && items.find(value => value.id === pending.worldId);
    if (pending?.token && item && visible.has(item.id) && item.phase !== 'dissolving'
      && !this.seenAdmissions.has(pending.token) && !this.restoredArtifacts.has(item.artifactId)) {
      this.seenAdmissions.add(pending.token);
      const proposal = this.state.pendingAdmission;
      const stopped = proposal?.token === pending.token && proposal.quotaStop === true;
      const contact = item.arrangement?.mode === 'independent' ? 'free' : stopped ? 'stop' : 'join';
      this.publisher.cue({ kind: 'admission', id: `admission:${this.metadata.epoch}:${pending.token}`,
        seed: item.seed, timbre: seedOf(item.program?.family ?? item.seed), contact }, this.metadata);
      while (this.seenAdmissions.size > 256) this.seenAdmissions.delete(this.seenAdmissions.values().next().value);
    }
    for (const value of items) {
      const before = this.phases.get(value.id);
      if (uninterrupted && visible.has(value.id) && value.phase === 'dissolving'
        && before && before !== 'dissolving') {
        this.publisher.cue({ kind: 'dissolve', id: `dissolve:${this.metadata.epoch}:${value.id}:${value.phaseAt}`, seed: value.seed }, this.metadata);
      }
    }
    const visiblePulses = pulses.filter(packet => visible.has(packet.from) && visible.has(packet.to));
    const arrivals = visiblePulses.filter(packet => packet.received && this.packets.get(packetId(packet))?.received === false);
    if (uninterrupted && arrivals.length && now - this.lastPermitAt >= PERMIT_INTERVAL_MS) {
      // Simultaneous groups form one accent; discarded accents never queue.
      const packet = arrivals.sort((a, b) => packetId(a).localeCompare(packetId(b)))[0];
      const id = `permit:${this.metadata.epoch}:${packetId(packet)}`;
      this.publisher.cue({ kind: 'permit', id, seed: seedOf(id), strength: Math.min(1, .65 + arrivals.length * .09) }, this.metadata);
      this.lastPermitAt = now;
    }
    this.phases = new Map(items.map(value => [value.id, value.phase]));
    const previous = this.packets, elapsed = now - this.lastDrawAt;
    this.packets = packetSnapshot(pulses);
    this.lastDrawAt = now;
    if (now - this.lastSceneAt >= 200) {
      const residents = items.filter(value => visible.has(value.id) && value.phase !== 'dissolving').length;
      const scene = { density: clamp(residents / 18), ...this.motion.take(), ...(score ? { score } : {}) };
      if (scene.light > 0 && elapsed > 0 && elapsed <= MOTION_LIMITS.gapMs) {
        const travel = signalTravel(visiblePulses, previous, visual);
        if (travel) scene.travel = travel;
      }
      this.publisher.scene(scene, this.metadata);
      this.silent = ['density', 'mechanism', 'light', 'assembly'].every(key => scene[key] === 0);
      this.lastSceneAt = now;
    }
  }
}
