import {DEFAULT_CONFIG} from '../shared/roles.js';

/** A process start opens a fresh development exhibition, not a new archive.
 * Keep monotonic artifact numbering and the operator's run/stop preferences.
 * Apply only at session boundaries, never while a screen reconnects. */
export function newExhibitionSession(saved = {}) {
  if(!saved || typeof saved !== 'object' || Array.isArray(saved))throw Error('保存的展览状态无效');
  const epoch=saved.worldEpoch ?? 0;
  if(!Number.isSafeInteger(epoch) || epoch<0 || epoch>=Number.MAX_SAFE_INTEGER)throw Error('世界版本无法安全递增');
  return {...structuredClone(saved),world:null,worldSummary:null,latestArtifact:null,
    pendingAdmission:null,lastAdmission:null,completed:0,worldEpoch:epoch+1};
}

/** Exhibition timing and rendering budgets belong to the application.
 * Preserve an operator's explicit stop across restarts, not old tuning fields. */
export function exhibitionProfile(saved = {}, {rehearsal = false} = {}) {
  const stopped = saved.running === false && saved.worldPaused === true && saved.config?.idleEnabled === false;
  return {...DEFAULT_CONFIG, mode: rehearsal ? 'rehearsal' : 'live', idleEnabled: !stopped};
}
