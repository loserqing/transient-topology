import test from 'node:test';
import assert from 'node:assert/strict';
import { KERNEL_CASES, referenceKernel } from './kernels.mjs';
import { evaluateKernel } from './kernel-evaluator.mjs';

const breathCase = KERNEL_CASES.find(spec => spec.id === 'kernel-breath');

for (const caseSpec of KERNEL_CASES) {
  test(`${caseSpec.id}: control passes bounded single-node evaluation`, async () => {
    const result = await evaluateKernel({ source: referenceKernel(caseSpec.id), caseSpec });
    assert.equal(result.passed, true, result.errors.join('; '));
    assert.equal(result.metrics.capabilityScope, 'single-node-kernel-with-host-loop');
    assert.equal(result.metrics.artisticAssessment, 'not-assessed');
    assert.ok(result.metrics.kernelMaximumNeutralDisplacement <= 0.05);
    assert.ok(result.metrics.kernelMaximumTotalDisplacement <= 0.08);
    assert.ok(result.metrics.kernelAdditionalFrames >= 163);
    assert.equal(result.checks.find(check => check.name === 'kernel_boundary_determinism')?.passed, true);
  });
}

test('large signal displacement fails the kernel budget despite valid base geometry', async () => {
  const source = referenceKernel(breathCase.id).replace('pullX*0.014', 'pullX*0.09');
  const result = await evaluateKernel({ source, caseSpec: breathCase });
  assert.equal(result.checks.find(check => check.name === 'geometry_protocol_and_task_topology')?.passed, true);
  assert.equal(result.passed, false);
  assert.equal(result.checks.find(check => check.name === 'kernel_displacement_budget')?.passed, false);
  assert.match(result.errors.join('; '), /Displacement .* exceeds 0\.08/);
});

for (const axis of ['X', 'Y']) {
  test(`ignoring pull${axis} fails its corresponding-axis check`, async () => {
    const source = referenceKernel(breathCase.id).replace(`pull${axis}*0.014`, '0');
    const result = await evaluateKernel({ source, caseSpec: breathCase });
    assert.equal(result.checks.find(check => check.name === 'actual_signal_dependence')?.passed, true,
      'the other axis still changes geometry, so the general signal gate alone is insufficient');
    assert.equal(result.checks.find(check => check.name === 'kernel_displacement_budget')?.passed, true);
    assert.equal(result.passed, false);
    assert.equal(result.checks.find(check => check.name === 'kernel_corresponding_axis_dependencies')?.passed, false);
    assert.match(result.errors.join('; '), /Each pull must affect its own coordinate/);
  });
}
