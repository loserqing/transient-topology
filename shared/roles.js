export const ROLES = Object.freeze([
  {id:'capture',name:'采集',mark:'采',color:'#718e94'},
  {id:'measure',name:'测量',mark:'测',color:'#827f9c'},
  {id:'director',name:'总设计师',mark:'我',color:'#6f9473',self:true},
  {id:'generate',name:'生成',mark:'构',color:'#aa9174'},
  {id:'review',name:'评审',mark:'审',color:'#967a80'},
  {id:'arrange',name:'编排',mark:'编',color:'#7d9290'},
]);
export const ROLE_BY_ID=Object.fromEntries(ROLES.map(role=>[role.id,role]));
export const DEFAULT_CONFIG=Object.freeze({
  mode:'live',chatModel:'qwen3.5:4b',codeModel:'qwen3.5:4b',
  captureIntervalSec:1,stableSec:1.5,cooldownSec:8,idleAfterSec:0,idleIntervalSec:30,
  mirrorFps:30,canvasFps:30,previewFps:18,idleEnabled:true,
  generationTimeoutSec:90,roundTimeoutSec:240,
  designerNote:'保留人的几何痕迹；让结构之间有真实的牵引和依赖；保留空隙，避免连续相似的作品。运动缓慢，有各自的节奏。',
});
