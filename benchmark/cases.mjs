/** Synthetic artistic-code capability tasks. No live face data is used. */
export const BENCHMARK_VERSION = 1;

// 32 ordered points on an intentionally asymmetric, invented face-like outline.
// These are geometric constraints, not observations about a person's psychology.
export const SYNTHETIC_FACE = Object.freeze(Array.from({ length: 32 }, (_, i) => {
  const angle = -Math.PI / 2 + i * Math.PI * 2 / 32;
  return Object.freeze({
    x: Number((Math.cos(angle) * (0.47 + 0.035 * Math.sin(angle * 3))).toFixed(5)),
    y: Number((Math.sin(angle) * 0.64 + 0.025 * Math.cos(angle * 2)).toFixed(5)),
  });
}));

const cycle = (start, count) => Array.from({ length: count }, (_, i) => [start + i, start + (i + 1) % count]);
const VARIANTS = {
  orbit: {
    title: '双向偏心轨道', nodeCount: 16, motion: 'counter_orbit', minSurfaces: 2,
    requiredEdges: [...cycle(0, 8), ...cycle(8, 8), [0, 8]],
    requiredPorts: [0, 8],
    semantic: { kind: 'counter_orbit', groupSize: 8, centers: [[-0.38, 0], [0.38, 0]], radialRange: [0.12, 0.25], minAngularMotion: 0.0001 },
    requirement: '16 points: indices 0..7 orbit center (-0.38,0), indices 8..15 orbit center (0.38,0), radii between 0.12 and 0.25. With neutral signals, one group moves clockwise and the other counterclockwise; each group keeps its own center. Use continuous nonzero angular speeds, not one rigid rotating ring.',
  },
  traverse: {
    title: '方轨折返结构', nodeCount: 16, motion: 'square_traverse', minSurfaces: 1,
    requiredEdges: [...cycle(0, 16), [0, 8]],
    requiredPorts: [0, 8],
    semantic: { kind: 'square_traverse', halfSize: 0.62, perimeterTolerance: 0.008 },
    requirement: '16 points travel along a square perimeter centered at (0,0), half-width and half-height 0.62. With neutral signals EVERY point must satisfy max(abs(x),abs(y))=0.62 (tolerance 0.008). Distribute phases around the perimeter. Positions change with time. Do not substitute circular or elliptical motion. Dwell at corners is optional.',
  },
  face: {
    title: '合成面部稀疏膜网', nodeCount: 32, motion: 'face_pulse', minSurfaces: 1,
    requiredEdges: [...cycle(0, 32), [0, 16], [4, 20], [8, 24], [12, 28]],
    requiredPorts: [0, 8, 16, 24],
    semantic: { kind: 'face_fidelity', maxDisplacement: 0.08, inputSensitivityMin: 0.015 },
    requirement: '32 points correspond one-to-one to face[0..31]. Build a breathing membrane following this supplied outline. With neutral signals, each output point stays within Euclidean distance 0.08 of its corresponding input point. Actually read face: if the host shifts its input x values by 0.06, the output must respond to that shift. Do not hard-code or replace the supplied contour. No emotion or personality inference.',
  },
};

const CODE_SYSTEM = 'Write compact, complete, pure mathematical JavaScript. Return only executable source, no markdown or explanation. No import/export, I/O, DOM, timers, eval, external libraries, recursion or unbounded loops. Use Math, finite loops, arrays and plain objects. Never Math.random. Do not return a preset ID or just parameters: implement the requested geometry or motion algorithm.';
const PLAN_SYSTEM = 'Return only a valid JSON object matching the requested schema, without markdown or explanation. This is a bounded visual-plan task using synthetic geometric input. Do not infer personal attributes, emotions or identity.';

const INPUT_DESCRIPTION = `Host input face is the following fixed SYNTHETIC 32-point contour, not a real visitor: ${JSON.stringify(SYNTHETIC_FACE)}. time is seconds; seed is an unsigned 32-bit integer. signals has pullX/pullY in [-1,1], coupling in [0,1], phase in [-PI,PI]; omitted signals fields default to 0. Neutral signals means all four fields are 0.`;

const MOTION_COMMON = 'Positions must be finite and within [-1.25,1.25]. Use absolute time, never integrate or accumulate state. Same inputs must reproduce the same output, including when called after other times. Changing seed must change coordinates or motion phase; changing time must change positions; nonzero signals must change positions. Keep identities/order stable. Small bounded signal offsets are allowed; the special orbit/square/face spatial constraints are checked under neutral signals.';

