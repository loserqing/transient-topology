const clamp = value => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

export function normalizeDepth(data, previousRange = null) {
  const scratch = new Float64Array(Math.ceil(data.length / 8));
  let count = 0;
  for (let i = 0; i < data.length; i += 8) if (Number.isFinite(data[i])) scratch[count++] = data[i];
  const samples = scratch.subarray(0, count).sort();
  if (!samples.length) throw Error('Depth output contains no finite values');
  const lo = samples[Math.floor(samples.length * 0.02)];
  const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.98))];
  const range = previousRange ? previousRange.map((v, i) => v * 0.65 + [lo, hi][i] * 0.35) : [lo, hi];
  const span = Math.max(range[1] - range[0], 1e-5);
  const depth = new Float32Array(data.length);
  for (let i = 0; i < depth.length; i++) depth[i] = clamp((data[i] - range[0]) / span);
  return { depth, range };
}

// Eight-bit input has only 256 possible values per channel.
const [red, green, blue] = [[.485,.229],[.456,.224],[.406,.225]].map(([mean, std]) =>
  Float32Array.from({length:256}, (_, value) => (value / 255 - mean) / std));

export function packDepthInput(rgba, out) {
  const plane = rgba.length / 4;
  for (let i = 0, j = 0; i < plane; i++, j += 4) {
    out[i] = red[rgba[j]];
    out[i + plane] = green[rgba[j+1]];
    out[i + 2*plane] = blue[rgba[j+2]];
  }
}
