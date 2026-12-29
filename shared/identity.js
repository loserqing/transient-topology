import { descriptorOf } from './face-mapping.js';

const COLORS = ['#43c8da', '#f6bc54', '#b98aff', '#ff6685', '#36ebc6', '#579ef1'];
// Round-scoped tracking, not facial recognition. One number follows capture,
// preview and admission; a repeated visitor gets a new number each time.
export function identityFor(id = '') {
  const serial = Number(String(id).match(/(\d+)$/)?.[1]) || 0;
  return { serial, label: String(serial).padStart(3, '0'), color: COLORS[(Math.max(1, serial) - 1) % COLORS.length] };
}

export function identityMotif(face = []) {
  const descriptor = descriptorOf(face);
  return { valid: descriptor.observed, ratio: descriptor.ratio,
    points: descriptor.observed ? Array.from({ length: 8 }, (_, i) => descriptor.outline[Math.floor(i * face.length / 8)]) : [] };
}
