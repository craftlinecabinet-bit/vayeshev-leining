// Tests the tune checker (app/src/engine) on synthetic readings made by tools/engine_testdata.py.
//
// Usage (Node 24):
//   node tools/engine_test.mjs <work_dir> [--only A,D,...] [--limit N] [--tuning '{"penalty":0.4}']
//                                          [--calib '{"tuneFloor":1.8}'] [--quiet]
// <work_dir> holds fessel_<shiur>.f32 (16 kHz mono float32) and cases/ with manifest.json.
// The engine is bundled with esbuild (from app/node_modules) into <work_dir>/build/engine.mjs.
//
// Reports, per kind of case: how often the changed word was caught, how often it was the top flag,
// whether the reason was right, false alarms, the accuracy of the mapped word times, and the time
// per pasuk (both analyses + the comparison). A calibration run (3 good readings) and a
// "that was right" run are reported at the end.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);
const args = process.argv.slice(2);
const work = args[0];
if (!work) {
  console.error('usage: node tools/engine_test.mjs <work_dir> [options]');
  process.exit(2);
}
const opt = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : dflt;
};
const only = opt('only', '') ? opt('only', '').split(',') : null;
const limit = Number(opt('limit', '0')) || 0;
const tuning = JSON.parse(opt('tuning', '{}'));
const calibOverride = JSON.parse(opt('calib', '{}'));
const quiet = args.includes('--quiet');

// Bundle the engine.
const require = createRequire(path.join(repo, 'app', 'package.json'));
const esbuild = require('esbuild');
const outFile = path.join(work, 'build', 'engine.mjs');
await esbuild.build({
  entryPoints: [path.join(repo, 'app', 'src', 'engine', 'index.ts')],
  bundle: true, format: 'esm', platform: 'neutral', outfile: outFile, logLevel: 'warning',
});
const E = await import(pathToFileURL(outFile).href + '?t=' + Date.now());

const timings = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'timings.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(repo, 'data', 'data.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(work, 'cases', 'manifest.json'), 'utf8'));
const SR = 16000;

const byVi = new Map();
for (const [al, A] of Object.entries(timings.aliyos)) for (const P of A.pesukim) byVi.set(P.vi, { al, A, P });
const audioCache = new Map();
function fessel(shiur) {
  if (!audioCache.has(shiur)) {
    const b = fs.readFileSync(path.join(work, `fessel_${shiur}.f32`));
    audioCache.set(shiur, new Float32Array(b.buffer, b.byteOffset, b.length / 4));
  }
  return audioCache.get(shiur);
}
function readI16(file) {
  const b = fs.readFileSync(path.join(work, 'cases', file));
  const v = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
  const f = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) f[i] = v[i] / 32768;
  return f;
}
// Fessel's slice for a pasuk: 1.5 s of context either side, as the app may pass.
const refCache = new Map();
function refFor(vi) {
  if (refCache.has(vi)) return refCache.get(vi);
  const { A, P } = byVi.get(vi);
  const full = fessel(A.shiur);
  const s0 = Math.max(0, P.start - 1.5);
  const e0 = Math.min(full.length / SR, P.end + 1.5);
  const pcm = full.slice(Math.round(s0 * SR), Math.round(e0 * SR));
  const words = P.words.map(([s, e]) => [s - s0, e - s0]);
  const r = { pcm, words, pasukStart: P.start - s0, pasukEnd: P.end - s0, seconds: P.end - P.start };
  refCache.set(vi, r);
  return r;
}

// Warm up the JIT once so the timings reflect steady state, as on a phone after first use.
{
  const r = refFor(manifest.cases.find((c) => c.vi !== undefined).vi);
  for (let k = 0; k < 3; k++) E.analyze(r.pcm, SR);
}

let calib = { ...E.defaultCalibration(), ...calibOverride };
let cases = manifest.cases.filter((c) => !only || only.includes(c.kind));
if (limit) {
  const keep = new Set([...new Set(cases.filter((c) => c.vi !== undefined).map((c) => c.vi))].slice(0, limit));
  cases = cases.filter((c) => c.vi === undefined || keep.has(c.vi));
}

