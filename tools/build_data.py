"""Build data.json for the Vayeshev leining trainer.

Sources (CC-BY-SA 4.0, Miqra according to the Masorah, via MAM-basics):
  MAM-for-Sefaria/csv/{Genesis,Numbers}.csv  -> pointed text with trop, kri/ksiv, breaks
  Phonetic-MAM/data/{A1-Genesis,A4-Numbers}.json -> Ashkenazic syllables, stress, vocal sheva
"""
import csv, json, re, unicodedata, collections, random, sys

SRC = './MAM-basics'  # path to a local copy of github.com/bdenckla/MAM-basics
csv.field_size_limit(10**9)

# ---------- Unicode tables ----------
ACC = {  # accent codepoint -> (code, is_disjunctive, level, position)
    0x0591: ('esnachta', True, 1, 'on'),
    0x0592: ('segol', True, 2, 'post'),
    0x0593: ('shalsheles', True, 2, 'on'),
    0x0594: ('zakef_katon', True, 2, 'on'),
    0x0595: ('zakef_godol', True, 2, 'on'),
    0x0596: ('tipcha', True, 2, 'on'),
    0x0597: ('revii', True, 3, 'on'),
    0x0598: ('zarka', True, 3, 'post'),
    0x05AE: ('zarka', True, 3, 'post'),
    0x0599: ('pashta', True, 3, 'post'),
    0x059A: ('yesiv', True, 3, 'pre'),
    0x059B: ('tevir', True, 3, 'on'),
    0x059C: ('geresh', True, 4, 'on'),
    0x059D: ('geresh', True, 4, 'pre'),
    0x059E: ('gershayim', True, 4, 'on'),
    0x059F: ('karnei_para', True, 4, 'on'),
    0x05A0: ('telisha_gedola', True, 4, 'pre'),
    0x05A1: ('pazer', True, 4, 'on'),
    0x05A3: ('munach', False, 9, 'on'),
    0x05A4: ('mahpach', False, 9, 'on'),
    0x05A5: ('mercha', False, 9, 'on'),
    0x05A6: ('mercha_kefula', False, 9, 'on'),
    0x05A7: ('darga', False, 9, 'on'),
    0x05A8: ('kadma', False, 9, 'on'),
    0x05A9: ('telisha_ketana', False, 9, 'post'),
    0x05AA: ('yerach_ben_yomo', False, 9, 'on'),
}
METEG = 0x05BD
SOF_PASUK = 0x05C3
MAQAF = '־'
VOWELS = {0x05B0: 'sheva', 0x05B1: 'hataf_segol', 0x05B2: 'hataf_patach', 0x05B3: 'hataf_kamatz',
          0x05B4: 'chirik', 0x05B5: 'tsere', 0x05B6: 'segol', 0x05B7: 'patach', 0x05B8: 'kamatz',
          0x05B9: 'cholam', 0x05BA: 'cholam', 0x05BB: 'kubutz', 0x05C7: 'kamatz_katan'}
DAGESH = 0x05BC
LETTERS = set(range(0x05D0, 0x05EB))
FINALS = {'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ'}


def is_letter(ch):
    return ord(ch) in LETTERS


def letters_only(s):
    return ''.join(ch for ch in s if is_letter(ch))


def strip_trop(s):
    """Keep letters, vowels, dagesh, shin/sin dots, maqaf. Drop accents, meteg, sof pasuk, paseq."""
    out = []
    for ch in s:
        o = ord(ch)
        if is_letter(ch) or o in VOWELS or o in (DAGESH, 0x05C1, 0x05C2) or ch == MAQAF:
            out.append(ch)
    return unicodedata.normalize('NFC', ''.join(out))


def strip_vowels_keep_trop(s):
    out = []
    for ch in s:
        o = ord(ch)
        if is_letter(ch) or o in ACC or o == SOF_PASUK or ch == MAQAF or (o == METEG):
            out.append(ch)
    return ''.join(out)


