import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Run the actual production renderer with only the p5/DOM lifecycle replaced.
// Drawing imports are unused here; setup/remove ordering is the tested boundary.
const source=readFileSync(new URL('../src/renderer.js',import.meta.url),'utf8')
  .replace(/^import[^\n]*\n/gm,'').replace('export function createCanvases','function createCanvases');
const flush=async()=>{for(let n=0;n<12;n++)await Promise.resolve();};
function harness(){
  const instances=[],canvases=new Set(),observers=new Set(),focusListeners=new Set(),starts=[];
  let addonRemovals=0;
  class P5 {
    static lifecycleHooks={remove:[()=>{addonRemovals++;}]};
    constructor(sketch,host){
      this.host=host;this.removes=0;this.resizes=0;instances.push(this);sketch(this);
      const focus=()=>this;focusListeners.add(focus);
      // Mirrors the pinned p5 constructor's otherwise retained instance hook.
      P5.lifecycleHooks.remove.push(()=>focusListeners.delete(focus));
      this.start=(async()=>{
        await new Promise(resolve=>starts.push(resolve));
        if(this.hitCriticalError)return;
        this.createCanvas(100,100);await this.setup();
      })();
    }
    createCanvas(width,height){
      if(this.canvas)canvases.delete(this.canvas);
      const listeners=new Map();
      this.canvas={width,height,listeners,addEventListener:(key,fn)=>listeners.set(key,fn),
        removeEventListener:(key,fn)=>{if(listeners.get(key)===fn)listeners.delete(key);}};
      this._curElement=this.canvas;canvases.add(this.canvas);
    }
    pixelDensity(){}frameRate(){}noLoop(){this.looping=false;}
    resizeCanvas(){this.resizes++;}
    async remove(){
      this.removes++;
      // p5 remove before presetup finishes does not itself cancel startup.
      if(!this._curElement)return;
      canvases.delete(this.canvas);
      if(this.removeGate)await this.removeGate;
      await Promise.all(P5.lifecycleHooks.remove.map(hook=>hook.call(this)));
    }
  }
  class Observer {constructor(callback){this.callback=callback;observers.add(this);}observe(){}disconnect(){observers.delete(this);}}
  const create=vm.runInNewContext(`${source}\ncreateCanvases;`,{
    p5:P5,window:{devicePixelRatio:1},document:{hidden:false},performance,ResizeObserver:Observer,
  });
  const host={clientWidth:800,clientHeight:600};
  return {create,host,instances,canvases,observers,focusListeners,P5,
    start:async()=>{for(const start of starts.splice(0))start();await flush();},
    addonRemovals:()=>addonRemovals};
}

test('disposing during async p5 startup prevents orphan canvases and late observers',async()=>{
  const h=harness();let ready=0,ticks=0;
  const view=h.create({host:h.host,previewHost:h.host,read:()=>{throw Error('late read');},tick:()=>ticks++,onReady:()=>ready++});
  assert.equal(h.P5.lifecycleHooks.remove.length,1,'constructor hooks belong to their instance, not the static array');
  const disposed=view.dispose();assert.equal(view.dispose(),disposed,'disposal is idempotent');
  await disposed;await h.start();
  for(const instance of h.instances){instance.setup();instance.draw();}
  assert.equal(ready,0);assert.equal(ticks,0);
  assert.equal(h.canvases.size,0);assert.equal(h.observers.size,0);assert.equal(h.focusListeners.size,0);
  assert.ok(h.instances.every(instance=>instance.removes===1&&instance.hitCriticalError));
});

test('disposed draw, resize and context callbacks stay inert and removal waits for both sketches',async()=>{
  const h=harness();let errors=0,ticks=0;
  const view=h.create({host:h.host,previewHost:h.host,read:()=>{throw Error('late read');},tick:()=>ticks++,onError:()=>errors++});
  await h.start();assert.equal(h.canvases.size,2);assert.equal(h.observers.size,2);
  const callbacks=[...h.observers].map(observer=>observer.callback);
  const contextLost=h.instances[0].canvas.listeners.get('contextlost');
  let release;h.instances[1].removeGate=new Promise(resolve=>{release=resolve;});
  let done=false;const disposing=view.dispose().then(()=>{done=true;});await flush();
  assert.equal(done,false,'old preview removal must settle before replacement starts');
  for(const instance of h.instances)instance.draw();
  for(const callback of callbacks)callback();contextLost();
  assert.equal(errors,0);assert.equal(ticks,0);assert.ok(h.instances.every(instance=>instance.resizes===0));
  release();await disposing;
  assert.equal(h.canvases.size,0);assert.equal(h.observers.size,0);assert.equal(h.focusListeners.size,0);
  assert.equal(h.addonRemovals(),2,'shared addon teardown is retained');
});

test('one hundred renderer replacements do not retain static p5 instance hooks',async()=>{
  const h=harness();
  for(let round=0;round<100;round++){
    const view=h.create({host:h.host,read:()=>({}),tick(){}});await h.start();
    assert.equal(h.focusListeners.size,1);assert.equal(h.P5.lifecycleHooks.remove.length,1);
    await view.dispose();
    assert.equal(h.focusListeners.size,0);assert.equal(h.canvases.size,0);assert.equal(h.observers.size,0);
    assert.equal(h.P5.lifecycleHooks.remove.length,1);
  }
  assert.equal(h.addonRemovals(),100);
});
