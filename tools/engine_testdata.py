"""Build synthetic "user" recordings for testing the tune checker (app/src/engine).

There are no real recordings of the owner, so this makes stand-ins from Rabbi Fessel's own audio
with Praat (via parselmouth), each a known kind of reading:

  A   good, transposed into another key and time-stretched unevenly word by word
  D   good, as A plus a crude different voice (formants shifted), sloppier intonation, narrower
      range, a slow key drift, and car noise
  Bc  one word sung to a different melody (as A otherwise)
  Bv  one word sung to a different melody (as D otherwise)
  C   one word skipped (as D otherwise)
  F   one word held far too long or too short (as D otherwise)
  S   good, one fixed "sloppy singer" for every pasuk (wider intonation errors, narrower range,
      lower key, shifted formants, car noise): the case calibration is meant for
  Bs  one word sung to a different melody by the same sloppy singer
  E*  not a leining: silence, car noise, engine hum, a 1.2 s spoken phrase

The wrong-melody word is changed in one of three ways: 'swap' (the melody of a word with a different
trop, taken from the same aliyah), 'invert' (the word's own melody mirrored, so up becomes down),
or 'shift' (the word sung 3 semitones too high or low). The size of the change (RMS semitones
against the original) is recorded so that catch rates can be reported by size.

Usage (Python with numpy and parselmouth):
  python tools/engine_testdata.py <work_dir> [--limit N] [--workers N] [--kinds S,Bs --append]

<work_dir> gets fessel_<shiur>.f32 (16 kHz mono float32), decoded from audio/<shiur>.mp3 with PyAV
when missing. Cases are written to <work_dir>/cases/ as 16 kHz mono int16 with a manifest.json.
Use a scratch folder outside the repository: nothing here may be committed (the recordings are not
ours to publish).

Then run:  node tools/engine_test.mjs <work_dir>
"""

import json
import math
import os
import sys
from multiprocessing import Pool

import numpy as np

SR = 16000
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def decode_missing(work, timings):
    for A in timings['aliyos'].values():
        dst = os.path.join(work, f"fessel_{A['shiur']}.f32")
        if os.path.exists(dst):
            continue
        import av
        src = os.path.join(REPO, 'audio', f"{A['shiur']}.mp3")
        c = av.open(src)
        st = c.streams.audio[0]
        rs = av.AudioResampler(format='flt', layout='mono', rate=SR)
        chunks = []
        for fr in c.decode(st):
            for o in rs.resample(fr):
                chunks.append(o.to_ndarray().reshape(-1))
        for o in rs.resample(None):
            chunks.append(o.to_ndarray().reshape(-1))
        np.concatenate(chunks).astype(np.float32).tofile(dst)
        print('decoded', src, flush=True)


def load_json(name):
    with open(os.path.join(REPO, 'data', name), encoding='utf-8') as f:
        return json.load(f)


def fast_car_noise(n, rng, hum=False):
    # vectorized version of car_noise using an FFT-shaped spectrum
    spec = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    shape = 1.0 / np.maximum(f, 20.0)  # brown-ish (-6 dB/octave) above 20 Hz
    shape[f < 15] = 0
    out = np.fft.irfft(spec * shape, n)
    out /= (np.std(out) + 1e-9)
    out += 0.25 * rng.standard_normal(n)
    if hum:
        t = np.arange(n) / SR
        fh = rng.uniform(85, 120)
        for h in range(1, 5):
            out += (0.9 / h) * np.sin(2 * math.pi * fh * h * t + rng.uniform(0, 6.28))
    return out / (np.std(out) + 1e-9)


def rms_active(x):
    a = np.abs(x)
    thr = np.percentile(a, 60)
    sel = x[a >= thr]
    return float(np.sqrt(np.mean(sel ** 2))) if len(sel) else float(np.sqrt(np.mean(x ** 2)))


def pitch_tier_points(pt, call):
    n = int(call(pt, 'Get number of points'))
    t = np.array([call(pt, 'Get time from index', i + 1) for i in range(n)])
    v = np.array([call(pt, 'Get value at index', i + 1) for i in range(n)])
    return t, v


def contour(times, values, s, e, med):
    """Semitone contour (re med) of the pitch-tier points inside [s, e], resampled to 50 points."""
    sel = (times >= s) & (times < e)
    if sel.sum() < 6:
        return None
    tt = (times[sel] - s) / max(1e-6, e - s)
    st = 12 * np.log2(values[sel] / med)
    u = np.linspace(0, 1, 50)
    return np.interp(u, tt, st)


