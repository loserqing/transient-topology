import test from 'node:test';
import assert from 'node:assert/strict';
import {RoundOutcomeTracker} from '../scripts/round-outcome-tracker.mjs';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const state=(succeeded=0,failed=0,scope='archive-1',extra={})=>({roundOutcomes:{scope,succeeded,failed},completed:succeeded,worldEpoch:1,messages:[],error:null,...extra});

test('cumulative failures survive clearing error and rolling every message out between 30-second samples',()=>{
  const tracker=new RoundOutcomeTracker({startedAt:1000});tracker.observe(state(3,2),{pid:1});
  const next=tracker.observe(state(4,5),{pid:1});
  assert.deepEqual(next.delta,{succeeded:1,failed:3});assert.deepEqual(next.observed,{succeeded:1,failed:3});
  assert.equal(tracker.summary().roundCountCoverage,'complete');
  assert.deepEqual(tracker.observe(state(4,5),{pid:1}).delta,{succeeded:0,failed:0});
});

test('world reset and process restart do not lose increments when persisted counter scope survives',()=>{
  const tracker=new RoundOutcomeTracker();tracker.observe(state(8,2),{pid:1});
  assert.deepEqual(tracker.observe(state(9,4,'archive-1',{completed:0,worldEpoch:2}),{pid:1}).delta,{succeeded:1,failed:2});
  assert.deepEqual(tracker.observe(state(11,7,'archive-1',{completed:2,worldEpoch:3}),{pid:2}).delta,{succeeded:2,failed:3});
  assert.equal(tracker.summary().successfulRounds,3);assert.equal(tracker.summary().failedRounds,5);assert.equal(tracker.summary().roundCountCoverage,'complete');
});

test('new process scope includes new-process outcomes but marks the unobserved old tail as a coverage gap',()=>{
  const tracker=new RoundOutcomeTracker();tracker.observe(state(8,2,'process-a'),{pid:1});
  tracker.observe(state(9,3,'process-a'),{pid:1});
  const next=tracker.observe(state(2,4,'process-b',{worldEpoch:2}),{pid:2});
  assert.deepEqual(next.delta,{succeeded:2,failed:4});assert.equal(tracker.summary().successfulRounds,3);assert.equal(tracker.summary().failedRounds,5);
  assert.equal(tracker.summary().roundCounterScopeChanges,1);assert.equal(tracker.summary().roundCountCoverage,'partial');
});

test('decreasing counters never subtract outcomes or claim complete coverage',()=>{
  const tracker=new RoundOutcomeTracker();tracker.observe(state(10,10));tracker.observe(state(12,12));
  tracker.observe(state(1,1));tracker.observe(state(2,3));
  assert.equal(tracker.summary().successfulRounds,4);assert.equal(tracker.summary().failedRounds,5);assert.equal(tracker.summary().roundCounterResets,1);
  assert.equal(tracker.summary().roundCountCoverage,'partial');
});

test('legacy failure messages are deduplicated separately from snapshot errors and have bounded memory',()=>{
  const tracker=new RoundOutcomeTracker({startedAt:1000});
  const message=(id,at=1500)=>({jobId:id,at,provenance:'system',text:'本轮在这里结束：结构调用超时'});
  const legacy={completed:0,worldEpoch:1,error:'瞬时截图错误',messages:[message('before-monitor',999),message('r1')]};
  tracker.observe(legacy,{pid:1});tracker.observe(legacy,{pid:1});
  assert.equal(tracker.summary().failedRounds,1);assert.equal(tracker.summary().roundCountCoverage,'partial');
  for(let n=2;n<=1000;n++)tracker.observe({...legacy,messages:[message(`r${n}`)]},{pid:1});
  assert.equal(tracker.summary().failedRounds,1000);assert.equal(tracker.seenFailures.size,256);
  tracker.observe({...legacy,messages:[]},{pid:1});assert.equal(tracker.summary().failedRounds,1000);
});

test('legacy completed counter resets use epoch and PID boundaries instead of dropping new-session successes',()=>{
  const tracker=new RoundOutcomeTracker();tracker.observe({completed:10,worldEpoch:1},{pid:1});
  tracker.observe({completed:11,worldEpoch:1},{pid:1});tracker.observe({completed:2,worldEpoch:2},{pid:2});
  assert.equal(tracker.summary().successfulRounds,3);
});

test('a legacy-to-counter transition establishes a new baseline and remains explicitly incomplete',()=>{
  const tracker=new RoundOutcomeTracker();tracker.observe({completed:1,worldEpoch:1});tracker.observe({completed:2,worldEpoch:1});
  tracker.observe(state(5,9));tracker.observe(state(6,10));
  assert.equal(tracker.summary().successfulRounds,2);assert.equal(tracker.summary().failedRounds,1);assert.equal(tracker.summary().roundCountCoverage,'partial');
});

test('temporary legacy observations are not counted again when cumulative counters return',()=>{
  const tracker=new RoundOutcomeTracker({startedAt:1000});tracker.observe(state());
  tracker.observe({completed:1,worldEpoch:1,messages:[{jobId:'r1',at:1500,provenance:'system',text:'本轮在这里结束：超时'}]});
  tracker.observe(state(1,1));assert.equal(tracker.summary().successfulRounds,1);assert.equal(tracker.summary().failedRounds,1);
  assert.equal(tracker.summary().roundCountCoverage,'partial');
});

test('monitor process records cleared failures separately from current snapshot issues and rejects a clean verdict',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'transient-monitor-counters-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  let reads=0;const server=http.createServer((req,res)=>{
    const data=req.url==='/api/state'?state(reads?1:0,reads++?2:0,'persisted',{
      running:true,worldPaused:false,config:{mode:'live',roundTimeoutSec:240},phase:'waiting',
      screens:{a:{online:true,visible:true,stats:{camera:'live'}},b:{online:true,visible:true,stats:{}},c:{online:true,visible:true,stats:{}}},
    }):{pid:123,memory:{rss:1000,heapUsed:500},roundAgeSeconds:0,inferenceBusy:false,messages:0,images:0};
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const child=spawn(process.execPath,['scripts/monitor-exhibition.mjs','--hours=0.0004','--interval=1',`--url=http://127.0.0.1:${server.address().port}`,`--out=${directory}`],{cwd:fileURLToPath(new URL('../',import.meta.url)),stdio:'pipe'});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output+=chunk;});
  const exit=await new Promise((resolve,reject)=>{child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',reject);});
  assert.equal(exit.code,1,output);assert.equal(exit.signal,null);
  const summary=JSON.parse(await readFile(join(directory,'summary.json'),'utf8'));
  assert.equal(summary.successfulRounds,1);assert.equal(summary.failedRounds,2);assert.equal(summary.snapshotIssueSamples,0);
  assert.equal(summary.roundFailureSamples,1);assert.equal(summary.requestFailures,0);assert.equal(summary.cleanRun,false);
  const samples=(await readFile(join(directory,'samples.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(samples.some(sample=>sample.roundOutcomes.delta.failed===2&&sample.snapshotIssues.length===0));
});
