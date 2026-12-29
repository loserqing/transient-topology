import { TopologyExposure } from '../topology-exposure.js';
import './c.css';
import { ExhibitionSession } from '../runtime/exhibition-session.js';
import { connectScreen, api } from '../exhibition/client.js';
import { createSoundPublisher } from '../audio/channel.js';
import { WorldSoundPolicy } from '../audio/world-policy.js';
import { RenderRecovery } from './render-recovery.js';
import { ExhibitionLookController } from '../exhibition-look.js';
import { World } from '../world.js';

const status = document.getElementById('screen-status');
const title = document.getElementById('status-title');
const description = document.getElementById('status-description');
const note = document.getElementById('status-note');
let session, connection, canvases, latestState, disposed = false, canvasReady = false;
let connectionError = '', runtimeError = '', fatalError = '';
let errorFrameIds = new Set();
let previouslyDrawn = false;
const recovery = new RenderRecovery(performance.now());
let rebuilding = false, renderEpoch = 0;
const soundPublisher = createSoundPublisher('c');
const sound = new WorldSoundPolicy(soundPublisher);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const look = new ExhibitionLookController();
const exposure = new TopologyExposure();
let exposureFrame = null;
function updateLook() {
  const blocked = !canvasReady || !session?.initialized || !session?._synchronized || !connection?.isLeader
    || Boolean(connectionError || fatalError);
  const current = look.update(session?.world, { frames: session?.frames, visible: !document.hidden,
    paused: Boolean(latestState?.worldPaused), reducedMotion: reducedMotion.matches,
    blocked, ambientBlocked: Boolean(exposure.active) });
  exposureFrame = session ? exposure.update(session.world, session.frames, {
    blocked: blocked || document.hidden || latestState?.worldPaused || reducedMotion.matches || current.active
      || Boolean(runtimeError || session.pending || latestState?.pendingAdmission || session.preparingRunner)
      || session.world.active.some(item => item.phase !== 'active' || !session.frames.has(item.id)),
  }) : null;
}
function syncSound() {
  sound.update({ state: latestState, world: session?.world, clientId: connection?.clientId,
    eligible: !disposed && !document.hidden && connection?.isLeader && !connectionError && !fatalError
      && canvasReady && session?.initialized && session?._synchronized && !latestState?.worldPaused });
}
function showStatus() {
  const occupied = Boolean(session?.world.active.some(item => session.frames.has(item.id)));
  let heading = '正在准备画布', detail = '正在载入绘制程序与展览状态。', label = '空场';
  const error = fatalError || runtimeError || connectionError;
  if (fatalError) { heading = '正在恢复画布'; detail = '已有结构保留，绘制程序正在自动重连。'; label = '自动恢复'; }
  else if (connectionError) { heading = occupied ? '正在重新连接展览服务' : '正在重新连接'; detail = '画布正在等待最新展览状态。'; label = '连接恢复后继续'; }
  else if (runtimeError) { heading = '本次构形未能运行'; detail = '正在等待下一次有效生成。'; label = '既有作品继续运行'; }
  else if (!canvasReady || !session?.initialized) { /* Keep a visible loading state. */ }
  else if (session.world.active.length && !occupied) { heading = '正在载入已有结构'; detail = '正在恢复上次保存的画布。'; label = '恢复中'; }
  else if (!connection.isLeader) { heading = occupied ? '同步生成画布' : '画布已就绪 · 同步中'; detail = '同步另一生成窗口。'; label = '同步画布'; }
  else if (latestState?.worldPaused) { heading = '生成已暂停'; detail = '等待总控恢复。'; label = '静止空场'; }
  else if (session.preparingRunner || latestState?.pendingAdmission) { heading = '作品正在进入画布'; detail = '正在校验并载入本轮生成结构。'; label = '接入中'; }
  else if (latestState?.job) { heading = '正在形成新的结构'; detail = '观察与议论正在继续。'; label = '等待本轮生成'; }
  else if (latestState?.running) { heading = '等待一张面孔'; detail = '作品将在观察与议论后进入这里。'; }
  else { heading = '画布已就绪'; detail = '等待总控开启。'; }
  status.dataset.compact = String(occupied && !fatalError);
  status.dataset.hidden = String(occupied && !error && connection?.isLeader && !latestState?.worldPaused);
  status.dataset.error = String(Boolean(error));
  title.textContent = heading; description.textContent = detail;
  note.textContent = label === '空场' ? '空场 · 待机时钟' : label;
}

connection = connectScreen('c', {
  snapshotCursor: () => session?.snapshotCursor(),
  onState(state) {
    if (latestState && latestState.worldEpoch !== state.worldEpoch) { runtimeError = ''; errorFrameIds.clear(); }
    latestState = state; connectionError = '';
    if (session) session.updateState(state);
    syncSound();
    canvases?.setFrameRate(state.config?.canvasFps ?? 30); showStatus();
  },
  onEvent(event) {
    if (['world.reset', 'world.cleared'].includes(event.type)) { sound.interrupt(); session?.reset(event.payload?.worldEpoch); }
  },
  onConnection(connected, error) {
    if (!connected) { session?.requireResync(); connectionError = error?.message || '展览服务断开连接'; }
    else connectionError = '';
    syncSound();
    showStatus();
  },
});
session = new ExhibitionSession({ clientId: connection.clientId, isLeader: () => connection.isLeader, api,
  worldFactory: snapshot => new World(snapshot, { motionProfile: 'scored' }),
  onError(error) { runtimeError = error.message; errorFrameIds = new Set(session?.frames.keys()); console.error('暂态拓扑 · 生成：', error); showStatus(); } });
