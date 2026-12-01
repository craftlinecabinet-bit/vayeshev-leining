// Frame-level features every 10 ms: pitch (semitones re the recording's own median), voicing,
// loudness and 13 MFCCs normalized per recording. Pure TypeScript; runs in the WebView and in Node.
//
// Method, chosen for speed on a phone:
// - Resample to 8 kHz (everything we need, the melody and the vowel colour, lives below 4 kHz).
// - One 512-point FFT per frame (two frames packed into one complex FFT) feeds both the mel
//   filterbank and the autocorrelation (inverse FFT of the power spectrum).
// - Pitch is Boersma's autocorrelation method (as in Praat): the Hann-windowed autocorrelation
//   divided by the window's own autocorrelation, up to 4 candidates per frame, then a Viterbi path
//   that charges for octave jumps and voiced/unvoiced switches. A final pass folds any remaining
//   frame that sits about an octave away from its neighbours.

import { getFFT } from './fft';

export const HOP_SECONDS = 0.01;
export const N_MFCC = 13;

export interface Features {
  /** Seconds per frame (always 0.01). Frame i is centred at i * hop seconds. */
  hop: number;
  /** Number of frames. */
  n: number;
  /** Length of the recording in seconds. */
  duration: number;
  /** Pitch in semitones relative to this recording's median voiced pitch; NaN where unvoiced. */
  pitch: Float32Array;
  /** Pitch in Hz; 0 where unvoiced. */
  f0: Float32Array;
  /** The recording's median voiced pitch in Hz (NaN when nothing was voiced). */
  medianHz: number;
  /** Periodicity strength of the best pitch candidate, 0..1 (how "sung" the frame is). */
  voicing: Float32Array;
  /** 1 where the frame is voiced (has a pitch). */
  voiced: Uint8Array;
  /** Frame loudness in dB relative to full scale (RMS of a 43 ms frame). */
  loudness: Float32Array;
  /** n * 13 MFCCs, row-major, each coefficient normalized to zero mean and unit variance. */
  mfcc: Float32Array;
  nMfcc: number;
}

const SR = 8000;
const HOP = 160; // analysis grid: 20 ms at 8 kHz (outputs are interpolated to 10 ms)
const WIN = 344; // 43 ms: three periods of 70 Hz, as Boersma's method wants for a Hann window
const NFFT = 512; // >= WIN + MAX_LAG so the autocorrelation does not wrap
const MIN_HZ = 70;
const MAX_HZ = 450;
const MIN_LAG = Math.floor(SR / MAX_HZ); // 17
const MAX_LAG = Math.ceil(SR / MIN_HZ); // 115
const N_CAND = 4;
const N_MEL = 26;
const MEL_LO = 100;
const MEL_HI = 3800;

// Praat's defaults for "To Pitch (ac)", which are well tested on voice.
const VOICING_THRESHOLD = 0.45;
const SILENCE_THRESHOLD = 0.03;
const OCTAVE_COST = 0.01;
// Praat scales the path costs by (0.01 s / time step); our analysis step is 20 ms.
const OCTAVE_JUMP_COST = 0.35 * 0.5;
const VOICED_UNVOICED_COST = 0.14 * 0.5;

let tables: {
  hann: Float64Array;
  rw: Float64Array; // normalized autocorrelation of the window
  melLo: Int32Array;
  melHi: Int32Array;
  melW: Float64Array[]; // weights per filter, indexed from melLo
  dct: Float64Array; // N_MFCC * N_MEL
} | null = null;