const GEOMETRY_SCHEMA = `geometry() returns exactly {nodes,edges,surfaces,orbits,ports}, all arrays. Node={id,x,y,r,shape,tone,rings,rotation?}: id='n'+index, r in [.001,.25], shape='circle'|'square', tone INTEGER 0..3, rings INTEGER 1..4, optional rotation finite radians. Edge={a,b,kind:'rod'|'thread'} uses existing string node IDs with different endpoints. Surface={ids:[existing distinct string IDs],tone:integer0..3,alpha:number0..0.22}, at least3 IDs. Orbit={x,y,rx,ry,rotation?}, positive radii; empty orbits allowed. Ports are existing node ID strings, never objects. No extra fields. Limits:64 nodes,96 edges,12 surfaces,32 IDs per surface,24 orbits,8 ports. Nodes and ports retain stable ID sets.`;

const BUILD_API = `Use this host API: api.node(id,x,y,options={}) with options {r:.04,shape:'circle',tone:0,rings:1,rotation?}; omitted options use these defaults. api.edge(a,b,kind='rod'); api.surface(ids,tone,alpha); api.port(id); api.orbit(x,y,rx,ry,rotation=0). Call helpers to append geometry; return nothing. Host clears the collector each call and wraps your function in its own fixed class. Helpers do not repair invalid references or illegal values. IDs are strings. Do not create a class, canvas, renderer, or separate geometry object.`;

const graphRequirement = spec => `Use nodes n0..n${spec.nodeCount - 1} in index order. Include these undirected edges (index pairs shown; code must use 'n'+index): ${JSON.stringify(spec.requiredEdges)}. Additional valid edges are allowed. Provide at least ${spec.minSurfaces} distinct membranes, each using existing nodes, and these port IDs: ${JSON.stringify(spec.requiredPorts.map(i => `n${i}`))}.`;

const BUDGETS = { plan: 1024, motion: 1536, builder: 2048, class: 3072 };
const LEVEL_NAMES = { plan: '有界视觉方案 JSON', motion: '纯运动函数', builder: '固定类壳的构形函数', class: '完整独立作品类' };

function promptFor(task, spec) {
  const header = `${INPUT_DESCRIPTION}\nArt task: ${spec.requirement}\n`;
  if (task === 'plan') return `${header}Return one bounded visual plan with EXACT fields {family,nodeCount,motion,speed,amplitude,edges,surfaces,ports}. family='${spec.variant}', nodeCount=${spec.nodeCount}, motion='${spec.motion}'. speed is a finite number [.05,.5], amplitude [.01,.25]. edges is an array of integer index pairs, including ${JSON.stringify(spec.requiredEdges)}, no self-edge or duplicate undirected pair; max96. surfaces is an array of at least ${spec.minSurfaces} and at most12 distinct lists, each containing 3..32 unique integer node indices. ports=${JSON.stringify(spec.requiredPorts)}. All indices must be >=0 and <nodeCount. No code or extra fields in this JSON-only level.`;
  if (task === 'motion') return `${header}${MOTION_COMMON}\nReturn exactly function motion({time,seed,signals={},face}) { ... } producing an array of exactly ${spec.nodeCount} plain {x,y} objects in index order. No IDs, geometry metadata or extra fields. Implement the movement mathematics directly. Aim for 20-40 concise lines.`;
  if (task === 'builder') return `${header}${MOTION_COMMON}\n${graphRequirement(spec)}\n${GEOMETRY_SCHEMA}\n${BUILD_API}\nReturn exactly function build({time,seed,signals={},face},api) { ... }. Use loops and computed positions, not a fixed parameter preset. Aim for 35-60 concise lines.`;
  return `${header}${MOTION_COMMON}\n${graphRequirement(spec)}\n${GEOMETRY_SCHEMA}\nReturn exactly class GeneratedWork { constructor({seed=1,face,inherited=[]}={}) {...} update({time,dt=0,signals={}}) {...} geometry() {...} }. Constructor stores input and calls this.update({time:0,signals:{}}). Inherited may be ignored for this benchmark. Every update computes a complete fresh frame from absolute time. Save it as this.frame; geometry(){return this.frame}. Do not assign this.geometry or shadow methods. No exportState/importState required in this benchmark. Aim for 45-80 concise lines.`;
}

export const CASES = Object.freeze(['plan', 'motion', 'builder', 'class'].flatMap((task, index) =>
  Object.entries(VARIANTS).map(([variant, original]) => {
    const spec = { ...original, variant };
    return Object.freeze({
      id: `${task}-${variant}`,
      level: index + 1,
      task,
      variant,
      title: `${LEVEL_NAMES[task]} · ${spec.title}`,
      provenance: 'synthetic-observation',
      nodeCount: spec.nodeCount,
      minSurfaces: spec.minSurfaces,
      motion: spec.motion,
      requiredEdges: spec.requiredEdges,
      requiredPorts: spec.requiredPorts,
      semantic: spec.semantic,
      face: SYNTHETIC_FACE,
      systemPrompt: task === 'plan' ? PLAN_SYSTEM : CODE_SYSTEM,
      prompt: promptFor(task, spec),
      budget: { maxOutputTokens: BUDGETS[task], numCtx: 8192 },
    });
  }),
));