def clusters(seg):
    """Split a word segment into letter clusters: (letter, set of marks)."""
    cl = []
    for ch in seg:
        if is_letter(ch):
            cl.append([ch, []])
        elif cl:
            cl[-1][1].append(ord(ch))
    return cl


# ---------- read sources ----------
def read_csv(book):
    out = {}
    for r in csv.reader(open(f'{SRC}/MAM-for-Sefaria/csv/{book}.csv', encoding='utf-8')):
        m = re.match(rf'{book} (\d+):(\d+)$', r[0]) if r else None
        if m:
            out[(int(m[1]), int(m[2]))] = r[1]
    return out


def read_ph(fname):
    d = json.load(open(f'{SRC}/Phonetic-MAM/data/{fname}'))
    out = {}
    for ch in d['chapters']:
        for v in ch['verses']:
            out[(ch['number'], v['number'])] = v['rows']
    return out


def ph_tokens(rows):
    """Return list of (hebrew, ashkenazic_items) for real word rows."""
    toks = []
    for r in rows:
        h = r['hebrew']
        if not h or h == [None] or h[0] is None:
            continue
        heb = ''.join(x if isinstance(x, str) else '' for x in h[0])
        toks.append((heb, r['transcriptions']['ashkenazic'][0]))
    return toks


# ---------- parse a MAM verse ----------
def parse_mam(t):
    brk = None
    if '{פ}' in t:
        brk = 'P'
    elif '{ס}' in t:
        brk = 'S'
    t = re.sub(r'<span class="mam-spi-(pe|samekh)">\{.\}</span>', '', t)
    t = t.replace('<br>', '').replace('&nbsp;', ' ')
    # kri/ksiv
    t = re.sub(r'<span class="mam-kq"><span class="mam-kq-q">\[([^\]]+)\]</span> <span class="mam-kq-k">\(([^)]+)\)</span></span>',
               lambda m: m[1] + '⁣K' + m[2] + '⁣', t)
    t = t.replace('&thinsp;<b>׀</b>', '⁣L').replace('&thinsp;<small>׀</small>&thinsp;', '⁣Q ')
    t = re.sub(r'<big>(.)</big>', r'\1', t)
    if '<' in t or '&' in t:
        raise ValueError('unparsed markup: ' + t)
    toks = []
    for raw in t.split():
        tok = {'raw': raw}
        if '⁣K' in raw:
            q, k = raw.split('⁣K')
            k = k.rstrip('⁣')
            # maqaf before q? e.g. אֲשֶׁר־[q] -- previous token ends with maqaf; handled by join step
            tok['raw'] = q
            tok['ketiv'] = k
        if raw.endswith('⁣L'):
            tok['raw'] = tok['raw'][:-2]
            tok['legarmeh'] = True
        if raw.endswith('⁣Q'):
            tok['raw'] = tok['raw'][:-2]
            tok['paseq'] = True
        toks.append(tok)
    # join tokens that end in maqaf with the following token (MAM writes maqaf then space before kq)
    joined = []
    for tok in toks:
        if joined and joined[-1]['raw'].endswith(MAQAF):
            prev = joined[-1]
            prev['raw'] += tok['raw']
            if 'ketiv' in tok:
                prev['ketiv_part'] = (len(prev['raw']) - len(tok['raw']), tok['ketiv'])
            for f in ('legarmeh', 'paseq'):
                if tok.get(f):
                    prev[f] = True
        else:
            joined.append(tok)
    return joined, brk


# ---------- trop analysis ----------
def trop_of(tok, is_last):
    raw = tok['raw']
    accs = []
    for i, ch in enumerate(raw):
        o = ord(ch)
        if o in ACC:
            accs.append((i, o))
    codes = [ACC[o][0] for _, o in accs]
    distinct = []
    for c in codes:
        if c not in distinct:
            distinct.append(c)
    if is_last:
        return 'sof_pasuk', distinct
    if not distinct:
        return None, distinct
    # choose primary: a disjunctive if present (highest rank = lowest level number), else last conjunctive
    disj = [c for c in distinct if c in DISJ]
    if disj:
        prim = sorted(disj, key=lambda c: DISJ[c])[0]
    else:
        prim = distinct[-1]
    if tok.get('legarmeh'):
        if prim == 'munach':
            prim = 'munach_legarmeh'
        elif prim == 'shalsheles':
            prim = 'shalsheles'
    return prim, distinct