def make_case(job):
    import parselmouth
    from parselmouth.praat import call

    rng = np.random.default_rng(job['seed'])
    x = job['x']
    words = job['words']  # pasuk-relative [s, e]
    dur = len(x) / SR
    kind = job['kind']
    snd = parselmouth.Sound(x.astype(np.float64), SR)
    manip = call(snd, 'To Manipulation', 0.01, 70, 450)
    pt = call(manip, 'Extract pitch tier')
    times, vals = pitch_tier_points(pt, call)
    if len(vals) < 20:
        return None
    med = float(np.median(vals))
    st = 12 * np.log2(vals / med)

    voice = kind in ('D', 'Bv', 'C', 'F', 'S', 'Bs')
    sloppy = kind in ('S', 'Bs')
    transpose = -4.0 if sloppy else float(rng.choice([-1, 1]) * rng.uniform(2, 6))
    meta = {'transpose': round(transpose, 2)}

    # Intonation: narrower or wider range, slow key drift, small note-to-note errors.
    if voice:
        scale = 0.8 if sloppy else float(rng.uniform(0.8, 1.1))
        drift_amp = 1.0 if sloppy else float(rng.uniform(0.3, 0.8))
        period = float(rng.uniform(5, 10))
        phase = float(rng.uniform(0, 6.28))
        grid = np.arange(0, dur + 0.3, 0.25)
        jit = rng.normal(0, 0.55 if sloppy else 0.3, len(grid))
        st = scale * st + drift_amp * np.sin(2 * math.pi * times / period + phase) + np.interp(times, grid, jit)
        meta.update(scale=round(scale, 2), drift=round(drift_amp, 2))

    target = None
    if kind in ('Bc', 'Bv', 'Bs'):
        # choose a word to change: long enough, with enough pitch points; not the first or last
        cand = [k for k in range(1, len(words) - 1) if words[k][1] - words[k][0] >= 0.35]
        rng.shuffle(cand)
        mode = job['mode']
        done = False
        for k in cand:
            s, e = words[k]
            sel = (times >= s) & (times < e)
            if sel.sum() < 15:
                continue
            orig = st[sel].copy()
            if mode == 'shift':
                new = orig + float(rng.choice([-3, 3]))
            elif mode == 'invert':
                if np.percentile(orig, 90) - np.percentile(orig, 10) < 2:
                    continue
                m = np.mean(orig)
                new = 2 * m - orig
            else:  # swap with a different trop's melody from this aliyah
                donors = [d for d in job['donors'] if d['trop'] != job['trops'][k]]
                rng.shuffle(donors)
                new = None
                for d in donors[:30]:
                    c = np.array(d['contour'])
                    u = (times[sel] - s) / (e - s)
                    cand_new = np.interp(u, np.linspace(0, 1, len(c)), c)
                    if np.sqrt(np.mean((cand_new - orig) ** 2)) >= 1.5:
                        new = cand_new
                        meta['donorTrop'] = d['trop']
                        break
                if new is None:
                    continue
            # soften the joins over 30 ms
            tt = times[sel]
            ramp = np.clip(np.minimum(tt - s, e - tt) / 0.03, 0, 1)
            new = orig + (new - orig) * ramp
            mag = float(np.sqrt(np.mean((new - orig) ** 2)))
            st = st.copy()
            st[sel] = new
            target = k
            meta.update(mode=mode, magnitude=round(mag, 2), targetTrop=job['trops'][k])
            done = True
            break
        if not done:
            return None

    newv = med * 2 ** ((st + transpose) / 12)
    pt2 = call('Create PitchTier', 'p', 0, dur)
    for t, v in zip(times, newv):
        call(pt2, 'Add point', float(t), float(v))
    call([pt2, manip], 'Replace pitch tier')

    # Uneven time stretch, word by word.
    tempo = float(rng.uniform(0.85, 1.2))
    factors = [tempo * float(rng.uniform(0.8, 1.25)) for _ in words]
    if kind == 'F':
        cand = [k for k in range(1, len(words) - 1) if words[k][1] - words[k][0] >= 0.45]
        if not cand:
            return None
        target = int(rng.choice(cand))
        if rng.random() < 0.5:
            factors[target] = tempo * 2.4
            meta.update(change='long')
        else:
            factors[target] = tempo * 0.38
            meta.update(change='short')
    dt = call(manip, 'Extract duration tier')
    for (s, e), f in zip(words, factors):
        call(dt, 'Add point', max(0.0, s + 0.005), f)
        call(dt, 'Add point', max(0.0, e - 0.005), f)
    call([manip, dt], 'Replace duration tier')
    out = call(manip, 'Get resynthesis (overlap-add)')

    # Ground-truth mapping from original time to new time.
    grid = np.arange(0, dur + 0.001, 0.001)
    pts_t = []
    pts_f = []
    for (s, e), f in zip(words, factors):
        pts_t += [max(0.0, s + 0.005), max(0.0, e - 0.005)]
        pts_f += [f, f]
    fac = np.interp(grid, pts_t, pts_f)
    cum = np.concatenate([[0], np.cumsum(fac[:-1] * 0.001)])

    def newt(t):
        return float(np.interp(t, grid, cum))

    if voice:
        ratio = 1.15 if sloppy else float(rng.choice([rng.uniform(0.86, 0.92), rng.uniform(1.1, 1.18)]))
        out = call(out, 'Change gender', 70, 450, ratio, 0, 1, 1)
        meta['formant'] = round(ratio, 2)
    y = out.values[0].astype(np.float64)

    truth = [[newt(s), newt(e)] for s, e in words]
    if kind == 'C':
        cand = [k for k in range(1, len(words) - 1) if words[k][1] - words[k][0] >= 0.25]
        if not cand:
            return None
        target = int(rng.choice(cand))
        a, b = truth[target]
        ia, ib = int(a * SR), int(b * SR)
        xf = int(0.02 * SR)
        head = y[:ia].copy()
        tail = y[ib:].copy()
        if len(head) > xf and len(tail) > xf:
            r = np.linspace(0, 1, xf)
            head[-xf:] = head[-xf:] * (1 - r) + tail[:xf] * r
            tail = tail[xf:]
            cut = (ib - ia) + xf
        else:
            cut = ib - ia
        y = np.concatenate([head, tail])
        cut_s = cut / SR
        nt = []
        for k, (s, e) in enumerate(truth):
            if k < target:
                nt.append([s, e])
            elif k == target:
                nt.append(None)
            else:
                nt.append([s - cut_s, e - cut_s])
        truth = nt

    # Pad with 0.2-0.6 s either side and add car noise (D-style voices only), random level.
    pre = float(rng.uniform(0.2, 0.6))
    post = float(rng.uniform(0.2, 0.6))
    y = np.concatenate([np.zeros(int(pre * SR)), y, np.zeros(int(post * SR))])
    truth = [None if w is None else [w[0] + pre, w[1] + pre] for w in truth]
    sig = rms_active(y)
    if voice:
        snr = 15.0 if sloppy else float(rng.uniform(12, 22))
        nz = fast_car_noise(len(y), rng, hum=rng.random() < 0.3)
        y = y + nz * sig / (10 ** (snr / 20))
        meta['snr'] = round(snr, 1)
    else:
        y = y + rng.standard_normal(len(y)) * sig * 1e-3
    y = y / (np.max(np.abs(y)) + 1e-9) * float(rng.uniform(0.3, 0.9))
    return y, truth, target, meta


