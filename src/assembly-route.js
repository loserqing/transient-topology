/** Ports can move, but the elbow orientation belongs to the fixed mounts.
 * A near-diagonal mechanism must not flip its wiring every animation frame. */
export function assemblyRoute(aPort, bPort, aMount, bMount) {
  if (Math.abs(bMount.x - aMount.x) >= Math.abs(bMount.y - aMount.y)) {
    const x = (aPort.x + bPort.x) / 2;
    return [aPort, { x, y: aPort.y }, { x, y: bPort.y }, bPort];
  }
  const y = (aPort.y + bPort.y) / 2;
  return [aPort, { x: aPort.x, y }, { x: bPort.x, y }, bPort];
}

/** The host marks are part of the controlled mechanism, not a second clock. */
export function mechanismClock(world, item) {
  return world.permitState(item.id).motionTime;
}
