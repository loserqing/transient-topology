import './admin.css';
import {api,connectScreen} from '../exhibition/client.js';
import {ROLES,ROLE_BY_ID} from '../../shared/roles.js';
import {SoundConductor} from '../audio/conductor.js';
const $=id=>document.getElementById(id);
let state,manualNotice='',actionBusy=false,audioDiagnostics={},plateSplit=false;
const sound=new SoundConductor({onWakeup(){void connection.refresh().catch(()=>sound.connection(false));},onChange(value){
 audioDiagnostics={enabled:value.enabled,owned:value.owned,active:value.active,state:value.synth?.state,ready:value.synth?.ready,
   contacts:value.synth?.contacts,counts:value.counts,liveVoices:value.synth?.liveVoices,continuousVoices:value.synth?.continuousVoices,motion:value.synth?.motion,mix:value.synth?.mix,error:value.synth?.error};
 const running=value.synth?.state==='running';
 $('sound-status').textContent=value.enabled?(!running?'声音需要恢复':value.active?'声音正在运行':'声音已就绪 · 暂停中'):'声音尚未启用';
 $('sound-toggle').textContent=value.enabled?(running?'静音':'恢复声音'):'启用声音';
 $('sound-toggle').setAttribute('aria-pressed',String(value.enabled));
 $('sound-test').disabled=!(value.enabled&&value.active&&running&&value.synth?.ready);
 $('plate-test').disabled=$('plate-split').disabled=$('sound-test').disabled;
 $('sound-note').textContent=value.notice||value.synth?.error||(plateSplit?'折片分轨：左声道为原机械声，右声道接折片激振器。':value.enabled?'声音跟随 C 屏：紧绷、细碎摩擦、短促裂擦与停顿。B 屏静音。':'开场启用一次，保留此总控页即可。声音统一输出，音量使用系统音量调节。');
}});
$('sound-toggle').onclick=()=>{if(sound.enabled&&sound.status.synth.state==='running')sound.mute();else void sound.enable();};
$('sound-test').onclick=()=>sound.preview();
$('plate-test').onclick=()=>sound.previewPlate();
$('plate-split').onclick=()=>{
 plateSplit=sound.setPlateSplit(!plateSplit);
 $('plate-split').setAttribute('aria-pressed',String(plateSplit));
 $('plate-split').textContent=plateSplit?'折片分轨：开':'折片分轨：关';
 sound.notify();
};
const text=(tag,value,className)=>{const node=document.createElement(tag);node.textContent=value??'';if(className)node.className=className;return node;};
const stages={working:'正在形成一个新的个体',admitting:'正在进入共同的画面',cooldown:'让这一件慢慢展开',idle:'讨论正在继续'};
const screens=[['a','观察','六束光与每一次相遇'],['b','议论','六个位置，一场持续的讨论'],['c','生成','个体之间，关系持续发生']];
for(const [id,title,description]of screens){
 const a=document.createElement('a');a.href=`/${id}.html`;a.target='_blank';a.rel='noopener';a.className='screen-card';a.setAttribute('aria-label',`打开${id.toUpperCase()}屏：${title}`);
 const top=text('div','','screen-top');top.append(text('span',id.toUpperCase(),'screen-letter'),text('span','打开画面','screen-label'));
 const detail=text('p',description,'screen-detail');detail.id=`${id}-detail`;const bottom=text('div','','screen-bottom');const status=text('span','尚未打开','screen-state');status.id=`${id}-state`;bottom.append(status,text('span','↗','arrow'));a.append(top,text('h3',title),detail,bottom);$('screens').append(a);
}
for(const role of ROLES){const row=text('div','','role');row.id=`role-${role.id}`;const copy=text('div','','role-copy');copy.append(text('strong',role.name),text('span','就绪'));row.append(text('span',role.mark,'role-avatar'),copy);$('roles').append(row);}
function cameraDescription(screen,allScreens){
 if(!screen?.online)return ['尚未打开','打开观察屏后，摄像头自动连接。'];
 const s=screen.stats||{};
 if(s.calibration)return ['校准画面','当前是合成校准，不采集人脸。'];
 if(s.lastError)return ['需要处理',s.lastError];
 if(s.camera==='live'){
   if(s.sensors?.face!=='ready')return ['摄像头已连接','正在准备面部测量。'];
   if(s.frameLuma&&s.frameLuma.max<3&&s.lastFrameAt&&Date.now()-s.lastFrameAt<6000)return ['当前画面全黑','相机仍有连接，但没有可用图像；设备失联时系统会自动重连。'];
   if(s.faceCount>1)return ['检测到多张脸','等待一位观众进入观察位置。'];
   if(s.faceCount===1&&(!allScreens.b?.online||allScreens.b.visible===false))return ['检测到人脸','等待议论屏可见后，再采集本轮画面。'];
   if(s.faceCount===1&&(!allScreens.c?.online||allScreens.c.visible===false))return ['检测到人脸','等待生成屏可见后，再采集本轮画面。'];
   return s.faceCount===1?['检测到人脸','已进入观察，稳定后自动受理。']:['摄像头已连接','视频正在输入，等待面孔进入。'];
 }
 if(['loading','starting','connecting'].includes(s.camera))return ['连接中','正在准备摄像头与本地感知。'];
 return ['准备中','正在连接摄像头与本地感知。'];
}
function render(value){
 sound.updateState(value);
 connection.setStats({audio:audioDiagnostics});
 state=value;const stopped=!value.running&&value.worldPaused&&!value.config.idleEnabled;
 $('phase').textContent=stopped?'系统已停止':stages[value.phase]||(value.running?'系统正在运行':'接纳已暂停，讨论继续');
 $('phase-note').textContent=value.job?'本轮完成后，系统自动迎接下一次观察。':stopped?'启动后从空画布开始，观察与讨论自动运行。':value.running?'观察自动发生，讨论与画布持续推进。':'已有画面继续运行，新的观察暂不受理。';
 $('state-kicker').textContent=stopped?'已停止':'自动运行';$('state-dot').classList.toggle('paused',stopped);
 $('toggle').textContent=stopped?'启动系统':value.running?'暂停接纳':'开始接纳';$('toggle').disabled=actionBusy;
 $('cancel').disabled=!value.job||actionBusy;$('system-toggle').textContent=stopped?'启动系统':'停止系统';
 $('resident-count').textContent=value.residentCount??(value.world?.items||[]).filter(x=>['birth','active'].includes(x.phase)).length;$('completed-count').textContent=value.completed;
 const [aLabel,aNote]=cameraDescription(value.screens.a,value.screens);
 const chatHidden=value.screens.b?.visible===false;
 const viewerPresent=value.presence?.present===true&&value.serverTime-value.presence.at<6000;
 const idleWait=!viewerPresent&&!value.job&&!value.inference?.busy&&value.config.idleEnabled&&value.screens.b?.online&&!chatHidden
   ?Math.max(0,Math.ceil(((value.nextIdleAt||0)-value.serverTime)/1000)):0;
 const bLabel=!value.screens.b?.online?'尚未打开':stopped?'讨论已暂停':chatHidden?'后台休息':!value.job&&viewerPresent?'观众在场':idleWait?'稍作停顿':'讨论进行中';
 const bNote=chatHidden?'议论屏恢复可见后继续闲聊。':!value.job&&viewerPresent?'稳定采集后直接进入创作，暂不发起新闲聊。':idleWait?`下一组闲聊约${idleWait}秒后，新的观测会优先处理。`:'无观众时分组短聊，采到画面后进入本轮讨论。';
 const descriptions={a:[aLabel,aNote],b:[bLabel,bNote],c:[value.screens.c?.online?(value.screens.c.stats?.lastError?'需要处理':value.screens.c.stats?.canvasReady?'画面正在运行':'正在准备画布'):'尚未打开',(value.occupied??value.world?.items?.some(x=>x.phase!=='archived'))?'个体正在缓慢联结、改变与消解。':'空场显示待机节拍，等待第一个形态。']};
 for(const [id,[label,note]]of Object.entries(descriptions)){const el=$(`${id}-state`);el.textContent=label;const problem=label.includes('处理')||label.includes('全黑');el.classList.toggle('ready',!!value.screens[id]?.online&&!problem);el.classList.toggle('problem',problem);$(`${id}-detail`).textContent=note;}
 for(const role of ROLES){const status=value.roles[role.id]?.status||'idle',node=$(`role-${role.id}`);node.classList.toggle('active',['working','speaking'].includes(status));node.querySelector('.role-copy span').textContent={idle:'就绪',working:'思考中',speaking:'发言中',error:'等待恢复'}[status]||'就绪';}
 const recent=[...(value.messages||[])].reverse().find(m=>m.kind==='text'&&m.text);if(recent)$('latest').textContent=`${ROLE_BY_ID[recent.role]?.name||'系统'}：${recent.text}`;
 const a=value.screens.a?.stats||{},c=value.screens.c?.stats||{};
 const health=[['观察',a.lastError||(!value.screens.a?.online?'画面未打开':`${a.cameraDevice?.label||(typeof a.cameraDevice==='string'?a.cameraDevice:'摄像头')}${a.camera==='live'?'已连接':'准备中'}${Number.isFinite(a.faceCount)?` · ${a.faceCount} 张脸`:''}${a.depthMs?` · 深度已工作`:''}`)],['议论',value.inference?.busy?'本地模型正在处理':!value.config.idleEnabled?'讨论已暂停':!value.screens.b?.online?'画面未打开':chatHidden?'后台休息':idleWait?`下一组闲聊约${idleWait}秒后`:'自动讨论已启用'],['生成',c.lastError||`${c.instances||0} 个在场形态${Number.isFinite(c.fps)?` · ${c.fps.toFixed(0)} fps`:''}`]];
 $('health').replaceChildren(...health.map(([title,body])=>{const p=text('p','');p.append(text('strong',title),document.createTextNode(body));return p;}));
 const error=manualNotice||value.error||(value.screens.a?.online?a.lastError:null)||(value.screens.c?.online?c.lastError:null);$('notice').hidden=!error;$('notice').textContent=error||'';
}
const connection=connectScreen('admin',{onState:render,onConnection(ok){sound.connection(ok);$('connection').textContent=ok?'本机已连接':'正在重新连接';$('connection').classList.toggle('offline',!ok);}});
async function control(action){if(actionBusy)return;actionBusy=true;manualNotice='';if(state)render(state);try{const result=await api('/api/admin/control?view=admin',{action});render(result);}catch(error){manualNotice=error.message;}finally{actionBusy=false;if(state)render(state);}}
$('toggle').onclick=()=>{if(state)void control(!state.running&&state.worldPaused&&!state.config.idleEnabled?'start-system':state.running?'pause':'start');};
$('system-toggle').onclick=()=>{if(state)void control(!state.running&&state.worldPaused&&!state.config.idleEnabled?'start-system':'stop-system');};
$('cancel').onclick=()=>control('cancel');$('camera-retry').onclick=()=>control('camera-retry');
$('reset').onclick=()=>{if(confirm('保存现有世界，并开始一个空展场？已保存的作品记录会保留。'))void control('reset-world');};
const cleanup=()=>{connection.close();sound.dispose();};window.addEventListener('pagehide',cleanup,{once:true});if(import.meta.hot)import.meta.hot.dispose(cleanup);
if(import.meta.env.DEV)window.__TOPOLOGY_AUDIO__=sound;
