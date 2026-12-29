import {FAMILIES,PROGRAM_SCHEMA,validateProgram} from '../src/generation/index.js';
import {buildTopology} from '../src/generation/topology.js';

export const SELECTION_HISTORY_LIMIT=80;
const copy=value=>structuredClone(value);
const edgeKey=(a,b)=>`${Math.min(a,b)}:${Math.max(a,b)}`;
const surfaceKey=nodes=>[...nodes].sort((a,b)=>a-b).join(':');
const rotate=(values,offset)=>values.map((_,index)=>values[(index+offset%values.length)%values.length]);
// Selection breadth is authored here, rather than asking the small local model
// to compare the full inventory. These describe actual construction vocabularies.
const VOCABULARY=Object.freeze({
  radial:'rotary',ring:'rotary',islands:'rotary',bridge:'rotary',gear:'rotary',
  chain:'linear',rack:'linear',register:'linear',branch:'branching',junction:'branching',
  mesh:'triangulated',simplicial:'triangulated',weave:'folded',fold:'folded',
  switchboard:'lattice',lattice3d:'lattice',cellular:'cellular',aperture:'boundary',
});
const structuralSignatures=new Map();
function structuralSignature(id){
  if(structuralSignatures.has(id))return structuralSignatures.get(id);
  const family=FAMILIES.find(item=>item.id===id),count=20;
  const graph=buildTopology({family:id,variant:family.variants[0],count,operations:[],ports:[0,count-1]});
  const neighbors=new Map(graph.nodes.map(node=>[node.id,[]]));
  for(const edge of graph.edges){neighbors.get(edge.a).push(edge.b);neighbors.get(edge.b).push(edge.a);}
  const seen=new Set();let components=0;
  for(const node of graph.nodes)if(!seen.has(node.id)){
    components++;const pending=[node.id];seen.add(node.id);
    while(pending.length)for(const next of neighbors.get(pending.pop()))if(!seen.has(next)){seen.add(next);pending.push(next);}
  }
  const signature=[components/count,(graph.edges.length-count+components)/count,
    graph.surfaces.length/count,graph.orbits.length/count,
    [...neighbors.values()].filter(adjacent=>adjacent.length>=3).length/count];
  structuralSignatures.set(id,signature);return signature;
}
function diverseFamilies(eligible,limit){
  const selected=[];
  while(selected.length<limit&&selected.length<eligible.length){
    let best,bestScore=-Infinity;
    for(const id of eligible)if(!selected.includes(id)){
      const vocabulary=VOCABULARY[id]||id;
      const fresh=selected.every(other=>(VOCABULARY[other]||other)!==vocabulary);
      const signature=structuralSignature(id);
      const distance=selected.length?Math.min(...selected.map(other=>
        signature.reduce((sum,value,index)=>sum+Math.abs(value-structuralSignature(other)[index]),0))):0;
      // The least-used set remains absolute. Within it, prefer different
      // construction vocabularies, then actual graph relations, then recency.
      const score=(fresh?100:0)+distance;
      if(score>bestScore){best=id;bestScore=score;}
    }
    selected.push(best);
  }
  return selected;
}

/** Completed world records (including dissolved works), plus a current admission.
 * Failed model answers and previous exhibitions are not successful coverage. */
export function generationHistory(world,pendingAdmission){
  const seen=new Set(),history=[];
  for(const item of [...(world?.items||[]),...(pendingAdmission?.artifact?[pendingAdmission.artifact]:[])]){
    if(!item.program||!FAMILIES.some(f=>f.id===item.program.family))continue;
    const id=item.artifactId||item.id;
    if(id&&seen.has(id))continue;
    if(id)seen.add(id);
    history.push({family:item.program.family,variant:item.program.variant,
      operations:(item.program.operations||[]).map(operation=>operation.op)});
  }
  return history.slice(-SELECTION_HISTORY_LIMIT);
}

function leastUsed(values,history,key,serial,limit){
  const counts=new Map(values.map(value=>[value,0]));
  const last=new Map(values.map(value=>[value,-1]));
  history.forEach((entry,index)=>{
    const used=key(entry);
    for(const value of new Set(Array.isArray(used)?used:[used]))if(counts.has(value)){
      counts.set(value,counts.get(value)+1);last.set(value,index);
    }
  });
  const minimum=Math.min(...counts.values());
  const order=rotate(values,Math.abs(serial));
  return order.filter(value=>counts.get(value)===minimum)
    .sort((a,b)=>last.get(a)-last.get(b)).slice(0,limit);
}

