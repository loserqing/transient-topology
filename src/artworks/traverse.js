import { WorkState, TAU, randomFrom, frame, node, edge, rotate, squarePosition } from './math.js';

/** Hand-written reference class: a carriage lattice, with offset corner dwells. */
export class TraverseWork extends WorkState {
  constructor(options = {}) {
    super(options);
    this.configure();
    this.update({ time: 0 });
  }

  configure() {
    const random = randomFrom(this.seed);
    this.tilt = (random() - 0.5) * 0.30;
    const centers = [[-0.34, -0.32], [0.33, -0.24], [-0.28, 0.32], [0.36, 0.36]];
    this.tracks = centers.map(([x, y], i) => ({
      x, y,
      width: 0.23 + random() * 0.075,
      height: 0.17 + random() * 0.055,
      speed: (0.027 + random() * 0.020) * (i % 2 ? -1 : 1),
      phase: random(),
      angle: this.tilt + (i % 2 ? 0.15 : -0.08),
    }));
  }

  update(input = {}) {
    this.setClock(input);
    const target = frame();
    const t = this.clock;
    node(target, 'junction', this.force({ x: 0, y: 0 }, 0.2), {
      r: 0.065, rings: 3, shape: 'square', rotation: this.tilt, tone: 0,
    });

    this.tracks.forEach((track, i) => {
      const angle = track.angle + Math.sin(t * 0.05 + i) * 0.06;
      const center = this.force(rotate(track.x, track.y, this.tilt), 0.3);
      const centerId = node(target, `axle-${i}`, center, {
        r: 0.054, rings: 3, shape: 'square', rotation: angle,
        tone: i === 2 ? 1 : 0,
      });
      edge(target, 'junction', centerId, 'thread');

      for (let j = 0; j < 4; j += 1) {
        const x = (j === 0 || j === 3 ? -1 : 1) * track.width;
        const y = (j < 2 ? -1 : 1) * track.height;
        const corner = rotate(x, y, angle);
        node(target, `corner-${i}-${j}`, { x: center.x + corner.x, y: center.y + corner.y }, {
          r: 0.010, rings: 1, tone: 0,
        });
        edge(target, `corner-${i}-${j}`, `corner-${i}-${(j + 1) % 4}`, 'thread');
      }

      const carriage = squarePosition(t * track.speed + track.phase, track.width, track.height);
      const position = rotate(carriage.x, carriage.y, angle);
      const carriageId = node(target, `carriage-${i}`, this.force({
        x: center.x + position.x, y: center.y + position.y,
      }, 0.75), {
        r: 0.074 - i * 0.006, rings: 4, shape: 'square',
        rotation: angle + Math.sin(t * 0.12 + i) * 0.15,
        tone: i % 2 ? 2 : 1,
      });
      edge(target, centerId, carriageId);
      target.ports.push(carriageId);
    });

    edge(target, 'carriage-0', 'carriage-1');
    edge(target, 'carriage-2', 'carriage-3');
    edge(target, 'carriage-1', 'carriage-2', 'thread');
    target.surfaces.push(
      { ids: ['axle-0', 'carriage-0', 'carriage-2', 'axle-2'], tone: 1, alpha: 0.11 },
      { ids: ['axle-1', 'carriage-1', 'carriage-3', 'axle-3'], tone: 2, alpha: 0.08 },
    );
    this.addInherited(target, 'junction');
    this.currentFrame = target;
  }
}

export default TraverseWork;
