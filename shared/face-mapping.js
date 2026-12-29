const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Geometry of this observation only; never an identity or psychological score.
export function descriptorOf(face = []) {
  if (!face.length) return { observed: false, ratio: 1, outline: [], asymmetry: 0 };
  const xs = face.map(p => p.x), ys = face.map(p => p.y);
  const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
  if (width < 1e-6 || height < 1e-6) throw new Error('人脸几何退化：轮廓宽度或高度为零');
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const scale = Math.max(width, height) / 2;
  const outline = face.map(p => ({ x: (p.x - cx) / scale, y: (p.y - cy) / scale }));
  return { observed: true, ratio: clamp(width / height, .55, 1.5), outline,
    asymmetry: clamp(outline.reduce((sum, p) => sum + p.x, 0) / outline.length, -.2, .2) };
}

export function faceMapping(face, openness = 1) {
  const descriptor = descriptorOf(face);
  // .75 is an authored reference proportion, not a normative face standard.
  // Area-preserving axes make differing proportions legible without allowing
  // extreme observations to break the bounded mechanical geometry.
  const aspect = descriptor.observed ? clamp(descriptor.ratio / .75, .72, 1.5) : 1;
  return { descriptor, scaleX: openness * Math.sqrt(aspect), scaleY: openness / Math.sqrt(aspect),
    contourWeight: .055, asymmetryOffset: descriptor.asymmetry * .06 };
}
