import { CATALOG } from '../artworks/catalog.js';
import { validateGeometry } from '../contract.js';
import { createGeneratedWork } from '../generation/index.js';

const neutralSignals = Object.freeze({ pullX: 0, pullY: 0, coupling: 0, phase: 0 });
function checkedGeometry(artwork, previousTopology) {
  const geometry = validateGeometry(artwork.geometry());
  // Stable identities are needed for host-owned inter-work connections. Movement
  // can change coordinates, but a program cannot silently rename its ports.
  const topology = {
    nodes: geometry.nodes.map((node) => node.id).sort().join('\u0000'),
    ports: geometry.ports.slice().sort().join('\u0000'),
  };
  if (previousTopology && (previousTopology.nodes !== topology.nodes
      || previousTopology.ports !== topology.ports)) {
    throw new Error('Artwork changed node or port identities during its lifetime.');
  }
  return { geometry, topology };
}

function selectClass(kind, allowTestFixtures) {
  const registered = CATALOG.find((entry) => entry.id === kind);
  if (registered) return registered.Class;
  if (!import.meta.env?.DEV || !allowTestFixtures
      || !['test-infinite', 'test-nan'].includes(kind)) {
    throw new Error(`Unregistered artwork class: ${kind}`);
  }
  // The source is fixed and developer-owned; never take executable fixture text
  // from a query string, stored archive, user input or worker message.
  const BaseClass = CATALOG[0].Class;
  return class FaultFixture {
    constructor(options) {
      this.base = new BaseClass(options);
      this.invalid = false;
    }

    update(input) {
      if (input.time > 0 && kind === 'test-infinite') {
        for (;;) { /* Explicit watchdog validation fixture. */ }
      }
      if (input.time > 0 && kind === 'test-nan') this.invalid = true;
      this.base.update(input);
    }

    geometry() {
      const geometry = structuredClone(this.base.geometry());
      if (this.invalid) geometry.nodes[0].x = Number.NaN;
      return geometry;
    }
  };
}

// State belongs to exactly one work, including its independent preview clock.
export function createArtworkEngine() {
  let worldArtwork = null;
  let previewArtwork = null;
  let worldTopology = null;
  let previewTopology = null;

  return request => {
    const requestId = request?.requestId;
    try {
      if (request.type === 'init') {
        if (worldArtwork) throw new Error('Artwork worker was already initialized.');
        const options = { seed: request.seed, inherited: request.inherited || [], face: request.face || [], facialFeatures: request.facialFeatures ?? null, compilerVersion: request.compilerVersion, provenance: request.provenance };
        if (request.kind === 'generated') {
          // The statically imported compiler interprets validated relation data.
          // Neither request.source nor archive source text is ever executable.
          worldArtwork = createGeneratedWork(request.program, structuredClone(options));
          previewArtwork = createGeneratedWork(request.program, structuredClone(options));
        } else {
          const Artwork = selectClass(request.kind, request.allowTestFixtures);
          worldArtwork = new Artwork(structuredClone(options));
          previewArtwork = new Artwork(structuredClone(options));
        }
        worldArtwork.update({ time: 0, dt: 0, signals: neutralSignals });
        previewArtwork.update({ time: 0, dt: 0, signals: neutralSignals });
        const world = checkedGeometry(worldArtwork, null);
        const preview = checkedGeometry(previewArtwork, null);
        worldTopology = world.topology;
        previewTopology = preview.topology;
        return { type: 'ready', requestId, geometry: world.geometry, previewGeometry: preview.geometry };
      }
      if (request.type !== 'step' || !worldArtwork) throw new Error('Artwork worker has no initialized class.');
      worldArtwork.update({ time: request.time, dt: request.dt, signals: request.signals });
      const world = checkedGeometry(worldArtwork, worldTopology);
      let previewGeometry;
      if (request.preview) {
        previewArtwork.update({ time: request.time, dt: request.dt, signals: neutralSignals });
        previewGeometry = checkedGeometry(previewArtwork, previewTopology).geometry;
      }
      return { type: 'frame', requestId, geometry: world.geometry, previewGeometry };
    } catch (error) {
      return { type: 'error', requestId, error: error?.message || String(error) };
    }
  };
}
