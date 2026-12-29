import { getCase } from './cases.mjs';

/** Separate exploratory group. A passing kernel is NOT a model-written class,
 *  topology, or complete 32-point motion program. Keep its results separate from
 *  the original twelve cases. No live observations or model calls are used here.
 */
const FACE_CASE = getCase('motion-face');
const SYSTEM_PROMPT = 'Write one short pure mathematical JavaScript function, at most 20 lines. Return only source, no markdown or explanation. Math methods are allowed. No imports, exports, I/O, global state, randomness, loops, arrays, classes, timers or eval. Implement a real point-deformation algorithm, not parameters or a preset name.';

const COMMON = `Write exactly function deform({x,y,time,phase,pullX,pullY}) { ... } returning one plain object {x: newX, y: newY} with finite numbers. This is ONE point of a SYNTHETIC 32-point face-like contour, not a real person's face. The host calls your function for every point, supplies finite inputs, converts the artwork seed into phase, fills in zero signals, and provides the class shell. You do not write the host loop.
x,y are the original point coordinates, normally within [-0.7,0.7]. time is absolute seconds, phase is a finite angle in radians, pullX and pullY are in [-1,1]. Use the provided x,y as the base; shifting the input point must shift the output with it. Same inputs must return exactly the same point. Motion must continue when pullX=pullY=0. Changing time changes the point; changing phase changes the point. Both pullX and pullY must affect their corresponding output coordinate. Never accumulate state. Keep neutral displacement small (at most 0.05), and keep total Euclidean displacement from the original point at most 0.08 even with nonzero pull signals. Do not clamp the original point to a fixed unrelated shape. Use gentle, bounded motion. Output the complete function in no more than 20 lines.`;

const TASKS = [
  {
    id: 'kernel-breath',
    title: '探索 · 单节点轻呼吸',
    kernelTheme: 'breath',
    instruction: 'Let the contour gently expand and contract around its center, like a very thin membrane breathing. Preserve its basic outline. The breathing rhythm uses time and phase, while small horizontal and vertical pulls gently displace the point.',
  },
  {
    id: 'kernel-ripple',
    title: '探索 · 单节点细波纹',
    kernelTheme: 'ripple',
    instruction: 'Pass a fine, slow ripple through the contour. The ripple should depend on the input point position, so different points can move differently; avoid merely translating every point by the same oscillation. Time advances the ripple and phase offsets its rhythm. Small horizontal and vertical pulls also affect the point.',
  },
  {
    id: 'kernel-shear',
    title: '探索 · 单节点缓慢剪切',
    kernelTheme: 'shear',
    instruction: 'Gently shear the contour back and forth: points higher and lower on the outline should have different horizontal motion, while the outline remains recognisable. Use a slow time-varying rhythm affected by phase. Small horizontal and vertical pulls also affect the point. Keep the deformation slight and bounded.',
  },
];

export const KERNEL_CASES = Object.freeze(TASKS.map(task => Object.freeze({
  ...FACE_CASE,
  ...task,
  task: 'motion',
  variant: 'face',
  group: 'exploratory-kernel',
  generationUnit: 'single-point-deformation',
  assessmentScope: 'single-point function inside developer-authored motion loop; not a model-written class or topology',
  themeAssessment: 'qualitative only; existing evaluator checks face fidelity and functional dependencies, not stylistic distinction',
  hostResponsibilities: ['32-point loop', 'seed-to-phase', 'signal defaults', 'fixed motion entry point', 'class shell'],
  systemPrompt: SYSTEM_PROMPT,
  prompt: `${COMMON}\nArt task: ${task.instruction}`,
  budget: { maxOutputTokens: 768, numCtx: 8192 },
})));

/** Embed the candidate bytes unchanged. Record BOTH source and return value.
 *  No fence removal, identifier substitution, syntax repair, clamping or result
 *  correction happens here. Invalid candidate source must fail evaluation.
 */
export function wrapKernel(source) {
  if (typeof source !== 'string') throw new TypeError('Kernel source must be a string');
  return `function motion({time,seed,signals={},face}) {
${source}
  const hostPhase=(seed%997)/997*Math.PI*2+(signals.phase??0)*(signals.coupling??0)*0.25;
  const hostPullX=signals.pullX??0;
  const hostPullY=signals.pullY??0;
  return face.map(point=>deform({
    x:point.x,y:point.y,time,phase:hostPhase,pullX:hostPullX,pullY:hostPullY
  }));
}`;
}

/** Developer-written controls only. Never append these to model prompts. */
export function referenceKernel(id) {
  const controls = {
    'kernel-breath': `function deform({x,y,time,phase,pullX,pullY}) {
  const expansion=0.03*Math.sin(time*0.32+phase);
  return {x:x+x*expansion+pullX*0.014,y:y+y*expansion+pullY*0.014};
}`,
    'kernel-ripple': `function deform({x,y,time,phase,pullX,pullY}) {
  const wave=time*0.28+phase;
  return {x:x+0.018*Math.sin(y*7+wave)+pullX*0.014,
    y:y+0.014*Math.cos(x*6-wave)+pullY*0.014};
}`,
    'kernel-shear': `function deform({x,y,time,phase,pullX,pullY}) {
  const shear=0.045*Math.sin(time*0.23+phase);
  return {x:x+y*shear+pullX*0.014,y:y+pullY*0.014};
}`,
  };
  const source = controls[id];
  if (!source) throw new Error(`Unknown exploratory kernel: ${id}`);
  return source;
}
