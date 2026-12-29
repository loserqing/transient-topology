import test from 'node:test';
import assert from 'node:assert/strict';
import {FAMILIES,createGeneratedWork} from '../src/generation/index.js';
import {GeometryWork} from '../src/generation/work.js';
import {measurePreviewEnvelope,createPreviewFraming} from '../src/screens/preview-framing.js';
import {syntheticFacialFeatures} from './fixtures/facial-features.js';

import * as original from './fixtures/preview-framing-reference.js';
const build=(seed=1771,extra={})=>createGeneratedWork({version:1,family:'gear',variant:'planetary',count:24,tempo:.14,operations:[],...extra},
  {seed,facialFeatures:syntheticFacialFeatures()});

test('cold and cached framing exactly match the preserved algorithm for all 36 forms with real feature topology',()=>{
  for(const family of FAMILIES)for(const variant of family.variants){
    const work=build(1771,{family:family.id,variant});
    work.update({time:31.81,signals:{pullX:.7,pullY:-.3,coupling:.5,phase:2,motionTime:9,permitGate:.4}});
    const state=work.exportState(),frame=structuredClone(work.geometry());
    const expected=original.createPreviewFraming(work);
    assert.deepEqual(createPreviewFraming(work),expected,`${family.id}/${variant} cold`);
    assert.deepEqual(createPreviewFraming(work),expected,`${family.id}/${variant} cached`);
    assert.deepEqual(work.exportState(),state);assert.deepEqual(work.geometry(),frame);
  }
});

test('the same graph reconstructed for a B card reuses immutable bounds and keeps its current frame untouched',()=>{
  const first=build(2711),cached=measurePreviewEnvelope(first),second=build(2711);
  second.update({time:88.7,signals:{motionTime:12,pullX:.5,coupling:.8}});
  const frame=second.geometry(),state=second.exportState();
  assert.equal(measurePreviewEnvelope(second),cached);
  assert.equal(second.geometry(),frame);assert.deepEqual(second.exportState(),state);assert.ok(Object.isFrozen(cached));
});

test('different exact graphs, seeds and tempos cannot collide through a short graphSignature',()=>{
  const first=build(3711),firstBounds=measurePreviewEnvelope(first);
  const seed=build(3712),tempo=build(3711,{tempo:.3}),graph=build(3711,{openness:.65});
  for(const work of [seed,tempo,graph]){
    work.graphSignature=first.graphSignature;
    const bounds=measurePreviewEnvelope(work);
    assert.notEqual(bounds,firstBounds);assert.deepEqual(bounds,original.measurePreviewEnvelope(work));
  }
});

test('cache evicts old envelopes after 32 entries while promoting recently used ones',()=>{
  const first=build(4711),firstBounds=measurePreviewEnvelope(first),recent=build(4712),recentBounds=measurePreviewEnvelope(recent);
  for(let i=0;i<30;i++)measurePreviewEnvelope(build(4720+i));
  assert.equal(measurePreviewEnvelope(recent),recentBounds);
  measurePreviewEnvelope(build(4800));
  assert.equal(measurePreviewEnvelope(recent),recentBounds);
  const newFirst=measurePreviewEnvelope(first);
  assert.notEqual(newFirst,firstBounds);assert.deepEqual(newFirst,firstBounds);
});

test('cache memory is bounded by key size as well as entry count',()=>{
  const first=build(5711);first.graph.cacheSizeProbe='a'.repeat(145000);
  const originalBounds=measurePreviewEnvelope(first);
  for(let i=0;i<4;i++){const work=build(5720+i);work.graph.cacheSizeProbe='b'.repeat(145000);measurePreviewEnvelope(work);}
  const evicted=measurePreviewEnvelope(first);assert.notEqual(evicted,originalBounds);assert.deepEqual(evicted,originalBounds);
  first.graph.cacheSizeProbe='c'.repeat(530000);
  assert.notEqual(measurePreviewEnvelope(first),measurePreviewEnvelope(first),'an oversized key is never retained');
});

test('modified runtimes are sampled every time and restore the live state even on failure',()=>{
  const work=build(6711);let calls=0;
  work.update=function(input){calls++;return GeometryWork.prototype.update.call(this,input);};
  const first=measurePreviewEnvelope(work);assert.equal(calls,385);
  calls=0;assert.deepEqual(measurePreviewEnvelope(work),first);assert.equal(calls,385);
  work.update({time:73,signals:{motionTime:3}});const saved=work.exportState();
  work.update=function(input){if(input.time===0)throw new Error('sampling failure');return GeometryWork.prototype.update.call(this,input);};
  assert.throws(()=>measurePreviewEnvelope(work),/sampling failure/);assert.deepEqual(work.exportState(),saved);
});
