import { api } from '../exhibition/client.js';
import { SoundConductor } from '../audio/conductor.js';

const next=document.getElementById('next'),label=document.getElementById('state');
const soundButton=document.getElementById('sound');
let closed=false,busy=false,started=false,seeded=false,seeding=false,refreshing=false;
const sound=new SoundConductor({onWakeup:()=>void refresh(),onChange:value=>{
  soundButton.textContent=value.enabled?'声音：开':'启用声音';
  soundButton.setAttribute('aria-pressed',String(value.enabled));
  soundButton.title=value.notice||value.synth?.error||'三屏共用一套声音输出';
}});
soundButton.onclick=async()=>{if(sound.enabled)sound.mute();else await sound.enable();};

async function seedStudy(state){
  if(state.world?.items?.some(item=>item.phase!=='archived'))seeded=true;
  if(!import.meta.env.DEV||seeded||seeding||state.job||state.completed>0||state.world?.items?.length)return;
  const c=document.getElementById('c').contentWindow?.__C_SCREEN__;
  if(!c?.session.initialized||!c.connection.isLeader||c.session.world.active.length)return;
  seeding=true;
  try{
    const {rehearsalWorld}=await import('./light-rehearsal.js');
    // Strict data validators intentionally reject foreign prototypes. Parse in
    // the C window so its arrays belong to the renderer's own browser realm.
    const snapshot=document.getElementById('c').contentWindow.JSON.parse(JSON.stringify(rehearsalWorld(18).snapshot()));
    c.session.install(snapshot);
    await c.session.saveSnapshot(true);seeded=true;
  }finally{seeding=false;}
}
async function refresh(){
  if(closed||refreshing)return;refreshing=true;
  try{
    const state=await api('/api/state');if(closed)return;
    const rehearsal=state.config?.mode==='rehearsal';
    sound.updateState(state);
    if(rehearsal&&!started){started=true;for(const frame of document.querySelectorAll('iframe[data-src]'))frame.src=frame.dataset.src;}
    if(rehearsal)await seedStudy(state);
    // This inspection page is intentionally unavailable in the live service.
    // No automatic capture, model call, or synthetic load on a real exhibition.
    next.disabled=!rehearsal||busy||Boolean(state.job)||!state.screens?.c?.online;
    label.textContent=!rehearsal?'请在隔离排练服务中查看此页。':state.job?'正在排练：B先呈现小样，再接入C。':
      seeded?'合成排练：C 已放入预设结构。可开启声音，或开始一轮创作查看 B → C。':'合成排练：正在装配预设结构，可开始一轮创作查看 B → C。';
  }catch(error){sound.connection(false);next.disabled=true;label.textContent=`排练服务未就绪：${error.message}`;}
  finally{refreshing=false;}
}
next.onclick=async()=>{
  if(busy)return;busy=true;next.disabled=true;
  try{await api('/api/admin/simulate',{});}catch(error){label.textContent=error.message;}
  finally{busy=false;if(!closed)void refresh();}
};
const timer=setInterval(refresh,2500);void refresh();
const cleanup=()=>{if(closed)return;closed=true;clearInterval(timer);sound.dispose();};
window.addEventListener('pagehide',cleanup,{once:true});
if(import.meta.hot)import.meta.hot.dispose(cleanup);
if(import.meta.env.DEV)window.__LIGHT_SUITE__={sound};
