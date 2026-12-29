// A receives no text, images or face data from B. The cue follows DOM insertion,
// which can lag generation while a capture or preview is held on screen.
export function openRoleLights() {
  return typeof BroadcastChannel === 'function' ? new BroadcastChannel('transient-topology-role-v1') : null;
}

export function visibleRole(cue, state, now) {
  const owner = state?.screens?.b;
  if (!cue || !owner?.online || !owner.visible || owner.clientId !== cue.clientId ||
      state.worldEpoch !== cue.epoch || !Number.isFinite(cue.at) || now < cue.at ||
      now - cue.at > 1100 || !Object.hasOwn(state.roles || {}, cue.role)) return null;
  return cue.role;
}
