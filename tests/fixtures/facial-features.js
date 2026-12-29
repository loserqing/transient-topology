import { FEATURE_GROUPS, validateFacialFeatures } from '../../shared/facial-features.js';

// Deliberately synthetic geometry, never presented as a camera observation.
export function syntheticFacialFeatures({mouthOpen=.065,eyeTilt=0,noseDepth=-.18,width=.92,height=1.28,shiftX=0,shiftY=0}={}) {
  const points=Array.from({length:478},(_,i)=>{
    const a=i*2.3999632297,r=.08+.32*((i*17)%101)/101;
    return [Math.cos(a)*r,Math.sin(a)*r,-.035];
  });
  function ellipse(id,cx,cy,rx,ry,start=0,direction=1){
    const ids=FEATURE_GROUPS.find(g=>g.id===id).indices;
    ids.forEach((idx,i)=>{const a=start+direction*i/ids.length*Math.PI*2;points[idx]=[cx+Math.cos(a)*rx,cy+Math.sin(a)*ry,-.04];});
  }
  ellipse('oval',0,0,width/2,height/2,-Math.PI/2);
  ellipse('leftEye',.23,-.17,.115,.045);
  ellipse('rightEye',-.23,-.17,.115,.045,Math.PI,-1);
  ellipse('outerLips',0,.29,.19,.075,Math.PI,-1);
  ellipse('innerLips',0,.29,.14,mouthOpen/2,Math.PI,-1);
  for(const id of ['leftBrow','rightBrow']){
    const ids=FEATURE_GROUPS.find(g=>g.id===id).indices,side=id==='leftBrow'?1:-1;
    ids.forEach((idx,i)=>{points[idx]=[side*(.36-i*.055),-.28-Math.sin(i/(ids.length-1)*Math.PI)*.025,-.045];});
  }
  FEATURE_GROUPS.find(g=>g.id==='nose').indices.forEach((idx,i)=>{points[idx]=[0,-.2+i*.038,noseDepth*.55];});
  points[1]=[0,.105,noseDepth];points[98]=[-.09,.14,noseDepth*.72];points[327]=[.09,.14,noseDepth*.72];
  points[13]=[0,.29-mouthOpen/2,-.045];points[14]=[0,.29+mouthOpen/2,-.045];
  const angle=eyeTilt*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  for(const id of ['leftEye','rightEye','leftBrow','rightBrow']) for(const i of FEATURE_GROUPS.find(g=>g.id===id).indices){const [x,y,z]=points[i];points[i]=[x*c-y*s,x*s+y*c,z];}
  return validateFacialFeatures({version:1,points:points.map(([x,y,z])=>[x+shiftX,y+shiftY,z])});
}
