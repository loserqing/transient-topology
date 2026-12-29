import test from 'node:test';
import assert from 'node:assert/strict';
import {FAMILIES,compileProgram} from '../src/generation/index.js';
import {generationHistory,designCandidates,generationPlan,validateGenerationSelection,rehearsalProgram,SELECTION_HISTORY_LIMIT} from '../server/selection.js';

test('even a planner that always prefers the same visible candidate covers all families and variants before repeats',()=>{
  const history=[],seen=new Set();
  for(let serial=0;serial<FAMILIES.length*3;serial++){
    const candidates=designCandidates(history,serial);
    assert.ok(candidates.length>=1&&candidates.length<=4);
    assert.ok(candidates.every(f=>f.description&&f.variants.every(v=>v.description)));
    const choice=candidates.flatMap(f=>f.variants).sort((a,b)=>a.design.localeCompare(b.design))[0];
    assert.equal(seen.has(choice.design),false,choice.design);seen.add(choice.design);
    const plan=generationPlan({design:choice.design,history,serial}),program=rehearsalProgram(plan);
    history.push({family:program.family,variant:program.variant,operations:program.operations.map(op=>op.op)});
  }
  assert.equal(seen.size,FAMILIES.length*3);
  assert.deepEqual(new Set(history.map(h=>h.family)),new Set(FAMILIES.map(f=>f.id)));
});

test('a 12-design menu mixes structural vocabularies without exceeding the local model budget',()=>{
  const rotary=new Set(['radial','ring','islands','bridge','gear']);
  for(let serial=0;serial<FAMILIES.length;serial++){
    const candidates=designCandidates([],serial);
    assert.equal(candidates.length,4);
    assert.equal(candidates.flatMap(family=>family.variants).length,12);
    assert.ok(candidates.filter(family=>rotary.has(family.family)).length<=1);
    assert.deepEqual(designCandidates([],serial),candidates,'same world state has predictable choices');
  }
  const nonRotary=FAMILIES.filter(family=>!rotary.has(family.id)).map(family=>({family:family.id}));
  const due=designCandidates(nonRotary,0);
  assert.ok(due.every(family=>rotary.has(family.family)),'least-used coverage takes priority over visual variety');
});

test('repeated branch and membrane history moves selection to real bridge and close opportunities',()=>{
  const history=Array.from({length:14},()=>({family:'branch',variant:'tree',operations:['branch','membrane']}));
  assert.equal(designCandidates(history,14).some(f=>f.family==='branch'),false);
  const plan=generationPlan({design:'ring/rosette',history,serial:14});
  assert.deepEqual(new Set(plan.operations.map(op=>op.op)),new Set(['bridge','close']));
  const built=compileProgram(rehearsalProgram(plan));
  assert.ok(built.summary.independentCycles>0);
});

test('coverage history is bounded to this world, includes retired and pending works, and does not double count admission',()=>{
  const make=(id,family='branch')=>({id:`world-${id}`,artifactId:`work-${id}`,phase:'archived',program:{family,variant:'tree',operations:[{op:'branch',at:0,count:1}]}});
  const items=Array.from({length:100},(_,i)=>make(i));items.push({id:'handwritten',kind:'orbit'});
  const history=generationHistory({items},{artifact:{id:'work-99',program:items[99].program}});
  assert.equal(history.length,SELECTION_HISTORY_LIMIT);
  const pending={id:'work-new',program:{family:'ring',variant:'nested',operations:[{op:'close',nodes:[0,2,4]}]}};
  assert.equal(generationHistory({items},{artifact:pending}).at(-1).family,'ring');
  assert.deepEqual(generationHistory(null,null),[],'new exhibition has no inherited coverage history');
});

function options(item){
  if(item.op==='branch')return item.anchors.flatMap(at=>[1,3].map(count=>({op:item.op,at,count})));
  if(item.op==='bridge')return item.pairs.map(pair=>({op:item.op,...pair}));
  return item.groups.flatMap(nodes=>item.op==='close'?[{op:item.op,nodes}]:[0,3].map(tone=>({op:item.op,nodes,tone})));
}

test('every offered operation combination changes a valid graph in either order across all designs and count bounds',()=>{
  const types=['branch','bridge','close','membrane'];
  for(const family of FAMILIES)for(const variant of family.variants)for(const serial of [0,4]){
    for(let a=0;a<types.length;a++)for(let b=a+1;b<types.length;b++){
      const wanted=[types[a],types[b]],history=[{operations:types.filter(type=>!wanted.includes(type))}];
      const plan=generationPlan({design:`${family.id}/${variant}`,history,serial});
      assert.deepEqual(new Set(plan.operations.map(item=>item.op)),new Set(wanted),`${family.id}/${variant}`);
      const baseline=rehearsalProgram(plan);
      for(const left of options(plan.operations[0]))for(const right of options(plan.operations[1])){
        for(const operations of [[left,right],[right,left]]){
          const actual=validateGenerationSelection({...baseline,operations},plan);
          assert.equal(actual.operations.length,2);
        }
      }
    }
  }
});

test('host checks narrowed round choices independently of model JSON grammar and never fixes rejected outputs',()=>{
  const plan=generationPlan({design:'branch/tree',history:[],serial:0}),valid=rehearsalProgram(plan);
  assert.throws(()=>validateGenerationSelection({...valid,variant:'fan'},plan),/本轮选定/);
  assert.throws(()=>validateGenerationSelection({...valid,count:plan.count+1},plan),/本轮选定/);
  assert.deepEqual(plan.schema.properties.tempo.enum,[.08,.12,.16,.20,.24]);
  assert.deepEqual(plan.schema.properties.openness.enum,[.72,.8,.88,.96]);
  assert.throws(()=>validateGenerationSelection({...valid,tempo:.15},plan),/本轮提供的数值/,'globally valid tempo is still outside this round menu');
  assert.throws(()=>validateGenerationSelection({...valid,openness:.7},plan),/本轮提供的数值/,'globally valid openness is still outside this round menu');
  assert.throws(()=>validateGenerationSelection({...valid,operations:[]},plan),/不同的候选操作/);
  const branch=plan.operations.find(item=>item.op==='branch');
  const outside=Array.from({length:plan.count},(_,i)=>i).find(i=>!branch.anchors.includes(i));
  assert.throws(()=>validateGenerationSelection({...valid,operations:[{op:'branch',at:outside,count:1}]},plan),/候选之外/);
  assert.throws(()=>validateGenerationSelection({...valid,operations:[{op:'branch',at:branch.anchors[0],count:1},{op:'branch',at:branch.anchors[1],count:1}]},plan),/不同的候选操作/);
  const unchanged=structuredClone(valid);validateGenerationSelection(valid,plan);assert.deepEqual(valid,unchanged);
});