function failRenderer(error) {
  if (disposed) return;
  fatalError = error?.message || '绘制程序中断'; canvasReady = false;
  recovery.fail(performance.now(), { forced: true }); sound.interrupt();
  console.error('暂态拓扑 · 生成绘制失败：', error); showStatus(); reportStats();
}
// Keep the loading message visible while the larger drawing library loads.
async function rebuildRenderer(initial = false) {
  if (disposed || rebuilding) return;
  rebuilding = true; const epoch = ++renderEpoch;
  if (initial) recovery.start(performance.now()); else recovery.restarted(performance.now());
  canvasReady = false; sound.interrupt();
  const old = canvases; canvases = null;
  try {
    await old?.dispose();
    const { createCanvases } = await import('../renderer.js');
    if (disposed || epoch !== renderEpoch) return;
    canvases = createCanvases({ host: document.getElementById('world-canvas'),
    exhibition: true, observeMotion: true, frameRate: latestState?.config?.canvasFps ?? 30, maxPixels: 2_600_000,
    read: () => ({ ...look.state, exposure: exposureFrame, world: session.world, frames: session.frames, exhibition: true, paused:latestState?.worldPaused,
      reducedMotion: reducedMotion.matches, ambientMotion: !reducedMotion.matches && !latestState?.worldPaused }),
    tick(dt) { if (disposed || epoch !== renderEpoch) return; if (!document.hidden) session.tick(dt); updateLook(); syncSound(); reportStats(); },
    onReady() { if (disposed || epoch !== renderEpoch) return; canvasReady = true; showStatus(); },
    onError(error) { if (epoch === renderEpoch) failRenderer(error); },
    onDrawn: (ids, visual) => {
      if (disposed || epoch !== renderEpoch || document.hidden) return;
      recovery.frame(performance.now());
      if (fatalError && !recovery.pending) { fatalError = ''; canvasReady = true; showStatus(); }
      const occupied = ids.length > 0;
      if (occupied !== previouslyDrawn) { previouslyDrawn = occupied; showStatus(); }
      if (runtimeError && ids.some(id => !errorFrameIds.has(id) && !session.runners.get(id)?.failed)) {
        runtimeError = ''; errorFrameIds.clear(); showStatus();
      }
      sound.drawn(ids, session.pending, visual);
      session.markDrawn(ids);
    },
    });
  } catch (error) { failRenderer(error); }
  finally { rebuilding = false; }
}
void rebuildRenderer(true);
const recoveryTimer = setInterval(() => {
  if (disposed || rebuilding) return;
  if (recovery.due(performance.now(), { visible: !document.hidden, paused: latestState?.worldPaused })) {
    if (!fatalError) failRenderer(new Error('画布超过12秒没有完成绘制'));
    void rebuildRenderer();
  }
  reportStats();
}, 1000);
function reportStats() {
  const runners = [...new Set([...session.runners.values(), session.preparingRunner].filter(runner => runner && !runner.disposed))];
  connection.setStats({ ...canvases?.getStats(), canvasReady, instances: session.world.active.length,
    workers: runners.filter(runner => !runner.failed).length, runtimes: runners.length,
    initializing: runners.filter(runner => !runner.initialized && !runner.failed).length,
    healthy: runners.filter(runner => runner.initialized && !runner.failed).length,
    failed: runners.filter(runner => runner.failed).length, worldTime: session.world.time,
    frames: session.frames.size, rendererRestarts: recovery.restarts,
    frameAgeMs: Math.round(performance.now() - recovery.lastFrame),
    transport: connection.transport, lastError: fatalError || runtimeError || connectionError || null });
}
function visibilityChanged() { recovery.lastFrame = performance.now(); updateLook(); syncSound(); reportStats(); }
function motionPreferenceChanged() { updateLook(); }
document.addEventListener('visibilitychange', visibilityChanged);
reducedMotion.addEventListener('change', motionPreferenceChanged);
showStatus();
connection.ready.then(() => {
  if (disposed) return;
  if (connection.state || latestState) session.updateState(connection.state || latestState);
  showStatus();
}).catch(error => { connectionError = error.message; showStatus(); });
const cleanup = () => { if (disposed) return; disposed = true; renderEpoch++; clearInterval(recoveryTimer); sound.interrupt(); soundPublisher.close(); document.removeEventListener('visibilitychange', visibilityChanged); reducedMotion.removeEventListener('change', motionPreferenceChanged); connection.close(); session.dispose(); look.reset(); void canvases?.dispose().catch(() => {}); };
window.addEventListener('pagehide', cleanup, { once: true });
if (import.meta.hot) import.meta.hot.dispose(cleanup);
if (import.meta.env.DEV) window.__C_SCREEN__ = { session, look, connection,
  get canvases() { return canvases; }, get state() { return latestState; },
  get errors() { return { connectionError, runtimeError, fatalError }; } };
