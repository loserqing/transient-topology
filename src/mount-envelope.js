import { createGeneratedWork } from './generation/index.js';
import { measurePreviewEnvelope } from './screens/preview-framing.js';

// A mounting envelope is measured once per immutable program/input, never per
// animation frame. Keep scalar bounds only, not a running work or its mesh.
const CACHE_LIMIT = 64, CACHE_BYTES = 2 * 1024 * 1024;
const cache = new Map();
let cacheBytes = 0;
// World pull <= .32, reaction <= .065 and coupled shift <= .014. The existing
// sampled envelope includes continuous-motion/square-corner bounds; this extra
// .04 per side encloses the C-only signal translation (at most .0348 on X).
const WORLD_SIGNAL_MARGIN = .04;
export function measureMountEnvelope(item) {
  if (item?.kind !== 'generated' || !item.program) return null;
  const options = { seed: item.seed, face: item.face || [], facialFeatures: item.facialFeatures ?? null,
    inherited: item.inherited || [], compilerVersion: item.compilerVersion };
  const key = JSON.stringify([item.program, options]);
  if (cache.has(key)) { const value=cache.get(key);cache.delete(key);cache.set(key,value);return value; }
  // The union encloses each node over all 12 mechanical cycles. A child and
  // its root share the same permission group; delaying that group's clock does
  // not change its path. Different roots need not share a sampled phase: each
  // endpoint is bounded independently, so their connecting segment is enclosed.
  const work=createGeneratedWork(item.program,options), measured=measurePreviewEnvelope(work);
  const value=Object.freeze({ minX:measured.minX-WORLD_SIGNAL_MARGIN, maxX:measured.maxX+WORLD_SIGNAL_MARGIN,
    minY:measured.minY-WORLD_SIGNAL_MARGIN, maxY:measured.maxY+WORLD_SIGNAL_MARGIN });
  const bytes=key.length*2+64;
  if(bytes<=CACHE_BYTES){
    while(cache.size>=CACHE_LIMIT||cacheBytes+bytes>CACHE_BYTES){const first=cache.keys().next().value;cacheBytes-=first.length*2+64;cache.delete(first);}
    cache.set(key,value);cacheBytes+=bytes;
  }
  return value;
}

/** World-space AABB at a fixed mount, including a small hard rod clearance.
 * Legacy classes retain the old unit footprint when no measured bounds exist. */
export function mountingBox(item, envelope = null, clearance = .01) {
  const b=envelope || {minX:-1,maxX:1,minY:-1,maxY:1};
  const c=Math.cos(item.rotation||0),s=Math.sin(item.rotation||0),scale=item.scale;
  const xs=[b.minX*c,b.maxX*c],ys=[-b.minY*s,-b.maxY*s];
  const yx=[b.minX*s,b.maxX*s],yy=[b.minY*c,b.maxY*c];
  return {minX:item.x+(Math.min(...xs)+Math.min(...ys))*scale-clearance,
    maxX:item.x+(Math.max(...xs)+Math.max(...ys))*scale+clearance,
    minY:item.y+(Math.min(...yx)+Math.min(...yy))*scale-clearance,
    maxY:item.y+(Math.max(...yx)+Math.max(...yy))*scale+clearance};
}

/** Negative means intersecting bounding boxes; positive is nearest separation. */
export function mountingGap(a,b){
  const x=Math.max(a.minX-b.maxX,b.minX-a.maxX),y=Math.max(a.minY-b.maxY,b.minY-a.maxY);
  return x<0&&y<0?Math.max(x,y):Math.hypot(Math.max(0,x),Math.max(0,y));
}
