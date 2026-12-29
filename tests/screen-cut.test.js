import test from 'node:test';
import assert from 'node:assert/strict';
import {drawScreenCut} from '../src/screen-cut.js';

test('a visible inversion composites once over the completed image and restores context',()=>{
  const calls=[],ctx={save(){calls.push('save');},restore(){calls.push('restore');},
    fillRect(...box){calls.push({box,blend:this.globalCompositeOperation,color:this.fillStyle,alpha:this.globalAlpha});}};
  assert.equal(drawScreenCut(ctx,{inverted:true,width:1920,height:1080,drawnCount:6}),true);
  assert.deepEqual(calls,['save',{box:[0,0,1920,1080],blend:'difference',color:'#ffffff',alpha:1},'restore']);
});

test('empty or non-inverted frames never turn a blank room white',()=>{
  const ctx={save(){throw Error('unexpected screen cut');}};
  for(const options of [{inverted:false,width:100,height:100,drawnCount:1},{inverted:true,width:100,height:100,drawnCount:0},{inverted:true,width:0,height:100,drawnCount:1}]){
    assert.equal(drawScreenCut(ctx,options),false);
  }
});
