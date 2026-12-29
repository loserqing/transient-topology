// Count only uninterrupted, fully visible foreground frames. A hidden or
// delayed animation cannot silently finish the explanatory transformation.
export class FormationPresentation {
  constructor(duration = 4.8) {
    this.duration = duration;
    this.elapsed = 0;
    this.last = null;
  }
  get done() { return this.elapsed >= this.duration; }
  interrupt() { this.last = null; }
  tick({ now, visible }) {
    if (this.done) return this.elapsed;
    if (!visible || !Number.isFinite(now)) { this.interrupt(); return this.elapsed; }
    const delta = this.last === null ? 0 : now - this.last;
    if (delta > 0 && delta <= 250) this.elapsed = Math.min(this.duration, this.elapsed + delta / 1000);
    this.last = now;
    return this.elapsed;
  }
}