// "True" size of a melody change: the engine's own pitch tracks compared with the known (ground-truth)
// alignment, after removing the key offset of the neighbouring words. This is what a perfect aligner
// would see, so catch rates can be reported against it.
function oracleMagnitude(c, fr, fu, ref) {
  const k = c.target;
  const resid = (q) => {
    const tw = c.truth[q];
    if (!tw) return [];
    const [s, e] = ref.words[q];
    const out = [];
    for (let t = s; t < e; t += 0.01) {
      const i = Math.round(t / 0.01);
      const j = Math.round((tw[0] + ((t - s) / (e - s)) * (tw[1] - tw[0])) / 0.01);
      if (i < fr.n && j < fu.n && fr.voiced[i] && fu.voiced[j]) {
        let d = fu.pitch[j] - fr.pitch[i];
        if (Math.abs(d) > 9) d -= 12 * Math.round(d / 12);
        out.push(d);
      }
    }
    return out;
  };
  const neigh = [];
  for (let q = Math.max(0, k - 2); q <= Math.min(ref.words.length - 1, k + 2); q++) if (q !== k) neigh.push(...resid(q));
  const own = resid(k);
  if (own.length < 5 || neigh.length < 5) return NaN;
  const off = [...neigh].sort((a, b) => a - b)[Math.floor(neigh.length / 2)];
  return Math.sqrt(own.reduce((a, d) => a + Math.min(49, (d - off) ** 2), 0) / own.length);
}

function runCase(c, cal = calib) {
  const user = readI16(c.file);
  let vi = c.vi;
  if (vi === undefined) vi = 1; // status cases are compared against 37:2
  const ref = refFor(vi);
  const t0 = performance.now();
  const fr = E.analyze(ref.pcm, SR);
  const t1 = performance.now();
  const fu = E.analyze(user, SR);
  const t2 = performance.now();
  const keys = ref.words.map((_, k) => `${vi}:${k}`);
  const res = E.compare(fr, ref.words, fu, cal, { pasukStart: ref.pasukStart, pasukEnd: ref.pasukEnd, wordKeys: keys, tuning });
  const t3 = performance.now();
  const oracle = c.kind === 'Bc' || c.kind === 'Bv' || c.kind === 'Bs' ? oracleMagnitude(c, fr, fu, ref) : undefined;
  return { res, fr, fu, ref, oracle, ms: { ref: t1 - t0, user: t2 - t1, compare: t3 - t2, total: t3 - t0 }, audioSec: ref.pcm.length / SR + user.length / SR };
}

const rows = [];
const tropName = (vi, k) => {
  const t = data.verses[vi].w[k]?.t;
  return t ? data.meta.trop[t]?.name ?? t : '?';
};
for (const c of cases) {
  const { res, ms, audioSec, ref, oracle } = runCase(c);
  const row = { id: c.id, kind: c.kind, vi: c.vi, target: c.target, expect: c.expect, meta: c.meta, status: res.status,
    verdict: res.verdict, flagged: res.flagged, reasons: res.flagged.map((i) => res.words[i].reason),
    details: res.flagged.map((i) => res.words[i].detail), ms, audioSec, medianMelody: res.medianMelody,
    alignCost: res.alignCost, voicedMatch: res.voicedMatch, tempo: res.tempo, message: res.message,
    targetScore: c.target != null ? res.words[c.target]?.melodyScore : undefined,
    targetThr: c.target != null ? res.words[c.target]?.melodyThreshold : undefined,
    targetLen: c.target != null ? res.words[c.target]?.lengthRatio : undefined,
    targetWould: c.target != null ? res.words[c.target]?.wouldFlag : undefined,
    nWords: ref.words.length, oracle,
    words: res.words.map((w) => [w.melodyScore, w.lengthRatio, w.soundRatio, w.melodyThreshold].map((v) => Math.round(v * 100) / 100)) };
  // Word-time accuracy against the known truth.
  if (c.truth && res.status === 'ok') {
    const errs = [];
    c.truth.forEach((tw, k) => {
      if (!tw) return;
      errs.push(Math.abs(res.words[k].userStart - tw[0]));
    });
    row.boundaryErr = errs;
  }
  if (c.target != null) {
    row.trop = tropName(c.vi, c.target);
  }
  rows.push(row);
}
fs.writeFileSync(path.join(work, 'engine_test_results.json'), JSON.stringify(rows, null, 0));

