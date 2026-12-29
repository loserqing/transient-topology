import { readFile, writeFile, readdir, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

// This module reads recorded calls only. It does not load a model or execute code.
const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_DIRECTORY = join(HERE, 'results/2026-09-19-capability');
const QWEN9_DIRECTORY = join(HERE, 'results/2026-09-19-qwen9b');
const TASKS = ['motion', 'builder', 'class'];
const VARIANTS = ['orbit', 'traverse', 'face'];
const TASK_LABELS = { motion: 'L2 · 全体节点运动函数', builder: 'L3 · 构形函数', class: 'L4 · 完整作品类', kernel: '探索 · 单节点变形函数' };
const VARIANT_LABELS = { orbit: '双向轨道', traverse: '方轨折返', face: '合成面部轮廓' };
const STATUS_LABELS = { passed: '成功', failed: '失败', undelivered: '未交付', untested: '未测' };
const EXPECTED_CASES = TASKS.flatMap(task => VARIANTS.map(variant => ({ caseId: `${task}-${variant}`, task, variant })));
const OPTIONS = ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty', 'repeat_penalty', 'seed', 'num_ctx', 'num_predict'];
const Q4_GROUPS = new Set(['q4-base', 'q4-repeat']);
const Q9_GROUPS = new Set(['q9-base', 'q9-repair', 'q9-verify', 'q9-kernel', 'q9-official', 'q4-official', 'q9-thinking']);

const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const stringify = value => typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
const md = value => stringify(value).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
const seconds = value => finite(value) === null ? '—' : `${value.toFixed(2)} s`;
const median = values => {
  const sorted = values.filter(value => finite(value) !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};
const sumComplete = values => values.length && values.every(value => finite(value) !== null) ? values.reduce((sum, value) => sum + value, 0) : null;
const messageHash = record => Array.isArray(record?.request?.messages)
  ? createHash('sha256').update(JSON.stringify(record.request.messages)).digest('hex') : null;
const isKernel = record => record?.group === 'q9-kernel' || /^kernel-/.test(record?.caseId || '') || record?.generationUnit === 'single-point-deformation';
const chronological = (a, b) => (Date.parse(a.startedAt) || 0) - (Date.parse(b.startedAt) || 0)
  || (a.repeat || 1) - (b.repeat || 1) || a.id.localeCompare(b.id);

function deliveredSource(record) {
  return stringify(record?.source || record?.content || record?.raw?.message?.content).trim();
}

function thinkingDetail(record) {
  let thinkingChars = finite(record?.metrics?.thinkingChars);
  if (thinkingChars === null && typeof record?.raw?.message?.thinking === 'string') thinkingChars = record.raw.message.thinking.length;
  if (thinkingChars === null && typeof record?.partial?.thinking === 'string') thinkingChars = record.partial.thinking.length;
  const source = deliveredSource(record);
  return {
    ...compact(record),
    thinkingChars,
    hasSourceText: Boolean(source),
    hasFinalSource: Boolean(source) && !record?.requestError && record?.doneReason !== 'length',
    sourceChars: source.length,
    partialAnswerChars: typeof record?.partial?.content === 'string' ? record.partial.content.length : null,
    firstTokenSeconds: finite(record?.metrics?.firstTokenSeconds ?? record?.partial?.firstTokenSeconds),
    firstAnswerSeconds: finite(record?.metrics?.firstAnswerSeconds ?? record?.partial?.firstAnswerSeconds),
    recordedTimeoutSeconds: finite(record?.timeoutMs) === null ? null : record.timeoutMs / 1000,
    doneReason: record?.doneReason ?? null,
    selection: 'post-baseline-mode-and-budget-diagnostic',
  };
}

export function classify(record) {
  if (!record) return { status: 'untested', label: '未测（无记录）', cause: 'missing-record' };
  if (record.requestError) {
    const timedOut = /timeout|timed\s*out|超时/i.test(stringify(record.requestError));
    return { status: 'undelivered', label: timedOut ? '未交付（超时）' : '未交付（请求错误）', cause: timedOut ? 'timeout' : 'request-error' };
  }
  if (record.doneReason === 'length') return { status: 'undelivered', label: '未交付（输出截断）', cause: 'truncated' };
  if (record.doneReason && !deliveredSource(record) && !record.evaluation) return { status: 'undelivered', label: '未交付（无最终答案）', cause: 'empty-answer' };
  if (typeof record.evaluation?.passed !== 'boolean') return { status: 'untested', label: '未测（候选待评估）', cause: 'evaluation-pending' };
  if (record.evaluation.passed && record.accepted !== false) return { status: 'passed', label: '成功', cause: null };
  return { status: 'failed', label: '失败（自动检查／接纳未通过）', cause: 'evaluation-failed' };
}

function compact(record) {
  const state = classify(record);
  const rawErrors = record?.evaluation?.errors;
  const reasons = (Array.isArray(rawErrors) ? rawErrors : rawErrors ? [rawErrors] : []).map(stringify);
  if (record?.requestError) reasons.push(stringify(record.requestError));
  if (state.cause === 'truncated') reasons.push('达到输出 token 上限，未形成完整交付');
  if (state.cause === 'empty-answer') reasons.push('请求结束，但未获得最终答案');
  if (state.cause === 'missing-record') reasons.push('本题尚无该组调用记录');
  if (state.cause === 'evaluation-pending') reasons.push(record?.evaluatorPending || '候选尚未完成评估');
  return {
    ...state, recorded: Boolean(record), id: record?.id ?? null, file: record?.file ?? null,
    caseId: record?.caseId ?? null, model: record?.model ?? null, modelDigest: record?.modelDigest ?? null,
    group: record?.group ?? null, task: isKernel(record) ? 'kernel' : record?.task ?? null,
    sourceTask: record?.task ?? null, repeat: record?.repeat ?? null, think: record?.think ?? null,
    startedAt: record?.startedAt ?? null, wallSeconds: finite(record?.wallSeconds),
    generationMetrics: record?.metrics ?? null, evaluationMetrics: record?.evaluation?.metrics ?? null,
    actuallyEvaluated: typeof record?.evaluation?.passed === 'boolean',
    accepted: record?.accepted ?? null, evaluationPassed: record?.evaluation?.passed ?? null,
    reasons: [...new Set(reasons.filter(Boolean))], options: record?.request?.options ?? null,
    promptHash: messageHash(record), repairOf: record?.repairOf ?? null,
  };
}

function counts(items, planned = null) {
  return {
    plannedCases: planned,
    distinctRecordedCases: new Set(items.filter(item => item.recorded).map(item => item.caseId)).size,
    recordedCalls: items.filter(item => item.recorded).length,
    passed: items.filter(item => item.status === 'passed').length,
    failed: items.filter(item => item.status === 'failed').length,
    undelivered: items.filter(item => item.status === 'undelivered').length,
    untested: items.filter(item => item.status === 'untested').length,
    missingRecords: items.filter(item => !item.recorded).length,
    pendingEvaluation: items.filter(item => item.cause === 'evaluation-pending').length,
    timedOut: items.filter(item => item.cause === 'timeout').length,
    actuallyEvaluated: items.filter(item => item.actuallyEvaluated).length,
    generationMedianSeconds: median(items.map(item => item.wallSeconds)),
    totalGenerationSeconds: sumComplete(items.filter(item => item.recorded).map(item => item.wallSeconds)),
  };
}

function conditions(q4, q9) {
  const a = messageHash(q4), b = messageHash(q9);
  const optionDifferences = [];
  const unrecordedOptions = [];
  for (const key of OPTIONS) {
    const left = q4?.request?.options?.[key], right = q9?.request?.options?.[key];
    if (key === 'min_p' && left === undefined && right === undefined) continue;
    if (left === undefined || right === undefined) unrecordedOptions.push(key);
    else if (JSON.stringify(left) !== JSON.stringify(right)) optionDifferences.push({ option: key, q4: left, q9: right });
  }
  const leftThink = q4?.think ?? q4?.request?.think, rightThink = q9?.think ?? q9?.request?.think;
  if (leftThink === undefined || rightThink === undefined) unrecordedOptions.push('think');
  else if (leftThink !== rightThink) optionDifferences.push({ option: 'think', q4: leftThink, q9: rightThink });
  return {
    bothRecorded: Boolean(q4 && q9),
    promptsMatch: a && b ? a === b : null,
    q4PromptHash: a, q9PromptHash: b,
    optionsMatch: optionDifferences.length ? false : unrecordedOptions.length ? null : true,
    optionDifferences, unrecordedOptions,
    transportChanged: q4?.request?.stream !== undefined && q9?.request?.stream !== undefined ? q4.request.stream !== q9.request.stream : null,
  };
}

/** Pure report assembly, exported so fixtures do not need to read/write results. */
export function buildComparison(q4Input = [], q9Input = [], metadata = {}) {
  const warnings = [...(metadata.warnings || [])];
  const filterRecords = (input, groups, name) => {
    const seen = new Set();
    return input.filter(record => {
      if (!record || record.task === 'smoke' || typeof record.id !== 'string' || typeof record.caseId !== 'string' || !groups.has(record.group)) return false;
      if (seen.has(record.id)) { warnings.push(`${name} 重复调用 ID ${record.id}，未重复统计`); return false; }
      seen.add(record.id);
      return true;
    }).sort(chronological);
  };
  const q4 = filterRecords(q4Input.filter(record => record?.task !== 'plan'), Q4_GROUPS, '旧 4B 目录');
  const q9 = filterRecords(q9Input, Q9_GROUPS, '新测评目录');
  const pick = (records, group, caseId) => {
    const matches = records.filter(record => record.group === group && record.caseId === caseId);
    if (matches.length > 1) warnings.push(`${group}/${caseId} 有 ${matches.length} 条记录，首轮比较仅采用时间最早的一条；不择优替换`);
    return matches[0];
  };
  const pairedCases = EXPECTED_CASES.map(descriptor => {
    const a = pick(q4, 'q4-base', descriptor.caseId), b = pick(q9, 'q9-base', descriptor.caseId);
    return { ...descriptor, taskLabel: TASK_LABELS[descriptor.task], q4: compact(a), q9: compact(b), conditions: conditions(a, b) };
  });
  const expectedIds = new Set(EXPECTED_CASES.map(item => item.caseId));
  for (const record of [...q4, ...q9]) {
    if (['q4-base', 'q9-base'].includes(record.group) && !expectedIds.has(record.caseId)) {
      warnings.push(`${record.id} 不属于九个固定代码题，未混入首轮对照`);
    }
  }
  const layers = TASKS.map(task => {
    const pairs = pairedCases.filter(item => item.task === task);
    return { task, label: TASK_LABELS[task], q4: counts(pairs.map(item => item.q4), 3), q9: counts(pairs.map(item => item.q9), 3) };
  });
  const officialPairs = EXPECTED_CASES.filter(item => item.variant === 'face').map(descriptor => {
    const a = pick(q9, 'q4-official', descriptor.caseId), b = pick(q9, 'q9-official', descriptor.caseId);
    return { ...descriptor, taskLabel: TASK_LABELS[descriptor.task], q4: compact(a), q9: compact(b), conditions: conditions(a, b) };
  });

  const repairs = q9.filter(record => record.group === 'q9-repair').map(record => {
    const baseline = q9.find(original => original.group === 'q9-base' && original.caseId === record.caseId);
    const previous = q9.find(original => original.id === record.repairOf);
    const chain = q9.filter(other => other.group === 'q9-repair' && other.caseId === record.caseId && chronological(other, record) <= 0);
    return {
      ...compact(record), baselineId: baseline?.id ?? null,
      referencedAttemptFound: Boolean(previous), relationExplicit: Boolean(record.repairOf),
      baselineGenerationSeconds: finite(baseline?.wallSeconds), repairGenerationSeconds: finite(record.wallSeconds),
      baselinePlusThisRepairSeconds: baseline ? sumComplete([finite(baseline.wallSeconds), finite(record.wallSeconds)]) : null,
      cumulativeRepairCalls: chain.length,
      cumulativeRepairGenerationSeconds: sumComplete(chain.map(attempt => finite(attempt.wallSeconds))),
      baselinePlusCumulativeRepairsSeconds: baseline ? sumComplete([finite(baseline.wallSeconds), ...chain.map(attempt => finite(attempt.wallSeconds))]) : null,
    };
  });
  const repairedCases = [...new Set(repairs.map(item => item.caseId))].map(caseId => {
    const sequence = repairs.filter(item => item.caseId === caseId);
    const latest = sequence.at(-1);
    return { caseId, baselineId: latest.baselineId, attempts: sequence.length,
      baseline: pairedCases.find(item => item.caseId === caseId)?.q9 ?? null,
      anyRepairPassed: sequence.some(item => item.status === 'passed'), finalRepair: latest,
      cumulativeGenerationSeconds: latest.baselinePlusCumulativeRepairsSeconds };
  });
  const verification = q9.filter(record => record.group === 'q9-verify').map(record => ({
    ...compact(record), selection: 'targeted-after-baseline',
    baselineId: q9.find(original => original.group === 'q9-base' && original.caseId === record.caseId)?.id ?? null,
  }));
  const kernels = q9.filter(record => record.group === 'q9-kernel').map(record => ({
    ...compact(record), exploratory: true,
    scope: '模型仅生成单节点变形函数；宿主承担循环、seed 到 phase、信号默认值、拓扑与类壳。',
  }));
  const q4Repeats = q4.filter(record => record.group === 'q4-repeat' && expectedIds.has(record.caseId)).map(compact);
  const thinking = q9.filter(record => record.group === 'q9-thinking' && record.caseId === 'class-orbit').map(thinkingDetail);
  for (const record of q9.filter(record => record.group === 'q9-thinking' && record.caseId !== 'class-orbit')) {
    warnings.push(`${record.id} 不是预定 thinking 诊断题 class-orbit，未混入该诊断`);
  }
  return {
    comparisonVersion: 1, generatedAt: metadata.generatedAt || new Date().toISOString(),
    baselineDirectory: metadata.baselineDirectory ?? null, qwen9Directory: metadata.qwen9Directory ?? null,
    inputProvenance: '固定的合成人脸轮廓；不是实测真人数据',
    scope: '九个固定代码题的首轮同题对照；重复、修复、定向复测和单节点探索分别列示。',
    baselineCounts: { q4: counts(pairedCases.map(item => item.q4), 9), q9: counts(pairedCases.map(item => item.q9), 9) },
    layers, pairedCases,
    officialSamplingDiagnostic: {
      description: '看到原基线表现后追加的采样配置诊断，仅匹配 motion-face / builder-face / class-face；不是九题基线或预先全题重复。',
      groups: { q4: 'q4-official', q9: 'q9-official' },
      plannedOptions: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1 },
      q4: counts(officialPairs.map(item => item.q4), 3), q9: counts(officialPairs.map(item => item.q9), 3),
      pairedCases: officialPairs,
      interpretation: '4B 诊断是否执行由 9B 诊断结果决定，存在条件选择；缺失是未测。只在实际提示词和采样配置匹配时比较，不把该组替换原始首轮。',
    },
    q9ThinkingDiagnostic: {
      description: '原基线之后追加的 class-orbit 单题 thinking 诊断；不并入 q9-base，不作为同条件提升证据。',
      group: 'q9-thinking', caseId: 'class-orbit',
      plannedConfiguration: { profile: 'official coding thinking', think: true, timeoutSeconds: 240,
        options: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0, repeat_penalty: 1, num_predict: 4096 } },
      calls: thinking, counts: counts(thinking.length ? thinking : [thinkingDetail(undefined)], 1),
      interpretation: '思考模式、采样参数、输出预算和超时上限一起变化，只能描述这个组合配置。thinking 字符数可含超时前的部分流输出；出现思考文本不等于最终源码交付。',
    },
    q4Repeats: { description: '旧组追加重复，仅列示，不替代 q4-base', calls: q4Repeats, counts: counts(q4Repeats), distinctCases: new Set(q4Repeats.map(item => item.caseId)).size },
    q9Repairs: { description: '修复结果不覆盖首轮；累计时间包含同题基线与已执行修复调用的生成墙钟时间。', calls: repairs, cases: repairedCases, counts: counts(repairs),
      repairedCaseCount: repairedCases.length, casesWithSuccessfulRepair: repairedCases.filter(item => item.anyRepairPassed).length,
      cumulativeGenerationMedianSeconds: median(repairedCases.map(item => item.cumulativeGenerationSeconds)) },
    q9Verification: { description: '看到首轮结果后挑题的定向复测，不是预先安排的九题全面重复；不能作为无偏稳定率。', calls: verification, counts: counts(verification), distinctCases: new Set(verification.map(item => item.caseId)).size },
    q9Kernels: { description: '追加探索组，生成粒度更小；不属于九题基线。', calls: kernels, counts: counts(kernels), distinctCases: new Set(kernels.map(item => item.caseId)).size },
    warnings,
    limitations: [
      '成功指该次记录通过自动检查并被接纳，不代表实际艺术性或展览稳定性通过。',
      '缺调用记录为未测；已有候选但尚未完成 evaluator 也为未测，另注明待评估。它们都不计失败。',
      '生成超时、请求错误、输出截断单列未交付。没有执行的语义检查不能记作语义失败。',
      '墙钟时间是生成请求阶段，包含该请求记录的模型加载；不包含评估、排队、前端展示或整个多智能体流程。',
      '修复耗时单列，既有生成阶段时间不能被只报修复调用时间替代；未记录的耗时不推算。',
      '4B 与 9B 未必在相同日期或机器负载下执行；提示词、采样、上下文、输出预算与思考开关的差异需先检查。',
      '即使同属 Qwen3.5，单次小样本差异也不能全部归因于参数规模。定向复测有选择偏差。',
      'q9-thinking 是追加单题诊断：模式、采样、输出预算和超时一起变化，不能据此声称在相同条件下提升；思考字符和最终源码分别记录。',
      'task=smoke 的简单运行健康检查被排除，不作为九题能力或诊断成功样本。',
      '所有输入均为合成几何。本报告只读调用记录，不执行候选源码，不运行模型。',
    ],
  };
}

