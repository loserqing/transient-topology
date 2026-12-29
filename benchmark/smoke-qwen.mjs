import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getQuickJS } from 'quickjs-emscripten';

const MODEL = 'qwen3.5:9b-q4_K_M';
const API = 'http://127.0.0.1:11434';
const DIRECTORY = fileURLToPath(new URL('./results/2026-09-19-qwen9b/', import.meta.url));
const OPTIONS = Object.freeze({ temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0,
  presence_penalty: 1.5, repeat_penalty: 1, num_ctx: 8192, num_predict: 256, seed: 272825 });

export const SMOKE_CASES = Object.freeze([
  {
    id: 'smoke-add', entry: 'add',
    prompt: 'Return only complete JavaScript source defining function add(a,b) that returns a+b. Both inputs are finite numbers. Use ordinary parameters. No markdown, explanation, imports, examples or calls.',
    tests: [
      { args: [2, 3], expected: 5 }, { args: [-7, 2], expected: -5 },
      { args: [0, 0], expected: 0 }, { args: [1.25, 2.5], expected: 3.75 },
    ],
  },
  {
    id: 'smoke-shift', entry: 'shift',
    prompt: 'Return only complete JavaScript source defining function shift({x,y,dx,dy}) that returns exactly {x:x+dx,y:y+dy}. All four inputs are finite numbers. Use the destructured parameter shown. No markdown, explanation, imports, examples or calls.',
    tests: [
      { args: [{ x: 1, y: 2, dx: 3, dy: -4 }], expected: { x: 4, y: -2 } },
      { args: [{ x: -5, y: 0, dx: 0, dy: 7 }], expected: { x: -5, y: 7 } },
      { args: [{ x: 0.25, y: -1.5, dx: -0.5, dy: 0.25 }], expected: { x: -0.25, y: -1.25 } },
    ],
  },
]);

/** Local-only controls may import this function. Model source never runs in Node. */
export async function evaluateSmoke({ source, caseSpec }) {
  const result = { passed: false, checks: [], errors: [], outputs: [], scope: 'basic-syntax-and-arithmetic-only' };
  let runtime, context;
  const handles = [];
  const started = performance.now();
  let deadline = started + 100;
  const begin = () => { deadline = performance.now() + 100; };
  const unwrap = receipt => {
    if (receipt.error) {
      try { const error = context.dump(receipt.error); throw new Error(error?.message || String(error)); }
      finally { receipt.error.dispose(); }
    }
    return receipt.value;
  };
  const evaluate = code => { begin(); return unwrap(context.evalCode(code, 'smoke.js', { type: 'global' })); };
  const call = (fn, ...args) => { begin(); return unwrap(context.callFunction(fn, context.undefined, ...args)); };
  try {
    if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > 16_000) throw new Error('Empty or oversized source');
    if (!SMOKE_CASES.some(spec => spec.id === caseSpec?.id)) throw new Error('Unknown smoke case');
    const QuickJS = await getQuickJS();
    runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(8 * 1024 * 1024);
    runtime.setMaxStackSize(256 * 1024);
    runtime.setInterruptHandler(() => performance.now() > deadline || performance.now() - started > 1500);
    context = runtime.newContext();
    const validate = evaluate(`(value => {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (!value || Object.getPrototypeOf(value)!==Object.prototype || Object.keys(value).sort().join(',')!=='x,y') throw new Error('Expected a finite number or plain x/y point');
      for (const key of ['x','y']) { const d=Object.getOwnPropertyDescriptor(value,key);if(!d||d.get||d.set||!Number.isFinite(d.value)) throw new Error('Point coordinates must be finite data values'); }
      return {x:value.x,y:value.y};
    })`);
    handles.push(validate);
    const candidate = evaluate(`'use strict';\n${source}\n;typeof ${caseSpec.entry}==='function'?${caseSpec.entry}:undefined;`);
    handles.push(candidate);
    if (context.typeof(candidate) !== 'function') throw new Error(`Missing ${caseSpec.entry} function`);
    result.checks.push({ name: 'syntax_and_entrypoint', passed: true });
    // Repeating the cases catches basic dependence on previous calls too.
    for (let repeat = 0; repeat < 2; repeat++) {
      for (const [index, spec] of caseSpec.tests.entries()) {
        const args = [], temporary = [];
        try {
          for (const arg of spec.args) { const handle = evaluate(`(${JSON.stringify(arg)})`); args.push(handle); temporary.push(handle); }
          const output = call(candidate, ...args); temporary.push(output);
          const checked = call(validate, output); temporary.push(checked);
          begin();
          const actual = context.dump(checked);
          result.outputs.push({ repeat, index, expected: spec.expected, actual });
          if (JSON.stringify(actual) !== JSON.stringify(spec.expected)) throw new Error(`Wrong output for case ${index}, repeat ${repeat}`);
        } finally { for (const handle of temporary.reverse()) if (handle.alive) handle.dispose(); }
      }
    }
    result.checks.push({ name: 'expected_outputs_and_repeatability', passed: true });
    result.passed = true;
  } catch (error) {
    const detail = String(error?.message || error).slice(0, 600);
    result.errors.push(detail);
    result.checks.push({ name: result.checks.length ? 'expected_outputs_and_repeatability' : 'syntax_and_entrypoint', passed: false, detail });
  } finally {
    for (const handle of handles.reverse()) if (handle.alive) handle.dispose();
    context?.dispose();
    runtime?.dispose();
    result.elapsedMs = performance.now() - started;
  }
  return result;
}