// ---------------------------------------------------------------------------------------------
// Report
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const q = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};
const kinds = [...new Set(rows.map((r) => r.kind + (r.meta?.mode ? '_' + r.meta.mode : '')))].sort();
const label = {
  A: 'A  good: other key, uneven tempo', D: 'D  good: + other voice, sloppy pitch, car noise',
  Bc_swap: 'Bc wrong melody (swap), clean', Bv_swap: 'Bv wrong melody (swap), voice+noise',
  Bv_invert: 'Bv melody mirrored, voice+noise', Bv_shift: 'Bv word 3 st off, voice+noise',
  C: 'C  word skipped, voice+noise', F: 'F  word held 2.4x / 0.38x, voice+noise', E: 'E  not a leining',
  S: 'S  good: one sloppy singer', Bs_swap: 'Bs wrong melody (swap), sloppy singer',
};
console.log(`\nTune checker test: ${rows.length} cases. Calibration: floor ${calib.tuneFloor}, ratio ${calib.tuneRatio}, length ${calib.lengthTol}, missing ${calib.missingRatio}${Object.keys(tuning).length ? ', tuning ' + JSON.stringify(tuning) : ''}`);
console.log('kind                                         n   caught  top-1  reason-ok  other-flags/reading  readings-with-false-alarm');
for (const k of kinds) {
  const rs = rows.filter((r) => r.kind + (r.meta?.mode ? '_' + r.meta.mode : '') === k);
  if (k === 'E') continue;
  const n = rs.length;
  const withTarget = rs.filter((r) => r.target != null);
  const caught = withTarget.filter((r) => r.flagged.includes(r.target)).length;
  const top1 = withTarget.filter((r) => r.flagged[0] === r.target).length;
  const reasonOk = withTarget.filter((r) => r.flagged.includes(r.target) && r.reasons[r.flagged.indexOf(r.target)] === r.expect).length;
  const others = rs.map((r) => r.flagged.filter((i) => i !== r.target).length);
  const fa = others.filter((x) => x > 0).length;
  const nonOk = rs.filter((r) => r.status !== 'ok').length;
  console.log(
    `${(label[k] ?? k).padEnd(44)} ${String(n).padStart(3)}  ${withTarget.length ? pct(caught, n).padStart(6) : '     -'}  ${withTarget.length ? pct(top1, n).padStart(5) : '    -'}  ${withTarget.length ? pct(reasonOk, n).padStart(8) : '       -'}  ${(others.reduce((a, b) => a + b, 0) / n).toFixed(2).padStart(10)}           ${pct(fa, n).padStart(6)}${nonOk ? `   (status not ok: ${nonOk})` : ''}`,
  );
}
// Wrong-melody catch rate by size of the change.
const B = rows.filter((r) => r.kind === 'Bv' || r.kind === 'Bc' || r.kind === 'Bs');
if (B.length) {
  console.log('\nWrong melody, caught by size of the change as heard (RMS semitones, true alignment, key removed):');
  for (const [lo, hi] of [[0, 1], [1, 1.5], [1.5, 2], [2, 3], [3, 99]]) {
    const rs = B.filter((r) => r.oracle >= lo && r.oracle < hi);
    if (!rs.length) continue;
    const c = rs.filter((r) => r.flagged.includes(r.target)).length;
    console.log(`  ${lo}-${hi === 99 ? '' : hi} st: ${pct(c, rs.length)} of ${rs.length}`);
  }
  const missed = B.filter((r) => !r.flagged.includes(r.target));
  const tally = {};
  for (const r of missed) tally[r.trop] = (tally[r.trop] || 0) + 1;
  console.log('  missed, by trop of the changed word:', JSON.stringify(tally));
}
const Es = rows.filter((r) => r.kind === 'E');
if (Es.length) {
  console.log('\nNot a leining (want no word list):');
  for (const r of Es) console.log(`  ${r.id.padEnd(14)} status ${r.status.padEnd(9)} flagged ${JSON.stringify(r.flagged)}  "${r.message}"`);
}
const be = rows.filter((r) => r.boundaryErr && (r.kind === 'A' || r.kind === 'D')).flatMap((r) => r.boundaryErr);
if (be.length) console.log(`\nMapped word starts vs truth (A and D): median ${(q(be, 0.5) * 1000).toFixed(0)} ms, 90th pct ${(q(be, 0.9) * 1000).toFixed(0)} ms, 98th pct ${(q(be, 0.98) * 1000).toFixed(0)} ms, n=${be.length}`);
const ms = rows.map((r) => r.ms.total);
const per40 = rows.map((r) => (r.ms.total / r.audioSec) * 80);
console.log(`Time per pasuk (both analyses + compare): median ${q(ms, 0.5).toFixed(1)} ms, max ${Math.max(...ms).toFixed(1)} ms; scaled to 40 s + 40 s of audio: median ${q(per40, 0.5).toFixed(0)} ms`);
console.log(`  split: analyze ref ${q(rows.map((r) => r.ms.ref), 0.5).toFixed(1)} ms, analyze user ${q(rows.map((r) => r.ms.user), 0.5).toFixed(1)} ms, compare ${q(rows.map((r) => r.ms.compare), 0.5).toFixed(1)} ms (medians)`);
const good = rows.filter((r) => r.kind === 'A' || r.kind === 'D' || r.kind === 'S');
if (good.length) {
  const mm = good.map((r) => r.medianMelody).filter((x) => x === x);
  console.log(`Median word melody difference on good readings: median ${q(mm, 0.5).toFixed(2)} st, 90th pct ${q(mm, 0.9).toFixed(2)} st`);
}

