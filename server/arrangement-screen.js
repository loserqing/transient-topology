// One bounded, read-only trial at admission. Use the same mounting and port
// binding code as C; use a reference view, not live screenshots or GPU work.
import { World, MAX_RESIDENTS } from '../src/world.js';
import { composeField, segmentInViewport } from '../src/field-composition.js';
import { assemblyRoute } from '../src/assembly-route.js';
import { createFrameProjection } from '../src/geometry-transforms.js';
import { mountingBox, measureMountEnvelope } from '../src/mount-envelope.js';
import { createGeneratedWork } from '../src/generation/index.js';

const W=960,H=540;
const itemsOf=snapshot=>(snapshot?.items||[]).filter(item=>item.phase!=='archived');
export function arrangementBasis(snapshot){
  return JSON.stringify([snapshot?.nextId,itemsOf(snapshot).map(i=>[i.id,i.phase==='dissolving',i.x,i.y,i.scale,i.rotation,i.seed,i.arrangement?.mode,i.portIds]),
    (snapshot?.connections||[]).map(e=>[e.id,e.aPort,e.bPort])]);
}
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const same=(a,b)=>a.mode===b.mode&&a.targets.length===b.targets.length&&a.targets.every((id,i)=>id===b.targets[i]);
export const inArrangementMenu=(value,menu)=>menu.some(option=>same(option,value));

