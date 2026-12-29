import test from 'node:test';
import assert from 'node:assert/strict';
import { connectScreen } from '../src/exhibition/client.js';

const flush = async () => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
function target() {
  const listeners = new Map();
  return { hidden: false,
    addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
    emit(name) { for (const fn of listeners.get(name) || []) fn(); },
  };
}
function harness(screen = 'c', { owner = 'test-client', requestHook } = {}) {
  let now = 0, serial = 0, currentOwner = owner;
  const scheduled = new Map(), calls = [], states = [], notifications = [], delivered = [], streams = [];
  const document = target(), window = target(), beacons = [];
  const server = { messages: [], lastAdmission: null, error: null };
  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = new Map(); streams.push(this); }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() { this.closed = true; }
    open() { this.onopen?.(); }
    emit(name, value) { this.listeners.get(name)?.({ data: JSON.stringify(value) }); }
  }
  const platform = { clientId: 'test-client', document, window, navigator: { sendBeacon: (...args) => beacons.push(args) },
    EventSource: FakeEventSource, now: () => now,
    setTimeout(fn, delay) { const id = ++serial; scheduled.set(id, { at: now + delay, fn }); return id; },
    clearTimeout(id) { scheduled.delete(id); },
    async request(path, body, options) {
      const call = { path, body, options }; calls.push(call);
      if (requestHook) { const answer = requestHook(call); if (answer !== undefined) return answer; }
      if (path.endsWith('/heartbeat')) return { clientId: currentOwner, leader: currentOwner === 'test-client' };
      return { ...structuredClone(server), serverTime: now, screens: { [screen]: { clientId: currentOwner, online: true } } };
    },
  };
  const connection = connectScreen(screen, { onState: state => states.push(state), onConnection: (...values) => notifications.push(values), onEvent: event => delivered.push(event) }, platform);
  async function advance(ms = 0) {
    const end = now + ms;
    for (;;) {
      const next = [...scheduled.entries()].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; scheduled.delete(next[0]); next[1].fn(); await flush();
    }
    now = end; await flush();
  }
  return { connection, document, window, server, scheduled, calls, states, notifications, delivered, streams, beacons, advance,
    setOwner: value => { currentOwner = value; } };
}

test('default timer wrappers preserve the browser global receiver', async () => {
  const originalSetTimeout = globalThis.setTimeout, originalClearTimeout = globalThis.clearTimeout;
  const scheduled = new Map();
  let serial = 0, connection;
  globalThis.setTimeout = function (callback, delay) {
    assert.equal(this, globalThis, 'native window.setTimeout requires its global receiver');
    const id = ++serial; scheduled.set(id, { callback, delay }); return id;
  };
  globalThis.clearTimeout = function (id) {
    assert.equal(this, globalThis, 'native window.clearTimeout requires its global receiver');
    scheduled.delete(id);
  };
  try {
    connection = connectScreen('c', {}, { clientId: 'timer-test', document: target(), window: target(),
      navigator: {}, EventSource: undefined,
      request: async path => path.endsWith('/heartbeat')
        ? { clientId: 'timer-test', leader: true }
        : { serverTime: 1, screens: { c: { clientId: 'timer-test' } }, messages: [] },
    });
    const initial = [...scheduled.entries()][0];
    scheduled.delete(initial[0]); initial[1].callback(); await flush();
    assert.equal(connection.isLeader, true);
    assert.equal(scheduled.size, 1, 'the completed cycle scheduled one future timer');
    connection.close();
    assert.equal(scheduled.size, 0, 'close clears the scheduled timer with the correct receiver');
  } finally {
    connection?.close();
    globalThis.setTimeout = originalSetTimeout; globalThis.clearTimeout = originalClearTimeout;
  }
});

test('C and admin start from a full state without allocating permanent event connections', async t => {
  for (const screen of ['c', 'admin']) {
    const h = harness(screen); t.after(() => h.connection.close());
    await h.advance(); await h.connection.ready;
    assert.equal(h.connection.isLeader, true);
    assert.equal(h.connection.transport, 'polling');
    assert.equal(h.streams.length, 0);
    await h.advance(6100);
    assert.equal(h.calls.filter(call => call.path.endsWith('/heartbeat')).length, 3);
    assert.ok(h.calls.filter(call => call.path.startsWith('/api/state?')).length >= 6);
  }
});

