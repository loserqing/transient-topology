import test from 'node:test';
import assert from 'node:assert/strict';
import { Ollama } from '../server/ollama.js';

const input = (model = 'chat-4b', extra = {}) => ({ model, system: '测试系统', prompt: '测试输入', ...extra });
const row = value => JSON.stringify(value);
const complete = (extra = {}) => ({ done: true, done_reason: 'stop', eval_count: 10,
  load_duration: 2e9, prompt_eval_duration: 1e9, eval_duration: 4e9,
  total_duration: 7e9, prompt_eval_count: 120, ...extra });
const released = () => Response.json({ done: true, done_reason: 'unload' });
const answer = (text = '结果') => new Response(`${row({ message: { content: text }, done: false })}\n${row(complete())}\n`);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
function capture(handler) {
  const calls = [];
  const llm = new Ollama({ baseUrl: 'http://ollama-test.invalid', fetch: async (url, options) => {
    const call = { path: new URL(url).pathname, body: options.body ? JSON.parse(options.body) : undefined, signal: options.signal };
    calls.push(call); return handler(call, calls.length);
  } });
  return { llm, calls };
}

test('nearby same-model calls reuse a single resident runner with the measured inference budgets', async () => {
  const { llm, calls } = capture(() => answer());
  const schema = { type: 'object' };
  await llm.chat(input('chat-4b', { schema, tokens: 900 }));
  await llm.chat(input('chat-4b', { compute: 'structure' }));
  assert.deepEqual(calls.map(c => c.path), ['/api/chat', '/api/chat']);
  assert.equal(calls[0].body.keep_alive, '60s');
  assert.equal(calls[0].body.think, false);
  assert.equal(calls[0].body.stream, true);
  assert.deepEqual(calls[0].body.format, schema);
  assert.equal(calls[0].body.options.num_predict, 900, 'the token ceiling is not silently reduced');
  assert.equal(calls[0].body.options.num_ctx, 4096);
  assert.equal(calls[0].body.options.num_batch, 64);
  assert.equal(calls[0].body.options.num_thread, 2);
  assert.equal(calls[0].body.options.num_gpu, undefined);
  assert.equal(calls[1].body.options.num_gpu, undefined);
  assert.equal(calls[1].body.options.num_thread, 2, 'role changes retain the same model placement and thread profile');
  assert.equal(llm.ownedModel, 'chat-4b');
  assert.equal(llm.calls, 2);
  assert.equal(llm.active, null);
});

test('switching from chat to structure waits for the previous model to acknowledge unloading', async () => {
  const gate = deferred();
  const { llm, calls } = capture(call => call.path === '/api/generate' ? gate.promise : answer());
  await llm.chat(input());
  const switched = llm.chat(input('structure-9b', { compute: 'structure' }));
  await nextTurn();
  assert.equal(calls.length, 2, 'the new model cannot be requested before unload finishes');
  assert.equal(llm.ownedModel, 'chat-4b');
  assert.ok(llm.active);
  gate.resolve(released());
  await switched;
  assert.deepEqual(calls.map(c => c.path), ['/api/chat', '/api/generate', '/api/chat']);
  assert.deepEqual(calls[1].body, { model: 'chat-4b', keep_alive: 0, stream: false });
  assert.equal(calls[2].body.options.num_gpu, undefined);
  assert.equal(calls[2].body.options.num_thread, 2);
  assert.equal(llm.ownedModel, 'structure-9b');
});

test('a failed unload retains ownership and blocks a second large model until a later confirmed release', async () => {
  let canRelease = false;
  const { llm, calls } = capture(call => call.path === '/api/generate'
    ? canRelease ? released() : Response.json({ error: 'busy' }, { status: 500 }) : answer());
  await llm.chat(input());
  await assert.rejects(llm.chat(input('structure-9b')), /卸载失败/);
  assert.equal(calls.length, 2, 'failed switch neither double-retries nor begins generation');
  assert.equal(llm.ownedModel, 'chat-4b');
  assert.equal(llm.needsRelease, true);
  assert.equal(await llm.unload(), false);
  assert.equal(llm.ownedModel, 'chat-4b');
  canRelease = true;
  await llm.chat(input('structure-9b'));
  assert.deepEqual(calls.slice(-2).map(c => [c.path, c.body.model]), [
    ['/api/generate', 'chat-4b'], ['/api/chat', 'structure-9b'],
  ]);
});

