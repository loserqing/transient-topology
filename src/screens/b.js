import './b.css';
import {openRoleLights} from '../exhibition/role-light.js';
const roleLights=openRoleLights();
import {ROLE_BY_ID} from '../../shared/roles.js';
import {connectScreen,api} from '../exhibition/client.js';
import {createGeneratedWork} from '../generation/index.js';
import {validateGeometry} from '../contract.js';
import {ART_BACKGROUND,drawGeometry} from '../drawing.js';
import {createLightPainter} from '../light-painter.js';
import {CapturePresentation} from './capture-presentation.js';
import {PreviewPresentation} from './preview-presentation.js';
import {createPreviewFraming} from './preview-framing.js';
import {identityFor} from '../../shared/identity.js';
import {drawIdentityMark} from '../identity-mark.js';
import {PresentationAsset,loadPresentationImage} from './presentation-asset.js';
import {appendMessageTime} from './message-time.js';
import {createFaceFormation,drawFaceFormation} from './face-formation.js';
import {FormationPresentation} from './formation-presentation.js';
import {CHAT_EMOJI_SPRITE,chatEmojiParts,chatEmojiPosition} from '../../shared/chat-emoji.js';

const root=document.querySelector('#messages'),viewport=document.querySelector('#chat-viewport');
const known=new Set(),queue=[],previews=new Map(),captureClock=new CapturePresentation(),previewClock=new PreviewPresentation();
const assets=new Map();
const previewLights=createLightPainter();
const previewMaterial=Object.freeze({visualStyle:'mono',background:ART_BACKGROUND});
// The independent sample has its own actual work clock. Its white contact
// light follows that clock, without an external permit or an audio channel.
function drawPreview(ctx,geometry,framing,{time,seed,fibers=8,opacity=1}){
  drawGeometry(ctx,geometry,{...framing,time,seed,fibers,opacity,...previewMaterial});
  const rotation=framing.rotation||0,c=Math.cos(rotation),s=Math.sin(rotation);
  previewLights.mechanism(ctx,geometry,{seed},{gain:.95*opacity,release:0,retiring:false,
    motionTime:time,registration:0,progress:1,running:true,received:0},{size:framing.size,visualStyle:'mono',
    transform:point=>({x:framing.x+(point.x*c-point.y*s)*framing.size,
      y:framing.y+(point.x*s+point.y*c)*framing.size})});
}
let nextAt=0,closed=false,latestState,lastStats=performance.now(),captureAckToken=null,captureRequestToken=null,captureRetryAt=0,previewError=null,previewAckToken=null,previewRequestToken=null,previewRetryAt=0;
const text=(tag,value,className)=>{const node=document.createElement(tag);node.textContent=value??'';if(className)node.className=className;return node;};
function chatBubble(value){
  const bubble=text('div','','bubble');
  for(const part of chatEmojiParts(value)){
    if(!part.token||!__HAS_CHAT_SPRITE__){bubble.append(document.createTextNode(part.text));continue;}
    const emoji=text('span',part.text,'chat-emoji');emoji.setAttribute('role','img');
    emoji.setAttribute('aria-label',part.token.slice(1,-1));emoji.title=part.token;
    emoji.style.backgroundImage='url("'+CHAT_EMOJI_SPRITE.path+'")';
    emoji.style.backgroundPosition=chatEmojiPosition(part.token);
    bubble.append(emoji);
  }
  return bubble;
}
let tracked=null,trackingExpires=0;
function updateTracking(state){
  if(state.job){
    const face=state.job.face||state.messages?.find(m=>m.jobId===state.job.id&&m.encoding)?.encoding.points||(tracked?.id===state.job.id?tracked.face:[])||[];
    tracked={id:state.job.id,face};trackingExpires=Infinity;
  }else if(tracked&&trackingExpires===Infinity){
    trackingExpires=performance.now()+10000;
  }
  if(performance.now()>trackingExpires)tracked=null;
}
function appendIdentity(main,message,face){
  const badge=text('div','','observation-label'),glyph=document.createElement('canvas');glyph.width=72;glyph.height=64;
  const identity=identityFor(message.jobId||message.artifactId);
  drawIdentityMark(glyph.getContext('2d'),{id:message.jobId||message.artifactId,face,x:28,y:32,size:56,label:false,color:'#777777'});
  badge.append(glyph,text('span',`${identity.label} · 这一帧`));main.append(badge);
}
const formatValue=value=>typeof value==='number'?Number(value.toFixed(3)).toString():typeof value==='object'?JSON.stringify(value):String(value);
function enqueue(message){if(known.has(message.id))return;known.add(message.id);queue.push(message);if(known.size>500){const first=known.values().next().value;known.delete(first);}while(queue.length>32)queue.shift();}
function receiveState(state){
  if(latestState&&state.worldEpoch!==latestState.worldEpoch){
    for(const asset of assets.values())asset.cancel();assets.clear();
    for(const preview of previews.values())preview.dispose();previews.clear();
    root.replaceChildren();queue.length=0;known.clear();nextAt=0;previewError=null;previewClock.reset(null);previewAckToken=null;previewRetryAt=0;
    captureClock.reset(null);captureAckToken=null;captureRequestToken=null;captureRetryAt=0;
    document.querySelector('#empty-chat').hidden=false;latestState=null;
    tracked=null;trackingExpires=0;
  }
  const incoming=state.messages||[],jobId=state.job?.id;
  if(!latestState){
    const recent=jobId?incoming.filter(m=>m.jobId===jobId):incoming.filter(m=>m.kind==='text').slice(-3);
    const ids=new Set(recent.map(m=>m.id));
    for(const message of incoming)if(!ids.has(message.id))known.add(message.id);
  }else if(jobId&&jobId!==latestState.job?.id){
    // Accepted observations take the floor immediately; do not play an old
    // idle backlog while the person waits for their own capture and sample.
    for(let i=queue.length-1;i>=0;i--)if(queue[i].jobId!==jobId)queue.splice(i,1);
    for(const message of incoming)if(message.jobId!==jobId)known.add(message.id);
    nextAt=0;
  }
  const capture=state.pendingCapture;
  if(capture?.token!==latestState?.pendingCapture?.token){
    captureClock.reset(capture?.token??null);captureAckToken=null;captureRetryAt=0;
    if(capture){
      for(let i=queue.length-1;i>=0;i--)if(queue[i].jobId!==capture.jobId)queue.splice(i,1);
      nextAt=0;
    }
  }
  const pendingPreview=state.pendingPreview;
  if(pendingPreview?.token!==latestState?.pendingPreview?.token){
    previewClock.reset(pendingPreview?.token??null);previewAckToken=null;previewRetryAt=0;
  }
  latestState=state;for(const message of incoming)enqueue(message);
  for(const asset of assets.values())asset.sync();
  updateTracking(state);
  // pendingCapture survives the chat's last-16-message window and a B reload.
  if(capture&&!([...root.children].some(row=>row.dataset.id===capture.message.id))&&!queue.some(m=>m.id===capture.message.id)){
    known.add(capture.message.id);queue.unshift(capture.message);
  }
  // The preview must survive a reconnect even if the chat's short history no
  // longer contains its artwork row. Only the server's current message is used.
  if(pendingPreview?.message&&!([...root.children].some(row=>row.dataset.id===pendingPreview.message.id))
    &&!queue.some(message=>message.id===pendingPreview.message.id)){
    known.add(pendingPreview.message.id);queue.push(pendingPreview.message);
  }
  const active=Object.entries(state.roles||{}).filter(([,value])=>value.status==='working').map(([id])=>ROLE_BY_ID[id]?.name).filter(Boolean);
  document.querySelector('#group-state').textContent=active.length?`${active.join('、')}正在输入…`:'';
  document.querySelector('#mode-note').textContent=state.config.mode==='rehearsal'?'排练 · 合成输入':'';
}
function prune(){const top=viewport.getBoundingClientRect().top;for(const element of [...root.children]){if(element.getBoundingClientRect().bottom>=top&&root.children.length<=18)break;assets.get(element.dataset.id)?.cancel();assets.delete(element.dataset.id);const record=previews.get(element.dataset.id);record?.dispose();previews.delete(element.dataset.id);element.remove();}}
async function add(message){
  document.querySelector('#empty-chat').hidden=true;
  const role=ROLE_BY_ID[message.role]||ROLE_BY_ID.review;const row=text('article','','message'+(role.self?' self':''));row.dataset.id=message.id;row.dataset.kind=message.kind;
  const avatar=text('div',role.mark,'avatar'),main=text('div','','message-main'),sender=text('div',role.name,'sender');
  appendMessageTime(sender);main.append(sender);row.append(avatar,main);
  let asset;
  if(message.kind==='image'){
    const img=document.createElement('img');img.className='photo';img.alt='本轮 A 观察屏的视觉截屏';img.width=message.width||512;img.height=message.height||384;img.style.aspectRatio=`${img.width} / ${img.height}`;img.decoding='async';
    const note=text('div','','caption');note.hidden=true;main.append(img,note);
    asset=new PresentationAsset({isPresent:()=>!closed&&row.isConnected,
      currentToken:()=>latestState?.pendingCapture?.message?.id===message.id?latestState.pendingCapture.token:null,
      load:signal=>loadPresentationImage(img,message.src,signal),
      onLoad(){img.dataset.loaded='true';note.hidden=true;prune();},
      onError(error,{retrying}){img.dataset.loaded='false';note.hidden=false;note.textContent=retrying?'截图正在重新载入。':'截图未能载入，本轮暂不继续。';}});
    const captureFace=message.encoding?.points
      ||(latestState?.job?.id===message.jobId?latestState.job.face:null)
      ||(tracked?.id===message.jobId?tracked.face:[])||[];
    appendIdentity(main,message,captureFace);
  }else if(message.kind==='artwork'){
    const bubble=text('div','','bubble art-bubble'),canvas=document.createElement('canvas');canvas.width=580;canvas.height=580;
    const label=text('div','','art-label'),sampleState=text('span','预览');label.append(text('span',identityFor(message.artifactId).label),sampleState);bubble.append(canvas,label);main.append(bubble);
    let disposed=false;const record={work:null,canvas,row,sampleState,artifactId:message.artifactId,drawnAt:null,time:0,forming:false,comparing:false,dispose(){disposed=true;this.work=null;this.beforeWork=null;this.formation=null;this.drawnAt=null;canvas.width=1;canvas.height=1;}};previews.set(message.id,record);
    asset=new PresentationAsset({isPresent:()=>!closed&&!disposed&&row.isConnected,
      currentToken:()=>latestState?.pendingPreview?.message?.id===message.id?latestState.pendingPreview.token:null,
      load:signal=>latestState?.latestArtifact?.id===message.artifactId?Promise.resolve(latestState.latestArtifact):api(`/api/artifacts/${message.artifactId}?view=preview`,undefined,{signal,timeoutMs:6000}),
      onLoad(artifact){record.seed=artifact.seed;record.face=artifact.face;
      const options={seed:artifact.seed,face:artifact.face,facialFeatures:artifact.facialFeatures,compilerVersion:artifact.compilerVersion===undefined?(artifact.facialFeatures?2:1):artifact.compilerVersion,inherited:artifact.inherited};record.work=createGeneratedWork(artifact.program,options);
      const before=artifact.review?.before?.program;
      if(artifact.review?.applied&&before&&JSON.stringify(before)!==JSON.stringify(artifact.program)){
        record.beforeWork=createGeneratedWork(before,options);record.comparing=true;
      }
      record.framing=createPreviewFraming(record.work,record.beforeWork,canvas.width,canvas.height);
      record.formation=createFaceFormation({artifact,work:record.work,framing:record.framing,width:canvas.width,height:canvas.height});
      record.formationClock=record.formation?new FormationPresentation(record.formation.duration):null;
      record.forming=!!record.formation;
      previewError=null;sampleState.textContent='预览';
      updateTracking(latestState);
    },onError(error,{retrying}){previewError=error.message;sampleState.textContent=retrying?'小样正在重新载入。':`小样暂未显示：${error.message}`;}});
  }else if(message.kind==='quota'){
    const {title,contract,inputs,share,verdict}=message.card;
    const bubble=text('div','','bubble code-bubble quota-bubble');
    bubble.append(text('div',title,'code-label'));
    if(contract)bubble.append(text('pre',contract));
    bubble.append(text('div',inputs.join('\n'),'quota-inputs'),
      text('div',share,'quota-share'),text('strong',verdict,'quota-verdict'));
    main.append(bubble);
  }else if(message.kind==='code'){
    const bubble=text('div','','bubble code-bubble');bubble.append(text('div',message.caption||'结构程序','code-label'),text('pre',message.text));
    if(message.hostSource)bubble.append(text('div','宿主类 · 节选','code-label host-label'),text('pre',message.hostSource,'host-source'));
    if(message.revisionChanges?.length)bubble.classList.add('revision-bubble');main.append(bubble);
  }else if(message.kind==='data'){
    const bubble=text('div','','bubble data-bubble'),grid=text('div','','data-grid');
    const labels={facialLandmarks:'五官点位',eyeRollDegrees:'眼线倾角',noseWidth:'鼻翼宽度',relativeNoseDepth:'鼻部相对深度',mouthOpenRatio:'口部开合',imageRollDegrees:'眼线倾角',faceWidthRatio:'面部宽度占比',faceHeightRatio:'面部高度占比',widthHeightRatio:'宽高比',contourPoints:'轮廓点',aspectRatio:'宽高比',symmetry:'对称程度',asymmetry:'左右差异',mouthOpen:'口部开合',eyeDistance:'外眼角间距',yawProxy:'偏转代理值',rollProxy:'倾斜代理值',quality:'采样质量',source:'来源',width:'宽度',height:'高度',frontal:'接近正面',area:'面部占比'};
    for(const [key,value]of Object.entries(message.data||{}).slice(0,6)){grid.append(text('span',labels[key]||key),text('span',formatValue(value)));}bubble.append(grid);main.append(bubble);
  }else main.append(chatBubble(message.displayText??message.text));
  const origin=message.decisionProvenance||message.provenance;
  const sources={model:'模型','model-dialogue':'模型','local-dialogue':'本地编排 · 非模型输出','system-opening':'本地开场 · 非模型输出','author-policy':'本地编排','formation-logic':'执行规则','validated-proposal':'本地校验','review-constraint':'评审约束','review-applied':'实际修改','measurement':'测量数据','a-screen':'A 屏截帧',system:'本地规则',validator:'代码检查'};
  const source=sources[origin]||'';
  const synthetic=message.observationSource==='synthetic'||['rehearsal','synthetic'].includes(origin);
  const provenance=[synthetic?'排练 · 合成输入':'',source,message.version?`v${message.version}`:''].filter(Boolean).join(' · ');
  if(provenance)main.append(text('div',provenance,'caption'));
  const before=new Map([...root.children].map(x=>[x,x.getBoundingClientRect().top]));row.dataset.addedAt=String(performance.now());root.append(row);
  if(connection.isLeader&&!document.hidden)roleLights?.postMessage({
    role:message.role,epoch:latestState.worldEpoch,clientId:connection.clientId,at:Date.now()
  });
  if(asset){assets.set(message.id,asset);asset.start();}
  for(const [element,y]of before){const delta=y-element.getBoundingClientRect().top;if(delta)element.animate([{transform:`translateY(${delta}px)`},{transform:'none'}],{duration:450,easing:'ease-out'});}
  requestAnimationFrame(prune);
}
const connection=connectScreen('b',{onState:receiveState,onEvent(event){if(event.type==='message')enqueue(event.payload);},onConnection(ok){document.querySelector('#connection-note').textContent=ok?'':'正在重新连接';}});
function showCapture(now){
  const waiting=latestState?.pendingCapture;
  if(!waiting)return false;
  const row=[...root.children].find(item=>item.dataset.id===waiting.message.id);
  const img=row?.querySelector('.photo'),rect=img?.getBoundingClientRect(),bounds=viewport.getBoundingClientRect();
  const visible=!!(connection.isLeader&&!document.hidden&&img?.dataset.loaded==='true'&&img.naturalWidth>0&&rect.width>0&&rect.height>0&&rect.top>=bounds.top+12&&rect.bottom<=bounds.bottom&&rect.left>=bounds.left&&rect.right<=bounds.right&&now-Number(row.dataset.addedAt)>=450);
  const visibleMs=captureClock.tick({token:waiting.token,now,visible});
  if(visible&&visibleMs>=waiting.holdMs&&captureAckToken!==waiting.token&&captureRequestToken!==waiting.token&&now>=captureRetryAt){
    captureRequestToken=waiting.token;
    api('/api/chat/captured',{clientId:connection.clientId,jobId:waiting.jobId,captureId:waiting.captureId,token:waiting.token,visibleMs}).then(()=>{if(latestState?.pendingCapture?.token===waiting.token)captureAckToken=waiting.token;}).catch(()=>{if(latestState?.pendingCapture?.token===waiting.token)captureRetryAt=performance.now()+1000;}).finally(()=>{if(captureRequestToken===waiting.token)captureRequestToken=null;});
  }
  // Before the photo row arrives, only its own capture messages may advance.
  return !!row&&captureAckToken!==waiting.token;
}
function showPreview(now,paused){
  const waiting=latestState?.pendingPreview;
  if(!waiting)return false;
  const record=previews.get(waiting.message?.id);
  const rect=record?.canvas.getBoundingClientRect(),bounds=viewport.getBoundingClientRect();
  const fullyVisible=!!(!paused&&connection.isLeader&&!document.hidden&&record?.work&&record.row.isConnected
    &&rect.width>0&&rect.height>0&&rect.top>=bounds.top+12&&rect.bottom<=bounds.bottom
    &&rect.left>=bounds.left&&rect.right<=bounds.right&&now-Number(record.row.dataset.addedAt)>=450);
  if(record)record.fullyVisible=fullyVisible;
  const visible=fullyVisible&&!record.forming&&!record.comparing;
  previewClock.tick({token:waiting.token,now,visible,drawnAt:record?.drawnAt});
  if(visible&&previewClock.ready(waiting)&&previewAckToken!==waiting.token
    &&previewRequestToken!==waiting.token&&now>=previewRetryAt){
    previewRequestToken=waiting.token;
    api('/api/chat/presented',{clientId:connection.clientId,token:waiting.token,artifactId:waiting.artifactId,
      jobId:waiting.jobId,worldEpoch:waiting.worldEpoch,
      visibleMs:Math.min(60000,previewClock.visibleMs),frames:Math.min(10000,previewClock.frames)})
      .then(()=>{if(latestState?.pendingPreview?.token===waiting.token)previewAckToken=waiting.token;})
      .catch(()=>{if(latestState?.pendingPreview?.token===waiting.token)previewRetryAt=performance.now()+1000;})
      .finally(()=>{if(previewRequestToken===waiting.token)previewRequestToken=null;});
  }
  // Once its row arrives, keep it in view until its successful presentation
  // receipt. A slow load cannot allow later messages to push it offscreen.
  return !!record&&previewAckToken!==waiting.token;
}
function animate(now){
  if(closed)return;requestAnimationFrame(animate);if(document.hidden)return;
  if(tracked&&now>trackingExpires)updateTracking(latestState);
  const paused=latestState&&!latestState.running&&latestState.worldPaused&&!latestState.config.idleEnabled;
  const captureHolding=showCapture(now),previewHolding=showPreview(now,paused);
  if(!paused&&!captureHolding&&!previewHolding&&queue.length&&now>=nextAt){
    const message=queue.shift();void add(message);
    const length=(message.displayText??message.text??'').length;
    const dwell=message.kind==='code'?Math.min(5200,3400+length*2):message.kind==='image'?3600:message.kind==='data'?2800:Math.max(1050,Math.min(3000,length*55));
    nextAt=now+(message.holdMs||dwell);
  }
  if(now-lastStats>1000){connection.setStats({visibleMessages:root.children.length,queuedMessages:queue.length,previews:previews.size,captureVisibleMs:Math.round(captureClock.visibleMs),captureHolding,previewVisibleMs:Math.round(previewClock.visibleMs),previewFrames:previewClock.frames,previewHolding,previewError,
    formation:previews.get(latestState?.pendingPreview?.message?.id)?.forming?{elapsed:previews.get(latestState.pendingPreview.message.id).formationClock.elapsed,label:previews.get(latestState.pendingPreview.message.id).sampleState.textContent}:null,
    captureAsset:assets.get(latestState?.pendingCapture?.message?.id)?.diagnostics()||null,
    previewAsset:assets.get(latestState?.pendingPreview?.message?.id)?.diagnostics()||null});lastStats=now;}
  if(paused){for(const p of previews.values()){p.formationClock?.interrupt();p.last=null;p.drawnAt=null;}return;}
  const fps=latestState?.config?.previewFps||18;
  for(const record of previews.values()){
    if(!record.work||now-(record.last||0)<1000/fps)continue;
    const rect=record.canvas.getBoundingClientRect(),bounds=viewport.getBoundingClientRect();
    if(rect.bottom<=bounds.top||rect.top>=bounds.bottom){record.last=null;record.drawnAt=null;record.formationClock?.interrupt();continue;}
    const dt=Math.min(.15,record.last?(now-record.last)/1000:1/fps);record.last=now;
    try{
      const ctx=record.canvas.getContext('2d');ctx.fillStyle=ART_BACKGROUND;ctx.fillRect(0,0,580,580);
      if(record.forming){
        record.formationClock.tick({now,visible:record.fullyVisible===true});
        const formation=drawFaceFormation(ctx,record.formation,record.formationClock.elapsed,previewMaterial);
        record.sampleState.textContent='预览';record.drawnAt=null;
        drawIdentityMark(ctx,{id:record.artifactId,face:record.face,x:50,y:535,size:68,label:false,color:'#a0a0a0'});
        if(record.formationClock.done){record.forming=false;updateTracking(latestState);}
        continue;
      }
      record.time+=dt;
      record.work.update({time:record.time,dt,signals:{pullX:0,pullY:0,coupling:0,phase:0}});
      const geometry=validateGeometry(record.work.geometry());
      const wasComparing=record.comparing;
      if(record.beforeWork)record.comparisonSeconds=record.fullyVisible?(record.comparisonSeconds||0)+dt:0;
      record.comparing=!!record.beforeWork&&(record.comparisonSeconds||0)<2.8;
      if(wasComparing!==record.comparing)updateTracking(latestState);
      if(record.comparing){
        record.beforeWork.update({time:record.time,dt});
        drawPreview(ctx,validateGeometry(record.beforeWork.geometry()),record.framing.before,{time:record.time,seed:record.seed,fibers:5,opacity:.68});
        drawPreview(ctx,geometry,record.framing.after,{time:record.time,seed:record.seed,fibers:5});
        ctx.fillStyle='#aaaaaa';ctx.font='16px ui-monospace,monospace';ctx.textAlign='center';ctx.fillText('评审前',145,465);ctx.fillText('已执行',435,465);
        record.sampleState.textContent='评审前 → 已执行';record.drawnAt=null;
      }else{
        record.beforeWork=null;drawPreview(ctx,geometry,record.framing.solo,{time:record.time,seed:record.seed});
        record.sampleState.textContent='';record.drawnAt=now;
      }
      drawIdentityMark(ctx,{id:record.artifactId,face:record.face,x:50,y:535,size:68,label:false,color:'#a0a0a0'});
    }catch(error){previewError=error.message;record.dispose();}
  }
}
requestAnimationFrame(animate);
const cleanup=()=>{closed=true;roleLights?.close();connection.close();document.removeEventListener('visibilitychange',visibilityChanged);for(const asset of assets.values())asset.cancel();assets.clear();for(const p of previews.values())p.dispose();previews.clear();previewLights.dispose();};
window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
function visibilityChanged(){captureClock.interrupt();previewClock.interrupt();for(const p of previews.values()){p.last=null;p.drawnAt=null;p.fullyVisible=false;p.comparisonSeconds=0;p.formationClock?.interrupt();}}
document.addEventListener('visibilitychange',visibilityChanged);
if(import.meta.env.DEV)window.__B_SCREEN__={inspect:()=>({visible:root.children.length,queued:queue.length,previews:previews.size,previewVisibleMs:previewClock.visibleMs,previewFrames:previewClock.frames,previewToken:latestState?.pendingPreview?.token,messages:[...root.children].map(x=>x.textContent)})};
