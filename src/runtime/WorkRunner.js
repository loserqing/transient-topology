import { validateGeometry } from '../contract.js';
import { validateFacialFeatures } from '../../shared/facial-features.js';
import { resolveCompilerVersion } from '../generation/index.js';

const defaultWorkerFactory = () => new Worker(
  new URL('./artwork-worker.js', import.meta.url),
  { type: 'module', name: 'artwork-runtime' },
);

/** A terminable runtime for a registered, trusted artwork class. Not a JS sandbox. */
export class WorkRunner {
  constructor({
    kind,
    seed,
    inherited = [],
    program,
    face = [],
    facialFeatures = null,
    compilerVersion,
    provenance,
    onError,
    frameTimeoutMs = 500,
    initTimeoutMs = 10_000,
    allowTestFixtures = false,
    workerFactory = defaultWorkerFactory,
  }) {
    this.kind = kind;
    this.seed = seed;
    this.inherited = structuredClone(inherited);
    this.program = program === undefined ? undefined : structuredClone(program);
    this.face = structuredClone(face);
    this.facialFeatures = validateFacialFeatures(facialFeatures);
    this.compilerVersion = kind === 'generated' ? resolveCompilerVersion(this.facialFeatures, compilerVersion) : undefined;
    this.provenance = provenance === undefined ? undefined : structuredClone(provenance);
    this.geometry = null;
    this.previewGeometry = null;
    this.failed = false;
    this.error = null;
    this.disposed = false;
    this.initialized = false;
    this.frameTimeoutMs = frameTimeoutMs;
    this.onError = onError;
    this._requestId = 0;
    this._pending = null;
    this._queuedEvaluation = null;
    this._paused = false;
    this._hidden = typeof document !== 'undefined' && document.hidden;
    this._worker = null;
    this.ready = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._rejectReady = reject;
    });
    // A later await still receives the rejection; disposal need not cause a global
    // unhandled rejection when a host removes an instance before it is ready.
    this.ready.catch(() => {});

    this._onVisibility = () => {
      this._hidden = document.hidden;
      this._syncDeadline();
      this._flushEvaluation();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibility);
    }

    try {
      if (!Number.isFinite(frameTimeoutMs) || frameTimeoutMs <= 0
          || !Number.isFinite(initTimeoutMs) || initTimeoutMs <= 0) {
        throw new Error('Runtime deadlines must be positive finite milliseconds.');
      }
      this._worker = workerFactory();
      this._worker.onmessage = (event) => this._receive(event.data);
      this._worker.onerror = (event) => {
        event.preventDefault?.();
        this._fail(new Error(event.message || 'Artwork worker failed.'));
      };
      this._worker.onmessageerror = () => this._fail(new Error('Artwork message could not be decoded.'));
      this._send('init', {
        kind,
        seed,
        inherited: this.inherited,
        ...(kind === 'generated' ? { program: this.program, face: this.face, facialFeatures: this.facialFeatures, compilerVersion: this.compilerVersion, provenance: this.provenance } : {}),
        allowTestFixtures: Boolean(allowTestFixtures && import.meta.env?.DEV),
      }, initTimeoutMs);
    } catch (error) {
      this._fail(error);
    }
  }

  /** Never queues work: a busy worker keeps its last checked geometry. */
  step({ time, dt, signals = {}, preview = false }) {
    return this._requestFrame({ time, dt, signals, preview }, false);
  }

  /** Re-evaluate a frozen clock once. Only the most recent queued request survives. */
  evaluateOnce({ time, dt = 0, signals = {}, preview = true }) {
    return this._requestFrame({ time, dt, signals, preview }, true);
  }

  _requestFrame({ time, dt, signals, preview }, once) {
    if (this.disposed || this.failed) return this.geometry;
    if (!once && (!this.initialized || this._pending || this._paused || this._hidden)) return this.geometry;
    if (!Number.isFinite(time) || !Number.isFinite(dt) || dt < 0) {
      this._fail(new Error('Artwork time and dt must be finite; dt must be nonnegative.'));
      return this.geometry;
    }
    const checkedSignals = {};
    for (const key of ['pullX', 'pullY', 'coupling', 'phase']) {
      const value = signals?.[key] ?? 0;
      if (!Number.isFinite(value)) {
        this._fail(new Error(`Artwork signal ${key} must be finite.`));
        return this.geometry;
      }
      checkedSignals[key] = value;
    }
    for (const key of ['motionTime', 'assemblyTime', 'permitGate']) {
      if (signals?.[key] === undefined) continue;
      const value = signals[key];
      if (!Number.isFinite(value) || value < 0 || (key === 'permitGate' && value > 1)) {
        this._fail(new Error(`Artwork signal ${key} is outside its finite range.`));
        return this.geometry;
      }
      checkedSignals[key] = value;
    }
    const request = { time, dt, signals: checkedSignals, preview: Boolean(preview) };
    if (once && (!this.initialized || this._pending || this._hidden)) {
      this._queuedEvaluation = request;
    } else {
      this._send('step', request, this.frameTimeoutMs, once);
    }
    return this.geometry;
  }

  /** Host pauses freeze deadlines as well as frame requests. */
  setPaused(paused) {
    this._paused = Boolean(paused);
    this._syncDeadline();
    this._flushEvaluation();
  }

  snapshot() {
    return { kind: this.kind, seed: this.seed, inherited: structuredClone(this.inherited),
      ...(this.kind === 'generated' ? { program: structuredClone(this.program), face: structuredClone(this.face), facialFeatures: structuredClone(this.facialFeatures), compilerVersion: this.compilerVersion,
        ...(this.provenance === undefined ? {} : { provenance: structuredClone(this.provenance) }) } : {}) };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._stop();
    if (!this.initialized) this._rejectReady(new Error('Artwork runtime disposed before initialization.'));
  }

  _send(type, payload, deadlineMs, ignorePause = false) {
    const requestId = ++this._requestId;
    this._pending = { requestId, type, remaining: deadlineMs, timer: null, started: 0, ignorePause };
    this._syncDeadline();
    try {
      this._worker.postMessage({ type, requestId, ...payload });
    } catch (error) {
      this._fail(error);
    }
  }

  _syncDeadline() {
    const pending = this._pending;
    if (!pending) return;
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
      pending.remaining -= Math.max(0, performance.now() - pending.started);
    }
    if ((this._paused && !pending.ignorePause) || this._hidden) return;
    pending.started = performance.now();
    pending.timer = setTimeout(() => {
      if (this._pending !== pending) return;
      // Browser timer throttling must never count hidden-tab time as execution.
      if (typeof document !== 'undefined' && document.hidden) {
        this._hidden = true;
        pending.timer = null;
        return;
      }
      this._fail(new Error(`Artwork ${pending.type} exceeded its active-time deadline.`));
    }, Math.max(0, pending.remaining));
  }

  _receive(message) {
    if (this.disposed || this.failed || !this._pending
        || message?.requestId !== this._pending.requestId) return;
    if (message.type === 'error') {
      this._fail(new Error(message.error || 'Artwork worker rejected the operation.'));
      return;
    }
    const expectedType = this._pending.type === 'init' ? 'ready' : 'frame';
    if (message.type !== expectedType) {
      this._fail(new Error('Unexpected artwork worker response.'));
      return;
    }
    let geometry;
    let previewGeometry;
    try {
      geometry = validateGeometry(message.geometry);
      if (message.previewGeometry) previewGeometry = validateGeometry(message.previewGeometry);
    } catch (error) {
      this._fail(new Error(`Rejected artwork geometry: ${error.message}`));
      return;
    }
    // Commit both outputs only after both passed validation.
    this.geometry = geometry;
    if (previewGeometry) this.previewGeometry = previewGeometry;
    clearTimeout(this._pending.timer);
    this._pending = null;
    if (!this.initialized) {
      this.initialized = true;
      this._resolveReady({ geometry: this.geometry, preview: this.previewGeometry });
    }
    this._flushEvaluation();
  }

  _flushEvaluation() {
    if (!this._queuedEvaluation || !this.initialized || this._pending
        || this._hidden || this.disposed || this.failed) return;
    const request = this._queuedEvaluation;
    this._queuedEvaluation = null;
    this._send('step', request, this.frameTimeoutMs, true);
  }

  _fail(error) {
    if (this.failed || this.disposed) return;
    this.failed = true;
    this.error = error instanceof Error ? error : new Error(String(error));
    this._stop();
    this._rejectReady(this.error);
    try { this.onError?.(this.error, this); } catch { /* Host reporting cannot revive a failed worker. */ }
  }

  _stop() {
    if (this._pending) clearTimeout(this._pending.timer);
    this._pending = null;
    this._queuedEvaluation = null;
    if (this._worker) {
      this._worker.onmessage = null;
      this._worker.onerror = null;
      this._worker.onmessageerror = null;
      this._worker.terminate();
      this._worker = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
  }
}
