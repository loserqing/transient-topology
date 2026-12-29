import { FEATURE_GROUPS, validateFacialFeatures } from '../../shared/facial-features.js';
import { compileProgram, FAMILIES } from '../generation/index.js';
import { drawGeometry, paletteFor } from '../drawing.js';

const clamp = n => Math.max(0, Math.min(1, n));
const mix = (a, b, t) => t <= 0 ? a : t >= 1 ? b : a + (b - a) * t;
const ramp = n => { const t = clamp(n); return t < .12 ? t * t / (.24 * .88)
  : t > .88 ? 1 - (1 - t) ** 2 / (.24 * .88) : (t - .06) / .88; };
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

/** Source indices come from the compiler. This display never invents a second
 * topology, nor claims that the authored mechanism is a detected face mesh. */
export function createFacialFormation({ artifact, work, framing, width = 580, height = 580 }) {
  try {
    const features = validateFacialFeatures(artifact?.facialFeatures);
    if (!features || !work?.graph || !framing?.solo || ![width, height].every(n => Number.isFinite(n) && n > 0)) return null;
    const compiled = compileProgram(artifact.program, { seed: artifact.seed ?? work.seed,
      face: artifact.face, facialFeatures: features, compilerVersion: artifact.compilerVersion === undefined ? 2 : artifact.compilerVersion,
      inherited: artifact.inherited || [], provenance: artifact.provenance });
    if (JSON.stringify(compiled.create().graph) !== JSON.stringify(work.graph)) return null;
    const mapping = work.graph.facialMapping;
    if (!mapping?.groups?.length) return null;
    const final = compiled.create().geometry(), solo = framing.solo;
    const region = solo.region || { x: 18, y: 18, width: width - 36, height: height - 124 };
    const facePlacement = { x: region.x + region.width / 2, y: region.y + region.height / 2,
      size: Math.min(region.width, region.height) * .64 };
    const nodes = new Map(final.nodes.map(node => [node.id, node]));
    const guides = mapping.groups.flatMap(group => group.sourceIndices.map((sourceIndex, i) => {
      const targetId = group.nodeIds[i], point = features.points[sourceIndex];
      if (!nodes.has(targetId) || !point) throw new Error('Missing facial attachment');
      return { group: group.id, sourceIndex, targetId,
        x: (facePlacement.x + point[0] * facePlacement.size - solo.x) / solo.size,
        y: (facePlacement.y + point[1] * facePlacement.size - solo.y) / solo.size };
    }));
    // Cross-region inputs really share an output joint. Their mean is only a
    // staging position for this explanation; the final joint is the compiled one.
    const merges = [...new Set(guides.map(guide => guide.targetId))].map(targetId => {
      const sources = guides.filter(guide => guide.targetId === targetId);
      return { targetId, sourceIndices: sources.map(source => source.sourceIndex),
        x: sources.reduce((sum, source) => sum + source.x, 0) / sources.length,
        y: sources.reduce((sum, source) => sum + source.y, 0) / sources.length };
    });
    const family = FAMILIES.find(item => item.id === artifact.program.family);
    return freeze({ kind: 'facial', duration: 4.8, width, height, seed: compiled.seed,
      features, mapping: structuredClone(mapping), final, guides, merges, facePlacement,
      framing: structuredClone(solo), ruleLabel: `${family.title} / ${artifact.program.variant}` });
  } catch { return null; }
}