test('continuous same-model requests recycle after eight and wait for confirmed release', async () => {
  const gate=deferred();
  let firstRelease=true;
  const {llm,calls}=capture(call=>{
    if(call.path!=='/api/generate')return answer();
    if(firstRelease){firstRelease=false;return gate.promise;}
    return released();
  });
  for(let i=1;i<=8;i++){
    const result=await llm.chat(input('chat-4b',{compute:i%2?'shared':'structure'}));
    assert.equal(result.metrics.residentRequest,i);
    assert.equal(result.metrics.residentRequestLimit,8);
    assert.equal(result.metrics.cacheRecycle,false);
  }
  assert.equal(llm.ownedRequests,8);assert.equal(calls.length,8);
  const ninth=llm.chat(input());await nextTurn();
  assert.equal(calls.length,9);assert.equal(calls.at(-1).path,'/api/generate');
  assert.equal(llm.ownedRequests,8,'sending unload is not confirmation');
  assert.ok(llm.active);
  gate.resolve(released());const result=await ninth;
  assert.equal(result.metrics.cacheRecycle,true);assert.equal(result.metrics.residentRequest,1);
  assert.equal(llm.ownedRequests,1);assert.equal(llm.calls,9);
  for(let i=0;i<8;i++)await llm.chat(input());
  assert.equal(llm.ownedRequests,1);assert.equal(llm.calls,17);
  assert.equal(calls.filter(call=>call.path==='/api/generate').length,2);
});

test('failed residency recycling preserves count and blocks generation until release succeeds', async () => {
  let canRelease=false;
  const {llm,calls}=capture(call=>call.path==='/api/generate'
    ?canRelease?released():Response.json({error:'busy'},{status:500}):answer());
  for(let i=0;i<8;i++)await llm.chat(input());
  await assert.rejects(llm.chat(input()),/卸载失败/);
  assert.equal(llm.ownedModel,'chat-4b');assert.equal(llm.ownedRequests,8);
  assert.equal(llm.needsRelease,true);assert.equal(llm.last.requestStarted,false);
  assert.equal(llm.last.cacheRecycle,true);assert.equal(llm.last.residentRequest,0);
  assert.equal(calls.filter(call=>call.path==='/api/chat').length,8);
  assert.equal(calls.filter(call=>call.path==='/api/generate').length,1);
  canRelease=true;await llm.chat(input());
  assert.equal(llm.ownedRequests,1);assert.equal(llm.calls,9);
  assert.deepEqual(calls.slice(-2).map(call=>call.path),['/api/generate','/api/chat']);
});

test('complete but truncated requests also consume the residency budget without being counted successful', async () => {
  let healthy=false;
  const {llm,calls}=capture(call=>call.path==='/api/generate'?released():healthy?answer()
    :new Response(`${row({message:{content:'partial'},done:false})}\n${row(complete({done_reason:'length'}))}\n`));
  for(let i=1;i<=8;i++){
    await assert.rejects(llm.chat(input()),/输出额度/);
    assert.equal(llm.ownedRequests,i);
  }
  assert.equal(llm.calls,0);assert.equal(calls.length,8);
  healthy=true;const result=await llm.chat(input());
  assert.equal(result.metrics.cacheRecycle,true);assert.equal(result.metrics.residentRequest,1);
  assert.equal(llm.calls,1);assert.equal(calls.filter(call=>call.path==='/api/generate').length,1);
});

test('cancellation holds the single inference slot until the running model is confirmed released', async () => {
  const releaseGate = deferred();
  const { llm, calls } = capture(call => {
    if (call.path === '/api/generate') return releaseGate.promise;
    return new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true }));
  });
  const pending = llm.chat(input());
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  llm.cancel();
  await nextTurn();
  assert.equal(calls.length, 2);
  assert.ok(llm.active, 'HTTP abort alone is not proof that runner cleanup completed');
  await assert.rejects(llm.chat(input('structure-9b')), /另一项任务/);
  releaseGate.resolve(released());
  await rejected;
  assert.equal(llm.active, null);
  assert.equal(llm.ownedModel, null);
  assert.equal(llm.calls, 0);
});

test('cancelling while unloading aborts that wait, keeps uncertain ownership and never starts the next model', async () => {
  const caller = new AbortController();
  const { llm, calls } = capture(call => {
    if (call.path === '/api/chat') return answer();
    return new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true }));
  });
  await llm.chat(input());
  const pending = llm.chat(input('structure-9b', { signal: caller.signal }));
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  caller.abort();
  await rejected;
  assert.equal(calls.length, 2);
  assert.ok(calls[1].signal.aborted);
  assert.equal(llm.ownedModel, 'chat-4b');
  assert.equal(llm.needsRelease, true);
  assert.equal(llm.active, null);
});

