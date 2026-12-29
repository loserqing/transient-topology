export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : lo));
export const follow = (from, to, speed, dt) => from + (to - from) * (1 - Math.exp(-speed * clamp(dt, 0, 0.1)));

export function cropRect(width, height, targetAspect = 4 / 3) {
  const w = Math.min(width, height * targetAspect);
  const h = w / targetAspect;
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

/** A single camera-space window serves relief, lights, shadows and capture.
 * Keep the upper part of the measured matte in frame while letting the lower
 * body and sides extend beyond the screen. No face or body is reconstructed.
 */
export function mirrorFraming(screenAspect, cameraAspect, bounds, faceBox, liveFraming = false) {
  const screen = Number.isFinite(screenAspect) && screenAspect > 0 ? screenAspect : 1;
  const camera = Number.isFinite(cameraAspect) && cameraAspect > 0 ? cameraAspect : 4 / 3;
  // Live framing leaves room for the light paths. The reveal rotates in the
  // shader independently of this camera window.
  const zoom = liveFraming ? 1.02 : 1.12;
  let scaleX = Math.min(screen / camera, 1) / zoom;
  let scaleY = Math.min(camera / screen, 1) / zoom;
  const valid = bounds && [bounds.left,bounds.top,bounds.right,bounds.bottom].every(Number.isFinite)
    && bounds.right > bounds.left && bounds.bottom > bounds.top;
  const hasFace=faceBox && [faceBox.x,faceBox.y,faceBox.w,faceBox.h].every(Number.isFinite)
    && faceBox.x>=0 && faceBox.y>=0 && faceBox.w>0 && faceBox.h>0
    && faceBox.x+faceBox.w<=1 && faceBox.y+faceBox.h<=1;
  if(hasFace){
    // Very close visitors retain a substantial head interior. This only eases
    // the display crop; detector pixels, landmark geometry and matte stay raw.
    const widen=Math.max(1,faceBox.w*.6/scaleX,faceBox.h*.6/scaleY);
    scaleX*=widen;scaleY*=widen;
  }
  const subjectX = hasFace ? 1-faceBox.x-faceBox.w*.5 : valid ? (bounds.left + bounds.right) * .5 : .5;
  const headY = hasFace ? faceBox.y+faceBox.h*.45 : valid ? bounds.top + Math.min(.17, (bounds.bottom - bounds.top) * .22) : .32;
  const offsetX = liveFraming ? 0 : .10;
  const offsetY = liveFraming ? .13 : .17;
  return {scaleX, scaleY, x:subjectX + scaleX * offsetX, y:headY + scaleY * offsetY,
    focusX:.5-offsetX,focusY:.5-offsetY};
}

/** Hold a fixed camera window through detector noise. Only real displacement
 * beyond the margin pans the crop. Zoom uses one factor to preserve aspect. */
export function steadyMirrorFraming(previous, target, dt) {
  if (!previous || Math.abs(previous.scaleX / previous.scaleY - target.scaleX / target.scaleY) > .002) return target;
  const ease = (from, to, margin) => {
    const distance = to - from;
    return from + Math.sign(distance) * follow(0, Math.max(0, Math.abs(distance) - margin), 4.5, dt);
  };
  const scaleY = ease(previous.scaleY, target.scaleY, target.scaleY * .008);
  return {...target, scaleX: scaleY * target.scaleX / target.scaleY, scaleY,
    x: ease(previous.x, target.x, target.scaleX * .055),
    y: ease(previous.y, target.y, target.scaleY * .045)};
}

/** Check the rendered camera window as well as the real matte. The detector's
 * box is unmirrored, whereas the relief and this window are mirrored.
 */
export function mirrorFaceVisible(view, faceBox) {
  if (!view || !faceBox || ![view.x,view.y,view.scaleX,view.scaleY,faceBox.x,faceBox.y,faceBox.w,faceBox.h].every(Number.isFinite)
    || view.scaleX <= 0 || view.scaleY <= 0 || faceBox.w <= 0 || faceBox.h <= 0) return false;
  const left = 1 - faceBox.x - faceBox.w * .8, right = 1 - faceBox.x - faceBox.w * .2;
  const top = faceBox.y + faceBox.h * .2, bottom = faceBox.y + faceBox.h * .8;
  const visibleWidth = Math.max(0, Math.min(right,view.x+view.scaleX*.5)-Math.max(left,view.x-view.scaleX*.5));
  const visibleHeight = Math.max(0, Math.min(bottom,view.y+view.scaleY*.5)-Math.max(top,view.y-view.scaleY*.5));
  return visibleWidth * visibleHeight / ((right-left)*(bottom-top)) >= .72;
}

const TAU = Math.PI * 2;
const smoother = value => value * value * value * (value * (value * 6 - 15) + 10);

/** A seeded succession of directions, with fourteen seconds to inhabit each
 * view and seven seconds to move to the next one. Reloading can change the seed;
 * frame rate, late frames and captures never choose new directions by accident.
 */
export function mirrorReveal(time, seed = 0) {
  const t = Number.isFinite(time) ? time : 0;
  const s = Number.isFinite(seed) ? seed : 0;
  const cell = Math.floor(t / 21), local = t - cell * 21;
  const random = index => {
    const value = Math.sin(index * 127.1 + s * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const angleAt = index => index * 2.399963229728653 + random(index) * 1.1 + s * .013;
  const from = angleAt(cell), to = angleAt(cell + 1);
  const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  const blend = smoother(clamp((local - 14) / 7));
  const angle = from + delta * blend;
  const cut = (random(cell + 71) - .5) * .06 * (1 - blend) + (random(cell + 72) - .5) * .06 * blend;
  return {nx:Math.cos(angle),ny:Math.sin(angle),cut};
}

/** Limit paths to the visible part of the measured subject. This is the same
 * real mask region, cropped by the display window, rather than an extra body.
 * A portrait crop must not send most of the six paths off-screen.
 */
export function fitOrbitToView(body, view) {
  if (!view || ![view.x,view.y,view.scaleX,view.scaleY].every(Number.isFinite)
    || view.scaleX <= 0 || view.scaleY <= 0) return body;
  const rx = Math.min(body.rx, view.scaleX * .39), ry = Math.min(body.ry, view.scaleY * .39);
  const left = view.x - view.scaleX * .5, top = view.y - view.scaleY * .5;
  return {...body,rx,ry,
    x:clamp(body.x,left + rx, left + view.scaleX - rx),
    y:clamp(body.y,top + ry, top + view.scaleY - ry)};
}

// Smooth, seeded drift. Random targets interpolate continuously between cells.
function wander(time, seed) {
  const random=n=>{const x=Math.sin(n*127.1+seed*311.7)*43758.5453;return x-Math.floor(x);};
  const cell=Math.floor(time),f=time-cell;
  const blend=smoother(f);
  return random(cell)+(random(cell+1)-random(cell))*blend;
}

// A continuous excursion with an actual quiet interval at each end. Its first
// two derivatives are zero at stops, including the periodic wrap boundary.
function inspect(phase) {
  const cycle = ((phase / TAU) % 1 + 1) % 1;
  if (cycle < .12 || cycle >= .96) return -1;
  if (cycle < .45) return -1 + 2 * smoother((cycle - .12) / .33);
  if (cycle < .60) return 1;
  return 1 - 2 * smoother((cycle - .60) / .36);
}

const OBSERVERS = Object.freeze([
  { rate: .14, noiseRate: .032, excursion: 3.0, phase: .2, radius: .040, period:13.1, level:1.15, offset:.12 },
  { rate: .19, noiseRate: .047, excursion: 2.8, phase: 1.15, radius: .011, period:7.7, level:.48, offset:.51 },
  { rate: .17, noiseRate: .039, excursion: 3.4, phase: 3.25, radius: .024, period:9.3, level:.84, offset:.31 },
  { rate: .21, noiseRate: .045, excursion: 3.0, phase: 2.20, radius: .015, period:16.8, level:.55, offset:.70 },
  { rate: .18, noiseRate: .035, excursion: 3.6, phase: 4.80, radius: .032, period:11.5, level:1.0, offset:.87 },
  { rate: .16, noiseRate: .052, excursion: 2.8, phase: 5.30, radius: .009, period:6.4, level:.35, offset:.43 },
].map(observer => Object.freeze(observer)));

export const ROLE_IDS = Object.freeze(['capture','measure','generate','arrange','director','review']);
/** The light paths follow the visible real mask, never an invented body outline.
 * In a close-up the same rule naturally becomes a smaller face-sized orbit.
 */
export function orbitRegion(bounds) {
  if (!bounds || ![bounds.left,bounds.top,bounds.right,bounds.bottom].every(Number.isFinite)
    || bounds.right <= bounds.left || bounds.bottom <= bounds.top) {
    return {x:.5,y:.53,rx:.25,ry:.37,z:.3};
  }
  return {
    x:clamp((bounds.left+bounds.right)/2,.08,.92),
    y:clamp((bounds.top+bounds.bottom)/2,.08,.92),
    rx:clamp((bounds.right-bounds.left)*.52+.035,.10,.44),
    ry:clamp((bounds.bottom-bounds.top)*.48+.035,.13,.46),
    z:.3,
  };
}
export function orbitLights(body, time, faceBox = null) {
  const t = Number.isFinite(time) ? time : 0;
  return ROLE_IDS.map((role,i)=>{
    const seed=17+i*31, observer=OBSERVERS[i];
    // Slow changes in the clock can ease, pause or reverse a path without
    // changing its identity. These are absolute-time paths, never frame state.
    const phase = t * observer.rate + observer.phase
      + (wander(t * observer.noiseRate, seed) - wander(0, seed)) * observer.excursion
      + .20 * (Math.sin(t * .09 + i) - Math.sin(i));
    let u, v, depth;
    if (role === 'capture') {
      // A wide, unhurried survey around the measured region.
      u = .92 * Math.cos(phase);
      v = .88 * Math.sin(phase * .87 + .2);
      depth = Math.sin(phase + .7);
    } else if (role === 'measure') {
      // Read across the upper part of the mask; do not assume a shoulder joint.
      u = .86 * inspect(phase);
      v = -.62 + .12 * Math.cos(phase * .81 + .2);
      depth = Math.sin(phase * .74 + 1.3);
    } else if (role === 'generate') {
      const traverse = inspect(phase);
      u = .73 * traverse + .06 * Math.sin(phase * .57);
      v = .66 * traverse + .12 * Math.sin(phase * .65 + .4);
      depth = Math.sin(phase * .90 + 2.6);
    } else if (role === 'arrange') {
      // Inspect a limited arc, resting at its two ends before returning.
      const arc = .65 + 1.16 * inspect(phase);
      u = .78 * Math.cos(arc);
      v = .70 * Math.sin(arc);
      depth = Math.sin(phase * .79 + 3.4);
    } else if (role === 'director') {
      u = -.35 + .12 * Math.sin(phase * .51 + 1);
      v = .92 * inspect(phase);
      depth = Math.sin(phase * .83 + 5);
    } else {
      // A narrower screen path with a larger passage into and out of depth.
      u = .46 * Math.cos(phase) + .10 * Math.sin(phase * .47);
      v = .49 * Math.sin(phase * .76 + .7);
      depth = Math.sin(phase + 5.7);
    }
    // Separate bright and dim holds, with short eased transitions. The large
    // lights do not swell in unison with six continuous sine waves.
    const phaseLight = ((t / observer.period + observer.offset) % 1 + 1) % 1;
    const rise = smoother(clamp((phaseLight - .05) / .13));
    const fall = 1 - smoother(clamp((phaseLight - .59) / .14));
    const exposure = rise * fall;
    const swell = .76 + exposure * .50 + .025 * (wander(t * .11,seed+23)-.5);
    // Radius is expressed in camera-image height, so renderers can retain
    // circular cores at any aspect ratio. Foreground lights appear larger.
    const radius = clamp(observer.radius * swell * (.94 + depth * .34), .006, .058);
    const margin = Math.max(.035, radius + .006);
    if(role==='measure' && faceBox){
      // Face boxes are camera-space; the relief texture is mirrored. Stay
      // above the highest rendered surface (0.65) throughout this close pass.
      const {x,y,w,h}=faceBox;
      const faceRadius=clamp(w*.065,.008,.023) * (.86+.24*exposure);
      return {role,x:1-x-w*.5+w*.27*Math.sin(phase*1.65),
        y:y+h*(.52+.13*Math.cos(phase*2.1)),z:.78+.025*Math.cos(phase),
        strength:.91+.23*exposure,radius:faceRadius,sizeScale:faceRadius/.018};
    }
    return {
      x:clamp(body.x + u * body.rx, margin, 1 - margin),
      y:clamp(body.y + v * body.ry, margin, 1 - margin),
      z:body.z + depth * (role === 'review' ? .48 : .42),
      strength:clamp(observer.level * (.22 + exposure * .87) + depth * .025, .055, 1.30),
      radius, sizeScale:radius / .018, role,
    };
  });
}

// Analytic calibration bust, never presented as camera/model output.
export function demoField(width = 392, height = 294) {
  const depth = new Float32Array(width * height), mask = new Float32Array(width * height);
  const gaussian = (x, y, cx, cy, rx, ry) => Math.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height;
    const head = 1 - ((u - 0.5) / 0.137) ** 2 - ((v - 0.36) / 0.245) ** 2;
    const torso = 1 - ((u - 0.5) / 0.31) ** 2 - ((v - 0.98) / 0.32) ** 2;
    const neck = 1 - ((u - 0.5) / 0.073) ** 2 - ((v - 0.66) / 0.17) ** 2;
    const shape = Math.max(head, torso, neck), i = y * width + x;
    mask[i] = clamp(shape * 38);
    let z = Math.max(Math.sqrt(Math.max(head, 0)) * 0.64 + (head > 0 ? 0.12 : 0),
      Math.sqrt(Math.max(torso, 0)) * 0.35, Math.sqrt(Math.max(neck, 0)) * 0.39);
    if (head > 0) {
      z += gaussian(u, v, 0.5, 0.385, 0.024, 0.085) * 0.2;
      z -= (gaussian(u, v, 0.449, 0.335, 0.027, 0.023) + gaussian(u, v, 0.551, 0.335, 0.027, 0.023)) * 0.09;
      z += (gaussian(u, v, 0.445, 0.302, 0.039, 0.019) + gaussian(u, v, 0.555, 0.302, 0.039, 0.019)) * 0.05;
      z -= gaussian(u, v, 0.5, 0.475, 0.04, 0.008) * 0.06;
      z += gaussian(u, v, 0.5, 0.488, 0.037, 0.015) * 0.035;
    }
    depth[i] = clamp(z);
  }
  return { depth, mask, width, height };
}