test('only visible A/B owners open events, and standby takeover refreshes owner state', async t => {
  const h = harness('b', { owner: 'older-window' }); t.after(() => h.connection.close());
  await h.advance();
  assert.equal(h.connection.isLeader, false); assert.equal(h.streams.length, 0);
  h.setOwner('test-client'); h.document.emit('visibilitychange'); await h.advance();
  assert.equal(h.connection.isLeader, true); assert.equal(h.streams.length, 1);
  h.streams[0].open();
  h.document.hidden = true; h.document.emit('visibilitychange'); await h.advance();
  assert.equal(h.streams[0].closed, true);
  assert.equal(h.calls.filter(call => call.path.endsWith('/heartbeat')).at(-1).body.visible, false);
  h.setOwner('new-visible-window'); await h.advance(3100);
  assert.equal(h.connection.isLeader, false);
  assert.equal(h.states.at(-1).screens.b.clientId, 'new-visible-window');
});

test('a stalled heartbeat never overlaps another heartbeat and refresh requests coalesce', async t => {
  let releaseHeartbeat, releaseRead;
  const h = harness('c', { requestHook(call) {
    if (call.path.endsWith('/heartbeat')) return new Promise(resolve => { releaseHeartbeat = resolve; });
    if (call.path.startsWith('/api/state?')) return new Promise(resolve => { releaseRead = resolve; });
  } }); t.after(() => h.connection.close());
  await h.advance(15000);
  assert.equal(h.calls.filter(call => call.path.endsWith('/heartbeat')).length, 1);
  const a = h.connection.refresh(), b = h.connection.refresh();
  assert.equal(a, b);
  assert.equal(h.calls.filter(call => call.path.startsWith('/api/state?')).length, 1);
  releaseHeartbeat({ clientId: 'test-client', leader: true }); await flush();
  releaseRead({ serverTime: 15000, screens: { c: { clientId: 'test-client' } }, messages: [] });
  await flush();
  assert.equal(h.connection.isLeader, true);
});

test('closing cancels pending I/O, resolves initial readiness, and ignores late state', async () => {
  let pending;
  const h = harness('c', { requestHook(call) { pending = call; return new Promise(() => {}); } });
  await h.advance(); h.connection.close();
  assert.equal(pending.options.signal.aborted, true);
  assert.equal(await h.connection.ready, null);
  assert.equal(h.scheduled.size, 0);
  assert.equal(h.beacons.length, 1);
  assert.equal(h.states.length, 0);
});

test('initial connection failure retries and ready waits for an actual successful state', async t => {
  let attempts = 0;
  const h = harness('c', { requestHook(call) {
    if (call.path.endsWith('/heartbeat') && attempts++ === 0) return Promise.reject(new Error('offline'));
  } }); t.after(() => h.connection.close());
  let resolved = false; h.connection.ready.then(() => { resolved = true; });
  await h.advance(); assert.equal(resolved, false); assert.equal(h.notifications.at(-1)[0], false);
  await h.advance(1100);
  assert.equal(resolved, true); assert.equal(h.connection.isLeader, true); assert.equal(h.notifications.at(-1)[0], true);
});

test('polling still delivers deduplicated chat and admission events to the control screen', async t => {
  const h = harness('admin'); t.after(() => h.connection.close());
  h.server.messages = [{ id: 'm1', at: 1, role: 'generate', text: '结构已经形成。' }];
  h.server.lastAdmission = { token: 'token-1', artifactId: 'work-000001', worldId: 'w001' };
  await h.advance(4100);
  assert.equal(h.delivered.filter(event => event.type === 'message').length, 1);
  assert.equal(h.delivered.filter(event => event.type === 'admitted').length, 1);
});

