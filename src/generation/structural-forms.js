const STRUCTURAL_VARIANTS = Object.freeze({
  simplicial: ['truss', 'tetrahedral', 'truncated'],
  cellular: ['hexagonal', 'irregular', 'dual'],
  aperture: ['frame', 'double', 'slit'],
  fold: ['accordion', 'fanfold', 'layers'],
  lattice3d: ['box', 'prism', 'stack'],
  junction: ['tree', 'rejoined', 'bottleneck'],
});

const edgeKey = (a, b) => `${Math.min(a, b)}:${Math.max(a, b)}`;
const areaOf = (points, ids) => Math.abs(ids.reduce((area, id, i) => {
  const a = points[id], b = points[ids[(i + 1) % ids.length]];
  return area + a.x * b.y - b.x * a.y;
}, 0)) / 2;

/** Bounded two-dimensional graphs and projected frames. The names describe
 * their construction, not a claim that each drawing is a closed 3D manifold. */
export function buildStructuralForm(program, helpers) {
  const variants = STRUCTURAL_VARIANTS[program.family];
  if (!variants) return false;
  if (!variants.includes(program.variant)) throw new Error('结构程序：不支持的结构变体');
  const n = program.count, variant = program.variant;
  if (!Number.isInteger(n) || n < 8 || n > 24) throw new Error('结构程序：结构节点数须为 8–24');
  const points = [], links = new Map(), panels = [];
  const add = (x, y, options = {}) => {
    const id = points.length;
    points.push({ x, y, options: { shape: 'square', r: id % 5 === 0 ? .035 : .019,
      rings: 1, motion: 'latch', axisX: 1, axisY: 0, phase: 0, direction: 1,
      tone: id % 3 + 1, ...options } });
    return id;
  };
  const connect = (a, b, kind = 'rod') => {
    if (a !== b && !links.has(edgeKey(a, b))) links.set(edgeKey(a, b), { a, b, kind });
  };
  const cycle = ids => ids.forEach((id, i) => connect(id, ids[(i + 1) % ids.length]));
  const panel = (ids, tone = 1, alpha = .075) => {
    if (panels.length < 6 && ids.length >= 3 && new Set(ids).size === ids.length
        && areaOf(points, ids) > 1e-7) panels.push({ ids, tone, alpha });
  };
  // Subdivision spends the exact remaining node budget without adding isolated
  // tails, changing the cycle rank, or filling an aperture with a new diagonal.
  const subdivideToCount = () => {
    while (points.length < n) {
      const link = [...links.values()].sort((a, b) => {
        const length = e => Math.hypot(points[e.a].x - points[e.b].x, points[e.a].y - points[e.b].y);
        return length(b) - length(a) || a.a - b.a || a.b - b.b;
      })[0];
      const a = points[link.a], b = points[link.b];
      const id = add((a.x + b.x) / 2, (a.y + b.y) / 2, { ...a.options, r: .017 });
      links.delete(edgeKey(link.a, link.b));
      connect(link.a, id, link.kind); connect(id, link.b, link.kind);
    }
  };
  const rectangle = (cx, cy, width, height, options) => [
    add(cx - width / 2, cy - height / 2, options), add(cx + width / 2, cy - height / 2, options),
    add(cx + width / 2, cy + height / 2, options), add(cx - width / 2, cy + height / 2, options),
  ];

  if (program.family === 'simplicial') {
    if (variant === 'truss') {
      const stations = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const station = Math.floor(i / 2);
        add(-.73 + station / (stations - 1) * 1.46 + (i % 2 ? .025 : 0),
          (i % 2 ? .39 : -.39) + station / (stations - 1) * .12,
          { motion: 'slider', axisX: 0, axisY: 1, phase: i % 2 ? Math.PI : 0 });
        if (i) connect(i - 1, i);
        if (i > 1) connect(i - 2, i, 'thread');
      }
      for (let i = 0; i + 2 < n; i += 2) panel([i, i + 1, i + 2], i % 3 + 1);
    } else if (variant === 'tetrahedral') {
      const stations = Math.ceil(n / 3);
      for (let i = 0; i < n; i++) {
        const station = Math.floor(i / 3), corner = i % 3;
        add(-.62 + station / (stations - 1) * 1.2 + [-.09, .13, .02][corner],
          [-.48, .42, .08][corner] + (station % 2 ? .05 : -.05),
          { motion: 'gate', axisX: -.60, axisY: .10, direction: 1 });
        if (i) connect(i - 1, i);
        if (i > 1) connect(i - 2, i);
        if (i > 2 && (i === 3 || i % 2 === 0)) connect(i - 3, i, 'thread');
      }
      for (let i = 0; i + 3 < n; i += 3) {
        panel([i, i + 1, i + 2], i % 3 + 1);
        panel([i + 1, i + 2, i + 3], (i + 1) % 3 + 1, .045);
      }
    } else {
      [[-.64, .45], [-.77, .14], [-.15, -.64], [.14, -.64], [.77, .17], [.58, .48]]
        .forEach(([x, y]) => add(x, y, { motion: 'slider', axisX: 1, axisY: 0 }));
      cycle([0, 1, 2, 3, 4, 5]);
      for (let i = 0; i < 6; i += 2) {
        const a = (i + 5) % 6, b = (i + 1) % 6;
        connect(a, b, 'thread'); panel([a, i, b], i % 3 + 1, .10);
      }
      subdivideToCount();
    }
  } else if (program.family === 'cellular') {
    if (variant === 'hexagonal') {
      const lookup = new Map(), cells = [];
      // Pointy topology is generated from shared physical vertices: neighboring
      // cells reuse their common edge, rather than drawing overlapping hexagons.
      for (const [q, r] of [[0, 0], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1]]) {
        const corners = Array.from({ length: 6 }, (_, i) => {
          const angle = i * Math.PI / 3;
          const x = 1.5 * q + Math.cos(angle), y = Math.sqrt(3) * (r + q / 2) + Math.sin(angle);
          return { x, y, key: `${x.toFixed(6)}:${y.toFixed(6)}` };
        });
        // Normalize negative zero before lookup; adjacent hexagons must share it.
        corners.forEach(p => { p.key = `${Math.round(p.x * 1e6)}:${Math.round(p.y * 1e6)}`; });
        if (points.length + corners.filter(p => !lookup.has(p.key)).length > n) continue;
        const ids = corners.map(p => {
          if (!lookup.has(p.key)) lookup.set(p.key, add(p.x, p.y));
          return lookup.get(p.key);
        });
        cells.push(ids); cycle(ids);
      }
      const max = Math.max(...points.flatMap(p => [Math.abs(p.x), Math.abs(p.y)]));
      const minX = Math.min(...points.map(p => p.x)), maxX = Math.max(...points.map(p => p.x));
      const minY = Math.min(...points.map(p => p.y)), maxY = Math.max(...points.map(p => p.y));
      const scale = .73 / Math.max((maxX - minX) / 2, (maxY - minY) / 2, max * .1);
      points.forEach(p => { p.x = (p.x - (minX + maxX) / 2) * scale; p.y = (p.y - (minY + maxY) / 2) * scale; });
      cells.forEach((ids, i) => panel(ids, i % 3 + 1, .055));
      subdivideToCount();
    } else if (variant === 'irregular') {
      const columns = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / columns);
      for (let i = 0; i < n; i++) {
        const col = i % columns, row = Math.floor(i / columns);
        const x = -.67 + col / (columns - 1) * 1.34 + (row % 2 ? .055 : -.025);
        const y = -.62 + row / (rows - 1) * 1.24 + Math.sin(col * 2.3 + row) * .075;
        add(x, y, { motion: 'latch', axisX: 0, axisY: 1, phase: row * Math.PI });
        if (col) connect(i - 1, i);
        if (row) connect(i - columns, i);
        if (row && col) panel([i - columns - 1, i - columns, i, i - 1], (row + col) % 3 + 1, .09);
      }
    } else {
      // The dual of an axial hex-cell patch: one node per cell, with an edge
      // exactly when two primal cells share a side. Triangles surround common
      // primal vertices. No random proximity edges masquerade as a dual graph.
      const axial = [], axialIndex = new Map();
      for (let radius = 0; axial.length < n; radius++) {
        const ring = [];
        for (let q = -radius; q <= radius; q++) for (let r = -radius; r <= radius; r++) {
          if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === radius) ring.push([q, r]);
        }
        ring.sort((a, b) => Math.atan2(a[1] + a[0] / 2, a[0]) - Math.atan2(b[1] + b[0] / 2, b[0]));
        for (const qr of ring) if (axial.length < n) { axialIndex.set(qr.join(':'), axial.length); axial.push(qr); }
      }
      const raw = axial.map(([q, r]) => ({ x: 1.5 * q, y: Math.sqrt(3) * (r + q / 2) }));
      const scale = .73 / Math.max(...raw.flatMap(p => [Math.abs(p.x), Math.abs(p.y)]));
      raw.forEach(p => add(p.x * scale, p.y * scale, { motion: 'slider', axisX: 1, axisY: 0 }));
      const directions = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
      axial.forEach(([q, r], i) => {
        for (const [dq, dr] of directions) {
          const j = axialIndex.get(`${q + dq}:${r + dr}`);
          if (j !== undefined) connect(i, j, 'thread');
        }
      });
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (links.has(edgeKey(a, b))) {
        for (let c = b + 1; c < n; c++) if (links.has(edgeKey(b, c)) && links.has(edgeKey(c, a))) panel([a, b, c], a % 3 + 1, .055);
      }
    }
  } else if (program.family === 'aperture') {
    if (variant === 'frame') {
      const outer = rectangle(0, 0, 1.50, 1.12, { motion: 'slider', axisX: 1, axisY: 0 });
      const inner = rectangle(0, 0, .68, .40, { motion: 'slider', axisX: 1, axisY: 0 });
      cycle(outer); cycle(inner);
      for (let i = 0; i < 4; i++) {
        connect(outer[i], inner[i]);
        panel([outer[i], outer[(i + 1) % 4], inner[(i + 1) % 4], inner[i]], i % 3 + 1, .085);
      }
    } else if (variant === 'double') {
      const left = rectangle(-.44, -.13, .55, .85, { motion: 'latch', axisX: 0, axisY: 1 });
      const right = rectangle(.44, .13, .55, .85, { motion: 'latch', axisX: 0, axisY: 1, phase: Math.PI });
      cycle(left); cycle(right); connect(left[2], right[0], 'thread');
    } else {
      [[.65, -.65], [-.75, -.65], [-.75, .65], [.65, .65], [.65, .31], [-.36, .31], [-.36, -.31], [.65, -.31]]
        .forEach(([x, y]) => add(x, y, { motion: 'gate', axisX: -.70, axisY: .0 }));
      cycle([0, 1, 2, 3, 4, 5, 6, 7]); panel([0, 1, 2, 3, 4, 5, 6, 7], 2, .085);
    }
    subdivideToCount();
  } else if (program.family === 'fold') {
    if (variant === 'accordion') {
      const stations = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const station = Math.floor(i / 2), row = i % 2;
        add(-.70 + station / (stations - 1) * 1.40, (row ? .39 : -.43) + (station % 2 ? .20 : -.06),
          { motion: 'slider', axisX: 0, axisY: 1, direction: station % 2 ? -1 : 1 });
        if (row) connect(i - 1, i);
        if (station) connect(i - 2, i, 'thread');
        if (station && row) panel([i - 3, i - 1, i, i - 2], station % 3 + 1, station % 2 ? .11 : .045);
      }
    } else if (variant === 'fanfold') {
      add(-.69, .59, { motion: 'still', r: .047 });
      for (let i = 1; i < n; i++) {
        add(-.64 + (i - 1) / (n - 2) * 1.36, -.58 + (i % 2 ? .0 : .18),
          { motion: 'gate', axisX: -.69, axisY: .59, direction: i % 2 ? -1 : 1 });
        connect(0, i);
        if (i > 1) { connect(i - 1, i, 'thread'); panel([0, i - 1, i], i % 3 + 1, i % 2 ? .105 : .035); }
      }
    } else {
      const layers = Math.floor(n / 4);
      for (let layer = 0; layer < layers; layer++) {
        const t = layer / (layers - 1), ids = rectangle(-.20 + t * .40, .22 - t * .44, 1.00, .68,
          { motion: 'latch', axisX: 1, axisY: 0, phase: layer * Math.PI / 2, tone: layer % 3 + 1 });
        cycle(ids); panel(ids, layer % 3 + 1, layer % 2 ? .10 : .045);
        if (layer) connect(ids[0] - 4, ids[0], 'thread');
      }
      subdivideToCount();
    }
  } else if (program.family === 'lattice3d') {
    if (variant === 'box') {
      const front = rectangle(-.13, .10, 1.06, .88, { motion: 'gate', axisX: -.15, axisY: .15 });
      const back = rectangle(.13, -.10, 1.06, .88, { motion: 'gate', axisX: -.15, axisY: .15 });
      cycle(front); cycle(back); panel(front, 1, .04); panel(back, 2, .03);
      for (let i = 0; i < 4; i++) { connect(front[i], back[i]); panel([front[i], front[(i + 1) % 4], back[(i + 1) % 4], back[i]], i % 3 + 1, .06); }
    } else if (variant === 'prism') {
      [[-.72, .44], [-.23, -.58], [.27, .44], [-.30, .28], [.19, -.74], [.69, .28]]
        .forEach(([x, y]) => add(x, y, { motion: 'slider', axisX: 1, axisY: 0 }));
      cycle([0, 1, 2]); cycle([3, 4, 5]); panel([0, 1, 2], 1, .05); panel([3, 4, 5], 2, .04);
      for (let i = 0; i < 3; i++) { connect(i, i + 3); panel([i, (i + 1) % 3, (i + 1) % 3 + 3, i + 3], i % 3 + 1, .08); }
    } else {
      const layers = Math.floor(n / 4);
      for (let layer = 0; layer < layers; layer++) {
        const t = layer / (layers - 1), ids = rectangle(-.25 + t * .50, .23 - t * .46, .88, .68,
          { motion: 'latch', axisX: 0, axisY: 1, phase: layer % 2 ? Math.PI : 0 });
        cycle(ids); panel(ids, layer % 3 + 1, .05);
        if (layer) for (const id of ids) connect(id - 4, id, 'thread');
        if (layer % 2 === 0) connect(ids[0], ids[2], 'thread');
      }
    }
    subdivideToCount();
  } else if (program.family === 'junction') {
    if (variant === 'tree') {
      const levels = Math.floor(Math.log2(n));
      for (let i = 0; i < n; i++) {
        const level = Math.floor(Math.log2(i + 1)), start = 2 ** level - 1;
        const x = -.70 + level / levels * 1.40, y = ((i - start + .5) / 2 ** level - .5) * 1.30;
        const parent = i ? points[Math.floor((i - 1) / 2)] : { x, y };
        add(x, y, { motion: i ? 'gate' : 'still', axisX: parent.x, axisY: parent.y, direction: i % 2 ? 1 : -1,
          r: i ? .022 : .046 });
        if (i) connect(Math.floor((i - 1) / 2), i);
      }
    } else if (variant === 'rejoined') {
      add(-.74, 0, { motion: 'still', r: .041 });
      const tracks = [[], []];
      for (let i = 1; i < n - 1; i++) {
        const track = (i - 1) % 2, station = Math.floor((i - 1) / 2);
        const length = Math.floor((n - 2 + (track ? 0 : 1)) / 2), t = (station + 1) / (length + 1);
        const id = add(-.74 + t * 1.48, (track ? 1 : -1) * (.20 + Math.sin(t * Math.PI) * .23),
          { motion: 'slider', axisX: 0, axisY: 1, direction: track ? 1 : -1 });
        connect(tracks[track].at(-1) ?? 0, id); tracks[track].push(id);
      }
      const end = add(.74, 0, { motion: 'still', r: .041 });
      tracks.forEach(track => connect(track.at(-1), end));
      for (let station = 2; station < tracks[1].length - 1; station += 3) connect(tracks[0][station], tracks[1][station], 'thread');
      panel([0, tracks[0][0], tracks[1][0]], 1, .06);
      panel([end, tracks[1].at(-1), tracks[0].at(-1)], 2, .06);
    } else {
      const counts = [Math.floor(n / 2), Math.ceil(n / 2)], groups = [];
      for (let group = 0; group < 2; group++) {
        const count = counts[group], ids = [], cx = group ? .47 : -.47;
        for (let i = 0; i < count; i++) {
          const t = i / count * 4, side = Math.floor(t), fraction = t - side;
          const corners = [[-.25, -.50], [.25, -.50], [.25, .50], [-.25, .50]];
          const a = corners[side], b = corners[(side + 1) % 4];
          ids.push(add(cx + a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction,
            { motion: 'latch', axisX: 1, axisY: 0, direction: group ? -1 : 1 }));
        }
        cycle(ids); if (count > 4) connect(ids[0], ids[Math.floor(count / 2)], 'thread');
        panel(ids, group + 1, .065); groups.push(ids);
      }
      // This single link is a genuine bridge: removing it separates the zones.
      connect(groups[0][Math.floor(counts[0] / 4)], groups[1][Math.floor(counts[1] * 3 / 4)]);
    }
  }

  const emitted = points.map(p => helpers.node(p.x, p.y, p.options));
  for (const link of links.values()) helpers.edge(emitted[link.a], emitted[link.b], link.kind);
  for (const panel of panels) helpers.surface(panel.ids.map(id => emitted[id]), panel.tone, panel.alpha);
  return true;
}
