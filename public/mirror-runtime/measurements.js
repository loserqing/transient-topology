// Geometric measurements only. No identity embedding, age or psychological labels.
import { validateFacialFeatures } from '../../shared/facial-features.js';
const OVAL = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
const clamp = (x,a,b) => Math.max(a,Math.min(b,x));
/** A matte from real face landmarks, for close-ups without a body pose. */
export function faceReliefRegion(points,width,height){
  if(!Array.isArray(points)||points.length<455||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>512*384)return null;
  const oval=OVAL.map(i=>points[i]);if(oval.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
  const minX=Math.min(...oval.map(p=>p.x)),maxX=Math.max(...oval.map(p=>p.x));
  const minY=Math.min(...oval.map(p=>p.y)),maxY=Math.max(...oval.map(p=>p.y));
  const mask=new Float32Array(width*height);let filled=0;
  for(let y=0;y<height;y++){
    const scan=(y+.5)/height,crossings=[];
    for(let i=0;i<oval.length;i++){
      const a=oval[i],b=oval[(i+1)%oval.length];
      if((a.y>scan)!==(b.y>scan))crossings.push((a.x+(scan-a.y)*(b.x-a.x)/(b.y-a.y))*width);
    }
    crossings.sort((a,b)=>a-b);
    for(let i=0;i+1<crossings.length;i+=2){
      const left=crossings[i],right=crossings[i+1];
      for(let x=Math.max(0,Math.ceil(left-.5));x<Math.min(width,Math.ceil(right-.5));x++){
        mask[y*width+x]=clamp(Math.min(x+.5-left,right-x-.5,(scan-minY)*height,(maxY-scan)*height)/2,0,1);filled++;
      }
    }
  }
  if(!filled)return null;
  return {mask,head:{x:clamp(1-(minX+maxX)/2,0,1),y:clamp((minY+maxY)/2,0,1),radius:clamp((maxX-minX)*.5,.07,.24)}};
}
export function describeFace(points, width, height) {
  if (!Array.isArray(points) || points.length < 455 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const oval = OVAL.map(i => ({ x: points[i].x * width, y: points[i].y * height }));
  const x = Math.min(...oval.map(p=>p.x)), y = Math.min(...oval.map(p=>p.y));
  const w = Math.max(...oval.map(p=>p.x))-x, h = Math.max(...oval.map(p=>p.y))-y;
  if (w < width*.07 || h < height*.12 || w/h < .35 || w/h > 1.6 || x < 0 || y < 0 || x+w > width || y+h > height) return null;
  const cx=x+w/2,cy=y+h/2,scale=Math.max(w,h);
  const lengths=oval.map((p,i)=>Math.hypot(p.x-oval[(i+1)%oval.length].x,p.y-oval[(i+1)%oval.length].y));
  const perimeter=lengths.reduce((a,b)=>a+b,0);
  if(perimeter<1)return null;
  const face=Array.from({length:32},(_,i)=>{
    let distance=i*perimeter/32,edge=0;
    while(edge<lengths.length-1 && distance>lengths[edge]){distance-=lengths[edge];edge++;}
    const a=oval[edge],b=oval[(edge+1)%oval.length],t=distance/Math.max(lengths[edge],.0001);
    return {x:((a.x+(b.x-a.x)*t)-cx)/scale*1.28,y:((a.y+(b.y-a.y)*t)-cy)/scale*1.28};
  });
  const eyeDX=(points[263].x-points[33].x)*width,eyeDY=(points[263].y-points[33].y)*height;
  const quality=clamp(Math.min(h/height/.3,1)*.65+Math.min(w/width/.2,1)*.35,0,1);
  // Older 2D captures retain their contour; do not invent missing depth values.
  let facialFeatures=null;
  const hasDepth=points.some(p=>p.z!==undefined);
  if(hasDepth && (points.length!==478 || !points.every(p=>Number.isFinite(p.z))))return null;
  if(points.length===478 && hasDepth){
    try {
      facialFeatures=validateFacialFeatures({version:1,points:points.map(p=>[
        (p.x*width-cx)/scale*1.28,(p.y*height-cy)/scale*1.28,p.z*width/scale*1.28,
      ])});
    } catch { return null; }
  }
  return {face,facialFeatures,quality,box:{x:x/width,y:y/height,w:w/width,h:h/height,cx:cx/width,cy:cy/height},measurements:{
    mouthOpenRatio:Math.hypot((points[13].x-points[14].x)*width,(points[13].y-points[14].y)*height)/h,
    imageRollDegrees:Math.atan2(eyeDY,eyeDX)*180/Math.PI,
    faceWidthRatio:w/width,faceHeightRatio:h/height,quality,
    coordinateSystem:'32 arc-length samples; centered; pixel aspect preserved; longest face extent 1.28',
    measurementSource:'local-face-landmarks',sampleWidth:width,sampleHeight:height,
  }};
}
