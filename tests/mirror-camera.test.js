import test from 'node:test';
import assert from 'node:assert/strict';
import {CameraRecoveryPolicy,cameraConstraints,cameraMissing,chooseCamera} from '../src/mirror/camera-policy.js';
const device=(deviceId,label)=>({kind:'videoinput',deviceId,label});

test('available built-in camera is selected explicitly ahead of default phone and USB',()=>{
  const devices=[device('phone','iPhone Camera'),device('usb','USB UVC Camera'),device('mac','MacBook Air的相机 (0000:0001)')];
  const chosen=chooseCamera(devices);assert.equal(chosen.deviceId,'mac');assert.equal(chosen.selection,'built-in');
  assert.deepEqual(cameraConstraints(chosen).video.deviceId,{exact:'mac'});
  assert.equal(chooseCamera(devices.slice(0,2)).deviceId,'usb');
  assert.equal(cameraMissing([devices[2]],'phone'),true);assert.equal(cameraMissing([devices[2]],'mac'),false);
});

test('hidden labels use permission fallback, while a known available camera never relies on OS default',()=>{
  assert.equal(chooseCamera([device('one','')]),null);assert.equal(cameraConstraints(null).video.deviceId,undefined);
  assert.equal(cameraConstraints(null).video.facingMode,'user');
  assert.equal(chooseCamera([device('capture','HD Webcam')]).deviceId,'capture');
  assert.equal(chooseCamera([{kind:'audioinput',deviceId:'audio',label:'Built-in Microphone'}]),null);
  assert.equal(cameraMissing([],''),false);
});

test('native MediaDeviceInfo prototype getters retain the selected exact id',()=>{
  const native=Object.create({get kind(){return 'videoinput';},get label(){return 'MacBook Air的相机';},get deviceId(){return 'builtin-id';}});
  assert.deepEqual({...native},{});
  assert.deepEqual(cameraConstraints(chooseCamera([native])).video.deviceId,{exact:'builtin-id'});
});

test('eight visible seconds without video progress trigger limited, single-flight checks',()=>{
  const policy=new CameraRecoveryPolicy();policy.resetClock(0,1000);
  assert.equal(policy.observe(0,8999),false);assert.equal(policy.observe(0,9000),true);
  assert.equal(policy.beginCheck(9000),true);assert.equal(policy.beginCheck(30000,{force:true}),false);
  policy.endCheck();assert.equal(policy.beginCheck(10000),false);assert.equal(policy.beginCheck(24000),true);policy.endCheck();
  assert.equal(policy.allowRestart(),true);assert.equal(policy.allowRestart(),true);assert.equal(policy.allowRestart(),false);
  policy.resetClock(0,30000);assert.equal(policy.allowRestart(),false);
  policy.observe(5,35000);assert.equal(policy.allowRestart(),true);
});

test('advancing black video and hidden time never create a stalled-video restart',()=>{
  const policy=new CameraRecoveryPolicy();policy.resetClock(0,1000);
  for(let second=1;second<=30;second++)assert.equal(policy.observe(second,1000+second*1000),false);
  assert.equal(policy.observe(30,100000,{visible:false}),false);
  assert.equal(policy.observe(30,107999),false);
  assert.equal(policy.observe(30,108000),true);
  policy.resetRetries();assert.equal(policy.allowRestart(),true);
});

test('hidden hardware events keep one pending check without resetting automatic retry budget',()=>{
  const policy=new CameraRecoveryPolicy();assert.equal(policy.deviceCheckPending,false);
  policy.allowRestart();policy.allowRestart();policy.noteDeviceChange();policy.noteDeviceChange();
  policy.observe(0,90000,{visible:false,live:false});assert.equal(policy.deviceCheckPending,true);
  assert.equal(policy.beginCheck(90001,{force:true}),true);policy.consumeDeviceChange();
  assert.equal(policy.deviceCheckPending,false);assert.equal(policy.allowRestart(),false);
  policy.noteDeviceChange();assert.equal(policy.beginCheck(90002,{force:true}),false);
  policy.endCheck();assert.equal(policy.deviceCheckPending,true);
  // A permission failure is not a hardware event and creates no pending retry.
  const denied=new CameraRecoveryPolicy();denied.observe(0,90000,{live:false});assert.equal(denied.deviceCheckPending,false);
});
