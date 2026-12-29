/** Local API calls have a finite deadline and can be canceled when a screen leaves. */
export async function api(path, body, { signal, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('展览服务响应超时')), timeoutMs);
  try {
    const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, cache: 'no-store' });
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`展览服务未返回有效数据（HTTP ${response.status}）`); }
    if (!response.ok) { const error = new Error(result.error || `服务返回 ${response.status}`); error.status = response.status; throw error; }
    return result;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', forwardAbort); }
}

function newClientId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const values = new Uint32Array(4);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(values);
  else for (let i = 0; i < values.length; i++) values[i] = Math.random() * 0x100000000;
  return `screen-${Date.now().toString(36)}-${[...values].map(n => n.toString(16)).join('-')}`;
}

/** A/B leaders use live events. C, admin and duplicate windows use bounded polling.
 * This keeps permanent HTTP/1 connections below the browser's per-origin limit.
 * The third argument only supplies platform dependencies for offline tests. */
export function connectScreen(screen, { onState = () => {}, onEvent = () => {}, onConnection = () => {}, snapshotCursor = () => null } = {}, platform = {}) {
  const env = { request: api, now: () => Date.now(),
    setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimeout: handle => globalThis.clearTimeout(handle),
    window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    EventSource: globalThis.EventSource, ...platform };
  const clientId = platform.clientId || newClientId();
  let state = null, stats = {}, closed = false, events = null, eventOpen = false, eventStarted = 0;
  let ownerId = null, registered = false, lastHeartbeat = -Infinity, lastStateAt = -Infinity;
  let eventRetryAt = 0, timer = null, cycling = null, refreshing = null, urgent = false, notified = null;
  let readyResolved = false, resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const requests = new Set(), seenEvents = new Set();
  const visible = () => env.document?.hidden !== true;
  const isLeader = () => !closed && registered && ownerId === clientId && state?.screens?.[screen]?.clientId === clientId;
  const notify = (ok, error) => {
    if (closed || (notified === ok && !error)) return;
    notified = ok; onConnection(ok, error);
  };
  const emit = event => {
    const key = event.type === 'message' ? `message:${event.payload.id}:${event.payload.at}`
      : event.type === 'admitted' ? `admitted:${event.payload.artifactId}:${event.payload.worldId}`
        : `${event.type}:${event.id}:${event.at}`;
    if (seenEvents.has(key)) return;
    seenEvents.add(key);
    while (seenEvents.size > 256) seenEvents.delete(seenEvents.values().next().value);
    onEvent(event);
  };
  function receive(value) {
    if (closed) return state;
    if (!value || typeof value !== 'object' || !value.screens) throw new Error('展览状态不完整');
    // Polling and SSE can be produced in the same millisecond and arrive in
    // either order. Sequence within an exhibition, and let a newer exhibition
    // restart the sequence even if the host clock moved backwards.
    const epochsKnown = Number.isSafeInteger(state?.worldEpoch) && Number.isSafeInteger(value.worldEpoch);
    if (epochsKnown && value.worldEpoch < state.worldEpoch) return state;
    const newerEpoch = epochsKnown && value.worldEpoch > state.worldEpoch;
    if (!newerEpoch) {
      const revisionsKnown = epochsKnown && Number.isSafeInteger(state.stateRevision) && Number.isSafeInteger(value.stateRevision);
      if (revisionsKnown ? value.stateRevision <= state.stateRevision : state?.serverTime > value.serverTime) return state;
    }
    const previousError = state?.error;
    state = value; ownerId = value.screens[screen]?.clientId || null; lastStateAt = env.now();
    onState(value);
    for (const message of value.messages || []) emit({ id: message.id, type: 'message', payload: message, at: message.at });
    if (value.lastAdmission) emit({ id: value.lastAdmission.token, type: 'admitted', payload: value.lastAdmission, at: value.serverTime });
    if (value.error && value.error !== previousError) emit({ id: `failure-${value.serverTime}`, type: 'round-failed', payload: { error: value.error }, at: value.serverTime });
    if (!readyResolved) { readyResolved = true; resolveReady(value); }
    return value;
  }
  async function request(path, body) {
    const controller = new AbortController(); requests.add(controller);
    try { return await env.request(path, body, { signal: controller.signal, timeoutMs: 5000 }); }
    finally { requests.delete(controller); }
  }
  function stopEvents() { events?.close(); events = null; eventOpen = false; }
  function configureEvents() {
    const wanted = ['a', 'b'].includes(screen) && isLeader() && visible() && env.EventSource;
    if (!wanted) { stopEvents(); return; }
    if (events && !eventOpen && env.now() - eventStarted > 5000) { stopEvents(); eventRetryAt = env.now() + 10000; }
    if (events || env.now() < eventRetryAt) return;
    const stream = new env.EventSource(`/api/events?view=${encodeURIComponent(screen)}&screen=${encodeURIComponent(screen)}&clientId=${encodeURIComponent(clientId)}`);
    events = stream; eventStarted = env.now();
    stream.addEventListener('state', event => {
      if (closed || events !== stream) return;
      try { receive(JSON.parse(event.data)); configureEvents(); notify(true); }
      catch (error) { notify(false, error); }
    });
    stream.addEventListener('event', event => {
      if (closed || events !== stream) return;
      try { emit(JSON.parse(event.data)); } catch (error) { console.error('事件未能处理', error); }
    });
    stream.onopen = () => { if (events === stream && !closed) { eventOpen = true; notify(true); } };
    stream.onerror = () => {
      if (events !== stream || closed) return;
      stopEvents(); eventRetryAt = env.now() + 6000;
      // Read state while the event stream recovers; do not hold another socket.
      notify(false, new Error('实时连接暂时中断，正在重新同步')); schedule(0);
    };
  }
  function schedule(delay) {
    if (closed) return;
    if (timer !== null) env.clearTimeout(timer);
    timer = env.setTimeout(() => { timer = null; void cycle(); }, delay);
  }
  async function cycle() {
    if (closed) return;
    if (cycling) return cycling;
    const force = urgent; urgent = false;
    cycling = (async () => {
      try {
        let ownerChanged = false;
        if (force || !registered || env.now() - lastHeartbeat >= 3000) {
          const reply = await request('/api/screens/heartbeat', { screen, clientId, visible: visible(), stats });
          if (closed) return;
          ownerChanged = ownerId !== reply.clientId;
          ownerId = reply.clientId; registered = true; lastHeartbeat = env.now();
        }
        configureEvents();
        if (force || ownerChanged || !state || !eventOpen || env.now() - lastStateAt >= 10000) await connection.refresh();
        if (closed) return;
        configureEvents(); notify(true);
      } catch (error) {
        if (!closed && !urgent) { registered = false; stopEvents(); notify(false, error); }
      }
    })();
    try { await cycling; }
    finally { cycling = null; schedule(urgent ? 0 : visible() ? 1000 : 3000); }
  }
  function visibilityChanged() {
    urgent = true;
    if (!visible()) stopEvents();
    // Cancel a stale read before reporting the new visibility. There is still
    // only one control cycle; a pending heartbeat is never overlapped.
    for (const controller of requests) controller.abort();
    schedule(0);
  }
  const connection = {
    clientId, ready, get state() { return state; }, get isLeader() { return isLeader(); },
    get transport() { return events && eventOpen ? 'events' : 'polling'; },
    setStats(value) { stats = { ...value }; },
    refresh() {
      if (closed) return Promise.resolve(state);
      if (refreshing) return refreshing;
      const params = new URLSearchParams({view: screen});
      const cursor = screen === 'c' && snapshotCursor();
      if (cursor) {
        params.set('epoch', cursor.epoch);
        params.set('revision', cursor.revision);
      }
      refreshing = request('/api/state?' + params).then(receive).finally(() => { refreshing = null; });
      return refreshing;
    },
    close() {
      if (closed) return;
      closed = true; if (timer !== null) env.clearTimeout(timer); stopEvents();
      for (const controller of requests) controller.abort();
      env.window?.removeEventListener('pagehide', leave);
      env.document?.removeEventListener('visibilitychange', visibilityChanged);
      env.navigator?.sendBeacon?.('/api/screens/leave', new Blob([JSON.stringify({ screen, clientId })], { type: 'application/json' }));
      if (!readyResolved) { readyResolved = true; resolveReady(null); }
    },
  };
  const leave = () => connection.close();
  env.window?.addEventListener('pagehide', leave);
  env.document?.addEventListener('visibilitychange', visibilityChanged);
  // Defer callbacks until the caller can retain its connection reference.
  schedule(0);
  return connection;
}