async function request(path, body, timeoutMs = 15_000) {
  const response = await fetch(API + path, {
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Ollama ${response.status}: ${text.slice(0, 600)}`);
  return JSON.parse(text);
}

export async function runSmoke() {
  await mkdir(DIRECTORY, { recursive: true });
  const installed = await request('/api/tags');
  const model = installed.models?.find(item => item.name === MODEL);
  if (!model) throw new Error(`${MODEL} is not installed; this script never downloads models.`);
  const results = [];
  let attempted = false;
  try {
    for (const caseSpec of SMOKE_CASES) {
      const payload = { model: MODEL, think: false, stream: false, keep_alive: '5m', options: OPTIONS,
        messages: [{ role: 'system', content: 'Write only the requested pure JavaScript function. Return source only.' }, { role: 'user', content: caseSpec.prompt }] };
      const result = { id: caseSpec.id, caseId: caseSpec.id, task: 'smoke', group: 'runtime-health-smoke', model: MODEL,
        modelDigest: model.digest, startedAt: new Date().toISOString(), request: payload, source: '', accepted: false,
        assessmentScope: 'Basic syntax and arithmetic health check, excluded from artwork capability rates.' };
      const save = () => writeFile(join(DIRECTORY, `${caseSpec.id}.json`), JSON.stringify(result, null, 2) + '\n');
      await save();
      const started = performance.now();
      try {
        attempted = true;
        console.log(`START ${caseSpec.id}`);
        const raw = await request('/api/chat', payload, 120_000);
        result.wallSeconds = (performance.now() - started) / 1000;
        result.raw = raw;
        result.source = raw.message?.content || ''; // Exact response bytes; no fence stripping or syntax repair.
        result.doneReason = raw.done_reason;
        result.metrics = { loadSeconds: raw.load_duration / 1e9, promptSeconds: raw.prompt_eval_duration / 1e9,
          evalSeconds: raw.eval_duration / 1e9, promptTokens: raw.prompt_eval_count, outputTokens: raw.eval_count,
          thinkingChars: raw.message?.thinking?.length || 0 };
        result.evaluation = await evaluateSmoke({ source: result.source, caseSpec });
        result.accepted = Boolean(raw.done && raw.done_reason !== 'length' && result.evaluation.passed);
      } catch (error) {
        result.wallSeconds = (performance.now() - started) / 1000;
        result.requestError = String(error?.message || error);
      }
      await save();
      results.push(result);
      console.log(`DONE ${caseSpec.id} ${result.accepted ? 'PASS' : 'FAIL'} ${result.wallSeconds.toFixed(2)}s`);
    }
  } finally {
    if (attempted) {
      try { await request('/api/generate', { model: MODEL, keep_alive: 0 }, 30_000); }
      catch (error) { console.error(`Unload failed: ${error.message}`); }
    }
    const summary = ['# Qwen 9B 基础运行检查', '',
      '仅检查普通参数、解构参数的基本语法与数值行为。不是作品能力通过率，不据此单独判定模型权重、部署或采样配置的故障来源。', '',
      `模型：${MODEL}；非思考模式；输出上限 256 tokens；采样种子 272825。`, '',
      '| 题目 | 结果 | 耗时 | 输出 tokens | 首个问题 |', '| --- | --- | ---: | ---: | --- |',
      ...results.map(result => `| ${result.caseId} | ${result.accepted ? '通过' : '未通过'} | ${result.wallSeconds.toFixed(2)} s | ${result.metrics?.outputTokens ?? '—'} | ${(result.requestError || result.evaluation?.errors?.[0] || (result.doneReason === 'length' ? '输出达到上限' : '—')).replaceAll('|', '/').replaceAll('\n', ' ')} |`), '',
      '源码保留模型响应原文；没有去除围栏或修复语法。执行仅发生在具有内存、栈和时限预算的 QuickJS 中。', ''];
    await writeFile(join(DIRECTORY, 'SMOKE_SUMMARY.md'), summary.join('\n'));
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runSmoke().catch(error => { console.error(error.message); process.exitCode = 1; });
}
