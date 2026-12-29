import {isDeepStrictEqual} from 'node:util';
import {compileProgram,validateProgram} from '../src/generation/index.js';

const copy=value=>structuredClone(value);
const CADENCES=[.08,.12,.16,.20,.24];
const references=operation=>operation.op==='branch'?[operation.at]
  :operation.op==='bridge'?[operation.a,operation.b]:operation.nodes;
const operationLabel=operation=>operation.op==='branch'?`节点 ${operation.at} 的 ${operation.count} 个附加分支`
  :operation.op==='bridge'?`节点 ${operation.a}—${operation.b} 的附加连接`
    :`${operation.nodes.join('、')} 号节点的${operation.op==='close'?'附加回路':'连接面板'}`;

/** Offer only small edits that preserve node identities and compile successfully.
 * Removing a branch must not silently retarget later references as ids shift. */
export function reviewCandidates(raw,{check=compileProgram,allowIndependent=true}={}){
  const program=validateProgram(raw),candidates=[];
  const add=(action,description,next=program,arrangementConstraint=null)=>{
    try{
      const normalized=validateProgram(next),built=check(normalized);
      candidates.push({action,description,program:normalized,arrangementConstraint,summary:copy(built.summary)});
      return true;
    }catch{return false;}
  };
  add('keep','保留当前规则，不改动结构与节奏。');
  let added=program.count;
  const starts=program.operations.map(operation=>{const start=added;if(operation.op==='branch')added+=operation.count;return start;});
  // One concrete structural opportunity keeps the model's menu short.
  for(let index=program.operations.length-1;index>=0;index--){
    const operation=program.operations[index],start=starts[index];
    if(operation.op==='branch'&&(program.ports.some(node=>node>=start)
      ||program.operations.slice(index+1).some(later=>references(later).some(node=>node>=start))))continue;
    const next=copy(program);
    const reduce=operation.op==='branch'&&operation.count>1;
    if(reduce)next.operations[index].count=1;else next.operations.splice(index,1);
    const description=reduce?`把节点 ${operation.at} 的附加分支从 ${operation.count} 个减为 1 个，保留主机构。`
      :`移除${operationLabel(operation)}，保留基础机构。`;
    if(add(`${reduce?'reduce-branch':'remove-operation'}-${index}`,description,next))break;
  }
  const slower=CADENCES.filter(value=>value<program.tempo).at(-1),faster=CADENCES.find(value=>value>program.tempo);
  if(slower!==undefined)add('tempo-slower',`把 tempo 从 ${program.tempo} 改为 ${slower}，降低机械推进节奏。`,{...program,tempo:slower});
  if(faster!==undefined)add('tempo-faster',`把 tempo 从 ${program.tempo} 改为 ${faster}，加快机械推进节奏。`,{...program,tempo:faster});
  if(allowIndependent)add('independent','保留本体规则，接入后长期独立，不接受其他个体的连接，始终按自己的节奏运行。',program,{mode:'independent',targets:[]});
  if(!candidates.some(item=>item.action==='keep'))throw Error('评审基线没有通过编译');
  return candidates;
}

/** Host-derived changes, never extracted from an unverified model sentence. */
export function applyReview(raw,action,candidates,{check=compileProgram}={}){
  const before=validateProgram(raw),candidate=candidates.find(item=>item.action===action);
  if(!candidate)throw Error('评审选择了菜单之外的操作');
  const baseline=candidates.find(item=>item.action==='keep');
  if(!baseline||!isDeepStrictEqual(baseline.program,before))throw Error('评审菜单与当前程序不一致');
  const built=check(candidate.program),after=validateProgram(built.program||candidate.program),changes=[];
  for(const key of Object.keys(before))if(!isDeepStrictEqual(before[key],after[key])){
    changes.push({path:`program.${key}`,from:copy(before[key]),to:copy(after[key]),summary:candidate.description});
  }
  if(candidate.arrangementConstraint)changes.push({path:'arrangementConstraint',from:null,to:copy(candidate.arrangementConstraint),summary:candidate.description});
  const record={action,decision:changes.length?'revise':'accept',applied:changes.length>0,changed:changes.length>0,programChanged:changes.some(change=>change.path.startsWith('program.')),
    before:{program:copy(before),summary:copy(baseline.summary),arrangementConstraint:null},
    after:{program:copy(after),summary:copy(built.summary),arrangementConstraint:copy(candidate.arrangementConstraint)},changes};
  return {program:after,built,record};
}

export function reviewDiff(review){
  return review.changes.map(change=>`// ${change.summary}\n- ${change.path} = ${JSON.stringify(change.from)}\n+ ${change.path} = ${JSON.stringify(change.to)}`).join('\n');
}

// The director acknowledges the one edit actually applied by the host.
export function directorReply(review, serial) {
  if (review.decision === 'unavailable') return '我保留这版。';
  if (review.action === 'independent') return '这件我留作独立运行。';
  if (!review.programChanged) return ['我保留这版。', '这组参数我保留。', '我用原版。'][serial % 3];
  if (serial % 3 === 0) return '按这项改。';
  if (review.action.startsWith('tempo-')) return `我把 tempo 定在 ${review.after.program.tempo}。`;
  if (review.action.startsWith('reduce-branch-')) return '这组分支我只留一条。';
  const index = Number(review.action.split('-').at(-1));
  const removed = review.before.program.operations[index];
  switch (removed?.op) {
    case 'close': return serial % 3 === 1 ? '这条附加回路，我撤掉。' : `我取消 ${removed.nodes.join('、')} 这组闭环。`;
    case 'bridge': return `我撤掉 ${removed.a} 和 ${removed.b} 之间的跨接。`;
    case 'branch': return `节点 ${removed.at} 的这组分支，我去掉。`;
    case 'membrane': return '这块膜面我撤掉。';
    default: return '按这项改。';
  }
}