// ---------------------------------------------------------------------------------------------
// Calibration from 3 good readings, then "that was right" corrections.
// Run twice: on the D set (a different random voice per pasuk) and on the S set (one fixed, sloppy
// singer, which is what calibration is for). Calibration uses the first 3 good readings; the rest
// are the test. Then every remaining false flag on a good reading is unmarked in turn.
function calibSim(title, goodKind, badKinds) {
  const good = cases.filter((c) => c.kind === goodKind);
  const bad = cases.filter((c) => badKinds.includes(c.kind));
  if (good.length < 10 || !bad.length) return;
  const calibSet = good.slice(0, 3);
  const cal3 = E.calibrateFromGoodReadings(calibSet.map((c) => runCase(c, E.defaultCalibration()).res));
  const ids = new Set(calibSet.map((c) => c.id));
  const evalGood = good.filter((c) => !ids.has(c.id));
  const score = (cal) => {
    let fa = 0;
    for (const c of evalGood) if (runCase(c, cal).res.flagged.length) fa++;
    let caught = 0;
    for (const c of bad) if (runCase(c, cal).res.flagged.includes(c.target)) caught++;
    return { fa: pct(fa, evalGood.length), caught: pct(caught, bad.length) };
  };
  const s0 = score(E.defaultCalibration());
  const s3 = score(cal3);
  console.log(`
Calibration, ${title}: from 3 good readings -> floor ${cal3.tuneFloor.toFixed(2)}, ratio ${cal3.tuneRatio.toFixed(2)}, length ${cal3.lengthTol.toFixed(2)}`);
  console.log(`  defaults:   good readings with a false alarm ${s0.fa.padStart(6)}; wrong word caught (${badKinds.join(', ')}) ${s0.caught}`);
  console.log(`  calibrated: good readings with a false alarm ${s3.fa.padStart(6)}; wrong word caught (${badKinds.join(', ')}) ${s3.caught}`);
  let cal = { ...cal3 };
  let faFirst = 0;
  let faSecond = 0;
  const half = Math.floor(evalGood.length / 2);
  evalGood.forEach((c, n) => {
    const { res, ref } = runCase(c, cal);
    if (res.flagged.length) {
      if (n < half) faFirst++; else faSecond++;
      cal = E.updateFromCorrection(cal, res, undefined, ref.words.map((_, k) => `${c.vi}:${k}`));
    }
  });
  const sC = score(cal);
  console.log(`  unmarking each false flag in turn ("I sang that right"): false alarms ${pct(faFirst, half)} in the first half, ${pct(faSecond, evalGood.length - half)} in the second half`);
  console.log(`    -> floor ${cal.tuneFloor.toFixed(2)}, ratio ${cal.tuneRatio.toFixed(2)}, length ${cal.lengthTol.toFixed(2)}, missing ${cal.missingRatio.toFixed(2)} after ${cal.corrections} corrections; then false alarms ${sC.fa}, wrong word caught ${sC.caught}`);
}
// A different pasuk sung instead: each good reading compared with the reference of the pasuk closest
// in length. Without calibration the checker cannot tell; after calibration ('notThisPasuk') it can.
function wrongPasuk(goodKind) {
  const good = cases.filter((c) => c.kind === goodKind);
  if (good.length < 10) return;
  const cal = E.calibrateFromGoodReadings(good.slice(0, 3).map((c) => runCase(c, E.defaultCalibration()).res));
  const tally = (cl) => {
    let refusedOwn = 0, refused = 0, calledGood = 0, n = 0;
    for (const c of good.slice(3)) {
      if (runCase(c, cl).res.status === 'notThisPasuk') refusedOwn++;
      const dur = byVi.get(c.vi).P.end - byVi.get(c.vi).P.start;
      let best = null;
      for (const [vi, { P }] of byVi) {
        const d = P.end - P.start;
        if (vi !== c.vi && Math.abs(d / dur - 1) < 0.2 && (!best || Math.abs(d - dur) < Math.abs(best.d - dur))) best = { vi, d };
      }
      if (!best) continue;
      n++;
      const r = runCase({ ...c, vi: best.vi }, cl).res;
      if (r.status === 'notThisPasuk') refused++;
      else if (r.verdict === 'good') calledGood++;
    }
    return `wrong pasuk refused ${pct(refused, n)}, called "Good" ${pct(calledGood, n)}; own pasuk refused ${pct(refusedOwn, good.length - 3)}`;
  };
  console.log(`
Wrong pasuk sung (${goodKind} readings vs another pasuk of similar length):`);
  console.log(`  defaults:   ${tally(E.defaultCalibration())}`);
  console.log(`  calibrated: ${tally(cal)}`);
}

