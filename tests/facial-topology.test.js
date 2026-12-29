import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FAMILIES, compileProgram, resolveCompilerVersion } from '../src/generation/index.js';
import { FACIAL_NODE_GROUPS, FACIAL_COLLAPSE } from '../src/generation/facial-mapping.js';
import { validateGeometry, GEOMETRY_LIMITS } from '../src/contract.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';

const base = (family = 'mesh', variant = 'triangulated', extra = {}) => ({version:1, family, variant, count:24, operations:[], ...extra});
const outline = (width=.46, height=.64) => Array.from({length:32}, (_, i) => ({x:Math.cos(i * Math.PI / 16) * width, y:Math.sin(i * Math.PI / 16) * height}));
const inherited = Array.from({length:6}, (_, i) => ({id:`old-${i}`,from:'earlier',x:(i-3)/4,y:(i-3)/5,r:.03,shape:'square',tone:i%4}));
const neutral = {pullX:0,pullY:0,coupling:0,phase:0};
const signals = [neutral, {pullX:1,pullY:-1,coupling:1,phase:2}, {pullX:-1,pullY:1,coupling:.5,phase:-3}];
const graph = (features, program=base(), extra={}) => compileProgram(program, {seed:71,face:outline(),facialFeatures:features,...extra}).create().graph;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const logic = value => value.nodes.filter(node=>node.id.startsWith('f_logic_'));

test('无五官的旧图仍为v1；新编译默认v3，显式v2可恢复而错误版本拒绝',()=>{
  for(const family of FAMILIES) for(const variant of family.variants) {
    const options={seed:49,face:outline(),inherited};
    const old=compileProgram(base(family.id,variant),options),nullable=compileProgram(base(family.id,variant),{...options,facialFeatures:null});
    assert.equal(old.source,nullable.source);assert.deepEqual(old.create().graph,nullable.create().graph);
    assert.equal(old.compilerVersion,1);assert.equal('facialMapping' in old.create().graph,false);
  }
  assert.equal(resolveCompilerVersion(syntheticFacialFeatures()),3);
  assert.equal(resolveCompilerVersion(syntheticFacialFeatures(),2),2);
  for(const version of [null,0,4,'3',NaN])assert.throws(()=>compileProgram(base(),{facialFeatures:syntheticFacialFeatures(),compilerVersion:version}),/compilerVersion/);
  assert.throws(()=>compileProgram(base(),{compilerVersion:3}),/compilerVersion/);
  assert.throws(()=>compileProgram(base(),{facialFeatures:syntheticFacialFeatures(),compilerVersion:1}),/compilerVersion/);
});

test('改动前36种v2图和源码的固定SHA256完全不变',()=>{
  // Recorded before this implementation, using the original compiler and fixture.
  const legacyIds=['radial','chain','ring','branch','mesh','weave','islands','bridge','gear','rack','switchboard','register'];
  const legacyFamilies=legacyIds.map(id=>FAMILIES.find(f=>f.id===id));
  const compiled=legacyFamilies.flatMap(f=>f.variants.map(variant=>compileProgram(base(f.id,variant),{seed:71,face:outline(),facialFeatures:syntheticFacialFeatures(),compilerVersion:2})));
  assert.equal(compiled.length,36);
  assert.equal(hash(compiled.map(a=>a.create().graph)),'c20efe279347e29962b428797f4ab3731cae096eae34856f5c58656436465174');
  assert.equal(hash(compiled.map(a=>a.source)),'af3b8036cd14289f2a8afc0843defde1220be85415488ccf94ba41f6fb546c38');
});

