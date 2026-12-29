import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {screenState} from './screen-state.js';
import {Coordinator,wireArtifact} from './coordinator.js';
import {nativeQuota} from './quota.js';
import {Ollama} from './ollama.js';
import {Store} from './store.js';
import {exhibitionProfile,newExhibitionSession} from './profile.js';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const PORT=Number(process.env.PORT||18130),HOST=process.env.HOST||'127.0.0.1';
const dev=process.argv.includes('--dev');
const store=new Store(resolve(process.env.ART_DATA_DIR||join(ROOT,'data')));
const previousSession=await store.load();
const freshSession=newExhibitionSession(previousSession);
if(previousSession.world || previousSession.latestArtifact || previousSession.pendingAdmission)await store.checkpoint(previousSession);
await store.save(freshSession);
const llm=new Ollama(),coordinator=await new Coordinator({store,llm,quotaRunner:nativeQuota}).init();
const loopDelay=monitorEventLoopDelay({resolution:40});loopDelay.enable();
coordinator.config=exhibitionProfile(coordinator.persisted(),{rehearsal:process.env.ART_REHEARSAL==='1'});
await coordinator.save();
const vite=dev?await (await import('vite')).createServer({root:ROOT,server:{middlewareMode:true},appType:'mpa'}):null;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.wasm':'application/wasm','.onnx':'application/octet-stream','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'};
function json(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
async function body(req){let text='';for await(const part of req){text+=part;if(text.length>3000000)throw Error('请求超过3MB预算');}return text?JSON.parse(text):{};}
function fixtureFace(seed){return Array.from({length:32},(_,i)=>{const a=i*Math.PI/16-Math.PI/2;return{x:Math.cos(a)*(.45+.025*Math.sin(a*3+seed)),y:Math.sin(a)*.64};});}
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost');
    if(req.method==='POST'&&req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return json(res,{error:'只接受本展览页面的控制请求'},403);
    if(url.pathname==='/api/events'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});
      const send=(kind,value)=>{if(res.destroyed)return;
        if(kind==='state')value=screenState(value,url.searchParams);
        else if(url.searchParams.get('view')==='a')return;
        res.write(`event: ${kind}\ndata: ${JSON.stringify(value)}\n\n`);if(res.writableLength>3000000)res.destroy();};
      send('state',coordinator.state());coordinator.listeners.add(send);const timer=setInterval(()=>res.write(': keepalive\n\n'),15000);
      req.on('close',()=>{clearInterval(timer);coordinator.listeners.delete(send);});return;
    }
    if(url.pathname==='/api/state')return json(res,screenState(coordinator.state(),url.searchParams));
    if(url.pathname==='/api/health'){
      const memory=process.memoryUsage();
      const metrics={pid:process.pid,uptimeSeconds:Math.round(process.uptime()),memory,
        eventLoopDelayMs:{mean:Number.isFinite(loopDelay.mean)?Math.round(loopDelay.mean/1e6):0,max:Math.round(loopDelay.max/1e6)},
        eventStreams:coordinator.listeners.size,worldEpoch:coordinator.worldEpoch,
        roundAgeSeconds:coordinator.job?Math.round((Date.now()-coordinator.job.startedAt)/1000):0,
        roundDeadlineSeconds:coordinator.config.roundTimeoutSec,
        inferenceBusy:!!llm.active,messages:coordinator.messages.length,images:coordinator.images.size};
      loopDelay.reset();return json(res,metrics);
    }
    if(url.pathname==='/api/models'){try{return json(res,{models:await llm.models(),online:true});}catch(error){return json(res,{models:[],online:false,error:error.message});}}
    if(url.pathname==='/api/artifacts'&&req.method==='GET')return json(res,{artifacts:await store.listArtifacts()});
    if(/^\/api\/artifacts\/work-\d+$/.test(url.pathname)){
      const id=url.pathname.split('/').at(-1);
      const preview=url.searchParams.get('view')==='preview';
      const artifact=preview&&coordinator.latestArtifact?.id===id?coordinator.latestArtifact:await store.readArtifact(id);
      return json(res,preview?wireArtifact(artifact):artifact);
    }
    if(/^\/api\/images\/round-\d+$/.test(url.pathname)){const record=coordinator.images.get(url.pathname.split('/').at(-1));if(!record)return json(res,{error:'本次截图已释放'},404);res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store'});res.end(Buffer.from(record.data.split(',')[1],'base64'));return;}
    if(url.pathname==='/api/export'){res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="transient-topology-world.json"'});res.end(JSON.stringify(coordinator.persisted(),null,2));return;}
    if(req.method==='POST'&&url.pathname.startsWith('/api/')){
      const input=await body(req);let result;
      switch(url.pathname){
        case '/api/screens/heartbeat':result=coordinator.heartbeat(input);break;
        case '/api/screens/leave':coordinator.leave(input);result={ok:true};break;
        case '/api/presence':result=coordinator.presence(input);break;
        case '/api/observation':result=await coordinator.accept(input);break;
        case '/api/admin/config':result=await coordinator.setConfig(input);break;
        case '/api/admin/control':result=screenState(await coordinator.control(input.action),url.searchParams);break;
        case '/api/admin/simulate':result=await coordinator.accept({face:fixtureFace(coordinator.serial+1),measurements:{source:'synthetic',contourPoints:32,widthHeightRatio:.7},capturedAt:Date.now()},{synthetic:true});break;
        case '/api/chat/presented':result=coordinator.previewPresented(input);break;
        case '/api/chat/captured':result=coordinator.capturePresented(input);break;
        case '/api/world/snapshot':result=await coordinator.snapshot(input);break;
        case '/api/world/ack':result=await coordinator.acknowledge(input);break;
        case '/api/world/reject':result=coordinator.reject(input);break;
        default:return json(res,{error:'接口不存在'},404);
      }return json(res,result);
    }
    if(url.pathname.startsWith('/api/'))return json(res,{error:'接口不存在'},404);
    if(vite)return vite.middlewares(req,res,()=>{res.writeHead(404);res.end('Not found');});
    const base=join(ROOT,'dist');let pathname=decodeURIComponent(url.pathname);if(pathname==='/')pathname='/index.html';if(['/a','/b','/c','/admin'].includes(pathname))pathname+='.html';
    const file=resolve(base,'.'+pathname);if(!file.startsWith(base+sep))return json(res,{error:'无效路径'},403);
    const info=await stat(file);if(!info.isFile())return json(res,{error:'页面不存在'},404);
    res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':pathname.startsWith('/assets/')?'public, max-age=86400':'no-cache'});res.end(await readFile(file));
  }catch(error){if(!res.headersSent)json(res,{error:error.code==='ENOENT'?'记录不存在':error.message},error.code==='ENOENT'?404:409);else res.end();}
});
let ticking=false;const tick=setInterval(async()=>{if(ticking)return;ticking=true;try{await coordinator.tick();}catch(error){console.error(error);}finally{ticking=false;}},1000);
server.listen(PORT,HOST,()=>console.log(`暂态拓扑 · http://${HOST}:${PORT}/admin.html · ${dev?'开发':'展览'}服务`));
async function shutdown(){clearInterval(tick);loopDelay.disable();coordinator.controller?.abort();coordinator.idleController?.abort();llm.cancel();for(const cb of coordinator.listeners)coordinator.listeners.delete(cb);await coordinator.roundPromise;await coordinator.save();await llm.unload();await vite?.close();server.close();server.closeAllConnections();}
process.once('SIGINT',()=>{void shutdown().finally(()=>process.exit(0));});process.once('SIGTERM',()=>{void shutdown().finally(()=>process.exit(0));});