test('public stop cancels active generation, waits for cleanup, and coalesces simultaneous unload calls', async () => {
  const releaseGate = deferred();
  const { llm, calls } = capture(call => {
    if (call.path === '/api/generate') return releaseGate.promise;
    return new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true }));
  });
  const pending = llm.chat(input());
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  const stop = llm.unload(), secondStop = llm.unload();
  await nextTurn();
  releaseGate.resolve(released());
  assert.equal(await stop, true);
  assert.equal(await secondStop, true);
  await rejected;
  assert.equal(calls.filter(c => c.path === '/api/generate').length, 1);
  assert.equal(llm.ownedModel, null);
});

test('stream framing preserves split UTF-8 content and separates server timing from caller elapsed time', async () => {
  let now = 0;
  const encoded = new TextEncoder().encode(`${row({ message: { content: '代码' }, done: false })}\n${row(complete())}`);
  const split = encoded.indexOf(0xe4) + 1;
  const llm = new Ollama({ now: () => now, fetch: async () => {
    now = 2000;
    return { ok: true, body: (async function* () {
      now = 3000; yield encoded.slice(0, split);
      now = 3500; yield encoded.slice(split, split + 7);
      now = 8000; yield encoded.slice(split + 7);
    })() };
  } });
  const result = await llm.chat(input());
  assert.equal(result.text, '代码');
  assert.equal(result.metrics.loadSeconds, 2);
  assert.equal(result.metrics.promptSeconds, 1);
  assert.equal(result.metrics.generationSeconds, 4);
  assert.equal(result.metrics.serverSeconds, 7);
  assert.equal(result.metrics.seconds, 8);
  assert.equal(result.metrics.promptTokens, 120);
  assert.equal(result.metrics.tokens, 10);
  assert.equal(result.metrics.tokensPerSecond, 2.5);
  assert.equal(result.metrics.unloadSeconds, 0);
  assert.ok(result.metrics.firstTokenSeconds >= 3.5);
});

test('truncated or error outputs are never returned as successful model results', async () => {
  for (const content of [
    `${row({ message: { content: 'incomplete' }, done: false })}\n${row(complete({ done_reason: 'length' }))}`,
    row({ error: 'backend failed' }),
    row({ message: { content: 'not finished' }, done: false }),
  ]) {
    const { llm } = capture(call => call.path === '/api/generate' ? released() : new Response(content));
    await assert.rejects(llm.chat(input()), /输出额度|backend failed|最终回答/);
    assert.equal(llm.last.ok, false);
    assert.equal(llm.calls, 0);
    assert.equal(llm.active, null);
  }
});

test('already cancelled or invalid deadlines do not load a model or retain the inference slot', async () => {
  const { llm, calls } = capture(() => { throw Error('must not fetch'); });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(llm.chat(input('chat-4b', { signal: controller.signal })), { name: 'AbortError' });
  await assert.rejects(llm.chat(input('chat-4b', { timeoutSec: NaN })), /超时/);
  assert.equal(calls.length, 0);
  assert.equal(llm.active, null);
  assert.equal(llm.ownedModel, null);
});

test('an oversized stream is cancelled and unloaded before a later healthy request',async()=>{
  let cancelled=false,broken=true;
  const {llm,calls}=capture(call=>{
    if(call.path==='/api/generate')return released();
    if(!broken)return answer('已恢复');
    return new Response(new ReadableStream({
      pull(controller){controller.enqueue(new TextEncoder().encode('x'.repeat(65536)));},
      cancel(){cancelled=true;},
    }));
  });
  await assert.rejects(llm.chat(input()),/数据预算/);
  assert.equal(cancelled,true);assert.equal(llm.active,null);assert.equal(llm.ownedModel,null);
  assert.equal(calls.filter(call=>call.path==='/api/generate').length,1);
  broken=false;assert.equal((await llm.chat(input())).text,'已恢复');
});

function controlledDeadlines(t) {
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    const controller = new AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  });
  return deadlines;
}

