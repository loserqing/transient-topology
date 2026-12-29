import { World } from '../world.js';
import { WorkRunner } from './WorkRunner.js';

export const GEOMETRY_FPS = 18;

/** C owns its workers; persisted world state and receipts remain server-owned. */
export class ExhibitionSession {
  constructor({ clientId, isLeader, api, runnerFactory = options => new WorkRunner(options), worldFactory = snapshot => new World(snapshot), now = () => performance.now(), onError = () => {} }) {
    this.clientId = clientId;
    this.isLeader = isLeader;
    this.api = api;
    this.runnerFactory = runnerFactory;
    this.worldFactory = worldFactory;
    this.now = now;
    this.onError = onError;
    this.world = this.worldFactory();
    this.frames = new Map();
    this.runners = new Map();
    this._geometryClocks = new Map();
    this._geometryPaused = false;
    this.state = null;
    this.initialized = false;
    this.disposed = false;
    this.pending = null;
    this._preparing = null;
    this._saving = null;
    this._saveRequestedEpoch = null;
    this._savedAt = -Infinity;
    this._checkpoint = null;
    this._ackRetryAt = 0;
    this._lastRemoteSnapshot = null;
    this._wasLeader = false;
    this._epoch = undefined;
    this._completedTokens = new Set();
    this._rejection = null;
    this._needsResync = false;
    this._synchronized = false;
  }

  get preparingRunner() { return this._preparing?.runner || null; }

  install(snapshot) {
    const world = this.worldFactory(snapshot || undefined);
    for (const [id, runner] of this.runners) {
      const before = this.world.get(id), after = world.get(id);
      if (!after || after.phase === 'archived' || before?.seed !== after.seed || before?.kind !== after.kind
        || JSON.stringify(before?.program) !== JSON.stringify(after.program) || JSON.stringify(before?.face) !== JSON.stringify(after.face)
        || JSON.stringify(before?.inherited) !== JSON.stringify(after.inherited)
        || JSON.stringify(before?.facialFeatures ?? null) !== JSON.stringify(after.facialFeatures ?? null)
        || before?.compilerVersion !== after.compilerVersion) {
        runner.dispose(); this.runners.delete(id); this.frames.delete(id);
      }
    }
    this.world = world;
    this._checkpoint = null;
    this._geometryClocks.clear();
    this._geometryPaused = Boolean(this.state?.worldPaused);
    this.pending = null;
    this._syncRunners();
    // Existing workers also need the restored absolute clock while paused.
    for (const item of world.active) {
      const runner = this.runners.get(item.id);
      if (runner?.initialized) {
        world.setPorts(item.id, runner.geometry.ports);
        runner.evaluateOnce({ time: Math.max(0, world.time - item.bornAt), signals: world.signals(item.id), preview: false });
        this._rememberGeometryClock(item);
      }
    }
  }

  snapshotCursor() {
    if (!this._synchronized || this.isLeader() !== this._wasLeader) return null;
    const revision = Math.max(this.state?.worldRevision ?? -1, this._checkpoint?.serverRevision ?? -1);
    return Number.isSafeInteger(this._epoch) && revision >= 0 ? {epoch: this._epoch, revision} : null;
  }

  requireResync() {
    this._checkpoint = null;
    this._needsResync = true;
    this._synchronized = false;
    this._cancelPreparation();
  }

  _cancelPreparation() {
    if (!this._preparing) return;
    this._preparing.cancelled = true;
    this._preparing.runner?.dispose();
  }

  _rememberToken(token) {
    this._completedTokens.add(token);
    while (this._completedTokens.size > 256) this._completedTokens.delete(this._completedTokens.values().next().value);
  }

