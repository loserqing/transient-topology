// Opt-in wire views. The unscoped API remains the full diagnostic/export view.
export function screenState(state, params) {
  const screen = params.get('view');
  if (!['a', 'b', 'c', 'admin'].includes(screen)) return state;
  const {version, stateRevision, serverTime, worldEpoch, worldRevision, config,
    running, worldPaused, phase, error, screens, job} = state;
  const common = {version, stateRevision, serverTime, worldEpoch, worldRevision, config,
    running, worldPaused, phase, error, screens, job: job ? {id: job.id} : null};
  if (screen === 'a') return {...common, cooldownUntil: state.cooldownUntil, cameraRevision: state.cameraRevision,
    roles: Object.fromEntries(Object.entries(state.roles).map(([id, {status}]) => [id, {status}])),
    inference: {busy: state.inference.busy}};
  if (screen === 'b') return {...common, job: job ? {id: job.id, face: job.face} : null,
    roles: state.roles, messages: state.messages, pendingCapture: state.pendingCapture, pendingPreview: state.pendingPreview};
  if (screen === 'c') {
    const same = params.get('epoch') === String(worldEpoch) && params.get('revision') === String(worldRevision);
    return {...common, ...(same ? {worldUnchanged: true} : {world: state.world}),
      pendingAdmission: state.pendingAdmission, lastAdmission: state.lastAdmission};
  }
  const items = state.world?.items || [];
  return {...common, residentCount: items.filter(x => x.phase === 'birth' || x.phase === 'active').length,
    occupied: items.some(x => x.phase !== 'archived'), completed: state.completed, roles: state.roles,
    messages: state.messages.filter(x => x.kind === 'text' && x.text).slice(-1),
    presence: state.presence, nextIdleAt: state.nextIdleAt, inference: {busy: state.inference.busy},
    lastAdmission: state.lastAdmission};
}
