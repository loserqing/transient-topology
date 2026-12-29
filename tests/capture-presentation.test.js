import test from 'node:test';
import assert from 'node:assert/strict';
import {CapturePresentation} from '../src/screens/capture-presentation.js';

test('a decoded, fully visible capture needs real foreground viewing time',()=>{
  const clock=new CapturePresentation();
  const tick=(now,visible=true,token='a')=>clock.tick({token,now,visible});
  tick(0,false);tick(10000,false);assert.equal(tick(10100),0);
  for(let now=10200;now<=12300;now+=100)tick(now);
  assert.equal(clock.visibleMs,2200);
  assert.equal(tick(12400,true,'b'),0,'a new capture never inherits viewing time');
});

test('hidden, clipped, unloaded and stalled intervals cannot acknowledge a photo',()=>{
  const clock=new CapturePresentation();
  const tick=(now,visible=true)=>clock.tick({token:'a',now,visible});
  tick(0);tick(100);tick(200,false);tick(20000);tick(20100);
  assert.equal(clock.visibleMs,200);
  tick(80000);assert.equal(clock.visibleMs,200,'long rAF stalls do not count');
  clock.interrupt();tick(90000);assert.equal(clock.visibleMs,200);
  tick(90100);assert.equal(clock.visibleMs,300);
});