function mountRect(item,layout,envelope){
  const box=mountingBox(layout.mounts.get(item.id)||item,envelope,0);
  return {x:layout.cx+box.minX*layout.unit,y:layout.cy+box.minY*layout.unit,
    width:(box.maxX-box.minX)*layout.unit,height:(box.maxY-box.minY)*layout.unit};
}
function overlap(a,b){
  return Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))
    *Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
}
function cuts(route,box){
  return route.slice(1).some((point,i)=>segmentInViewport(
    {x:route[i].x-box.x,y:route[i].y-box.y},{x:point.x-box.x,y:point.y-box.y},box.width,box.height));
}
function baseGeometry(item){
  if(item.kind!=='generated')return null;
  return createGeneratedWork(item.program,{seed:item.seed,face:item.face,facialFeatures:item.facialFeatures,
    compilerVersion:item.compilerVersion,inherited:item.inherited}).geometry();
}
function routeFor(edge,world,layout,projection,frames){
  const a=world.get(edge.a),b=world.get(edge.b);
  const port=(item,key)=>{
    const frame=frames.get(item.id);
    return frame&&key?projection.port(frame,item,edge.id,key):projection.forItem(item)({x:0,y:0});
  };
  return assemblyRoute(port(a,edge.aPort),port(b,edge.bPort),layout.mounts.get(a.id),layout.mounts.get(b.id));
}
function findVoid(boxes,routes){
  // Prefer one quiet asymmetric patch, sufficiently broad to read as space.
  // A reference pose reveals the empty interior between wire structures.
  const sizes=[[240,160],[188,116],[126,86]];
  const regions=(width,height)=>[480,600,720,360,840,240,120].flatMap(x=>
    [110,185,260,335,410].map(y=>({x:x-width/2,y:y-height/2,width,height,
      offset:Math.hypot(x-660,y-195)})));
  for(const size of sizes){
    const empty=regions(...size).filter(box=>boxes.every(other=>!overlap(box,other))&&routes.every(route=>!cuts(route,box)));
    if(empty.length)return empty.sort((a,b)=>a.offset-b.offset)[0];
  }
  // In a dense field, keep a sparse aperture even if a few existing strokes
  // already skim it. Protect only a low-ink patch, never an arbitrary box.
  const sparse=[];
  for(const box of regions(...sizes.at(-1))){
    let ink=0;
    for(const other of boxes){
      if(overlap(box,other))ink+=other.width<=12?2:6;
      if(ink>5)break;
    }
    if(ink>5)continue;
    for(const route of routes){if(cuts(route,box))ink++;if(ink>5)break;}
    if(ink<=5)sparse.push({...box,ink});
  }
  if(sparse.length)return sparse.sort((a,b)=>a.ink-b.ink||a.offset-b.offset)[0];

  return null;
}
// Under independent admission World retires the oldest resident at capacity.
export function canChooseIndependent(snapshot){
  const residents=itemsOf(snapshot).filter(item=>item.phase!=='dissolving').slice(-(MAX_RESIDENTS-1));
  const independent=residents.filter(item=>item.arrangement?.mode==='independent').length;
  if(independent+1>Math.floor((residents.length+1)/6)||residents.at(-1)?.arrangement?.mode==='independent')return false;
  const ids=new Set(residents.map(item=>item.id));
  return (snapshot?.connections||[]).some(edge=>ids.has(edge.a)&&ids.has(edge.b));
}
export function screenArrangement(snapshot,artifact,digest,allowIndependent=canChooseIndependent(snapshot)){
  const initial=snapshot?new World(snapshot):new World();
  const active=initial.active.filter(item=>item.phase!=='dissolving');
  const basis=arrangementBasis(snapshot);
  if(!initial.active.length)return {basis,reserve:false,menu:[{mode:'cluster',targets:[]}]};
  const targets=new Set(digest.items.filter(item=>item.eligibleTarget).map(item=>item.id));
  const ready=active.filter(item=>targets.has(item.id)&&item.portIds?.length);
  if(!ready.length && active.some(item=>item.arrangement?.mode!=='independent'))
    return {basis,reserve:false,menu:[{mode:'independent',targets:[]}]};
  const candidate={...artifact,kind:'generated'};
  const geometry=baseGeometry(candidate);
  const frames=new Map(initial.active.map(item=>[item.id,baseGeometry(item)]));
  const envelope=measureMountEnvelope(candidate);
  const layout=composeField({world:initial,width:W,height:H});
  const projection=createFrameProjection(layout);
  let reserve=null;
  if(active.length>=3){
    const boxes=[],routes=initial.connections.map(edge=>routeFor(edge,initial,layout,projection,frames));
    for(const item of initial.active){
      const frame=frames.get(item.id);
      if(!frame){boxes.push(mountRect(item,layout));continue;}
      const transform=projection.forItem(item);
      const nodes=new Map(frame.nodes.map(node=>[node.id,transform(node)]));
      for(const {a,b} of frame.edges)routes.push([nodes.get(a),nodes.get(b)]);
      for(const point of nodes.values())boxes.push({x:point.x-6,y:point.y-6,width:12,height:12});
    }
    reserve=findVoid(boxes,routes);
  }
  const degrees=new Map(digest.items.map(i=>[i.id,i.degree]));
  const clusters=[...ready].sort((a,b)=>degrees.get(a.id)-degrees.get(b.id)||b.scale-a.scale).slice(0,2)
    .map(item=>({mode:'cluster',targets:[item.id]}));
  const pairs=ready.flatMap((a,i)=>ready.slice(i+1).map(b=>({a,b,gap:distance(a,b)})))
    .filter(pair=>(active.length<8||reserve)&&(pair.gap<=1.35||ready.length===2)).sort((a,b)=>a.gap-b.gap).slice(0,1)
    .map(({a,b})=>({mode:'bridge',targets:[a.id,b.id]}));
  const proposals=[...clusters,...pairs,{mode:'independent',targets:[]}];
  if(!ready.length)proposals.unshift({mode:'cluster',targets:[]});
  const approved=[];
  for(const proposal of proposals){
    const draft=snapshot?new World(snapshot):new World();
    const item=draft.addArtifact({...artifact,portIds:geometry.ports},proposal);
    const links=draft.connections.filter(e=>e.a===item.id||e.b===item.id);
    if(links.length!==proposal.targets.length||links.some(e=>!e.aPort||!e.bPort
      ||!proposal.targets.includes(e.a===item.id?e.b:e.a)))continue;
    const next=composeField({world:draft,width:W,height:H});
    const box=mountRect(item,next,envelope);
    const checkFrames=new Map(frames).set(item.id,geometry), project=createFrameProjection(next);
    const intrusion=reserve&&(overlap(reserve,box)>0||links.some(edge=>cuts(routeFor(edge,draft,next,project,checkFrames),reserve)));
    approved.push({...proposal,leavesVoid:!intrusion});
  }
  if(!allowIndependent){
    const connected=approved.filter(choice=>choice.mode!=='independent');
    const clear=connected.filter(choice=>choice.leavesVoid);
    if(connected.length)return {basis,menu:clear.length?clear:connected,reserve:Boolean(reserve)};
  }
  const kept=approved.filter(choice=>choice.leavesVoid);
  // If all placements fill the estimate, admit without adding a crossbar.
  const menu=kept.length?kept:approved.filter(choice=>choice.mode==='independent');
  return {basis,menu,reserve:Boolean(reserve)};
}