  updateState(state) {
    if (this.disposed) return;
    const previousPending = this.pending;
    const leader = this.isLeader();
    const remoteKey = Number.isSafeInteger(state.worldRevision)
      ? `revision:${state.worldEpoch ?? 0}:${state.worldRevision}` : JSON.stringify(state.world || null);
    const epochChanged = this._epoch !== undefined && state.worldEpoch !== undefined && this._epoch !== state.worldEpoch;
    this.state = state;
    if (this._preparing && (!leader || epochChanged || this._preparing.token !== state.pendingAdmission?.token)) this._cancelPreparation();
    if (this._rejection && (epochChanged || this._rejection.token !== state.pendingAdmission?.token)) this._rejection = null;
    try {
      if (!this.initialized || this._needsResync || epochChanged || leader !== this._wasLeader
        || (!leader && remoteKey !== this._lastRemoteSnapshot)) {
        // Ownership or synchronization may have changed while this poll was in flight.
        if (state.worldUnchanged) { this.requireResync(); return; }
        this.install(state.world);
      }
      this.initialized = true;
      this._needsResync = false;
      this._synchronized = true;
      if (epochChanged) {
        this._completedTokens.clear(); this._ackRetryAt = 0; this._savedAt = -Infinity;
      }
      this._lastRemoteSnapshot = remoteKey;
      this._epoch = state.worldEpoch ?? this._epoch;
      this._wasLeader = leader;
      let withdrew = false;
      if (previousPending && previousPending.token !== state.pendingAdmission?.token) {
        const receipt = state.lastAdmission;
        const confirmed = receipt?.token === previousPending.token
          && receipt.artifactId === previousPending.artifactId && receipt.worldId === previousPending.worldId;
        if (confirmed) this._rememberToken(previousPending.token);
        else if (!epochChanged) {
          const item = this.world.get(previousPending.worldId);
          if (item?.artifactId === previousPending.artifactId) withdrew = this.world.retire(item.id);
        }
      }
      if (!state.pendingAdmission || this.pending?.token !== state.pendingAdmission.token) this.pending = null;
      // A canceled/expired round may already have saved its tentative instance.
      // Fade it normally and persist the withdrawal; an ACK receipt protects
      // successful instances even when the SSE state precedes the HTTP reply.
      if (withdrew) this.saveSnapshot(true).catch(error => this.onError(error));
      this._prepareAdmission();
      this._sendRejection();
    } catch (error) { this._synchronized = false; this.onError(error); }
  }

  reset(epoch) {
    this._cancelPreparation();
    this.install(null);
    if (epoch !== undefined) this._epoch = epoch;
    this.state = { ...this.state, world: null, pendingAdmission: null, worldEpoch: this._epoch };
    this._completedTokens.clear();
    this._rejection = null;
    this._ackRetryAt = 0;
    this._savedAt = -Infinity;
  }

  _syncRunners() {
    const activeIds = new Set(this.world.active.map(item => item.id));
    for (const [id, runner] of this.runners) if (!activeIds.has(id)) {
      runner.dispose(); this.runners.delete(id); this.frames.delete(id); this._geometryClocks.delete(id);
    }
    for (const item of this.world.active) {
      if (this.runners.has(item.id)) {
        // A follower can discover a failure before becoming the C owner. On
        // takeover, its terminated runner must not remain an active machine.
        if (this.runners.get(item.id).failed) this._isolateRuntime(item.id);
        continue;
      }
      const runner = this.runnerFactory({ kind: item.kind, seed: item.seed, inherited: item.inherited,
        program: item.program, face: item.face || [], facialFeatures: item.facialFeatures ?? null, compilerVersion: item.compilerVersion, provenance: item.provenance,
        onError: error => this._runtimeError(item.id, error) });
      this.runners.set(item.id, runner);
      runner.ready.then(() => {
        if (this.runners.get(item.id) !== runner || this.disposed) return;
        try {
          this.world.setPorts(item.id, runner.geometry.ports);
          this.frames.set(item.id, runner.geometry);
          runner.evaluateOnce({ time: Math.max(0, this.world.time - item.bornAt), signals: this.world.signals(item.id), preview: false });
          this._rememberGeometryClock(item);
        } catch (error) { this._runtimeError(item.id, error); }
      }).catch(error => { if (this.runners.get(item.id) === runner && !runner.disposed) this._runtimeError(item.id, error); });
    }
  }

  _rememberGeometryClock(item) {
    const time = Math.max(0, this.world.time - item.bornAt);
    this._geometryClocks.set(item.id, { time, slot: Math.floor(time * GEOMETRY_FPS + 1e-8) });
  }

