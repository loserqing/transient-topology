import { evaluateCandidate } from './evaluator.mjs';
import { CandidateRuntime } from './runtime-lib.mjs';
import { wrapKernel } from './kernels.mjs';
import { validateGeometry } from '../src/contract.js';

/** The original source is embedded unchanged; host looping is never credited to it. */
export async function evaluateKernel({ source, caseSpec }) {
  const started = performance.now();
  const wrapped = wrapKernel(source);
  const result = await evaluateCandidate({ source: wrapped, caseSpec });
  result.metrics.capabilityScope = 'single-node-kernel-with-host-loop';
  result.metrics.previewGeometryOrigin = 'model point deformation; host loop, seed-to-phase, geometry, graph and class shell';
  result.metrics.hostResponsibilities = [...caseSpec.hostResponsibilities];
  result.metrics.themeAssessment = 'qualitative-only; no automatic artistic-style acceptance';
  const lines = source.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  result.metrics.kernelSourceLines = lines.length;
  result.checks.push({ name: 'kernel_source_line_budget', passed: lines.length <= 20, detail: `${lines.length} raw source lines; maximum 20` });
  if (lines.length > 20) {
    result.passed = false;
    result.errors.push('kernel_source_line_budget: Raw kernel source exceeds 20 lines');
  }
  if (!result.passed) {
    result.metrics.elapsedMs = performance.now() - started;
    return result;
  }

  let runtime;
  let phase = 'kernel_displacement_budget';
  let tested = 0;
  let maxNeutral = 0, maxTotal = 0, xResponse = 0, yResponse = 0;
  try {
    runtime = await CandidateRuntime.create(wrapped, caseSpec);
    const cache = new Map();
    for (const seed of [1, 42, 0xffffffff]) {
      for (const time of [0, 0.8, 7.25, 31.4, 3600, 86400]) {
        const grid = new Map();
        for (const pullX of [-1, 0, 1]) for (const pullY of [-1, 0, 1]) {
          const input = { seed, time, dt: 0, face: caseSpec.face, signals: { pullX, pullY, coupling: 0, phase: 0 } };
          const geometry = validateGeometry(runtime.frame(input));
          tested++;
          grid.set(`${pullX}:${pullY}`, geometry);
          for (let i = 0; i < geometry.nodes.length; i++) {
            const point = geometry.nodes[i], origin = caseSpec.face[i];
            const distance = Math.hypot(point.x - origin.x, point.y - origin.y);
            maxTotal = Math.max(maxTotal, distance);
            if (pullX === 0 && pullY === 0) maxNeutral = Math.max(maxNeutral, distance);
            if (distance > 0.08 + 1e-7) throw new Error(`Displacement ${distance.toFixed(6)} exceeds 0.08 at seed=${seed}, time=${time}, pull=(${pullX},${pullY}), node=${i}`);
            if (pullX === 0 && pullY === 0 && distance > 0.05 + 1e-7) throw new Error(`Neutral displacement ${distance.toFixed(6)} exceeds 0.05`);
          }
          if (seed === 42 && time === 0.8 && pullX === 1 && pullY === -1) cache.set('repeat', { input, geometry });
        }
        for (let i = 0; i < caseSpec.nodeCount; i++) {
          const neutral = grid.get('0:0').nodes[i];
          xResponse = Math.max(xResponse, ...[-1, 1].map(pull => Math.abs(grid.get(`${pull}:0`).nodes[i].x - neutral.x)));
          yResponse = Math.max(yResponse, ...[-1, 1].map(pull => Math.abs(grid.get(`0:${pull}`).nodes[i].y - neutral.y)));
        }
      }
    }
    result.checks.push({ name: phase, passed: true, detail: 'All 9 combinations of {-1,0,1} pullX/pullY; three seeds; six times; neutral ≤0.05 and total ≤0.08.' });
    phase = 'kernel_corresponding_axis_dependencies';
    if (xResponse <= 1e-5 || yResponse <= 1e-5) throw new Error(`Each pull must affect its own coordinate: x response=${xResponse}, y response=${yResponse}`);
    result.checks.push({ name: phase, passed: true });
    phase = 'kernel_boundary_determinism';
    const repeated = cache.get('repeat');
    const again = validateGeometry(runtime.frame(repeated.input));
    tested++;
    if (JSON.stringify(again) !== JSON.stringify(repeated.geometry)) throw new Error('Repeated boundary input changed after other time/signal evaluations');
    result.checks.push({ name: phase, passed: true });
  } catch (error) {
    const detail = String(error?.message || error).slice(0, 700);
    result.passed = false;
    result.checks.push({ name: phase, passed: false, detail });
    result.errors.push(`${phase}: ${detail}`);
  } finally {
    if (runtime) {
      result.metrics.kernelRuntime = runtime.metrics();
      runtime.dispose();
    }
    result.metrics.kernelAdditionalFrames = tested;
    result.metrics.testedFrames += tested;
    result.metrics.kernelMaximumNeutralDisplacement = maxNeutral;
    result.metrics.kernelMaximumTotalDisplacement = maxTotal;
    result.metrics.kernelHorizontalPullResponse = xResponse;
    result.metrics.kernelVerticalPullResponse = yResponse;
    result.metrics.elapsedMs = performance.now() - started;
  }
  return result;
}