// Worst case speed: a 40 s reference slice around the longest pasuk against 40 s of user audio.
function worstCase() {
  let longest = null;
  for (const [vi, { P }] of byVi) if (!longest || P.end - P.start > longest.P.end - longest.P.start) longest = { vi, P, A: byVi.get(vi).A };
  const full = fessel(longest.A.shiur);
  const s0 = Math.max(0, longest.P.start - 6);
  const ref = full.slice(Math.round(s0 * SR), Math.round((s0 + 40) * SR));
  const words = longest.P.words.map(([s, e]) => [s - s0, e - s0]);
  const c = manifest.cases.find((x) => x.vi === longest.vi && x.kind === 'D');
  const u = readI16(c.file);
  const u40 = new Float32Array(40 * SR);
  u40.set(u.subarray(0, Math.min(u.length, u40.length)));
  const ts = [];
  for (let k = 0; k < 13; k++) {
    const t0 = performance.now();
    const fr = E.analyze(ref, SR);
    const fu = E.analyze(u40, SR);
    E.compare(fr, words, fu, E.defaultCalibration(), { pasukStart: longest.P.start - s0, pasukEnd: longest.P.end - s0 });
    if (k >= 3) ts.push(performance.now() - t0);
  }
  console.log(`
Worst case speed (40 s reference slice + 40 s recording): median ${q(ts, 0.5).toFixed(1)} ms, max ${Math.max(...ts).toFixed(1)} ms on this PC`);
}

if (!quiet) {
  calibSim('random voice per pasuk (D vs Bv, C, F)', 'D', ['Bv', 'C', 'F']);
  calibSim('one sloppy singer (S vs Bs)', 'S', ['Bs']);
  wrongPasuk('S');
  worstCase();
}
