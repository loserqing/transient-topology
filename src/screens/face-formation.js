import { faceMapping } from '../../shared/face-mapping.js';
import { validateFace, validateProgram, FAMILIES } from '../generation/index.js';
import { buildTopology } from '../generation/topology.js';
import { GeometryWork, prepareGraph } from '../generation/work.js';
import { drawGeometry, paletteFor } from '../drawing.js';
import { createFacialFormation, sampleFacialFormation, drawFacialFormation } from './facial-formation.js';

const clamp = n => Math.max(0, Math.min(1, n));
const copy = value => JSON.parse(JSON.stringify(value));
const mix = (a, b, t) => a + (b - a) * t;
const ramp = value => {
  const t = clamp(value);
  // Short, fixed acceleration and braking around a constant-speed traverse.
  return t < .12 ? t * t / (.24 * .88) : t > .88
    ? 1 - (1 - t) ** 2 / (.24 * .88) : (t - .06) / .88;
};
const freeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
};

/** A bounded explanation of the actual compiler, not a second face generator.
 * The two inputs stay distinct: measured contour and an independently selected
 * rule graph. A contour point is reused modulo 32 by prepareGraph; inherited
 * material is not remapped. Never imply that all graph nodes are face landmarks.
 * No mutation of the supplied work, no photos, model calls or retained clocks.
 */
export function createFaceFormation({ artifact, work, framing, width = 580, height = 580 } = {}) {
  if (artifact?.facialFeatures != null) return createFacialFormation({ artifact, work, framing, width, height });
  try {
    const face = validateFace(artifact?.face);
    if (!face.length || !work?.graph || !framing?.solo
      || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const program = validateProgram(artifact.program);
    const seed = artifact.seed ?? work.seed, inherited = artifact.inherited || [];
    const topology = buildTopology(program);
    const inputs = { seed, inherited, openness: program.openness };
    const mapped = prepareGraph(topology, { ...inputs, face });
    // Refuse to illustrate an unrelated / stale artifact with convincing data.
    if (JSON.stringify(mapped) !== JSON.stringify(work.graph)) return null;
    const neutral = prepareGraph(topology, { ...inputs, face: [] });
    const baseline = new GeometryWork(neutral, { seed, tempo: work.tempo }).geometry();
    const final = new GeometryWork(mapped, { seed, tempo: work.tempo }).geometry();
    const mapping = faceMapping(face, program.openness);
    const xs = face.map(point => point.x), ys = face.map(point => point.y);
    const measuredRatio = (Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys));
    const ruleOrigin = artifact.provenance?.type === 'model' ? '模型规则'
      : artifact.provenance?.type === 'rehearsal' ? '演示规则' : '本轮规则';
    const family = FAMILIES.find(entry => entry.id === program.family);
    return freeze({ duration: 4.8, width, height, seed, face: copy(face),
      outline: copy(mapping.descriptor.outline), mapping, measuredRatio, baseline, final,
      framing: copy(framing.solo), program: copy(program),
      mappedNodeCount: topology.nodes.length, inheritedCount: inherited.length,
      ruleLabel: `${ruleOrigin} · ${family.title} / ${program.variant}` });
  } catch {
    // Missing or invalid observations must skip, never fabricate a face.
    return null;
  }
}

function lockedFrame(plan, progress) {
  const x = ramp(progress * 2), y = ramp(progress * 2 - 1);
  const nodes = plan.final.nodes.map((node, index) => ({ ...node,
    x: mix(plan.baseline.nodes[index].x, node.x, x),
    y: mix(plan.baseline.nodes[index].y, node.y, y),
    rotation: mix(plan.baseline.nodes[index].rotation || 0, node.rotation || 0, progress),
  }));
  const orbits = plan.final.orbits.map((orbit, index) => {
    const old = plan.baseline.orbits[index];
    return { ...orbit, x: mix(old.x, orbit.x, x), y: mix(old.y, orbit.y, y),
      rx: mix(old.rx, orbit.rx, x), ry: mix(old.ry, orbit.ry, y) };
  });
  return { ...plan.final, nodes, orbits };
}

/** Pure sample, also used to verify the last pose against the production class.
 * Intermediate node travel is an assembly diagram, not a simulated face mesh.
 */
