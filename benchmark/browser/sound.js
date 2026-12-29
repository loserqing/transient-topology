import {TopologySynth} from '../../src/audio/synth.js';

// Offline rendering never connects to system speakers.
async function render(kind,contact,clear=false) {
  const context=new OfflineAudioContext(1,24000,48000);
  const synth=new TopologySynth();
  synth.context=context;
  synth.master=context.createGain();
  synth.master.connect(context.destination);
  await synth._loadContacts(context);
  if(!synth.status.contacts)throw Error('Worklet did not load');
  synth._contact({kind,contact,seed:81,timbre:213,at:0,level:1});
  if(clear)synth.cancelSource('c');
  // Offline rendering can finish before a queued MessagePort task is delivered.
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Audio thread did not acknowledge')),1800);
    synth.contacts.port.onmessage=()=>{clearTimeout(timer);resolve();};
    synth._contact({sync:true});
  });
  const buffer=await context.startRendering();
  const samples=buffer.getChannelData(0);
  let peak=0,power=0,tail=0;
  for(let i=0;i<samples.length;i++){
    const v=samples[i];
    peak=Math.max(peak,Math.abs(v));
    power+=v*v;
    if(i>14400)tail+=v*v;
  }
  synth._dropContacts();
  if(!Number.isFinite(power)||peak>.141||tail!==0||(clear?peak>0:peak<.01))throw Error('Bad signal '+JSON.stringify({kind,contact,clear,peak,power,tail}));
  return {kind,contact,clear,peak,rms:Math.sqrt(power/samples.length),tail};
}
export async function run(){
  const results=[];
  for(const mode of ['join','stop','free'])results.push(await render('admission',mode));
  results.push(await render('permit'),await render('dissolve'),await render('admission','stop',true));
  if(new Set(results.map(s=>s.rms)).size!==6)throw Error('Duplicate contact signal');
  return results;
}