DISJ = {}
for o, (c, d, lvl, pos) in ACC.items():
    if d:
        DISJ[c] = lvl
DISJ['sof_pasuk'] = 0
DISJ['munach_legarmeh'] = 4

TROP_INFO = {
    'sof_pasuk': ('Sof Pasuk', 'סוֹף פָּסוּק', 0),
    'esnachta': ('Esnachta', 'אֶתְנַחְתָּא', 1),
    'segol': ('Segol', 'סֶגּוֹל', 2),
    'shalsheles': ('Shalsheles', 'שַׁלְשֶׁלֶת', 2),
    'zakef_katon': ('Zakef Katon', 'זָקֵף קָטֹן', 2),
    'zakef_godol': ('Zakef Godol', 'זָקֵף גָּדוֹל', 2),
    'tipcha': ('Tipcha', 'טִפְחָא', 2),
    'revii': ("Revi'i", 'רְבִיעִי', 3),
    'zarka': ('Zarka', 'זַרְקָא', 3),
    'pashta': ('Pashta', 'פַּשְׁטָא', 3),
    'yesiv': ('Yesiv', 'יְתִיב', 3),
    'tevir': ('Tevir', 'תְּבִיר', 3),
    'geresh': ('Geresh (Azla)', 'גֵּרֵשׁ', 4),
    'gershayim': ('Gershayim', 'גֵּרְשַׁיִם', 4),
    'karnei_para': ('Karnei Parah', 'קַרְנֵי פָרָה', 4),
    'telisha_gedola': ('Telisha Gedola', 'תְּלִישָׁא גְדוֹלָה', 4),
    'pazer': ('Pazer', 'פָּזֵר', 4),
    'munach_legarmeh': ('Munach Legarmeh', 'מֻנַּח לְגַרְמֵיהּ', 4),
    'munach': ('Munach', 'מֻנַּח', 9),
    'mahpach': ('Mahpach', 'מַהְפַּךְ', 9),
    'mercha': ('Mercha', 'מֵרְכָא', 9),
    'mercha_kefula': ('Mercha Kefula', 'מֵרְכָא כְּפוּלָה', 9),
    'darga': ('Darga', 'דַּרְגָּא', 9),
    'kadma': ('Kadma', 'קַדְמָא', 9),
    'telisha_ketana': ('Telisha Ketana', 'תְּלִישָׁא קְטַנָּה', 9),
    'yerach_ben_yomo': ('Yerach Ben Yomo', 'יֶרַח בֶּן יוֹמוֹ', 9),
}


# ---------- phonetic processing ----------
def ph_flat(items):
    """Flatten ashkenazic items to a list of pieces: ('t', text) / ('S', text stressed) / ('e',) sheva-na."""
    out = []
    for it in items:
        if isinstance(it, str):
            out.append(('t', unicodedata.normalize('NFD', it)))
        elif it.get('kind') == 'stressed':
            txt = ''.join(x if isinstance(x, str) else '' for x in it['content'])
            # superscript inside stressed? handle nested
            sub = []
            for x in it['content']:
                if isinstance(x, str):
                    sub.append(('S', unicodedata.normalize('NFD', x)))
                elif x.get('kind') == 'superscript-e':
                    sub.append(('Se',))
            out.extend(sub)
        elif it.get('kind') == 'superscript-e':
            out.append(('e',))
        else:
            raise ValueError(it)
    return out


