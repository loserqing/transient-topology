// Drawing recovery does not recreate the world or reload the browser page.
export class RenderRecovery {
  constructor(now = 0) { this.failures = 0; this.restarts = 0; this.start(now); }
  start(now) { this.lastFrame = now; this.stableSince = null; this.pending = false; this.forced = false; this.retryAt = Infinity; }
  frame(now) {
    this.lastFrame = now;
    // A delayed animation frame can recover before the scheduled retry.
    // Keep the backoff history, but do not rebuild a renderer drawing again.
    // noLoop can leave one already scheduled p5 draw. That last callback must
    // not cancel an explicit context/drawing failure and delay recovery 12s.
    if (this.forced) return;
    this.pending = false; this.retryAt = Infinity;
    this.stableSince ??= now;
    if (now - this.stableSince >= 10000) this.failures = 0;
  }
  fail(now, { forced = false } = {}) {
    this.forced ||= forced;
    if (this.pending) return;
    this.pending = true; this.stableSince = null;
    this.retryAt = now + Math.min(60000, 1000 * 2 ** Math.min(this.failures++, 6));
  }
  due(now, { visible = true, paused = false } = {}) {
    if (!visible || paused) { this.lastFrame = now; this.stableSince = null; return false; }
    if (!this.pending && now - this.lastFrame > 12000) this.fail(now);
    return this.pending && now >= this.retryAt;
  }
  restarted(now) { this.restarts++; this.start(now); }
}