test('a never-opened event connection is closed and state polling continues', async t => {
  const h = harness('a'); t.after(() => h.connection.close());
  await h.advance(); assert.equal(h.streams.length, 1);
  await h.advance(6500);
  assert.equal(h.streams[0].closed, true);
  assert.equal(h.connection.transport, 'polling');
  assert.ok(h.states.length >= 6);
});

test('a same-millisecond late poll cannot clear a newer SSE capture token or replay old messages',async t=>{
  let hold=false,releaseRead;
  const h=harness('b',{requestHook(call){if(hold&&call.path.startsWith('/api/state?'))return new Promise(resolve=>{releaseRead=resolve;});}});
  t.after(()=>h.connection.close());
  Object.assign(h.server,{worldEpoch:4,stateRevision:10,pendingCapture:null});
  await h.advance();h.streams[0].open();
  const initial=h.connection.state;hold=true;const poll=h.connection.refresh();await flush();
  const newer={...initial,serverTime:100,stateRevision:12,pendingCapture:{token:'current-capture'},messages:[]};
  h.streams[0].emit('state',newer);assert.equal(h.connection.state.pendingCapture.token,'current-capture');
  const delivered=h.states.length;
  releaseRead({...initial,serverTime:100,stateRevision:11,pendingCapture:null,messages:[{id:'stale',at:100,text:'旧消息'}]});
  await poll;
  assert.equal(h.connection.state.pendingCapture.token,'current-capture');assert.equal(h.states.length,delivered);
  assert.equal(h.delivered.some(event=>event.payload.id==='stale'),false);
});

test('a new exhibition accepts reset revisions and earlier time, then rejects late state from its predecessor',async t=>{
  const h=harness('b');t.after(()=>h.connection.close());
  Object.assign(h.server,{worldEpoch:4,stateRevision:900});await h.advance();
  const initial=h.connection.state,stream=h.streams[0];
  stream.emit('state',{...initial,serverTime:10000,stateRevision:901});
  stream.emit('state',{...initial,serverTime:100,worldEpoch:5,stateRevision:1,pendingPreview:{token:'new-exhibition'}});
  assert.equal(h.connection.state.worldEpoch,5);assert.equal(h.connection.state.stateRevision,1);
  stream.emit('state',{...initial,serverTime:20000,stateRevision:999,pendingPreview:null});
  assert.equal(h.connection.state.pendingPreview.token,'new-exhibition');assert.equal(h.connection.state.worldEpoch,5);
});

test('same-exhibition revisions remain authoritative after a backwards clock adjustment and ignore duplicates',async t=>{
  const h=harness('b');t.after(()=>h.connection.close());
  Object.assign(h.server,{worldEpoch:2,stateRevision:20});await h.advance();
  const initial=h.connection.state,stream=h.streams[0];
  stream.emit('state',{...initial,serverTime:10000,stateRevision:21,pendingPreview:null});
  stream.emit('state',{...initial,serverTime:100,stateRevision:22,pendingPreview:{token:'current-preview'}});
  const count=h.states.length;
  assert.equal(h.connection.state.pendingPreview.token,'current-preview');
  stream.emit('state',{...initial,serverTime:100000,stateRevision:21,pendingPreview:null});
  stream.emit('state',{...h.connection.state});
  assert.equal(h.states.length,count);assert.equal(h.connection.state.stateRevision,22);
});

test('legacy state without revisions keeps timestamp ordering, including mixed-version updates',async t=>{
  const h=harness('b');t.after(()=>h.connection.close());await h.advance();
  const initial=h.connection.state,stream=h.streams[0];
  stream.emit('state',{...initial,serverTime:100,pendingCapture:{token:'legacy-current'}});
  stream.emit('state',{...initial,serverTime:90,pendingCapture:null});
  assert.equal(h.connection.state.pendingCapture.token,'legacy-current');
  stream.emit('state',{...initial,worldEpoch:7,stateRevision:1,serverTime:101,pendingCapture:{token:'upgraded'}});
  stream.emit('state',{...initial,serverTime:99,pendingCapture:null});
  assert.equal(h.connection.state.pendingCapture.token,'upgraded');
});
