// Word-by-word comparison of the user's leining with Rabbi Fessel's, plus calibration.
// See index.ts for the plain-language overview. Pure TypeScript.

import { type Features, quantileSorted } from './features';
import { dtw } from './dtw';

export type Reason = 'tune' | 'short' | 'long' | 'missing';
export type Status = 'ok' | 'noSinging' | 'tooShort' | 'tooLong' | 'notThisPasuk';

export interface Calibration {
  version: 1;
  /** A word's melody difference (semitones) must be above this floor to be flagged... */
  tuneFloor: number;
  /** ...and at least this multiple of the reading's median word. */
  tuneRatio: number;
  /** A word is "short" below 1/lengthTol and "long" above lengthTol of the expected length. */
  lengthTol: number;
  /** A word mapped to less than this fraction of its expected length counts as skipped. */
  missingRatio: number;
  /** Extra semitones allowed on particular words (keyed by the caller's word key), from "that was right". */
  wordAllowance: Record<string, number>;
  /** How many known-good readings the thresholds were set from (0 = defaults). */
  readings: number;
  /** How many "that was right" corrections have been applied. */
  corrections: number;
  /**
   * His typical alignment cost on good readings (set by calibrateFromGoodReadings; 0 = unknown).
   * Once known, a reading whose alignment cost is far above it is reported as 'notThisPasuk'.
   */
  alignCostTypical: number;
}

export interface CompareOptions {
  /** Where the pasuk starts and ends inside the reference slice, in seconds (default: first/last word). */
  pasukStart?: number;
  pasukEnd?: number;
  /** A stable key per word (e.g. "37:1:4"), used for per-word allowances from corrections. */
  wordKeys?: string[];
  /** For testing only: override the alignment settings. */
  tuning?: Partial<Tuning>;
}

export interface Tuning {
  band: number;
  penalty: number;
  pitchWeight: number;
  voicingWeight: number;
  matchTolerance: number;
  neighbourKeep: number;
  /** Seconds at either end of his recording that may be left unmatched (extra sound, a few words more). */
  userSlack: number;
}

export interface WordResult {
  index: number;
  flagged: boolean;
  reason: Reason | null;
  /** Short plain-English phrase, e.g. "went up where Rabbi Fessel goes down"; '' when fine. */
  detail: string;
  /** RMS melody difference in semitones after aligning and removing his key (NaN = not judged). */
  melodyScore: number;
  /** The melody threshold that applied to this word in this reading. */
  melodyThreshold: number;
  /** His length of the word / Fessel's, with his overall speed taken out (1 = same). */
  lengthRatio: number;
  /** Where the word falls in his recording, seconds. */
  userStart: number;
  userEnd: number;
  /** How far past its threshold the word is (>= 1 means over); used to rank flags. */
  severity: number;
  /** Which test the word would fail (even if not among the 3 flagged), else null. */
  wouldFlag: Reason | null;
  /**
   * How different the word's sound colour is from Fessel's after alignment, relative to this
   * reading's median word (1 = typical). High values go with skipped or changed words. Experimental:
   * not used to flag on its own.
   */
  soundRatio: number;
}

export interface Result {
  status: Status;
  verdict: 'good' | 'retry';
  /** One plain-English line, e.g. "Good." or "Word 5 went up where Rabbi Fessel goes down." */
  message: string;
  words: WordResult[];
  /** Indices of the flagged words, worst first (at most 3). */
  flagged: number[];
  /** The part of his recording that holds singing, seconds. */
  userStart: number;
  userEnd: number;
  /** His overall pace: his length / Fessel's (1.2 = 20% slower). */
  tempo: number;
  /** Median melody difference of this reading's words (semitones): how closely he followed overall. */
  medianMelody: number;
  /** How wide his intervals are relative to Fessel's (1 = same). */
  rangeScale: number;
  /** His key relative to Fessel's, semitones (information only; key never counts against him). */
  keyShift: number;
  /** Mean alignment distance (lower = the two recordings match better). */
  alignCost: number;
  /** Fraction of Fessel's voiced frames that met voiced singing in his recording. */
  voicedMatch: number;
}

export function defaultCalibration(): Calibration {
  return {
    version: 1,
    tuneFloor: 1.8,
    tuneRatio: 1.5,
    lengthTol: 2.0,
    missingRatio: 0.3,
    wordAllowance: {},
    readings: 0,
    corrections: 0,
    alignCostTypical: 0,
  };
}

