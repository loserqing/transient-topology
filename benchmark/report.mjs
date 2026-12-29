import { readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGeometry } from '../src/contract.js';

// Read stored data only. This report never imports or evaluates candidate code.
const HERE = dirname(fileURLToPath(import.meta.url));
const directory = resolve(process.argv[2] || join(HERE, 'results/2026-09-19-capability'));
const generatedAt = new Date().toISOString();
const taskNames = { plan: 'L1 · 视觉方案', motion: 'L2 · 全体节点运动函数', builder: 'L3 · 构形函数', class: 'L4 · 完整作品类', kernel: '探索 · 单节点变形函数' };
const categoryNames = { baseline: 'Qwen 首轮', repeat: '函数重复', thinking: '思考模式', comparison: '8B 对照', official: '推荐采样诊断', verification: '定向复测', kernel: '单节点探索', repair: '反馈修复', other: '其他调用' };
const categoryOrder = Object.keys(categoryNames);
const taskOrder = Object.keys(taskNames);
const statusNames = { passed: '通过', failed: '未通过', pending: '待评估' };
const palette = ['#4c6056', '#a19c63', '#9a705b', '#667e91'];
const warnings = [];

function text(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}
function html(value) { return text(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); }
function markdown(value) { return text(value).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' '); }
function finite(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
function median(values) {
  const sorted = values.filter((value) => finite(value) !== null && value >= 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function seconds(value) { return finite(value) === null ? '—' : `${value.toFixed(2)} s`; }
function isKernel(record) {
  return /(?:^|-)kernel(?:-|$)/i.test(record.group || '') || /^kernel-/i.test(record.caseId || '')
    || record.task === 'kernel' || record.generationUnit === 'single-point-deformation'
    || record.evaluation?.metrics?.capabilityScope === 'single-node-kernel-with-host-loop';
}
function reportTask(record) { return isKernel(record) ? 'kernel' : record.task; }
const kernelHostResponsibilities = ['32-point loop', 'seed-to-phase', 'signal defaults', 'fixed topology and geometry', 'class shell'];
const kernelScope = '追加探索组：模型仅生成单节点变形函数；循环、phase、信号默认值、拓扑与类壳由宿主承担，不计作原 L2 全体节点运动或完整类能力。';
function category(record) {
  if (record.repairOf || /repair/i.test(record.group || '')) return 'repair';
  // Repetition 2 of a kernel remains in the exploratory cohort, never q4-repeat.
  if (isKernel(record)) return 'kernel';
  if (/official/i.test(record.group || '')) return 'official';
  if (/verify/i.test(record.group || '')) return 'verification';
  if (record.think === true || /think/i.test(record.group || '')) return 'thinking';
  if ((finite(record.repeat) ?? 1) > 1 || /repeat/i.test(record.group || '')) return 'repeat';
  if (/^r8|compare/i.test(record.group || '') || /deepseek-r1:8b/i.test(record.model || '')) return 'comparison';
  if (/base/i.test(record.group || '') || /qwen3\.5:4b/i.test(record.model || '')) return 'baseline';
  return 'other';
}
function deliveryFailure(record) {
  if (record.requestError) return /timeout|timed\s*out|超时/i.test(text(record.requestError)) ? 'timeout' : 'request-error';
  if (record.doneReason === 'length') return 'truncated';
  if (record.doneReason && !text(record.source || record.content || record.raw?.message?.content).trim()) return 'empty-answer';
  return null;
}
function status(record) {
  if (deliveryFailure(record)) return 'failed';
  if (!record.evaluation || typeof record.evaluation.passed !== 'boolean') return 'pending';
  if (!record.evaluation.passed || record.accepted === false || record.doneReason === 'length' || record.requestError) return 'failed';
  return 'passed';
}
function statusLabel(record) {
  const failure = deliveryFailure(record);
  return failure === 'timeout' ? '超时未交付' : failure === 'request-error' ? '请求未交付'
    : failure === 'truncated' ? '输出截断' : failure === 'empty-answer' ? '无最终答案' : statusNames[record.status || status(record)];
}
function errorList(record) {
  const values = Array.isArray(record.evaluation?.errors) ? record.evaluation.errors : record.evaluation?.errors ? [record.evaluation.errors] : [];
  const reasons = values.map(text).filter(Boolean);
  if (record.requestError) reasons.push(`${deliveryFailure(record) === 'timeout' ? '超时（未获得最终答案）' : '请求错误（未交付）'}：${text(record.requestError)}`);
  if (record.doneReason === 'length') reasons.push('输出达到 token 上限，结果不作为完整交付接受');
  if (deliveryFailure(record) === 'empty-answer') reasons.push('请求已结束，但没有获得完整答案');
  if (status(record) === 'pending') reasons.push(record.evaluatorPending ? `评估待完成：${text(record.evaluatorPending)}` : '尚无完整 evaluation；不计为程序失败');
  if (status(record) === 'failed' && !reasons.length) reasons.push('结果未被接受，原始记录未提供具体错误');
  return [...new Set(reasons)];
}
function checkEntries(checks) {
  if (Array.isArray(checks)) return checks.map((value, index) => typeof value === 'object' && value !== null
    ? [value.name || value.id || `check-${index + 1}`, value] : [`check-${index + 1}`, value]);
  return checks && typeof checks === 'object' ? Object.entries(checks) : [];
}
function checkPassed(value) {
  return typeof value === 'boolean' ? value : value && typeof value.passed === 'boolean' ? value.passed : null;
}
function semanticState(record) {
  const checks = new Map(checkEntries(record.evaluation?.checks));
  if (record.task === 'plan') {
    const schema = checkPassed(checks.get('plan_schema_and_references'));
    return schema === true ? '方案结构合规；未执行运动或造型' : schema === false ? '方案结构未通过' : '方案结构尚未评估';
  }
  const required = ['neutral_spatial_semantics', 'task_motion_semantics', 'actual_time_and_seed_dependence', 'actual_signal_dependence'];
  if (record.variant === 'face') required.push('actual_face_input_dependence');
  if (isKernel(record)) required.push('kernel_displacement_budget', 'kernel_corresponding_axis_dependencies', 'kernel_boundary_determinism');
  const values = required.map((name) => checkPassed(checks.get(name)));
  if (values.some((value) => value === false)) return '语义检查未通过';
  const completed = values.filter((value) => value === true).length;
  if (completed === values.length) return isKernel(record) ? '单节点功能检查通过；主题风格未评估' : '语义检查通过';
  return completed ? `部分语义检查通过（${completed}/${values.length}）；其余未测` : '语义尚未测得；前置检查详见下方';
}

const records = [];
const environment = [];
const seenIds = new Set();
for (const file of (await readdir(directory)).filter((name) => name.endsWith('.json') && name !== 'summary.json').sort()) {
  let raw;
  try { raw = JSON.parse(await readFile(join(directory, file), 'utf8')); }
  catch (error) { warnings.push(`${file}：读取失败，可能仍在写入；${error.message}`); continue; }
  if (file.startsWith('environment')) {
    environment.push({ file, date: raw.date, mode: raw.mode, host: raw.host, ollama: raw.ollama, policy: raw.policy });
    continue;
  }
  if (!raw || typeof raw.id !== 'string' || typeof raw.caseId !== 'string' || typeof raw.task !== 'string' || raw.task === 'smoke') continue;
  if (seenIds.has(raw.id)) { warnings.push(`${file}：重复调用 ID ${raw.id}，未重复计数`); continue; }
  seenIds.add(raw.id);
  const frames = [];
  let invalidFrames = 0;
  for (const frame of Array.isArray(raw.evaluation?.frames) ? raw.evaluation.frames : []) {
    try { frames.push({ ...frame, geometry: validateGeometry(frame.geometry) }); }
    catch { invalidFrames += 1; }
  }
  records.push({ ...raw, file, status: status(raw), category: category(raw), reasons: errorList(raw), validFrames: frames, invalidFrames });
}
records.sort((a, b) => categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category)
  || taskOrder.indexOf(reportTask(a)) - taskOrder.indexOf(reportTask(b))
  || a.caseId.localeCompare(b.caseId) || (a.repeat || 1) - (b.repeat || 1) || a.id.localeCompare(b.id));
const byId = new Map(records.map((record) => [record.id, record]));

function aggregate(items) {
  return {
    calls: items.length,
    distinctCases: new Set(items.map((record) => record.caseId)).size,
    caseIds: [...new Set(items.map((record) => record.caseId))].sort(),
    passed: items.filter((record) => record.status === 'passed').length,
    failed: items.filter((record) => record.status === 'failed').length,
    pending: items.filter((record) => record.status === 'pending').length,
    requestErrors: items.filter((record) => Boolean(record.requestError)).length,
    timedOut: items.filter((record) => deliveryFailure(record) === 'timeout').length,
    undelivered: items.filter((record) => Boolean(deliveryFailure(record))).length,
    evaluationFailed: items.filter((record) => record.evaluation?.passed === false).length,
    evaluated: items.filter((record) => typeof record.evaluation?.passed === 'boolean').length,
    withPreview: items.filter((record) => record.validFrames.length > 0).length,
    wallMedianSeconds: median(items.map((record) => record.wallSeconds)),
    passedWallMedianSeconds: median(items.filter((record) => record.status === 'passed').map((record) => record.wallSeconds)),
    failedWallMedianSeconds: median(items.filter((record) => record.status === 'failed').map((record) => record.wallSeconds)),
    loadMedianSeconds: median(items.map((record) => record.metrics?.loadSeconds)),
    repairCumulativeMedianSeconds: median(items.filter((record) => record.repairOf).map((record) => {
      const original = byId.get(record.repairOf);
      return finite(original?.wallSeconds) !== null && finite(record.wallSeconds) !== null ? original.wallSeconds + record.wallSeconds : null;
    })),
  };
}

const rows = [];
for (const record of records) {
  const task = reportTask(record);
  let row = rows.find((entry) => entry.group === (record.group || 'unknown') && entry.task === task && entry.model === (record.model || 'unknown'));
  if (!row) {
    row = { group: record.group || 'unknown', category: record.category, task, sourceTask: record.task,
      taskLabel: taskNames[task] || task, model: record.model || 'unknown',
      ...(isKernel(record) ? { exploratory: true, assessmentScope: kernelScope, hostResponsibilities: kernelHostResponsibilities } : {}), items: [] };
    rows.push(row);
  }
  row.items.push(record);
}
const summaryRows = rows.map(({ items, ...metadata }) => ({ ...metadata, ...aggregate(items) }));
const failureCounts = new Map();
for (const record of records.filter((item) => item.status === 'failed')) {
  for (const reason of record.reasons) failureCounts.set(reason, (failureCounts.get(reason) || 0) + 1);
}
const summary = {
  reportVersion: 1,
  generatedAt,
  resultsDirectory: directory,
  input: '固定合成人脸轮廓；未使用真人实测人脸',
  interpretation: '仅统计已落盘调用，尚未发出的计划任务不列pending。自动测评机器统计；人工审美与最终能力判断尚未计入。不同组的调用数不能当作独立题目数。',
  overall: aggregate(records),
  originalBenchmark: aggregate(records.filter((record) => !isKernel(record))),
  exploratoryKernel: { ...aggregate(records.filter(isKernel)), assessmentScope: kernelScope, addedAfterBaseline: true },
  groups: categoryOrder.map((name) => ({ category: name, label: categoryNames[name], ...aggregate(records.filter((record) => record.category === name)) })).filter((group) => group.calls),
  byGroupAndTask: summaryRows,
  failureReasons: [...failureCounts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  results: records.map((record) => ({
    id: record.id, file: record.file, caseId: record.caseId, task: reportTask(record), sourceTask: record.task, taskLabel: taskNames[reportTask(record)] || record.task, variant: record.variant,
    ...(isKernel(record) ? { exploratory: true, generationUnit: 'single-point-deformation', assessmentScope: kernelScope,
      hostResponsibilities: kernelHostResponsibilities, themeAssessment: 'qualitative-only; not automatically accepted' } : {}),
    group: record.group, category: record.category, model: record.model, modelDigest: record.modelDigest,
    think: record.think, repeat: record.repeat, repairOf: record.repairOf,
    status: record.status, statusLabel: statusLabel(record), deliveryFailure: deliveryFailure(record), requestError: record.requestError ?? null,
    accepted: record.accepted ?? null, evaluationPassed: record.evaluation?.passed ?? null,
    semanticStatus: semanticState(record), checks: record.evaluation?.checks ?? null, reasons: record.reasons,
    wallSeconds: finite(record.wallSeconds), metrics: record.metrics ?? null, evaluationMetrics: record.evaluation?.metrics ?? null,
    validFrames: record.validFrames.length, invalidFrames: record.invalidFrames,
    repairCumulativeSeconds: record.repairOf && finite(byId.get(record.repairOf)?.wallSeconds) !== null && finite(record.wallSeconds) !== null
      ? byId.get(record.repairOf).wallSeconds + record.wallSeconds : null,
    options: record.request?.options ?? null,
  })),
  environment,
  warnings,
};

function tableRow(row, markdownMode = false) {
  const values = [categoryNames[row.category] || row.group, row.group, taskNames[row.task] || row.task,
    row.calls, row.distinctCases, row.passed, row.failed, row.pending, row.timedOut, row.requestErrors, seconds(row.wallMedianSeconds)];
  return markdownMode ? `| ${values.map(markdown).join(' | ')} |` : `<tr>${values.map((value) => `<td>${html(value)}</td>`).join('')}</tr>`;
}
const columnNames = ['组别', 'Group ID', '任务层', '调用', '独立题', '通过', '未通过／未交付', '待评估', '其中超时', '请求错误', '耗时中位数'];
const markdownLines = [
  '# 本地生成能力测评：机器统计', '',
  `生成时间：${generatedAt}。数据目录：\`${directory}\`。`, '',
  '**输入来自固定合成人脸轮廓，不是真人实测人脸。以下仅为自动检查结果，实际造型仍需人工判断。**', '',
  `共 ${summary.overall.calls} 次调用，涉及 ${summary.overall.distinctCases} 个不同题目；通过 ${summary.overall.passed}，未通过／未交付 ${summary.overall.failed}（其中超时 ${summary.overall.timedOut}），待评估 ${summary.overall.pending}。已完成实际评估 ${summary.overall.evaluated} 次。生成超时、请求失败及截断计入该配置未交付；只把尚待评估的候选记为 pending。`, '',
  `| ${columnNames.join(' | ')} |`, `| ${columnNames.map(() => '---').join(' | ')} |`,
  ...summaryRows.map((row) => tableRow(row, true)), '',
  '仅统计已落盘调用，尚未发出的计划任务不列 pending。调用数包含重复与修复，独立题数按 caseId 去重；分组题数不能相加当作总独立题数。耗时中位数包含该组所有有时间记录的调用，包括超时、失败和待评估。超时和请求错误是未交付的子集，不额外相加；没有执行的语义检查不记为语义失败。', '',
  '## 调用明细', '',
  '| 调用 ID | 状态 | 墙钟耗时 | 原轮＋修复 | 检查结果／原因 |', '| --- | --- | --- | --- | --- |',
  ...summary.results.map((record) => `| ${markdown(record.id)} | ${record.statusLabel} | ${seconds(record.wallSeconds)} | ${seconds(record.repairCumulativeSeconds)} | ${markdown(record.reasons.join('；') || record.semanticStatus)} |`), '',
  '## 解释范围', '',
  '- 修复单列，不覆盖原始失败。修复累计时间仅在原轮记录存在时计算。',
  '- JSON 合法、程序可跑、语义满足、可恢复和实际造型应分别判断；通过自动检查不等于作品审美成立。',
  '- 本轮恢复检查仅覆盖固定 seed / 输入与绝对时间的重建；没有测任意 exportState / importState API。前置检查失败后缺少的检查均为未测。',
  '- motion 预览的节点样式、连杆和曲面由宿主补充，只是运动函数的展示骨架，不能当作模型独立生成的构形能力。',
  '- kernel 分组是在原基准表现偏弱后追加的独立探索组，不属于原基线题目；它只生成单节点 deform 函数。宿主承担 32 点循环、seed 到 phase、信号默认值、拓扑、几何包装和类壳；不能把通过计为原 L2 或完整作品类能力。',
  '- kernel 的第二次调用仍留在单节点探索组。呼吸／波纹／剪切的艺术风格只作人工观察，自动功能检查不证明三种风格分别成立。',
  '- 报告只渲染已记录的几何数据，不执行候选源码。plan 若有预览，其运行算法也由宿主实现。',
  '- 思考组使用更高输出上限时，不能把差异单独归因于 thinking。跨家族对照不能把差异全部归因于参数规模。',
  '- 样本量小；报告不作展览成功率保证，机器统计不替代人工结论。', '',
  ...(warnings.length ? ['## 读取提醒', '', ...warnings.map((warning) => `- ${markdown(warning)}`), ''] : []),
];

const number = (value) => Number(value).toFixed(5);
function geometryExtent(geometry) {
  let extent = 0.96;
  for (const node of geometry.nodes) extent = Math.max(extent, Math.abs(node.x) + node.r, Math.abs(node.y) + node.r);
  for (const orbit of geometry.orbits) extent = Math.max(extent, Math.abs(orbit.x) + Math.hypot(orbit.rx, orbit.ry), Math.abs(orbit.y) + Math.hypot(orbit.rx, orbit.ry));
  return extent + 0.12;
}
function geometrySvg(geometry, label, extent) {
  const nodes = new Map(geometry.nodes.map((node) => [node.id, node]));
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${number(-extent)} ${number(-extent)} ${number(extent * 2)} ${number(extent * 2)}" role="img" aria-label="${html(label)}">`, '<g fill="none" stroke-linecap="round" stroke-linejoin="round">'];
  for (const surface of geometry.surfaces) {
    const points = surface.ids.map((id) => nodes.get(id)).map((node) => `${number(node.x)},${number(node.y)}`).join(' ');
    parts.push(`<polygon points="${points}" fill="${palette[surface.tone]}" fill-opacity="${number(surface.alpha)}" stroke="${palette[surface.tone]}" stroke-opacity=".4" stroke-width=".004"/>`);
  }
  for (const orbit of geometry.orbits) parts.push(`<ellipse cx="${number(orbit.x)}" cy="${number(orbit.y)}" rx="${number(orbit.rx)}" ry="${number(orbit.ry)}" transform="rotate(${number((orbit.rotation || 0) * 180 / Math.PI)} ${number(orbit.x)} ${number(orbit.y)})" stroke="#747a6d" stroke-opacity=".28" stroke-width=".003"/>`);
  for (const edge of geometry.edges) {
    const a = nodes.get(edge.a), b = nodes.get(edge.b);
    parts.push(`<line x1="${number(a.x)}" y1="${number(a.y)}" x2="${number(b.x)}" y2="${number(b.y)}" stroke="#515951" stroke-opacity="${edge.kind === 'thread' ? '.38' : '.66'}" stroke-width=".005" ${edge.kind === 'thread' ? 'stroke-dasharray=".014 .013"' : ''}/>`);
  }
  for (const node of geometry.nodes) {
    parts.push(`<g transform="translate(${number(node.x)} ${number(node.y)}) rotate(${number((node.rotation || 0) * 180 / Math.PI)})" stroke="${palette[node.tone]}" stroke-width=".0045">`);
    for (let ring = node.rings; ring > 0; ring -= 1) {
      const r = node.r * ring / node.rings;
      parts.push(node.shape === 'square'
        ? `<rect x="${number(-r)}" y="${number(-r)}" width="${number(r * 2)}" height="${number(r * 2)}" rx="${number(r * 0.15)}" fill="${ring === node.rings ? '#e8e6dd' : 'none'}"/>`
        : `<circle r="${number(r)}" fill="${ring === node.rings ? '#e8e6dd' : 'none'}"/>`);
    }
    parts.push('</g>');
  }
  for (const id of geometry.ports) {
    const node = nodes.get(id);
    parts.push(`<circle cx="${number(node.x)}" cy="${number(node.y)}" r="${number(node.r + 0.014)}" stroke="#876047" stroke-opacity=".55" stroke-width=".003"/>`);
  }
  parts.push('</g></svg>');
  return parts.join('');
}
function frameCaption(frame) {
  const face = frame.face === 'synthetic-base' ? '基准合成轮廓' : frame.face === 'synthetic-shifted' ? '移位合成轮廓' : frame.face ? text(frame.face) : `合成轮廓 ${frame.faceIndex ?? '—'}`;
  const signals = frame.signals && typeof frame.signals === 'object'
    ? Object.values(frame.signals).every((value) => value === 0) ? '中性信号' : `信号 ${Object.entries(frame.signals).map(([key, value]) => `${key}=${text(value)}`).join(', ')}`
    : `信号 ${frame.signalIndex ?? '—'}`;
  return `t=${finite(frame.time) === null ? '—' : frame.time}s · seed ${frame.seed ?? '—'} · ${face} · ${signals}`;
}
function card(record, index) {
  const frames = record.validFrames;
  const selected = frames.length <= 3 ? frames : [frames[0], frames[Math.floor(frames.length / 2)], frames.at(-1)];
  const extent = Math.max(1.08, ...selected.map((frame) => geometryExtent(frame.geometry)));
  const preview = selected.length ? `<figure class="main-preview">${geometrySvg(selected[0].geometry, `${record.id} 的已记录几何`, extent)}<figcaption>${html(frameCaption(selected[0]))}</figcaption></figure>${selected.length > 1 ? `<details class="additional"><summary>其他检验帧 · 共 ${frames.length} 帧有效记录</summary><div class="frame-strip">${selected.slice(1).map((frame) => `<figure>${geometrySvg(frame.geometry, `${record.id}，${frameCaption(frame)}`, extent)}<figcaption>${html(frameCaption(frame))}</figcaption></figure>`).join('')}</div></details>` : ''}`
    : `<div class="no-preview"><span>${deliveryFailure(record) === 'timeout' ? '超时 · 未获得最终答案' : '暂无可展示的有效几何'}</span><small>${record.status === 'pending' ? '等待评估，不把空白计作失败作品。' : deliveryFailure(record) ? '本次调用未完成交付，没有执行完整作品评估。' : '原始输出及错误记录保留在下方。'}</small></div>`;
  const checks = checkEntries(record.evaluation?.checks);
  return `<article class="sample result-${record.status}" data-group="${html(record.group || 'unknown')}" data-status="${record.status}">
    <div class="sample-head"><span class="eyebrow">${html(taskNames[reportTask(record)] || record.task)} / ${html(record.variant)}</span><span class="badge ${record.status}">${html(statusLabel(record))}</span></div>
    <h3>${html(record.id)}</h3><p class="sample-meta">${html(record.model)} · ${html(categoryNames[record.category])} · ${html(seconds(record.wallSeconds))}</p>
    ${record.status === 'failed' && selected.length ? '<p class="preview-warning">存在可绘制几何，本次交付仍未通过。画面仅供检查失败原因。</p>' : ''}
    ${preview}<p class="semantic">${html(semanticState(record))}${record.invalidFrames ? ` · ${record.invalidFrames} 帧未通过几何检查，未渲染` : ''}</p>
    ${isKernel(record) ? '<p class="host-note"><strong>原基准后追加的独立探索。</strong>模型仅写单节点 deform 函数；32 点循环、seed 到 phase、信号默认值、拓扑、几何与类壳由宿主承担。通过不等于完成原 L2 全体节点运动函数；呼吸／波纹／剪切的主题风格未自动评估。</p>' : record.task === 'motion' ? '<p class="host-note">全体节点的运动坐标由模型产生；节点样式、连杆与膜是宿主提供的预览骨架。</p>' : record.task === 'plan' ? '<p class="host-note">视觉计划由模型产生；几何生成与运动由宿主执行。</p>' : ''}
    ${record.repairOf ? `<p class="host-note">修复自 ${html(record.repairOf)}；累计 ${html(seconds(summary.results[index].repairCumulativeSeconds))}</p>` : ''}
    ${record.reasons.length ? `<ul class="reasons">${record.reasons.map((reason) => `<li>${html(reason)}</li>`).join('')}</ul>` : ''}
    ${checks.length ? `<details><summary>检查明细</summary><ul class="checks">${checks.map(([key, value]) => `<li><strong>${html(key)}</strong> ${html(typeof value === 'boolean' ? value ? '通过' : '未通过' : value)}</li>`).join('')}</ul></details>` : ''}
    <details><summary>查看原始${record.task === 'plan' ? ' JSON' : '源码'} · 仅文本</summary><pre><code data-source-index="${index}"></code></pre></details>
    <details><summary>调用指标与配置</summary><pre>${html(JSON.stringify({ options: record.request?.options, generation: record.metrics, evaluation: record.evaluation?.metrics, repairOf: record.repairOf }, null, 2))}</pre></details>
  </article>`;
}

const encodedSources = JSON.stringify(records.map((record) => typeof record.source === 'string' ? record.source : typeof record.content === 'string' ? record.content : ''))
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const groupOptions = [...new Set(records.map((record) => record.group || 'unknown'))];
const reportHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<title>本地生成能力测评 · 2026.09.19</title><style>
:root{color-scheme:light;--paper:#e9e7df;--ink:#2e352f;--muted:#717569;--line:#b8bcaf;--green:#4b6656;--red:#935f4b;--gold:#87743c}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}main{max-width:1400px;margin:auto;padding:50px 44px 90px}.eyebrow{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}header{border-top:1px solid var(--ink);padding-top:17px;margin-bottom:36px}h1{font-size:38px;font-weight:400;letter-spacing:.035em;margin:13px 0 12px}h2{font-size:19px;font-weight:500;margin:36px 0 14px}h3{font-size:14px;font-weight:500;word-break:break-word;margin:10px 0 0}.lead{max-width:820px;font-size:14px}.muted,.sample-meta{color:var(--muted)}.stats{display:grid;grid-template-columns:repeat(5,1fr);border-top:1px solid var(--line);border-bottom:1px solid var(--line);margin-top:30px;padding:20px 0}.stats div{border-right:1px solid var(--line);padding-left:26px}.stats div:first-child{padding-left:0}.stats div:last-child{border:0}.stats strong{display:block;font-size:31px;font-weight:400;line-height:1.2}.stats span{font-size:11px;color:var(--muted)}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;font-size:12px;white-space:nowrap}td,th{text-align:left;border-bottom:1px solid #c7c9be;padding:10px 12px}th{font-weight:500;color:var(--muted);border-top:1px solid var(--line)}td:first-child,th:first-child{padding-left:0}.note{font-size:12px;color:var(--muted);max-width:1000px}.filters{display:flex;align-items:center;gap:12px;margin:18px 0 24px;flex-wrap:wrap}select{font:inherit;font-size:12px;color:var(--ink);border:1px solid var(--line);border-radius:0;background:transparent;padding:7px 28px 7px 10px}.filters span{margin-left:auto;color:var(--muted);font-size:12px}.gallery{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px 28px}.sample{border-top:1px solid #8e9587;padding:15px 0 20px;min-width:0}.sample[hidden]{display:none}.result-failed{border-top-color:var(--red)}.preview-warning{border-left:2px solid var(--red);padding:7px 10px;color:var(--red);font-size:11px;line-height:1.6;background:#e6ded3}.result-failed .semantic{color:var(--red)}.sample-head{display:flex;justify-content:space-between;gap:10px;align-items:center}.badge{border:1px solid currentColor;font-size:10px;padding:0 7px;white-space:nowrap}.passed{color:var(--green)}.failed{color:var(--red)}.pending{color:var(--gold)}.sample-meta{font-size:11px;margin:4px 0 12px}.main-preview{margin:0}.main-preview svg{display:block;width:100%;height:300px;border-bottom:1px solid #d0d0c5;background:#e5e4db}.main-preview figcaption,figcaption{font-size:9px;color:var(--muted);margin:6px 0 0;line-height:1.5}.no-preview{height:325px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#e5e4db;color:var(--muted);text-align:center;padding:25px}.no-preview small{font-size:11px;max-width:220px;margin-top:6px}.semantic{font-size:11px;margin:14px 0 3px}.host-note{font-size:11px;color:#7c705c;line-height:1.6;margin:6px 0 12px}.reasons{padding-left:16px;font-size:11px;color:var(--red);overflow-wrap:anywhere;line-height:1.6}.checks{padding-left:16px;font-size:11px;overflow-wrap:anywhere}.checks strong{font-weight:500}details{border-top:1px solid #d0d0c5;margin-top:10px;padding-top:7px}summary{font-size:11px;color:var(--muted);cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto;background:#dfdfd5;font-size:10px;line-height:1.55;padding:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.frame-strip{display:grid;grid-template-columns:1fr 1fr;gap:10px}.frame-strip figure{margin:8px 0}.frame-strip svg{width:100%;height:auto}.limitations{border-top:1px solid var(--line);margin-top:50px;padding-top:10px;color:var(--muted);font-size:12px}.warnings{border-left:2px solid var(--gold);padding-left:14px;font-size:12px}footer{font-size:10px;color:var(--muted);padding-top:30px;overflow-wrap:anywhere}@media(max-width:1000px){.gallery{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:650px){main{padding:28px 18px}h1{font-size:29px}.gallery{grid-template-columns:1fr}.stats div{padding-left:10px}.stats strong{font-size:23px}.stats span{font-size:9px}.main-preview svg{height:330px}.filters span{margin-left:0}}@media print{.filters{display:none}.gallery{grid-template-columns:repeat(2,minmax(0,1fr))}.sample{break-inside:avoid}main{padding:16px}.main-preview svg{height:230px}}
</style></head><body><main><header><div class="eyebrow">LOCAL GENERATION STUDY / C 屏程序能力实验</div><h1>程序的边界</h1><p class="lead">四层固定基准与独立的单节点探索。这份报告展示每次本地调用的自动检查结果与已记录几何。输入是<strong>固定的合成人脸轮廓</strong>；没有使用真人实测人脸。图像是候选程序的几何输出预览，尚未构成人工艺术评价。</p><div class="stats"><div><strong>${summary.overall.calls}</strong><span>调用次数</span></div><div><strong>${summary.overall.distinctCases}</strong><span>不同题目</span></div><div><strong>${summary.overall.passed}</strong><span>自动通过</span></div><div><strong>${summary.overall.failed}</strong><span>未通过／未交付</span></div><div><strong>${summary.overall.pending}</strong><span>待评估</span></div></div></header>
<section><h2>分组记录</h2><div class="table-wrap"><table><thead><tr>${columnNames.map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>${summaryRows.map((row) => tableRow(row)).join('')}</tbody></table></div><p class="note">仅统计已落盘调用，尚未发出的计划任务不列 pending。首轮、重复、思考、8B 对照、追加的单节点探索和修复分别记账。独立题按 caseId 去重；各组题数不能直接相加。耗时中位数包含失败和待评估调用。超时、请求失败和截断计为未交付；其中超时单列。只有尚待评估的候选保持待评估。超时记录没有执行的语义检查不记为语义失败。</p></section>
${warnings.length ? `<aside class="warnings"><strong>读取提醒</strong><ul>${warnings.map((warning) => `<li>${html(warning)}</li>`).join('')}</ul></aside>` : ''}
<section><h2>候选几何 · 静态样本</h2><p class="note">只绘制保存的 frame，不运行候选源码。每件优先展示首个有效帧，可展开其他帧；超过默认局部范围的几何自动扩大取景。带有有效帧但语义失败的结果仍保留，便于识别“能画出来”与“满足要求”的区别。</p><div class="filters"><label>组别 <select id="group-filter"><option value="all">全部调用</option>${groupOptions.map((name) => `<option value="${html(name)}">${html(name)}</option>`).join('')}</select></label><label>状态 <select id="status-filter"><option value="all">全部状态</option><option value="passed">通过</option><option value="failed">未通过／未交付</option><option value="pending">待评估</option></select></label><span id="visible-count">${records.length} / ${records.length} 件</span></div><div class="gallery">${records.map(card).join('') || '<p class="muted">尚未读取到有效调用记录。稍后重新运行报告脚本即可更新。</p>'}</div></section>
<section class="limitations"><h2>解释范围</h2><p>输出可解析、程序可运行、语义满足、可恢复和实际造型是不同判定。自动检查通过并不等于审美成立。kernel 分组是原基准表现偏弱后追加的探索组，只生成单节点函数；宿主负责循环、phase、拓扑与类壳，它不属于原基线题目或原 L2 能力。修复不会覆盖首轮失败；motion 预览的构形骨架由宿主提供，plan 的执行算法也由宿主提供。本轮恢复检查只覆盖固定 seed / 输入与绝对时间重建，未检查任意 exportState / importState API。缺少的检查为未测。</p><p>thinking 组如使用更高 token 上限，只能描述该配置整体表现。跨模型家族的差异不能全部归因于参数规模。样本量小，本报告不提供展览成功率保证。冷启动及逐次指标可在每件的调用配置中查看。</p></section><footer>生成于 ${html(generatedAt)} · ${html(directory)}<br>完全本地、自包含 HTML。源码只通过 textContent 呈现，没有 eval、动态模块加载或远程请求。</footer></main>
<script id="candidate-sources" type="application/json">${encodedSources}</script><script>
const sourceTexts=JSON.parse(document.getElementById('candidate-sources').textContent);
document.querySelectorAll('[data-source-index]').forEach(element=>{element.textContent=sourceTexts[Number(element.dataset.sourceIndex)]||'';});
const groupFilter=document.getElementById('group-filter'),statusFilter=document.getElementById('status-filter');
function filterSamples(){let count=0;document.querySelectorAll('.sample').forEach(element=>{const shown=(groupFilter.value==='all'||element.dataset.group===groupFilter.value)&&(statusFilter.value==='all'||element.dataset.status===statusFilter.value);element.hidden=!shown;if(shown)count++;});document.getElementById('visible-count').textContent=count+' / '+sourceTexts.length+' 件';}
groupFilter.addEventListener('change',filterSamples);statusFilter.addEventListener('change',filterSamples);
</script></body></html>`;

async function save(name, contents) {
  const temporary = join(directory, `${name}.${process.pid}.tmp`);
  await writeFile(temporary, contents, 'utf8');
  await rename(temporary, join(directory, name));
}
await save('summary.json', `${JSON.stringify(summary, null, 2)}\n`);
await save('SUMMARY.md', `${markdownLines.join('\n')}\n`);
await save('report.html', reportHtml);
console.log(JSON.stringify({ directory, calls: summary.overall.calls, passed: summary.overall.passed, failed: summary.overall.failed, pending: summary.overall.pending, previews: summary.overall.withPreview, warnings: warnings.length, files: ['report.html', 'summary.json', 'SUMMARY.md'] }, null, 2));