export function sampleFaceFormation(plan, elapsed = 0) {
  if (plan.kind === 'facial') return sampleFacialFormation(plan, elapsed);
  const time = Math.max(0, Number.isFinite(elapsed) ? elapsed : 0);
  const common = { done: time >= plan.duration, progress: clamp(time / plan.duration) };
  if (time < .95) return { ...common, stage: 'observation', label: '读取本次轮廓 · 32 点',
    detail: '来自 A 屏的轮廓采样；不补画眼、鼻、嘴。',
    outline: plan.face, outlineScale: 1, scan: clamp(time / .68), outlineOpacity: 1 };
  if (time < 1.9) {
    const amount = ramp((time - .95) / .72);
    return { ...common, stage: 'normalization', label: '轮廓归一 · 保留宽高比例',
      detail: `测得宽高比 ${plan.measuredRatio.toFixed(2)}；平移与统一缩放，不改变脸型比例。`,
      outline: plan.face.map((point, index) => ({ x: mix(point.x, plan.outline[index].x, amount),
        y: mix(point.y, plan.outline[index].y, amount) })),
      outlineScale: 1, scan: 1, outlineOpacity: 1 };
  }
  if (time < 2.85) {
    const amount = ramp((time - 1.9) / .60);
    return { ...common, stage: 'rule', label: plan.ruleLabel,
      detail: `${plan.mappedNodeCount} 个规则节点${plan.inheritedCount ? ` + ${plan.inheritedCount} 个继承节点` : ''}；节点数量与连接由规则决定。`,
      outline: plan.outline, outlineScale: mix(1, .26, amount),
      outlineOffset: amount, outlineOpacity: 1, scan: 1,
      frame: plan.baseline, frameOpacity: amount, frameScale: .86 };
  }
  if (time < 4.15) {
    const amount = ramp((time - 2.85) / 1.08);
    return { ...common, stage: 'mapping', label: '写入比例与轮廓 · 逐轴锁定',
      detail: '宽高调整机构比例；32 点轮廓循环复用为节点微偏移。',
      frame: lockedFrame(plan, amount), frameOpacity: 1, frameScale: mix(.86, 1, amount),
      outline: plan.outline, outlineScale: .26, outlineOffset: 1,
      outlineOpacity: 1 - amount, scan: 1, mappingProgress: amount,
      // These are transient explanatory guides, never graph edges. They use
      // the compiler's real modulo-32 lookup and exclude inherited material.
      guides: [0, Math.floor(plan.mappedNodeCount / 3), Math.floor(plan.mappedNodeCount * 2 / 3)]
        .map(index => ({ targetIndex: index, targetId: plan.final.nodes[index].id, sourceIndex: index % 32 })) };
  }
  return { ...common, stage: 'ready', label: '映射完成 · 本轮小样',
    detail: '同一份构形、节点、连接与机械时钟，随后进入 C 屏。',
    frame: plan.final, frameOpacity: 1, frameScale: 1 };
}

function outlinePlacement(plan, state) {
  const region = plan.framing.region || { x: 18, y: 18, width: plan.width - 36, height: plan.height - 124 };
  const unit = Math.min(region.width, region.height) * .40;
  const offset = state.outlineOffset || 0;
  const x = mix(region.x + region.width / 2, region.x + 66, offset);
  const y = mix(region.y + region.height / 2, region.y + 66, offset);
  const scale = unit * state.outlineScale;
  return { x, y, scale, offset };
}

