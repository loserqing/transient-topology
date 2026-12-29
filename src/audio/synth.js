// C alone scores the exhibition. Three shared mechanical layers follow actual
// completed visual frames; instances never allocate their own audio voices.
import { CUE_KINDS, MOTION_KEYS, SILENT_SCENE, presentationScore, validTravel } from './channel.js';
export const MAX_TRANSIENT_VOICES = 8;
export const MASTER_LEVEL = .7;
export const SOUND_ASSETS = Object.freeze({
  admission:'/audio/topology-admission.wav', permit:'/audio/topology-permit.wav', dissolve:'/audio/topology-dissolve.wav',
  plate:'/audio/topology-plate.wav',
  drive:'/audio/topology-drive.wav', gear:'/audio/topology-gear.wav', grain:'/audio/topology-grain.wav',
});
const LAYERS=['drive','gear','grain'];
const clamp=(value,low,high,fallback=low)=>Number.isFinite(value)?Math.min(high,Math.max(low,value)):fallback;
export function motionMix(scene={}) {
  const {mechanism,light,assembly}=Object.fromEntries(MOTION_KEYS.map(key=>[key,clamp(scene[key],0,1)]));
  const mix={drive:.10*Math.sqrt(Math.max(mechanism*.7,assembly)),
    gear:.14*Math.sqrt(mechanism),grain:.09*Math.sqrt(light)};
  const score=presentationScore(scene.score);
  const e=score?.energy??0;
  // The visible score cuts holes in the texture; density never manufactures a
  // motor, and an immobile frame remains silent even during a fracture.
  const weights={hold:[.62,.32,.58],friction:[.60+.45*e,.38+.88*e,.52+.65*e],
    fracture:[.75+.6*e,.85+.65*e,.35+.95*e],settle:[.48*e,.32*e,.48*e]}[score?.phase];
  if(weights)LAYERS.forEach((asset,index)=>{mix[asset]*=weights[index];});
  // Keep the brief signal scrape distinct even as the mechanism winds down.
  if(light>0&&validTravel(scene.travel)){
    const sweep=.105+.052*Math.sin(Math.PI*scene.travel.progress);
    mix.grain=Math.max(mix.grain,sweep*Math.min(1,Math.sqrt(light*24)));
  }
  return mix;
}
export function cueSound({kind,strength=1,phase}={}) {
  const level=clamp(strength,0,1,1);
  if(kind==='admission')return {asset:'admission',gain:.28*level};
  if(kind==='plate')return {asset:'plate',gain:.35*level};
  if(kind==='permit')return {asset:'permit',gain:.23*level};
  if(kind==='dissolve')return {asset:'dissolve',gain:.25*level};
  if(kind==='fracture')return {asset:'admission',gain:.56*level};
  if(kind==='fault'&&phase==='invert')return {asset:'admission',gain:.34*level,duration:.22};
  if(kind==='fault'&&phase==='pigment')return {asset:'permit',gain:.26*level,duration:.12};
  return null;
}
function layerTreatment(asset,scene){
  const score=presentationScore(scene.score),index=LAYERS.indexOf(asset),e=score?.energy??.5;
  const phase=score?.phase??'friction';
  if(asset==='grain'&&validTravel(scene.travel)){
    const {progress,pan}=scene.travel;
    return {frequency:1700+2300*progress,pan:.72*pan,rate:.85+.32*progress,attack:.026};
  }
  const cutoffs={hold:[340,700,1650],friction:[370+e*300,920+e*1600,1800+e*1800],
    fracture:[790,2900,4300],settle:[180+e*140,420+e*490,730+e*690]}[phase];
  const sign=score&&score.cycle%2?-1:1;
  return {frequency:cutoffs[index],pan:sign*[-.20,.30,-.38][index]*(phase==='hold'?.3:.6+.4*e),
    rate:asset==='drive'?.68+.16*e:asset==='gear'?.76+.23*e:.89+.15*e,
    attack:phase==='fracture'?.012:phase==='settle'?.11:.15};
}
function disconnect(node){try{node.disconnect();}catch{/* Already disposed. */}}
function hold(param,at){
  if(typeof param.cancelAndHoldAtTime==='function')param.cancelAndHoldAtTime(at);
  else{const value=param.value;param.cancelScheduledValues(at);param.setValueAtTime(value,at);}
}
/** One AudioContext and one bounded sample bank belong to the admin owner. */
export class TopologySynth {
  constructor({AudioContext=globalThis.AudioContext??globalThis.webkitAudioContext,fetch=globalThis.fetch,onStatus=()=>{}}={}){
    this.AudioContext=AudioContext;this.fetch=fetch?.bind(globalThis);this.onStatus=onStatus;
    this.context=null;this.active=false;this.disposed=false;this.error=null;this.plateSplit=false;
    this.voices=new Set();this.texture=[];this.buffers=new Map();this.seen=new Set();
    this.cueCounts=Object.fromEntries([...CUE_KINDS].map(kind=>[kind,0]));this.suppressed=0;
    this.scene={...SILENT_SCENE};this.mix=motionMix();this.loading=null;this.loadController=null;
  }
  get status(){return {supported:typeof this.AudioContext==='function',
    state:this.disposed?'disposed':this.context?.state??(this.AudioContext?'locked':'unavailable'),
    unlocked:!this.disposed&&this.context?.state==='running',ready:this.buffers.size===Object.keys(SOUND_ASSETS).length,
    contacts:!!this.contacts,active:this.active,liveVoices:this.voices.size,continuousVoices:this.texture.length,
    cueCounts:{...this.cueCounts},motion:{...this.scene,...(this.scene.score?{score:{...this.scene.score}}:{})},mix:{...this.mix},suppressed:this.suppressed,disposed:this.disposed,error:this.error};}
  _report(){try{this.onStatus(this.status);}catch{/* Observers cannot interrupt audio cleanup. */}}
  _createContext(){
    const context=new this.AudioContext({latencyHint:'interactive'});this.context=context;
    this.master=context.createGain();this.master.gain.value=0;
    this.filter=context.createBiquadFilter();this.filter.type='highpass';this.filter.frequency.value=35;this.filter.Q.value=.5;
    this.compressor=context.createDynamicsCompressor();
    this.compressor.threshold.value=-14;this.compressor.knee.value=12;this.compressor.ratio.value=4;
    this.compressor.attack.value=.003;this.compressor.release.value=.18;
    this.master.connect(this.filter);this.filter.connect(this.compressor);
    this.mainPan=context.createStereoPanner?.();this.platePan=context.createStereoPanner?.();
    if(this.mainPan&&this.platePan){
      this.plateBus=context.createGain();this.plateBus.gain.value=0;
      this.compressor.connect(this.mainPan);this.mainPan.connect(context.destination);
      this.plateBus.connect(this.platePan);this.platePan.connect(context.destination);
      this.setPlateSplit(this.plateSplit);
    }else this.compressor.connect(context.destination);
    void this._loadContacts(context);
    context.onstatechange=()=>{
      if(this.disposed)return;
      if(context.state!=='running'){this._clearVoices(true);this.scene={...SILENT_SCENE};}
      this._applyActive();this._report();
    };
    this._applyActive();
  }
  async _loadContacts(context){
    if(!context.audioWorklet||!globalThis.AudioWorkletNode)return;
    try{
      await context.audioWorklet.addModule('/audio/contacts.js');
      if(this.disposed||this.context!==context||context.state==='closed')return;
      const node=new AudioWorkletNode(context,'topology-contacts',
        {numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
      node.connect(this.master);
      node.onprocessorerror=()=>{if(this.contacts===node)this._dropContacts();};
      this.contacts=node;
    }catch{ /* Optional layer. Keep the existing decoded samples and controls. */ }
  }
  _dropContacts(){
    if(!this.contacts)return;
    this.contacts.onprocessorerror=null;this.contacts.port.close();
    disconnect(this.contacts);this.contacts=null;
  }
  _contact(data){
    try{this.contacts?.port.postMessage(data);}catch{this._dropContacts();}
  }
  async _loadBuffers(){
    if(this.status.ready)return true;if(this.loading)return this.loading;
    const context=this.context,controller=new AbortController();this.loadController=controller;
    let abortLoad;
    const aborted=new Promise((_,reject)=>{abortLoad=()=>reject(controller.signal.reason||new Error('音效加载已取消'));controller.signal.addEventListener('abort',abortLoad,{once:true});});
    const timeout=setTimeout(()=>controller.abort(new Error('本地音效加载超时')),3000);
    const operation=Promise.all(Object.entries(SOUND_ASSETS).map(async([key,url])=>{
      const response=await this.fetch(url,{signal:controller.signal});
      if(!response.ok)throw Error(`音效加载失败：${key}（${response.status}）`);
      const buffer=await context.decodeAudioData(await response.arrayBuffer());
      if(!Number.isFinite(buffer.duration)||buffer.duration<=0||buffer.duration>10)throw Error(`音效时长无效：${key}`);
      return [key,buffer];
    }));
    // decodeAudioData cannot be aborted. The race releases this generation on
    // timeout; a late old decoder must never commit into a new sample bank.
    const loading=Promise.race([operation,aborted]).then(loaded=>{
      if(this.disposed||context!==this.context||this.loadController!==controller||controller.signal.aborted)return false;
      this.buffers=new Map(loaded);this.error=null;this._createTexture();this._applyScene();this._report();return true;
    }).catch(error=>{
      controller.abort();
      if(!this.disposed&&this.loadController===controller){this.error=error?.message||'本地音效未能载入';this._report();}
      return false;
    });
    this.loading=loading;
    try{return await loading;}
    finally{
      clearTimeout(timeout);controller.signal.removeEventListener('abort',abortLoad);
      if(this.loadController===controller)this.loadController=null;
      if(this.loading===loading)this.loading=null;
    }
  }
  _createTexture(){
    if(this.texture.length||this.disposed)return;
    for(const asset of LAYERS){
      const source=this.context.createBufferSource(),gain=this.context.createGain(),filter=this.context.createBiquadFilter();
      const pan=this.context.createStereoPanner?.();
      filter.type='lowpass';filter.frequency.value=1000;filter.Q.value=.65;
      source.buffer=this.buffers.get(asset);source.loop=true;gain.gain.value=0;
      source.connect(gain);gain.connect(filter);
      if(pan){filter.connect(pan);pan.connect(this.master);}else filter.connect(this.master);
      source.start();this.texture.push({asset,source,gain,filter,pan});
    }
  }
  // Creation/resume remain synchronous within the click. No event is queued
  // while loading or replayed after a later unlock.
  async unlock(){
    if(this.disposed||!this.AudioContext||!this.fetch){this._report();return false;}
    let resume;
    try{
      if(!this.context||this.context.state==='closed'){if(this.context)this._disposeGraph();this._createContext();}
      resume=this.context.resume();
    }catch(error){this.error=error?.message||'无法启动声音';this._report();return false;}
    let timer;
    try{
      const result=await Promise.race([Promise.all([Promise.resolve(resume),this._loadBuffers()]),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3200);})]);
      if(this.disposed)return false;
      if(!result||!result[1]||this.context.state!=='running'){this._report();return false;}
      this.error=null;this._applyActive();this._report();return true;
    }catch(error){this.error=error?.message||'浏览器尚未允许声音';this._report();return false;}
    finally{clearTimeout(timer);}
  }
  setActive(active){
    if(this.disposed)return;const next=Boolean(active);if(next===this.active)return;
    this.active=next;if(!next)this._clearVoices();this._applyActive();this._report();
  }
  _clearVoices(immediate=false){this._contact({clear:true});for(const voice of [...this.voices])immediate?voice.dispose():voice.release();}
  cancelSource(source){if(source==='c')this._contact({clear:true});for(const voice of this.voices)if(voice.sourceScreen===source)voice.release();}
  _applyActive(){
    if(!this.context||this.disposed)return;const now=this.context.currentTime;
    for(const bus of [this.master,this.plateBus]){
      if(!bus)continue;
      hold(bus.gain,now);bus.gain.setTargetAtTime(this.active?MASTER_LEVEL:0,now,.025);
    }
    this._applyScene();
  }
  setPlateSplit(value){
    this.plateSplit=Boolean(value&&this.mainPan&&this.platePan);
    if(this.mainPan&&this.platePan){
      const at=this.context.currentTime;
      this.mainPan.pan.setTargetAtTime(this.plateSplit?-1:0,at,.015);
      this.platePan.pan.setTargetAtTime(this.plateSplit?1:0,at,.015);
    }
    return this.plateSplit;
  }
  previewPlate(){return this.cue({kind:'plate',source:'preview'});}
  setScene(scene={}){
    if(this.disposed)return;
    this.scene=this.context?.state==='running'
      ?{...Object.fromEntries(MOTION_KEYS.map(key=>[key,clamp(scene[key],0,1)])),
        ...(validTravel(scene.travel)?{travel:{...scene.travel}}:{}),
        ...(presentationScore(scene.score)?{score:presentationScore(scene.score)}:{})}:{...SILENT_SCENE};
    this._applyScene();
  }
  _applyScene(){
    if(!this.context||this.disposed||!this.texture.length)return;
    const now=this.context.currentTime;
    this.mix=this.active?motionMix(this.scene):motionMix();
    const audible=Object.values(this.mix).some(level=>level>0);
    if(!audible&&this._sceneAudible===false)return;this._sceneAudible=audible;
    for(const {asset,source,gain,filter,pan} of this.texture){
      const level=this.mix[asset],treatment=layerTreatment(asset,this.scene);
      const sweep=asset==='grain'&&this.scene.travel;
      hold(source.playbackRate,now);source.playbackRate.setTargetAtTime(treatment.rate,now,sweep ? .045 : .22);
      hold(filter.frequency,now);filter.frequency.setTargetAtTime(treatment.frequency,now,sweep ? .035 : .12);
      if(pan){hold(pan.pan,now);pan.pan.setTargetAtTime(treatment.pan,now,sweep ? .045 : .35);}
      hold(gain.gain,now);gain.gain.setTargetAtTime(level,now,level>0?treatment.attack:.035);
      if(audible){
        // Audio-clock expiry works when background JavaScript is throttled.
        gain.gain.setValueAtTime(level,now+.9);gain.gain.setTargetAtTime(0,now+1.8,.18);gain.gain.setValueAtTime(0,now+2.8);
      }else gain.gain.setValueAtTime(0,now+.3);
    }
  }
  _sample(asset,level,at,sourceScreen,duration,attack=.015){
    const context=this.context,source=context.createBufferSource(),gain=context.createGain();
    const seconds=Math.min(this.buffers.get(asset).duration,
      Number.isFinite(duration)&&duration>0?duration:Infinity);
    const voice={source,gain,sourceScreen,endTime:at+seconds,ended:false};
    const finish=()=>{if(voice.ended)return;voice.ended=true;disconnect(source);disconnect(gain);this.voices.delete(voice);this._report();};
    voice.dispose=()=>{try{source.stop(context.currentTime);}catch{/* Ended. */}finish();};
    voice.release=()=>{if(voice.ended)return;const now=context.currentTime;hold(gain.gain,now);gain.gain.linearRampToValueAtTime(0,now+.025);try{source.stop(now+.03);}catch{finish();}};
    try{
      source.buffer=this.buffers.get(asset);gain.gain.setValueAtTime(0,at);
      gain.gain.linearRampToValueAtTime(level,at+Math.min(attack,seconds/4));
      gain.gain.setValueAtTime(level,voice.endTime-Math.min(.04,seconds/4));
      gain.gain.linearRampToValueAtTime(0,voice.endTime);
      source.connect(gain);gain.connect(asset==='plate'&&this.plateBus?this.plateBus:this.master);source.onended=finish;
      this.voices.add(voice);source.start(at);source.stop(voice.endTime);return voice;
    }catch(error){voice.dispose();throw error;}
  }
  cue(cue={}){
    if(this.disposed)return false;const key=cue.id==null?null:`${cue.kind}:${cue.id}`;
    if(key&&this.seen.has(key)){this.suppressed++;return false;}
    if(key){this.seen.add(key);if(this.seen.size>256)this.seen.delete(this.seen.values().next().value);}
    const sound=cueSound(cue);
    if(!this.active||this.context?.state!=='running'||!sound||!sound.gain||!this.buffers.has(sound.asset)||this.voices.size>=MAX_TRANSIENT_VOICES){this.suppressed++;return false;}
    try{
      this._sample(sound.asset,sound.gain,this.context.currentTime+clamp(cue.delay,0,10),cue.source,sound.duration,cue.kind==='permit' ? .0015 : .015);
      if(cue.source==='c'&&!cue.delay&&['admission','permit','dissolve'].includes(cue.kind)){
        const {kind,seed,timbre,contact,strength}=cue;
        this._contact({kind,seed,timbre,contact,level:clamp(strength,0,1,1),at:this.context.currentTime});
      }
      this.cueCounts[cue.kind]++;this._report();return true;
    }catch(error){this.error=error?.message||'声音播放失败';this.suppressed++;this._report();return false;}
  }
  preview(){
    if(!this.active||this.context?.state!=='running'||!this.status.ready||this.voices.size>MAX_TRANSIENT_VOICES-5)return false;
    const now=this.context.currentTime,id=`audition:${now}`,levels=motionMix({mechanism:.8,light:.8,assembly:.7});
    try{
      for(const asset of LAYERS)this._sample(asset,levels[asset],now,'preview');
      return [this.cue({kind:'admission',id:`${id}:c`,source:'preview',delay:.4}),
        this.cue({kind:'dissolve',id:`${id}:end`,source:'preview',delay:Math.max(...LAYERS.map(asset=>this.buffers.get(asset).duration))+.2})].every(Boolean);
    }catch(error){this.cancelSource('preview');this.error=error?.message||'试听未能播放';this._report();return false;}
  }
  _disposeGraph(){
    this._dropContacts();
    const controller=this.loadController;this.loadController=null;this.loading=null;controller?.abort();
    for(const voice of [...this.voices])voice.dispose();this.voices.clear();
    for(const {source,gain,filter,pan} of this.texture){try{source.stop();}catch{/* Closed. */}disconnect(source);disconnect(gain);disconnect(filter);if(pan)disconnect(pan);}
    this.texture=[];this.buffers.clear();this._sceneAudible=undefined;
    for(const node of [this.master,this.filter,this.compressor,this.mainPan,this.platePan,this.plateBus])if(node)disconnect(node);
    this.mainPan=this.platePan=this.plateBus=null;
  }
  dispose(){
    if(this.disposed)return;this.disposed=true;this.active=false;this._disposeGraph();this.seen.clear();
    if(this.context){this.context.onstatechange=null;try{Promise.resolve(this.context.close()).catch(()=>{});}catch{/* Closed. */}}
  }
}