test('22个跨五官来源归并为11关节，7组皆可追溯，原机构/端口不改',()=>{
  const input=syntheticFacialFeatures(),saved=structuredClone(input),before=graph(null),after=graph(input),mapping=after.facialMapping;
  assert.deepEqual(input,saved);assert.equal(mapping.version,2);assert.equal(mapping.selectedPointCount,22);
  assert.equal(after.nodes.length,before.nodes.length+11);assert.equal(after.edges.length,before.edges.length+21);
  assert.deepEqual(after.nodes.slice(0,before.nodes.length),before.nodes);
  assert.deepEqual(after.edges.slice(0,before.edges.length),before.edges);assert.deepEqual(after.ports,before.ports);
  const seen=new Set(),lookup=new Map();
  for(const joint of mapping.joints) {
    assert.equal(joint.sourceIndices.length,2);assert.equal(joint.sourceGroups.length,2);
    assert.notEqual(joint.sourceGroups[0],joint.sourceGroups[1]);
    joint.sourceIndices.forEach((index,i)=>{assert.ok(!seen.has(index));seen.add(index);lookup.set(index,joint.nodeId);
      assert.ok(FACIAL_NODE_GROUPS.find(g=>g.id===joint.sourceGroups[i]).sourceIndices.includes(index));});
    const node=after.nodes.find(n=>n.id===joint.nodeId),anchor=after.nodes.find(n=>n.id===joint.anchorId);
    assert.equal(node.anchorId,anchor.id);assert.equal(anchor.anchorId,undefined);
    assert.ok(Math.hypot(node.x-anchor.x,node.y-anchor.y)<=.21);
    assert.ok(after.edges.some(e=>e.a===joint.attachment.a&&e.b===joint.attachment.b));
  }
  assert.equal(seen.size,22);assert.equal(mapping.groups.length,7);
  for(const group of mapping.groups){assert.equal(group.closed,false);assert.deepEqual(group.nodeIds,group.sourceIndices.map(i=>lookup.get(i)));}
});

test('输出不保留眼嘴局部轮廓、左右面相和五官闭环；跨关节连接是树',()=>{
  const features=syntheticFacialFeatures(),value=graph(features),mapping=value.facialMapping,ids=new Set(logic(value).map(n=>n.id));
  assert.equal(logic(value).length,11);assert.ok([...ids].every(id=>/^f_logic_\d+$/.test(id)));
  const crossEdges=value.edges.filter(e=>ids.has(e.a)&&ids.has(e.b));assert.equal(crossEdges.length,10);
  const visited=new Set([mapping.joints[0].nodeId]);
  for(const joint of mapping.joints.slice(1)){assert.ok(visited.has(joint.predecessorId));visited.add(joint.nodeId);}
  for(const group of mapping.groups.filter(g=>g.sourceIndices.length>=3)) {
    const ratios=[];
    for(let i=1;i<group.sourceIndices.length;i++)for(let j=0;j<i;j++) {
      const a=features.points[group.sourceIndices[i]],b=features.points[group.sourceIndices[j]];
      const na=value.nodes.find(n=>n.id===group.nodeIds[i]),nb=value.nodes.find(n=>n.id===group.nodeIds[j]);
      ratios.push(Math.hypot(na.x-nb.x,na.y-nb.y)/Math.hypot(a[0]-b[0],a[1]-b[1]));
    }
    assert.ok(Math.max(...ratios)-Math.min(...ratios)>.1,`${group.id} must not survive as a scaled/rotated outline`);
  }
  const tones=mapping.groups.map(g=>new Set(g.nodeIds.map(id=>value.nodes.find(n=>n.id===id).tone)));
  assert.ok(tones.filter(set=>set.size>1).length>=3,'mixed observations do not preserve one fixed color per facial group');
});

test('每一组实测变化都会改变机械结果；转动观测会重新挂接而非旋转一张脸',()=>{
  const original=syntheticFacialFeatures(),before=graph(original);
  for(const group of FACIAL_NODE_GROUPS){const changed=structuredClone(original);changed.points[group.sourceIndices[0]][0]+=.36;
    const after=graph(changed);assert.notDeepEqual(logic(after),logic(before),group.id);
    assert.deepEqual(after.nodes.slice(0,24),before.nodes.slice(0,24));}
  const rotated=structuredClone(original);rotated.points=rotated.points.map(([x,y,z])=>[-y,x,z]);
  const after=graph(rotated);
  assert.notDeepEqual(after.edges,before.edges,'quantized orientation changes actual anchors/predecessors');
  for(let i=0;i<11;i++){assert.equal(after.facialMapping.joints[i].bins.span,before.facialMapping.joints[i].bins.span);
    assert.equal(after.facialMapping.joints[i].bins.depth,before.facialMapping.joints[i].bins.depth);}
  assert.ok(logic(after).some((n,i)=>Math.hypot(n.x+logic(before)[i].y,n.y-logic(before)[i].x)>.1),'not a rigid anatomical rotation');
});