/** The host manages coverage; the planner chooses the actual design and reason.
 * When one unused family remains, it gets a turn before already-used families. */
export function designCandidates(history,serial=0){
  const eligible=leastUsed(FAMILIES.map(f=>f.id),history,h=>h.family,serial,FAMILIES.length);
  return diverseFamilies(eligible,4).map(id=>{
    const family=FAMILIES.find(f=>f.id===id);
    const variants=leastUsed(family.variants,history.filter(h=>h.family===id),h=>h.variant,serial,3);
    return {family:id,title:family.title,description:family.description||family.title,
      variants:variants.map(variant=>({design:`${id}/${variant}`,variant,
        description:family.variantDescriptions?.[variant]||variant}))};
  });
}

function graphOpportunities(family,variant,count,serial){
  const graph=buildTopology({family,variant,count,operations:[],ports:[0,count-1]});
  const edges=new Set(graph.edges.map(edge=>edgeKey(Number(edge.a.slice(1)),Number(edge.b.slice(1)))));
  const surfaces=new Set(graph.surfaces.map(surface=>surfaceKey(surface.ids.map(id=>Number(id.slice(1))))));
  const degree=Array(count).fill(0),neighbors=Array.from({length:count},()=>[]);
  for(const edge of graph.edges){const a=Number(edge.a.slice(1)),b=Number(edge.b.slice(1));degree[a]++;degree[b]++;neighbors[a].push(b);neighbors[b].push(a);}
  const component=Array(count).fill(-1);let components=0;
  for(let i=0;i<count;i++)if(component[i]<0){
    const todo=[i];component[i]=components++;
    while(todo.length){const at=todo.pop();for(const next of neighbors[at])if(component[next]<0){component[next]=component[i];todo.push(next);}}
  }
  const rank=rotate(Array.from({length:count},(_,i)=>i),Math.abs(serial));
  const anchors=rank.slice().sort((a,b)=>degree[a]-degree[b]).slice(0,4);
  const pairs=[];
  for(const a of rank)for(const b of rank)if(a<b&&!edges.has(edgeKey(a,b))){
    const x=graph.nodes[a],y=graph.nodes[b],distance=Math.hypot(x.x-y.x,x.y-y.y);
    if(distance>.12)pairs.push({a,b,score:(component[a]===component[b]?1:0)+Math.abs(distance-.7)});
  }
  pairs.sort((a,b)=>a.score-b.score);
  const bridges=pairs.slice(0,3).map(({a,b})=>({a,b}));
  const bridgeEdges=new Set(bridges.map(({a,b})=>edgeKey(a,b)));
  const triangles=[];
  for(let a=0;a<count-2;a++)for(let b=a+1;b<count-1;b++)for(let c=b+1;c<count;c++){
    const p=graph.nodes[a],q=graph.nodes[b],r=graph.nodes[c];
    const area=Math.abs((q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x))/2;
    if(area<.008)continue;
    const nodes=[a,b,c],keys=[edgeKey(a,b),edgeKey(b,c),edgeKey(c,a)];
    triangles.push({nodes,keys,missing:keys.filter(key=>!edges.has(key)).length,
      score:Math.abs(area-.12)+nodes.reduce((sum,index)=>sum+rank.indexOf(index),0)*.0002});
  }
  triangles.sort((a,b)=>a.score-b.score);
  // These cycles share no newly added bridge edge with any offered bridge.
  // Either operation order therefore remains meaningful and valid.
  const cycles=triangles.filter(t=>t.missing>0&&!t.keys.some(key=>bridgeEdges.has(key))).slice(0,3).map(t=>t.nodes);
  const panels=triangles.filter(t=>!surfaces.has(surfaceKey(t.nodes))).slice(0,3).map(t=>t.nodes);
  return [
    {op:'branch',description:'在已有节点加1至3个从属节点，形成新的支路。',anchors},
    ...(bridges.length?[{op:'bridge',description:components>1?'连接原本分离的局部机构。':'在未相连的节点之间增加横向连接。',pairs:bridges}]:[]),
    ...(cycles.length?[{op:'close',description:'给选中的节点补上闭合连接，让局部形成回路。',groups:cycles}]:[]),
    ...(panels.length?[{op:'membrane',description:'让三个节点共用一块连接面板；面板跟着真实端点运动。',groups:panels}]:[]),
  ];
}