  async _prepareAdmission() {
    const requested = this.state?.pendingAdmission;
    if (!this.initialized || !this._synchronized || !this.isLeader() || !requested?.token || this.disposed
      || this.pending?.token === requested.token || this._preparing || this._completedTokens.has(requested.token)
      || this._rejection?.token === requested.token) return;
    const { artifact, arrangement, token } = requested;
    const preparation = { token, epoch: this._epoch, runner: null, cancelled: false };
    this._preparing = preparation;
    let candidate;
    try {
      let item = this.world.getByArtifact(artifact.id);
      if (item && item.phase === 'archived') throw new Error('待接入作品已归档，无法确认新的可见帧。');
      if (!item) {
        candidate = this.runnerFactory({ kind: 'generated', program: artifact.program, seed: artifact.seed,
          face: artifact.face || [], facialFeatures: artifact.facialFeatures ?? null, compilerVersion: (artifact.compilerVersion === undefined ? (artifact.facialFeatures ? 2 : 1) : artifact.compilerVersion), inherited: artifact.inherited || [], provenance: artifact.provenance });
        preparation.runner = candidate;
        await candidate.ready;
        if (preparation.cancelled || !this._synchronized || !this.isLeader() || preparation.epoch !== this._epoch
          || this.state?.pendingAdmission?.token !== token || this.disposed) { candidate.dispose(); return; }
        item = this.world.addArtifact({ ...artifact, portIds: candidate.geometry.ports }, arrangement);
        this.runners.set(item.id, candidate);
        candidate.onError = error => this._runtimeError(item.id, error);
        this.frames.set(item.id, candidate.geometry);
        candidate = null;
        preparation.runner = null;
      } else this.world.addArtifact(artifact, arrangement); // Check identity without creating a duplicate.
      this.pending = { token, artifactId: artifact.id, worldId: item.id, drawn: false, acknowledging: false };
      this._syncRunners();
      this.saveSnapshot(true).catch(error => this.onError(error));
    } catch (error) {
      candidate?.dispose();
      if (preparation.cancelled || this.disposed) return;
      this.onError(error);
      if (this.isLeader() && this.state?.pendingAdmission?.token === token) {
        this._queueRejection({ token, artifactId: artifact?.id }, error);
      }
    } finally {
      if (this._preparing === preparation) this._preparing = null;
    }
  }

  _runtimeError(id, error) {
    if (this.disposed) return;
    this.onError(error);
    const pending = this.pending?.worldId === id && this.isLeader() ? this.pending : null;
    if (pending) {
      this.pending = null;
    }
    const isolated = this._isolateRuntime(id);
    if (pending) {
      this._queueRejection(pending, error);
    }
    // A previously admitted work has no pending token to reject. Isolate it
    // using the ordinary fade/archive lifecycle and persist that decision.
    // Its checked last frame may dissolve, but it no longer receives permits.
    if (isolated) this.saveSnapshot(true).catch(failure => this.onError(failure));
  }

  _isolateRuntime(id) {
    if (!this.isLeader() || !this.world.retire(id)) return false;
    // install() may call this before synchronization finishes. The next tick
    // must save the retirement even if playback is paused during takeover.
    this._savedAt = -Infinity;
    return true;
  }

  _queueRejection({ token, artifactId }, error) {
    this._rejection = { token, artifactId, error: error.message, epoch: this._epoch, retryAt: 0, sending: false };
    this._sendRejection();
  }

  async _sendRejection() {
    const rejected = this._rejection;
    if (!rejected || rejected.sending || !this._synchronized || !this.isLeader() || this.disposed
      || this.now() < rejected.retryAt || rejected.epoch !== this._epoch
      || this.state?.pendingAdmission?.token !== rejected.token) return;
    rejected.sending = true;
    const current = () => !this.disposed && this._rejection === rejected && rejected.epoch === this._epoch
      && this.state?.pendingAdmission?.token === rejected.token;
    try {
      await this.api('/api/world/reject', { token: rejected.token, artifactId: rejected.artifactId,
        clientId: this.clientId, error: rejected.error, worldEpoch: rejected.epoch });
      if (current()) { this._rememberToken(rejected.token); this._rejection = null; }
    } catch (error) { if (current()) { rejected.retryAt = this.now() + 1500; this.onError(error); } }
    finally { rejected.sending = false; }
  }

  tick(dt) {
    if (this.disposed || !this.initialized) return;
    const paused = Boolean(this.state?.worldPaused);
    if (this._geometryPaused && !paused) this._geometryClocks.clear();
    this._geometryPaused = paused;
    if (!paused) this.world.step(dt);
    this._syncRunners();
    for (const item of this.world.active) {
      const runner = this.runners.get(item.id);
      if (!runner) continue;
      runner.setPaused(paused);
      if (!paused && runner.initialized) {
        const time = Math.max(0, this.world.time - item.bornAt);
        const previous = this._geometryClocks.get(item.id), slot = Math.floor(time * GEOMETRY_FPS + 1e-8);
        // World physics and drawing retain their full cadence. Geometry workers
        // sample the absolute clock at 18Hz without queued catch-up requests.
        if (!previous || slot > previous.slot || time < previous.time) {
          runner.step({ time, dt: previous ? Math.min(.1, Math.max(0, time - previous.time)) : 0,
            signals: this.world.signals(item.id), preview: false });
          this._geometryClocks.set(item.id, { time, slot });
        }
      }
      if (runner.geometry) {
        this.frames.set(item.id, runner.geometry);
        if (item.phase === 'dissolving') this.world.storeFragments(item.id, runner.geometry);
      }
    }
    if (this.isLeader() && this.now() - this._savedAt >= 2000) this.saveSnapshot().catch(error => this.onError(error));
    if (this.pending?.drawn && this.now() >= this._ackRetryAt) this._acknowledge();
    this._sendRejection();
    this._prepareAdmission();
  }

