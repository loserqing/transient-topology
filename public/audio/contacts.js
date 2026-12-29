// One mono contact layer under the existing sample mix. Nothing free-runs:
// a short, damped metal response is excited only by accepted C events.
class Contacts extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices=[];
    this.port.onmessage=({data})=>{
      if(data.sync){this.port.postMessage('ready');return;}
      if(data.clear){this.voices.length=0;return;}
      const {kind,seed,timbre,contact,level,at}=data;
      if(!['admission','permit','dissolve'].includes(kind)||!Number.isFinite(level)||
        !Number.isFinite(at)||currentTime-at>.08||at-currentTime>.05)return;
      const release=kind==='dissolve', transfer=kind==='permit', free=contact==='free';
      const hz=(release?230:transfer?760:free?360:580)+((timbre??seed)>>>0)%313;
      const decay=release ? .041 : transfer ? .018 : free ? .026 : .016;
      const add=(delay,freq,gain,seconds)=>{
        if(this.voices.length>=6)return;
        const r=Math.exp(-1/(seconds*sampleRate)),angle=2*Math.PI*freq/sampleRate;
        this.voices.push({age:-Math.round((delay+Math.max(0,at-currentTime))*sampleRate),
          limit:Math.round(seconds*6*sampleRate),a:2*r*Math.cos(angle),b:r*r,
          x:Math.sin(angle)*gain*Math.max(0,Math.min(1,level)),y:0});
      };
      add(0,hz,transfer ? .045 : .052,decay);
      add(.001,hz*2.718,.026,decay*.49);
      if(transfer)add(.026,hz*.57,.034,.014);
      if(contact==='stop')add(.032,hz*1.67,.044,.007);
      if(release)add(.051,hz*.73,.018,.024);
    };
  }

  process(_,outputs) {
    const out=outputs[0][0];
    if(!this.voices.length)return true;
    for(let i=0;i<out.length;i++){
      let mix=0;
      for(let j=this.voices.length-1;j>=0;j--){
        const v=this.voices[j];
        if(v.age++<0)continue;
        mix+=v.x;
        const next=v.a*v.x-v.b*v.y;
        v.y=v.x;v.x=next;
        if(v.age>=v.limit){
          const tail=this.voices.pop();
          if(j<this.voices.length)this.voices[j]=tail;
        }
      }
      out[i]=Math.min(.14,Math.max(-.14,mix));
    }
    return true;
  }
}
registerProcessor('topology-contacts',Contacts);