// Limits so calibration can never switch the checker off entirely.
const MAX_FLOOR = 3.5;
const MAX_RATIO = 2.5;
const MAX_LENGTH_TOL = 3.0;
const MAX_ALLOWANCE = 3.0;

// Alignment settings (section 9.2 of HANDOFF.md).
const DEFAULT_TUNING: Tuning = {
  band: 0.12, // half-width of the DTW band, fraction of the length
  // Cost per time-stretch step. HANDOFF 9.2 suggests 0.6; with this distance scale (mean absolute
  // difference of normalized MFCCs, about 0.5 for matching frames) 0.15 tested better on every
  // measure: fewer false alarms, more skipped and mis-held words caught, more accurate word times.
  penalty: 0.15,
  pitchWeight: 1.0, // weight of the pitch-change term in the alignment distance
  voicingWeight: 0.25, // weight of a voiced/unvoiced mismatch
  matchTolerance: 1, // frames (10 ms) either side when comparing pitch after alignment
  neighbourKeep: 1.35, // a tune flag next to a stronger flag is kept only above this severity
  userSlack: 0.5,
};
const PITCH_CAP = 3;
const MAX_FLAGS = 3;
const MISSING_IF_TUNE_OFF = 0.7; // a word squeezed below this with its melody off counts as skipped
// A reading whose alignment cost is this many times his typical one is "not this pasuk". In the tests
// one singer's own pesukim were at most 1.05x his typical cost and a different pasuk 1.23x or more.
const NOT_THIS_PASUK = 1.2;

const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth',
  'nineteenth', 'twentieth'];
/** "fifth", "twenty-third"... for spoken prompts ("the fifth word"). */
export function ordinal(n1: number): string {
  if (n1 >= 1 && n1 <= 20) return ORD[n1 - 1];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];
  const t = Math.floor(n1 / 10);
  const u = n1 % 10;
  if (t < tens.length && u === 0) return tens[t].replace(/y$/, 'ieth');
  if (t < tens.length) return `${tens[t]}-${ORD[u - 1]}`;
  return `${n1}th`;
}

function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = Float64Array.from(v).sort();
  return quantileSorted(s, 0.5);
}

function quantile(v: number[], q: number): number {
  if (!v.length) return NaN;
  const s = Float64Array.from(v).sort();
  return quantileSorted(s, q);
}

/** Fold a semitone difference into -6..6 when it looks like an octave error (|d| > 9). */
function fold(d: number): number {
  return Math.abs(d) > 9 ? d - 12 * Math.round(d / 12) : d;
}

interface Activity {
  start: number; // frame
  end: number; // frame (exclusive)
  voicedSec: number;
  dynamicDb: number;
}

/** Find the sung part of the user's recording (frames), ignoring leading/trailing silence and noise. */
function activity(f: Features): Activity {
  const n = f.n;
  if (n < 10) return { start: 0, end: n, voicedSec: 0, dynamicDb: 0 };
  const loud = Array.from(f.loudness);
  const floor = quantile(loud, 0.1);
  const peak = quantile(loud, 0.97);
  const thr = floor + Math.max(6, 0.25 * (peak - floor));
  const act = new Uint8Array(n);
  let voicedFrames = 0;
  for (let i = 0; i < n; i++) {
    if (f.loudness[i] > thr && f.voiced[i]) {
      act[i] = 1;
      voicedFrames++;
    }
  }
  // First and last runs of at least 5 active frames among 8.
  const runOk = (i: number): boolean => {
    let c = 0;
    for (let k = i; k < Math.min(n, i + 8); k++) c += act[k];
    return c >= 5;
  };
  let s = 0;
  while (s < n && !(act[s] && runOk(s))) s++;
  let e = n - 1;
  while (e > s && !(act[e] && runOk(Math.max(0, e - 7)))) e--;
  if (s >= n) return { start: 0, end: n, voicedSec: 0, dynamicDb: peak - floor };
  return {
    start: Math.max(0, s - 10),
    end: Math.min(n, e + 11),
    voicedSec: voicedFrames * f.hop,
    dynamicDb: peak - floor,
  };
}

