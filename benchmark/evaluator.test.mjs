import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES, getCase, referenceSolution } from './cases.mjs';
import { evaluateCandidate } from './evaluator.mjs';

const evaluate = (id, source, budget) => evaluateCandidate({ caseSpec: getCase(id), source, budget });
const alterMotion = (id, statement) => referenceSolution(id).replace('const out=[]', `${statement};const out=[]`);

test('all twelve authored controls pass their distinct bounded capability gates', async () => {
  for (const spec of CASES) {
    const result = await evaluate(spec.id, referenceSolution(spec.id));
    assert.equal(result.passed, true, `${spec.id}: ${result.errors.join('; ')}`);
    assert.equal(result.metrics.artisticAssessment, 'not-assessed');
    assert.ok(result.frames.length <= 3);
    if (spec.task === 'plan') {
      assert.equal(result.metrics.testedFrames, 0);
      assert.equal(result.frames.length, 0);
      assert.equal(result.metrics.capabilityScope, 'structured-plan-only');
    } else {
      assert.ok(result.metrics.testedFrames >= 40);
      assert.equal(result.frames.length, 3);
    }
  }
});

test('valid JSON with duplicate membranes fails the plan level', async () => {
  const plan = JSON.parse(referenceSolution('plan-face'));
  plan.surfaces.push([...plan.surfaces[0]]);
  const result = await evaluate('plan-face', JSON.stringify(plan));
  assert.equal(result.passed, false);
  assert.match(result.errors.join(' '), /Duplicate plan membrane/);
});

test('missing required graph edges are not repaired by the evaluator', async () => {
  const source = referenceSolution('builder-orbit').replace("api.edge('n'+a,'n'+b,'rod')", 'undefined');
  const result = await evaluate('builder-orbit', source);
  assert.equal(result.passed, false);
  assert.match(result.errors.join(' '), /Missing required edge/);
  assert.ok(result.frames.length >= 1, 'safe geometry may illustrate a failing task');
});

test('legal geometry with co-rotating groups fails the motion semantics', async () => {
  const source = referenceSolution('motion-orbit').replace('direction=group===0?1:-1', 'direction=1');
  const result = await evaluate('motion-orbit', source);
  assert.equal(result.passed, false);
  assert.match(result.errors.join(' '), /opposite directions/);
  assert.equal(result.checks.find(c => c.name === 'geometry_protocol_and_task_topology')?.passed, true);
  assert.equal(result.frames.length, 3);
});

test('a circular path cannot pass the square-perimeter task', async () => {
  const result = await evaluate('motion-traverse', referenceSolution('motion-orbit'));
  assert.equal(result.passed, false);
  assert.match(result.errors.join(' '), /Square traversal/);
});

test('seed and signal usage require real positional changes', async () => {
  const noSeed = await evaluate('motion-orbit', alterMotion('motion-orbit', 'seed=1'));
  assert.equal(noSeed.passed, false);
  assert.match(noSeed.errors.join(' '), /ignore seed/);
  const noSignals = await evaluate('motion-orbit', alterMotion('motion-orbit', 'signals={}'));
  assert.equal(noSignals.passed, false);
  assert.match(noSignals.errors.join(' '), /signals have no geometric effect/);
  const phaseOnly = referenceSolution('motion-orbit').replace('(signals.pullX||0)*0.03', '0').replace('(signals.pullY||0)*0.03', '0');
  const validPhaseDependence = await evaluate('motion-orbit', phaseOnly);
  assert.equal(validPhaseDependence.passed, true, validPhaseDependence.errors.join(' '));
});

test('a hard-coded face cannot pass changed-input checks', async () => {
  const source = alterMotion('motion-face', `face=${JSON.stringify(getCase('motion-face').face)}`);
  const result = await evaluate('motion-face', source);
  assert.equal(result.passed, false);
  assert.equal(result.checks.at(-1).name, 'actual_face_input_dependence');
});

test('full classes must recreate a frozen time after another update sequence', async () => {
  const source = referenceSolution('class-orbit').replace('const seed=this.seed,face=this.face;', 'this.counter=(this.counter||0)+1;time+=this.counter*.001;const seed=this.seed,face=this.face;');
  const result = await evaluate('class-orbit', source);
  assert.equal(result.passed, false);
  assert.match(result.errors.join(' '), /cannot reconstruct/);
});

test('NaN and invalid original-object accessors fail before serialization can mask them', async () => {
  const nan = await evaluate('motion-orbit', 'function motion(){return Array.from({length:16},()=>({x:NaN,y:0}));}');
  assert.equal(nan.passed, false);
  assert.match(nan.errors.join(' '), /finite data coordinates/);
  const accessor = await evaluate('motion-orbit', 'function motion(){return Array.from({length:16},()=>({get x(){return .2},y:0}));}');
  assert.equal(accessor.passed, false);
  assert.match(accessor.errors.join(' '), /finite data coordinates/);
});

test('interpreter interrupts infinite loops and enforces its memory ceiling', async () => {
  const loop = await evaluate('motion-orbit', 'function motion(){while(true){}}', { operationMs: 15, totalMs: 200 });
  assert.equal(loop.passed, false);
  assert.match(loop.errors.join(' '), /interrupted|budget/);
  assert.ok(loop.metrics.elapsedMs < 1000);
  const memory = await evaluate('motion-orbit', 'function motion(){const a=[];for(let i=0;i<1000000;i++)a.push({x:i,y:i});return a;}', { memoryBytes: 2 * 1024 * 1024, operationMs: 150, totalMs: 500 });
  assert.equal(memory.passed, false);
  assert.match(memory.errors.join(' '), /memory|alloc|interrupted|budget/i);
});

test('candidate code has no host filesystem/network binding and malformed syntax fails', async () => {
  const io = await evaluate('motion-orbit', "function motion(){return require('node:fs').readFileSync('/etc/passwd');}");
  assert.equal(io.passed, false);
  assert.match(io.errors.join(' '), /require.*not defined/);
  const syntax = await evaluate('motion-orbit', 'function motion( {');
  assert.equal(syntax.passed, false);
  assert.equal(syntax.checks.at(-1).name, 'syntax_and_entrypoint');
});
