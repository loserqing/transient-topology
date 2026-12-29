import test from 'node:test';
import assert from 'node:assert/strict';
import {exhibitionProfile,newExhibitionSession} from '../server/profile.js';
import {DEFAULT_CONFIG} from '../shared/roles.js';
import {mkdtemp,readFile,writeFile,mkdir,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../server/store.js';
import {Coordinator} from '../server/coordinator.js';

test('exhibition startup replaces stale tuning without disabling conversation on capture pause',()=>{
  const result=exhibitionProfile({running:false,worldPaused:false,config:{idleEnabled:false,idleIntervalSec:120,chatModel:'obsolete',mode:'rehearsal'}});
  assert.deepEqual(result,DEFAULT_CONFIG);
});
test('an explicit system stop survives startup and rehearsal needs a developer flag',()=>{
  const stopped={running:false,worldPaused:true,config:{idleEnabled:false}};
  assert.equal(exhibitionProfile(stopped).idleEnabled,false);
  assert.equal(exhibitionProfile(stopped).mode,'live');
  assert.equal(exhibitionProfile(stopped,{rehearsal:true}).mode,'rehearsal');
});

test('a new session clears old admission and artwork state without recycling IDs or changing stop preferences',()=>{
  const saved={version:1,serial:42,completed:19,worldEpoch:7,running:false,worldPaused:true,
    config:{...DEFAULT_CONFIG,idleEnabled:false},world:{items:[{artifactId:'work-000041'}]},
    worldSummary:{active:[{id:'w001'}]},latestArtifact:{id:'work-000041'},
    pendingAdmission:{token:'old-admission',artifact:{id:'work-000042',jobId:'round-000042'}},
    lastAdmission:{token:'old-receipt',artifactId:'work-000041',worldId:'w001'}};
  const before=structuredClone(saved),next=newExhibitionSession(saved);
  for(const field of ['world','worldSummary','latestArtifact','pendingAdmission','lastAdmission'])assert.equal(next[field],null);
  assert.equal(next.completed,0);assert.equal(next.worldEpoch,8);assert.equal(next.serial,42);
  assert.equal(next.running,false);assert.equal(next.worldPaused,true);assert.deepEqual(next.config,saved.config);
  assert.equal(exhibitionProfile(next).idleEnabled,false,'the explicit whole-system stop still survives profile initialization');
  next.config.chatModel='changed-in-new-session';
  assert.deepEqual(saved,before,'transition does not mutate or share mutable state with the checkpoint');
  assert.equal(newExhibitionSession(next).worldEpoch,9,'even an empty process restart invalidates old C clients');
});

test('first startup retains default running semantics and rejects unsafe epoch rollover',()=>{
  const next=newExhibitionSession();
  assert.equal(next.worldEpoch,1);assert.equal(next.running,undefined);assert.equal(next.serial,undefined);
  assert.equal(next.completed,0);assert.equal(next.world,null);
  for(const epoch of [-1,.5,NaN,'2',Number.MAX_SAFE_INTEGER])assert.throws(()=>newExhibitionSession({worldEpoch:epoch}),/版本/);
});

test('Store startup persists an empty session before coordinator recovery and retains historical files',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'human-topology-session-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const store=new Store(directory);await store.load();
  await mkdir(join(directory,'rounds'));
  const artifactPath=join(directory,'artifacts','work-000012.json'),roundPath=join(directory,'rounds','round-000012.json');
  await writeFile(artifactPath,'{"id":"work-000012"}');await writeFile(roundPath,'{"id":"round-000012"}');
  const saved={version:1,serial:12,completed:11,worldEpoch:4,running:true,worldPaused:false,config:{...DEFAULT_CONFIG},
    world:{items:[{artifactId:'work-000011'}]},latestArtifact:{id:'work-000011'},lastAdmission:{token:'old'},
    pendingAdmission:{token:'unfinished',artifact:{id:'work-000012',jobId:'round-000012'}}};
  await store.save(saved);
  const loaded=await store.load(),next=newExhibitionSession(loaded);
  await store.checkpoint(loaded);await store.save(next);
  const coordinator=await new Coordinator({store,llm:{}}).init();
  assert.equal(coordinator.world,null);assert.equal(coordinator.latestArtifact,null);assert.equal(coordinator.pendingAdmission,null);
  assert.equal(coordinator.job,null);assert.equal(coordinator.phase,'waiting');assert.equal(coordinator.completed,0);
  assert.equal(coordinator.serial,12);assert.equal(coordinator.worldEpoch,5);assert.equal(coordinator.running,true);
  const checkpoint=await readdir(join(directory,'checkpoints'));
  assert.equal(checkpoint.length,1);
  assert.deepEqual(JSON.parse(await readFile(join(directory,'checkpoints',checkpoint[0]),'utf8')),saved);
  assert.equal(await readFile(artifactPath,'utf8'),'{"id":"work-000012"}');
  assert.equal(await readFile(roundPath,'utf8'),'{"id":"round-000012"}');
  assert.deepEqual(await store.load(),next);
});