def run_job(job):
    try:
        res = make_case(job)
    except Exception as ex:  # report and carry on
        return {'id': job['id'], 'error': repr(ex)}
    if res is None:
        return {'id': job['id'], 'skipped': True}
    y, truth, target, meta = res
    path = os.path.join(job['out'], job['id'] + '.i16')
    (np.clip(y, -1, 1) * 32767).astype(np.int16).tofile(path)
    expect = None
    if job['kind'] in ('Bc', 'Bv', 'Bs'):
        expect = 'tune'
    elif job['kind'] == 'C':
        expect = 'missing'
    elif job['kind'] == 'F':
        expect = meta.get('change')
    return {
        'id': job['id'], 'kind': job['kind'], 'vi': job['vi'], 'aliyah': job['aliyah'], 'file': job['id'] + '.i16',
        'target': target, 'expect': expect, 'truth': truth, 'meta': meta, 'seconds': round(len(y) / SR, 2),
    }


def main():
    work = sys.argv[1]
    limit = None
    workers = max(1, (os.cpu_count() or 4) - 2)
    kinds = None
    args = sys.argv[2:]
    append = '--append' in args
    for i, a in enumerate(args):
        if a == '--limit':
            limit = int(args[i + 1])
        if a == '--workers':
            workers = int(args[i + 1])
        if a == '--kinds':
            kinds = args[i + 1].split(',')
    out = os.path.join(work, 'cases')
    os.makedirs(out, exist_ok=True)
    timings = load_json('timings.json')
    data = load_json('data.json')
    verses = data['verses']
    decode_missing(work, timings)

    import parselmouth

    jobs = []
    extra = []
    for al, A in sorted(timings['aliyos'].items(), key=lambda kv: int(kv[0])):
        full = np.fromfile(os.path.join(work, f"fessel_{A['shiur']}.f32"), dtype=np.float32)
        # donor contours for 'swap': every word of this aliyah with its trop
        snd = parselmouth.Sound(full.astype(np.float64), SR)
        pitch = snd.to_pitch_ac(time_step=0.01, pitch_floor=70, pitch_ceiling=450)
        pv = pitch.selected_array['frequency']
        pt = pitch.xs()
        voiced = pv > 0
        med = float(np.median(pv[voiced]))
        donors = []
        for P in A['pesukim']:
            w = verses[P['vi']]['w']
            for k, (s, e) in enumerate(P['words']):
                c = contour(pt[voiced], pv[voiced], s, e, med)
                if c is not None and e - s >= 0.3:
                    donors.append({'trop': w[k]['t'], 'contour': [round(float(v), 3) for v in c]})
        pes = A['pesukim'] if limit is None else A['pesukim'][: max(1, limit // 7 + 1)]
        for P in pes:
            vi = P['vi']
            s0, e0 = P['start'], P['end']
            x = full[int(s0 * SR): int(e0 * SR)]
            words = [[max(0.0, s - s0), min(e0 - s0, e - s0)] for s, e in P['words']]
            trops = [w['t'] for w in verses[vi]['w']]
            base = {'x': x, 'words': words, 'trops': trops, 'donors': donors, 'vi': vi, 'aliyah': int(al), 'out': out}
            for kind, mode, salt in [('A', None, 1), ('D', None, 2), ('Bc', 'swap', 3), ('Bv', 'swap', 4),
                                     ('Bv', 'invert', 5), ('Bv', 'shift', 6), ('C', None, 7), ('F', None, 8),
                                     ('S', None, 9), ('Bs', 'swap', 10)]:
                if kinds is not None and kind not in kinds:
                    continue
                jid = f"{vi:03d}_{kind}{'_' + mode if mode else ''}"
                jobs.append(dict(base, id=jid, kind=kind, mode=mode, seed=vi * 100 + salt))
        if al == '1' and A.get('introEnd', 0) > 2:
            extra.append((full, A))
    print(f'{len(jobs)} jobs on {workers} workers', flush=True)
    with Pool(workers) as pool:
        results = []
        for i, r in enumerate(pool.imap_unordered(run_job, jobs, chunksize=2)):
            results.append(r)
            if (i + 1) % 50 == 0:
                print(f'  {i + 1}/{len(jobs)}', flush=True)

    if append:
        with open(os.path.join(out, 'manifest.json'), encoding='utf-8') as f:
            manifest = json.load(f)
        have = {c['id'] for c in manifest['cases']}
        manifest['cases'] += [r for r in results if 'file' in r and r['id'] not in have]
        manifest['errors'] += [r for r in results if 'error' in r]
        with open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8') as f:
            json.dump(manifest, f)
        print('cases', len(manifest['cases']), 'errors', len(manifest['errors']))
        return

    # Status cases (E): not a leining of the pasuk.
    rng = np.random.default_rng(7)
    status_cases = []

    def write(name, y, **kw):
        y = y / (np.max(np.abs(y)) + 1e-9) * kw.pop('peak', 0.5)
        (np.clip(y, -1, 1) * 32767).astype(np.int16).tofile(os.path.join(out, name + '.i16'))
        status_cases.append(dict(id=name, file=name + '.i16', seconds=round(len(y) / SR, 2), **kw))

    write('E_silence', rng.standard_normal(3 * SR) * 1e-4, kind='E', expectStatus='noSinging', peak=0.0005)
    write('E_carnoise', fast_car_noise(5 * SR, rng), kind='E', expectStatus='noSinging', peak=0.3)
    write('E_hum', fast_car_noise(5 * SR, rng, hum=True), kind='E', expectStatus='noSinging', peak=0.3)
    if extra:
        full, A = extra[0]
        for i, st in enumerate([0.4, 1.6, 2.8]):
            seg = full[int(st * SR): int((st + 1.2) * SR)].astype(np.float64)
            y = np.concatenate([np.zeros(int(0.4 * SR)), seg, np.zeros(int(0.4 * SR))])
            y = y + fast_car_noise(len(y), rng) * rms_active(seg) / 10 ** (16 / 20)
            write(f'E_spoken{i}', y, kind='E', expectStatus='tooShort')
    manifest = {'sr': SR, 'cases': [r for r in results if 'file' in r] + status_cases,
                'skipped': [r['id'] for r in results if r.get('skipped')],
                'errors': [r for r in results if 'error' in r]}
    with open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f)
    print('cases', len(manifest['cases']), 'skipped', len(manifest['skipped']), 'errors', len(manifest['errors']))
    for e in manifest['errors'][:5]:
        print('  error', e)


if __name__ == '__main__':
    main()