export function sampleFacialFormation(plan, elapsed = 0) {
  const time = Math.max(0, Number.isFinite(elapsed) ? elapsed : 0);
  const common = { done: time >= plan.duration, progress: clamp(time / plan.duration) };
  if (plan.mapping.version >= 2) return sampleCollapse(plan, time, common);
  if (time < 1) return { ...common, stage: 'observation', label: '读取面部结构 · 478 点',
    detail: '眼、眉、鼻、内外唇与轮廓来自本次检测；坐标统一缩放，保留五官比例。',
    scan: clamp(time / .7), faceOpacity: 1, selected: false };
  if (time < 1.8) return { ...common, stage: 'selection', label: '提取五官关节 · 22 点',
    detail: '双眼、双眉、鼻与内外唇选出 22 个实测点，保留组内位置和连接。',
    scan: 1, faceOpacity: 1, selected: true };
  if (time < 4.15) {
    const amount = ramp((time - 1.8) / 2.1), x = ramp(amount * 2), y = ramp(amount * 2 - 1);
    const sources = new Map(plan.guides.map(guide => [guide.targetId, guide]));
    const nodes = plan.final.nodes.map(node => {
      const source = sources.get(node.id);
      return source ? { ...node, x: mix(source.x, node.x, x), y: mix(source.y, node.y, y) } : node;
    });
    return { ...common, stage: 'mapping', label: '五官装配 · 逐轴锁定',
      detail: `22 个五官节点连接为子机构，并挂接到 ${plan.ruleLabel}；面部形状决定子机构的实际几何。`,
      frame: { ...plan.final, nodes }, frameOpacity: clamp((time - 1.8) / .25),
      scan: 1, faceOpacity: 1 - amount, selected: true, guides: plan.guides, mappingProgress: amount };
  }
  return { ...common, stage: 'ready', label: '装配完成 · 本轮小样',
    detail: '实测五官节点已成为小样的一部分，保持同一份节点、连接与机械运动进入 C 屏。',
    frame: plan.final, frameOpacity: 1, faceOpacity: 0 };
}

function sampleCollapse(plan, time, common) {
  const selected = plan.guides.length, outputs = plan.merges.length;
  if (time < .85) return { ...common, stage: 'observation', label: '读取本次观测 · 478 点',
    detail: '五官点位只在采样阶段呈现，随后转为构形规则。',
    scan: clamp(time / .65), faceOpacity: 1, selected: false };
  if (time < 1.45) return { ...common, stage: 'selection', label: `跨区取样 · ${selected} 点`,
    detail: '把眼、眉、鼻与口部的取样点交叉配对，拆开原有五官轮廓。',
    scan: 1, faceOpacity: 1, selected: true };
  const byTarget = new Map(plan.merges.map(merge => [merge.targetId, merge]));
  if (time < 2.65) {
    const amount = ramp((time - 1.45) / 1.05);
    return { ...common, stage: 'collapse', label: `跨区归并 · ${selected} → ${outputs}`,
      detail: '配对距离、方向和相对深度经过量化，合并为机械关节；原来的眼形与唇形在这里消失。',
      scan: 1, faceOpacity: Math.max(0, 1 - amount * 3), selected: true,
      mergeProgress: amount, points: plan.guides.map(guide => {
        const target = byTarget.get(guide.targetId);
        return { ...guide, x: mix(guide.x, target.x, amount), y: mix(guide.y, target.y, amount) };
      }) };
  }
  if (time < 4.15) {
    const amount = ramp((time - 2.65) / 1.25), x = ramp(amount * 2), y = ramp(amount * 2 - 1);
    const nodes = plan.final.nodes.map(node => {
      const source = byTarget.get(node.id);
      return source ? { ...node, x: mix(source.x, node.x, x), y: mix(source.y, node.y, y) } : node;
    });
    return { ...common, stage: 'mapping', label: '逻辑装配 · 逐轴锁定',
      detail: `量化值决定杆长、轴向和接入位置；${outputs} 个关节融入 ${plan.ruleLabel} 的连接结构。`,
      frame: { ...plan.final, nodes }, frameOpacity: clamp((time - 2.65) / .2),
      faceOpacity: 0, mappingProgress: amount };
  }
  return { ...common, stage: 'ready', label: '坍缩完成 · 本轮小样',
    detail: '原始五官已归并成机械连接；同一份抽象结构与运动将进入 C 屏。',
    frame: plan.final, frameOpacity: 1, faceOpacity: 0 };
}