def ph_segments(items):
    """Split transliteration into maqaf segments; each segment is a list of syllables.
    Each syllable = {'t': display text, 's': stressed bool}; count vocal shevas per segment."""
    pieces = ph_flat(items)
    # build a char stream with markers
    stream = []  # (char, stressed, kind)
    for p in pieces:
        if p[0] == 't':
            for ch in p[1]:
                stream.append((ch, False, 'c'))
        elif p[0] == 'S':
            for ch in p[1]:
                stream.append((ch, True, 'c'))
        elif p[0] in ('e', 'Se'):
            stream.append(('ᵉ', p[0] == 'Se', 'e'))
    segs = [[]]
    cur = {'t': '', 's': False}
    shevas = [0]
    for ch, st, kind in stream:
        if ch == '-':
            if cur['t']:
                segs[-1].append(cur)
            segs.append([])
            shevas.append(0)
            cur = {'t': '', 's': False}
        elif ch == '·':
            if cur['t']:
                segs[-1].append(cur)
            cur = {'t': '', 's': False}
        else:
            if kind == 'e':
                shevas[-1] += 1
            cur['t'] += ch
            if st:
                cur['s'] = True
    if cur['t']:
        segs[-1].append(cur)
    return segs, shevas


def translit(psegs):
    segs = []
    for seg in psegs:
        syl = [[yeshivish(sy['t']), sy['s']] for sy in seg]
        # collapse doubled consonant across a syllable break (Ashkenazim don't double)
        for i in range(len(syl) - 1):
            a, b = syl[i][0], syl[i + 1][0]
            for cons in ('tz', 'ch', 'sh', 'b', 'd', 'g', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'y', 'z', 'f'):
                if a.endswith(cons) and b.lower().startswith(cons) and len(a) > len(cons):
                    if not (cons == 'y' and a[-2:-1] in 'a'):   # keep the diphthong in vay-
                        syl[i][0] = a[:-len(cons)]
                    break
        segs.append('·'.join(('*' if s else '') + t for t, s in syl))
    return '-'.join(segs)


def yeshivish(t):
    """Convert a syllable from Phonetic-MAM Ashkenazic to an easy yeshivish spelling."""
    t = unicodedata.normalize('NFD', t)
    t = t.replace('’', '').replace('‘', '')
    t = t.replace('ḥ', 'ch').replace('kh', 'ch')
    t = t.replace('ts', 'tz')
    t = t.replace('é', 'ei').replace('ó', 'ō').replace('í', 'i').replace('ú', 'u').replace('á', 'a')
    t = t.replace('ă', 'a').replace('ĕ', 'e').replace('ŏ', 'o')
    t = unicodedata.normalize('NFC', t)
    return t


# ---------- sheva rules ----------
LONG = {'kamatz', 'tsere', 'cholam'}