/** Average pairs of 10 ms frames into 20 ms rows for the alignment. */
function rows20(f: Features, from: number, to: number) {
  const D = f.nMfcc;
  const R = Math.max(1, Math.floor((to - from) / 2));
  const m = new Float32Array(R * D);
  const p = new Float32Array(R);
  for (let r = 0; r < R; r++) {
    const i0 = from + 2 * r;
    const i1 = Math.min(f.n - 1, i0 + 1);
    for (let k = 0; k < D; k++) m[r * D + k] = 0.5 * (f.mfcc[i0 * D + k] + f.mfcc[i1 * D + k]);
    const a = f.pitch[i0];
    const b = f.pitch[i1];
    p[r] = a === a && b === b ? 0.5 * (a + b) : a === a ? a : b;
  }
  const dp = new Float32Array(R);
  for (let r = 0; r < R; r++) {
    const a = p[Math.max(0, r - 1)];
    const b = p[Math.min(R - 1, r + 1)];
    dp[r] = p[r] === p[r] && a === a && b === b ? b - a : p[r] === p[r] ? 0 : NaN;
  }
  return { m, dp, R };
}

function emptyResult(status: Status, nWords: number, message: string, act: Activity, f: Features): Result {
  const words: WordResult[] = [];
  for (let k = 0; k < nWords; k++) {
    words.push({
      index: k, flagged: false, reason: null, detail: '', melodyScore: NaN, melodyThreshold: NaN,
      lengthRatio: NaN, userStart: NaN, userEnd: NaN, severity: 0, wouldFlag: null, soundRatio: NaN,
    });
  }
  return {
    status, verdict: 'retry', message, words, flagged: [],
    userStart: act.start * f.hop, userEnd: act.end * f.hop, tempo: NaN, medianMelody: NaN,
    rangeScale: NaN, keyShift: NaN, alignCost: NaN, voicedMatch: 0,
  };
}

/**
 * Compare the user's reading with the reference.
 * ref: features of Fessel's slice; refWords: [start, end] seconds of each word, relative to the slice.
 * user: features of the user's recording.
 */