for (const partial of ['', '{"family":"gear"']) {
  test(`request timeout records ${partial ? 'partial output' : 'no first token'} and never returns an artwork`, async t => {
    const deadlines = controlledDeadlines(t), releaseGate = deferred(), parent = new AbortController();
    let now = 0;
    const { llm, calls } = capture(call => {
      if (call.path === '/api/generate') return releaseGate.promise;
      return new Response(new ReadableStream({
        start(controller) {
          now = 2000;
          if (partial) controller.enqueue(new TextEncoder().encode(`${row({ message: { content: partial }, done: false })}\n`));
          call.signal.addEventListener('abort', () => controller.error(call.signal.reason), { once: true });
        },
      }));
    });
    llm.now = () => now;
    const pending = llm.chat(input('structure-9b', { compute: 'structure', timeoutSec: 90, requestId: 'request-7', role: 'generate', signal: parent.signal }));
    let caught;
    const rejected = assert.rejects(pending, error => { caught = error; return error.code === 'OLLAMA_REQUEST_TIMEOUT'; });
    await nextTurn();
    now = 90000;
    deadlines[0].controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await nextTurn();
    assert.ok(llm.active, 'cleanup still owns the inference slot');
    parent.abort(new DOMException('later parent timeout during release', 'TimeoutError'));
    releaseGate.resolve(released());
    await rejected;
    assert.match(caught.message, /结构生成超时.*structure-9b.*90 秒/);
    assert.deepEqual(caught.metrics, llm.last);
    assert.equal(caught.metrics.requestId, 'request-7');
    assert.equal(caught.metrics.role, 'generate');
    assert.equal(caught.metrics.compute, 'structure');
    assert.equal(caught.metrics.timeoutSec, 90);
    assert.equal(caught.metrics.contentChars, partial.length);
    assert.equal(caught.metrics.firstTokenSeconds, partial ? 2 : null);
    assert.equal(caught.metrics.ok, false);
    assert.equal(Object.hasOwn(caught.metrics, 'content'), false);
    assert.equal(llm.calls, 0);
    assert.equal(llm.active, null);
    assert.equal(llm.ownedModel, null);
    assert.deepEqual(calls.map(call => call.path), ['/api/chat', '/api/generate']);
  });
}

for (const [name, code] of [['AbortError', 'INFERENCE_CANCELLED'], ['TimeoutError', 'UPSTREAM_TIMEOUT']]) {
  test(`parent ${name} is not relabeled as a request timeout during delayed cleanup`, async t => {
    const deadlines = controlledDeadlines(t), releaseGate = deferred(), parent = new AbortController();
    const { llm } = capture(call => call.path === '/api/generate' ? releaseGate.promise
      : new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true })));
    const pending = llm.chat(input('chat-4b', { signal: parent.signal, task: '总设计师对话' }));
    let caught;
    const rejected = assert.rejects(pending, error => { caught = error; return error.code === code; });
    parent.abort(new DOMException('parent reason', name));
    await nextTurn();
    deadlines[0].controller.abort(new DOMException('own deadline during release', 'TimeoutError'));
    releaseGate.resolve(released());
    await rejected;
    assert.equal(caught.name, name);
    assert.match(caught.message, name === 'AbortError' ? /总设计师对话已取消/ : /上层任务超过等待时限/);
    assert.doesNotMatch(caught.message, /未在 45 秒/);
    assert.equal(caught.metrics.errorCode, code);
    assert.equal(llm.active, null);
  });
}

for (const stage of ['headers', 'body']) {
test(`release timeout during ${stage} identifies the previous model without claiming generation started`, async t => {
  const deadlines = controlledDeadlines(t);
  const { llm, calls } = capture(call => call.path === '/api/chat' ? answer()
    : stage === 'headers' ? new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true }))
      : { ok: true, json: () => new Promise((resolve, reject) => call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true })) });
  await llm.chat(input('previous-model'));
  const pending = llm.chat(input('new-model', { compute: 'structure', timeoutSec: 90 }));
  let caught;
  const rejected = assert.rejects(pending, error => { caught = error; return error.code === 'OLLAMA_RELEASE_TIMEOUT'; });
  await nextTurn();
  deadlines.findLast(item => item.milliseconds === 8000).controller.abort(new DOMException('timeout', 'TimeoutError'));
  await rejected;
  assert.match(caught.message, /previous-model.*释放超时.*8 秒/);
  assert.equal(caught.metrics.requestStarted, false);
  assert.equal(caught.metrics.firstTokenSeconds, null);
  assert.equal(caught.metrics.contentChars, 0);
  assert.equal(llm.ownedModel, 'previous-model');
  assert.equal(llm.needsRelease, true);
  assert.deepEqual(calls.map(call => call.path), ['/api/chat', '/api/generate']);
});
}
