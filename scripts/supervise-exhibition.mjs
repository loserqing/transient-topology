import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createConnection} from 'node:net';
import {SupervisorPolicy,responsiveHealth} from './supervisor-policy.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const port=process.env.PORT||'18130',host=process.env.HOST||'127.0.0.1';
const address=`http://${host}:${port}/api/health`;
const policy=new SupervisorPolicy(),stopping=new AbortController();
let child=null,killTimer=null,terminating=null;
function terminate(){
  if(!child||child.exitCode!==null||terminating===child)return;
  const target=child;target.kill('SIGTERM');
  terminating=target;
  clearTimeout(killTimer);
  killTimer=setTimeout(()=>{if(target.exitCode===null)target.kill('SIGKILL');},12000);
}
function stop(){if(stopping.signal.aborted)return;stopping.abort();terminate();}
process.on('SIGINT',stop);process.on('SIGTERM',stop);

// Refuse to supervise a second server on an occupied port; never terminate it.
const occupied=await new Promise(resolve=>{
 const socket=createConnection({host,port:Number(port)});
 const done=value=>{socket.destroy();resolve(value);};
 socket.once('connect',()=>done(true));socket.once('error',()=>done(false));socket.setTimeout(2000,()=>done(true));
});
if(occupied){console.error(`端口 ${port} 已被占用，请先停止旧服务。`);process.exit(1);}

while(!stopping.signal.aborted){
 child=spawn(process.execPath,['server/index.js'],{cwd:root,env:process.env,stdio:'inherit'});
 const current=child;
 let healthBusy=false;
 const check=setInterval(async()=>{
   if(healthBusy||stopping.signal.aborted||current.exitCode!==null)return;
   healthBusy=true;
   try{
     const response=await fetch(address,{signal:AbortSignal.timeout(6000)});
     const health=response.ok?await response.json():null;
     if(child!==current||stopping.signal.aborted)return;
     if(policy.health(responsiveHealth(health,current.pid),Date.now())){console.error('展览服务连续失去响应或创作清理超时，正在自动重启。');terminate();}
   }catch{if(child===current&&!stopping.signal.aborted&&policy.health(false,Date.now())){console.error('展览服务连续失去响应，正在自动重启。');terminate();}}
   finally{healthBusy=false;}
 },10000);
 const result=await new Promise(resolve=>{current.once('exit',(code,signal)=>resolve({code,signal}));current.once('error',error=>resolve({error:error.message}));});
 clearInterval(check);clearTimeout(killTimer);child=null;terminating=null;
 if(stopping.signal.aborted)break;
 const wait=policy.retryDelay();
 console.error(`展览服务已退出（${result.error||result.signal||result.code}），${wait/1000}秒后恢复。`);
 await delay(wait,undefined,{signal:stopping.signal}).catch(()=>{});
}
clearTimeout(killTimer);
