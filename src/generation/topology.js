import { buildStructuralForm } from './structural-forms.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const point = (angle, radius, x = 0, y = 0) => ({ x: x + Math.cos(angle) * radius, y: y + Math.sin(angle) * radius });
const pair = (a, b) => `${Math.min(a, b)}:${Math.max(a, b)}`;

/** Trusted graph compiler: no source evaluation, callbacks, or model-defined APIs. */
export function buildTopology(program) {
  const graph = { nodes: [], edges: [], surfaces: [], orbits: [], ports: [] };
  const edgeIds = new Set();
  const surfaceIds = new Set();
  const n = program.count;
  const variant = program.variant;
  function node(x, y, options = {}) {
    const id = graph.nodes.length;
    graph.nodes.push({ id: `n${id}`, x, y, r: 0.032, shape: 'circle', tone: id % 5 === 0 ? 1 : 0,
      rings: id % 3 === 0 ? 3 : 2, motion: 'latch', axisX: 1, axisY: 0,
      phase: 0, direction: 1, ...options });
    return id;
  }
  function edge(a, b, kind = 'rod') {
    if (a === b || edgeIds.has(pair(a, b))) return false;
    edgeIds.add(pair(a, b)); graph.edges.push({ a: `n${a}`, b: `n${b}`, kind }); return true;
  }
  function surface(ids, tone = 1, alpha = 0.075) {
    if (new Set(ids).size !== ids.length || ids.length < 3) return false;
    const key = [...ids].sort((a, b) => a - b).join(':');
    if (surfaceIds.has(key)) return false;
    surfaceIds.add(key); graph.surfaces.push({ ids: ids.map(i => `n${i}`), tone, alpha }); return true;
  }
  function cycle(ids, kind = 'thread') { for (let i = 0; i < ids.length; i++) edge(ids[i], ids[(i + 1) % ids.length], kind); }
  function circleGroup(start, count, cx, cy, radius, options = {}) {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const p = point(i * TAU / count - Math.PI / 2, radius, cx, cy);
      ids.push(node(p.x, p.y, { axisX: cx, axisY: cy, motion: 'rotor', ...options }));
    }
    cycle(ids); return ids;
  }
  function splitCounts(count, groups) {
    return Array.from({ length: groups }, (_, i) => Math.floor(count / groups) + (i < count % groups ? 1 : 0));
  }
  function wheel(count, cx, cy, radius, { motion = 'rotor', direction = 1, phase = 0, tone = 1 } = {}) {
    const hub = node(cx, cy, { r: radius * 0.31, rings: 4, motion: 'still', axisX: cx, axisY: cy, tone });
    const rim = circleGroup(graph.nodes.length, count - 1, cx, cy, radius, {
      motion, direction, phase, shape: 'square', r: 0.028, rings: 2, tone,
    });
    rim.forEach(id => edge(hub, id));
    if (rim.length >= 3) surface(rim.slice(0, 8), tone, 0.055);
    graph.orbits.push({ x: cx, y: cy, rx: radius, ry: radius });
    return { hub, rim };
  }

  if (program.family === 'radial') {
    const paired = variant === 'paired';
    node(paired ? -0.32 : -0.04, paired ? -0.10 : 0.03, { r: 0.11, rings: 4, motion: 'still' });
    if (paired) node(0.34, 0.13, { r: 0.092, rings: 4, tone: 2, motion: 'still' });
    const offset = paired ? 2 : 1;
    for (let i = offset; i < n; i++) {
      const group = paired ? (i - offset) % 2 : 0;
      const hub = graph.nodes[group];
      const angle = (i - offset) * TAU / (n - offset) * (paired ? 2 : 1);
      const radius = paired ? 0.26 + (i % 3) * 0.065 : 0.43 + (i % 3) * 0.09;
      const p = point(angle, radius, hub.x, hub.y);
      node(p.x, p.y, { axisX: hub.x, axisY: hub.y, motion: variant === 'sun' ? 'index' : 'rotor',
        direction: paired && group === 1 ? -1 : 1, r: i % 4 ? 0.029 : 0.060, rings: i % 4 ? 2 : 4 });
      edge(group, i);
      if (i > offset && (variant === 'sun' ? i % 3 !== 0 : i % 2 === 0)) edge(i - 1, i, 'thread');
    }
    if (paired) edge(0, 1);
    for (let i = offset; i + 2 < n && graph.surfaces.length < 4; i += 4) surface([i % (paired ? 2 : 1), i, i + 1, i + 2], i % 2 + 1);
    graph.orbits.push({ x: graph.nodes[0].x, y: graph.nodes[0].y, rx: paired ? 0.27 : 0.45, ry: paired ? 0.27 : 0.45 });
  } else if (program.family === 'chain') {
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const x = (t - 0.5) * 1.5;
      const y = variant === 'spine' ? Math.sin(t * TAU) * 0.20
        : variant === 'zigzag' ? (i % 2 ? 0.20 : -0.20) + Math.sin(t * Math.PI) * 0.15
          : (t - 0.5) ** 2 * 1.9 - 0.22;
      node(x, y, { motion: variant === 'suspended' ? 'gate' : variant === 'zigzag' ? 'slider' : 'conveyor',
        axisX: variant === 'spine' ? 1 : 0, axisY: variant === 'suspended' ? -0.50 : variant === 'zigzag' ? 1 : 0,
        r: i % 4 === 0 ? 0.073 : 0.030,
        rings: i % 4 === 0 ? 4 : 2, shape: variant === 'zigzag' ? 'square' : 'circle' });
      if (i) edge(i - 1, i);
      if (i >= 3 && (variant === 'spine' ? i % 3 === 0 : i % 2 === 0)) edge(i - 3, i, 'thread');
    }
    for (let i = 0; i + 3 < n && graph.surfaces.length < 5; i += 4) surface([i, i + 1, i + 2, i + 3], i % 3 + 1, 0.085);
  } else if (program.family === 'ring') {
    if (variant === 'nested') {
      const first = Math.floor(n / 2);
      const inner = circleGroup(0, first, -0.05, 0, 0.30, { direction: -1 });
      const outer = circleGroup(first, n - first, 0.04, 0, 0.66, { direction: 1 });
      for (let i = 0; i < first; i += 2) edge(inner[i], outer[i % outer.length]);
      surface(inner, 1, 0.065); surface(outer.slice(0, Math.min(8, outer.length)), 2, 0.045);
      graph.orbits.push({ x: -0.05, y: 0, rx: 0.3, ry: 0.3 }, { x: 0.04, y: 0, rx: 0.66, ry: 0.66 });
    } else if (variant === 'rosette') {
      node(0, 0, { r: 0.095, rings: 4, motion: 'still' });
      const ids = circleGroup(1, n - 1, 0, 0, 0.61, { motion: 'index' });
      for (let i = 1; i < n; i++) {
        const scale = i % 2 ? 1 : 0.72; graph.nodes[i].x *= scale; graph.nodes[i].y *= scale;
        if (i % 2) edge(0, i);
      }
      for (let i = 1; i + 2 < n && graph.surfaces.length < 5; i += 3) surface([0, i, i + 1, i + 2], i % 2 + 1, 0.08);
    } else {
      const ids = circleGroup(0, n, 0, 0, 0.57, { direction: 1 });
      for (let i = 0; i < n; i += 3) edge(i, (i + Math.floor(n / 2)) % n, 'thread');
      surface(ids, 2, 0.045);
    }
  } else if (program.family === 'branch') {
    for (let i = 0; i < n; i++) {
      if (variant === 'tree') {
        const depth = Math.floor(Math.log2(i + 1)), start = 2 ** depth - 1;
        const span = 2 ** depth;
        node(((i - start + 0.5) / span - 0.5) * 1.55, 0.66 - depth * 0.31,
          { motion: i === 0 ? 'still' : 'gate', axisX: 0, axisY: 0.66, r: i === 0 ? 0.080 : 0.030, rings: i === 0 ? 4 : 2 });
        if (i) edge(Math.floor((i - 1) / 2), i);
      } else if (variant === 'fan') {
        const depth = i === 0 ? 0 : i <= 3 ? 1 : 2 + Math.floor((i - 4) / 9);
        const sector = i === 0 ? 0 : (i - 1) % 3;
        const angle = -Math.PI / 2 + (sector - 1) * 0.9 + (i > 3 ? (Math.floor((i - 4) / 3) % 3 - 1) * 0.22 : 0);
        const p = i === 0 ? { x: 0, y: 0.55 } : point(angle, 0.25 * depth, 0, 0.55);
        node(p.x, p.y, { motion: i === 0 ? 'still' : 'gate', axisX: 0, axisY: 0.55,
          direction: sector === 1 ? -1 : 1, r: i < 4 ? 0.064 : 0.029, rings: i < 4 ? 4 : 2 });
        if (i) edge(i <= 3 ? 0 : (i - 1) % 3 + 1, i);
      } else {
        const p = i < 3 ? { x: 0, y: 0.66 - i * 0.23 }
          : { x: ((i - 3) % 2 ? 1 : -1) * (0.18 + Math.floor((i - 3) / 2) * 0.055),
            y: 0.14 - Math.floor((i - 3) / 2) * 0.068 };
        node(p.x, p.y, { motion: i < 3 ? 'still' : 'slider', axisX: 1, axisY: 0,
          direction: i % 2 ? -1 : 1, r: i < 3 ? 0.065 : 0.025, rings: i < 3 ? 4 : 2 });
        if (i) edge(i < 3 ? i - 1 : i < 5 ? 2 : i - 2, i);
      }
    }
    for (let i = 1; i + 2 < n && graph.surfaces.length < 3; i += 6) surface([i, i + 1, i + 2], i % 3 + 1, 0.07);
  } else if (program.family === 'mesh') {
    const columns = variant === 'ladder' ? 2 : Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / columns);
    for (let i = 0; i < n; i++) {
      const col = i % columns, row = Math.floor(i / columns);
      node((col / (columns - 1) - 0.5) * (variant === 'ladder' ? 0.70 : 1.30),
        (row / (rows - 1) - 0.5) * 1.18, { motion: variant === 'triangulated' ? 'index' : variant === 'ladder' ? 'slider' : 'latch',
          axisX: variant === 'triangulated' ? 0 : 1, axisY: 0, phase: variant === 'lattice' ? row * Math.PI : 0,
          shape: variant === 'lattice' ? 'square' : 'circle',
          r: (col + row) % 3 === 0 ? 0.045 : 0.025 });
      if (col) edge(i - 1, i, 'thread');
      if (row) edge(i - columns, i);
      if (variant === 'triangulated' && row && col) edge(i - columns - 1, i, 'thread');
      if (row && col && graph.surfaces.length < 6 && (col + row) % 2 === 0) surface([i - columns - 1, i - columns, i, i - 1], (col + row) % 3 + 1, 0.09);
    }
  } else if (program.family === 'weave') {
    const strands = variant === 'braid' ? 3 : 2;
    const stations = Math.ceil(n / strands);
    for (let i = 0; i < n; i++) {
      const strand = i % strands, station = Math.floor(i / strands);
      const t = station / (stations - 1), x = (t - 0.5) * 1.48;
      const y = variant === 'pleated' ? (strand ? 1 : -1) * (0.10 + (station % 2) * 0.23)
        : Math.sin(t * Math.PI * (variant === 'braid' ? 2 : 1) + strand * Math.PI * 2 / strands) * 0.24 + (strand / (strands - 1) - 0.5) * 0.18;
      node(x, y, { motion: variant === 'pleated' ? 'slider' : 'conveyor', direction: strand % 2 ? -1 : 1,
        axisX: variant === 'pleated' ? 0 : 1, axisY: variant === 'pleated' ? 1 : 0,
        phase: variant === 'pleated' ? 0 : strand * TAU / strands,
        shape: variant === 'pleated' ? 'square' : 'circle', r: station % 3 === 0 ? 0.046 : 0.024 });
      if (i >= strands) edge(i - strands, i);
      if (strand) edge(i - 1, i, 'thread');
      if (station && strand && graph.surfaces.length < 6) surface([i - strands - 1, i - strands, i, i - 1], station % 3 + 1, 0.09);
    }
  } else if (program.family === 'islands') {
    const groups = variant === 'triad' ? 3 : variant === 'archipelago' ? 4 : 5;
    let used = 0;
    for (let group = 0; group < groups; group++) {
      const count = Math.floor(n / groups) + (group < n % groups ? 1 : 0);
      const center = variant === 'satellites' && group === 0 ? { x: 0, y: 0 }
        : point(group * TAU / groups - 0.8, variant === 'satellites' ? 0.58 : 0.46);
      const radius = variant === 'triad' ? 0.22 : group % 2 ? 0.15 : 0.19;
      const ids = circleGroup(used, count, center.x, center.y, radius, { direction: group % 2 ? -1 : 1,
        r: group % 2 ? 0.029 : 0.042 });
      if (count >= 3) surface(ids, group % 3 + 1, 0.07);
      graph.orbits.push({ x: center.x, y: center.y, rx: radius, ry: radius }); used += count;
    }
  } else if (program.family === 'bridge') {
    const relay = variant === 'relay';
    const leftCount = Math.floor((n - (relay ? 1 : 0)) / 2);
    const rightCount = n - leftCount - (relay ? 1 : 0);
    const cy = variant === 'offset' ? 0.21 : 0;
    const left = circleGroup(0, leftCount, -0.40, -cy, 0.25, { direction: 1 });
    const right = circleGroup(leftCount, rightCount, 0.40, cy, 0.25, { direction: -1, tone: 2 });
    surface(left, 1, 0.065); surface(right, 2, 0.065);
    if (relay) {
      const middle = node(0, 0.04, { r: 0.08, rings: 4, motion: 'latch', axisX: 0, axisY: 1 });
      edge(left[1], middle); edge(middle, right[Math.floor(right.length / 2)]);
    } else {
      edge(left[1], right[Math.floor(right.length / 2)]);
      if (variant === 'offset') {
        edge(left[left.length - 1], right[right.length - 1], 'thread');
        surface([left[1], left[left.length - 1], right[right.length - 1], right[Math.floor(right.length / 2)]], 3, 0.06);
      }
    }
  } else if (program.family === 'gear') {
    if (variant === 'planetary') {
      // A central drive and two satellite shafts: every rim is a rigid group.
      const sideCount = Math.floor(n / 3), middleCount = n - sideCount * 2;
      const sun = wheel(middleCount, 0, 0, 0.28, { direction: 1 });
      const left = wheel(sideCount, -0.48, -0.16, 0.18, { direction: -1, tone: 2 });
      const right = wheel(sideCount, 0.48, 0.16, 0.18, { direction: -1, tone: 3 });
      edge(left.hub, sun.hub); edge(sun.hub, right.hub);
      edge(left.rim[0], sun.rim[0], 'thread');
      edge(sun.rim[Math.floor(sun.rim.length / 2)], right.rim[0], 'thread');
    } else if (variant === 'differential') {
      const bridgeCount = n >= 12 ? 4 : 2;
      const leftCount = Math.ceil((n - bridgeCount) / 2);
      const left = wheel(leftCount, -0.43, 0.05, 0.26, { direction: 1 });
      const right = wheel(n - bridgeCount - leftCount, 0.43, -0.05, 0.21, { direction: -1, tone: 2 });
      const carrier = [];
      for (let i = 0; i < bridgeCount; i++) {
        carrier.push(node(i % 2 ? 0.12 : -0.12, Math.floor(i / 2) ? 0.28 : -0.28, {
          shape: 'square', r: 0.052, rings: 3, motion: 'gate', axisX: 0, axisY: 0, tone: 3,
        }));
      }
      cycle(carrier, 'rod');
      edge(left.hub, carrier[0]); edge(right.hub, carrier[1]);
      edge(left.rim[0], carrier[carrier.length - 1], 'thread');
      edge(right.rim[0], carrier[0], 'thread');
      if (carrier.length === 4) surface(carrier, 3, 0.075);
    } else {
      const drive = wheel(n - 3, -0.20, 0, 0.43, { motion: 'index' });
      const pivot = node(0.48, 0.30, { r: 0.068, rings: 4, motion: 'still', tone: 2 });
      const catchA = node(0.31, -0.01, { r: 0.045, shape: 'square', motion: 'gate',
        axisX: 0.48, axisY: 0.30, phase: Math.PI, direction: -1, tone: 2 });
      const catchB = node(0.66, 0.09, { r: 0.045, shape: 'square', motion: 'gate',
        axisX: 0.48, axisY: 0.30, phase: Math.PI, direction: -1, tone: 2 });
      edge(pivot, catchA); edge(pivot, catchB); edge(catchA, catchB, 'thread');
      edge(drive.hub, pivot, 'thread'); edge(drive.rim[0], catchA, 'thread');
      surface([pivot, catchA, catchB], 2, 0.065);
    }
  } else if (program.family === 'rack') {
    if (variant === 'single') {
      const railLeft = node(-0.73, 0.18, { motion: 'still', r: 0.047, shape: 'square', rings: 3 });
      const railRight = node(0.73, 0.18, { motion: 'still', r: 0.047, shape: 'square', rings: 3 });
      edge(railLeft, railRight);
      for (let i = 0; i < n - 2; i++) {
        const id = node(-0.60 + i / (n - 3) * 1.20, i % 2 ? -0.06 : -0.25, {
          motion: 'slider', axisX: 1, axisY: 0, r: 0.036, shape: 'square', rings: 2,
        });
        if (i) edge(id - 1, id);
        if (i > 1 && i % 2 === 0) edge(id - 2, id, 'thread');
      }
      edge(railLeft, 2); edge(railRight, n - 1);
      surface([0, 1, n - 1, 2], 1, 0.055);
    } else if (variant === 'opposed') {
      const bars = splitCounts(n, 2).map((count, side) => {
        const ids = [];
        for (let i = 0; i < count; i++) {
          const id = node(-0.65 + i / (count - 1) * 1.30, (side ? 1 : -1) * (i % 2 ? 0.16 : 0.35), {
            motion: 'slider', axisX: 1, axisY: 0, direction: side ? -1 : 1,
            shape: 'square', r: 0.032, tone: side + 1,
          });
          ids.push(id);
          if (i) edge(id - 1, id);
          if (i > 1 && i % 2 === 0) edge(id - 2, id, 'thread');
        }
        return ids;
      });
      edge(bars[0][0], bars[1][0], 'thread');
      edge(bars[0].at(-1), bars[1].at(-1), 'thread');
      graph.orbits.push({ x: 0, y: 0, rx: 0.13, ry: 0.13 });
    } else {
      const horizontal = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const across = i < horizontal, k = across ? i : i - horizontal;
        const count = across ? horizontal : n - horizontal;
        const along = -0.64 + k / (count - 1) * 0.96;
        node(across ? along : 0.51 + (k % 2 ? -0.08 : 0.08), across ? -0.40 + (k % 2 ? -0.08 : 0.08) : along + 0.25, {
          motion: 'slider', axisX: across ? 1 : 0, axisY: across ? 0 : 1,
          phase: across ? 0 : Math.PI / 2, shape: 'square', r: 0.034, tone: across ? 1 : 2,
        });
        if (k) edge(i - 1, i);
      }
      edge(horizontal - 1, horizontal); edge(horizontal - 2, horizontal + 1, 'thread');
      surface([horizontal - 2, horizontal - 1, horizontal + 1, horizontal], 3, 0.075);
    }
  } else if (program.family === 'switchboard') {
    if (variant === 'bus') {
      node(-0.63, -0.65, { motion: 'still', shape: 'square', r: 0.055, rings: 4 });
      node(-0.63, 0.65, { motion: 'still', shape: 'square', r: 0.055, rings: 4 });
      edge(0, 1);
      const rows = Math.ceil((n - 2) / 2);
      for (let i = 2; i < n; i++) {
        const row = Math.floor((i - 2) / 2), contact = (i - 2) % 2;
        node(contact ? 0.53 : -0.24, -0.51 + row / (rows - 1) * 1.02, {
          motion: 'latch', axisX: 1, axisY: 0, phase: row * Math.PI / 2,
          shape: 'square', r: contact ? 0.038 : 0.057, tone: contact ? 2 : 1,
        });
        if (contact) edge(i - 1, i);
        else {
          edge(row < rows / 2 ? 0 : 1, i, 'thread');
          if (row) edge(i - 2, i);
        }
      }
    } else if (variant === 'matrix') {
      const columns = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / columns);
      for (let i = 0; i < n; i++) {
        const col = i % columns, row = Math.floor(i / columns);
        node(-0.58 + col / (columns - 1) * 1.16, -0.58 + row / (rows - 1) * 1.16, {
          motion: 'latch', axisX: row % 2 ? 0 : 1, axisY: row % 2 ? 1 : 0,
          phase: row * Math.PI / 2 + (col % 2) * Math.PI, shape: 'square',
          r: (col + row) % 2 ? 0.026 : 0.051, rings: 2, tone: (col + row) % 3 + 1,
        });
        if (col) edge(i - 1, i);
        if (row) edge(i - columns, i, 'thread');
        if (row && col && (row + col) % 3 === 0 && graph.surfaces.length < 4) {
          surface([i - columns - 1, i - columns, i, i - 1], row % 3 + 1, 0.045);
        }
      }
    } else {
      const banks = splitCounts(n, 4).map((count, bank) => {
        const ids = [];
        for (let i = 0; i < count; i++) {
          const horizontal = bank < 2, along = -0.43 + i / (count - 1) * 0.86;
          const fixed = bank % 2 ? 0.66 : -0.66;
          const id = node(horizontal ? fixed : along, horizontal ? along : fixed, {
            motion: 'latch', axisX: horizontal ? 1 : 0, axisY: horizontal ? 0 : 1,
            direction: bank % 2 ? -1 : 1, phase: horizontal ? 0 : Math.PI,
            shape: 'square', r: 0.038, rings: 3, tone: bank % 3 + 1,
          });
          ids.push(id); if (i) edge(id - 1, id);
        }
        return ids;
      });
      for (let bank = 0; bank < 4; bank += 2) {
        const source = banks[bank], destination = banks[bank + 1];
        source.forEach((id, i) => edge(id, destination[(i + (bank ? 1 : 0)) % destination.length], 'thread'));
      }
      edge(banks[0][0], banks[2][0]); edge(banks[1].at(-1), banks[3].at(-1));
    }
  } else if (program.family === 'register') {
    if (variant === 'serial') {
      const stations = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const station = Math.floor(i / 2);
        node(-0.68 + station / (stations - 1) * 1.36, i % 2 ? 0.18 : -0.18, {
          motion: 'conveyor', axisX: 1, axisY: 0, phase: station * Math.PI / 2,
          shape: 'square', r: i % 2 ? 0.034 : 0.052, rings: 2, tone: station % 3 + 1,
        });
        if (i) edge(i - 1, i);
        if (i > 1 && i % 2 === 0) edge(i - 2, i, 'thread');
        if (i > 2 && i % 4 === 3 && graph.surfaces.length < 5) surface([i - 3, i - 2, i, i - 1], station % 3 + 1, 0.06);
      }
    } else if (variant === 'parallel') {
      const lanes = splitCounts(n, 3).map((count, lane) => {
        const ids = [];
        for (let i = 0; i < count; i++) {
          const id = node(-0.62 + i / (count - 1) * 1.24, (lane - 1) * 0.43, {
            motion: 'latch', axisX: 1, axisY: 0, phase: lane * TAU / 3,
            shape: 'square', r: i % 2 ? 0.028 : 0.052, rings: 3, tone: lane + 1,
          });
          ids.push(id); if (i) edge(id - 1, id);
        }
        return ids;
      });
      for (let lane = 1; lane < lanes.length; lane++) {
        edge(lanes[lane - 1][0], lanes[lane][0], 'thread');
        edge(lanes[lane - 1].at(-1), lanes[lane].at(-1), 'thread');
      }
      lanes.forEach(ids => { if (ids.length > 2) edge(ids[0], ids.at(-1), 'thread'); });
    } else {
      const stages = Math.ceil(n / 2);
      const acrossSteps = Math.max(1, Math.floor((stages - 1) / 2));
      const downSteps = Math.ceil((stages - 1) / 2);
      for (let i = 0; i < n; i++) {
        const stage = Math.floor(i / 2), vertical = stage % 2;
        const cx = -0.55 + Math.floor(stage / 2) / acrossSteps * 1.10;
        const cy = -0.55 + Math.ceil(stage / 2) / downSteps * 1.10;
        const offset = i % 2 ? 0.085 : -0.085;
        node(cx + (vertical ? 0 : offset), cy + (vertical ? offset : 0), {
          motion: 'latch', axisX: vertical ? 0 : 1, axisY: vertical ? 1 : 0,
          phase: stage * Math.PI / 2, direction: vertical ? -1 : 1,
          shape: 'square', r: i % 2 ? 0.027 : 0.051, rings: 2, tone: stage % 3 + 1,
        });
        if (i) edge(i - 1, i);
        if (i >= 4 && i % 2 === 0) edge(i - 4, i, 'thread');
        if (i >= 3 && i % 4 === 3 && graph.surfaces.length < 5) surface([i - 3, i - 2, i, i - 1], stage % 3 + 1, 0.065);
      }
    }
  }

  if (!graph.nodes.length && !buildStructuralForm(program, { node, edge, surface, cycle, graph })) {
    throw new Error(`结构程序：未知构形 ${program.family}`);
  }

  for (const [index, operation] of program.operations.entries()) {
    if (operation.op === 'branch') {
      const parent = graph.nodes[operation.at];
      const axis = Math.atan2(parent.y || 0.2, parent.x || 0.15);
      for (let i = 0; i < operation.count; i++) {
        const p = point(axis + (i - (operation.count - 1) / 2) * 0.85, 0.17 + i * 0.025, parent.x, parent.y);
        const child = node(clamp(p.x, -0.94, 0.94), clamp(p.y, -0.94, 0.94), {
          motion: 'gate', axisX: parent.x, axisY: parent.y, r: 0.026, tone: 2,
          phase: index * Math.PI / 2, shape: 'square', anchorId: parent.id,
        });
        edge(operation.at, child);
      }
    } else if (operation.op === 'bridge') {
      if (!edge(operation.a, operation.b)) throw new Error(`结构程序：operations[${index}] 桥接已经存在，未改变结构`);
    } else if (operation.op === 'close') {
      let added = 0;
      for (let i = 0; i < operation.nodes.length; i++) if (edge(operation.nodes[i], operation.nodes[(i + 1) % operation.nodes.length], 'thread')) added++;
      if (!added) throw new Error(`结构程序：operations[${index}] 闭环已经存在，未改变结构`);
    } else if (!surface(operation.nodes, operation.tone, 0.11)) {
      throw new Error(`结构程序：operations[${index}] 膜面已经存在`);
    }
  }
  graph.ports = program.ports.map(i => `n${i}`);
  return graph;
}