export function generationPlan({design,history=[],serial=0}){
  const [family,variant,...extra]=String(design).split('/');
  if(extra.length||!FAMILIES.some(f=>f.id===family&&f.variants.includes(variant)))throw Error('规划选择了不存在的构形');
  const count=16+(Math.abs(serial)%5)*2;
  const opportunities=graphOpportunities(family,variant,count,serial);
  const types=leastUsed(opportunities.map(item=>item.op),history,h=>h.operations,serial,2);
  const operations=types.map(type=>opportunities.find(item=>item.op===type));
  const schema=copy(PROGRAM_SCHEMA),indices=Array.from({length:count},(_,i)=>i);
  schema.required=[...schema.required,'tempo','openness'];
  schema.properties.family={type:'string',enum:[family]};
  schema.properties.variant={type:'string',enum:[variant]};
  schema.properties.count={type:'integer',enum:[count]};
  schema.properties.tempo={type:'number',enum:[.08,.12,.16,.20,.24]};
  schema.properties.openness={type:'number',enum:[.72,.8,.88,.96]};
  schema.properties.ports.items={type:'integer',enum:indices};
  const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
  schema.properties.operations={type:'array',minItems:1,maxItems:operations.length,uniqueItems:true,items:{oneOf:operations.flatMap(item=>{
    const op={type:'string',enum:[item.op]};
    if(item.op==='branch')return [object({op,at:{type:'integer',enum:item.anchors},count:{type:'integer',minimum:1,maximum:3}})];
    if(item.op==='bridge')return item.pairs.map(({a,b})=>object({op,a:{type:'integer',enum:[a]},b:{type:'integer',enum:[b]}}));
    const nodes={type:'array',items:{type:'integer',enum:indices},minItems:3,maxItems:3,enum:item.groups};
    return [object({op,nodes,...(item.op==='membrane'?{tone:{type:'integer',minimum:0,maximum:3}}:{})})];
  })}};
  return {family,variant,count,operations,schema};
}

/** Match the narrowed round contract as well as the generic compiler contract.
 * A model answer outside the candidate menu is rejected, never silently replaced. */
export function validateGenerationSelection(candidate,plan){
  const program=validateProgram(candidate);
  if(program.family!==plan.family||program.variant!==plan.variant||program.count!==plan.count)throw Error('程序没有遵循本轮选定的构形、变体或节点数');
  if(!plan.schema.properties.tempo.enum.includes(program.tempo)||!plan.schema.properties.openness.enum.includes(program.openness))throw Error('节奏tempo与展开openness必须选择本轮提供的数值');
  if(program.operations.length<1||program.operations.length>plan.operations.length||new Set(program.operations.map(op=>op.op)).size!==program.operations.length)throw Error(`本轮须选择1至${plan.operations.length}种不同的候选操作`);
  for(const operation of program.operations){
    const allowed=plan.operations.find(item=>item.op===operation.op);
    const valid=allowed&&(operation.op==='branch'?allowed.anchors.includes(operation.at)
      :operation.op==='bridge'?allowed.pairs.some(pair=>pair.a===operation.a&&pair.b===operation.b)
        :allowed.groups.some(group=>JSON.stringify(group)===JSON.stringify(operation.nodes)));
    if(!valid)throw Error('程序引用了本轮候选之外的连接机会');
  }
  if(program.ports.some(index=>index>=plan.count))throw Error('接入口必须使用本轮基础节点');
  return program;
}

/** Explicit rehearsal baseline; live generation never substitutes this result. */
export function rehearsalProgram(plan){
  return validateGenerationSelection({version:1,family:plan.family,variant:plan.variant,count:plan.count,tempo:.16,openness:.88,ports:[0,Math.floor(plan.count/2)],
    operations:plan.operations.map(item=>item.op==='branch'?{op:item.op,at:item.anchors[0],count:2}
      :item.op==='bridge'?{op:item.op,...item.pairs[0]}
        :{op:item.op,nodes:item.groups[0],...(item.op==='membrane'?{tone:2}:{})})},plan);
}
