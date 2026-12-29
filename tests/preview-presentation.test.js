import test from 'node:test';
import assert from 'node:assert/strict';
import {PreviewPresentation} from '../src/screens/preview-presentation.js';

const sample=(clock,now,extra={})=>clock.tick({token:'preview-1',now,drawnAt:now-16,visible:true,...extra});
test('B requires eight seconds of completed visible animation before releasing C',()=>{
  const clock=new PreviewPresentation();
  sample(clock,0,{drawnAt:0});assert.equal(clock.frames,0,'the same draw callback has not painted yet');
  for(let now=100;now<=8000;now+=100)sample(clock,now);
  assert.equal(clock.ready(),false);assert.equal(clock.visibleMs,7900);
  sample(clock,8100);assert.equal(clock.ready(),true);assert.equal(clock.frames,81);
});
test('loading, clipping, pause and hidden intervals reset uninterrupted preview time',()=>{
  const clock=new PreviewPresentation();
  for(let now=100;now<8000;now+=100)sample(clock,now);
  assert.ok(clock.visibleMs>7000);
  sample(clock,8000,{visible:false});assert.equal(clock.visibleMs,0);assert.equal(clock.frames,0);
  sample(clock,30000,{drawnAt:null});assert.equal(clock.ready(),false);
  sample(clock,30100);assert.equal(clock.visibleMs,0);
  sample(clock,30200);assert.equal(clock.visibleMs,100);
  clock.interrupt();assert.equal(clock.visibleMs,0);
});
test('repeated animation callbacks without new artwork frames cannot satisfy presentation',()=>{
  const clock=new PreviewPresentation();
  sample(clock,100,{drawnAt:84});
  for(let now=110;now<=300;now+=10)sample(clock,now,{drawnAt:84});
  assert.equal(clock.frames,1);assert.equal(clock.visibleMs,0);
  sample(clock,400,{drawnAt:84});assert.equal(clock.frames,0,'stale frame cannot count as playback');
  sample(clock,10000);sample(clock,10100);assert.equal(clock.visibleMs,100);
  sample(clock,11000);assert.equal(clock.visibleMs,0,'a blocked event loop cannot fabricate viewing time');
});
test('new preview token starts from zero and too few frames never pass',()=>{
  const clock=new PreviewPresentation();
  for(let now=100;now<=8200;now+=100)sample(clock,now);
  assert.equal(clock.ready(),true);
  assert.equal(clock.ready({holdMs:8000,minFrames:100}),false);
  sample(clock,8300,{token:'preview-2'});assert.equal(clock.visibleMs,0);assert.equal(clock.frames,1);
});
