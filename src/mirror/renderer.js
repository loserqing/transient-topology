import { packDepthMask } from './performance.js';
import { freezeRenderedFrame } from './snapshot.js';
import { summarizeSubjectMask, subjectFrameEligible } from './subject-frame.js';
import { mirrorFraming, steadyMirrorFraming, mirrorFaceVisible, mirrorReveal } from './math.js';
// Original WGSL implementation. No LightDemo source is bundled or copied.
const shader = /* wgsl */ `
struct Params {
  screen: vec2f, time: f32, reserved: f32,
  light: vec4f,
  presence: f32, aspect: f32, exposure: f32, pad: f32,
  light2: vec4f, light3: vec4f, light4: vec4f, light5: vec4f, light6: vec4f,
  radiiA: vec4f, radiiB: vec4f,
  view: vec4f,
  reveal: vec4f,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var fluid: texture_2d<f32>;
@group(0) @binding(3) var fluidSampler: sampler;

struct Vertex { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Vertex {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var v: Vertex;
  v.pos = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  v.uv = vec2f(xy.x, 1.0 - xy.y);
  return v;
}
fn readField(uv: vec2f) -> vec2f {
  let packed=textureSampleLevel(field,fluidSampler,uv,0.0);
  let depth=dot(packed.rg,vec2f(256.0/257.0,1.0/257.0));
  let border=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let inside=smoothstep(0.0,0.085,border);
  return vec2f(depth,packed.b*inside);
}
fn world(uv: vec2f, z: f32) -> vec3f { return vec3f((uv.x-0.5)*p.aspect, 0.5-uv.y, z*0.65); }
// social.html's indigo/cyan domain-warped field, computed in a smaller
// offscreen pass. The fine scan/grain is applied at display resolution.
fn hash(x: vec2f) -> f32 {
  var q=fract(vec3f(x.xyx)*0.13);q+=dot(q,q.yzx+3.33);
  return fract((q.x+q.y)*q.z);
}
fn fluidNoise(x: vec2f) -> f32 {
  let i=floor(x);let f=fract(x);let u=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2f(1.0,0.0)),u.x),
    mix(hash(i+vec2f(0.0,1.0)),hash(i+vec2f(1.0)),u.x),u.y);
}
fn fbm(x: vec2f) -> f32 {
  var q=x;var value=0.0;var amplitude=0.5;
  let rotation=mat2x2f(0.841901,0.539632,-0.539632,0.841901);
  for(var i=0;i<7;i++){value+=amplitude*fluidNoise(q);q=rotation*q*2.15+vec2f(100.0);amplitude*=0.48;}
  return value;
}
@fragment fn fluidMain(v: Vertex) -> @location(0) vec4f {
  let aspect=p.screen.x/p.screen.y;
  let point=(v.uv-0.5)*vec2f(aspect,1.0)*2.0;
  let t=p.time*0.04125;
  let q=vec2f(fbm(point),fbm(point+vec2f(1.0)));
  let r=vec2f(fbm(point+4.0*q+vec2f(1.7,9.2)+vec2f(t*0.7)),
    fbm(point+4.0*q+vec2f(8.3,2.8)+vec2f(t*0.6)));
  let f=fbm(point+4.0*r);
  var color=mix(vec3f(0.01,0.03,0.08),vec3f(0.04,0.10,0.28),clamp(length(q),0.0,1.0));
  color=mix(color,vec3f(0.0,0.75,0.90),clamp(f*f*1.5,0.0,1.0));
  let energy=f*f*f+0.6*f*f+0.45*f;
  return vec4f(color*energy,1.0);
}
// Preserve the reference's display-space palette through the relief's tone map.
fn sceneLinear(color: vec3f) -> vec3f {
  let gamma=pow(clamp(color,vec3f(0.0),vec3f(0.98)),vec3f(2.2));
  return gamma/(vec3f(1.0)-gamma);
}

fn display(color: vec3f) -> vec4f {
  let mapped=max(color,vec3f(0.0))/(vec3f(1.0)+max(color,vec3f(0.0)));
  return vec4f(pow(mapped,vec3f(1.0/2.2)),1.0);
}
fn lightAt(i: u32) -> vec4f {
  if(i==0u){return p.light;}if(i==1u){return p.light2;}if(i==2u){return p.light3;}
  if(i==3u){return p.light4;}if(i==4u){return p.light5;}return p.light6;
}
fn lightRadius(i: u32) -> f32 {
  if(i<4u){return p.radiiA[i];}return p.radiiB[i-4u];
}
fn lightGlow(uv: vec2f, surface: vec2f) -> vec3f {
  var glow=vec3f(0.0);
  for(var i=0u;i<6u;i++){
    let light=lightAt(i);let source=readField(light.xy);
    // The compact source uses its center depth; the wide halo is clipped per
    // pixel, so it can skim around a real silhouette while the core is behind.
    let sourceVisible=1.0-source.y*p.presence*(1.0-smoothstep(-0.015,0.025,light.z-source.x*0.65));
    let pixelVisible=1.0-surface.y*p.presence*(1.0-smoothstep(-0.015,0.025,light.z-surface.x*0.65));
    let distance=length((uv-light.xy)*vec2f(p.aspect,1.0));
    // Radius arrives per light: visible size can change without multiplying
    // relief illumination or adding another rendering pass.
    let radius=clamp(lightRadius(i),0.006,0.058);
    let radial=distance/radius;
    // The six roles share one neutral material: a compact white contact and
    // a quiet white halo. Depth, radius and role activity supply the hierarchy.
    // Keep the same three exponentials and the original occlusion calculation.
    let core=exp(-radial*radial*4.5);
    let halo=exp(-radial*1.2)*0.34+exp(-radial*0.32)*0.045;
    glow+=vec3f(core*7.0*sourceVisible+halo)*pixelVisible*clamp(light.w,0.0,1.3);
  }
  return glow;
}
fn backgroundAt(uv: vec2f) -> vec3f {
  let color=textureSampleLevel(fluid,fluidSampler,uv,0.0).rgb;
  // The reference combines fluid microstructure with an additive scan texture.
  // Stable fine grain restores detail lost by the deliberately small flow pass.
  let scan=sin(uv.y*p.screen.y*1.4)*0.015;
  let grain=(hash(floor(uv*p.screen))-0.5)*0.010;
  return sceneLinear(color-vec3f(scan+grain));
}
fn grainAt(uv: vec2f) -> f32 {
  let cells=uv*p.screen/2.8;
  let center=fract(cells)-0.5;
  let dotShape=1.0-smoothstep(0.16,0.52,length(center));
  // Spatially stable grit: no time-random noise or extra texture allocation.
  let grit=hash(floor(cells));
  return (0.48+dotShape*0.94)*(0.84+grit*0.28);
}
@fragment fn fs(v: Vertex) -> @location(0) vec4f {
  // One off-centre close crop applies before relief, lighting and occlusion.
  // Background remains screen-space; it can flow through the incomplete body.
  let uv = (v.uv-0.5)*p.view.xy+p.view.zw;
  let sample = readField(uv);
  let background=backgroundAt(v.uv);
  // Empty background skips normals and shadow tracing entirely.
  if(sample.y<0.01 || p.presence<0.001){
    return display(background+lightGlow(uv,sample));
  }
  let size = vec2f(textureDimensions(field));
  let step = vec2f(2.0)/size;
  let left = readField(uv-vec2f(step.x,0.0));
  let right = readField(uv+vec2f(step.x,0.0));
  let up = readField(uv-vec2f(0.0,step.y));
  let down = readField(uv+vec2f(0.0,step.y));
  // At cutout boundaries use the center height, avoiding a sharp black wall.
  let dx = (mix(sample.x,right.x,right.y)-mix(sample.x,left.x,left.y))*0.65/(2.0*step.x*p.aspect);
  let dy = (mix(sample.x,down.x,down.y)-mix(sample.x,up.x,up.y))*0.65/(2.0*step.y);
  let slope = vec2f(-dx,dy);
  let normal = normalize(vec3f(slope/(1.0+length(slope)*0.12),1.0));

  let position = world(uv,sample.x);
  let curvature = max((left.x+right.x+up.x+down.x)*0.25-sample.x,0.0);
  let ao = 1.0-clamp(curvature*14.0,0.0,0.5);
  let fresnel = pow(1.0-max(normal.z,0.0),3.0);
  let charcoal=vec3f(0.22,0.23,0.25);
  var body=charcoal*0.012*ao;
  for(var index=0u;index<6u;index++){
  let light=lightAt(index);
  let lightPosition = vec3f((light.x-0.5)*p.aspect,0.5-light.y,light.z);
  let delta = lightPosition-position;
  let distance = max(length(delta),0.001);
  let direction = delta/distance;
  let falloff = 1.0/(1.0+distance*distance*9.0);
  let diffuse = max(dot(normal,direction),0.0);
  let halfway = normalize(direction+vec3f(0.0,0.0,1.0));
  let soft = pow(max(dot(normal,halfway),0.0),9.0);
  var shadow = 1.0;
  // Approximate screen-space shadow. It cannot reconstruct hidden geometry.
  for (var i = 1; i <= 2; i++) {
    let t = f32(i)/3.0;
    let probeUv = mix(uv,light.xy,t);
    let probe = readField(probeUv);
    let rayZ = mix(position.z,lightPosition.z,t);
    let blocked = smoothstep(0.012,0.06,probe.x*0.65-rayZ)*probe.y;
    shadow = min(shadow,1.0-blocked*0.64);
  }
  body += (charcoal*diffuse*0.88+vec3f(0.42,0.43,0.45)*soft*0.13)*falloff*shadow*light.w;
  }
  body += charcoal*fresnel*0.008*ao;
  body *= p.exposure*mix(1.0,grainAt(v.uv),0.65);
  // A head-relative plane can hide either side, the upper or lower surface.
  // Its direction holds before a slow transition; no pixel or frame jitter.
  // The original depth still occludes the lights on the incomplete side.
  let plane = dot((v.uv-p.radiiB.zw)*vec2f(p.screen.x/p.screen.y,1.0),p.reveal.xy);
  let side = smoothstep(p.reveal.z-0.14,p.reveal.z+0.14,plane);
  let reveal = 0.38+0.62*side;
  body *= 0.60+0.40*side;
  let color = mix(background,body,smoothstep(0.12,0.9,sample.y)*p.presence*reveal);
  return display(color+lightGlow(uv,sample));
}
`;

