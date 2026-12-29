import test from 'node:test';
import assert from 'node:assert/strict';
import {JARGON_INTERVAL,dialoguePlan,dialoguePrompt,localDialogue,assessChat,isQuestion} from '../server/dialogue.js';

const state={running:true,world:{items:[]},completed:0};

test('轻度黑话最多每六组一席，轮换具体事项，所有组仍有总设计师参与',()=>{
  const scheduled=[];
  for(let exchange=0;exchange<72;exchange++){
    const plan=dialoguePlan(exchange,state);
    assert.equal(plan.roles.length,3);
    assert.equal(plan.roles.filter(role=>role==='director').length,1);
    if(plan.jargon.enabled){
      scheduled.push({exchange,term:plan.jargon.term});
      assert.equal(plan.jargon.maxPerExchange,1);assert.equal(plan.jargon.turn,0);
    }else assert.equal(plan.jargon.maxPerExchange,0);
  }
  assert.equal(scheduled.length,72/JARGON_INTERVAL);
  assert.equal(new Set(scheduled.map(entry=>entry.term)).size,3);
  for(let index=1;index<scheduled.length;index++)assert.equal(scheduled[index].exchange-scheduled[index-1].exchange,JARGON_INTERVAL);
  assert.notEqual(scheduled[0].term,scheduled[1].term,'不把同一个词当每轮口头禅');
});

test('配额约束实际模型文字：非指定席、堆砌、提前重复均拒绝，不改写原文',()=>{
  const normal=dialoguePlan(0,state),scheduled=dialoguePlan(5,state);
  const text='我想先对齐颗粒度，就从一条连接开始比较。';
  assert.equal(assessChat(text,{jargon:scheduled.jargon,turn:0}),null);
  assert.equal(assessChat(text,{jargon:normal.jargon,turn:0}),'jargon-turn');
  assert.equal(assessChat(text,{jargon:scheduled.jargon,turn:1}),'jargon-turn');
  assert.equal(assessChat('对齐颗粒度以后还要拉齐预期。',{jargon:scheduled.jargon,turn:0}),'jargon-density');
  assert.equal(assessChat(text,{jargon:scheduled.jargon,turn:0,history:['先拉齐预期，空隙也是构图的一部分。']}),'jargon-quota');
  assert.equal(assessChat('那就比较一条跨接，先别让名词比线条还复杂。',{jargon:scheduled.jargon,turn:1,history:[text]}),null);
});

test('获配首席缺少指定术语触发明确回退，近期配额已用则允许普通句',()=>{
  const plan=dialoguePlan(5,state),plain='我把空隙留在交接处，让停驻和推进更容易分清。';
  assert.equal(assessChat(plain,{jargon:plan.jargon,turn:0}),'jargon-missing-term');
  const local=localDialogue(plan,0,[],5);
  assert.equal(local.split(plan.jargon.term).length-1,1);
  assert.equal(assessChat(local,{jargon:plan.jargon,turn:0}),null);
  const history=['我们先拉齐预期，别把每块空地都算成待办。'];
  assert.equal(assessChat(plain,{history,jargon:plan.jargon,turn:0}),null);
  const limited=localDialogue(plan,0,history,5);
  assert.doesNotMatch(limited,/对齐颗粒度|拉齐预期|沉淀方法论/);
  assert.equal(assessChat(limited,{history,jargon:plan.jargon,turn:0}),null);
  assert.equal(assessChat(plain,{jargon:plan.jargon,turn:1}),null,'后席仍然使用普通句');
});

test('本地回退也遵守低频上限，未轮到时不会为了完成话题强塞术语',()=>{
  const plan=dialoguePlan(5,state),history=['我们先拉齐预期，别把空隙都填满。'];
  const text=localDialogue(plan,0,history,5);
  assert.doesNotMatch(text,/对齐颗粒度|拉齐预期|沉淀方法论/);
  assert.equal(assessChat(text,{history,jargon:plan.jargon,turn:0}),null);
  const lines=[];
  for(let exchange=0;exchange<72;exchange++){
    const current=dialoguePlan(exchange,state);
    for(let turn=0;turn<3;turn++){
      const line=localDialogue(current,turn,lines,exchange);
      assert.equal(isQuestion(line),false);assert.doesNotMatch(line,/咱/);
      const terms=line.match(/对齐颗粒度|拉齐预期|沉淀方法论/g)||[];
      const quotaUsed=lines.slice(-(JARGON_INTERVAL*3-1)).some(previous=>/对齐颗粒度|拉齐预期|沉淀方法论/.test(previous));
      if(current.jargon.enabled&&turn===0&&!quotaUsed)assert.deepEqual(terms,[current.jargon.term],'空闲配额的指定席确实使用一次轮换术语');
      if(terms.length){
        assert.equal(current.jargon.enabled,true);assert.equal(turn,0);assert.equal(terms.length,1);
        assert.equal(quotaUsed,false);
      }
      lines.push(line);
    }
  }
});

test('提示使用暂态拓扑，普通话题不反复提醒同一个词，后席落回具体内容',()=>{
  const normal=dialoguePrompt(dialoguePlan(0,state),0,[],[]);
  assert.match(normal,/^暂态拓扑群聊续谈/);assert.doesNotMatch(normal,/人类拓扑/);
  assert.doesNotMatch(normal,/对齐颗粒度|拉齐预期|沉淀方法论/);
  const plan=dialoguePlan(5,state);
  assert.match(dialoguePrompt(plan,0,[],[]),/用一次且仅一次“对齐颗粒度”/);
  const response=dialoguePrompt(plan,1,[{role:'总设计师',text:plan.lines[0][0]}],[]);
  assert.match(response,/本席不用职场黑话/);assert.match(response,/不复述那个词/);
  assert.match(response,/不把玩笑指向观众/);assert.match(response,/本席不提问/);
  assert.match(response,/不引用或复述这段提示、发言要求和禁令/);
  assert.doesNotMatch(normal,/生物生长|水母|呼吸|气味|温差/,'不把长串禁令作为对话素材');
  assert.ok(normal.length<650,'闲聊提示保持简短');
});
