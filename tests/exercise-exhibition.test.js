import test from 'node:test';
import assert from 'node:assert/strict';
import {parseExerciseArgs,recentAudienceAt,exerciseBlockReason,runExercise} from '../scripts/exercise-exhibition.mjs';

const initial=now=>({worldEpoch:1,running:true,worldPaused:false,config:{mode:'live',chatModel:'actual-chat',codeModel:'actual-code'},cooldownUntil:0,completed:0,phase:'waiting',job:null,pendingAdmission:null,pendingPreview:null,pendingCapture:null,
  screens:{a:{online:true,visible:true,stats:{camera:'live'}},b:{online:true,visible:true},c:{online:true,visible:true}},presence:{present:false,at:now}});

test('load driver requires an explicit local isolated URL and refuses production port 18130',()=>{
  for(const args of [[],['--url=http://127.0.0.1:18130'],['--url=http://example.com:18132'],['--url=http://localhost'],['--url=http://localhost:18132/api'],['--url=http://localhost:18132','--hours=0']])assert.throws(()=>parseExerciseArgs(args));
  const options=parseExerciseArgs(['--url','http://127.0.0.1:18132/','--hours=8','--out=/tmp/exercise-test','--allow-no-camera']);
  assert.equal(options.url,'http://127.0.0.1:18132');assert.equal(options.hours,8);assert.equal(options.allowNoCamera,true);
});

test('real visitors, recent camera jobs, missing screens and uncertain camera absence all defer synthetic load',()=>{
  const now=100000,state=initial(now);
  assert.equal(exerciseBlockReason(state,now,-Infinity),null);
  state.presence={present:true,at:now};const recent=recentAudienceAt(state,now);
  assert.equal(exerciseBlockReason(state,now,recent),'real-audience-priority');
  state.presence={present:false,at:now+1000};assert.equal(exerciseBlockReason(state,now+1000,recent),'real-audience-priority');
  state.presence={present:false,at:now+46000};assert.equal(exerciseBlockReason(state,now+46000,recent),null);
  state.presence.at=now;assert.equal(exerciseBlockReason(state,now+46000,recent),'absence-not-confirmed');
  state.screens.a.stats.camera='denied';assert.equal(exerciseBlockReason(state,now+46000,recent),'camera-not-live');
  assert.equal(exerciseBlockReason(state,now+46000,recent,{allowNoCamera:true}),null);
  state.presence={present:true,at:now+46000};assert.equal(exerciseBlockReason(state,now+46000,recent,{allowNoCamera:true}),'real-audience-priority');
  state.job={id:'real',source:'camera'};assert.equal(recentAudienceAt(state,now+47000,recent),now+47000);
  state.job=null;state.screens.b.visible=false;assert.equal(exerciseBlockReason(state,now+47000,recent,{allowNoCamera:true}),'b-not-visible');
});

test('wall-clock loop spaces actual synthetic requests, honors complete server rounds and reserves a five-minute tail',async()=>{
  let now=100000,serial=0,acceptedAt=null;const posts=[],events=[];let writtenSummary;
  const state=initial(now),started=now;
  const result=await runExercise({url:'http://127.0.0.1:18132',hours:.25,out:'/unused',allowNoCamera:false},{
    now:()=>now,random:()=>.5,sleep:async ms=>{now+=ms;},writeEvent:async event=>events.push(event),writeSummary:async value=>{writtenSummary=value;},
    request:async(path,body)=>{
      if(path==='/api/state'){
        state.presence.at=now;
        if(state.job&&now-acceptedAt>=60000){const jobId=state.job.id;state.job=null;state.completed++;state.latestArtifact={jobId,id:`work-${String(serial).padStart(6,'0')}`,provenance:'model',modelTrace:[{role:'generate',model:'actual-code',metrics:{ok:true,seconds:25}}]};state.lastAdmission={artifactId:state.latestArtifact.id};}
        return structuredClone(state);
      }
      assert.equal(path,'/api/admin/simulate');assert.deepEqual(body,{});assert.equal(state.job,null);
      const jobId=`round-${String(++serial).padStart(6,'0')}`;state.job={id:jobId,source:'synthetic'};acceptedAt=now;posts.push(now);return {accepted:true,jobId};
    },
  });
  assert.ok(posts.length>=4);assert.ok(posts.every(at=>at<started+600000));
  for(let i=1;i<posts.length;i++)assert.ok(posts[i]-posts[i-1]>=90000&&posts[i]-posts[i-1]<=120000);
  assert.equal(result.actualElapsedSeconds,900);assert.equal(result.reachedTarget,true);assert.equal(result.submitted,result.admitted);assert.equal(result.unfinishedOwnedRound,null);
  assert.equal(events.filter(event=>event.type==='owned-round-ended').every(event=>event.artifactProvenance==='model'&&event.modelEvidence[0].model==='actual-code'),true);
  assert.equal(events.some(event=>event.reason==='final-five-minutes'),true);assert.equal(writtenSummary,result);
});

test('SIGTERM-style abort exits the trigger loop without cancelling an accepted round',async()=>{
  let now=100000;const controller=new AbortController(),paths=[],events=[];let accepted=false;
  const result=await runExercise({url:'http://127.0.0.1:18132',hours:8,out:'/unused',allowNoCamera:false},{
    signal:controller.signal,now:()=>now,random:()=>0,sleep:async ms=>{now+=ms;if(accepted)controller.abort();},writeEvent:async event=>events.push(event),writeSummary:async()=>{},
    request:async path=>{paths.push(path);if(path==='/api/state')return initial(now);accepted=true;return {accepted:true,jobId:'round-000001'};},
  });
  assert.equal(result.interrupted,true);assert.equal(result.submitted,1);assert.equal(result.unfinishedOwnedRound.jobId,'round-000001');
  assert.ok(paths.every(path=>['/api/state','/api/admin/simulate'].includes(path)));assert.equal(events.at(-1).type,'finished');
});

test('unavailable service retries with bounded backoff and never manufactures model success',async()=>{
  let now=100000;const sleeps=[],events=[];
  const result=await runExercise({url:'http://127.0.0.1:18132',hours:.02,out:'/unused',allowNoCamera:false},{
    now:()=>now,sleep:async ms=>{sleeps.push(ms);now+=ms;},writeEvent:async event=>events.push(event),writeSummary:async()=>{},request:async()=>{throw Error('offline');},
  });
  assert.deepEqual(sleeps,[10000,20000,40000,2000]);assert.equal(result.submitted,0);assert.equal(result.admitted,0);assert.equal(result.requestFailures,4);assert.equal(result.reachedTarget,true);
  assert.ok(events.some(event=>event.type==='request-error'));
});
