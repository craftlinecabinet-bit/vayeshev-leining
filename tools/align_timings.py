"""Work out where each pasuk and each word starts and ends in Rabbi Chaim Fessel's
seven Vayeshev leining recordings, and write data/timings.json (HANDOFF section 6.1).

Run (about a minute):
    C:/Users/mdanziger/Desktop/AIQ/Nusach/.venv/Scripts/python.exe tools/align_timings.py
Options: --aliyos 1,3 (re-time only those; the others are kept from the existing file),
         --out <file>, --debug (also print every phrase).

Inputs:  audio/<shiur>.mp3 (git-ignored) and data/data.json.
Output:  data/timings.json, every pasuk "checked": false (Michael checks them by ear),
         and a report on screen listing the pesukim it is least sure of.

How it works, in short:
  1. Decode each MP3 to 16 kHz mono. The recordings carry a DC offset and a low hum,
     so loudness is measured only in the 300-4000 Hz band, where the hum is absent.
  2. Find the spoken announcement at the start (speech has short, gliding voiced
     stretches; chant has long, level notes) and start after it.
  3. Find every pause: a stretch near the noise floor, including any audible breath.
  4. Align the whole aliyah's word sequence to those pauses in one dynamic program.
     Each stretch of singing between two chosen pauses is a "phrase" of whole words.
     A phrase costs more the further its length is from its expected length
     (syllables, plus extra time for each word's trop, plus the held note before a
     pause). Each junction costs according to how likely Fessel is to pause there
     (almost always at sof pasuk, usually at esnachta, sometimes at other disjunctive
     trop, rarely at a connector), how long the pause is (he breathes longest between
     pesukim), and where the melody came to rest (sof pasuk ends on the low tonic,
     esnachta and zakef on the reciting note, revii far below it). Skipped pauses cost
     according to how long they are. Tempo and the extra time per trop are then
     re-fitted from the result and the alignment is run again (three passes).
  5. Inside each phrase, every syllable is lined up with the dips in vowel loudness
     and breaks in voicing that consonants make, weighted by expected lengths; word
     boundaries are the starts of each word's first syllable.
  6. Pasuk start = onset of its first sound minus 0.05 s; pasuk end = where the last
     sound has decayed into the noise, before the breath. Inside a pasuk, a word runs
     on through any pause to the next word's start, so the words tile the pasuk.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path

import av
import numpy as np
import parselmouth

REPO = Path(__file__).resolve().parent.parent
AUDIO = REPO / "audio"
DATA = REPO / "data" / "data.json"
OUT = REPO / "data" / "timings.json"

SHIURIM = {1: 1005617, 2: 1005618, 3: 1005619, 4: 1005620, 5: 1005621, 6: 1005622, 7: 1005623}

SR = 16000          # analysis sample rate
HOP = 160           # 10 ms frames
FPS = SR // HOP     # frames per second
LEAD_IN = 0.05      # a pasuk/word starts this long before its first sound

# ---------------------------------------------------------------------------
# Priors
# ---------------------------------------------------------------------------
# Extra time a word's trop adds, in syllable-equivalents (melisma and pausal
# lengthening). Starting guesses; they are re-fitted from the recordings.
TROP_EXTRA = {
    "sof_pasuk": 1.5, "esnachta": 1.5, "segol": 2.5, "shalsheles": 10.0,
    "zakef_katon": 1.5, "zakef_godol": 2.5, "tipcha": 0.8, "revii": 1.5,
    "zarka": 2.5, "pashta": 1.2, "yesiv": 1.5, "tevir": 1.2, "geresh": 1.0,
    "gershayim": 1.5, "karnei_para": 8.0, "telisha_gedola": 3.5, "pazer": 7.0,
    "munach_legarmeh": 1.0, "munach": 0.3, "mahpach": 0.4, "mercha": 0.3,
    "mercha_kefula": 1.0, "darga": 0.6, "kadma": 0.5, "telisha_ketana": 0.8,
    "yerach_ben_yomo": 1.0,
    "_final": 1.0,   # not a trop: the held last note before every pause
}
# Chance that Fessel pauses (breathes or stops) after a word, by its trop level.
PAUSE_PROB = {0: 0.99, 1: 0.85, 2: 0.45, 3: 0.30, 4: 0.30, 9: 0.06}
SHEVA_WEIGHT = 0.5  # a said sheva is a short syllable


# ---------------------------------------------------------------------------
# Text
# ---------------------------------------------------------------------------
def word_syllables(tr: str) -> float:
    """Syllable weight of a word from its transliteration."""
    total = 0.0
    for syl in re.split(r"[·\-]", tr):
        if not syl.strip("*"):
            continue
        total += SHEVA_WEIGHT if "ᵉ" in syl else 1.0
    return total


def load_text():
    d = json.loads(DATA.read_text(encoding="utf-8"))
    levels = {code: t["lvl"] for code, t in d["meta"]["trop"].items()}
    aliyos = {}
    for vi, v in enumerate(d["verses"]):
        if v["a"] not in SHIURIM:
            continue  # maftir: no recording
        for wi, w in enumerate(v["w"]):
            lvl = levels[w["t"]]
            if w.get("pq"):
                lvl = min(lvl, 4)  # paseq line: a small stop
            aliyos.setdefault(v["a"], []).append({
                "vi": vi, "wi": wi, "ref": f"{v['c']}:{v['v']}", "tr": w["tr"],
                "trop": w["t"], "lvl": 0 if wi == len(v["w"]) - 1 else lvl,
                "syl": word_syllables(w["tr"]),
                "last": wi == len(v["w"]) - 1,
            })
    return aliyos, levels


# ---------------------------------------------------------------------------
# Audio and features
# ---------------------------------------------------------------------------
def decode(path: Path):
    """16 kHz mono float64 samples and the file's true duration in seconds."""
    c = av.open(str(path))
    s = c.streams.audio[0]
    rs = av.AudioResampler(format="flt", layout="mono", rate=SR)
    chunks, n_native = [], 0
    for fr in c.decode(s):
        n_native += fr.samples
        for o in rs.resample(fr):
            chunks.append(o.to_ndarray().reshape(-1))
    for o in rs.resample(None):
        chunks.append(o.to_ndarray().reshape(-1))
    rate = s.rate
    c.close()
    x = np.concatenate(chunks).astype(np.float64)
    return x - x.mean(), n_native / rate


