import { TopologySynth } from './synth.js';
import { PERMIT_INTERVAL_MS, SOUND_CHANNEL, SOUND_LOCK, validSoundPacket, SILENT_SCENE as SILENCE } from './channel.js';

/** One operator gesture, one output across all three screens and admin copies. */
export class SoundConductor {
  constructor({ synth, locks = globalThis.navigator?.locks, BroadcastChannel = globalThis.BroadcastChannel,
    now = () => Date.now(), onChange = () => {}, onWakeup = () => {},
    setInterval = (fn, delay) => globalThis.setInterval(fn, delay),
    clearInterval = id => globalThis.clearInterval(id) } = {}) {
    this.now = now; this.onChange = onChange; this.onWakeup = onWakeup; this.locks = locks;
    this.synth = synth || new TopologySynth({ onStatus: () => this.notify() });
    this.channel = BroadcastChannel ? new BroadcastChannel(SOUND_CHANNEL) : null;
    if (this.channel) this.channel.onmessage = event => this.receive(event.data);
    this.clearInterval = clearInterval;
    this.state = null; this.stateAt = -Infinity; this.sceneAt = -Infinity;
    this.enabled = false; this.owned = false; this.connected = false; this.disposed = false;
    this.notice = ''; this.seen = new Set(); this.counts = {}; this.recent = [];
    this.lastPermit = -Infinity; this.wakeAt = -Infinity; this.generation = 0;
    this.timer = setInterval(() => this.watchdog(), 500);
  }

  get active() { return this.enabled && this.owned && this.connected && !this.disposed
    && this.now() - this.stateAt < 6500 && this.state && !this.state.worldPaused; }
  get status() { return { enabled: this.enabled, owned: this.owned, active: Boolean(this.active),
    notice: this.notice, synth: this.synth.status, counts: { ...this.counts }, recent: [...this.recent] }; }
  notify() { if (!this.disposed) this.onChange(this.status); }

  updateState(state) {
    if (this.state && this.state.worldEpoch !== state.worldEpoch) {
      this.seen.clear(); this.lastPermit = -Infinity; this.sceneAt = -Infinity;
      // A reset drops every pending tail, even when the system stays running.
      this.synth.setActive(false); this.synth.setScene(SILENCE);
    }
    this.state = state; this.stateAt = this.now(); this.connected = true;
    this.watchdog();
  }
  connection(ok) { this.connected = ok; this.watchdog(); }

  async enable() {
    if (this.disposed || this.enabling) return false;
    if (!this.locks || !this.channel) { this.notice = '当前浏览器无法建立声音输出，请使用 Chrome。'; this.notify(); return false; }
    this.enabling = true; this.notice = ''; const generation = ++this.generation;
    // Called synchronously from the button, before awaiting Web Locks.
    const unlocked = this.synth.unlock();
    let acquired;
    const acquisition = this.owned ? Promise.resolve(true) : new Promise(resolve => {
      acquired = resolve;
      this.locks.request(SOUND_LOCK, { ifAvailable: true }, async lock => {
        if (!lock || generation !== this.generation || this.disposed) { acquired(false); return; }
        this.owned = true;
        await new Promise(release => { this.releaseLock = release; acquired(true); });
      }).catch(() => acquired(false));
    });
    try {
      const [owner, ready] = await Promise.all([acquisition, unlocked]);
      if (generation !== this.generation || this.disposed) return false;
      if (!owner) this.notice = '声音已由另一个总控页输出。';
      else if (ready === false || this.synth.status?.state !== 'running') this.notice = this.synth.status?.error || '声音尚未启动，请再点一次启用声音。';
      else this.enabled = true;
      if (!this.enabled) this.release();
      this.watchdog(); return this.enabled;
    } catch (error) {
      this.notice = `声音未能启动：${error.message}`; this.release(); this.notify(); return false;
    } finally { this.enabling = false; }
  }

  release() { this.owned = false; this.releaseLock?.(); this.releaseLock = null; }
  previewPlate() { return Boolean(this.active && this.synth.previewPlate?.()); }
  setPlateSplit(value) { return Boolean(this.active && this.synth.setPlateSplit?.(value)); }
  preview() { return Boolean(this.active && this.synth.preview?.()); }
  mute() {
    this.generation++; this.enabled = false; this.notice = ''; this.sceneAt = -Infinity;
    this.synth.setActive(false); this.synth.setScene(SILENCE); this.release(); this.notify();
  }
  watchdog() {
    this.synth.setActive(Boolean(this.active));
    for (const source of ['c']) {
      const screen = this.state?.screens?.[source];
      if (!screen?.online || screen.visible === false) this.synth.cancelSource?.(source);
    }
    const c = this.state?.screens?.c;
    if (!this.active || this.now() - this.sceneAt > 2200 || !c?.online || c.visible === false) this.synth.setScene(SILENCE);
    this.notify();
  }
  receive(packet) {
    // Visible screens keep the background operator page synchronized without
    // relying on Chrome's throttled background timers. This never queues audio.
    if (this.enabled && this.now() - this.stateAt >= 1500 && this.now() - this.wakeAt >= 1000
      && packet?.version === 1 && packet.source === 'c') {
      this.wakeAt = this.now(); this.onWakeup();
    }
    if (!validSoundPacket(packet, this.state, this.now())) return false;
    if (packet.type === 'scene') {
      if (!this.active) return false;
      this.sceneAt = this.now(); this.synth.setScene(packet.payload); return true;
    }
    const key = `${packet.epoch}:${packet.source}:${packet.payload.id}`;
    if (this.seen.has(key)) return false;
    // Muted events are consumed, never queued for a later enable/resume.
    this.seen.add(key);
    while (this.seen.size > 512) this.seen.delete(this.seen.values().next().value);
    if (!this.active) return false;
    if (packet.payload.kind === 'permit') {
      if (this.now() - this.lastPermit < PERMIT_INTERVAL_MS) return false;
      this.lastPermit = this.now();
    }
    const played = this.synth.cue({ ...packet.payload, source: packet.source, id: key });
    if (played === false) return false;
    this.counts[packet.payload.kind] = (this.counts[packet.payload.kind] || 0) + 1;
    this.recent.push({ kind: packet.payload.kind, id: packet.payload.id, at: this.now() });
    if (this.recent.length > 24) this.recent.shift();
    this.notify(); return true;
  }
  dispose() {
    if (this.disposed) return;
    this.mute(); this.disposed = true; this.clearInterval(this.timer); this.channel?.close(); this.synth.dispose();
  }
}