export function compare(
  ref: Features,
  refWords: [number, number][],
  user: Features,
  calib: Calibration = defaultCalibration(),
  opts: CompareOptions = {},
): Result {
  const tu: Tuning = { ...DEFAULT_TUNING, ...(opts.tuning ?? {}) };
  const MATCH_TOLERANCE = tu.matchTolerance;
  const hop = ref.hop;
  const nW = refWords.length;
  const pStart = opts.pasukStart ?? (nW ? refWords[0][0] : 0);
  const pEnd = opts.pasukEnd ?? (nW ? refWords[nW - 1][1] : ref.duration);
  const r0 = Math.max(0, Math.floor(pStart / hop));
  const r1 = Math.min(ref.n, Math.ceil(pEnd / hop));
  const refDur = (r1 - r0) * hop;

  // 1. Is this a leining of the pasuk at all?
  const act = activity(user);
  let refVoiced = 0;
  for (let i = r0; i < r1; i++) refVoiced += ref.voiced[i];
  const refVoicedSec = refVoiced * hop;
  const userDur = (act.end - act.start) * hop;
  if (user.n < 30 || act.voicedSec < 0.4 || act.dynamicDb < 8 || !(user.medianHz > 0))
    return emptyResult('noSinging', nW, "I didn't hear any singing.", act, user);
  if (userDur < 0.45 * refDur || act.voicedSec < 0.3 * refVoicedSec)
    return emptyResult('tooShort', nW, 'That was much shorter than the pasuk.', act, user);
  if (userDur > 2.2 * refDur)
    return emptyResult('tooLong', nW, 'That was much longer than the pasuk.', act, user);

  // 2. Align (20 ms rows).
  const A = rows20(ref, r0, r1);
  const B = rows20(user, act.start, act.end);
  const weights = new Float32Array(ref.nMfcc).fill(1);
  weights[0] = 0.5;
  const path = dtw({
    a: A.m, b: B.m, dim: ref.nMfcc, weights, aDp: A.dp, bDp: B.dp,
    pitchWeight: tu.pitchWeight, pitchCap: PITCH_CAP, voicingWeight: tu.voicingWeight,
    band: tu.band, minBand: 50, penalty: tu.penalty,
    slackA: 15, slackB: Math.round(tu.userSlack / 0.02),
  });

  if (calib.alignCostTypical > 0 && path.meanLocal > NOT_THIS_PASUK * calib.alignCostTypical) {
    const r = emptyResult('notThisPasuk', nW, "That didn't sound like this pasuk.", act, user);
    r.alignCost = path.meanLocal;
    return r;
  }

  // Warping function: for each reference row, the mean user row on the path.
  const pos = new Float64Array(A.R).fill(NaN);
  const cnt = new Float64Array(A.R);
  const rowCost = new Float64Array(A.R); // sound-colour (MFCC) distance only
  const D = ref.nMfcc;
  let wsum = 0;
  for (let q = 0; q < D; q++) wsum += weights[q];
  for (let k = 0; k < path.pa.length; k++) {
    const i = path.pa[k];
    const j = path.pb[k];
    pos[i] = (cnt[i] ? pos[i] * cnt[i] : 0) + j;
    cnt[i]++;
    pos[i] /= cnt[i];
    let dm = 0;
    for (let q = 0; q < D; q++) dm += weights[q] * Math.abs(A.m[i * D + q] - B.m[j * D + q]);
    rowCost[i] += dm / wsum;
  }
  // Rows skipped at the free start/end: extrapolate flat.
  let firstRow = 0;
  while (firstRow < A.R && cnt[firstRow] === 0) firstRow++;
  let lastRow = A.R - 1;
  while (lastRow > 0 && cnt[lastRow] === 0) lastRow--;
  for (let i = 0; i < firstRow; i++) pos[i] = pos[firstRow];
  for (let i = lastRow + 1; i < A.R; i++) pos[i] = pos[lastRow];
  for (let i = 0; i < A.R; i++) if (cnt[i]) rowCost[i] /= cnt[i]; else rowCost[i] = NaN;
  // Map a reference time (s, in the slice) to a user time (s, in his recording).
  const mapT = (t: number): number => {
    const x = (t / hop - r0) / 2;
    const xc = Math.max(0, Math.min(A.R - 1, x));
    const i0 = Math.floor(xc);
    const i1 = Math.min(A.R - 1, i0 + 1);
    const fr = xc - i0;
    const y = pos[i0] * (1 - fr) + pos[i1] * fr + (x - xc); // extend linearly beyond the ends
    return (act.start + 2 * y) * hop;
  };
  const mapFrame = (i: number): number => Math.round(mapT(i * hop) / hop);

  // 3. Key and range: fit user ≈ scale * ref + offset over all aligned voiced frames.
  const xs: number[] = [];
  const ys: number[] = [];
  let refV = 0;
  let matched = 0;
  for (let i = r0; i < r1; i++) {
    if (!ref.voiced[i]) continue;
    refV++;
    const j = mapFrame(i);
    if (j < 0 || j >= user.n || !user.voiced[j]) continue;
    matched++;
    xs.push(ref.pitch[i]);
    ys.push(user.pitch[j]);
  }
  const voicedMatch = refV ? matched / refV : 0;
  const mx = median(xs);
  const my = median(ys);
  let sxy = 0;
  let sxx = 0;
  for (let k = 0; k < xs.length; k++) {
    const x = xs[k] - mx;
    const y = fold(ys[k] - my - x) + x;
    if (Math.abs(y - x) > 5) continue;
    sxy += x * y;
    sxx += x * x;
  }
  const scale = sxx > 0 ? Math.max(0.7, Math.min(1.3, sxy / sxx)) : 1;
  const resid = (i: number, j: number) => fold(user.pitch[j] - my - scale * (ref.pitch[i] - mx));

  // 4. Per word: mapped times, residual pitch differences, local cost.
  interface WordWork {
    s: number; e: number; us: number; ue: number;
    res: number[]; // residuals of tolerant matches
    refP: number[]; userP: number[]; // for the direction phrase
    refVoiced: number; cost: number;
  }
  const work: WordWork[] = [];
  for (let k = 0; k < nW; k++) {
    const s = Math.max(pStart, refWords[k][0]);
    const e = Math.min(pEnd, Math.max(s, refWords[k][1]));
    const us = mapT(s);
    const ue = mapT(e);
    const fs = Math.max(r0, Math.floor(s / hop));
    const fe = Math.min(r1, Math.ceil(e / hop));
    const res: number[] = [];
    const refP: number[] = [];
    const userP: number[] = [];
    let rv = 0;
    for (let i = fs; i < fe; i++) {
      if (!ref.voiced[i]) continue;
      rv++;
      const j = mapFrame(i);
      let best = NaN;
      let bestJ = -1;
      for (let q = Math.max(0, j - MATCH_TOLERANCE); q <= Math.min(user.n - 1, j + MATCH_TOLERANCE); q++) {
        if (!user.voiced[q]) continue;
        const r = resid(i, q);
        if (!(Math.abs(r) >= Math.abs(best))) { best = r; bestJ = q; }
      }
      if (bestJ >= 0) {
        res.push(best);
        refP.push(ref.pitch[i]);
        const jj = j >= 0 && j < user.n && user.voiced[j] ? j : bestJ;
        userP.push(user.pitch[jj]);
      }
    }
    let cost = 0;
    let cc = 0;
    for (let rI = Math.floor((fs - r0) / 2); rI < Math.ceil((fe - r0) / 2) && rI < A.R; rI++) {
      if (rI >= 0 && rowCost[rI] === rowCost[rI]) { cost += rowCost[rI]; cc++; }
    }
    work.push({ s, e, us, ue, res, refP, userP, refVoiced: rv, cost: cc ? cost / cc : NaN });
  }

  // Local key offset per word: median residual of the neighbouring words (two each side), so that a
  // slow drift in his key does not count, but a word sung at the wrong height does.
  const allRes: number[] = [];
  for (const w of work) for (const r of w.res) allRes.push(r);
  const globalOff = allRes.length ? median(allRes) : 0;
  const melody: number[] = [];
  const level: number[] = [];
  for (let k = 0; k < nW; k++) {
    const neigh: number[] = [];
    for (let q = Math.max(0, k - 2); q <= Math.min(nW - 1, k + 2); q++) if (q !== k) for (const r of work[q].res) neigh.push(r);
    const off = neigh.length >= 15 ? median(neigh) : globalOff;
    const w = work[k];
    const enough = w.res.length >= 8 && w.res.length >= 0.4 * w.refVoiced;
    if (!enough) { melody.push(NaN); level.push(NaN); continue; }
    let ss = 0;
    const centred: number[] = [];
    for (const r of w.res) {
      const d = Math.max(-7, Math.min(7, r - off));
      ss += d * d;
      centred.push(d);
    }
    melody.push(Math.sqrt(ss / w.res.length));
    level.push(median(centred));
  }

  // Tempo: median of per-word length ratios (words of at least 0.2 s).
  const ratios: number[] = [];
  for (const w of work) if (w.e - w.s >= 0.2) ratios.push((w.ue - w.us) / (w.e - w.s));
  let tempo = ratios.length ? median(ratios) : userDur / refDur;
  if (!(tempo > 0)) tempo = userDur / refDur;

  const judged = melody.filter((m) => m === m);
  const medianMelody = judged.length ? median(judged) : NaN;
  const costs = work.map((w) => w.cost).filter((c) => c === c);
  const medianCost = costs.length ? median(costs) : NaN;

  // 5. Decide per word.
  const words: WordResult[] = [];
  for (let k = 0; k < nW; k++) {
    const w = work[k];
    const refLen = w.e - w.s;
    const userLen = Math.max(0, w.ue - w.us);
    const expected = refLen * tempo;
    const lr = refLen > 0 ? userLen / expected : 1;
    const key = opts.wordKeys?.[k];
    const allowance = key !== undefined ? calib.wordAllowance[key] ?? 0 : 0;
    const thr = Math.max(calib.tuneFloor, calib.tuneRatio * (medianMelody === medianMelody ? medianMelody : 0)) + allowance;
    const ms = melody[k];
    let wouldFlag: Reason | null = null;
    let severity = 0;
    const edge = k === 0 || k === nW - 1;
    const soundRatio = w.cost === w.cost && medianCost > 0 ? w.cost / medianCost : NaN;
    const melodyOk = ms === ms && ms < thr;
    // Skipped: squeezed to almost nothing, or clearly squeezed AND its melody is not there. (A word
    // that is merely held short keeps its melody; in the tests a correct word was squeezed below
    // 0.78 of its expected length less than 1% of the time.)
    const squeezed = lr < calib.missingRatio || (lr < MISSING_IF_TUNE_OFF && !melodyOk);
    if (refLen >= 0.12 && squeezed && expected - userLen > 0.15) {
      wouldFlag = 'missing';
      severity = 3 + (1 - Math.min(1, lr));
    } else if (ms === ms && ms >= thr) {
      wouldFlag = 'tune';
      severity = ms / thr;
    } else if (!edge && lr < 1 / calib.lengthTol && expected - userLen > 0.25) {
      wouldFlag = 'short';
      severity = Math.log(1 / lr) / Math.log(calib.lengthTol);
    } else if (!edge && lr > calib.lengthTol && userLen - expected > 0.35) {
      wouldFlag = 'long';
      severity = Math.log(lr) / Math.log(calib.lengthTol);
    }
    words.push({
      index: k, flagged: false, reason: null, detail: '', melodyScore: ms, melodyThreshold: thr,
      lengthRatio: lr, userStart: w.us, userEnd: w.ue, severity, wouldFlag, soundRatio,
    });
  }

  // 6. Pick at most 3, worst first. A tune flag right next to a stronger flag is usually the
  // alignment smearing one mistake onto its neighbour, so it is dropped unless it is strong itself.
  const cands = words.filter((w) => w.wouldFlag).sort((a, b) => b.severity - a.severity);
  const chosen: WordResult[] = [];
  for (const c of cands) {
    if (chosen.length >= MAX_FLAGS) break;
    const nextTo = chosen.find((x) => Math.abs(x.index - c.index) === 1);
    if (nextTo && c.wouldFlag === 'tune' && c.severity < tu.neighbourKeep) continue;
    // Around a skipped word the alignment is unsure, so its neighbours need a clearer case.
    if (nextTo && nextTo.wouldFlag === 'missing' && c.wouldFlag !== 'missing' && c.severity < 1.6) continue;
    chosen.push(c);
  }
  for (const c of chosen) {
    c.flagged = true;
    c.reason = c.wouldFlag;
    c.detail = describe(c, work[c.index], level[c.index], scale);
  }
  const flagged = chosen.map((c) => c.index);
  const verdict = flagged.length ? 'retry' : 'good';
  let message = 'Good.';
  if (flagged.length) {
    const c = words[flagged[0]];
    message = `The ${ordinal(c.index + 1)} word ${c.detail}.`;
  }
  return {
    status: 'ok', verdict, message, words, flagged,
    userStart: act.start * hop, userEnd: act.end * hop, tempo, medianMelody,
    rangeScale: scale, keyShift: 12 * Math.log2(user.medianHz / ref.medianHz),
    alignCost: path.meanLocal, voicedMatch,
  };
}