function getTables() {
  if (tables) return tables;
  const hann = new Float64Array(WIN);
  for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / WIN);
  const rw = new Float64Array(MAX_LAG + 2);
  let r0 = 0;
  for (let i = 0; i < WIN; i++) r0 += hann[i] * hann[i];
  for (let lag = 0; lag < rw.length; lag++) {
    let s = 0;
    for (let i = 0; i + lag < WIN; i++) s += hann[i] * hann[i + lag];
    rw[lag] = s / r0;
  }
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const imel = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);
  const m0 = mel(MEL_LO);
  const m1 = mel(MEL_HI);
  const edges: number[] = [];
  for (let b = 0; b < N_MEL + 2; b++) edges.push(imel(m0 + ((m1 - m0) * b) / (N_MEL + 1)));
  const binHz = SR / NFFT;
  const melLo = new Int32Array(N_MEL);
  const melHi = new Int32Array(N_MEL);
  const melW: Float64Array[] = [];
  for (let b = 0; b < N_MEL; b++) {
    const lo = edges[b];
    const mid = edges[b + 1];
    const hi = edges[b + 2];
    const k0 = Math.max(1, Math.ceil(lo / binHz));
    const k1 = Math.min(NFFT / 2, Math.floor(hi / binHz));
    melLo[b] = k0;
    melHi[b] = Math.max(k0, k1);
    const w = new Float64Array(melHi[b] - k0 + 1);
    for (let k = k0; k <= melHi[b]; k++) {
      const f = k * binHz;
      w[k - k0] = f <= mid ? (f - lo) / (mid - lo) : (hi - f) / (hi - mid);
      if (w[k - k0] < 0) w[k - k0] = 0;
    }
    melW.push(w);
  }
  const dct = new Float64Array(N_MFCC * N_MEL);
  for (let m = 0; m < N_MFCC; m++)
    for (let b = 0; b < N_MEL; b++) dct[m * N_MEL + b] = Math.cos((Math.PI * m * (b + 0.5)) / N_MEL);
  tables = { hann, rw, melLo, melHi, melW, dct };
  return tables;
}

/** Low-pass (3.6 kHz) and resample to 8 kHz. */
function to8k(pcm: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === SR) return pcm;
  if (sampleRate === 2 * SR) return halfband(pcm);
  const ratio = sampleRate / SR;
  const outLen = Math.floor(pcm.length / ratio);
  const out = new Float32Array(outLen);
  const half = Math.ceil(8 * ratio);
  const taps = 2 * half + 1;
  const h = new Float64Array(taps);
  const fc = 3600 / sampleRate; // cycles per input sample
  let sum = 0;
  for (let m = 0; m < taps; m++) {
    const k = m - half;
    const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * m) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * m) / (taps - 1));
    h[m] = sinc * w;
    sum += h[m];
  }
  for (let m = 0; m < taps; m++) h[m] /= sum;
  const len = pcm.length;
  const filt = (p: number): number => {
    let s = 0;
    const base = p - half;
    if (base >= 0 && base + taps <= len) {
      for (let m = 0; m < taps; m++) s += h[m] * pcm[base + m];
    } else {
      for (let m = 0; m < taps; m++) {
        const q = base + m;
        if (q >= 0 && q < len) s += h[m] * pcm[q];
      }
    }
    return s;
  };
  const integer = Math.abs(ratio - Math.round(ratio)) < 1e-9;
  for (let k = 0; k < outLen; k++) {
    const pos = k * ratio;
    if (integer) out[k] = filt(Math.round(pos));
    else {
      const p0 = Math.floor(pos);
      const fr = pos - p0;
      out[k] = (1 - fr) * filt(p0) + fr * filt(Math.min(len - 1, p0 + 1));
    }
  }
  return out;
}

let hbTaps: Float64Array | null = null;
const HB_HALF = 15; // odd taps -15..15 plus the centre

/** 16 kHz -> 8 kHz with a half-band low-pass (every other tap is zero, so it is cheap). */
function halfband(pcm: Float32Array): Float32Array {
  if (!hbTaps) {
    // h[k] for odd k = 1, 3, ..., HB_HALF (symmetric), Blackman-windowed sinc at fs/4.
    const t = new Float64Array((HB_HALF + 1) / 2);
    let sum = 0.5;
    for (let q = 0; q < t.length; q++) {
      const k = 2 * q + 1;
      const w = 0.42 + 0.5 * Math.cos((Math.PI * k) / (HB_HALF + 1)) + 0.08 * Math.cos((2 * Math.PI * k) / (HB_HALF + 1));
      t[q] = (Math.sin((Math.PI * k) / 2) / (Math.PI * k)) * w;
      sum += 2 * t[q];
    }
    for (let q = 0; q < t.length; q++) t[q] /= sum;
    hbTaps = t;
    hbCentre = 0.5 / sum;
  }
  const t = hbTaps;
  const len = pcm.length;
  const outLen = Math.floor(len / 2);
  const out = new Float32Array(outLen);
  for (let o = 0; o < outLen; o++) {
    const p = 2 * o;
    let s = hbCentre * pcm[p];
    if (p - HB_HALF >= 0 && p + HB_HALF < len) {
      for (let q = 0; q < t.length; q++) {
        const k = 2 * q + 1;
        s += t[q] * (pcm[p - k] + pcm[p + k]);
      }
    } else {
      for (let q = 0; q < t.length; q++) {
        const k = 2 * q + 1;
        const a = p - k >= 0 ? pcm[p - k] : 0;
        const b = p + k < len ? pcm[p + k] : 0;
        s += t[q] * (a + b);
      }
    }
    out[o] = s;
  }
  return out;
}
let hbCentre = 0.5;

