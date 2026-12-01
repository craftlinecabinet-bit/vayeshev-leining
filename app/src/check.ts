// The bridge between the drill and the comparison engine (app/src/engine).
import * as engine from './engine';

export interface Flag { index: number; reason: string; detail: string }
export interface CheckResult {
  verdict: 'good' | 'retry' | 'noSinging' | 'tooShort' | 'tooLong' | 'notThisPasuk';
  flagged: Flag[];
  message: string;
  raw: engine.CompareResult;
  keys: string[];
}

const KEY = 'vy.calibration';
const GOOD_KEY = 'vy.calibration.goods';
const load = <T>(k: string, d: T): T => { try { const s = localStorage.getItem(k); return s ? JSON.parse(s) : d; } catch { return d; } };
const store = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

let calib: engine.Calibration = { ...engine.defaultCalibration(), ...load(KEY, {}) };
// His first few good readings, used once to fit the thresholds to his voice (calibration).
let goods: engine.CompareResult[] = load(GOOD_KEY, []);

const refFeatures = new Map<string, engine.Features>();

function learnFrom(r: engine.CompareResult) {
  if (calib.readings > 0 || r.status !== 'ok') return;
  goods.push(r);
  if (goods.length >= 3) {
    calib = engine.calibrateFromGoodReadings(goods, calib);
    goods = [];
    store(KEY, calib);
  }
  store(GOOD_KEY, goods);
}

export const checker = {
  /** ref: Rabbi Fessel's slice for exactly this pasuk; refWords relative to the slice start. */
  check(refKey: string, refPcm: Float32Array, refWords: [number, number][], userPcm: Float32Array): CheckResult {
    let ref = refFeatures.get(refKey);
    if (!ref) {
      ref = engine.analyze(refPcm, 16000);
      if (refFeatures.size > 40) refFeatures.delete(refFeatures.keys().next().value as string);
      refFeatures.set(refKey, ref);
    }
    const user = engine.analyze(userPcm, 16000);
    const keys = refWords.map((_, i) => `${refKey}:${i}`);
    const r = engine.compare(ref, refWords, user, calib, { pasukStart: 0, pasukEnd: refPcm.length / 16000, wordKeys: keys });
    const flagged = r.status === 'ok'
      ? r.flagged.map((i) => ({ index: i, reason: r.words[i].reason || 'tune', detail: r.words[i].detail || 'sounded different' }))
      : [];
    const verdict: CheckResult['verdict'] = r.status !== 'ok' ? r.status : r.verdict;
    if (verdict === 'good') learnFrom(r);
    return { verdict, flagged, message: r.message, raw: r, keys };
  },
  /** He says the reading was right after all. */
  markRight(res: CheckResult) {
    calib = engine.updateFromCorrection(calib, res.raw, undefined, res.keys);
    store(KEY, calib);
    learnFrom(res.raw);
  },
  calibrated: () => calib.readings > 0,
  reset() {
    calib = engine.defaultCalibration();
    goods = [];
    store(KEY, calib);
    store(GOOD_KEY, goods);
  },
};
