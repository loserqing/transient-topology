import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync,copyFileSync,appendFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canChooseIndependent} from '../server/arrangement-screen.js';
import {evaluateQuota,nativeQuota,quotaInput,quotaMessage,refreshQuota} from '../server/quota.js';

const host=process.platform==='darwin'&&process.arch==='arm64';
function fixture(n,independent=[],edges=[[1,2]]){
  return {items:Array.from({length:n},(_,id)=>({id,phase:'active',
    arrangement:{mode:independent.includes(id)?'independent':'cluster'}})),
    connections:edges.map(([a,b])=>({a,b}))};
}
const examples=[
  ['还不到六件',fixture(4),false],['第六件',fixture(5),true],
  ['第十二件',fixture(11,[0]),true],['只改变上件',fixture(11,[10]),false],
  ['仅移除连线',fixture(11,[0],[]),false],['尚无第三个名额',fixture(16,[3,4]),false],
  ['第十八件',fixture(17,[3,4]),true],['移出最老独立件',fixture(18,[0,3,4]),true],
  ['移出非独立件',fixture(18,[3,4,5]),false],['只剩淘汰连线',fixture(18,[3,4],[[0,2]]),false],
];
for(const phase of ['archived','dissolving']){
  const gone=fixture(6,[0]);gone.items[0].phase=phase;
  const stale=fixture(6,[],[[1,0]]);stale.items[0].phase=phase;
  examples.push([phase+'不占名额',gone,true],[phase+'不保留连线',stale,false]);
}
const birth=fixture(5);birth.items.at(-1).phase='birth';examples.push(['新生计入',birth,true]);
test('配额边界分别隔离数量、连续独立、有效连接、满载换班、生命周期',()=>{
  for(const [name,world,expected] of examples)assert.equal(canChooseIndependent(world),expected,name);
});
test('原生程序与 JS 配额判定一致，B 展示已编译的契约原文', {skip:!host},async()=>{
  const source=readFileSync(new URL('../native/quota/main.truss',import.meta.url),'utf8');
  for(const [name,world,expected] of examples){
    const q=await evaluateQuota(world,nativeQuota);
    assert.equal(q.engine,'truss',name);assert.equal(q.allowed,expected,name);
    const card=quotaMessage(q);
    assert.ok(source.includes(card.contract.split('\n').map(line=>'    '+line).join('\n')));
    assert.match(card.verdict,expected?/允许独立/:/拒绝独立/);
  }
});
test('原生程序拒绝截断、越界、非布尔、多余字节与矛盾的淘汰输入',{skip:!host},()=>{
  const file=new URL('../native/quota/quota-darwin-arm64',import.meta.url);
  for(const bytes of [[5,0],[19,0,0,0,1],[5,6,0,0,1],[5,0,0,2,1],[5,0,0,0,1,1],[18,0,1,0,1]]){
    assert.throws(()=>execFileSync(fileURLToPath(file),[],{input:Buffer.from(bytes),timeout:1500}),e=>e.status===2);
  }
});
test('程序不可用、结果冲突或超时时回退，撤销时不能继续决策',async()=>{
  for(const runner of [()=>{throw Error('bad binary');},()=>({allowed:false}),()=>{throw Object.assign(Error(),{killed:true});}]){
    const q=await evaluateQuota(fixture(5),runner);
    assert.equal(q.engine,'javascript');assert.equal(q.allowed,true);
    assert.match(quotaMessage(q).title,/回退/);assert.equal(quotaMessage(q).contract,undefined);
  }
  const c=new AbortController();
  await assert.rejects(evaluateQuota(fixture(5),()=>{c.abort();return {allowed:true};},c.signal),{name:'AbortError'});
});
test('坐标变化无需重跑，失去有效连线时须撤销原许可',async()=>{
  const world=fixture(5);
  const q=await evaluateQuota(world,()=>({allowed:true}));
  world.items[1].x=0.2;assert.equal(refreshQuota(world,q),q);
  world.items[1].phase='dissolving';
  const revised=refreshQuota(world,q);
  assert.equal(quotaInput(world).linked,false);
  assert.equal(revised.allowed,false);assert.equal(revised.reason,'changed');
});

test('原生文件缺失、契约或二进制与构建记录不一致时只展示回退结果',{skip:!host},async t=>{
  const tmp=mkdtempSync(join(tmpdir(),'quota-mismatch-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const target=pathToFileURL(tmp+'/'),src=new URL('../native/quota/',import.meta.url);
  const copy=name=>copyFileSync(new URL(name,src),new URL(name,target));
  const run=(input,signal)=>nativeQuota(input,signal,target);
  for(const fault of ['missing','main.truss','quota-darwin-arm64']){
    if(fault!=='missing'){
      for(const file of ['main.truss','manifest.json','quota-darwin-arm64'])copy(file);
      appendFileSync(new URL(fault,target),' ');
    }
    const q=await evaluateQuota(fixture(5),run);
    assert.equal(q.allowed,true);assert.equal(q.engine,'javascript');
    assert.equal(quotaMessage(q).contract,undefined);
  }
});
