import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../server/store.js';

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
async function temporaryStore(t){const directory=await mkdtemp(join(tmpdir(),'transient-store-'));t.after(()=>rm(directory,{recursive:true,force:true}));const store=new Store(directory);await store.load();return store;}

test('slow disk coalesces 10,000 snapshots into one pending write with a shared durable receipt',async t=>{
  const store=await temporaryStore(t),write=store.writeState.bind(store),gate=deferred(),writes=[];
  store.writeState=async text=>{writes.push(JSON.parse(text));if(writes.length===1)await gate.promise;await write(text);};
  const first=store.save({revision:0}),waiting=store.save({revision:1});
  for(let revision=2;revision<=10000;revision++)assert.equal(store.save({revision}),waiting);
  assert.equal(writes.length,1);assert.equal(JSON.parse(store.pending.text).revision,10000);
  gate.resolve();await Promise.all([first,waiting]);await store.queue;
  assert.equal(writes.length,2);assert.equal(store.pending,null);assert.equal(store.writing,false);
  assert.deepEqual(await store.load(),{revision:10000});
});

test('failed state write is reported to its callers and a queued newer state still saves',async t=>{
  const store=await temporaryStore(t),write=store.writeState.bind(store),gate=deferred();let calls=0;
  store.writeState=async text=>{if(++calls===1){await gate.promise;throw Error('disk unavailable');}await write(text);};
  const first=assert.rejects(store.save({revision:1}),/disk unavailable/),second=store.save({revision:2});
  gate.resolve();await Promise.all([first,second]);await store.queue;
  assert.deepEqual(await store.load(),{revision:2});assert.equal(store.writing,false);
  await store.save({revision:3});assert.deepEqual(await store.load(),{revision:3});
});

test('round records use a completed JSON file and leave no temporary file after saving',async t=>{
  const store=await temporaryStore(t),record={id:'round-000001',trace:[],error:null};
  await store.round(record);
  assert.deepEqual(await readdir(join(store.directory,'rounds')),['round-000001.json']);
  assert.deepEqual(JSON.parse(await readFile(join(store.directory,'rounds','round-000001.json'),'utf8')),record);
});

test('artifact read preserves old unversioned compiler semantics without changing the archive',async t=>{
  const {writeFile}=await import('node:fs/promises');
  const {syntheticFacialFeatures}=await import('./fixtures/facial-features.js');
  const store=await temporaryStore(t),value={id:'work-000007',facialFeatures:syntheticFacialFeatures(),source:'legacy source'};
  const target=join(store.directory,'artifacts',value.id+'.json'),original=JSON.stringify(value);
  await writeFile(target,original);
  assert.equal((await store.readArtifact(value.id)).compilerVersion,2);
  assert.equal(await readFile(target,'utf8'),original);
  await store.artifact({...value,id:'work-000008',compilerVersion:3});
  const saved=await store.readArtifact('work-000008');
  assert.equal(saved.compilerVersion,3);
  for(const path of ['src/generation/work.js','src/generation/facial-mapping.js','shared/face-mapping.js','shared/facial-features.js'])assert.equal(typeof saved.runtimeSources[path],'string');
});
