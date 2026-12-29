import './formation-study.css';
import {api} from './exhibition/client.js';
import {createGeneratedWork} from './generation/index.js';
import {ART_BACKGROUND,drawGeometry} from './drawing.js';
import {createPreviewFraming} from './screens/preview-framing.js';
import {createFaceFormation,drawFaceFormation} from './screens/face-formation.js';
import {FormationPresentation} from './screens/formation-presentation.js';
import {drawIdentityMark} from './identity-mark.js';
const $=id=>document.getElementById(id),canvas=$('formation'),ctx=canvas.getContext('2d');
let record=null,loading=false,closed=false,last=null,lastDraw=0,raf=0,loadController=null;
function replay(){if(!record)return;record.clock=new FormationPresentation(record.plan.duration);record.time=0;record.work.update({time:0});last=null;}
async function load(){
  if(loading)return;loading=true;$('latest').disabled=true;
  loadController=new AbortController();const options={signal:loadController.signal};
  try{
    const id=new URLSearchParams(location.search).get('artifact');
    if(id&&!/^work-\d{6,12}$/.test(id))throw Error('小样编号无效。');
    const artifact=id?await api(`/api/artifacts/${id}`,undefined,options):(await api('/api/state',undefined,options)).latestArtifact;
    if(closed)return;
    if(!artifact)throw Error('还没有生成的小样。完成一次真实观测后，点击“读取最新小样”。');
    const work=createGeneratedWork(artifact.program,{seed:artifact.seed,face:artifact.face,facialFeatures:artifact.facialFeatures,compilerVersion:artifact.compilerVersion===undefined?(artifact.facialFeatures?2:1):artifact.compilerVersion,inherited:artifact.inherited});
    const framing=createPreviewFraming(work),plan=createFaceFormation({artifact,work,framing,width:580,height:580});
    if(!plan)throw Error('这份小样没有完整轮廓，无法重放面部转译。');
    record={artifact,work,framing,plan,time:0};replay();
    $('source').textContent=`${artifact.id} · ${artifact.title||artifact.program.family} · ${artifact.observationSource==='synthetic'?'合成观测':artifact.observationSource==='camera'?'摄像头观测':'已存观测'} · ${artifact.facialFeatures?`${artifact.facialFeatures.points.length} 个五官点位`:`${artifact.face.length} 个轮廓点`}`;
    $('progress').max=plan.duration;$('replay').disabled=false;
  }catch(error){if(!closed){record=null;ctx.fillStyle=ART_BACKGROUND;ctx.fillRect(0,0,580,580);$('replay').disabled=true;$('detail').textContent=error.message;$('phase').textContent='尚未开始';}}
  finally{loadController=null;loading=false;if(!closed)$('latest').disabled=false;}
}
function draw(now){
  if(closed)return;raf=requestAnimationFrame(draw);
  if(document.hidden||!record){last=null;return;}
  if(now-lastDraw<1000/30)return;lastDraw=now;
  const dt=last===null?0:Math.min(.1,(now-last)/1000);last=now;
  ctx.fillStyle=ART_BACKGROUND;ctx.fillRect(0,0,580,580);
  if(!record.clock.done){
    record.clock.tick({now,visible:true});
    const phase=drawFaceFormation(ctx,record.plan,record.clock.elapsed);
    $('phase').textContent=phase.label;$('detail').textContent=phase.detail;
    $('progress').value=record.clock.elapsed;
  }else{
    record.time+=dt;record.work.update({time:record.time});
    drawGeometry(ctx,record.work.geometry(),{...record.framing.solo,time:record.time,seed:record.artifact.seed,fibers:8});
    $('phase').textContent='独立小样';$('detail').textContent='转换完成。这一份结构程序与面部数据，也用于 C 屏中的同一件作品。';
  }
  drawIdentityMark(ctx,{id:record.artifact.id,face:record.artifact.face,x:50,y:535,size:68,label:false});
}
$('replay').onclick=replay;$('latest').onclick=load;
const visibility=()=>{last=null;record?.clock.interrupt();};document.addEventListener('visibilitychange',visibility);
const cleanup=()=>{closed=true;loadController?.abort();cancelAnimationFrame(raf);document.removeEventListener('visibilitychange',visibility);record=null;};
window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
void load();raf=requestAnimationFrame(draw);
