import './specimens.css';
import { SPECIMEN_CATALOG, createCatalogSpecimen, catalogOverviewLayout } from './specimen-catalog.js';
import { FAMILIES } from './generation/index.js';
import { ART_BACKGROUND, drawGeometry } from './drawing.js';
import { measurePreviewEnvelope } from './screens/preview-framing.js';

const $=id=>document.getElementById(id),cards=[],errors=[],visible=new Set();
const params=new URLSearchParams(location.search),field=params.get('look')==='field';
const material=field?{visualStyle:'mono',appearance:{etching:true}}:{};
let paused=false,stopped=false,time=3.2,lastAt=performance.now(),drawAt=0,selected=0,auto=false,autoTime=0;
let familyFilter='all',animationId=0;
const dialog=$('viewer'),large=$('large-canvas'),largeCtx=large.getContext('2d');
const observer=new IntersectionObserver(entries=>{
  for(const entry of entries)entry.isIntersecting?visible.add(Number(entry.target.dataset.index)):visible.delete(Number(entry.target.dataset.index));
},{threshold:.01});
function fit(bounds,w,h){
  const margin=Math.min(w,h)*.06,size=Math.min((w-margin*2)/(bounds.maxX-bounds.minX),(h-margin*2)/(bounds.maxY-bounds.minY));
  return{size,x:w/2-(bounds.minX+bounds.maxX)*size/2,y:h/2-(bounds.minY+bounds.maxY)*size/2};
}
function render(record,ctx,w,h,t){
  record.work.update({time:t});ctx.fillStyle=ART_BACKGROUND;ctx.fillRect(0,0,w,h);
  drawGeometry(ctx,record.work.geometry(),{...fit(record.bounds,w,h),seed:record.built.seed,time:t,fibers:4,...material});
}
function setPause(value){
  paused=value;$('pause').textContent=paused?'继续动态':'暂停动态';$('pause').setAttribute('aria-pressed',String(paused));
  $('viewer-play').textContent=paused?'继续':'暂停';lastAt=performance.now();
}
function show(index){
  selected=(index+cards.length)%cards.length;autoTime=0;
  const {entry,built}=cards[selected];
  $('viewer-index').textContent=`${String(selected+1).padStart(2,'0')} / ${cards.length} · ${entry.family} / ${entry.variant}`;
  $('viewer-family').textContent=entry.familyTitle;
  $('viewer-title').textContent=entry.variantTitle;
  $('viewer-description').textContent=entry.description;
  $('viewer-facts').textContent=`${built.summary.nodeCount} 个节点 · ${built.summary.edgeCount} 条内部连接 · ${built.summary.surfaceCount} 个膜面 · ${built.summary.components} 个连通组 · ${built.summary.independentCycles} 个独立回路`;
  $('viewer-code').textContent=JSON.stringify(built.program,null,2);
  render(cards[selected],largeCtx,large.width,large.height,time);
  if(!dialog.open){dialog.showModal();document.body.classList.add('modal-open');}
}
function setAuto(value){auto=value;autoTime=0;$('auto').textContent=`自动换下一个：${auto?'每 6 秒':'关闭'}`;}
function filter(family){
  familyFilter=family;
  for(const section of document.querySelectorAll('.family'))section.hidden=family!=='all'&&section.dataset.family!==family;
  for(const button of $('family-nav').children)button.setAttribute('aria-pressed',String(button.dataset.family===family));
  const definition=FAMILIES.find(item=>item.id===family);
  $('status').textContent=family==='all'?`${cards.length} / ${cards.length} 种基础构形`:`${definition.variants.length} / ${cards.length} 种基础构形 · ${definition.title}`;
}
function button(text,parent,onClick){const el=document.createElement('button');el.type='button';el.textContent=text;el.addEventListener('click',onClick);parent.append(el);return el;}
async function init(){
  $('catalog-title').textContent=`${SPECIMEN_CATALOG.length} 种基础小样`;
  $('catalog-lead').textContent=`${FAMILIES.length} 个构形家族，共 ${SPECIMEN_CATALOG.length} 个变体。点击任一小样，放大观察它的机械运动。`;
  const all=button(`全部 ${SPECIMEN_CATALOG.length}`,$('family-nav'),()=>filter('all'));all.dataset.family='all';all.setAttribute('aria-pressed','true');
  $('catalog').replaceChildren();
  for(const family of FAMILIES){
    const nav=button(family.title,$('family-nav'),()=>filter(family.id));nav.dataset.family=family.id;nav.setAttribute('aria-pressed','false');
    const section=document.createElement('section');section.className='family';section.dataset.family=family.id;
    const heading=document.createElement('div');heading.className='family-heading';
    const number=document.createElement('span');number.textContent=String(FAMILIES.indexOf(family)+1).padStart(2,'0');
    const title=document.createElement('h2');title.textContent=family.title;
    const description=document.createElement('p');description.textContent=family.description;
    heading.append(number,title,description);section.append(heading);$('catalog').append(section);
    for(const entry of SPECIMEN_CATALOG.filter(item=>item.family===family.id)){
      const built=createCatalogSpecimen(entry),work=built.create(),index=cards.length;
      const card=document.createElement('button');card.type='button';card.className='card';card.dataset.index=index;
      card.setAttribute('aria-label',`放大 ${entry.familyTitle} · ${entry.variantTitle}`);
      const media=document.createElement('span');media.className='card-media';media.style.display='block';
      const canvas=document.createElement('canvas');canvas.width=540;canvas.height=450;canvas.setAttribute('aria-hidden','true');
      const num=document.createElement('span');num.className='card-number';num.textContent=String(index+1).padStart(2,'0');
      const arrow=document.createElement('span');arrow.className='card-arrow';arrow.textContent='↗';media.append(canvas,num,arrow);
      const copy=document.createElement('span');copy.className='card-copy';
      const label=document.createElement('span');label.className='card-title';label.textContent=entry.variantTitle;
      const desc=document.createElement('span');desc.className='card-desc';desc.textContent=entry.description;copy.append(label,desc);card.append(media,copy);section.append(card);
      const record={entry,built,work,bounds:measurePreviewEnvelope(work),canvas,ctx:canvas.getContext('2d'),card};cards.push(record);
      render(record,record.ctx,canvas.width,canvas.height,time);observer.observe(card);
      card.addEventListener('click',()=>{setAuto(false);show(index);});
    }
  }
  const requested=params.get('family');filter(FAMILIES.some(item=>item.id===requested)?requested:'all');
  $('tour').disabled=false;$('export').disabled=false;
  animationId=requestAnimationFrame(animate);
}
function animate(now){
  if(stopped)return;animationId=requestAnimationFrame(animate);
  const elapsed=Math.max(0,(now-lastAt)/1000),dt=Math.min(.25,elapsed);lastAt=now;
  if(document.hidden||paused)return;
  time+=dt;autoTime+=elapsed;
  if(now-drawAt<1000/24)return;drawAt=now;
  try{
    if(dialog.open){
      if(auto&&autoTime>=6)show(selected+1);
      render(cards[selected],largeCtx,large.width,large.height,time);
    }else for(const index of [...visible].slice(0,12)){
      const record=cards[index];if(!record||record.card.closest('.family').hidden)continue;
      render(record,record.ctx,record.canvas.width,record.canvas.height,time);
    }
  }catch(error){errors.push(error.message);setPause(true);$('status').textContent=`绘制暂停：${error.message}`;}
}