/** Compute the 10 ms features of one recording. pcm is mono, -1..1. */
export function analyze(pcm: Float32Array, sampleRate: number): Features {
  const T = getTables();
  const x = to8k(pcm, sampleRate);
  const len = x.length;
  const duration = pcm.length / sampleRate;
  const nOut = len > 0 ? Math.floor((len - 1) / (HOP / 2)) + 1 : 0; // 10 ms output frames
  const n = nOut > 0 ? Math.floor((nOut - 1) / 2) + 2 : 0; // 20 ms analysis frames (one spare at the end)

  const loudness = new Float32Array(n);
  const voicing = new Float32Array(n);
  const mfccRaw = new Float64Array(n * N_MFCC);
  const candF = new Float64Array(n * (N_CAND + 1)); // 0 = unvoiced candidate
  const candS = new Float64Array(n * (N_CAND + 1));
  const candN = new Uint8Array(n);
  const localPeak = new Float64Array(n);

  let globalPeak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(x[i]);
    if (a > globalPeak) globalPeak = a;
  }

  const fft = getFFT(NFFT);
  const re = new Float64Array(NFFT);
  const im = new Float64Array(NFFT);
  const pA = new Float64Array(NFFT / 2 + 1);
  const pB = new Float64Array(NFFT / 2 + 1);
  const mel = new Float64Array(N_MEL);
  const rr = new Float64Array(MAX_LAG + 2);
  const halfWin = WIN >> 1;

  // Fill one frame (DC removed, Hann windowed) into dst; returns mean square; records local peak.
  const fillFrame = (i: number, dst: Float64Array): number => {
    const start = i * HOP - halfWin;
    let mean = 0;
    for (let k = 0; k < WIN; k++) {
      const q = start + k;
      mean += q >= 0 && q < len ? x[q] : 0;
    }
    mean /= WIN;
    let ms = 0;
    let pk = 0;
    for (let k = 0; k < WIN; k++) {
      const q = start + k;
      const v = (q >= 0 && q < len ? x[q] : 0) - mean;
      ms += v * v;
      const a = Math.abs(v);
      if (a > pk) pk = a;
      dst[k] = v * T.hann[k];
    }
    for (let k = WIN; k < NFFT; k++) dst[k] = 0;
    localPeak[i] = pk;
    return ms / WIN;
  };

  const doMfcc = (i: number, p: Float64Array) => {
    for (let b = 0; b < N_MEL; b++) {
      const w = T.melW[b];
      const k0 = T.melLo[b];
      let s = 0;
      for (let k = 0; k < w.length; k++) s += w[k] * p[k0 + k];
      mel[b] = Math.log(s + 1e-9);
    }
    const o = i * N_MFCC;
    for (let m = 0; m < N_MFCC; m++) {
      let s = 0;
      const d = m * N_MEL;
      for (let b = 0; b < N_MEL; b++) s += T.dct[d + b] * mel[b];
      mfccRaw[o + m] = s;
    }
  };

  const doPitch = (i: number, r: Float64Array) => {
    const r0 = r[0];
    const base = i * (N_CAND + 1);
    // Unvoiced candidate (Praat's formula).
    const rel = globalPeak > 0 ? localPeak[i] / globalPeak : 0;
    candF[base] = 0;
    candS[base] = VOICING_THRESHOLD + Math.max(0, 2 - rel / (SILENCE_THRESHOLD / (1 + VOICING_THRESHOLD)));
    let count = 0;
    let best = 0;
    if (r0 > 1e-12) {
      for (let lag = MIN_LAG - 1; lag <= MAX_LAG + 1; lag++) rr[lag] = r[lag] / r0 / T.rw[lag];
      for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
        const a = rr[lag - 1];
        const b = rr[lag];
        const c = rr[lag + 1];
        if (b > best) best = b;
        if (!(b > a && b >= c && b > 0.25)) continue;
        const den = a - 2 * b + c;
        const d = den < 0 ? (0.5 * (a - c)) / den : 0;
        const peak = Math.min(1, b - 0.25 * (a - c) * d);
        const tl = lag + d;
        const f = SR / tl;
        if (f < MIN_HZ || f > MAX_HZ) continue;
        const s = peak - OCTAVE_COST * Math.log2((MIN_HZ * tl) / SR);
        // keep the N_CAND strongest
        if (count < N_CAND) {
          candF[base + 1 + count] = f;
          candS[base + 1 + count] = s;
          count++;
        } else {
          let wi = 0;
          for (let c2 = 1; c2 < N_CAND; c2++) if (candS[base + 1 + c2] < candS[base + 1 + wi]) wi = c2;
          if (s > candS[base + 1 + wi]) {
            candF[base + 1 + wi] = f;
            candS[base + 1 + wi] = s;
          }
        }
      }
    }
    candN[i] = count;
    voicing[i] = Math.max(0, Math.min(1, best));
  };

  for (let i = 0; i < n; i += 2) {
    const hasB = i + 1 < n;
    const msA = fillFrame(i, re);
    let msB = 0;
    if (hasB) msB = fillFrame(i + 1, im);
    else im.fill(0);
    loudness[i] = 10 * Math.log10(msA + 1e-10);
    if (hasB) loudness[i + 1] = 10 * Math.log10(msB + 1e-10);
    fft.forward(re, im);
    // Separate the two real spectra.
    for (let k = 0; k <= NFFT / 2; k++) {
      const nk = (NFFT - k) & (NFFT - 1);
      const zr = re[k], zi = im[k], wr = re[nk], wi = im[nk];
      const ar = 0.5 * (zr + wr), ai = 0.5 * (zi - wi);
      const br = 0.5 * (zi + wi), bi = -0.5 * (zr - wr);
      pA[k] = ar * ar + ai * ai;
      pB[k] = br * br + bi * bi;
    }
    doMfcc(i, pA);
    if (hasB) doMfcc(i + 1, pB);
    // Autocorrelations of both frames from one inverse FFT.
    for (let k = 0; k <= NFFT / 2; k++) {
      re[k] = pA[k];
      im[k] = pB[k];
      if (k > 0 && k < NFFT / 2) {
        re[NFFT - k] = pA[k];
        im[NFFT - k] = pB[k];
      }
    }
    fft.inverse(re, im);
    doPitch(i, re);
    if (hasB) doPitch(i + 1, im);
  }

  // Viterbi over the candidates.
  const S = N_CAND + 1;
  const candL = new Float64Array(candF.length);
  for (let k = 0; k < candF.length; k++) candL[k] = candF[k] > 0 ? Math.log2(candF[k]) : 0;
  const score = new Float64Array(S);
  const prevScore = new Float64Array(S);
  const back = new Int8Array(n * S);
  for (let c = 0; c < S; c++) prevScore[c] = c === 0 || c <= candN[0] ? candS[c] : -Infinity;
  for (let i = 1; i < n; i++) {
    const b0 = i * S;
    const p0 = (i - 1) * S;
    for (let c = 0; c < S; c++) {
      if (c > candN[i]) { score[c] = -Infinity; back[b0 + c] = 0; continue; }
      const f = candF[b0 + c];
      let bestV = -Infinity;
      let bestP = 0;
      for (let p = 0; p <= candN[i - 1]; p++) {
        const fp = candF[p0 + p];
        let cost: number;
        if (f === 0 && fp === 0) cost = 0;
        else if (f === 0 || fp === 0) cost = VOICED_UNVOICED_COST;
        else cost = OCTAVE_JUMP_COST * Math.abs(candL[b0 + c] - candL[p0 + p]);
        const v = prevScore[p] - cost;
        if (v > bestV) { bestV = v; bestP = p; }
      }
      score[c] = bestV + candS[b0 + c];
      back[b0 + c] = bestP;
    }
    prevScore.set(score);
  }
  const f0 = new Float32Array(n);
  if (n > 0) {
    let c = 0;
    for (let k = 1; k < S; k++) if (prevScore[k] > prevScore[c]) c = k;
    for (let i = n - 1; i >= 0; i--) {
      f0[i] = candF[i * S + c];
      c = back[i * S + c];
    }
  }

  // Drop voiced blips shorter than 2 analysis frames (40 ms).
  for (let i = 0; i < n; ) {
    if (f0[i] === 0) { i++; continue; }
    let j = i;
    while (j < n && f0[j] > 0) j++;
    if (j - i < 2) for (let k = i; k < j; k++) f0[k] = 0;
    i = j;
  }

  // Median voiced pitch, semitones, octave clean-up against the local median.
  let nv = 0;
  for (let i = 0; i < n; i++) if (f0[i] > 0) nv++;
  const vals = new Float64Array(nv);
  for (let i = 0, k = 0; i < n; i++) if (f0[i] > 0) vals[k++] = f0[i];
  vals.sort();
  const medianHz = nv ? quantileSorted(vals, 0.5) : NaN;
  const pitch = new Float32Array(n);
  const voiced = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (f0[i] > 0) {
      pitch[i] = 12 * Math.log2(f0[i] / medianHz);
      voiced[i] = 1;
    } else pitch[i] = NaN;
  }
  const win = new Float64Array(41);
  for (let i = 0; i < n; i++) {
    if (!voiced[i] || Math.abs(pitch[i]) < 7) continue;
    let m = 0;
    for (let k = Math.max(0, i - 20); k < Math.min(n, i + 21); k++) if (voiced[k]) win[m++] = pitch[k];
    const sub = win.subarray(0, m);
    sub.sort();
    const loc = quantileSorted(sub, 0.5);
    const off = pitch[i] - loc;
    if (Math.abs(off) > 8) {
      const shift = 12 * Math.round(off / 12);
      const np = pitch[i] - shift;
      const nf = medianHz * Math.pow(2, np / 12);
      if (shift !== 0 && nf >= MIN_HZ * 0.9 && nf <= MAX_HZ * 1.1) {
        pitch[i] = np;
        f0[i] = nf;
      }
    }
  }

  // Normalize MFCCs per recording.
  const mfcc = new Float32Array(n * N_MFCC);
  for (let m = 0; m < N_MFCC; m++) {
    let mean = 0;
    for (let i = 0; i < n; i++) mean += mfccRaw[i * N_MFCC + m];
    mean /= Math.max(1, n);
    let v = 0;
    for (let i = 0; i < n; i++) {
      const d = mfccRaw[i * N_MFCC + m] - mean;
      v += d * d;
    }
    const sd = Math.sqrt(v / Math.max(1, n)) || 1;
    for (let i = 0; i < n; i++) mfcc[i * N_MFCC + m] = (mfccRaw[i * N_MFCC + m] - mean) / sd;
  }

  // Expand the 20 ms analysis grid to 10 ms output frames: even frames are copied, odd frames are
  // the average of their two neighbours (pitch only when both neighbours are voiced).
  const o = {
    pitch: new Float32Array(nOut),
    f0: new Float32Array(nOut),
    voicing: new Float32Array(nOut),
    voiced: new Uint8Array(nOut),
    loudness: new Float32Array(nOut),
    mfcc: new Float32Array(nOut * N_MFCC),
  };
  for (let i = 0; i < nOut; i++) {
    const a = i >> 1;
    const b = i & 1 ? Math.min(n - 1, a + 1) : a;
    o.loudness[i] = 0.5 * (loudness[a] + loudness[b]);
    o.voicing[i] = 0.5 * (voicing[a] + voicing[b]);
    if (voiced[a] && voiced[b]) {
      o.voiced[i] = 1;
      o.pitch[i] = 0.5 * (pitch[a] + pitch[b]);
      o.f0[i] = medianHz * Math.pow(2, o.pitch[i] / 12);
    } else o.pitch[i] = NaN;
    for (let m = 0; m < N_MFCC; m++) o.mfcc[i * N_MFCC + m] = 0.5 * (mfcc[a * N_MFCC + m] + mfcc[b * N_MFCC + m]);
  }
  return {
    hop: HOP_SECONDS, n: nOut, duration, pitch: o.pitch, f0: o.f0, medianHz, voicing: o.voicing,
    voiced: o.voiced, loudness: o.loudness, mfcc: o.mfcc, nMfcc: N_MFCC,
  };
}

export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const m = sorted.length;
  if (m === 0) return NaN;
  const pos = (m - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(m - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
