// MediaPipe Face Landmarker v1 indices, in the detector's anatomical left/right.
// Coordinates share face[32]'s unmirrored, pixel-aspect-preserving local space.
// z is model-relative depth, not a measurement in physical units.
const group = (id, label, indices, closed) => Object.freeze({id, label, indices:Object.freeze(indices), closed});
export const FEATURE_GROUPS = Object.freeze([
  group('oval','面部轮廓',[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109],true),
  group('leftEye','左眼',[263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466],true),
  group('rightEye','右眼',[33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],true),
  group('leftBrow','左眉',[300,293,334,296,336],false),
  group('rightBrow','右眉',[70,63,105,66,107],false),
  group('nose','鼻梁',[168,6,197,195,5,4,1,19,94,2],false),
  group('outerLips','外唇',[61,146,91,181,84,17,314,405,321,375,291,409,270,269,267,0,37,39,40,185],true),
  group('innerLips','内唇',[78,95,88,178,87,14,317,402,318,324,308,415,310,311,312,13,82,81,80,191],true),
]);

const round = (value, places=5) => Number(value.toFixed(places));
const fail = reason => { throw new TypeError(`Invalid facialFeatures: ${reason}`); };

function plainRecord(raw) {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)
      || ![Object.prototype,null].includes(Object.getPrototypeOf(raw))) return fail('expected a plain object');
  const keys=Reflect.ownKeys(raw);
  if (keys.length!==2 || !keys.includes('version') || !keys.includes('points')) return fail('only version and points are allowed');
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(raw,key);
    if(!descriptor || descriptor.get || descriptor.set)return fail('accessors are not allowed');
  }
}

function plainArray(raw,length,label) {
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw)!==Array.prototype || raw.length!==length
      || Reflect.ownKeys(raw).length!==length+1) return fail(`expected ${label} without extra fields`);
  for(let i=0;i<length;i++){
    const descriptor=Object.getOwnPropertyDescriptor(raw,String(i));
    if(!descriptor || descriptor.get || descriptor.set)return fail('array holes and accessors are not allowed');
  }
}

/** Optional legacy field; otherwise exactly 478 finite xyz triples, bounded to [-4,4]. */
export function validateFacialFeatures(raw) {
  if (raw == null) return null;
  plainRecord(raw);
  if (raw.version!==1) return fail('unsupported version');
  plainArray(raw.points,478,'478 landmarks');
  const points=Array.from(raw.points, point => {
    plainArray(point,3,'xyz triples');
    return Array.from(point, value => {
      if (typeof value!=='number' || !Number.isFinite(value) || Math.abs(value)>4) return fail('coordinates must be finite and within [-4,4]');
      return round(value);
    });
  });
  const oval=FEATURE_GROUPS[0].indices.map(i=>points[i]);
  const spanX=Math.max(...oval.map(p=>p[0]))-Math.min(...oval.map(p=>p[0]));
  const spanY=Math.max(...oval.map(p=>p[1]))-Math.min(...oval.map(p=>p[1]));
  const area=Math.abs(oval.reduce((sum,p,i)=>{const q=oval[(i+1)%oval.length];return sum+p[0]*q[1]-p[1]*q[0];},0))/2;
  if (spanX<.02 || spanY<.02 || area<.0004) return fail('degenerate face oval');
  return {version:1,points};
}

/** Compact geometric evidence for B and prompts; never infers identity or emotion. */
export function describeFacialFeatures(raw) {
  const features=validateFacialFeatures(raw);
  if (!features) return null;
  const p=features.points;
  const dist=(a,b)=>Math.hypot(p[a][0]-p[b][0],p[a][1]-p[b][1]);
  const oval=FEATURE_GROUPS[0].indices.map(i=>p[i]);
  const faceHeight=Math.max(...oval.map(v=>v[1]))-Math.min(...oval.map(v=>v[1]));
  return {
    version:1,landmarks:478,
    eyeDistance:round(dist(33,263),4),
    eyeRollDegrees:round(Math.atan2(p[263][1]-p[33][1],p[263][0]-p[33][0])*180/Math.PI,2),
    mouthOpenRatio:round(dist(13,14)/faceHeight,4),
    noseWidth:round(dist(98,327),4),
    relativeNoseDepth:round(p[1][2]-(p[234][2]+p[454][2])/2,4),
    regionSpans:Object.fromEntries(FEATURE_GROUPS.map(g=>{
      const pts=g.indices.map(i=>p[i]);
      return [g.id,[0,1].map(axis=>round(Math.max(...pts.map(v=>v[axis]))-Math.min(...pts.map(v=>v[axis])),4))];
    })),
  };
}
