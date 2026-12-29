import test from 'node:test';
import assert from 'node:assert/strict';
import { nextFrameSlot } from '../src/frame-cadence.js';

test('30 fps on 60, 75 and 120 Hz displays with no burst after suspension',()=>{
  for(const hz of [60,75,120]){
    let previous=null, frames=0;
    for(let i=0;i<hz*10;i++){
      const slot=nextFrameSlot(previous,i*1000/hz,30);
      if(slot!==null){previous=slot;frames++;}
    }
    assert.equal(frames,300);
    const resumed=nextFrameSlot(previous,65_000,30);
    assert.ok(65_000-resumed<1000/30);
    assert.equal(nextFrameSlot(resumed,65_001,30),null);
  }
});
