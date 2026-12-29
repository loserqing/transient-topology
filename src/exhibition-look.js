import { AmbientFaultController } from './ambient-fault.js';
import { captureTopology, classifyTopologyChange, faultAt, faultDuration } from './topology-fault.js';

const EMPTY_IDS = new Set();
const live = item => item.phase === 'birth' || item.phase === 'active';
const quiet = Object.freeze({ background: '#000000', active: false, visualStyle: 'mono',
  affectedIds: Object.freeze([]), inverted: false, level: null, reason: 'quiet', phase: 'quiet', gain: 0 });

/** Read-only C presentation. Topology and runtime transients share one full
 * field cooldown; neither path changes admissions, geometry or World clocks. */
export class ExhibitionLookController {
  constructor({ seed, ambient = new AmbientFaultController({ seed }) } = {}) {
    this.ambient = ambient;
    this.reset();
  }

  reset() {
    this.ambient.reset();
    this.world = null;
    this.lastTime = null;
    this.topologyLastFullAt = -Infinity;
    this.event = null;
    this.baseline = null;
    this.graph = null;
    this.pending = false;
    this.warming = false;
    this.suppressed = false;
    this.watchedBirths = [];
    this.watchedBindings = [];
    this.pigmentEvent = null;
    this.pigmentIds = EMPTY_IDS;
    this.state = { framing: 'field', visualStyle: 'mono', pigmentStyle: 'fault', inverted: false, fault: null,
      background: '#000000', pigmentIds: EMPTY_IDS,
      active: false, level: null, reason: 'quiet', source: null, phase: 'quiet' };
  }

  get lastFullAt() { return Math.max(this.topologyLastFullAt, this.ambient.lastFullAt); }

  capture(world, frames) {
    this.graph = captureTopology(world);
    this.revision = world.revision;
    this.watchedBirths = world.active.filter(item => live(item)
      && (item.phase !== 'active' || !frames?.has(item.id)))
      .map(item => ({ item, phase: item.phase, ready: Boolean(frames?.has(item.id)) }));
    const ids = new Set(this.graph.nodeIds);
    this.watchedBindings = world.connections.filter(edge => ids.has(edge.a) && ids.has(edge.b)
      && (!edge.aPort || !edge.bPort));
    return this.graph;
  }

  establish(world, frames) {
    this.world = world;
    this.baseline = this.capture(world, frames);
    this.warming = Boolean(this.watchedBirths.length || this.watchedBindings.length);
    this.pending = false;
    this.event = null;
  }

  present(cut, event = null) {
    if (event !== this.pigmentEvent) {
      this.pigmentEvent = event;
      this.pigmentIds = event ? new Set(event.affectedIds) : EMPTY_IDS;
    }
    const pigment = cut.active && cut.visualStyle === 'fault';
    Object.assign(this.state, {
      visualStyle: 'mono', pigmentStyle: 'fault', inverted: cut.inverted === true,
      fault: cut.active ? cut.fault || null : null,
      background: cut.background,
      pigmentIds: pigment ? this.pigmentIds : EMPTY_IDS,
      active: cut.active, level: cut.active ? event?.level || null : null,
      reason: cut.active ? event?.reason || cut.reason : 'quiet',
      source: cut.active ? event?.source || null : null, phase: cut.phase,
    });
    return this.state;
  }

  update(world, { frames, visible = true, paused = false, reducedMotion = false, blocked = false, ambientBlocked = false } = {}) {
    const now = world?.time;
    if (!Number.isFinite(now)) { this.event = null; return this.present(quiet); }
    const replaced = this.world !== world;
    const discontinuity = this.lastTime !== null && (now < this.lastTime || now - this.lastTime > 2);
    const stopped = !visible || paused || reducedMotion || blocked;
    const sharedFullAt = this.lastFullAt;
    this.lastTime = now;
    if (replaced || discontinuity) {
      this.topologyLastFullAt = now >= sharedFullAt ? sharedFullAt : -Infinity;
      this.ambient.reset();
      this.establish(world, frames);
    }
    if (stopped) {
      this.suppressed = true;
      this.event = null;
      this.pending = false;
      this.ambient.update(world, { frames, visible, paused, reducedMotion, blocked: true, lastFullAt: this.lastFullAt });
      return this.present(quiet);
    }
    if (this.suppressed) {
      this.suppressed = false;
      this.establish(world, frames);
    }

    if (this.warming) {
      // Loading an archive is a baseline, including late Worker ports. Do not
      // mistake restoration of its bindings for a new structural event.
      const unready = world.active.some(item => live(item) && (item.phase !== 'active' || !frames?.has(item.id)));
      const unbound = world.connections.some(edge => {
        const a = world.get(edge.a), b = world.get(edge.b);
        return a && b && live(a) && live(b) && (!edge.aPort || !edge.bPort);
      });
      if (!unready && !unbound) this.establish(world, frames);
    } else {
      const dirty = world.revision !== this.revision
        || this.watchedBirths.some(({ item, phase, ready }) => item.phase !== phase || Boolean(frames?.has(item.id)) !== ready)
        || this.watchedBindings.some(edge => edge.aPort && edge.bPort);
      if (dirty) {
        const after = this.capture(world, frames);
        this.pending = after.signature !== this.baseline.signature;
      }
      if (this.pending) {
        const after = this.graph, before = this.baseline;
        const beforeIds = new Set(before.nodeIds), afterIds = new Set(after.nodeIds);
        const added = after.nodeIds.filter(id => !beforeIds.has(id));
        const removed = before.nodeIds.filter(id => !afterIds.has(id));
        const notReady = added.some(id => world.get(id)?.phase !== 'active' || !frames?.has(id));
        // Pair a retirement with its imminent replacement. If it is a pure
        // removal, finalize after the actual dissolution ends.
        const retiring = !added.length && removed.some(id => world.get(id)?.phase === 'dissolving');
        const unbound = this.watchedBindings.some(edge => added.includes(edge.a) || added.includes(edge.b));
        if (!notReady && !retiring && !unbound) {
          const change = classifyTopologyChange(before, after, { oldId: removed.length === 1 ? removed[0] : undefined,
            newId: added.length === 1 ? added[0] : undefined, now, lastFullAt: this.lastFullAt });
          this.baseline = after;
          this.pending = false;
          if (change.reason !== 'unchanged' && after.nodeIds.some(id => world.get(id)?.phase === 'active' && frames?.has(id))) {
            this.event = { ...change, at: now, source: 'topology' };
            if (change.level === 'full') this.topologyLastFullAt = now;
          }
        }
      }
    }

    if (this.event && (now >= this.event.at + faultDuration(this.event)
      || !this.event.affectedIds.some(id => world.get(id)?.phase === 'active' && frames?.has(id)))) this.event = null;
    const topologyCut = faultAt(now, this.event);
    const ambientCut = this.ambient.update(world, { frames, visible, paused, reducedMotion,
      blocked: ambientBlocked || this.warming || this.pending || topologyCut.active, lastFullAt: this.lastFullAt });
    return topologyCut.active ? this.present(topologyCut, this.event) : this.present(ambientCut, this.ambient.event);
  }
}
