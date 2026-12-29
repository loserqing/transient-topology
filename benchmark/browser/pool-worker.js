import {createArtworkEngine} from '../../src/runtime/artwork-engine.js';

let engines;
self.onmessage=({data})=>{
  engines??=data.map(()=>createArtworkEngine());
  self.postMessage(data.map((request,i)=>engines[i](request)));
};