  markDrawn(ids) {
    if (!this.pending || !ids.includes(this.pending.worldId)) return;
    this.pending.drawn = true;
    this._acknowledge();
  }

  async _acknowledge() {
    const pending = this.pending;
    if (!pending?.drawn || pending.acknowledging || !this._synchronized || !this.isLeader() || this.disposed || this.now() < this._ackRetryAt) return;
    pending.acknowledging = true;
    const epoch = this._epoch;
    const current = () => !this.disposed && this._epoch === epoch && this.pending === pending
      && this.state?.pendingAdmission?.token === pending.token;
    try {
      // Persist the admitted id before the server releases this pending token.
      await this.saveSnapshot(true);
      if (!this._synchronized || !this.isLeader() || !current()) return;
      await this.api('/api/world/ack', { token: pending.token, artifactId: pending.artifactId, worldId: pending.worldId, clientId: this.clientId, worldEpoch: epoch });
      if (current()) { this._rememberToken(pending.token); this.pending = null; }
    } catch (error) { if (current()) { this._ackRetryAt = this.now() + 1000; this.onError(error); } }
    finally { pending.acknowledging = false; }
  }

  summary() {
    return { revision: this.world.revision, time: this.world.time, active: this.world.active.map(item => ({ id: item.id,
      artifactId: item.artifactId, family: item.program?.family || item.kind, phase: item.phase, x: item.x, y: item.y,
      mode: item.arrangement?.mode || 'cluster', ports: item.portIds || [],
      degree: this.world.connections.filter(edge => edge.a === item.id || edge.b === item.id).length })),
    connections: this.world.connections.map(({ id, a, b, aPort, bPort, mode }) => ({ id, a, b, aPort, bPort, mode })) };
  }

  async saveSnapshot(force = false) {
    if (!this._synchronized || !this.isLeader() || !this.initialized || this.disposed) return;
    const epoch = this._epoch;
    if (this._saving) {
      // A stalled network request must not turn a burst of retirements or
      // admission receipts into a serial queue of obsolete full snapshots.
      // All forced callers wait for the same latest follow-up write.
      if (force) this._saveRequestedEpoch = epoch;
      return this._saving;
    }
    // Share the filtered promise with every coalesced caller. An old server
    // request must not report a failure against a newly installed empty world.
    const saving = (async () => {
      let full = force;
      do {
        const savingEpoch = this._epoch;
        const world = this.world, revision = world.revision;
        const baseline = this._checkpoint;
        const progressOnly = !full && baseline?.worldRevision === revision;
        this._saveRequestedEpoch = null;
        this._savedAt = this.now();
        try {
          const payload = progressOnly ? {progress: world.snapshot({progressOnly: true}), baseRevision: baseline.serverRevision}
            : {snapshot: world.snapshot()};
          const reply = await this.api('/api/world/snapshot', {...payload, summary: this.summary(),
            clientId: this.clientId, worldEpoch: savingEpoch ?? 0});
          if (world === this.world && !this.disposed && this._synchronized && this.isLeader()) {
            if (reply?.resync) { this.requireResync(); return; }
            this._checkpoint = Number.isSafeInteger(reply?.snapshotRevision)
              ? {serverRevision: reply.snapshotRevision, worldRevision: revision} : null;
          }
        } catch (error) {
          if (!this.disposed && this._epoch === savingEpoch) {
            if (progressOnly) this.requireResync();
            throw error;
          }
        }
        full = true; // A coalesced forced save always carries complete source geometry.
      } while (!this.disposed && this._synchronized && this.isLeader()
        && this._saveRequestedEpoch !== null && this._saveRequestedEpoch === this._epoch);
    })();
    this._saving = saving;
    try { await saving; } finally {
      if (this._saving === saving) { this._saving = null; this._saveRequestedEpoch = null; }
    }
  }

  dispose() {
    this.disposed = true;
    this._cancelPreparation();
    for (const runner of this.runners.values()) runner.dispose();
    this.runners.clear(); this.frames.clear(); this._geometryClocks.clear();
  }
}
