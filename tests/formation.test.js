import test from 'node:test';
import assert from 'node:assert/strict';
import {compileProgram,makeProgram,FAMILIES} from '../src/generation/index.js';
import {formationLogic} from '../server/formation.js';
import {faceMapping} from '../shared/face-mapping.js';

test('formation explanation records real facial transforms and actual graph choices for every family',()=>{
  const face=Array.from({length:32},(_,i)=>({x:Math.cos(i*Math.PI/16)*.45,y:Math.sin(i*Math.PI/16)*.6}));
  for(const family of FAMILIES){
    const program=makeProgram(40,{family:family.id});program.operations.push({op:'membrane',nodes:[0,2,4],tone:1});
    const built=compileProgram(program,{face,seed:7});
    const result=formationLogic({face,program:built.program,summary:built.summary,graph:built.create().graph});
    assert.equal(result.observation.points,32);assert.equal(result.observation.widthHeightRatio,.75);
    assert.ok(result.mapping.scaleX>0&&result.mapping.scaleY>0);
    assert.equal(result.choices.family,family.id);
    assert.match(result.messages[1],new RegExp(`${built.summary.nodeCount}个节点、${built.summary.edgeCount}条边`));
    assert.match(result.messages[1],/3个节点围成连接面板/);
    assert.ok(result.choices.motion.length>0);
    assert.equal(result.choices.motionSource,'family-variant-runtime');
    assert.equal(result.choices.operationEffects[0].addedNodes,program.operations[0].count);
    assert.equal(result.choices.operationEffects[1].addedPanels,1);
    assert.doesNotMatch(result.messages.join(''),/NaN|undefined|情绪|性格|年龄|呼吸|波动|漂移|生成角色选择/);
  }
});

test('formation attributes actual inherited nodes, added cycle edges, and mechanical presets without inventing face meanings',()=>{
  const face=Array.from({length:32},(_,i)=>({x:Math.cos(i*Math.PI/16)*.4,y:Math.sin(i*Math.PI/16)*.7}));
  const program={version:1,family:'branch',variant:'tree',count:16,operations:[{op:'close',nodes:[3,4,7]}],ports:[0,4]};
  const built=compileProgram(program,{face,seed:13,inherited:[{x:0,y:0,r:.02,tone:1,shape:'square'}]});
  const result=formationLogic({face,program:built.program,summary:built.summary,graph:built.create().graph});
  assert.equal(result.choices.inheritedNodes,1);assert.equal(result.choices.operationEffects[0].addedEdges,2);
  assert.match(result.messages[1],/补2条边形成回路/);assert.match(result.messages[1],/另接入1个旧节点材料/);
  assert.match(result.messages[1],/动作按机构预设运行/);
  assert.ok(result.choices.motionKinds.includes('latch'));
  const mapping=faceMapping(face,.9);
  assert.equal(result.mapping.scaleX,Number(mapping.scaleX.toFixed(3)));
  assert.equal(result.mapping.scaleY,Number(mapping.scaleY.toFixed(3)));
});

test('formation facts distinguish abstract collapse from the exact legacy facial map', async()=>{
  const {syntheticFacialFeatures}=await import('./fixtures/facial-features.js');
  const facialFeatures=syntheticFacialFeatures(),program=makeProgram(37,{family:'mesh'});
  for(const compilerVersion of [2,3]){
    const built=compileProgram(program,{facialFeatures,compilerVersion}),graph=built.create().graph;
    const result=formationLogic({face:[],program:built.program,summary:built.summary,graph});
    assert.equal(result.observation.selectedFacialPoints,22);
    assert.equal(result.observation.facialNodes,compilerVersion===3?11:22);
    assert.equal(result.mapping.facialVersion,compilerVersion===3?2:1);
    if(compilerVersion===3){
      assert.match(result.messages[0],/跨五官配对并合并成11个机械关节/);
      assert.match(result.messages[0],/距离、方向与相对深度差先量化/);
      assert.match(result.messages[0],/21条连接/);
      assert.doesNotMatch(result.messages[0],/保留组内形状|取出11个五官节点/);
      assert.deepEqual(result.mapping.quantization,graph.facialMapping.facts.quantization);
    }else assert.match(result.messages[0],/保留组内形状/);
  }
});
