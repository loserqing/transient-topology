import test from 'node:test';
import assert from 'node:assert/strict';
import {compileProgram,FAMILIES} from '../src/generation/index.js';
import {generationPlan,rehearsalProgram} from '../server/selection.js';
import {reviewCandidates,applyReview,reviewDiff,directorReply} from '../server/review.js';

test('所有36种构形的评审菜单有界且每个决定都可编译，实际差异可审计',()=>{
  for(const family of FAMILIES)for(const variant of family.variants){
    const program=rehearsalProgram(generationPlan({design:`${family.id}/${variant}`,serial:3}));
    const menu=reviewCandidates(program);
    assert.ok(menu.length>=3&&menu.length<=5);
    for(const {action}of menu){
      const {record,built,program:after}=applyReview(program,action,menu);
      assert.deepEqual(record.before.program,program);
      assert.deepEqual(record.after.program,after);
      assert.deepEqual(built.program,after);
      assert.equal(record.changed,action!=='keep');
      assert.equal(record.programChanged,!['keep','independent'].includes(action));
      assert.equal(reviewDiff(record).length>0,record.changed);
      assert.ok(record.after.summary.nodeCount>=8);
    }
  }
});

test('缩减分支确实改变节点数量；再次编译并保存精确前后规则',()=>{
  const before={version:1,family:'chain',variant:'spine',count:8,tempo:.16,openness:.88,ports:[0,4],operations:[{op:'branch',at:2,count:3}]};
  let checks=0;const check=program=>{checks++;return compileProgram(program);};
  const menu=reviewCandidates(before,{check}),beforeApply=checks;
  const {record,built}=applyReview(before,'reduce-branch-0',menu,{check});
  assert.equal(checks,beforeApply+1,'选中的修改必须再次编译');
  assert.equal(record.before.summary.nodeCount,11);
  assert.equal(record.after.summary.nodeCount,9);
  assert.equal(record.after.program.operations[0].count,1);
  assert.equal(before.operations[0].count,3,'不改写原始程序');
  assert.deepEqual(record.changes,[{path:'program.operations',from:[{op:'branch',at:2,count:3}],to:[{op:'branch',at:2,count:1}],summary:menu.find(item=>item.action==='reduce-branch-0').description}]);
  assert.match(built.ruleSource,/"count": 1/);
  assert.match(reviewDiff(record),/program.operations/);
});

test('分支被接入口引用时不提供删除或缩减，防止编号悄悄指向别的节点',()=>{
  const before={version:1,family:'chain',variant:'spine',count:8,tempo:.16,ports:[0,8],operations:[{op:'branch',at:2,count:3}]};
  const menu=reviewCandidates(before);
  assert.equal(menu.some(item=>/remove-operation|reduce-branch/.test(item.action)),false);
  assert.throws(()=>applyReview(before,'reduce-branch-0',menu),/菜单之外/);
});

test('独立决定只修改后续运行许可，不声称小样本体改变；保留则没有任何差异',()=>{
  const before=rehearsalProgram(generationPlan({design:'gear/planetary',serial:1})),menu=reviewCandidates(before);
  const independent=applyReview(before,'independent',menu).record;
  assert.equal(independent.changed,true);assert.equal(independent.programChanged,false);
  assert.deepEqual(independent.before.program,independent.after.program);
  assert.deepEqual(independent.after.arrangementConstraint,{mode:'independent',targets:[]});
  assert.deepEqual(independent.changes.map(change=>change.path),['arrangementConstraint']);
  const keep=applyReview(before,'keep',menu).record;
  assert.equal(keep.applied,false);assert.equal(keep.decision,'accept');
  assert.deepEqual(keep.changes,[]);assert.equal(reviewDiff(keep),'');
});

test('过期菜单与执行时编译错误均拒绝，不产生伪造的已执行记录',()=>{
  const before=rehearsalProgram(generationPlan({design:'register/serial',serial:1})),menu=reviewCandidates(before);
  assert.throws(()=>applyReview({...before,tempo:.2},'keep',menu),/菜单与当前程序不一致/);
  assert.throws(()=>applyReview(before,'tempo-faster',menu,{check:()=>{throw Error('实际运动越界');}}),/实际运动越界/);
});

test('总设计师按实际评审操作回应，区分跨接、内部回路与节奏',()=>{
  const before={program:{operations:[{op:'bridge',a:3,b:8},{op:'close',nodes:[1,3,7]}]}};
  const reply=action=>directorReply({before,action,programChanged:true,after:{program:{tempo:.16}}},1);
  assert.match(reply('remove-operation-0'),/3 和 8 之间的跨接/);
  assert.match(reply('remove-operation-1'),/附加回路/);
  assert.match(reply('tempo-slower'),/tempo 定在 0.16/);
  assert.equal(directorReply({decision:'unavailable'},1),'我保留这版。');
});