const resultCell = item => `${item.label} · ${seconds(item.wallSeconds)}`;
const countCell = item => `${item.passed}/3；失败 ${item.failed}，未交付 ${item.undelivered}，未测 ${item.untested}`;
function conditionLabel(item) {
  if (!item.bothRecorded) return '尚未成对';
  const prompt = item.promptsMatch === true ? '提示词相同' : item.promptsMatch === false ? '提示词不同' : '提示词未完整记录';
  const sampling = item.optionsMatch === true ? '选项相同' : item.optionsMatch === false
    ? `选项不同：${item.optionDifferences.map(option => `${option.option}=${JSON.stringify(option.q4)}→${JSON.stringify(option.q9)}`).join('；')}` : '选项部分未记录';
  return `${prompt}；${sampling}${item.transportChanged ? '；流式传输设置不同' : ''}`;
}

export function renderMarkdown(report) {
  const q4 = report.baselineCounts.q4, q9 = report.baselineCounts.q9;
  const lines = [
    '# Qwen3.5 4B / 9B：固定代码题对照', '',
    `生成时间：${report.generatedAt}。`, '',
    '**仅比较 motion / builder / class 的九个固定题。输入为合成人脸轮廓，不是实测真人。成功、失败、未交付和未测分别记录。**', '',
    `4B 首轮成功 ${q4.passed}/9，失败 ${q4.failed}，未交付 ${q4.undelivered}，未测 ${q4.untested}；9B 首轮成功 ${q9.passed}/9，失败 ${q9.failed}，未交付 ${q9.undelivered}，未测 ${q9.untested}。分母保持计划九题，未测并非失败。`, '',
    '## 首轮每层结果', '',
    '| 层级 | 4B 首轮 | 9B 首轮 | 4B 生成中位数 | 9B 生成中位数 |', '| --- | --- | --- | --- | --- |',
    ...report.layers.map(layer => `| ${layer.label} | ${countCell(layer.q4)} | ${countCell(layer.q9)} | ${seconds(layer.q4.generationMedianSeconds)} | ${seconds(layer.q9.generationMedianSeconds)} |`), '',
    '中位数仅使用已有调用中记录的生成墙钟时间，包含失败和未交付，不把未测填成零。每层固定三题，不能以剔除失败的方式缩小分母。', '',
    '## 首轮同题对照', '',
    '| 题目 | 4B | 9B | 请求条件核对 |', '| --- | --- | --- | --- |',
    ...report.pairedCases.map(pair => `| ${pair.caseId} · ${VARIANT_LABELS[pair.variant]} | ${md(resultCell(pair.q4))} | ${md(resultCell(pair.q9))} | ${md(conditionLabel(pair.conditions))} |`), '',
    '## 未通过、未交付与未测原因', '',
    '| 题目 | 模型组 | 状态 | 原因 |', '| --- | --- | --- | --- |',
    ...report.pairedCases.flatMap(pair => ['q4', 'q9'].filter(model => pair[model].status !== 'passed').map(model =>
      `| ${pair.caseId} | ${model === 'q4' ? '4B 首轮' : '9B 首轮'} | ${md(pair[model].label)} | ${md(pair[model].reasons.join('；') || '未提供具体错误')} |`)), '',
    '## 追加采样诊断：q4-official / q9-official', '',
    '**这是看到原基线问题后追加的三道 face 题配置诊断，不与 q4-base / q9-base 合并。4B 诊断是否执行取决于 9B 诊断结果，缺失记录保持未测。**', '',
    '计划设置为 temperature=0.7、top_p=0.8、top_k=20、min_p=0、presence_penalty=1.5、repeat_penalty=1；实际是否匹配以每条记录的 request 为准，思考开关、种子、上下文和输出预算也一并核对。', '',
    `4B 诊断成功 ${report.officialSamplingDiagnostic.q4.passed}/3，失败 ${report.officialSamplingDiagnostic.q4.failed}，未交付 ${report.officialSamplingDiagnostic.q4.undelivered}，未测 ${report.officialSamplingDiagnostic.q4.untested}；9B 诊断成功 ${report.officialSamplingDiagnostic.q9.passed}/3，失败 ${report.officialSamplingDiagnostic.q9.failed}，未交付 ${report.officialSamplingDiagnostic.q9.undelivered}，未测 ${report.officialSamplingDiagnostic.q9.untested}。`, '',
    '| 固定题 | 4B 诊断 | 9B 诊断 | 同配置核对 | 原因 |', '| --- | --- | --- | --- | --- |',
    ...report.officialSamplingDiagnostic.pairedCases.map(pair => `| ${pair.caseId} | ${md(resultCell(pair.q4))} | ${md(resultCell(pair.q9))} | ${md(conditionLabel(pair.conditions))} | ${md(['q4', 'q9'].filter(model => pair[model].status !== 'passed').map(model => `${model === 'q4' ? '4B' : '9B'}：${pair[model].reasons.join('；')}`).join(' / '))} |`), '',
    '## 9B Thinking：单题独立诊断', '',
    '**q9-thinking 只测 class-orbit，不并入 q9-base 严格比较。思考模式、采样、输出预算和超时一起变化，因此不是同条件提升证据。**', '',
    '诊断计划使用官方 coding thinking profile：think=true，temperature=0.6、top_p=0.95、top_k=20、min_p=0、presence_penalty=0、repeat_penalty=1，输出上限 4096 token，超时 240 秒。实际请求参数保留在 comparison.json；未记录的指标不按零补齐。', '',
    ...(report.q9ThinkingDiagnostic.calls.length ? [
      '| 调用 | 状态 | 生成墙钟时间 | Thinking 字符数 | 有最终源码 | 源码文本字符数 | 超时前部分正文字符数 | 原因 |', '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...report.q9ThinkingDiagnostic.calls.map(item => `| ${md(item.id)} | ${md(item.label)} | ${seconds(item.wallSeconds)} | ${item.thinkingChars ?? '未记录'} | ${item.hasFinalSource ? '是' : '否'} | ${item.sourceChars} | ${item.partialAnswerChars ?? '未记录'} | ${md(item.reasons.join('；') || '自动检查通过')} |`), '',
    ] : ['尚无 q9-thinking / class-orbit 调用记录，未测。', '']),
    'Thinking 字符数按现有记录取 metrics、完整原始响应或超时前部分流；不能当作 token 数。源码文本即使非空，也可能因截断而不构成最终交付；思考文本和部分正文都不作为 final source。', '',
    '## 9B 反馈修复：单独计时', '',
    '以下结果不覆盖首轮失败。“基线＋累计修复”包括同题已经执行的全部修复请求；若任一耗时缺失，留空，不推算。评估执行时间不混入模型生成时间。', '',
    ...(report.q9Repairs.calls.length ? [
      '| 修复调用 | 状态 | 首轮生成 | 本次修复生成 | 基线＋本次修复 | 基线＋累计修复 | 原因 |', '| --- | --- | --- | --- | --- | --- | --- |',
      ...report.q9Repairs.calls.map(item => `| ${md(item.id)} | ${md(item.label)} | ${seconds(item.baselineGenerationSeconds)} | ${seconds(item.repairGenerationSeconds)} | ${seconds(item.baselinePlusThisRepairSeconds)} | ${seconds(item.baselinePlusCumulativeRepairsSeconds)} | ${md(item.reasons.join('；') || '自动检查通过')} |`), '',
      `已修复 ${report.q9Repairs.repairedCaseCount} 个不同题目，其中 ${report.q9Repairs.casesWithSuccessfulRepair} 个至少一次修复成功。所选修复题目的“首轮＋累计修复”时间中位数为 ${seconds(report.q9Repairs.cumulativeGenerationMedianSeconds)}。`, '',
    ] : ['尚无 q9-repair 记录，未测。', '']),
    '## 9B 定向复测', '',
    '**这是看到首轮结果后挑题的 q9-verify，不是预先安排的全九题重复。不得把这一组直接解释为整体稳定率，也不替代首轮。**', '',
    ...additionalTable(report.q9Verification.calls), '',
    '## 旧 4B 重复组', '',
    'q4-repeat 仅提供额外观察；不与 q4-base 合并计算首轮通过数。', '',
    ...additionalTable(report.q4Repeats.calls), '',
    '## 9B 单节点探索', '',
    '如出现 q9-kernel，它属于追加探索。模型仅写单节点变形函数，宿主承担循环、seed 到 phase、信号默认值、拓扑和类壳；不计为完整运动函数或完整类通过。', '',
    ...additionalTable(report.q9Kernels.calls), '',
    '## 测量范围', '',
    ...report.limitations.map(item => `- ${item}`), '',
    ...(report.warnings.length ? ['## 数据提醒', '', ...report.warnings.map(item => `- ${md(item)}`), ''] : []),
    `4B 数据目录：\`${report.baselineDirectory ?? '内存输入'}\`。`, '',
    `9B 数据目录：\`${report.qwen9Directory ?? '内存输入'}\`。`, '',
  ];
  return `${lines.join('\n')}\n`;
}