test('量化在小扰动下稳定，刚性平移不改变机械图；深度差仍是可审计输入',()=>{
  const original=syntheticFacialFeatures(),before=graph(original),tiny=structuredClone(original);
  tiny.points[263][0]+=.00001;
  assert.deepEqual(logic(graph(tiny)),logic(before));
  const shifted=structuredClone(original);shifted.points=shifted.points.map(([x,y,z])=>[x+.2,y-.15,z+.12]);
  assert.deepEqual(logic(graph(shifted)),logic(before));
  const depth=structuredClone(original);depth.points[1][2]-=.3;
  const changed=graph(depth);assert.notDeepEqual(logic(changed),logic(before));
  const joint=changed.facialMapping.joints.find(j=>j.sourceIndices.includes(1));
  const [a,b]=joint.sourceIndices.map(i=>depth.points[i]);
  assert.equal(joint.bins.depth,Math.max(0,Math.min(8,Math.round((b[2]-a[2])/FACIAL_COLLAPSE.relativeDepthStep)+4)));
});

test('坍缩关节刚性跟随实际父机构；暂停时钟、跳转、推拉和恢复不撕裂',()=>{
  const options={seed:49,face:outline(),facialFeatures:syntheticFacialFeatures()};
  const compiled=compileProgram(base('ring','nested'),options),work=compiled.create(),original=work.graph;
  for(const time of [0,.4,3,31,36000])for(const signal of signals){work.update({time,signals:signal});const frame=validateGeometry(work.geometry());
    for(const joint of original.facialMapping.joints){const a=frame.nodes.find(n=>n.id===joint.anchorId),n=frame.nodes.find(n=>n.id===joint.nodeId);
      const ba=original.nodes.find(n=>n.id===joint.anchorId),bn=original.nodes.find(n=>n.id===joint.nodeId);
      assert.ok(Math.abs(Math.hypot(n.x-a.x,n.y-a.y)-Math.hypot(bn.x-ba.x,bn.y-ba.y))<1e-10);}}
  assert.deepEqual(compiled.create().importState(work.exportState()).geometry(),work.geometry());
  assert.throws(()=>compileProgram(compiled.program,{...options,compilerVersion:2}).create().importState(work.exportState()),/状态无效/);
});

test('全部构形的最大分枝、继承、极端有效观测与长时钟遵守预算，兼容v2最大64节点',()=>{
  const extreme=syntheticFacialFeatures();FACIAL_NODE_GROUPS.forEach((g,j)=>g.sourceIndices.forEach((id,i)=>{extreme.points[id]=[i%2?-4:4,j%2?-4:4,i%2?4:-4];}));
  const observed=[{face:[],features:syntheticFacialFeatures()},{face:outline(.01,1.9),features:extreme},{face:outline(1.9,.01),features:syntheticFacialFeatures({mouthOpen:.8,noseDepth:-4})}];
  for(const family of FAMILIES)for(const variant of family.variants)for(const count of [8,24]) {
    const program=base(family.id,variant,{count,openness:1,tempo:.3,operations:Array.from({length:4},(_,i)=>({op:'branch',at:i,count:3})),ports:[0,count-1,count+11]});
    for(const [index,o]of observed.entries()) {
      const work=compileProgram(program,{seed:index?0xFFFFFFFF:0,face:o.face,facialFeatures:o.features,inherited}).create();
      const first=work.geometry();assert.equal(first.nodes.length,count+29);
      for(const time of [-10,0,.21,3,31,36000,1e8])for(const signal of signals){work.update({time,dt:999,signals:signal});const frame=validateGeometry(work.geometry());
        assert.ok(frame.nodes.length<=GEOMETRY_LIMITS.nodes);assert.ok(frame.edges.length<=GEOMETRY_LIMITS.edges);assert.deepEqual(frame.edges,first.edges);assert.deepEqual(frame.ports,first.ports);}
    }
    const legacy=compileProgram(program,{facialFeatures:extreme,compilerVersion:2,inherited}).create();assert.equal(legacy.geometry().nodes.length,count+40);validateGeometry(legacy.geometry());
  }
});

test('高密度闭环与五官归并仍在128边内；完整输入副本与编译版本进入档案',()=>{
  const operations=[[0,7,14,21,4,11,18,1],[2,9,16,23,6,13,20,3],[4,12,20,5,13,21,6,14],[0,9,18,3,12,21,6,15]].map(nodes=>({op:'close',nodes}));
  const features=syntheticFacialFeatures(),compiled=compileProgram(base('mesh','triangulated',{operations}),{face:outline(),facialFeatures:features,inherited});
  assert.equal(compiled.compilerVersion,3);assert.deepEqual(compiled.facialFeatures,features);
  features.points[1][2]=1;assert.notEqual(compiled.facialFeatures.points[1][2],1);
  assert.ok(validateGeometry(compiled.create().geometry()).edges.length<=128);
  assert.match(compiled.source,/cross-feature-pairs-to-quantized-linkages/);
  assert.match(compiled.source,/sourceIndices/);
});
