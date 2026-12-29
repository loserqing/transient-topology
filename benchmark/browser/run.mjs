// Isolated Chrome profile, only benchmark fixtures and runtime assets. No exhibition server.
import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {randomUUID} from 'node:crypto';

const test=process.argv[2];
if(!['depth','pool','sound'].includes(test)) throw Error('Choose depth, pool or sound');
const profile=await mkdtemp(join(tmpdir(),'topology-bench-'));
const token=randomUUID();
const result=Promise.withResolvers();
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/'+token && req.method==='POST'){
    let text='';
    for await(const chunk of req) text+=chunk;
    res.end('ok'); result.resolve(text); return;
  }
  if(path==='/'+token){
    res.setHeader('Content-Type','text/html');
    res.end(`<script type="module">
    try {
      const {run}=await import('/benchmark/browser/${test}.js');
      await fetch(location.pathname,{method:'POST',body:JSON.stringify({ua:navigator.userAgent,data:await run()})});
    } catch(e) {
      await fetch(location.pathname,{method:'POST',body:JSON.stringify({error:String(e),stack:e.stack})});
    }
    </script>`); return;
  }
  const mime={'.js':'text/javascript','.mjs':'text/javascript','.onnx':'application/octet-stream','.wasm':'application/wasm','.wav':'audio/wav'}[extname(path)];
  if(!mime || !/^\/(src|shared|benchmark\/browser|mirror-runtime|models|audio)\/[\w./-]+$/.test(path)||path.includes('..')){
    res.writeHead(404).end();return;
  }
  res.setHeader('Content-Type',mime);
  const file=/^\/(mirror-runtime|models|audio)\//.test(path)?'public'+path:'.'+path;
  createReadStream(file).on('error',()=>res.writeHead(404).end()).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const timer=setTimeout(()=>result.reject(Error('Benchmark timed out')),150000);
const child=spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
   '--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port+'/'+token],{stdio:'ignore'});
child.once('error',result.reject);
const exited=new Promise(resolve=>child.once('close',()=>{resolve();result.reject(Error('Browser closed'));}));
try {
  const output=JSON.parse(await result.promise);
  console.log(JSON.stringify(output,null,2));
  if(output.error||output.data?.runs?.some(run=>run.error||run.maxDiff>1e-5))process.exitCode=1;
} finally {
  clearTimeout(timer);server.close();server.closeAllConnections();child.kill('SIGTERM');
  await exited;await rm(profile,{recursive:true,force:true,maxRetries:3});
}