function describe(wr: WordResult, w: { refP: number[]; userP: number[] }, lvl: number, scale: number): string {
  switch (wr.reason) {
    case 'missing': return 'seems to be skipped';
    case 'short': return 'was held too short';
    case 'long': return 'was held too long';
    default: break;
  }
  // Tune: compare the movement over the word (last third against first third).
  const move = (p: number[]) => {
    const n = p.length;
    if (n < 6) return 0;
    const t = Math.max(2, Math.floor(n / 3));
    let a = 0;
    let b = 0;
    for (let k = 0; k < t; k++) { a += p[k]; b += p[n - 1 - k]; }
    return (b - a) / t;
  };
  const dr = move(w.refP);
  const du = move(w.userP) / (scale || 1);
  if (dr <= -1.5 && du >= 0.5) return 'went up where Rabbi Fessel goes down';
  if (dr >= 1.5 && du <= -0.5) return 'went down where Rabbi Fessel goes up';
  if (Math.abs(dr) >= 2 && Math.abs(du) < 0.7) return 'stayed level where Rabbi Fessel moves';
  if (Math.abs(dr) < 1 && Math.abs(du) >= 2) return 'moved where Rabbi Fessel stays level';
  if (lvl === lvl && lvl >= 1.5) return 'was sung too high';
  if (lvl === lvl && lvl <= -1.5) return 'was sung too low';
  return 'had a different tune';
}

