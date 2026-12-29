import {canonicalMotion} from '../src/generation/work.js';
import {faceMapping} from '../shared/face-mapping.js';
import {buildTopology} from '../src/generation/topology.js';
import {FAMILIES} from '../src/generation/program.js';

const rounded=value=>Number(value.toFixed(3));
const motions={rotor:'同轴传动',index:'分度停驻',slider:'沿轴往返',gate:'定轴开闭',conveyor:'分段输送',latch:'两位锁存'};

// Describe the exact compiler inputs/transforms, rather than asking a language
// model to invent a causal explanation after seeing the finished sample.
export function formationLogic({face,program,summary,graph}){
  const {descriptor,scaleX,scaleY,contourWeight,asymmetryOffset}=faceMapping(face,program.openness);
  const xs=face.map(p=>p.x),ys=face.map(p=>p.y);
  const rawRatio=face.length?(Math.max(...xs)-Math.min(...xs))/(Math.max(...ys)-Math.min(...ys)):null;
  const motionKinds=[...new Set(graph.nodes.map(n=>canonicalMotion(n.motion)).filter(kind=>kind!=='still'))];
  const motion=motionKinds.map(kind=>motions[kind]).filter(Boolean);
  const family=FAMILIES.find(item=>item.id===program.family);
  let previous=buildTopology({...program,operations:[],ports:[0]});
  const operations=program.operations.map((operation,index)=>{
    const next=buildTopology({...program,operations:program.operations.slice(0,index+1),ports:[0]});
    const delta={op:operation.op,addedNodes:next.nodes.length-previous.nodes.length,
      addedEdges:next.edges.length-previous.edges.length,addedPanels:next.surfaces.length-previous.surfaces.length};
    previous=next;return delta;
  });
  const facial=graph.facialMapping;
  const inheritedNodes=graph.nodes.length-previous.nodes.length-(facial?.addedNodeCount||0);
  const changes=program.operations.map((op,index)=>op.op==='branch'?`在节点${op.at}加${operations[index].addedNodes}个从属节点`
    :op.op==='membrane'?`把${op.nodes.length}个节点围成连接面板`
      :op.op==='bridge'?`在节点${op.a}与${op.b}间加一条跨接`
        :`给${op.nodes.length}个节点补${operations[index].addedEdges}条边形成回路`);
  const collapsed=facial?.version===2;
  const facialMessage=collapsed?`这次从${facial.pointCount}个实测点选出${facial.selectedPointCount}点，跨五官配对并合并成${facial.addedNodeCount}个机械关节。点对的距离、方向与相对深度差先量化，再决定挂接点、杆长、方向与节点厚度；用${facial.facts.additionalEdges}条连接组成抽象结构，不再保留眼睛或嘴的原形。`:facial?`这次眼、眉、鼻、嘴都参与构形：从478个实测点取出${facial.addedNodeCount}个五官节点，保留组内形状，用${facial.facts.additionalEdges}条连接装成子机构，再挂到附近的机械节点上。口部开合、眼形和鼻翼宽度会直接改变这些部件；相对深度只改变节点厚度，不代表物理距离。`:null;
  return {observation:{points:face.length,widthHeightRatio:rawRatio===null?null:rounded(rawRatio),usedRatio:rounded(descriptor.ratio),
      ...(facial?{facialLandmarks:facial.pointCount,facialNodes:facial.addedNodeCount,selectedFacialPoints:facial.selectedPointCount??facial.addedNodeCount,featureMeasurements:facial.facts.measurements}:{})},
    mapping:{scaleX:rounded(scaleX),scaleY:rounded(scaleY),contourWeight,asymmetryOffset:rounded(asymmetryOffset),
      ...(facial?{facialVersion:facial.version,facialRule:facial.facts.rule,...(collapsed?{quantization:facial.facts.quantization}: {})}:{})},
    choices:{family:program.family,variant:program.variant,variantDescription:family?.variantDescriptions?.[program.variant],
      operations:program.operations,operationEffects:operations,inheritedNodes,motion,motionKinds,motionSource:'family-variant-runtime',tempo:program.tempo},
    messages:[
      facialMessage||(descriptor.observed?`这帧宽高比${rounded(rawRatio)}，骨架据此横向×${rounded(scaleX)}、纵向×${rounded(scaleY)}。${face.length}点轮廓还会偏移节点；编号旁的折线取自同一轮廓。`:'这轮没有人像轮廓，使用构形本身的比例。'),
      `这版用${summary.familyTitle}，${changes.length?changes.join('，'):'保留基础连接'}${inheritedNodes?`，另接入${inheritedNodes}个旧节点材料`:''}：${summary.nodeCount}个节点、${summary.edgeCount}条边。动作按机构预设运行：${motion.join('、')||'保持固定'}。`,
    ]};
}
