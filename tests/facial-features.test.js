import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_GROUPS, validateFacialFeatures, describeFacialFeatures } from '../shared/facial-features.js';
import { syntheticFacialFeatures } from './fixtures/facial-features.js';
import { describeFace } from '../public/mirror-runtime/measurements.js';
import { FaceLandmarker } from '../public/assets/mediapipe-tasks/vision_bundle.mjs';

const cameraPoints=features=>features.points.map(([x,y,z])=>({x:.5+x/1.28*300/640,y:.5+y/1.28*300/480,z:z/1.28*300/640}));

test('facial feature contract preserves legacy absence and returns an independent quantized copy',()=>{
  assert.equal(validateFacialFeatures(),null);assert.equal(validateFacialFeatures(null),null);
  const raw=syntheticFacialFeatures();raw.points[477]=[.123456789,-.123456789,.000006];
  const copy=validateFacialFeatures(raw);
  assert.deepEqual(copy.points[477],[.12346,-.12346,.00001]);
  assert.notEqual(copy,raw);assert.notEqual(copy.points,raw.points);assert.notEqual(copy.points[0],raw.points[0]);
  copy.points[0][0]=2;assert.notEqual(raw.points[0][0],2);
  assert.ok(JSON.stringify(copy).length<14000);
});

test('facial feature schema rejects unsupported versions, extra fields and malformed landmark arrays',()=>{
  const valid=syntheticFacialFeatures();
  for(const input of [[],false,1,'face',{}, {...valid,version:2},{...valid,identity:'x'}, {...valid,points:valid.points.slice(1)}, {...valid,points:Array(478)}, {...valid,points:{length:478}}]){
    assert.throws(()=>validateFacialFeatures(input),/Invalid facialFeatures/);
  }
  for(const triple of [[],[0,1],[0,1,2,3],Array(3),{x:0,y:1,z:2},[0,1,'2'],[0,1,NaN],[0,1,Infinity],[0,1,4.00001],[0,-4.00001,0]]){
    const input=syntheticFacialFeatures();input.points[477]=triple;
    assert.throws(()=>validateFacialFeatures(input),/Invalid facialFeatures/);
  }
  const extra=syntheticFacialFeatures();extra.points[0].metadata='x';assert.throws(()=>validateFacialFeatures(extra),/xyz/);
  const boundary=syntheticFacialFeatures();boundary.points[477]=[-4,4,-4];assert.deepEqual(validateFacialFeatures(boundary).points[477],[-4,4,-4]);
});

test('facial feature validation rejects flattened and collapsed ovals after quantization',()=>{
  const indices=FEATURE_GROUPS[0].indices;
  for(const point of [(i)=>[0,i*.01,0],(i)=>[i*.01,i*.01,0],()=>[0,0,0]]){
    const raw=syntheticFacialFeatures();indices.forEach((id,i)=>{raw.points[id]=point(i);});
    assert.throws(()=>validateFacialFeatures(raw),/degenerate/);
  }
});

test('facial feature boundary rejects accessors, symbols, hidden extras and custom prototypes without invoking getters',()=>{
  let getterCalls=0;
  for(const mutate of [
    raw=>{Object.setPrototypeOf(raw,{inherited:true});},
    raw=>{Object.defineProperty(raw,'version',{get(){getterCalls++;return 1;}});},
    raw=>{Object.defineProperty(raw,'points',{get(){getterCalls++;return [];}});},
    raw=>{raw[Symbol('extra')]=true;},
    raw=>{Object.defineProperty(raw,'extra',{value:true});},
    raw=>{raw.points[Symbol('extra')]=true;},
    raw=>{Object.defineProperty(raw.points,'extra',{value:true});},
    raw=>{Object.defineProperty(raw.points,'3',{get(){getterCalls++;return [0,0,0];}});},
    raw=>{Object.setPrototypeOf(raw.points,Object.create(Array.prototype));},
    raw=>{raw.points[0][Symbol('extra')]=true;},
    raw=>{Object.defineProperty(raw.points[0],'extra',{value:true});},
    raw=>{Object.defineProperty(raw.points[0],'1',{get(){getterCalls++;return 0;}});},
  ]){
    const raw=syntheticFacialFeatures();mutate(raw);
    assert.throws(()=>validateFacialFeatures(raw),/Invalid facialFeatures/);
  }
  assert.equal(getterCalls,0);
});

test('feature group paths use actual local MediaPipe contour and tessellation connections',()=>{
  assert.equal(FEATURE_GROUPS.length,8);
  const edges=FaceLandmarker.FACE_LANDMARKS_TESSELATION;
  const hasEdge=(a,b)=>edges.some(e=>(e.start===a&&e.end===b)||(e.start===b&&e.end===a));
  for(const group of FEATURE_GROUPS){
    assert.equal(new Set(group.indices).size,group.indices.length);
    group.indices.forEach((id,i)=>{
      assert.ok(id>=0&&id<478);
      if(i+1<group.indices.length || group.closed)assert.ok(hasEdge(id,group.indices[(i+1)%group.indices.length]),`${group.id}: ${id}`);
    });
  }
});

test('compact feature description exposes measured geometry and responds to mouth, eye and nose changes',()=>{
  assert.equal(describeFacialFeatures(null),null);
  const base=describeFacialFeatures(syntheticFacialFeatures());
  const changed=describeFacialFeatures(syntheticFacialFeatures({mouthOpen:.16,eyeTilt:12,noseDepth:-.32}));
  assert.equal(base.landmarks,478);assert.equal(base.version,1);
  assert.ok(changed.mouthOpenRatio>base.mouthOpenRatio);
  assert.ok(Math.abs(changed.eyeRollDegrees-12)<.01);
  assert.ok(changed.relativeNoseDepth<base.relativeNoseDepth);
  assert.equal(Object.keys(base.regionSpans).length,8);assert.ok(base.noseWidth>0);
  assert.ok(JSON.stringify(base).length<650);
  assert.equal(base.emotion,undefined);assert.equal(base.identity,undefined);
});

test('A retains the original contour and measurements while adding 478 xyz in the same pixel-aspect space',()=>{
  const features=syntheticFacialFeatures();const points=cameraPoints(features);
  const actual=describeFace(points,640,480);
  const legacy=describeFace(points.map(({x,y})=>({x,y})),640,480);
  assert.ok(actual);assert.equal(actual.face.length,32);assert.deepEqual(actual.face,legacy.face);assert.deepEqual(actual.measurements,legacy.measurements);
  assert.deepEqual(actual.facialFeatures,features);assert.equal(legacy.facialFeatures,null);
  assert.equal(actual.facialFeatures.points[1][2],-.18);
});

test('A rejects partial or out-of-contract depth instead of silently inventing a 2D fallback',()=>{
  const points=cameraPoints(syntheticFacialFeatures());
  delete points[20].z;assert.equal(describeFace(points,640,480),null);
  points[20].z=NaN;assert.equal(describeFace(points,640,480),null);
  points[20].z=100;assert.equal(describeFace(points,640,480),null);
});
