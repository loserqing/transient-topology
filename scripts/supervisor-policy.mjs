// Persistent, bounded retry; a quiet exhibit must not be mistaken for a hang.
export function responsiveHealth(health,pid) {
  // A responsive HTTP loop can still hide a round stuck in an OS write after
  // its own cancellation deadline. Allow a full minute for cleanup first.
  return health?.pid===pid && Number.isFinite(health.roundAgeSeconds)
    && Number.isFinite(health.roundDeadlineSeconds)
    && health.roundAgeSeconds<=health.roundDeadlineSeconds+60;
}
export class SupervisorPolicy {
  constructor() { this.failures = 0; this.missedHealth = 0; this.healthySince = null; }
  health(ok, now) {
    if (!ok) { this.healthySince = null; return ++this.missedHealth >= 3; }
    this.missedHealth = 0; this.healthySince ??= now;
    if (now - this.healthySince >= 120000) this.failures = 0;
    return false;
  }
  retryDelay() {
    this.missedHealth = 0; this.healthySince = null;
    return Math.min(60000, 2000 * 2 ** Math.min(this.failures++, 5));
  }
}
