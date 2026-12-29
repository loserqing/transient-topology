// One session per worker. Keep both ORT tensor addresses stable for graph replay.
// A still consumes CPU depth for light occlusion, so include the GPU readback.
export async function bindDepth(ort, session, width, height) {
  const device=await ort.env.webgpu.device;
  const bytes=width*height*4;
  const usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
  const source=device.createBuffer({size:3*bytes,usage});
  const target=device.createBuffer({size:bytes,usage});
  const staging=device.createBuffer({size:bytes,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  const tensor=(buf,dims)=>ort.Tensor.fromGpuBuffer(buf,{dataType:'float32',dims});
  const feeds={[session.inputNames[0]]:tensor(source,[1,3,height,width])};
  const fetches={[session.outputNames[0]]:tensor(target,[1,height,width])};
  return async pixels=>{
    if(pixels.byteLength!==3*bytes)throw Error('Depth input shape changed');
    device.queue.writeBuffer(source,0,pixels);
    await session.run(feeds,fetches);
    const encoder=device.createCommandEncoder();
    encoder.copyBufferToBuffer(target,0,staging,0,bytes);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    try{return new Float32Array(staging.getMappedRange().slice(0));}
    finally{staging.unmap();}
  };
}