function drawMeasuredFace(ctx, plan, state, visualStyle) {
  const colors = paletteFor(plan.seed, visualStyle), mono = visualStyle === 'mono';
  const { x, y, size } = plan.facePlacement;
  const points = plan.features.points, point = i => [x + points[i][0] * size, y + points[i][1] * size];
  ctx.save(); ctx.globalAlpha = state.faceOpacity;
  // Full cloud is evidence during sampling only; B keeps no continuously running mesh.
  if (!state.selected) {
    ctx.fillStyle = mono ? '#777777' : '#51758d'; ctx.globalAlpha *= .45;
    for (let i = 0; i < Math.ceil(points.length * state.scan); i++) {
      const [px, py] = point(i); ctx.fillRect(px - .7, py - .7, 1.4, 1.4);
    }
    ctx.globalAlpha = state.faceOpacity;
  }
  for (const group of FEATURE_GROUPS) {
    ctx.strokeStyle = group.id === 'oval' ? mono ? '#888888' : '#627985' : colors[group.id.includes('Lips') ? 2 : group.id === 'nose' ? 3 : 0];
    ctx.lineWidth = group.id === 'oval' ? .8 : 1.25;
    ctx.globalAlpha = state.faceOpacity * (state.selected ? .35 : 1);
    ctx.beginPath();
    const visible = Math.ceil(group.indices.length * state.scan);
    group.indices.slice(0, visible).forEach((id, i) => { const [px, py] = point(id); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    if (group.closed && state.scan === 1) ctx.closePath(); ctx.stroke();
  }
  if (state.selected) {
    ctx.globalAlpha = state.faceOpacity;
    for (const group of plan.mapping.groups) {
      ctx.strokeStyle = plan.mapping.version >= 2 ? colors[0] : colors[group.id.includes('Lips') ? 2 : group.id === 'nose' ? 3 : 1];
      ctx.lineWidth = 1.5; ctx.beginPath();
      if (plan.mapping.version < 2) {
        group.sourceIndices.forEach((id, i) => { const [px, py] = point(id); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
        if (group.closed) ctx.closePath(); ctx.stroke();
      }
      for (const id of group.sourceIndices) { const [px, py] = point(id); ctx.fillStyle = colors[0]; ctx.fillRect(px - 2.5, py - 2.5, 5, 5); }
    }
  }
  ctx.restore();
}

export function drawFacialFormation(ctx, plan, elapsed = 0, { visualStyle, background } = {}) {
  const colors = paletteFor(plan.seed, visualStyle);
  const state = sampleFacialFormation(plan, elapsed);
  if (state.frame) drawGeometry(ctx, state.frame, { ...plan.framing, time: 0, seed: plan.seed,
    fibers: 8, opacity: state.frameOpacity, visualStyle, background });
  if (state.faceOpacity > 0) drawMeasuredFace(ctx, plan, state, visualStyle);
  if (state.points) {
    const { x, y, size } = plan.framing;
    ctx.save(); ctx.lineWidth = .9;
    for (const merge of plan.merges) {
      const pair = state.points.filter(point => point.targetId === merge.targetId);
      ctx.strokeStyle = colors[0]; ctx.globalAlpha = .38 * (1 - state.mergeProgress);
      ctx.beginPath(); pair.forEach((point, i) => i ? ctx.lineTo(x + point.x * size, y + point.y * size)
        : ctx.moveTo(x + point.x * size, y + point.y * size)); ctx.stroke();
      ctx.fillStyle = colors[3]; ctx.globalAlpha = 1;
      for (const point of pair) ctx.fillRect(x + point.x * size - 2.2, y + point.y * size - 2.2, 4.4, 4.4);
    }
    ctx.restore();
  }
  return { stage: state.stage, label: state.label, detail: state.detail, done: state.done };
}
