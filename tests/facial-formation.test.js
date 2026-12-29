import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProgram, FAMILIES, makeProgram } from '../src/generation/index.js';
import { createFaceFormation, sampleFaceFormation, drawFaceFormation } from '../src/screens/face-formation.js';
import { drawGeometry } from '../src/drawing.js';
import { formationLogic } from '../server/formation.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';

const face = Array.from({length:32}, (_,i)=>({x:.46*Math.cos(i*Math.PI/16),y:.64*Math.sin(i*Math.PI/16)}));
const framing = {solo:{x:290,y:246,size:180,region:{x:18,y:18,width:544,height:456}}};
function fixture(family='branch',variant){
  const program=makeProgram(13,{family});if(variant)program.variant=variant;
  const artifact=compileProgram(program,{seed:71,face,facialFeatures:syntheticFacialFeatures(),provenance:'rehearsal'});
  const work=artifact.create(),plan=createFaceFormation({artifact,work,framing});
  return {artifact,work,plan};
}
const recorder=()=>{const calls=[];return {calls,ctx:new Proxy({}, {
  get:(_,key)=>(...args)=>calls.push([key,...args]),set:(_,key,value)=>{calls.push([key,value]);return true;},
})};};

test('all 36 facial formations preserve the live clock and finish at the exact production geometry',()=>{
  for(const family of FAMILIES)for(const variant of family.variants){
    const {artifact,work}=fixture(family.id,variant);
    work.update({time:5.25,signals:{coupling:.3,pullX:.2}});
    const saved=work.exportState(),frame=structuredClone(work.geometry());
    const plan=createFaceFormation({artifact,work,framing});
    assert.ok(plan,`${family.id}/${variant}`);assert.equal(plan.kind,'facial');
    assert.equal(plan.duration,4.8);assert.equal(plan.guides.length,22);
    assert.equal(plan.merges.length,11);
    assert.deepEqual(sampleFaceFormation(plan,4.8).frame,artifact.create().geometry());
    for(const time of [0,1,1.45,1.8,2.5,2.65,3.5,4.15,4.8]){
      const sample=sampleFaceFormation(plan,time);
      if(sample.frame)assert.ok(sample.frame.nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
    }
    assert.deepEqual(work.exportState(),saved);assert.deepEqual(work.geometry(),frame);
  }
});

test('real source dots collapse many-to-one before the merged joints reach their compiled destinations',()=>{
  const {artifact,plan}=fixture();
  const first=sampleFaceFormation(plan,1.45);
  assert.equal(first.stage,'collapse');assert.equal(first.points.length,22);
  for(const guide of plan.guides){
    const node=first.points.find(n=>n.sourceIndex===guide.sourceIndex),point=artifact.facialFeatures.points[guide.sourceIndex];
    assert.ok(node.targetId.startsWith('f_logic_'));
    assert.ok(Math.abs(framing.solo.x+node.x*framing.solo.size-(plan.facePlacement.x+point[0]*plan.facePlacement.size))<1e-9);
    assert.ok(Math.abs(framing.solo.y+node.y*framing.solo.size-(plan.facePlacement.y+point[1]*plan.facePlacement.size))<1e-9);
  }
  const merged=sampleFaceFormation(plan,2.6);
  assert.equal(merged.faceOpacity,0);
  for(const merge of plan.merges){
    const dots=merged.points.filter(point=>point.targetId===merge.targetId);
    assert.equal(dots.length,2);
    assert.equal(dots[0].x,dots[1].x);assert.equal(dots[0].y,dots[1].y);
    const mapping=plan.mapping.joints.find(joint=>joint.nodeId===merge.targetId);
    assert.equal(new Set(mapping.sourceGroups).size,2,'a merge mixes different facial regions');
    const joint=sampleFaceFormation(plan,2.65).frame.nodes.find(node=>node.id===merge.targetId);
    assert.ok(Math.abs(joint.x-merge.x)<1e-9&&Math.abs(joint.y-merge.y)<1e-9);
  }
  assert.equal(sampleFaceFormation(plan,3.5).faceOpacity,0);
  assert.ok(Object.isFrozen(plan.features.points[0]));
  assert.equal(sampleFaceFormation(plan,NaN).stage,'observation');
});

test('an explicit legacy v2 archive retains its recorded formation instead of being silently recompiled',()=>{
  const artifact=compileProgram(makeProgram(13),{seed:71,face,facialFeatures:syntheticFacialFeatures(),compilerVersion:2});
  const work=artifact.create(),plan=createFaceFormation({artifact,work,framing});
  assert.ok(plan);assert.equal(plan.mapping.version,1);assert.equal(plan.merges.length,22);
  assert.equal(sampleFaceFormation(plan,1.8).stage,'mapping');
  assert.deepEqual(sampleFaceFormation(plan,4.8).frame,work.geometry());
});

test('facial animation refuses stale, invalid or mismatched feature data',()=>{
  const {artifact,work}=fixture();
  assert.equal(createFaceFormation({artifact:{...artifact,facialFeatures:syntheticFacialFeatures({mouthOpen:.22})},work,framing}),null);
  assert.equal(createFaceFormation({artifact:{...artifact,facialFeatures:{version:1,points:[]}},work,framing}),null);
});

test('facial formation final Canvas calls equal the production renderer exactly',()=>{
  const {artifact,plan}=fixture(),actual=recorder(),expected=recorder();
  drawFaceFormation(actual.ctx,plan,4.8);
  drawGeometry(expected.ctx,artifact.create().geometry(),{...framing.solo,time:0,seed:artifact.seed,fibers:8,opacity:1});
  assert.deepEqual(actual.calls,expected.calls);
});

test('B monochrome formation keeps the real collapse and finishes in the same white material as its sample',()=>{
  const {artifact,work,plan}=fixture(),savedProgram=JSON.stringify(artifact.program),savedGraph=JSON.stringify(work.graph);
  const material={visualStyle:'mono',background:'#000000'},stages=recorder();
  for(const elapsed of [0,.6,1.1,1.8,2.5,3.5,4.8])drawFaceFormation(stages.ctx,plan,elapsed,material);
  const colors=stages.calls.filter(call=>['strokeStyle','fillStyle'].includes(call[0])).map(call=>call[1]);
  assert.ok(colors.length>0);
  assert.ok(colors.every(color=>/^#([\da-f]{2})\1\1$/i.test(color)), 'every sampled face, guide and joint uses neutral light');
  const actual=recorder(),expected=recorder();
  drawFaceFormation(actual.ctx,plan,4.8,material);
  drawGeometry(expected.ctx,artifact.create().geometry(),{...framing.solo,time:0,seed:artifact.seed,fibers:8,opacity:1,...material});
  assert.deepEqual(actual.calls,expected.calls);
  assert.equal(sampleFaceFormation(plan,3.5).faceOpacity,0);
  assert.equal(JSON.stringify(artifact.program),savedProgram);
  assert.equal(JSON.stringify(work.graph),savedGraph);
});

test('facial explanation distinguishes measured additions from inherited materials',()=>{
  const {artifact,work}=fixture();
  const logic=formationLogic({face,program:artifact.program,summary:artifact.summary,graph:work.graph});
  assert.equal(logic.choices.inheritedNodes,0);
  assert.equal(logic.observation.facialLandmarks,478);assert.equal(logic.observation.facialNodes,11);
  assert.match(logic.messages[0],/22/);assert.match(logic.messages[0],/11/);
  assert.match(logic.messages[0],/量化/);assert.doesNotMatch(logic.messages[0],/保留组内形状/);
});