/** A real Canvas contact sheet of every catalog entry, using the same material
 * and checked program as the live cards. No decorative geometry is added. */
function overview(t=3.2){
  const layout=catalogOverviewLayout(cards.length);
  const canvas=document.createElement('canvas');canvas.width=layout.width;canvas.height=layout.height;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#080a0b';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='#e2e3d8';ctx.font='34px -apple-system, sans-serif';ctx.fillText(`暂态拓扑 / ${cards.length} 种基础小样`,38,63);
  ctx.fillStyle='#809388';ctx.font='16px -apple-system, sans-serif';ctx.fillText(`${FAMILIES.length} 个构形家族 · ${cards.length} 个变体 · 统一基准参数 · 无人像变形与附加操作`,39,96);
  const {cellW,cellH,gap,left,top,columns}=layout;
  for(let index=0;index<cards.length;index++){
    const x=left+(index%columns)*(cellW+gap),y=top+Math.floor(index/columns)*(cellH+gap),record=cards[index];
    ctx.save();ctx.translate(x,y);ctx.fillStyle='#000';ctx.fillRect(0,0,cellW,cellH);
    record.work.update({time:t});drawGeometry(ctx,record.work.geometry(),{...fit(record.bounds,cellW,cellH-54),seed:record.built.seed,time:t,fibers:4,...material});
    ctx.fillStyle='#101715';ctx.fillRect(0,cellH-48,cellW,48);
    ctx.fillStyle='#cfd7c8';ctx.font='17px -apple-system, sans-serif';ctx.fillText(`${String(index+1).padStart(2,'0')}  ${record.entry.familyTitle} · ${record.entry.variantTitle}`,13,cellH-18);
    ctx.strokeStyle='#26322c';ctx.lineWidth=1;ctx.strokeRect(.5,.5,cellW-1,cellH-1);ctx.restore();
  }
  ctx.fillStyle='#647c6e';ctx.font='14px -apple-system, sans-serif';ctx.fillText('实际生成还可叠加观测、分枝、桥接、闭环、膜面与整体编排。',38,layout.footerY);
  return canvas;
}
$('tour').disabled=true;$('export').disabled=true;
$('pause').onclick=()=>setPause(!paused);
$('tour').onclick=()=>{setPause(false);setAuto(true);show(0);};
$('previous').onclick=()=>show(selected-1);$('next').onclick=()=>show(selected+1);
$('viewer-play').onclick=()=>setPause(!paused);$('auto').onclick=()=>{setAuto(!auto);if(auto)setPause(false);};
$('close').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{document.body.classList.remove('modal-open');setAuto(false);});
document.addEventListener('keydown',event=>{if(dialog.open&&!['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName)){
  if(event.key==='ArrowRight'){event.preventDefault();show(selected+1);}if(event.key==='ArrowLeft'){event.preventDefault();show(selected-1);}
}});
$('export').onclick=async()=>{
  $('export').disabled=true;
  try{
    const sheet=overview(time),blob=await new Promise(resolve=>sheet.toBlob(resolve,'image/png'));
    if(!blob)throw Error('图像导出失败');
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`暂态拓扑-${cards.length}种基础小样.png`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);sheet.width=sheet.height=0;
  }catch(error){$('status').textContent=error.message;}finally{$('export').disabled=false;}
};
function cleanup(){stopped=true;cancelAnimationFrame(animationId);observer.disconnect();cards.length=0;}
window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
window.specimenAtlas={get ready(){return cards.length===SPECIMEN_CATALOG.length;},overview,
 inspect:()=>({count:cards.length,families:FAMILIES.length,look:field?'field':'color',filter:familyFilter,visible:[...visible],selected,paused,auto,errors,
  entries:cards.map(({entry,built})=>({id:entry.id,family:entry.family,variant:entry.variant,nodes:built.summary.nodeCount,edges:built.summary.edgeCount,surfaces:built.summary.surfaceCount,components:built.summary.components,independentCycles:built.summary.independentCycles}))})};
init().catch(error=>{errors.push(error.message);$('status').textContent=`图鉴载入失败：${error.message}`;});