export class MirrorRenderer {
  async init(canvas) {
    this.canvas = canvas;
    this.revealSeed = Math.floor(Math.random()*1048576);
    this.performance={maxPixels:960*540,fluidWidth:512,fluidHeight:288,fluidFps:12};
    this.queueLatencyMs=0;this.queueCompleted=0;this.latencyGeneration=0;
    if (!navigator.gpu) throw Error('此浏览器不支持 WebGPU，请使用支持 WebGPU 的 Chrome。');
    const adapter = await navigator.gpu.requestAdapter();
    if(this.disposed)throw Error('观察渲染初始化已取消');
    if (!adapter) throw Error('未找到可用的 WebGPU 设备。');
    this.adapterInfo=adapter.info?{vendor:adapter.info.vendor,architecture:adapter.info.architecture,description:adapter.info.description,isFallbackAdapter:adapter.info.isFallbackAdapter}:null;
    const device=await adapter.requestDevice();
    if(this.disposed){device.destroy();throw Error('观察渲染初始化已取消');}
    this.device=device;
    this.errors = [];
    this.device.addEventListener('uncapturederror', event => { this.errors.push(event.error.message);this.errors=this.errors.slice(-4); if(!this.disposed)this.onError?.(event.error.message); });
    this.device.lost.then(info => !this.disposed && this.onError?.(`GPU 设备丢失：${info.message}`));
    this.context = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const module = this.device.createShaderModule({ code: shader });
    const compilation = await module.getCompilationInfo();
    if(this.disposed)throw Error('观察渲染初始化已取消');
    const errors = compilation.messages.filter(m => m.type === 'error');
    if (errors.length) throw Error(errors.map(e => e.message).join('\n'));
    const layout = this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] });
    this.pipeline = await this.device.createRenderPipelineAsync({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' } });
    if(this.disposed)throw Error('观察渲染初始化已取消');
    this.uniform = this.device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.fluidTexture=this.device.createTexture({size:[512,288],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    this.fluidSampler=this.device.createSampler({magFilter:'linear',minFilter:'linear'});
    this.fluidPipeline=await this.device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fluidMain',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}});
    if(this.disposed)throw Error('观察渲染初始化已取消');
    this.fluidGroup=this.device.createBindGroup({layout:this.fluidPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.uniform}}]});
    this.lastFluidTime=-Infinity;
    this.uniformData = new Float32Array(48);
    this.inFlight = 0;
    this.layout = layout;
  }
  dispose() {
    if(this.disposed)return;
    this.disposed=true;this.cancelSnapshot('观察画面已关闭');this.texture?.destroy();this.fluidTexture?.destroy();this.uniform?.destroy();this.device?.destroy();
  }
  resetLatency(){this.latencyGeneration=(this.latencyGeneration||0)+1;this.queueLatencyMs=0;this.stallSince=null;}
  queueStalled(now,maxWaitMs=15000){
    if(this.inFlight<2){this.stallSince=null;return false;}
    if(this.stallSince==null)this.stallSince=now;
    return now-this.stallSince>=maxWaitMs;
  }
  watchSubmission(completion,submittedAt){
    const generation=this.latencyGeneration;this.inFlight++;
    return completion.then(()=>{
      this.inFlight--;this.queueCompleted++;this.stallSince=null;
      if(generation!==this.latencyGeneration||this.disposed)return;
      const elapsed=performance.now()-submittedAt;
      this.queueLatencyMs=this.queueLatencyMs?this.queueLatencyMs*.85+elapsed*.15:elapsed;
    },()=>{this.inFlight--;this.stallSince=null;});
  }
  canCaptureSubject(options){
    const eligible=!!this.lastSubjectFrame && subjectFrameEligible(this.lastSubjectFrame.field,{...options,presence:this.lastSubjectFrame.presence});
    return eligible && (!this.lastSubjectFrame.view || mirrorFaceVisible(this.lastSubjectFrame.view,options?.faceBox));
  }
  invalidateSubject(){this.subject=null;this.lastSubjectFrame=null;this.headHint=null;this.steadyView=null;}
  captureNextFrame(options={}){
    if(!this.group||this.disposed)return Promise.reject(new Error('观察画面尚未就绪'));
    if(this.pendingSnapshot)return Promise.reject(new Error('观察画面正在截取'));
    return new Promise((resolve,reject)=>{
      const request={resolve,reject,capturing:false,options};this.pendingSnapshot=request;
      request.timer=setTimeout(()=>{if(this.pendingSnapshot===request)this.cancelSnapshot('人物画面尚未就绪，本次暂不提交');},1200);
    });
  }
  cancelSnapshot(message){
    if(!this.pendingSnapshot)return;
    const request=this.pendingSnapshot;this.pendingSnapshot=null;clearTimeout(request.timer);request.reject(new Error(message));
  }
  snapshotSubmittedFrame(renderedAt){
    const request=this.pendingSnapshot;if(!request||request.capturing||!this.canCaptureSubject({...request.options,now:renderedAt}))return;
    request.capturing=true;
    const subject=this.lastSubjectFrame;
    freezeRenderedFrame(this.canvas).then(frame=>{
      if(this.pendingSnapshot!==request)return;clearTimeout(request.timer);this.pendingSnapshot=null;
      request.resolve({...frame,renderedAt,subjectCapturedAt:subject.field.capturedAt,subjectCoverage:subject.field.coverage,subjectSource:subject.field.source});
    },error=>{if(this.pendingSnapshot===request)this.cancelSnapshot(error.message);});
  }
  setPerformance(profile){
    const resized=profile.fluidWidth!==this.performance.fluidWidth||profile.fluidHeight!==this.performance.fluidHeight;
    this.performance={...profile};
    if(!resized)return;
    const previous=this.fluidTexture;
    this.fluidTexture=this.device.createTexture({size:[profile.fluidWidth,profile.fluidHeight],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    this.lastFluidTime=-Infinity;if(this.texture)this.bindField();previous.destroy();
  }
  bindField(){
    this.group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: this.texture.createView() },
      { binding: 2, resource: this.fluidTexture.createView() }, { binding: 3, resource: this.fluidSampler },
    ] });
  }
  setField({ depth, mask, width, height, source=null, capturedAt=0 }) {
    if (!this.texture || this.width !== width || this.height !== height) {
      this.texture?.destroy(); this.width = width; this.height = height;
      this.texture = this.device.createTexture({ size: [width,height], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.bindField();
    }
    this.packed=packDepthMask(depth,mask,this.packed);
    this.depth = depth;
    // Keep metadata immutable while the next depth result reuses its CPU arrays.
    this.subject={...summarizeSubjectMask(mask.slice(),width,height),source,capturedAt};
    this.device.queue.writeTexture({ texture: this.texture }, this.packed, { bytesPerRow: width*4 }, [width,height]);
  }
  heightAt(x,y) { return (this.depth?.[Math.min(this.height-1,Math.max(0,Math.floor(y*this.height)))*this.width+
    Math.min(this.width-1,Math.max(0,Math.floor(x*this.width)))] || 0)*0.65; }
  render(lights,time,{ presence=1, faceBox=null }={}) {
    if (!this.group || this.inFlight>=2) return false;
    // Fixed pixel budget also applies on Retina / 4K / full-screen displays.
    const area=Math.max(1,this.canvas.clientWidth*this.canvas.clientHeight);
    const dpr = Math.min(devicePixelRatio,1,Math.sqrt(this.performance.maxPixels/area));
    const width = Math.max(1,Math.round(this.canvas.clientWidth*dpr));
    const height = Math.max(1,Math.round(this.canvas.clientHeight*dpr));
    if (this.canvas.width!==width || this.canvas.height!==height) { this.canvas.width=width; this.canvas.height=height; }
    const [a,b,c,d,e,f]=lights;
    if(presence<.03){this.headHint=null;this.steadyView=null;}
    if(faceBox)this.headHint=faceBox;
    const reveal=mirrorReveal(time,this.revealSeed);
    // A missing landmark sample must not switch the camera to a different
    // anatomical anchor. The matte still drives occlusion and the light paths.
    const target=mirrorFraming(width/height,this.width/this.height,null,this.headHint,true);
    const view=steadyMirrorFraming(this.steadyView,target,time-(this.viewTime??time));
    this.steadyView=view;this.viewTime=time;
    this.uniformData.set([width,height,time,0,a.x,a.y,a.z,a.strength??1.5,presence,this.width/this.height,1.25,0,
      b.x,b.y,b.z,b.strength??.55,c.x,c.y,c.z,c.strength??.55,
      d.x,d.y,d.z,d.strength??.55,e.x,e.y,e.z,e.strength??.55,f.x,f.y,f.z,f.strength??.55,
      a.radius??.018,b.radius??.018,c.radius??.018,d.radius??.018,
      e.radius??.018,f.radius??.018,view.focusX,view.focusY,view.scaleX,view.scaleY,view.x,view.y,
      reveal.nx,reveal.ny,reveal.cut,0]);
    this.device.queue.writeBuffer(this.uniform,0,this.uniformData);
    const encoder=this.device.createCommandEncoder();
    if(time-this.lastFluidTime>=1/this.performance.fluidFps || time<this.lastFluidTime){
      const flowPass=encoder.beginRenderPass({colorAttachments:[{view:this.fluidTexture.createView(),loadOp:'clear',storeOp:'store'}]});
      flowPass.setPipeline(this.fluidPipeline);flowPass.setBindGroup(0,this.fluidGroup);flowPass.draw(3);flowPass.end();
      this.lastFluidTime=time;
    }
    const texture=this.context.getCurrentTexture();
    const pass=encoder.beginRenderPass({ colorAttachments:[{ view:texture.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1} }] });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0,this.group); pass.draw(3); pass.end();
    const submittedAt=performance.now();this.device.queue.submit([encoder.finish()]);
    this.watchSubmission(this.device.queue.onSubmittedWorkDone(),submittedAt);
    const renderedAt=Date.now();
    this.lastSubjectFrame={field:this.subject,presence,renderedAt,view};
    this.subjectAgeMs=this.subject?.capturedAt?renderedAt-this.subject.capturedAt:null;
    this.snapshotSubmittedFrame(renderedAt);
    this.frames=(this.frames||0)+1;
    return true;
  }
}