// ---------------------------------------------------------------------------------------------
// Calibration

/**
 * Set thresholds from known-good readings (the first-use calibration: 3 pesukim he knows well).
 * Each result must come from compare() on a reading he says was right.
 */
export function calibrateFromGoodReadings(results: Result[], base: Calibration = defaultCalibration()): Calibration {
  const scores: number[] = [];
  const rel: number[] = [];
  const lens: number[] = [];
  const costs: number[] = [];
  let used = 0;
  for (const r of results) {
    if (r.status !== 'ok') continue;
    used++;
    if (r.alignCost > 0) costs.push(r.alignCost);
    for (const w of r.words) {
      if (w.melodyScore === w.melodyScore) {
        scores.push(w.melodyScore);
        if (r.medianMelody > 0) rel.push(w.melodyScore / r.medianMelody);
      }
      if (w.lengthRatio > 0 && w.index > 0 && w.index < r.words.length - 1) lens.push(Math.max(w.lengthRatio, 1 / w.lengthRatio));
    }
  }
  if (!used || scores.length < 10) return { ...base };
  // Three readings are about 30 words: enough to see that he varies MORE than the defaults allow,
  // not enough to trust that he varies less. So calibration only ever raises the thresholds (a
  // tested version that could lower them raised false alarms from 3% to 19%).
  const floor = clamp(quantile(scores, 0.95) * 1.2, base.tuneFloor, MAX_FLOOR);
  const ratio = clamp(quantile(rel, 0.95) * 1.1, base.tuneRatio, MAX_RATIO);
  const tol = lens.length >= 10 ? clamp(quantile(lens, 0.97) * 1.2, base.lengthTol, MAX_LENGTH_TOL) : base.lengthTol;
  // Typical alignment cost: the highest of his good readings, so none of them would have been refused.
  const typical = costs.length ? Math.max(...costs) : base.alignCostTypical;
  return { ...base, tuneFloor: floor, tuneRatio: ratio, lengthTol: tol, readings: base.readings + used, alignCostTypical: typical };
}

