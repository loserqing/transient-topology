import { readFile } from 'node:fs/promises';
import { getQuickJS } from 'quickjs-emscripten';

const trustedContract = await readFile(new URL('../src/contract.js', import.meta.url), 'utf8');
const validatorSource = trustedContract.replace(/^export /gm, '');

export const DEFAULT_BUDGET = Object.freeze({
  sourceBytes: 48_000,
  memoryBytes: 24 * 1024 * 1024,
  stackBytes: 512 * 1024,
  operationMs: 60,
  totalMs: 2_500,
});

const hardenSource = `(() => {
  'use strict';
  Math.random = function () { throw new Error('Math.random is forbidden; use seed'); };
  Object.defineProperty(globalThis, 'Date', {value: undefined, writable:false, configurable:false});
  for (const name of ['Object','Array','Number','String','Boolean','Math','JSON','Reflect','Set','Map','RegExp','Error','TypeError']) {
    const value = globalThis[name];
    if (value.prototype) Object.freeze(value.prototype);
    Object.freeze(value);
    Object.defineProperty(globalThis, name, {value,writable:false,configurable:false});
  }
  return true;
})()`;

function helpersSource(spec) {
  return `(() => {
    'use strict';
    const spec = ${JSON.stringify({ nodeCount: spec.nodeCount, requiredEdges: spec.requiredEdges || [], requiredPorts: spec.requiredPorts || [], variant: spec.variant })};
    const empty = () => ({nodes:[],edges:[],surfaces:[],orbits:[],ports:[]});
    const push = (array,value,max) => {if(array.length>=max) throw new Error('Builder geometry budget exceeded');array[array.length]=value;};
    const adaptMotion = (points) => {
      if(!Array.isArray(points) || points.length!==spec.nodeCount) throw new Error('motion must return nodeCount points');
      if(Reflect.ownKeys(points).length!==points.length+1) throw new Error('motion requires a dense plain array');
      const frame=empty();
      for(let i=0;i<points.length;i++){
        const descriptor=Object.getOwnPropertyDescriptor(points,String(i));
        if(!descriptor || descriptor.get || descriptor.set) throw new Error('motion point accessor or hole');
        const point=points[i];
        if(!point || Object.getPrototypeOf(point)!==Object.prototype || Reflect.ownKeys(point).some(k=>k!=='x'&&k!=='y')) throw new Error('motion point must only contain x/y');
        for(const k of ['x','y']) {const d=Object.getOwnPropertyDescriptor(point,k);if(!d||d.get||d.set||!Number.isFinite(d.value)) throw new Error('motion point must have finite data coordinates');}
        frame.nodes[i]={id:'n'+i,x:point.x,y:point.y,r:.028,shape:'circle',tone:i%4,rings:2};
      }
      frame.edges=spec.requiredEdges.map(pair=>({a:'n'+pair[0],b:'n'+pair[1],kind:'rod'}));
      frame.ports=spec.requiredPorts.map(index=>typeof index==='number'?'n'+index:index);
      if(spec.variant==='orbit'){
        frame.surfaces=[{ids:frame.nodes.slice(0,8).map(n=>n.id),tone:1,alpha:.08},{ids:frame.nodes.slice(8).map(n=>n.id),tone:2,alpha:.08}];
      }else frame.surfaces=[{ids:frame.nodes.map(n=>n.id),tone:1,alpha:.08}];
      return frame;
    };
    const runBuilder=(build,input)=>{
      const frame=empty();
      const api=Object.freeze({
        node(id,x,y,options={}) {push(frame.nodes,{id,x,y,r:.04,shape:'circle',tone:0,rings:1,...options},64);},
        edge(a,b,kind='rod') {push(frame.edges,{a,b,kind},96);},
        surface(ids,tone=1,alpha=.08) {push(frame.surfaces,{ids,tone,alpha},12);},
        port(id) {push(frame.ports,id,8);},
        orbit(x,y,rx,ry,rotation=0) {push(frame.orbits,{x,y,rx,ry,rotation},24);}
      });
      build(input,api);
      return frame;
    };
    const construct=(Class,input)=>new Class(input);
    const runClass=(instance,input)=>{
      if(typeof instance.update!=='function'||typeof instance.geometry!=='function') throw new Error('Artwork needs update and geometry methods');
      instance.update({time:input.time,dt:input.dt||0,signals:input.signals});
      return instance.geometry();
    };
    return {adaptMotion,runBuilder,construct,runClass};
  })()`;
}