def band_db(S, f, lo, hi):
    m = (f >= lo) & (f <= hi)
    return 10 * np.log10(S[:, m].sum(1) + 1e-9)


def smooth(a, n):
    if n <= 1:
        return a
    k = np.ones(n) / n
    return np.convolve(np.pad(a, (n // 2, n - 1 - n // 2), mode="edge"), k, mode="valid")


def features(x):
    nfft = 512
    n = len(x) // HOP
    xp = np.pad(x, (nfft // 2, nfft // 2))
    frames = np.lib.stride_tricks.sliding_window_view(xp, nfft)[::HOP][:n] * np.hanning(nfft)
    S = np.abs(np.fft.rfft(frames, axis=1)) ** 2
    f = np.fft.rfftfreq(nfft, 1 / SR)
    eb = smooth(band_db(S, f, 300, 4000), 3)    # overall loudness, hum excluded
    ev = smooth(band_db(S, f, 400, 2000), 3)    # vowel loudness (dips at consonants)
    # pitch on a band-passed copy so the hum is not taken for a voice
    X = np.fft.rfft(x)
    fx = np.fft.rfftfreq(len(x), 1 / SR)
    X[(fx < 150) | (fx > 4000)] = 0
    xb = np.fft.irfft(X, len(x))
    p = parselmouth.Sound(xb, SR).to_pitch_ac(time_step=0.01, pitch_floor=75, pitch_ceiling=450)
    pf = p.selected_array["frequency"]
    idx = np.clip(np.round((np.arange(n) / FPS - p.xs()[0]) * FPS).astype(int), 0, len(pf) - 1)
    f0 = pf[idx]
    return {"eb": eb, "ev": ev, "f0": f0, "n": n}


def levels_of(ft, a, b):
    seg = ft["eb"][a:b]
    lo, hi = np.percentile(seg, 3), np.percentile(seg, 90)
    return lo, hi


# ---------------------------------------------------------------------------
# Intro (spoken announcement) and end
# ---------------------------------------------------------------------------
def plateaus(f0, min_len=25, tol=0.6):
    """Frames that sit inside a level note: voiced, pitch within +-tol semitones
    for at least min_len frames (chant). Speech glides, so it rarely has these."""
    n = len(f0)
    out = np.zeros(n, bool)
    semi = np.where(f0 > 0, 12 * np.log2(np.maximum(f0, 1) / 100), np.nan)
    i = 0
    while i < n:
        if np.isnan(semi[i]):
            i += 1
            continue
        j = i
        lo = hi = semi[i]
        while j + 1 < n and not np.isnan(semi[j + 1]):
            lo2, hi2 = min(lo, semi[j + 1]), max(hi, semi[j + 1])
            if hi2 - lo2 > 2 * tol:
                break
            lo, hi = lo2, hi2
            j += 1
        if j - i + 1 >= min_len:
            out[i:j + 1] = True
            i = j + 1
        else:
            i += 1
    return out


def find_chant_span(ft):
    """(intro_speech_end, chant_start, chant_end) in frames."""
    eb, f0, n = ft["eb"], ft["f0"], ft["n"]
    lo, hi = levels_of(ft, 0, n)
    loud = eb > lo + 0.3 * (hi - lo)
    pl = plateaus(f0)
    # first place where level notes make up most of a 3 s window: chant has begun
    win = 3 * FPS
    dens = np.convolve(pl.astype(float), np.ones(win) / win, mode="valid")
    w0 = int(np.argmax(dens > 0.25))
    first = w0 + int(np.argmax(pl[w0:w0 + win]))   # first level note in that window
    # walk back from there to the last silence of at least 0.4 s: the chant starts after it
    k = first
    quiet = 0
    while k > 0:
        if not loud[k]:
            quiet += 1
            if quiet >= 0.4 * FPS:
                break
        else:
            quiet = 0
        k -= 1
    gap_start = k
    while k < n:
        while k < n and not loud[k:k + 8].all():   # next loud stretch of 80 ms or more
            k += 1
        if (f0[k:k + 15] > 0).any():               # the voice starts within 0.15 s: chant
            break
        while k < n and loud[k]:                   # an in-breath before the chant: skip it
            k += 1
    chant_start = k
    # speech end = end of the last loud stretch (>= 0.1 s) before the gap (0 if no intro)
    j = gap_start
    intro_end = 0
    while j > 0:
        if loud[j] and loud[max(0, j - 10):j].all():
            intro_end = j + 1
            break
        j -= 1
    # chant end: last loud frame of the file
    e = n - 1
    while e > 0 and not loud[max(0, e - 15):e + 1].all():   # last loud stretch of 150 ms+
        e -= 1
    return intro_end, chant_start, e + 1


# ---------------------------------------------------------------------------
# Pauses
# ---------------------------------------------------------------------------
def find_pauses(ft, a, b, frac=0.3, merge_gap=0.12, min_len=0.08):
    """Pauses between frames a and b: stretches near the noise floor, together with
    any audible breath (an unvoiced stretch of 0.2 s or more, quieter than the chant).
    Returns arrays start, end (frames), and length (s)."""
    eb, f0 = ft["eb"], ft["f0"]
    lo, hi = levels_of(ft, a, b)
    thr = lo + frac * (hi - lo)
    sil = eb[a:b] < thr
    unv = f0[a:b] == 0
    i = 0
    while i < len(unv):
        if unv[i]:
            j = i
            while j < len(unv) and unv[j]:
                j += 1
            if j - i >= 0.2 * FPS and eb[a + i:a + j].max() < lo + 0.75 * (hi - lo):
                sil[i:j] = True   # breath
            i = j
        else:
            i += 1
    runs = []
    i = 0
    while i < len(sil):
        if sil[i]:
            j = i
            while j < len(sil) and sil[j]:
                j += 1
            runs.append([a + i, a + j])
            i = j
        else:
            i += 1
    # merge runs split by a short, weak blip (breath, click): not a sung note
    merged = []
    for r in runs:
        if (merged and (r[0] - merged[-1][1]) <= merge_gap * FPS
                and eb[merged[-1][1]:r[0]].max() < lo + 0.6 * (hi - lo)):
            merged[-1][1] = r[1]
        else:
            merged.append(r)
    merged = [r for r in merged if (r[1] - r[0]) >= min_len * FPS]
    st = np.array([r[0] for r in merged], int)
    en = np.array([r[1] for r in merged], int)
    return st, en, (en - st) / FPS


def local_semitones(f0, win_s=30):
    """Pitch in semitones relative to the running median of the voice (+-win_s/2),
    so a slow drift in key does not matter."""
    n = len(f0)
    semi = np.full(n, np.nan)
    v = f0 > 0
    lg = np.where(v, 12 * np.log2(np.maximum(f0, 1)), np.nan)
    step = 2 * FPS
    half = win_s * FPS // 2
    centers = np.arange(0, n, step)
    meds = np.array([np.nanmedian(lg[max(0, c - half):c + half]) if v[max(0, c - half):c + half].any()
                     else np.nan for c in centers])
    meds = np.where(np.isnan(meds), np.nanmedian(lg), meds)
    ref = np.interp(np.arange(n), centers, meds)
    semi[v] = lg[v] - ref[v]
    return semi


def final_pitch(semi, t_end, look=0.3):
    """Median pitch (semitones) of the last voiced 0.1 s within `look` s before t_end."""
    k1 = int(round(t_end * FPS))
    seg = semi[max(0, k1 - int(look * FPS)):k1]
    seg = seg[~np.isnan(seg)]
    if len(seg) < 5:
        return None
    return float(np.median(seg[-10:]))


def pause_strength(length):
    """How sure we are that a quiet stretch of this length is a real pause rather than
    a stop consonant: 0.08 s ~ 0.2, 0.14 s ~ 0.5, 0.25 s ~ 0.94."""
    return 1 / (1 + np.exp(-(length - 0.14) / 0.04))


# ---------------------------------------------------------------------------
# Phrase alignment: words <-> pauses
# ---------------------------------------------------------------------------
def word_weights(words, extra):
    return np.array([w["syl"] + extra.get(w["trop"], 0.5) for w in words])


# Where the melody comes to rest just before a pause, in semitones from the reader's
# running median pitch. Measured on these recordings (first pass): sof pasuk ends on the
# low tonic, about -1.8 (72% between -3 and -1); esnachta, zakef, tipcha and tevir end on
# the reciting note, about 0 (90% between -1 and +1); revii ends far down, about -6.
CADENCE = {
    "sof_pasuk": (-1.8, 0.7, 0.8),
    "esnachta": (0.1, 0.6, 0.85), "zakef_katon": (0.1, 0.6, 0.8), "zakef_godol": (0.3, 0.7, 0.8),
    "tipcha": (0.0, 0.7, 0.75), "tevir": (0.1, 0.6, 0.8), "segol": (0.1, 0.7, 0.7),
    "revii": (-5.8, 1.0, 0.85), "pashta": (1.0, 1.0, 0.6), "telisha_gedola": (-7.5, 1.2, 0.6),
}
CADENCE_BACKGROUND = [(-1.8, 0.7, 0.25), (0.1, 0.6, 0.5), (-5.8, 1.0, 0.1), (1.0, 1.0, 0.05)]


def _gauss(x, mu, sd):
    return np.exp(-0.5 * ((x - mu) / sd) ** 2) / (sd * math.sqrt(2 * math.pi))


def cadence_cost(trop, fp):
    """Cost (negative log-likelihood ratio against the background) of seeing final pitch
    fp at a pause that follows a word with this trop. 0 where the pitch is unknown."""
    uni = 1 / 18
    bg = sum(w * _gauss(fp, mu, sd) for mu, sd, w in CADENCE_BACKGROUND) + 0.1 * uni
    if trop in CADENCE:
        mu, sd, w = CADENCE[trop]
        p = w * _gauss(fp, mu, sd) + (1 - w) * uni
    else:
        p = bg
    c = -np.log(p / bg)
    return np.where(np.isnan(fp), 0.0, c)


# Pause length (s) by the trop level of the word before it, as (median, spread in log
# units). Measured on a first pass: Fessel breathes longest between pesukim.
PAUSE_LEN = {0: (0.49, 0.30), 1: (0.36, 0.40), 2: (0.31, 0.45), 3: (0.31, 0.45),
             4: (0.31, 0.45), 9: (0.30, 0.50)}
PAUSE_LEN_BACKGROUND = (0.33, 0.50)


def pause_len_cost(lvl, length):
    """Negative log-likelihood ratio of a pause this long after a word of this level.
    Each level's lengths are a log-normal with a 15% allowance for odd ones."""
    x = np.log(np.maximum(length, 0.05))

    def dens(mu, sd):
        return np.exp(-0.5 * ((x - np.log(mu)) / sd) ** 2) / sd

    mu, sd = PAUSE_LEN[lvl]
    mb, sb = PAUSE_LEN_BACKGROUND
    p = 0.85 * dens(mu, sd) + 0.15 * dens(mb, 0.8)
    return -np.log(p / dens(mb, sb))


def dur_cost(D, E):
    sig = np.sqrt(0.2 ** 2 + (0.35 / np.maximum(E, 0.1)) ** 2)
    return (np.log(np.maximum(D, 0.05) / E)) ** 2 / (2 * sig ** 2)


def align_phrases(words, ps, pe, plen, fp, t_start, t_end, tempo, extra, kmax=14,
                  cad_weight=1.0):
    """Dynamic program over (word, pause) pairs. Node 0 is the chant start, nodes
    1..M the pauses, node M+1 the chant end. fp[j] is the final pitch before pause j.
    Returns the path as (last word index of phrase, node index) pairs, its total cost,
    node start and end times, and F+B: for every (words done, node) state, the cost of
    the best complete alignment through it (used to measure how sure each choice is)."""
    W = len(words)
    M = len(ps)
    fpn = np.concatenate([[np.nan], fp, [np.nan]])
    cad = {t: cad_weight * cadence_cost(t, fpn) for t in {w["trop"] for w in words}}
    nst = np.concatenate([[t_start], ps / FPS, [t_end]])   # node start time (s)
    nen = np.concatenate([[t_start], pe / FPS, [t_end]])   # node end time (s)
    lens = np.concatenate([[0.0], plen, [0.0]])
    q = np.concatenate([[1.0], np.clip(pause_strength(plen), 1e-3, 1 - 1e-3), [1.0]])
    with np.errstate(divide="ignore"):
        skip = -np.log(1 - q)
    skip[0] = skip[-1] = 0
    cskip = np.concatenate([[0.0], np.cumsum(skip)])       # cskip[k] = sum skip[0..k-1]
    use = -np.log(q)
    N = M + 2
    wt = word_weights(words, extra) * tempo
    cw = np.concatenate([[0.0], np.cumsum(wt)])
    pp = np.array([PAUSE_PROB[w["lvl"]] for w in words])
    nopause = -np.log(1 - pp)
    cnop = np.concatenate([[0.0], np.cumsum(nopause)])
    # long pauses at weak junctions are unlikely
    maxlen = {0: 9, 1: 9, 2: 0.6, 3: 0.45, 4: 0.45, 9: 0.3}
    plc = {lv: pause_len_cost(lv, lens) for lv in PAUSE_LEN}

    INF = 1e18
    D = nst[None, :] - nen[:, None]               # D[m, m'] = sung time between nodes
    valid = (D > 0.15) & (np.arange(N)[None, :] > np.arange(N)[:, None])
    skipmat = cskip[None, :N] - cskip[1:N + 1][:, None]  # skip cost of nodes m+1..m'-1
    skipmat = np.where(valid, skipmat, 0)

    def block(k, k2, rows):
        """Cost of words k..k2-1 forming one phrase from node m (rows) to node m' (cols)."""
        last = k2 - 1
        E = cw[k2] - cw[k] + extra["_final"] * tempo
        jn = cnop[last] - cnop[k]                     # no pause inside the phrase
        if k2 == W:
            cols = np.array([N - 1])
            jcost = np.zeros(1)
        else:
            cols = np.arange(1, N - 1)
            lv = words[last]["lvl"]
            jcost = (-np.log(pp[last]) + use[cols] + 6.0 * np.maximum(0, lens[cols] - maxlen[lv])
                     + cad[words[last]["trop"]][cols] + plc[lv][cols])
        c = dur_cost(D[np.ix_(rows, cols)], E) + skipmat[np.ix_(rows, cols)] + jn + jcost[None, :]
        return cols, np.where(valid[np.ix_(rows, cols)], c, INF)

    # forward pass: F[k, m] = best cost with words 0..k-1 done and word k-1 ending at node m
    F = np.full((W + 1, N), INF)
    back = np.full((W + 1, N, 2), -1, int)
    F[0, 0] = 0.0
    for k in range(W):
        live = np.where(F[k] < INF)[0]
        if len(live) == 0:
            continue
        for k2 in range(k + 1, min(W, k + kmax) + 1):
            cols, c = block(k, k2, live)
            c = c + F[k, live][:, None]
            arg = np.argmin(c, axis=0)
            val = c[arg, np.arange(len(cols))]
            upd = val < F[k2, cols]
            F[k2, cols[upd]] = val[upd]
            back[k2, cols[upd], 0] = k
            back[k2, cols[upd], 1] = live[arg[upd]]
    # backward pass: B[k, m] = best cost of finishing words k.. from node m
    B = np.full((W + 1, N), INF)
    B[W, N - 1] = 0.0
    allrows = np.arange(N)
    for k in range(W - 1, -1, -1):
        for k2 in range(k + 1, min(W, k + kmax) + 1):
            cols, c = block(k, k2, allrows)
            c = c + B[k2, cols][None, :]
            B[k] = np.minimum(B[k], c.min(axis=1))
    path = []
    k, m = W, N - 1
    total = F[k, m]
    while k > 0:
        path.append((k - 1, m))
        k, m = back[k, m]
    path.reverse()
    return path, total, nst, nen, F + B


def phrases_from_path(path, nst, nen):
    out = []
    prev_k, prev_m = -1, 0
    for k, m in path:
        out.append({"w0": prev_k + 1, "w1": k, "t0": nen[prev_m], "t1": nst[m],
                    "pause_before": nen[prev_m] - nst[prev_m] if prev_m else None})
        prev_k, prev_m = k, m
    return out


def fit_extras(all_phrases, all_words, tempos, prior, lam=4.0):
    """Re-estimate tempo per aliyah and extra time per trop from phrase lengths
    (ridge regression toward the prior)."""
    codes = sorted(prior)
    ci = {c: i for i, c in enumerate(codes)}
    # model: D / tempo_a = syl + extra[trop]  ->  solve for extras with tempo fixed, then tempo
    for _ in range(3):
        A, y = [], []
        for a, phs in all_phrases.items():
            ws = all_words[a]
            for ph in phs:
                row = np.zeros(len(codes))
                row[ci["_final"]] = 1
                syl = 0.0
                for w in ws[ph["w0"]:ph["w1"] + 1]:
                    row[ci[w["trop"]]] += 1
                    syl += w["syl"]
                A.append(row)
                y.append((ph["t1"] - ph["t0"]) / tempos[a] - syl)
        A, y = np.array(A), np.array(y)
        p0 = np.array([prior[c] for c in codes])
        ex = np.linalg.solve(A.T @ A + lam * np.eye(len(codes)), A.T @ y + lam * p0)
        ex = np.clip(ex, 0.0, 20.0)
        extra = dict(zip(codes, ex))
        for a, phs in all_phrases.items():
            ws = all_words[a]
            sung = sum(ph["t1"] - ph["t0"] for ph in phs)
            wsum = word_weights(ws, extra).sum() + len(phs) * extra["_final"]
            tempos[a] = sung / wsum
    return extra, tempos


# ---------------------------------------------------------------------------
# Words inside a phrase
# ---------------------------------------------------------------------------
def boundary_evidence(ft, a, b):
    """For frames a..b-1, how much each looks like the start of a new word:
    a dip in vowel loudness (consonant) and/or a break in voicing."""
    ev = ft["ev"]
    seg = ev[a:b]
    n = len(seg)
    w = 8  # look 80 ms each side
    pad = np.pad(seg, (w, w), mode="edge")
    win = np.lib.stride_tricks.sliding_window_view(pad, w + 1)
    left_max = win[:n].max(axis=1)          # max over [f-w, f]
    right_max = win[w:w + n].max(axis=1)    # max over [f, f+w]
    depth = np.minimum(left_max, right_max) - seg
    s = 1 / (1 + np.exp(-(depth - 6) / 2))
    unv = ft["f0"][a:b] == 0
    s = np.clip(s + 0.25 * unv, 0.02, 0.98)
    return s, depth


VOWELS = set("aeiouōᵉ")


def onset_weight(syl):
    """How sharply the start of this syllable should show in the sound: an obstruent
    (b, d, k, s, sh, ch, t, tz...) makes a clear dip or voicing break, a sonorant
    (l, m, n, r, y, v) a smaller one, and a syllable that starts with a vowel
    (aleph, ayin) often none."""
    s = syl.strip("*").lower()
    onset = ""
    for ch in s:
        if ch in VOWELS:
            break
        onset += ch
    if not onset:
        return 0.2
    if onset in ("h",):
        return 0.5
    if onset[0] in "lmnryvw":
        return 0.6
    return 1.0


def syllable_units(words, extra, held=None):
    """Every syllable of the phrase as (weight, min_frames, starts_word, onset_weight).
    A said sheva is short; the stressed syllable carries the trop's extra time, and
    the phrase's last word also the held note before the pause."""
    units = []
    held = {len(words) - 1} if held is None else set(held)
    for wi, w in enumerate(words):
        syls = [s for s in re.split(r"[·\-]", w["tr"]) if s.strip("*")]
        stressed = max([i for i, s in enumerate(syls) if s.startswith("*")] or [len(syls) - 1])
        for i, s in enumerate(syls):
            sheva = "ᵉ" in s
            wt = SHEVA_WEIGHT if sheva else 1.0
            if i == stressed:
                wt += extra.get(w["trop"], 0.5)
                if wi in held:
                    wt += extra.get("_final", 0.0)
            units.append((wt, 3 if sheva else 5, i == 0, onset_weight(s)))
    return units


def segment(s, E, mins, sig, cut_weight=None):
    """Dynamic program: cut frames 0..L into len(E) pieces with expected lengths E
    (frames), minimum lengths mins, putting cuts where s (0-1 evidence) is high.
    cut_weight[k] scales how much the evidence matters for the cut that starts piece k."""
    L = len(s)
    n = len(E)
    if cut_weight is None:
        cut_weight = [1.0] * n
    base = np.concatenate([-np.log(s), [np.inf]])
    INF = 1e18
    idx = np.arange(L + 1)
    dmat = idx[None, :] - idx[:, None]                            # piece length g -> f
    logd = np.log(np.maximum(dmat, 1))
    best = np.full(L + 1, INF)
    best[0] = 0.0
    backs = []
    for k in range(n):
        dc = np.where(dmat >= mins[k], (logd - math.log(E[k])) ** 2 / (2 * sig ** 2), INF)
        c = best[:, None] + dc
        arg = np.argmin(c, axis=0)
        new = c[arg, idx]
        if k < n - 1:
            new = new + cut_weight[k + 1] * base
            new[L] = INF
        else:
            new[:L] = INF                                        # the last piece ends at L
        backs.append(arg)
        best = new
    f = L
    cuts = []
    for k in range(n - 1, 0, -1):
        f = backs[k][f]
        cuts.append(int(f))
    return cuts[::-1]


def align_words(ft, t0, t1, words, extra, held=None):
    """Split the sung stretch t0..t1 (s) into its words by lining up every syllable
    with the consonant dips. Returns the inner word boundaries (s), each placed just
    before the next word's first consonant, and the boundary evidence (0-1) at each."""
    n = len(words)
    if n == 1:
        return [], []
    a, b = int(round(t0 * FPS)), int(round(t1 * FPS))
    L = b - a
    units = syllable_units(words, extra, held)
    wts = np.array([u[0] for u in units])
    if L < 4 * len(units):  # too short to search: share out by weight
        cum = t0 + np.cumsum(wts)[:-1] / wts.sum() * (t1 - t0)
        starts = [i for i, u in enumerate(units) if u[2]][1:]
        return [float(cum[i - 1]) for i in starts], [0.0] * (n - 1)
    s, _ = boundary_evidence(ft, a, b)
    E = wts / wts.sum() * L
    cuts = segment(s, E, [u[1] for u in units], sig=0.6, cut_weight=[u[3] for u in units])
    starts = [i for i, u in enumerate(units) if u[2]][1:]       # first syllable of words 2..n
    bounds = [cuts[i - 1] for i in starts]
    # the dip's lowest point is inside the consonant; start the word a little before it
    return [t0 + max(0, f - 3) / FPS for f in bounds], [float(s[f]) for f in bounds]


def refine_onset(ft, t, lo, hi, max_back=0.15):
    """Earliest frame before t (s) that is still part of the sound starting at t
    (a soft consonant), searching back at most max_back s."""
    eb = ft["eb"]
    k = int(round(t * FPS))
    floor = lo + 0.15 * (hi - lo)
    j = k
    while j > 0 and k - j < max_back * FPS and eb[j - 1] > floor:
        j -= 1
    return j / FPS


def refine_offset(ft, t, lo, hi, limit, max_fwd=0.2):
    """Where the sound ending at t (s) has decayed into the noise. t is where the
    loudness first fell well below the chant. If the tail dips and then grows again,
    a short burst (under 0.12 s, a final consonant such as sh) is kept, but a longer
    one is the in-breath, and the pasuk ends at the dip before it."""
    eb = ft["eb"]
    k = int(round(t * FPS))
    floor = lo + 0.15 * (hi - lo)
    lim = min(int(limit * FPS), k + int(max_fwd * FPS))
    low, low_at = eb[k], k
    j = k
    while j < lim and eb[j] > floor:
        if eb[j] < low:
            low, low_at = eb[j], j
        elif eb[j] > low + 3:
            burst = j
            while burst < len(eb) and eb[burst] > floor and burst - j < 12:
                burst += 1
            if burst - j >= 12:
                return low_at / FPS     # a breath: stop before it
            low, low_at = eb[j], j      # a consonant: keep it
        j += 1
    return j / FPS


# ---------------------------------------------------------------------------
# Driver
# ---------------------------------------------------------------------------
def analyse_audio(a):
    x, duration = decode(AUDIO / f"{SHIURIM[a]}.mp3")
    ft = features(x)
    intro_end, c0, c1 = find_chant_span(ft)
    ps, pe, plen = find_pauses(ft, c0, c1)
    semi = local_semitones(ft["f0"])
    fp = np.array([final_pitch(semi, s / FPS) for s in ps], dtype=float)
    return {"duration": duration, "ft": ft, "intro_end": intro_end, "c0": c0, "c1": c1,
            "ps": ps, "pe": pe, "plen": plen, "fp": fp, "semi": semi}


def phrase_margins(words, path, FB, nst):
    """For each pasuk-final word that ends a phrase: how much worse (in cost units)
    the best alignment becomes if that pasuk must end at a different pause, and
    where that runner-up pause is."""
    out = {}
    for k, m in path:
        w = words[k]
        if w["last"] and k < len(words) - 1:
            tot = FB[k + 1].copy()
            tot[m] = np.inf
            j = int(np.argmin(tot))
            out[w["vi"]] = (float(tot[j] - FB[k + 1][m]), float(nst[j]))
    return out


def build_aliyah(r, words, phrases, extra):
    """Turn phrases into pasuk and word times (unrounded)."""
    ft = r["ft"]
    lo, hi = levels_of(ft, r["c0"], r["c1"])
    n_ph = len(phrases)
    # sound onset and decay of every phrase
    ons = [refine_onset(ft, ph["t0"], lo, hi) for ph in phrases]
    offs = []
    for i, ph in enumerate(phrases):
        limit = ons[i + 1] - LEAD_IN if i + 1 < n_ph else r["duration"]
        offs.append(min(refine_offset(ft, ph["t1"], lo, hi, limit) + 0.03, limit))
    wstart, phrase_end, ratios, evid = {}, {}, [], []
    for i, ph in enumerate(phrases):
        wds = words[ph["w0"]:ph["w1"] + 1]
        wts = word_weights(wds, extra)
        inner, ev = align_words(ft, ph["t0"], ph["t1"], wds, extra)
        evid += ev
        wstart[ph["w0"]] = ons[i] - LEAD_IN
        for j, t in enumerate(inner):
            wstart[ph["w0"] + 1 + j] = t
        phrase_end[ph["w1"]] = offs[i]
        b = [ph["t0"]] + list(inner) + [ph["t1"]]
        L = ph["t1"] - ph["t0"]
        for j in range(len(wds)):
            ratios.append((b[j + 1] - b[j]) / (wts[j] / wts.sum() * L))
    by_vi = {}
    for k, w in enumerate(words):
        by_vi.setdefault(w["vi"], []).append(k)
    pesukim = []
    for vi, ks in by_vi.items():
        spans = []
        for k in ks:
            if k == ks[-1] and k in phrase_end:
                en = phrase_end[k]          # the pasuk's last sound has decayed
            else:
                en = wstart[k + 1]          # runs on to the next word (through any pause)
            spans.append([wstart[k], en])
        pesukim.append({"vi": vi, "spans": spans, "ref": words[ks[0]]["ref"], "ks": ks,
                        "syl": sum(words[k]["syl"] for k in ks),
                        "weight": float(word_weights([words[k] for k in ks], extra).sum()
                                        + extra["_final"] * sum(k in phrase_end for k in ks)),
                        "midphrase_end": ks[-1] not in phrase_end})
    return pesukim, ratios, evid


def round_pasuk(p):
    """Round to 2 decimals keeping the words tiled exactly."""
    edges = [p["spans"][0][0]] + [sp[1] for sp in p["spans"]]
    edges = [round(e, 2) for e in edges]
    for i in range(1, len(edges)):          # every word at least 0.05 s
        edges[i] = max(edges[i], round(edges[i - 1] + 0.05, 2))
    words = [[edges[i], edges[i + 1]] for i in range(len(edges) - 1)]
    return {"vi": p["vi"], "start": edges[0], "end": edges[-1], "words": words, "checked": False}


def check_pasuk(p, q, nxt, r, words, rel_fit, margin, is_last):
    """Plain-language doubts about one pasuk."""
    notes = []
    if margin is not None and margin[0] < 3:
        notes.append(f"its end could instead be the pause at {margin[1]:.2f} s "
                     f"(margin {margin[0]:.1f})")
    if p["midphrase_end"]:
        notes.append("no pause found where it ends; end placed by word timing only")
    if nxt is not None and nxt["start"] - q["end"] < 0.12 and not p["midphrase_end"]:
        notes.append(f"only {nxt['start'] - q['end']:.2f} s between it and the next pasuk")
    if not 0.78 <= rel_fit <= 1.28 and not is_last:   # an aliyah's last pasuk is drawn out
        notes.append(f"{rel_fit:.2f}x the length its syllables and trop predict")
    # a long silence inside the pasuk after a connector suggests a word is misplaced
    for pst, pl in zip(r["ps"], r["plen"]):
        t = pst / FPS
        if q["start"] + 0.3 < t < q["end"] - 0.3 and pl > 0.45:
            wi = next((j for j, (s0, e0) in enumerate(q["words"]) if s0 <= t < e0), None)
            if wi is not None and words[p["ks"][wi]]["lvl"] == 9:
                w = words[p["ks"][wi]]
                notes.append(f"{pl:.2f} s silence at {t:.2f} after {w['tr']} ({w['trop']})")
    return notes


def align_all(sel, words_by_a, verbose=True):
    """Analyse the recordings and align phrases; re-fit tempo and trop lengths from
    the result and align again (three passes in all)."""
    au = {}
    for a in sel:
        au[a] = analyse_audio(a)
        r = au[a]
        if verbose:
            print(f"aliyah {a} ({SHIURIM[a]}): {r['duration']:.2f} s; spoken intro ends "
                  f"{r['intro_end'] / FPS:.2f}, chant {r['c0'] / FPS:.2f}-{r['c1'] / FPS:.2f}, "
                  f"{len(r['ps'])} pauses", flush=True)
    extra = dict(TROP_EXTRA)
    tempos = {}
    for a in sel:
        r = au[a]
        long_pauses = r["plen"] > 0.2
        sung = (r["c1"] - r["c0"]) / FPS - r["plen"][long_pauses].sum()
        tempos[a] = sung / (word_weights(words_by_a[a], extra).sum()
                            + (long_pauses.sum() + 1) * extra["_final"])
    results, all_ph = {}, {}
    for it in range(3):
        all_ph = {}
        for a in sel:
            r = au[a]
            path, total, nst, nen, FB = align_phrases(
                words_by_a[a], r["ps"], r["pe"], r["plen"], r["fp"],
                r["c0"] / FPS, r["c1"] / FPS, tempos[a], extra)
            all_ph[a] = phrases_from_path(path, nst, nen)
            results[a] = (path, nst, FB)
        if it < 2:
            extra, tempos = fit_extras(all_ph, words_by_a, tempos, TROP_EXTRA)
    return au, extra, tempos, results, all_ph


def main():
    ap = argparse.ArgumentParser(description="Time every pasuk and word in Fessel's recordings.")
    ap.add_argument("--aliyos", default="1,2,3,4,5,6,7")
    ap.add_argument("--debug", action="store_true", help="also print every phrase")
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    words_by_a, _ = load_text()
    sel = [int(s) for s in args.aliyos.split(",")]
    au, extra, tempos, results, all_ph = align_all(sel, words_by_a)
    print("tempo, s per syllable-unit:", {a: round(float(t), 3) for a, t in tempos.items()})
    print("extra length per trop, syllable-units:",
          {k: round(float(v), 1) for k, v in sorted(extra.items())})

    out = {"version": 1, "aliyos": {}}
    outp = Path(args.out)
    if outp.exists() and len(sel) < len(SHIURIM):   # keep aliyos not re-run this time
        try:
            prev = json.loads(outp.read_text(encoding="utf-8"))
            out["aliyos"].update({k: v for k, v in prev.get("aliyos", {}).items()
                                  if int(k) not in sel})
        except (ValueError, OSError):
            pass
    flagged = 0
    ratios_all, evid_all = [], []
    for a in sel:
        r = au[a]
        ws = words_by_a[a]
        path, nst, FB = results[a]
        phs = all_ph[a]
        margins = phrase_margins(ws, path, FB, nst)
        pes, ratios, evid = build_aliyah(r, ws, phs, extra)
        ratios_all += ratios
        evid_all += evid
        rounded = [round_pasuk(p) for p in pes]
        out["aliyos"][str(a)] = {"shiur": SHIURIM[a], "duration": round(r["duration"], 2),
                                 "introEnd": rounded[0]["start"], "pesukim": rounded}
        rate = [(q["end"] - q["start"]) / p["syl"] for p, q in zip(pes, rounded)]
        fit = np.array([(q["end"] - q["start"]) / (p["weight"] * tempos[a])
                        for p, q in zip(pes, rounded)])
        rel_fit = fit / np.median(fit)
        print(f"\n== aliyah {a}: spoken intro ends {r['intro_end'] / FPS:.2f}, first pasuk starts "
              f"{rounded[0]['start']:.2f}, last ends {rounded[-1]['end']:.2f} (file "
              f"{r['duration']:.2f}); median {np.median(rate):.3f} s per syllable")
        for i, (p, q) in enumerate(zip(pes, rounded)):
            nxt = rounded[i + 1] if i + 1 < len(rounded) else None
            notes = check_pasuk(p, q, nxt, r, ws, rel_fit[i], margins.get(p["vi"]), nxt is None)
            gap = f" gap {nxt['start'] - q['end']:4.2f}" if nxt else ""
            print(f"  {p['ref']:>6} {q['start']:7.2f}-{q['end']:7.2f} ({q['end'] - q['start']:5.2f} s, "
                  f"{rate[i]:.3f} s/syl, length vs model {rel_fit[i]:.2f}){gap}"
                  + ("   <- " + "; ".join(notes) if notes else ""))
            flagged += bool(notes)
    wr = np.array(ratios_all)
    ev = np.array(evid_all)
    print(f"\nwords: length / expected length median {np.median(wr):.2f} "
          f"(10-90%: {np.percentile(wr, 10):.2f}-{np.percentile(wr, 90):.2f}); "
          f"{(ev > 0.5).mean() * 100:.0f}% of inner word boundaries sit on a clear consonant dip "
          f"or voicing break")
    print(f"{flagged} pesukim flagged")
    outp.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"wrote {outp}")
    if args.debug:
        for a in sel:
            ws = words_by_a[a]
            for ph in all_ph[a]:
                wds = ws[ph["w0"]:ph["w1"] + 1]
                E = (word_weights(wds, extra).sum() + extra["_final"]) * tempos[a]
                D = ph["t1"] - ph["t0"]
                print(f"{a} {ph['t0']:7.2f}-{ph['t1']:7.2f} D{D:5.2f} E{E:5.2f} r{D / E:4.2f} "
                      f"{wds[0]['ref']:>6} " + " ".join(w["tr"] + ("|" if w["last"] else "") for w in wds))


if __name__ == "__main__":
    main()
