// Banded dynamic time warping with a time-stretch penalty and free start/end slack.
// Rows are the reference (Rabbi Fessel), columns are the user. Pure TypeScript.

export interface DTWInput {
  /** Reference rows, N x dim, row-major. */
  a: Float32Array;
  /** User rows, M x dim, row-major. */
  b: Float32Array;
  dim: number;
  /** Weight per dimension of the L1 distance (normalized by their sum). */
  weights: Float32Array;
  /** Pitch change per row in semitones (NaN where unvoiced). */
  aDp: Float32Array;
  bDp: Float32Array;
  /** Weight of the pitch-change term (applied to min(|da-db|, pitchCap) / pitchCap). */
  pitchWeight: number;
  pitchCap: number;
  /** Weight of the voiced/unvoiced mismatch term. */
  voicingWeight: number;
  /** Half-width of the band as a fraction of max(N, M), and its minimum in rows. */
  band: number;
  minBand: number;
  /** Cost added to every horizontal or vertical step (time stretched on one side only). */
  penalty: number;
  /** Rows / columns that may be skipped for free at the start and at the end. */
  slackA: number;
  slackB: number;
}

export interface DTWResult {
  /** Path as parallel arrays of (row, column), from start to end. */
  pa: Int32Array;
  pb: Int32Array;
  /** Local distance at each path step. */
  local: Float32Array;
  /** Mean local distance along the path. */
  meanLocal: number;
}

export function dtw(inp: DTWInput): DTWResult {
  const { a, b, dim, weights, aDp, bDp } = inp;
  const N = a.length / dim;
  const M = b.length / dim;
  if (N < 1 || M < 1) return { pa: new Int32Array(0), pb: new Int32Array(0), local: new Float32Array(0), meanLocal: NaN };
  let wsum = 0;
  for (let k = 0; k < dim; k++) wsum += weights[k];
  const w = new Float64Array(dim);
  for (let k = 0; k < dim; k++) w[k] = weights[k] / wsum;
  const pw = inp.pitchWeight / inp.pitchCap;
  const cap = inp.pitchCap;
  const vw = inp.voicingWeight;
  const pen = inp.penalty;

  const dist = (i: number, j: number): number => {
    let s = 0;
    const oa = i * dim;
    const ob = j * dim;
    for (let k = 0; k < dim; k++) s += w[k] * Math.abs(a[oa + k] - b[ob + k]);
    const da = aDp[i];
    const db = bDp[j];
    const va = da === da; // not NaN
    const vb = db === db;
    if (va && vb) s += pw * Math.min(cap, Math.abs(da - db));
    else if (va !== vb) s += vw;
    return s;
  };

  const half = Math.max(inp.minBand, Math.ceil(inp.band * Math.max(N, M)));
  const lo = new Int32Array(N);
  const hi = new Int32Array(N);
  const slope = N > 1 ? (M - 1) / (N - 1) : 0;
  for (let i = 0; i < N; i++) {
    const c = i * slope;
    lo[i] = Math.max(0, Math.floor(c - half));
    hi[i] = Math.min(M - 1, Math.ceil(c + half));
  }
  const rowOff = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) rowOff[i + 1] = rowOff[i] + (hi[i] - lo[i] + 1);
  const dir = new Uint8Array(rowOff[N]); // 0 diag, 1 from row above (ref advances), 2 from left (user advances), 3 start

  let prev = new Float64Array(M).fill(Infinity);
  let cur = new Float64Array(M).fill(Infinity);
  let bestEnd = Infinity;
  let endI = N - 1;
  let endJ = M - 1;
  const slackA = Math.max(0, Math.min(N - 1, inp.slackA));
  const slackB = Math.max(0, Math.min(M - 1, inp.slackB));

  for (let i = 0; i < N; i++) {
    if (i >= 2) for (let j = lo[i - 2]; j <= hi[i - 2]; j++) cur[j] = Infinity;
    else if (i === 1) cur.fill(Infinity);
    const l = lo[i];
    const h = hi[i];
    const ro = rowOff[i] - l;
    for (let j = l; j <= h; j++) {
      const d = dist(i, j);
      let best: number;
      let bd: number;
      if (i === 0) {
        if (j <= slackB) { best = 0; bd = 3; }
        else { best = cur[j - 1] + pen; bd = 2; }
      } else {
        best = prev[j - 1 >= 0 ? j - 1 : 0];
        bd = 0;
        if (j === 0) { best = Infinity; }
        const up = prev[j] + pen;
        if (up < best) { best = up; bd = 1; }
        if (j > 0) {
          const left = cur[j - 1] + pen;
          if (left < best) { best = left; bd = 2; }
        }
        if (j === 0 && i <= slackA) { best = 0; bd = 3; }
      }
      cur[j] = best + d;
      dir[ro + j] = bd;
    }
    if (i === N - 1) {
      for (let j = Math.max(l, M - 1 - slackB); j <= h; j++) {
        if (cur[j] < bestEnd) { bestEnd = cur[j]; endI = i; endJ = j; }
      }
    } else if (i >= N - 1 - slackA && h === M - 1) {
      if (cur[M - 1] < bestEnd) { bestEnd = cur[M - 1]; endI = i; endJ = M - 1; }
    }
    const t = prev; prev = cur; cur = t;
  }

  // Trace back.
  const pa: number[] = [];
  const pb: number[] = [];
  let i = endI;
  let j = endJ;
  for (;;) {
    pa.push(i);
    pb.push(j);
    if (j < lo[i] || j > hi[i]) break; // should not happen
    const d = dir[rowOff[i] + j - lo[i]];
    if (d === 3) break;
    if (d === 0) { i--; j--; }
    else if (d === 1) i--;
    else j--;
    if (i < 0 || j < 0) break;
  }
  pa.reverse();
  pb.reverse();
  const P = pa.length;
  const local = new Float32Array(P);
  let sum = 0;
  for (let k = 0; k < P; k++) {
    local[k] = dist(pa[k], pb[k]);
    sum += local[k];
  }
  return { pa: Int32Array.from(pa), pb: Int32Array.from(pb), local, meanLocal: P ? sum / P : NaN };
}
