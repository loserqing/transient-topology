import p5 from 'p5';
import { nextFrameSlot } from './frame-cadence.js';
import { ART_BACKGROUND, STRUCTURE_COLOR, paletteFor, fiberCount, routePoint, drawGeometry } from './drawing.js';
import { composeLayout } from './composition.js';
import { identityFor } from '../shared/identity.js';
import { drawIdentityMark } from './identity-mark.js';
import { PERMIT_RUN_SECONDS } from './permission-flow.js';
import { createFrameProjection } from './geometry-transforms.js';
import { arrivalFocus, scoreLight } from './light-score.js';
import { createLightPainter } from './light-painter.js';
import { assemblyRoute, mechanismClock } from './assembly-route.js';
import { assemblyRole } from './assembly-layout.js';
import { captureMotionFrame, MOTION_LIMITS } from './audio/rendered-motion.js';
import { materialFor } from './render-material.js';
import { presentationAt } from './presentation-score.js';
import { segmentInViewport } from './field-composition.js';
import { drawScreenCut } from './screen-cut.js';

const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const smooth = (n) => { const t = clamp(n); return t * t * (3 - 2 * t); };

function drawRelations(ctx, state, layout, projection, painter, lighting, width, height, arrival) {
  const exposure = state.exposure;
  let plate = null;
  const pulses = new Map(), releases = new Map(), permits = new Map();
  for (const [source, target] of [[state.world.permitPulses, pulses], [lighting?.releases || [], releases]]) {
    for (const pulse of source) {
      if (!target.has(pulse.edgeId)) target.set(pulse.edgeId, []);
      target.get(pulse.edgeId).push(pulse);
    }
  }
  function connectedPort(frame, item, connectionId, boundPort) {
    // Keep the admitted node; a moving nearest-point search would jump rods.
    const dissolve = item.phase === 'dissolving' ? clamp((state.world.time - item.phaseAt) / 6) : 0;
    return projection.port(frame, item, connectionId, boundPort, dissolve);
  }
  for (const connection of state.world.connections) {
    const isLink = exposure?.linkId === connection.id;
    const neighborGain = arrival && arrival.id !== connection.a && arrival.id !== connection.b
      ? Math.min(arrival.gains.get(connection.a) ?? 1, arrival.gains.get(connection.b) ?? 1) : 1;
    const gainScale = !exposure ? neighborGain : isLink ? exposure.linkGain
      : exposure.heldEdges.has(connection.id) ? exposure.heldGain : exposure.otherEdgeGain;
    const strength = connection.strength * gainScale;
    if (strength <= .005) continue;
    const a = state.world.get(connection.a), b = state.world.get(connection.b);
    const fa = state.frames.get(a?.id), fb = state.frames.get(b?.id);
    if (!a || !b || !fa || !fb) continue;
    const ap = connectedPort(fa,a,connection.id,connection.aPort), bp = connectedPort(fb,b,connection.id,connection.bPort);
    const material=materialFor(state,a.id,b.id),mono=material==='mono';
    const colors=paletteFor(a.seed,material);
    ctx.save();ctx.lineJoin='miter';ctx.lineCap='butt';
    const spine=state.spineEdges?.has(connection.id);
    const shaftY=layout.cy+(a.y+b.y)*.5*layout.unit;
    // An opted-in shared shaft is still one actual bound relation. The same
    // route carries its permit; no extra decorative connection is invented.
    const route = spine?[ap,{x:ap.x,y:shaftY},{x:bp.x,y:shaftY},bp]:assemblyRoute(ap,bp,layout.mounts?.get(a.id)||a,layout.mounts?.get(b.id)||b);
    const bridge = connection.mode === 'bridge';
    const conductorWidth=(spine?3.1:bridge?2.15:1.45) + (isLink ? exposure.focus * exposure.closing * 1.4 : 0);
    if (isLink && strength >= .35 && state.world.time >= exposure.cueAt && state.world.time - exposure.cueAt <= .22
      && route.some((point, i) => i > 0 && segmentInViewport(route[i - 1], point, width, height))) {
      plate = { id: exposure.id, at: exposure.cueAt };
    }
    // A legible solid spine replaces three competing parallel wires. Its
    // hierarchy reflects the admitted relation; the moving light is a permit.
    ctx.beginPath();ctx.moveTo(ap.x,ap.y);
    for(const point of route.slice(1))ctx.lineTo(point.x,point.y);
    ctx.globalAlpha=strength*.17;
    ctx.strokeStyle=mono?'#a0a0a0':STRUCTURE_COLOR;ctx.lineWidth=spine?7:bridge?4.5:3.2;ctx.stroke();
    ctx.globalAlpha=clamp(strength*(spine?1.5:bridge?.90:.72));
    ctx.strokeStyle=mono?(bridge||spine||isLink?'#ffffff':'#c4c4c4'):bridge||spine?'#dad7c9':STRUCTURE_COLOR;ctx.lineWidth=conductorWidth;ctx.stroke();
    // The packet reaches the exact bound receiving node before that machine's
    // host clock advances. There is no independent animation suggesting a
    // causal connection that the mechanical runtime does not actually use.
    for (const pulse of pulses.get(connection.id) || []) {
      const progress = pulse.from === connection.a ? pulse.progress : 1 - pulse.progress;
      const point = routePoint(route, progress);
      // Keep the complete admitted conductor faintly energized while its
      // receiver advances. This uses the same permit, not another motion clock.
      ctx.globalAlpha = strength * (pulse.received ? .42 : .26);
      ctx.strokeStyle = colors[3]; ctx.lineWidth = conductorWidth;
      ctx.beginPath();ctx.moveTo(ap.x,ap.y);
      for(const node of route.slice(1))ctx.lineTo(node.x,node.y);
      ctx.stroke();
      if (painter) {
        const gain = Math.min(1, .35 + (lighting.items.get(pulse.to)?.gain || 0));
        if (!pulse.received) {
          painter.trace(ctx, route, progress - (pulse.from === connection.a ? .22 : 0),
            progress + (pulse.from === connection.a ? 0 : .22), gain * gainScale, colors[3]);
        }
        painter.glow(ctx, point, pulse.received ? 42 : 34, gain * gainScale * (pulse.received ? .9 : 1.25), colors[3],
          `permit:${pulse.edgeId}:${pulse.from}:${pulse.to}:${pulse.receivedAt}`);
      }
      ctx.globalAlpha = gainScale * (pulse.received ? .75 : 1); ctx.fillStyle = colors[3];
      if (!pulse.received) {
        ctx.fillRect(point.x - 3.5, point.y - 3.5, 7, 7);
        ctx.fillStyle = mono ? '#ffffff' : '#fff9e8'; ctx.fillRect(point.x - 1.7, point.y - 1.7, 3.4, 3.4);
      }
      else if (state.framing === 'field') {
        const extent = 4 + 5 * clamp((state.world.time - pulse.receivedAt) / PERMIT_RUN_SECONDS);
        ctx.strokeStyle = colors[3]; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.moveTo(point.x - extent, point.y); ctx.lineTo(point.x + extent, point.y);
        ctx.moveTo(point.x, point.y - extent); ctx.lineTo(point.x, point.y + extent); ctx.stroke();
      } else {
        const radius = 4 + 5 * clamp((state.world.time - pulse.receivedAt) / PERMIT_RUN_SECONDS);
        ctx.strokeStyle = colors[3]; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(point.x, point.y, radius, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // A retiring work returns its visible light along surviving, bound links.
    // This is a separate exit cue; only permitPulses govern mechanical motion.
    for (const pulse of releases.get(connection.id) || []) {
      const progress = pulse.from === connection.a ? pulse.progress : 1 - pulse.progress;
      const point = routePoint(route, progress);
      if (!pulse.received) painter.trace(ctx, route, progress - (pulse.from === connection.a ? .12 : 0),
        progress + (pulse.from === connection.a ? 0 : .12), pulse.strength * lighting.allocation * gainScale, colors[0]);
      painter.glow(ctx, point, 38, pulse.strength * lighting.allocation * gainScale, colors[0], `release:${pulse.edgeId}:${pulse.from}`);
    }
    for (const [point, item] of [[ap, a], [bp, b]]) {
      let permit = lighting?.items.get(item.id) || permits.get(item.id);
      if (!permit) { permit = state.world.permitState(item.id); permits.set(item.id, permit); }
      ctx.globalAlpha = strength * .85;
      ctx.fillStyle = colors[0]; ctx.strokeStyle = colors[0]; ctx.lineWidth = .9;
      if (permit.connected && !permit.running) ctx.strokeRect(point.x - 3, point.y - 3, 6, 6);
      else { ctx.beginPath(); ctx.arc(point.x, point.y, 2.5, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore();
  }
  return plate;
}

function drawArrival(ctx, item, frame, project, time, width, height, visualStyle) {
  const age = time - item.bornAt;
  if (item.kind !== 'generated' || !frame || age >= 8 || item.phase === 'dissolving') return;
  const alpha = smooth(age / .4) * (1 - smooth((age - 5) / 3));
  const points = frame.nodes.map(project);
  const left = Math.max(12, Math.min(...points.map(point => point.x)) - 16);
  const right = Math.min(width - 12, Math.max(...points.map(point => point.x)) + 16);
  const top = Math.max(12, Math.min(...points.map(point => point.y)) - 16);
  const bottom = Math.min(height - 12, Math.max(...points.map(point => point.y)) + 16);
  const id = item.jobId || item.artifactId || item.id;
  const color = visualStyle === 'mono' ? '#ffffff' : identityFor(id).color;
  ctx.save(); ctx.globalAlpha = alpha * .68; ctx.strokeStyle = color; ctx.lineWidth = 1;
  for (const [x, y, dx, dy] of [[left, top, 1, 1], [right, top, -1, 1], [left, bottom, 1, -1], [right, bottom, -1, -1]]) {
    ctx.beginPath(); ctx.moveTo(x + dx * 13, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * 13); ctx.stroke();
  }
  ctx.restore();
  drawIdentityMark(ctx, { id, face: item.face, x: clamp(right - 55, 28, width - 85),
    y: clamp(bottom + 24, 28, height - 24), size: 28, alpha, color });
}

function drawWaitingField(ctx, width, height, time, observe, visualStyle) {
  // This is an empty-room indicator, separate from World and its audience works.
  const cx = width / 2, cy = height * .66, span = Math.min(width * .25, 260);
  const head=((Math.floor(time*.8)%9)+9)%9;
  const colors = paletteFor(0, visualStyle);
  ctx.save(); ctx.strokeStyle = colors[0]; ctx.lineWidth = .7;
  ctx.globalAlpha = .15;
  ctx.beginPath(); ctx.moveTo(cx-span,cy);ctx.lineTo(cx+span,cy);ctx.stroke();
  for(let slot=0;slot<9;slot++){
    const x=cx-span+slot*span/4;
    ctx.globalAlpha=slot===head?.52:.1;
    ctx.strokeStyle=slot===head?colors[1]:colors[0];
    ctx.strokeRect(x-3,cy-3,6,6);
    ctx.beginPath();ctx.moveTo(x,cy+16);ctx.lineTo(x,cy+20);ctx.stroke();
  }
  ctx.restore();
  observe?.({ id: 'waiting-index', x: cx - span + head * span / 4, y: cy, radius: 3, gain: .52 });
}

export function createCanvases({ host, previewHost, read, tick, onSelect, onDrawn, onReady, onError, exhibition = false, frameRate = 40, maxPixels = 4_000_000, manual = false, observeMotion = false }) {
  let manualDt = 0, frameSlot = null, lastDraw = null;
  const paced = exhibition && !manual;
  let layout = {}, cameraState, main, preview, mainObserver, previewObserver, mainCanvas, contextLost;
  let disposed = false, disposal = null;
  let lightPainter;
  const frameLights = [];
  const observeGlow = observeMotion ? light => { if (frameLights.length < MOTION_LIMITS.lights) frameLights.push(light); } : undefined;
  const instanceCleanup = new Map();
  function createSketch(sketch, element) {
    // p5 2.3.3 appends an instance-capturing focus/blur cleanup to its static
    // hooks. Own those constructor hooks locally so removed canvases can be
    // collected and removing one sketch cannot remove another's listeners.
    const shared = p5.lifecycleHooks?.remove;
    const before = new Set(shared || []);
    const instance = new p5(sketch, element);
    const owned = (shared || []).filter(hook => !before.has(hook));
    for (const hook of owned) shared.splice(shared.indexOf(hook), 1);
    instanceCleanup.set(instance, owned);
    return instance;
  }
  let measuredFps = 0, measurementAt = performance.now(), measuredFrames = 0, canvasPixels = 0, drawCpuMs = 0;
  main = createSketch((p) => {
    p.setup = () => {
      if (disposed) { p.noLoop(); return; }
      try {
      const density = () => Math.min(window.devicePixelRatio || 1, 2,
        Math.sqrt(maxPixels / (Math.max(1, host.clientWidth) * Math.max(1, host.clientHeight))));
      p.pixelDensity(density());
      p.createCanvas(Math.max(1,host.clientWidth), Math.max(1,host.clientHeight));
      mainCanvas = p.canvas;
      contextLost = () => { if (disposed) return; p.noLoop(); onError?.(new Error('画布上下文已中断，正在恢复绘制')); };
      mainCanvas.addEventListener('contextlost', contextLost);
      p.frameRate(paced ? 240 : frameRate);
      mainObserver = new ResizeObserver(() => {
        if (disposed) return;
        p.pixelDensity(density()); p.resizeCanvas(Math.max(1,host.clientWidth), Math.max(1,host.clientHeight));
        canvasPixels = p.canvas.width * p.canvas.height;
      });
      mainObserver.observe(host);
      if (manual) p.noLoop();
      if (!disposed) onReady?.();
      } catch (error) { p.noLoop(); if (!disposed) onError?.(error); }
    };
    p.draw = () => {
      if (disposed) { p.noLoop(); return; }
      try {
      const now = performance.now();
      if (paced) {
        const slot = nextFrameSlot(frameSlot, now, frameRate);
        if (slot === null) return;
        frameSlot = slot;
      }
      measuredFrames++;
      if (now - measurementAt >= 1000) {
        measuredFps = Math.round(measuredFrames * 10000 / (now - measurementAt)) / 10;
        measuredFrames = 0; measurementAt = now;
      }
      const elapsed = paced && lastDraw !== null ? now - lastDraw : p.deltaTime;
      lastDraw = now;
      const delta = manual ? manualDt : Math.min(elapsed / 1000, 0.1);
      tick(delta);
      const state = read(), ctx = p.drawingContext, active = state.world.active;
      if (observeMotion) frameLights.length = 0;
      // The C material demo supplies an occasional pure colour field. The
      // exhibition remains black unless a caller explicitly opts in.
      const background = typeof state.background === 'string' ? state.background : ART_BACKGROUND;
      p.background(background);
      layout = composeLayout({world:state.world, frames:state.frames, width:p.width, height:p.height,
        previousState:cameraState, dt:state.paused?0:delta, framing:state.framing});
      cameraState=layout.state;
      const projection = createFrameProjection(layout);
      if ((exhibition || state.exhibition) && !active.length) {
        drawWaitingField(ctx, p.width, p.height, state.ambientMotion === false ? 0 : p.millis() / 1000, observeGlow, state.visualStyle);
      }
      if (state.solo) {
        if (state.preview) drawGeometry(ctx,state.preview,{x:p.width/2,y:p.height/2,size:Math.min(p.width,p.height)*.38,time:state.previewTime??state.world.time,seed:state.selectedSeed||0,fibers:8,visualStyle:state.visualStyle,background});
        return;
      }
      ctx.save();
      for (const fragment of state.world.fragments) {
        ctx.globalAlpha = 0.12; ctx.strokeStyle = paletteFor(0,materialFor(state,fragment.sourceId))[fragment.tone || 0]; ctx.lineWidth = 0.6;
        const x = layout.cx + fragment.x * layout.unit, y = layout.cy + fragment.y * layout.unit;
        ctx.beginPath(); ctx.arc(x,y,1.8,0,Math.PI*2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x-4,y+5);ctx.lineTo(x+1,y+5);ctx.stroke();
      }
      ctx.restore();
      const lighting = (exhibition || state.exhibition) ? scoreLight(state.world) : null;
      if (lighting && !lightPainter) lightPainter = createLightPainter({ onGlow: observeGlow });
      const arrival = lighting && state.framing === 'field' && !state.exposure && !state.reducedMotion
        ? arrivalFocus(active, state.world.time, state.frames, layout.mounts) : null;
      const plate = drawRelations(ctx,state,layout,projection,lighting ? lightPainter : null,lighting,p.width,p.height,arrival);
      const drawn = [];
      const field = state.framing === 'field';
      const edgeCount=active.reduce((sum,item)=>sum+(state.frames.get(item.id)?.edges.length||0),0);
      const fibers=Math.min(fiberCount(active.length),Math.max(1,Math.floor(2800/Math.max(1,edgeCount))));
      for (const item of active) {
        const project = projection.forItem(item);
        const frame = state.frames.get(item.id);
        const material = materialFor(state,item.id);
        const birth = item.phase === 'birth' ? smooth((state.world.time - item.phaseAt) / 2.5) : 1;
        const dissolve = item.phase === 'dissolving' ? clamp((state.world.time - item.phaseAt) / 6) : 0;
        const center = project({x:0,y:0});
        const baseLight = lighting?.items.get(item.id);
        const exposureGain = state.exposure && !state.exposure.heldItems.has(item.id)
          ? state.exposure.itemGain : arrival?.gains.get(item.id) ?? 1;
        const focus = arrival?.id === item.id ? arrival.strength : 0;
        const light = baseLight && exposureGain > .12
          ? exposureGain === 1 ? baseLight : { ...baseLight, gain: baseLight.gain * exposureGain }
          : null;
        const mount = layout.mounts?.get(item.id) || item;
        const size = layout.unit*mount.scale*(.85+.15*birth);
        const role = assemblyRole(item);
        const emphasis = role === 'anchor' ? 1.4 : role === 'bridge' ? 1.08 : field ? .78 : .94;
        drawGeometry(ctx,frame,{...center,size,rotation:item.rotation,
          opacity:exposureGain*birth*(1-dissolve*.92)*(light ? .84+.12*clamp(light.gain) : 1),dissolve,
          time:light?.motionTime ?? mechanismClock(state.world,item),seed:item.seed,fibers,visualStyle:material,background,
          appearance:{role:role==='anchor'?'anchor':role==='bridge'?'support':'detail', etching: field,
            emphasis:emphasis + (1.45 - emphasis) * focus}});
        if (light) {
          const litItem = { ...item, scale: item.scale * (.85 + .15 * birth) };
          // Optical mounts are applied by the projector; include the birth
          // scale exactly once for the light as well as its actual endpoint.
          lightPainter.mechanism(ctx,frame,item,light,{size,visualStyle:material,
            transform: field ? point => project({x:point.x*(.85+.15*birth),y:point.y*(.85+.15*birth)})
              : projection.forItem(litItem)});
        }
        if (!field) drawArrival(ctx,item,frame,project,state.world.time,p.width,p.height,material);
        const projected = field&&frame ? new Map(frame.nodes.map(node=>[node.id,project(
          {x:node.x*(.85+.15*birth),y:node.y*(.85+.15*birth)})])) : null;
        const visible = !field || projected&&([...projected.values()].some(point=>
          point.x>=0&&point.x<=p.width&&point.y>=0&&point.y<=p.height)
          ||frame.edges.some(edge=>projected.has(edge.a)&&projected.has(edge.b)
            &&segmentInViewport(projected.get(edge.a),projected.get(edge.b),p.width,p.height)));
        if (frame && visible && exposureGain >= .12 && birth * (1 - dissolve * .92) > .02) drawn.push(item.id);
        if (!exhibition && !state.exhibition && frame) {
          ctx.save();ctx.globalAlpha = .56 * birth * (1-dissolve);ctx.fillStyle = material === 'mono' ? (item.id === state.selected ? '#ffffff' : '#a0a0a0') : item.id === state.selected ? '#f6bc54' : '#98a8b2';
          ctx.font = '9px "SFMono-Regular", monospace'; ctx.textAlign='center';
          ctx.fillText(item.id.toUpperCase(),center.x,center.y+item.scale*layout.unit*1.06+12);
          if (item.id === state.selected) { ctx.beginPath();ctx.arc(center.x-21,center.y+item.scale*layout.unit*1.06+9,1.5,0,Math.PI*2);ctx.fill(); }
          ctx.restore();
        }
      }
      const inverted = drawScreenCut(ctx, { inverted: state.inverted, width: p.width, height: p.height, drawnCount: drawn.length });
      const visual = observeMotion ? captureMotionFrame({ world: state.world, frames: state.frames,
        ids: drawn, layout, width: p.width, height: p.height, lights: frameLights,
        waiting: !active.length }) : undefined;
      if (visual && plate && drawn.length) visual.plate = plate;
      if (visual && field && active.length) visual.presentation = presentationAt(state.world.time);
      if (visual && state.fault && (inverted || state.fault.phase === 'pigment' && drawn.some(id => state.pigmentIds?.has(id)))) {
        visual.fault = state.fault;
      }
      onDrawn?.(drawn, visual);
      drawCpuMs = drawCpuMs * .9 + (performance.now() - now) * .1;
      } catch (error) { p.noLoop(); if (!disposed) onError?.(error); }
    };
    p.mousePressed = () => {
      if (disposed) return;
      const state = read(); if (exhibition || state.exhibition || !onSelect || state.solo || p.mouseX < 0 || p.mouseY < 0 || p.mouseX > p.width || p.mouseY > p.height) return;
      const candidates = state.world.active.map(item => ({item,distance:Math.hypot(p.mouseX-(layout.cx+item.x*layout.unit),p.mouseY-(layout.cy+item.y*layout.unit))}));
      candidates.sort((a,b) => a.distance-b.distance);
      if (candidates[0] && candidates[0].distance < candidates[0].item.scale*layout.unit*1.15) onSelect(candidates[0].item.id);
    };
  },host);
  if (previewHost) preview = createSketch((p) => {
    p.setup = () => {
      if (disposed) { p.noLoop(); return; }
      p.createCanvas(Math.max(1,previewHost.clientWidth),Math.max(1,previewHost.clientHeight));
      p.pixelDensity(Math.min(window.devicePixelRatio || 1,2));p.frameRate(30);
      previewObserver = new ResizeObserver(() => { if (!disposed) p.resizeCanvas(Math.max(1,previewHost.clientWidth),Math.max(1,previewHost.clientHeight)); });
      previewObserver.observe(previewHost);
    };
    p.draw = () => {
      if (disposed) { p.noLoop(); return; }
      const state = read(), background = typeof state.background === 'string' ? state.background : ART_BACKGROUND;
      p.background(background);
      if (state.preview) drawGeometry(p.drawingContext,state.preview,{x:p.width/2,y:p.height/2,size:Math.min(p.width,p.height)*.38,time:state.previewTime??state.world.time,seed:state.selectedSeed||0,fibers:8,visualStyle:state.visualStyle,background});
    };
  },previewHost);
  return {
    // Deterministic exports use the same draw path. Exhibition timing is not
    // changed: manual mode must be selected before creating the renderer.
    drawFrame(dt = 1 / 30) { if (manual && mainCanvas && !disposed) { manualDt=clamp(Number.isFinite(dt)?dt:0,0,.1); main.draw(); } },
    setFrameRate(value) {
      if (disposed || !Number.isFinite(value)) return;
      frameRate = clamp(value, 15, 40);
      if (!paced) main?.frameRate(frameRate);
    },
    getStats() { return { fps: document.hidden ? 0 : measuredFps, targetFps: frameRate, canvasPixels, drawCpuMs:Math.round(drawCpuMs*100)/100, ...lightPainter?.getStats() }; },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      lightPainter?.dispose();
      mainObserver?.disconnect(); previewObserver?.disconnect();
      mainCanvas?.removeEventListener('contextlost', contextLost);
      disposal = (async () => {
        const results = await Promise.allSettled([main, preview].filter(Boolean).map(async instance => {
          // p5 remove() alone does not cancel an in-flight async presetup.
          // Its existing startup guard prevents a default canvas appearing
          // after disposal, before our guarded user setup can be called.
          instance.hitCriticalError = true; instance.noLoop();
          try { await instance.remove(); }
          finally {
            for (const hook of instanceCleanup.get(instance) || []) hook.call(instance);
            instanceCleanup.delete(instance);
          }
        }));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      })();
      return disposal;
    },
  };
}
