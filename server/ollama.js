import { randomUUID } from 'node:crypto';

const BASE = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const KEEP_ALIVE = '60s';
const MAX_RESIDENT_REQUESTS = 8;
const MAX_STREAM_BYTES = 1024 * 1024;
const durationSeconds = value => Number.isFinite(value) && value >= 0 ? value / 1e9 : null;

function failure(message, code, cause, name = cause?.name || 'Error') {
  const error = new Error(message, { cause });
  error.name = name;
  error.code = code;
  return error;
}

function abortable(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export class Ollama {
  constructor({ fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), baseUrl = BASE } = {}) {
    this.active = null;
    this.ownedModel = null;
    this.ownedRequests = 0;
    this.calls = 0;
    this.last = null;
    this.fetch = fetchImpl;
    this.now = now;
    this.baseUrl = baseUrl;
    this.unloading = null;
    this.needsRelease = false;
    this.settled = Promise.resolve();
  }

  async models() {
    const response = await this.fetch(this.baseUrl + '/api/tags', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error('Ollama 暂不可用');
    return (await response.json()).models || [];
  }

  async releaseOwned(signal) {
    if (this.unloading) return abortable(this.unloading, signal);
    if (!this.ownedModel) return;
    const model = this.ownedModel;
    // Keep ownership until Ollama acknowledges release. A failed unload must
    // never allow the next large model to load alongside an uncertain one.
    this.needsRelease = true;
    const pending = (async () => {
      const deadline = AbortSignal.timeout(8000);
      const combined = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);
      let result;
      try {
        const response = await this.fetch(this.baseUrl + '/api/generate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, keep_alive: 0, stream: false }),
          signal: combined,
        });
        if (!response.ok) throw Error(`Ollama 卸载失败 ${response.status}`);
        result = await response.json();
        combined.throwIfAborted();
      } catch (error) {
        if (combined.aborted && combined.reason === deadline.reason) {
          throw failure(`模型 ${model} 释放超时（上限 8 秒）`, 'OLLAMA_RELEASE_TIMEOUT', error, 'TimeoutError');
        }
        throw error;
      }
      if (result.error || result.done !== true) throw Error(`Ollama 未确认卸载：${String(result.error || model).slice(0, 150)}`);
      if (this.ownedModel === model) {
        this.ownedModel = null;
        this.ownedRequests = 0;
        this.needsRelease = false;
      }
    })();
    this.unloading = pending;
    try { await pending; }
    finally { if (this.unloading === pending) this.unloading = null; }
  }

  async unload() {
    // Public shutdown may arrive during a streamed request. Let that request
    // finish cancellation cleanup before starting a second release request.
    if (this.active) { this.cancel(); await this.settled; }
    try { await this.releaseOwned(); return true; }
    catch { return false; }
  }

  cancel() { this.active?.abort(); }

  async chat({ model, system, prompt, schema, tokens = 180, timeoutSec = 45, signal, compute = 'shared', requestId = randomUUID(), role = null, task = compute === 'structure' ? '结构生成' : '对话生成' }) {
    if (this.active) throw Error('推理器正在处理另一项任务');
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw Error('推理超时须为正数秒');
    const controller = new AbortController();
    this.active = controller;
    let finish;
    this.settled = new Promise(resolve => { finish = resolve; });
    const started = this.now();
    const deadline = AbortSignal.timeout(Math.ceil(timeoutSec * 1000));
    const combined = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])]);
    let content = '', thinking = '', last, firstTokenSeconds = null, unloadSeconds = 0, requestStarted = false;
    let residentRequest = 0, cacheRecycle = false;
    const release = async releaseSignal => {
      const start = this.now();
      try { await this.releaseOwned(releaseSignal); }
      finally { unloadSeconds += (this.now() - start) / 1000; }
    };
    const timings = () => ({
      seconds: (this.now() - started) / 1000,
      unloadSeconds,
      loadSeconds: durationSeconds(last?.load_duration),
      promptSeconds: durationSeconds(last?.prompt_eval_duration),
      generationSeconds: durationSeconds(last?.eval_duration),
      serverSeconds: durationSeconds(last?.total_duration),
      firstTokenSeconds,
      promptTokens: Number.isFinite(last?.prompt_eval_count) ? last.prompt_eval_count : null,
      tokens: last?.eval_count,
      tokensPerSecond: last?.eval_duration > 0 && Number.isFinite(last?.eval_count)
        ? last.eval_count / (last.eval_duration / 1e9) : null,
    });
    const metrics = () => ({ model, requestId, role, task, compute, timeoutSec, requestStarted,
      residentRequest, residentRequestLimit: MAX_RESIDENT_REQUESTS, cacheRecycle,
      contentChars: content.length, thinkingChars: thinking.length, ...timings() });
    try {
      combined.throwIfAborted();
      // The measured runner retains prompt snapshots while resident. Bound
      // requests per residency so continuous visitors cannot keep that cache
      // growing for hours. An unconfirmed release blocks the next request.
      cacheRecycle = !!this.ownedModel && this.ownedRequests >= MAX_RESIDENT_REQUESTS;
      if (this.unloading || (this.ownedModel && (this.ownedModel !== model || this.needsRelease || cacheRecycle))) await release(combined);
      combined.throwIfAborted();
      // One resident model gets a short reuse window between nearby messages.
      // Language and structure share one placement/thread profile. Changing
      // those options for the same model forces a reload; partial Metal
      // offload also disables mmap in the measured local Ollama runner.
      const request = {
        model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        think: false, stream: true, keep_alive: KEEP_ALIVE,
        options: {
          num_ctx: 4096, num_predict: tokens, num_batch: 64, num_thread: 2,
          temperature: .7, top_p: .8, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1,
        },
        ...(schema ? { format: schema } : {}),
      };
      this.ownedModel = model;
      this.needsRelease = true;
      requestStarted = true;
      residentRequest = ++this.ownedRequests;
      const response = await this.fetch(this.baseUrl + '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: combined,
      });
      if (!response.ok) {
        // A missing model never established ownership. Do not block the next
        // legitimate call trying to unload a nonexistent model name.
        if (response.status === 404) { this.ownedModel = null; this.ownedRequests = 0; this.needsRelease = false; }
        throw Error(`Ollama ${response.status}: ${(await response.text()).slice(0, 200)}`);
      }
      const consume = row => {
        if (!row.trim()) return;
        const part = JSON.parse(row);
        if (part.error) throw Error(part.error);
        content += part.message?.content || '';
        thinking += part.message?.thinking || '';
        if (firstTokenSeconds === null && (part.message?.content || part.message?.thinking)) {
          firstTokenSeconds = (this.now() - started) / 1000;
        }
        last = part;
      };
      const decoder = new TextDecoder();
      let buffer = '', streamBytes = 0;
      for await (const chunk of response.body) {
        combined.throwIfAborted();
        // Tokens are requested conservatively, but a broken local runner can
        // still stream endless JSON, reasoning or an unterminated line.
        streamBytes += chunk.byteLength;
        if (streamBytes > MAX_STREAM_BYTES) throw Error('模型响应超过本轮数据预算');
        buffer += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          consume(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
        }
      }
      buffer += decoder.decode();
      consume(buffer);
      combined.throwIfAborted();
      if (last?.done) this.needsRelease = false;
      if (!last?.done || last.done_reason === 'length' || !content.trim()) {
        throw Error(last?.done_reason === 'length' ? '输出额度耗尽，未取得完整结果' : '模型未交付最终回答');
      }
      this.last = { ...metrics(), ok: true };
      this.calls++;
      return { text: content.trim(), metrics: this.last, request };
    } catch (error) {
      // Classify the first abort before cleanup: cancellation or a parent
      // deadline can otherwise be mistaken for our timer while release waits.
      let reported = error;
      if (combined.aborted) {
        if (combined.reason === deadline.reason) {
          reported = failure(`${task}超时：模型 ${model} 未在 ${timeoutSec} 秒内返回完整结果`, 'OLLAMA_REQUEST_TIMEOUT', error, 'TimeoutError');
        } else if (combined.reason === signal?.reason && signal?.reason?.name === 'TimeoutError') {
          reported = failure(`上层任务超过等待时限，已中止${task}（模型 ${model}）`, 'UPSTREAM_TIMEOUT', error, 'TimeoutError');
        } else {
          reported = failure(`${task}已取消（模型 ${model}）`, 'INFERENCE_CANCELLED', error, 'AbortError');
        }
      }
      let releaseError;
      // Keep the inference slot busy until the cancelled/uncertain runner has
      // been released. A failed release is retried before any next model call.
      if (this.needsRelease && requestStarted) {
        try { await release(); }
        catch (cleanupError) { releaseError = cleanupError.message; }
      }
      this.last = { ...metrics(), ok: false, error: reported.message,
        errorCode: reported.code || 'OLLAMA_REQUEST_FAILED', ...(releaseError ? { releaseError } : {}) };
      // Attach this request's metrics instead of making callers read `last`,
      // which could refer to another role after the slot is released.
      reported.metrics = this.last;
      throw reported;
    } finally {
      if (this.active === controller) this.active = null;
      finish();
    }
  }
}
