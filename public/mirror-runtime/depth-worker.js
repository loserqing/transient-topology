import * as ort from './ort/ort.webgpu.min.mjs';
import { normalizeDepth, packDepthInput } from './depth-math.js';

ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
let mode, runBound, session, range, canvas, ctx, pixels;
self.onmessage = async ({ data }) => {
  let input, outputs, bitmap=data.bitmap;
  try {
    if (data.type === 'init') {
      mode=['bound','capture'].includes(data.mode)?data.mode:'standard';
      session = await ort.InferenceSession.create('/models/depth-small-fp16.onnx',
        { executionProviders: ['webgpu'], graphOptimizationLevel: 'all',
          ...(mode==='standard'?{}:{preferredOutputLocation:'gpu-buffer',enableGraphCapture:mode==='capture'}) });
      self.postMessage({ type: 'ready', mode, inputs: session.inputNames, outputs: session.outputNames });
      return;
    }
    if (data.type === 'reset') { range = null; return; }
    if (data.type !== 'infer') return;
    const start = performance.now();
    const { id, width, height } = data;
    if(!canvas || canvas.width!==width || canvas.height!==height){
      canvas=new OffscreenCanvas(width,height);
      ctx=canvas.getContext('2d',{willReadFrequently:true});
      pixels=new Float32Array(3*width*height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height); bitmap.close();
    bitmap=null;
    const rgba = ctx.getImageData(0, 0, width, height).data;
    packDepthInput(rgba,pixels);
    const prepared=performance.now();
    let raw,dims;
    if(mode==='standard'){
      input = new ort.Tensor('float32', pixels, [1, 3, height, width]);
      outputs = await session.run({ [session.inputNames[0]]: input });
      const tensor = outputs[session.outputNames[0]];
      raw = await tensor.getData();
      dims = tensor.dims;
    }else{
      runBound??=await (await import('./depth-binding.js')).bindDepth(ort,session,width,height);
      raw=await runBound(pixels);
      dims=[1,height,width];
    }
    const readBack=performance.now();
    if (!(raw instanceof Float32Array)) throw Error('Unexpected depth tensor');
    const normalized = normalizeDepth(raw, range); range = normalized.range;
    self.postMessage({ type: 'depth', id, depth: normalized.depth, width: dims.at(-1), height: dims.at(-2),
      elapsed: performance.now() - start,prepMs:prepared-start,runMs:readBack-prepared,postMs:performance.now()-readBack }, [normalized.depth.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error.message || error) });
  } finally {
    bitmap?.close();input?.dispose();
    for(const output of Object.values(outputs||{}))output.dispose();
  }
};