/**
 * He tapped a flagged word: "I sang that right". Loosen the thresholds a little (half-way towards
 * what would have let this word pass), and remember an allowance for this particular word.
 */
export function markWordRight(calib: Calibration, result: Result, wordIndex: number, wordKey?: string): Calibration {
  const w = result.words[wordIndex];
  if (!w) return calib;
  const c: Calibration = { ...calib, wordAllowance: { ...calib.wordAllowance }, corrections: calib.corrections + 1 };
  const reason = w.reason ?? w.wouldFlag;
  if (reason === 'tune' && w.melodyScore === w.melodyScore) {
    const need = w.melodyScore * 1.05;
    const byRatio = result.medianMelody > 0 ? calib.tuneRatio * result.medianMelody : 0;
    if (byRatio >= calib.tuneFloor) {
      const wantRatio = need / result.medianMelody;
      c.tuneRatio = clamp(calib.tuneRatio + 0.25 * (wantRatio - calib.tuneRatio), calib.tuneRatio, MAX_RATIO);
    } else {
      c.tuneFloor = clamp(calib.tuneFloor + 0.25 * (need - calib.tuneFloor), calib.tuneFloor, MAX_FLOOR);
    }
    if (wordKey !== undefined) {
      const extra = Math.max(0, need - w.melodyThreshold) + (calib.wordAllowance[wordKey] ?? 0);
      c.wordAllowance[wordKey] = Math.min(MAX_ALLOWANCE, extra);
    }
  } else if ((reason === 'short' || reason === 'long') && w.lengthRatio > 0) {
    const want = Math.max(w.lengthRatio, 1 / w.lengthRatio) * 1.1;
    c.lengthTol = clamp(calib.lengthTol + 0.5 * (want - calib.lengthTol), calib.lengthTol, MAX_LENGTH_TOL);
  } else if (reason === 'missing') {
    c.missingRatio = clamp(calib.missingRatio * 0.8, 0.12, calib.missingRatio);
  }
  return c;
}

/**
 * "That was right" for a reading: without a word index, every flagged word of the result is taken
 * as sung right; with one, only that word. wordKeys (as passed to compare) give per-word allowances.
 */
export function updateFromCorrection(calib: Calibration, result: Result, wordIndex?: number, wordKeys?: string[]): Calibration {
  if (result && result.status === 'notThisPasuk' && result.alignCost > 0) {
    // He says it was this pasuk: accept readings that line up this loosely from now on.
    const typical = Math.max(calib.alignCostTypical, (result.alignCost / NOT_THIS_PASUK) * 1.05);
    return { ...calib, alignCostTypical: typical, corrections: calib.corrections + 1 };
  }
  if (!result || result.status !== 'ok') return calib;
  const idx = wordIndex === undefined ? result.flagged : [wordIndex];
  let c = calib;
  for (const i of idx) c = markWordRight(c, result, i, wordKeys?.[i]);
  return c;
}

/** Alias of Result. */
export type CompareResult = Result;

function clamp(v: number, lo: number, hi: number): number {
  if (!(v === v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}
