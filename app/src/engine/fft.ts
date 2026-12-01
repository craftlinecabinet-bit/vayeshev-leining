// In-place iterative radix-2 complex FFT with cached tables. Pure TypeScript, no DOM.
// The first two stages are done together as a multiply-free radix-4 pass, and the twiddles of
// each later stage are stored contiguously, which roughly halves the time of a naive version.

export interface FFT {
  n: number;
  /** Forward transform of (re, im) in place. */
  forward(re: Float64Array, im: Float64Array): void;
  /** Inverse transform in place, scaled by 1/n. */
  inverse(re: Float64Array, im: Float64Array): void;
}

const cache = new Map<number, FFT>();

export function getFFT(n: number): FFT {
  const hit = cache.get(n);
  if (hit) return hit;
  if (n < 4 || (n & (n - 1)) !== 0) throw new Error('FFT size must be a power of two, at least 4');
  let bits = 0;
  while (1 << bits < n) bits++;
  // Bit-reversal swap pairs.
  const swaps: number[] = [];
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    if (r > i) swaps.push(i, r);
  }
  const sw = Int32Array.from(swaps);
  // Twiddles for stages of size 8, 16, ..., n, stored one stage after another.
  const twR = new Float64Array(n);
  const twI = new Float64Array(n);
  const stageOff: number[] = [];
  let off = 0;
  for (let size = 8; size <= n; size <<= 1) {
    stageOff.push(off);
    const half = size >> 1;
    for (let k = 0; k < half; k++) {
      twR[off + k] = Math.cos((2 * Math.PI * k) / size);
      twI[off + k] = -Math.sin((2 * Math.PI * k) / size);
    }
    off += half;
  }

  function run(re: Float64Array, im: Float64Array, inv: boolean): void {
    for (let s = 0; s < sw.length; s += 2) {
      const i = sw[s], j = sw[s + 1];
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
    // Stages 1 and 2 as one radix-4 butterfly (twiddles are 1 and -i, or +i for the inverse).
    for (let a = 0; a < n; a += 4) {
      const r0 = re[a], i0 = im[a], r1 = re[a + 1], i1 = im[a + 1];
      const r2 = re[a + 2], i2 = im[a + 2], r3 = re[a + 3], i3 = im[a + 3];
      const s0r = r0 + r1, s0i = i0 + i1, d0r = r0 - r1, d0i = i0 - i1;
      const s1r = r2 + r3, s1i = i2 + i3, d1r = r2 - r3, d1i = i2 - i3;
      // multiply d1 by -i (forward) or +i (inverse)
      const tr = inv ? -d1i : d1i;
      const ti = inv ? d1r : -d1r;
      re[a] = s0r + s1r; im[a] = s0i + s1i;
      re[a + 2] = s0r - s1r; im[a + 2] = s0i - s1i;
      re[a + 1] = d0r + tr; im[a + 1] = d0i + ti;
      re[a + 3] = d0r - tr; im[a + 3] = d0i - ti;
    }
    const sgn = inv ? -1 : 1;
    let st = 0;
    for (let size = 8; size <= n; size <<= 1, st++) {
      const half = size >> 1;
      const o = stageOff[st];
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = twR[o + k];
          const wi = sgn * twI[o + k];
          const a = start + k;
          const b = a + half;
          const br = re[b], bi = im[b];
          const xr = br * wr - bi * wi;
          const xi = br * wi + bi * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }

  const fft: FFT = {
    n,
    forward(re, im) { run(re, im, false); },
    inverse(re, im) {
      run(re, im, true);
      const s = 1 / n;
      for (let i = 0; i < n; i++) { re[i] *= s; im[i] *= s; }
    },
  };
  cache.set(n, fft);
  return fft;
}