function additionalTable(calls) {
  if (!calls.length) return ['尚无调用记录，未测。'];
  return ['| 调用 | 题目 | 第几次 | 状态 | 本次生成耗时 | 原因 |', '| --- | --- | --- | --- | --- | --- |',
    ...calls.map(item => `| ${md(item.id)} | ${md(item.caseId)} | ${md(item.repeat ?? '未记录')} | ${md(item.label)} | ${seconds(item.wallSeconds)} | ${md(item.reasons.join('；') || '自动检查通过')} |`)];
}

async function readRecords(directory, warnings) {
  let files;
  try { files = await readdir(directory); }
  catch (error) {
    if (error.code === 'ENOENT') { warnings.push(`${directory} 尚不存在，相关样例记为未测`); return []; }
    throw error;
  }
  const records = [];
  for (const file of files.filter(name => name.endsWith('.json') && !['summary.json', 'comparison.json'].includes(name) && !name.startsWith('environment')).sort()) {
    try {
      const value = JSON.parse(await readFile(join(directory, file), 'utf8'));
      if (typeof value?.id === 'string' && typeof value?.caseId === 'string') records.push({ ...value, file });
    } catch (error) { warnings.push(`${file} 读取失败，未计作模型失败：${error.message}`); }
  }
  return records;
}