/** QuickJS exposes no Node/browser I/O; all model code remains inside its WASM heap. */
export class CandidateRuntime {
  static async create(source, spec, overrides = {}) {
    const budget = { ...DEFAULT_BUDGET, ...overrides };
    for (const key of Object.keys(DEFAULT_BUDGET)) {
      if (!Number.isFinite(budget[key]) || budget[key] <= 0) throw new Error(`Invalid budget ${key}`);
    }
    const QuickJS = await getQuickJS();
    const runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(budget.memoryBytes);
    runtime.setMaxStackSize(budget.stackBytes);
    const holder = new CandidateRuntime(runtime, spec, budget);
    try {
      holder.context = runtime.newContext();
      holder.eval(hardenSource).dispose();
      holder.validator = holder.keep(holder.eval(`(() => { 'use strict';\n${validatorSource}\nreturn validateGeometry; })()`));
      const helpers = holder.keep(holder.eval(helpersSource(spec)));
      for (const name of ['adaptMotion', 'runBuilder', 'construct', 'runClass']) {
        holder[name] = holder.keep(holder.context.getProp(helpers, name));
      }
      const entry = { motion: 'motion', builder: 'build', class: 'GeneratedWork' }[spec.task];
      if (!entry) throw new Error(`Unsupported code task ${spec.task}`);
      holder.candidate = holder.keep(holder.eval(`'use strict';\n${source}\n;typeof ${entry} === 'function' ? ${entry} : undefined;`, 'candidate.js'));
      if (holder.context.typeof(holder.candidate) !== 'function') throw new Error(`Expected function/class ${entry}`);
      return holder;
    } catch (error) {
      holder.dispose();
      throw error;
    }
  }

  constructor(runtime, spec, budget) {
    this.runtime = runtime;
    this.spec = spec;
    this.budget = budget;
    this.handles = new Set();
    this.started = performance.now();
    this.operationDeadline = this.started + budget.operationMs;
    this.interrupts = 0;
    this.operations = 0;
    runtime.setInterruptHandler(() => {
      this.interrupts++;
      const now = performance.now();
      return now > this.operationDeadline || now - this.started > budget.totalMs;
    });
  }

  keep(handle) { this.handles.add(handle); return handle; }
  release(handle) { this.handles.delete(handle); if (handle.alive) handle.dispose(); }

  unwrap(result) {
    if (result.error) {
      let detail = 'QuickJS execution failed';
      try {
        const error = this.context.dump(result.error);
        detail = typeof error === 'string' ? error : `${error?.name || 'Error'}: ${error?.message || JSON.stringify(error)}`;
      } finally { result.error.dispose(); }
      throw new Error(detail);
    }
    return result.value;
  }

  beginOperation() {
    if (performance.now() - this.started > this.budget.totalMs) throw new Error('Total execution budget exceeded');
    this.operations++;
    this.operationDeadline = performance.now() + this.budget.operationMs;
  }

  eval(source, filename = 'trusted-runtime.js') {
    this.beginOperation();
    return this.unwrap(this.context.evalCode(source, filename, { type: 'global' }));
  }

  call(fn, ...args) {
    this.beginOperation();
    return this.unwrap(this.context.callFunction(fn, this.context.undefined, ...args));
  }

  inputHandle(input) { return this.eval(`(${JSON.stringify(input)})`, 'input.json'); }

  createInstance(input) {
    const options = this.inputHandle({ seed: input.seed, face: input.face, inherited: [] });
    try { return this.keep(this.call(this.construct, this.candidate, options)); }
    finally { options.dispose(); }
  }

  frame(input, existingInstance) {
    const argument = this.inputHandle(input);
    let output, normalized, created;
    try {
      if (this.spec.task === 'motion') {
        const points = this.call(this.candidate, argument);
        try { output = this.call(this.adaptMotion, points); }
        finally { points.dispose(); }
      } else if (this.spec.task === 'builder') {
        output = this.call(this.runBuilder, this.candidate, argument);
      } else {
        const instance = existingInstance || (created = this.createInstance(input));
        output = this.call(this.runClass, instance, argument);
      }
      normalized = this.call(this.validator, output);
      this.beginOperation();
      return this.context.dump(normalized);
    } finally {
      argument.dispose();
      output?.dispose();
      normalized?.dispose();
      if (created) this.release(created);
    }
  }

  metrics() {
    return { executionMs: performance.now() - this.started, interpreterOperations: this.operations, interruptChecks: this.interrupts, memoryLimitBytes: this.budget.memoryBytes };
  }

  dispose() {
    for (const handle of this.handles) if (handle.alive) handle.dispose();
    this.handles.clear();
    this.context?.dispose();
    this.runtime.dispose();
  }
}
