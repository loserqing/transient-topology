/** The same visible node position is used by drawing and external ports. */
export function dissolvedNodePosition(node, index, dissolve = 0) {
  const amount = Math.max(0, Math.min(1, dissolve)) ** 2;
  return {
    x: node.x + amount * (node.x * .7 + Math.sin(index * 2.4) * .32),
    y: node.y + amount * (node.y * .5 + Math.cos(index * 2.4) * .28),
  };
}

export function visiblePortPosition(frame, id, dissolve = 0) {
  const index = frame.nodes.findIndex(node => node.id === id);
  return index < 0 ? { x: 0, y: 0 } : dissolvedNodePosition(frame.nodes[index], index, dissolve);
}

/** One synchronous paint owns these lookups. Dropping the projector after the
 * paint also drops its caches, so changing geometry or mounts needs no global
 * invalidation and retired works cannot accumulate here. */
export function createFrameProjection(layout) {
  const transforms = new WeakMap();
  function forItem(item) {
    const mount = layout.mounts?.get(item.id) || item;
    let transform = transforms.get(mount);
    if (!transform) {
      const c = Math.cos(mount.rotation), s = Math.sin(mount.rotation);
      transform = point => ({ x: layout.cx + (mount.x + (point.x * c - point.y * s) * mount.scale) * layout.unit,
        y: layout.cy + (mount.y + (point.x * s + point.y * c) * mount.scale) * layout.unit });
      transforms.set(mount, transform);
    }
    return transform;
  }
  function port(frame, item, connectionId, boundPort, dissolve = 0) {
    let id = boundPort;
    if (!id) {
      let hash = item.seed;
      for (const char of connectionId) hash = Math.imul(hash, 31) + char.charCodeAt(0) | 0;
      const ports = [...frame.ports].sort();
      id = ports[(hash >>> 0) % ports.length];
    }
    return forItem(item)(visiblePortPosition(frame, id, dissolve));
  }
  return { forItem, port };
}