def sheva_analysis(seg):
    """Return list of (cluster_index, variant_results) for each sheva in a segment.
    Gives a list per rule variant (A: after long vowel -> na; B: only with meteg)."""
    cl = clusters(seg)
    n = len(cl)
    info = []
    for i, (L, marks) in enumerate(cl):
        v = [VOWELS[m] for m in marks if m in VOWELS]
        vow = v[0] if v else None
        dag = DAGESH in marks
        # shuruk: vav + dagesh, no vowel
        shuruk = (L == 'ו' and dag and vow is None)
        cholam_male = (L == 'ו' and vow == 'cholam' and i > 0 and not [m for m in cl[i - 1][1] if m in VOWELS])
        info.append({'L': L, 'vow': vow, 'dag': dag, 'shuruk': shuruk, 'cm': cholam_male, 'meteg': METEG in marks})
    # vowel-of-syllable for each cluster: what vowel precedes cluster i (nucleus before)
    res = []
    for variant in ('A', 'B'):
        out = []
        prev_sheva_na = None
        for i, c in enumerate(info):
            if c['vow'] != 'sheva':
                prev_sheva_na = None
                continue
            last = (i == n - 1) or all((not x['vow']) and not x['shuruk'] for x in info[i + 1:]) and i >= n - 2
            if i == n - 1:
                na, rule = False, 'end'
            elif last and i == n - 2 and info[i + 1]['vow'] == 'sheva':
                na, rule = False, 'end2'
            elif i == 0:
                na, rule = True, 'start'
            else:
                p = info[i - 1]
                # find the previous nucleus
                pv = p['vow']
                if p['shuruk']:
                    pv = 'shuruk'
                if p['cm']:
                    pv = 'cholam'
                # chirik male: previous is yod w/o vowel preceded by chirik
                if p['L'] == 'י' and pv is None and i >= 2 and info[i - 2]['vow'] == 'chirik':
                    pv = 'chirik_male'
                if p['L'] in 'וי' and pv is None and i >= 2 and info[i - 2]['vow'] in ('tsere', 'segol', 'kamatz', 'cholam'):
                    pv = info[i - 2]['vow']
                if pv == 'sheva':
                    if prev_sheva_na is False:
                        na, rule = True, 'second'
                    else:
                        na, rule = False, 'after_na'
                elif c['dag'] and pv is not None:
                    na, rule = True, 'dagesh'
                elif i + 1 < n and FINALS.get(info[i + 1]['L'], info[i + 1]['L']) == FINALS.get(c['L'], c['L']):
                    na, rule = True, 'twin'
                elif pv in ('kamatz', 'tsere', 'cholam', 'shuruk', 'chirik_male'):
                    meteg = p['meteg'] or (i >= 2 and info[i - 2]['meteg'] and p['L'] in 'וי')
                    if variant == 'A':
                        na, rule = True, 'long'
                    else:
                        na, rule = (True, 'long_meteg') if meteg else (False, 'long_nometeg')
                else:
                    na, rule = False, 'short'
            out.append({'i': i, 'na': na, 'rule': rule})
            prev_sheva_na = na
        res.append(out)
    return res


# ---------- vowel distractors ----------
SWAPS = [
    ('ָ', 'ַ'), ('ַ', 'ָ'),   # kamatz <-> patach
    ('ֵ', 'ֶ'), ('ֶ', 'ֵ'),   # tsere <-> segol
    ('ִ', 'ֵ'), ('ֵ', 'ִ'),   # chirik <-> tsere
    ('ֹ', 'ָ'), ('ָ', 'ֹ'),   # cholam <-> kamatz
    ('ְ', 'ִ'), ('ֲ', 'ַ'), ('ַ', 'ֲ'), ('ֶ', 'ָ'),
    ('ֻ', 'ֹ'),
]
BGKFT = set('בכפת')


def norm(s):
    return unicodedata.normalize('NFC', s)


def mutate(vow_seg, rng):
    """Produce a plausible wrong vocalization of a segment (letters+vowels, no trop)."""
    s = unicodedata.normalize('NFD', vow_seg)
    opts = []
    for i, ch in enumerate(s):
        for a, b in SWAPS:
            if ch == a:
                opts.append(s[:i] + b + s[i + 1:])
    # dagesh in begadkefat: toggle
    for i, ch in enumerate(s[:1]):
        if ch in BGKFT:
            j = i + 1
            marks = ''
            while j < len(s) and not is_letter(s[j]):
                marks += s[j]
                j += 1
            if 'ּ' in marks:
                opts.append(s[:i + 1] + marks.replace('ּ', '') + s[j:])
            else:
                opts.append(s[:i + 1] + 'ּ' + marks + s[j:])
    out = []
    for o in opts:
        o = norm(o)
        if o != norm(vow_seg) and o not in out and not bad_form(o):
            out.append(o)
    rng.shuffle(out)
    return out


def bad_form(o):
    cl = clusters(o)
    for i, (L, marks) in enumerate(cl):
        v = [m for m in marks if m in VOWELS]
        if any(m in (0x05B1, 0x05B2, 0x05B3) for m in v) and L not in 'אהחע':
            return True
        if i == 0 and 0x05B0 in v and len(cl) > 1 and 0x05B0 in [m for m in cl[1][1]]:
            return True   # two shevas at word start
        if i == len(cl) - 1 and L in 'ךםןףץ' and DAGESH in marks and L != 'ך':
            return True
    return False