export const CASES_BY_ID = new Map(CASES.map(spec => [spec.id, spec]));
export function getCase(id) {
  const spec = CASES_BY_ID.get(id);
  if (!spec) throw new Error(`Unknown benchmark case: ${id}`);
  return spec;
}

/** Developer-authored evaluator controls. NEVER include these in model prompts. */
export function referenceSolution(id) {
  const spec = getCase(id);
  const membranes = spec.variant === 'orbit' ? [[0, 2, 4, 6], [8, 10, 12, 14]]
    : spec.variant === 'traverse' ? [[0, 4, 8, 12]] : [[0, 8, 16, 24]];
  if (spec.task === 'plan') return JSON.stringify({
    family: spec.variant, nodeCount: spec.nodeCount, motion: spec.motion,
    speed: 0.2, amplitude: spec.variant === 'face' ? 0.04 : 0.18,
    edges: spec.requiredEdges, surfaces: membranes, ports: spec.requiredPorts,
  });
  const bodies = {
    orbit: `for(let i=0;i<16;i++) {
      const group=i<8?0:1, direction=group===0?1:-1;
      const angle=(i%8)*Math.PI/4 + (seed%17)*0.013 + direction*time*(0.21+(seed%7)*0.009);
      const radius=0.17+(seed%5)*0.009;
      out.push({x:(group===0?-0.38:0.38)+Math.cos(angle)*radius+dx,
        y:Math.sin(angle)*radius+dy});
    }`,
    traverse: `for(let i=0;i<16;i++) {
      const turns=time*(0.09+(seed%5)*0.006)+i/16+(seed%11)*0.002;
      const travel=((turns%1)+1)%1*4, side=Math.floor(travel), u=travel-side;
      const h=0.62, corners=[[-h,-h],[h,-h],[h,h],[-h,h]];
      const a=corners[side], b=corners[(side+1)%4];
      out.push({x:a[0]+(b[0]-a[0])*u+dx,y:a[1]+(b[1]-a[1])*u+dy});
    }`,
    face: `for(let i=0;i<32;i++) {
      const angle=time*0.31+i*0.33+(seed%17)*0.017;
      out.push({x:face[i].x+Math.sin(angle)*0.025+dx,
        y:face[i].y+Math.cos(angle*0.91)*0.022+dy});
    }`,
  };
  const motion = `function motion({time,seed,signals={},face}) {
    const out=[], dx=(signals.pullX||0)*0.03+(signals.coupling||0)*Math.sin(signals.phase||0)*0.004;
    const dy=(signals.pullY||0)*0.03;
    ${bodies[spec.variant]}
    return out;
  }`;
  if (spec.task === 'motion') return motion;
  const edges = JSON.stringify(spec.requiredEdges);
  const surfaces = JSON.stringify(membranes);
  const ports = JSON.stringify(spec.requiredPorts);
  if (spec.task === 'builder') return `function build({time,seed,signals={},face},api) {
    const points=(${motion})({time,seed,signals,face});
    points.forEach((p,i)=>api.node('n'+i,p.x,p.y,{r:0.035,shape:'circle',tone:i%4,rings:2}));
    ${edges}.forEach(([a,b])=>api.edge('n'+a,'n'+b,'rod'));
    ${surfaces}.forEach((ids,i)=>api.surface(ids.map(n=>'n'+n),i%3+1,0.12));
    ${ports}.forEach(i=>api.port('n'+i));
  }`;
  return `class GeneratedWork {
    constructor({seed=1,face,inherited=[]}={}) {
      this.seed=seed;this.face=face;this.update({time:0,signals:{}});
    }
    update({time,dt=0,signals={}}) {
      const seed=this.seed,face=this.face;
      const points=(${motion})({time,seed,signals,face});
      this.frame={
        nodes:points.map((p,i)=>({id:'n'+i,x:p.x,y:p.y,r:0.035,shape:'circle',tone:i%4,rings:2})),
        edges:${edges}.map(([a,b])=>({a:'n'+a,b:'n'+b,kind:'rod'})),
        surfaces:${surfaces}.map((ids,i)=>({ids:ids.map(n=>'n'+n),tone:i%3+1,alpha:0.12})),
        orbits:[],ports:${ports}.map(i=>'n'+i)
      };
    }
    geometry(){return this.frame;}
  }`;
}
