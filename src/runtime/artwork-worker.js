import { createArtworkEngine } from './artwork-engine.js';

const handle = createArtworkEngine();
self.onmessage = ({data}) => self.postMessage(handle(data));