export async function main(argv = process.argv.slice(2)) {
  // Optional arguments: new 9B directory, then the historical 4B directory.
  const qwen9Directory = resolve(argv[0] || QWEN9_DIRECTORY);
  const baselineDirectory = resolve(argv[1] || BASELINE_DIRECTORY);
  const warnings = [];
  const q4 = await readRecords(baselineDirectory, warnings);
  const q9 = await readRecords(qwen9Directory, warnings);
  const comparison = buildComparison(q4, q9, { baselineDirectory, qwen9Directory, warnings });
  await mkdir(qwen9Directory, { recursive: true });
  for (const [name, contents] of [['comparison.json', `${JSON.stringify(comparison, null, 2)}\n`], ['COMPARISON.md', renderMarkdown(comparison)]]) {
    const temporary = join(qwen9Directory, `${name}.${process.pid}.tmp`);
    await writeFile(temporary, contents, 'utf8');
    await rename(temporary, join(qwen9Directory, name));
  }
  console.log(JSON.stringify({ directory: qwen9Directory, q4: comparison.baselineCounts.q4, q9: comparison.baselineCounts.q9,
    samplingDiagnostic: { q4: comparison.officialSamplingDiagnostic.q4, q9: comparison.officialSamplingDiagnostic.q9 },
    thinkingDiagnostic: comparison.q9ThinkingDiagnostic.counts,
    repairs: comparison.q9Repairs.calls.length, targetedVerifications: comparison.q9Verification.calls.length, kernels: comparison.q9Kernels.calls.length,
    files: ['COMPARISON.md', 'comparison.json'] }, null, 2));
  return comparison;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
