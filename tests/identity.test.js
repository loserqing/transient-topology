import test from 'node:test';
import assert from 'node:assert/strict';
import {identityFor,identityMotif} from '../shared/identity.js';
import {faceMapping} from '../shared/face-mapping.js';

const ellipse=(width,height,dx=0,dy=0)=>Array.from({length:32},(_,i)=>({x:dx+width*Math.cos(i*Math.PI/16),y:dy+height*Math.sin(i*Math.PI/16)}));
test('one temporary identity survives round to artifact; repeated observations are separate',()=>{
  assert.deepEqual(identityFor('round-000041'),identityFor('work-000041'));
  assert.notDeepEqual(identityFor('round-000041'),identityFor('round-000042'));
});
test('geometric signature preserves observed proportions and ignores camera translation',()=>{
  const a=identityMotif(ellipse(.4,.6)),b=identityMotif(ellipse(.4,.6,.2,-.1));
  assert.equal(a.points.length,8);
  for(let i=0;i<8;i++){assert.ok(Math.abs(a.points[i].x-b.points[i].x)<1e-10);assert.ok(Math.abs(a.points[i].y-b.points[i].y)<1e-10);}
  assert.notDeepEqual(a.points,identityMotif(ellipse(.55,.6)).points);
});
test('face proportions visibly alter the two axes while preserving scale area and boundedness',()=>{
  const narrow=faceMapping(ellipse(.33,.6),.9),wide=faceMapping(ellipse(.6,.6),.9);
  assert.ok(wide.scaleX/narrow.scaleX>1.3);
  assert.ok(narrow.scaleY/wide.scaleY>1.3);
  assert.ok(Math.abs(narrow.scaleX*narrow.scaleY-.81)<1e-10);
  for(const ratio of [.001,.55,.75,1.5,100]){
    const m=faceMapping(ellipse(ratio,.6),1);
    assert.ok(m.scaleX<1.3&&m.scaleY<1.3);
  }
});