function drawOutline(ctx, plan, state, visualStyle) {
  const colors = paletteFor(plan.seed, visualStyle), mono = visualStyle === 'mono';
  const { x, y, scale, offset } = outlinePlacement(plan, state);
  const points = state.outline.map(point => ({ x: x + point.x * scale, y: y + point.y * scale }));
  const minX = Math.min(...points.map(p => p.x)), maxX = Math.max(...points.map(p => p.x));
  const minY = Math.min(...points.map(p => p.y)), maxY = Math.max(...points.map(p => p.y));
  ctx.save(); ctx.globalAlpha = state.outlineOpacity;
  ctx.lineWidth = .8; ctx.strokeStyle = mono ? '#555555' : '#356180'; ctx.setLineDash([3, 5]);
  ctx.beginPath(); ctx.moveTo(x, minY - 16); ctx.lineTo(x, maxY + 16);
  ctx.moveTo(minX - 16, y); ctx.lineTo(maxX + 16, y); ctx.stroke(); ctx.setLineDash([]);
  const count = Math.min(32, Math.ceil(state.scan * 32));
  ctx.strokeStyle = colors[0]; ctx.lineWidth = 1.4; ctx.beginPath();
  points.slice(0, count).forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
  if (count === 32) ctx.closePath(); ctx.stroke();
  points.slice(0, count).forEach((point, index) => {
    const size = index % 4 === 0 ? 4.8 : 2.6;
    ctx.fillStyle = index % 4 === 0 ? colors[3] : colors[0];
    ctx.fillRect(point.x - size / 2, point.y - size / 2, size, size);
  });
  if (!offset) {
    ctx.strokeStyle = mono ? '#888888' : colors[1]; ctx.lineWidth = 1;
    ctx.strokeRect(minX - 12, minY - 12, maxX - minX + 24, maxY - minY + 24);
    ctx.fillStyle = mono ? '#aaaaaa' : '#abbac5'; ctx.font = '12px monospace'; ctx.textAlign = 'center';
    ctx.fillText(state.stage === 'normalization' ? `W/H ${plan.measuredRatio.toFixed(2)}` : 'CONTOUR / 32', x, maxY + 34);
    if (state.stage === 'observation' && state.scan < 1) {
      const scanY = mix(minY, maxY, state.scan);
      ctx.strokeStyle = colors[3]; ctx.beginPath(); ctx.moveTo(minX - 18, scanY); ctx.lineTo(maxX + 18, scanY); ctx.stroke();
    }
  }
  ctx.restore();
}

function framePlacement(plan, state) {
  const framing = plan.framing, region = framing.region;
  const centerX = region ? region.x + region.width / 2 : plan.width / 2;
  const centerY = region ? region.y + region.height / 2 : (plan.height - 88) / 2;
  return { ...framing,
    x: centerX + (framing.x - centerX) * state.frameScale,
    y: centerY + (framing.y - centerY) * state.frameScale,
    size: framing.size * state.frameScale };
}

function drawMappingGuides(ctx, plan, state, visualStyle) {
  const colors = paletteFor(plan.seed, visualStyle);
  const outline = outlinePlacement(plan, state), frame = framePlacement(plan, state);
  ctx.save(); ctx.lineWidth = 1; ctx.setLineDash([4, 5]);
  state.guides.forEach((guide, index) => {
    const point = state.outline[guide.sourceIndex], node = state.frame.nodes[guide.targetIndex];
    const start = { x: outline.x + point.x * outline.scale, y: outline.y + point.y * outline.scale };
    const end = { x: frame.x + node.x * frame.size, y: frame.y + node.y * frame.size };
    const elbow = mix(start.x, end.x, .40 + index * .12);
    ctx.globalAlpha = (1 - state.mappingProgress) * .44;
    ctx.strokeStyle = colors[index === 1 ? 3 : 1];
    ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(elbow, start.y);
    ctx.lineTo(elbow, end.y); ctx.lineTo(end.x, end.y); ctx.stroke();
    ctx.globalAlpha = (1 - state.mappingProgress) * .85;
    ctx.fillStyle = colors[3]; ctx.fillRect(end.x - 2.2, end.y - 2.2, 4.4, 4.4);
  });
  ctx.restore();
}

/** Caller owns background, identity mark and visible-time clock. At completion
 * this is exactly the existing B renderer, framing and time-zero geometry.
 */
export function drawFaceFormation(ctx, plan, elapsed = 0, { visualStyle, background } = {}) {
  if (plan.kind === 'facial') return drawFacialFormation(ctx, plan, elapsed, { visualStyle, background });
  const state = sampleFaceFormation(plan, elapsed);
  if (state.frame) {
    drawGeometry(ctx, state.frame, { ...framePlacement(plan, state), time: 0, seed: plan.seed,
      fibers: 8, opacity: state.frameOpacity, visualStyle, background });
  }
  if (state.guides && state.mappingProgress < 1) drawMappingGuides(ctx, plan, state, visualStyle);
  if (state.outline && state.outlineOpacity > 0) drawOutline(ctx, plan, state, visualStyle);
  return { stage: state.stage, label: state.label, detail: state.detail, done: state.done };
}
