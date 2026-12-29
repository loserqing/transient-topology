/** A local display fault can expose pigment on named works and their incident
 * links without changing any geometry, movement or the rest of the material. */
export function materialFor(state, ...ids) {
  if (state.visualStyle !== 'mono') return state.visualStyle;
  return ids.some(id => state.pigmentIds?.has(id)) ? state.pigmentStyle || 'original' : 'mono';
}
