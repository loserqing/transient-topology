import { WorkState, TAU, randomFrom, frame, node, edge, ellipse } from './math.js';

/** Hand-written reference class: four eccentric assemblies around an open hub. */
export class OrbitWork extends WorkState {
  constructor(options = {}) {
    super(options);
    this.configure();
    this.update({ time: 0 });
  }

  configure() {
    const random = randomFrom(this.seed);
    this.offset = random() * TAU;
    this.axes = Array.from({ length: 4 }, (_, i) => ({
      angle: i * TAU / 4 + this.offset + (random() - 0.5) * 0.22,
      radius: 0.31 + random() * 0.13,
      reach: 0.24 + random() * 0.10,
      speed: (0.16 + random() * 0.13) * (i % 2 ? -1 : 1),
      phase: random() * TAU,
      flatten: 0.57 + random() * 0.28,
    }));
  }

  update(input = {}) {
    this.setClock(input);
    const target = frame();
    const t = this.clock;
    const origin = this.force({ x: 0, y: 0 }, 0.12);
    node(target, 'hub', origin, { r: 0.093, rings: 4, tone: 0 });
    target.orbits.push({ x: origin.x, y: origin.y, rx: 0.14, ry: 0.14 });

    this.axes.forEach((axis, i) => {
      const tilt = axis.angle + Math.sin(t * 0.065 + i) * 0.10;
      const center = this.force(ellipse(0, 0, axis.radius, axis.radius, tilt), 0.4);
      const axisId = node(target, `axis-${i}`, center, {
        r: 0.066 + (i % 2) * 0.016, rings: 4, tone: i === 1 ? 1 : 0,
      });
      edge(target, 'hub', axisId);
      target.orbits.push({
        x: center.x, y: center.y, rx: axis.reach,
        ry: axis.reach * axis.flatten, rotation: tilt + 0.42,
      });
      for (let j = 0; j < 4; j += 1) {
        const angle = t * axis.speed + axis.phase + j * TAU / 4;
        const position = ellipse(center.x, center.y, axis.reach,
          axis.reach * axis.flatten, angle, tilt + 0.42);
        const satellite = node(target, `sat-${i}-${j}`, this.force(position, j / 5), {
          r: j === 0 ? 0.052 : 0.023 + j * 0.004,
          rings: j === 0 ? 3 : 2,
          tone: j === 0 ? (i % 2 ? 2 : 1) : 0,
        });
        edge(target, axisId, satellite, j % 2 ? 'thread' : 'rod');
      }
      edge(target, `sat-${i}-1`, `sat-${i}-2`, 'thread');
      target.ports.push(`sat-${i}-0`);
    });

    for (let i = 0; i < 4; i += 1) {
      const angle = this.offset + i * TAU / 4 + t * 0.037;
      const guide = this.force(ellipse(0, 0, 0.80, 0.72, angle), 0.8);
      node(target, `guide-${i}`, guide, { r: 0.015, rings: 1, tone: 0 });
      edge(target, `sat-${i}-2`, `guide-${i}`, 'thread');
    }
    target.surfaces.push(
      { ids: ['sat-0-0', 'sat-1-1', 'hub', 'sat-0-2'], tone: 1, alpha: 0.13 },
      { ids: ['sat-1-2', 'sat-2-0', 'sat-2-1', 'axis-1'], tone: 2, alpha: 0.09 },
      { ids: ['axis-3', 'sat-3-0', 'sat-0-3', 'hub'], tone: 3, alpha: 0.13 },
    );
    this.addInherited(target, 'hub');
    this.currentFrame = target;
  }
}

export default OrbitWork;