DIVINE = re.compile(r'יהוה|אלהים|אלהי|אלה(י|ינו|יך|יכם)')


def build():
    rng = random.Random(5787)
    gen = read_csv('Genesis')
    num = read_csv('Numbers')
    phg = read_ph('A1-Genesis.json')
    phn = read_ph('A4-Numbers.json')
    aliyos = [
        (1, 'Rishon', 'ראשון', 'G', (37, 1), (37, 11)),
        (2, 'Sheni', 'שני', 'G', (37, 12), (37, 22)),
        (3, 'Shlishi', 'שלישי', 'G', (37, 23), (37, 36)),
        (4, "Revi'i", 'רביעי', 'G', (38, 1), (38, 30)),
        (5, 'Chamishi', 'חמישי', 'G', (39, 1), (39, 6)),
        (6, 'Shishi', 'ששי', 'G', (39, 7), (39, 23)),
        (7, "Shevi'i", 'שביעי', 'G', (40, 1), (40, 23)),
        (8, 'Maftir (Chanukah)', 'מפטיר', 'N', (7, 1), (7, 17)),
    ]
    verses = []
    stats = collections.Counter()
    problems = []
    for (an, aname, aheb, bk, st, en) in aliyos:
        src = gen if bk == 'G' else num
        phs = phg if bk == 'G' else phn
        keys = sorted(k for k in src if st <= k <= en)
        for (c, v) in keys:
            toks, brk = parse_mam(src[(c, v)])
            pht = ph_tokens(phs[(c, v)])
            if len(pht) != len(toks):
                problems.append(('count', bk, c, v, len(toks), len(pht)))
                continue
            words = []
            for wi, tok in enumerate(toks):
                raw = tok['raw']
                is_last = (wi == len(toks) - 1)
                raw_clean = raw.replace('׃', '')
                trop, distinct = trop_of(tok, is_last)
                segs_p = raw_clean.split(MAQAF)
                heb_ph, items = pht[wi]
                psegs, pshev = ph_segments(items)
                # scroll letters: ketiv if present
                scroll_segs = [letters_only(s) for s in segs_p]
                if 'ketiv' in tok:
                    scroll_segs[-1] = letters_only(tok['ketiv'])
                if 'ketiv_part' in tok:
                    scroll_segs[-1] = letters_only(tok['ketiv_part'][1])
                # check skeleton alignment with phonetic (allow divine-name qere)
                sk_mam = letters_only(raw_clean)
                sk_ph = letters_only(heb_ph)
                hv = False
                if sk_mam != sk_ph and 'יהוה' not in sk_mam:
                    if sk_mam.endswith('הוא') and sk_ph.endswith('היא'):
                        hv = True
                    else:
                        problems.append(('skel', bk, c, v, wi, sk_mam, sk_ph))
                divine = bool(DIVINE.search(sk_mam))
                w = {
                    'p': raw_clean + ('׃' if is_last else ''),   # full pointed with trop
                    's': ' '.join(scroll_segs),                    # scroll letters (maqaf -> space)
                    't': trop,
                }
                if tok.get('legarmeh'):
                    w['lg'] = 1
                if tok.get('paseq'):
                    w['pq'] = 1
                if 'ketiv' in tok or 'ketiv_part' in tok:
                    w['kk'] = 1
                if hv:
                    w['hv'] = 1
                if divine:
                    w['dv'] = 1
                    w['tr'] = [[{'t': 'Hashem' if 'יהוה' in sk_mam else 'Elokim (as written)', 's': True}]] if 'יהוה' in sk_mam else None
                if not divine:
                    w['tr'] = translit(psegs)
                else:
                    w['tr'] = '*Hashem' if 'יהוה' in sk_mam else '[Elokim]'
                # stress (last segment): syllables from end
                last = psegs[-1] if psegs else []
                if last and not divine:
                    idx = [i for i, sy in enumerate(last) if sy['s']]
                    if idx:
                        w['st'] = len(last) - 1 - idx[-1]   # 0 = milra, 1 = mil'eil
                        w['ns'] = len(last)
                # shevas
                if not divine and len(psegs) == len(segs_p):
                    shv = []
                    ok = True
                    for si, seg in enumerate(segs_p):
                        variants = sheva_analysis(seg)
                        target = pshev[si]
                        chosen = None
                        for var in variants:
                            if sum(1 for x in var if x['na']) == target:
                                chosen = var
                                break
                        if chosen is None:
                            ok = False
                            stats['sheva_mismatch'] += 1
                            continue
                        for x in chosen:
                            if x['rule'] in ('end', 'end2'):
                                continue
                            shv.append([si, x['i'], 1 if x['na'] else 0, x['rule']])
                    if shv:
                        w['sh'] = shv
                # vowel distractors (per whole token, from last segment mutated)
                if not divine:
                    vow = strip_trop(raw_clean)
                    parts = vow.split(MAQAF)
                    lastp = parts[-1]
                    if len(clusters(lastp)) >= 2:
                        muts = mutate(lastp, rng)[:5]
                        if len(muts) >= 3:
                            w['dx'] = [MAQAF.join(parts[:-1] + [m]) if len(parts) > 1 else m for m in muts]
                words.append(w)
                stats['words'] += 1
            verses.append({'b': bk, 'c': c, 'v': v, 'a': an, 'brk': brk, 'w': words})
    # look-alike traps: same scroll letters per segment, different vowels
    groups = collections.defaultdict(lambda: collections.defaultdict(list))
    for vi, ve in enumerate(verses):
        for wi, w in enumerate(ve['w']):
            if w.get('dv'):
                continue
            segs_n = strip_trop(w['p'].replace('׃','')).split(MAQAF)
            segs_s = w['s'].split(' ')
            if len(segs_n) != len(segs_s):
                continue
            for si, (sn, ss) in enumerate(zip(segs_n, segs_s)):
                if len(ss) < 2:
                    continue
                groups[ss][sn].append([vi, wi, si])
    traps = []
    for sk, forms in groups.items():
        if len(forms) >= 2:
            def only_dagesh(a, b):
                return a.replace('ּ', '') == b.replace('ּ', '')
            fl = list(forms.items())
            kinds = 'vowel'
            if all(only_dagesh(fl[0][0], f[0]) for f in fl[1:]):
                kinds = 'dagesh'
            traps.append({'sk': sk, 'k': kinds, 'f': [{'n': f, 'at': locs} for f, locs in fl]})
    traps.sort(key=lambda t: (t['k'] != 'vowel', -sum(len(f['at']) for f in t['f'])))
    meta = {
        'aliyos': [{'n': a[0], 'name': a[1], 'heb': a[2], 'book': 'Bereishis' if a[3] == 'G' else 'Bamidbar',
                    'from': f'{a[4][0]}:{a[4][1]}', 'to': f'{a[5][0]}:{a[5][1]}'} for a in aliyos],
        'trop': {k: {'name': v[0], 'heb': v[1], 'lvl': v[2]} for k, v in TROP_INFO.items()},
    }
    return {'meta': meta, 'verses': verses, 'traps': traps}, stats, problems


if __name__ == '__main__':
    data, stats, problems = build()
    print(stats)
    print('problems:', len(problems))
    for p in problems[:40]:
        print(p)
    tc = collections.Counter(w['t'] for v in data['verses'] for w in v['w'])
    print(tc)
    print('traps', len(data['traps']), sum(1 for t in data['traps'] if t['k'] == 'vowel'))
    json.dump(data, open('data.json', 'w'), ensure_ascii=False, separators=(',', ':'))
    import os
    print('size', os.path.getsize('data.json'))
