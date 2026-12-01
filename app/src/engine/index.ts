/*
 * Tune checker: compares one leined pasuk with Rabbi Fessel's recording, word by word.
 * =====================================================================================
 *
 * What it does, in plain terms
 * ----------------------------
 * 1. analyze(pcm, sampleRate) turns a recording into a list of measurements every 10 ms: the note
 *    being sung (in semitones above or below the singer's own middle note, so his key never matters),
 *    how loud it is, whether it is sung (voiced), and 13 numbers describing the sound's colour
 *    (MFCCs), which is what lets two recordings of the same words be lined up.
 *    Call it twice: once on Fessel's slice for the pasuk (decoded from the stored MP3, 16 kHz mono,
 *    -1..1, with a second or two of context either side is fine), once on his recording.
 *    The reference features can be cached per pasuk; they never change.
 *
 * 2. compare(ref, refWords, user, calibration?, options?) lines the two up in time (dynamic time
 *    warping on sound colour plus pitch movement, with a penalty for stretching time), carries
 *    Fessel's word boundaries across onto his recording, and checks every word:
 *      - tune:    did his melody follow Fessel's shape? (after removing his key and range)
 *      - length:  was the word held far shorter or longer than Fessel's, allowing for his own pace?
 *      - missing: was the word sung at all?
 *    A word is flagged for tune when its melody difference is both above a floor (1.8 semitones by
 *    default) and at least 1.5x this reading's median word. At most 3 words are flagged, worst first.
 *    refWords are [start, end] in seconds relative to the start of Fessel's slice (from
 *    data/timings.json minus the slice start). options.pasukStart / pasukEnd give the pasuk's own
 *    start and end inside the slice (default: first word start, last word end).
 *
 *    The result:
 *      status   'ok' | 'noSinging' (silence, noise) | 'tooShort' (e.g. a spoken command) | 'tooLong'
 *               | 'notThisPasuk' (only after calibration: the recording does not line up with this
 *               pasuk at all, e.g. he leined a different one)
 *      verdict  'good' | 'retry'
 *      message  e.g. "Good." or "The fifth word went up where Rabbi Fessel goes down."
 *      flagged  indices of flagged words, worst first (max 3)
 *      words[]  per word: flagged, reason ('tune'|'short'|'long'|'missing'|null), detail
 *               ("went up where Rabbi Fessel goes down", "was held too short", "seems to be skipped"),
 *               melodyScore (semitones), lengthRatio, userStart/userEnd (seconds in his recording).
 *    When status is not 'ok', no words are flagged: say the message instead of naming words.
 *    Use result.flagged for the order (worst first); words[] is in pasuk order.
 *    For the spoken prompt: `Try again: the ${ordinal(i + 1)} word, the ${tropName}, ${detail}`.
 *    His recording should be trimmed to roughly the singing (up to ~0.5 s of silence or noise at
 *    either end is fine). Extra singing at the ends (e.g. he runs on into the next pasuk) can put a
 *    false flag on the first or last word (7 of 112 pesukim with 1.5 s extra at both ends).
 *
 * 3. Calibration (store the object; it is plain JSON):
 *      defaultCalibration()                          thresholds to start with
 *      calibrateFromGoodReadings([r1, r2, r3])       after he leins 3 pesukim he knows well: the
 *                                                    thresholds are set from how much his correct
 *                                                    readings naturally vary
 *      markWordRight(calib, result, wordIndex, key)  he tapped a flagged word: "I sang that right".
 *                                                    Loosens the thresholds a quarter of the way and
 *                                                    gives that word (by key, e.g. "37:1:4") its own
 *                                                    allowance. Pass the same keys in options.wordKeys.
 *      updateFromCorrection(calib, result, i?, keys?) the same for one word i, or for every flagged
 *                                                    word of the reading when i is left out; on a
 *                                                    'notThisPasuk' result it widens that check.
 *    Calibration only ever raises thresholds above the defaults (three readings are too few to
 *    trust a lower one), and it also learns his typical alignment cost, which switches on the
 *    'notThisPasuk' check. Without calibration a different pasuk is NOT recognised.
 *
 * Measured on synthetic readings (tools/engine_testdata.py + tools/engine_test.mjs, 112 pesukim,
 * defaults): Fessel against himself, no flags on any pasuk; good readings in another key, at uneven
 * tempo, with shifted formants, sloppier pitch and car noise: 3-12% of readings get a false flag;
 * a word sung to a melody that differs by 3+ semitones: caught 99%; by 2-3 semitones: 85%; by
 * 1.5-2 semitones: 13% (too close to his natural wobble); a skipped word: 87%; a word held 2.4x or
 * 0.38x: 85%; silence, car noise, a spoken phrase: never a word list. Word start times are mapped
 * onto his recording within 26 ms for 90% of words. These are NOT real voices: a real singer differs
 * from Fessel far more than a resynthesis of Fessel does, so expect more false flags until calibrated.
 *
 * What it cannot judge: wrong vowels or consonants, stress, and anything Fessel's own word timings
 * get wrong (timings.json is a first pass). It only knows Fessel's way of singing; another valid
 * nusach will be flagged.
 *
 * Pure TypeScript: no DOM, no Capacitor; runs in the Android WebView and in Node.
 * Speed (this PC, Node 24): analyze() about 23 ms per 40 s of audio; a whole check of a typical
 * pasuk about 20 ms, worst case (40 s + 40 s) about 60 ms. Phones are several times slower.
 */

export { analyze, HOP_SECONDS, N_MFCC } from './features';
export type { Features } from './features';
export { compare, defaultCalibration, calibrateFromGoodReadings, markWordRight, updateFromCorrection, ordinal } from './compare';
export type { Calibration, CompareOptions, Result, CompareResult, WordResult, Reason, Status, Tuning } from './compare';
