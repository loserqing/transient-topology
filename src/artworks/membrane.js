import { WorkState, TAU, randomFrom, frame, node, edge, ellipse } from './math.js';

/** Hand-written reference class: a breathing envelope suspended from three organs. */
export class MembraneWork extends WorkState {
  constructor(options = {}) {
    super(options);
    this.configure();
    this.update({ time: 0 });
  }

  configure() {
    const random = randomFrom(this.seed);
    this.offset = random() * TAU;
    this.lobes = Array.from({ length: 3 }, (_, i) => ({
      angle: this.offset + i * TAU / 3,
      phase: random() * TAU,
      speed: (0.13 + random() * 0.075) * (i === 1 ? -1 : 1),
      radius: 0.30 + random() * 0.08,
    }));
    this.envelope = Array.from({ length: 12 }, () => 0.64 + random() * 0.16);
  }

  update(input = {}) {
    this.setClock(input);
    const target = frame();
    const t = this.clock;
    node(target, 'nucleus', this.force({ x: 0, y: 0 }, 0.15), {
      r: 0.063, rings: 4, tone: 0,
    });

    const envelopeIds = [];
    for (let i = 0; i < 12; i += 1) {
      const angle = this.offset + i * TAU / 12 + Math.sin(t * 0.08 + i * 0.33) * 0.10;
      const pulse = 1 + Math.sin(t * 0.19 + i * 0.76) * 0.075;
      const point = ellipse(0, 0, this.envelope[i] * pulse,
        this.envelope[i] * pulse * 0.83, angle);
      const id = node(target, `rim-${i}`, this.force(point, 0.3 + (i % 3) * 0.3), {
        r: i % 3 === 0 ? 0.036 : 0.015,
        rings: i % 3 === 0 ? 3 : 1,
        tone: i % 3 === 0 ? 2 : 0,
      });
      envelopeIds.push(id);
      edge(target, id, `rim-${(i + 1) % 12}`, 'thread');
      if (i % 3 === 0) target.ports.push(id);
    }
    target.surfaces.push({ ids: envelopeIds, tone: 2, alpha: 0.065 });

    this.lobes.forEach((lobe, i) => {
      const tilt = lobe.angle + Math.sin(t * 0.09 + i) * 0.12;
      const center = this.force(ellipse(0, 0, lobe.radius, lobe.radius * 0.8, tilt), 0.3);
      const organId = node(target, `organ-${i}`, center, {
        r: 0.074 + i * 0.012, rings: 4, tone: i === 0 ? 1 : 0,
      });
      edge(target, 'nucleus', organId);
      target.orbits.push({
        x: center.x, y: center.y, rx: 0.19, ry: 0.125, rotation: tilt + Math.PI / 2,
      });

      const knots = [];
      for (let j = 0; j < 3; j += 1) {
        const angle = t * lobe.speed + lobe.phase + j * TAU / 3;
        const knot = ellipse(center.x, center.y, 0.19, 0.125, angle, tilt + Math.PI / 2);
        const knotId = node(target, `knot-${i}-${j}`, this.force(knot, 0.45), {
          r: j === 0 ? 0.043 : 0.022, rings: j === 0 ? 3 : 2,
          tone: j === 0 ? 1 : 0,
        });
        knots.push(knotId);
        edge(target, organId, knotId, j === 0 ? 'rod' : 'thread');
        edge(target, knotId, `rim-${(i * 4 + j) % 12}`, 'thread');
      }
      target.surfaces.push({
        ids: [knots[0], `rim-${i * 4}`, `rim-${i * 4 + 1}`, knots[1], knots[2]],
        tone: i === 1 ? 2 : 1,
        alpha: 0.13,
      });
    });
    this.addInherited(target, 'nucleus');
    this.currentFrame = target;
  }
}

export default MembraneWork;
