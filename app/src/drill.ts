// The hands-free drill: say which pasuk, cue it, beep, listen, check, answer, repeat.
import { VAudio } from './vaudio';
import { VDrill, pcmFromBase64 } from './vdrill';
import * as sched from './schedule';
import { ALIYAH_SAY, goodSay, ordinal, pasukSay, tropSay, wordSay } from './speech';
import { D, fileOf, pesukimOf, posInAliyah, refOf, timingOf, tropOf } from './data';
import { checker, type CheckResult } from './check';

export type Action = 'stop' | 'again' | 'next' | 'hear' | 'right';

export interface DrillUI {
  pasuk(vi: number, opts: { reveal: boolean; flagged: number[] }): void;
  status(text: string, kind: 'say' | 'listen' | 'good' | 'retry' | 'info'): void;
  detail(lines: string[]): void;
  level(x: { rms: number; floor: number; started: boolean } | null): void;
  stopped(): void;
  error(msg: string): void;
  logAttempt(entry: Record<string, unknown>): void;
}

export interface DrillOptions {
  mode: 'test' | 'listen';
  aliyos: number[];
  showText: boolean;
  audioDir: string;          // folder holding the downloaded recordings
  commands: boolean;         // voice commands available on this phone
}

let running = false;
let pending: Action | null = null;
let playWaiter: (() => void) | null = null;
let ui: DrillUI;
let endedHooked = false;

class Interrupt {
  constructor(public action: Action) {}
}

export const isRunning = () => running;

/** A button press (or voice command) interrupts whatever is happening. */
export function press(a: Action) {
  if (!running) return;
  pending = a;
  VDrill.stopListening().catch(() => {});
  VDrill.stopSpeaking().catch(() => {});
  VAudio.stop().catch(() => {});
  if (playWaiter) {
    const w = playWaiter;
    playWaiter = null;
    w();
  }
}

function take(): Action {
  const a = pending as Action;
  pending = null;
  return a;
}

async function g<T>(p: Promise<T>): Promise<T> {
  const r = await p;
  if (pending) throw new Interrupt(take());
  return r;
}

const say = (text: string) => VDrill.speak({ text }).catch((e) => ui.error(`Voice: ${e.message}`));
const beepHigh = () => VDrill.beep({ freq: 1046, ms: 150, volume: 0.45 });
const beepLow = () => VDrill.beep({ freq: 523, ms: 120, volume: 0.35 });

function playRange(path: string, from: number, to: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (playWaiter === finish) playWaiter = null;
      resolve();
    };
    const timer = setTimeout(finish, (to - from + 4) * 1000);
    playWaiter = finish;
    VAudio.play({ path, from: Math.max(0, from), to }).catch((e) => {
      ui.error(`Playback: ${e.message}`);
      finish();
    });
  });
}

// ---------- Rabbi Fessel's side ----------

const refCache = new Map<number, { pcm: Float32Array; words: [number, number][] }>();

async function refFor(vi: number, dir: string) {
  const hit = refCache.get(vi);
  if (hit) return hit;
  const t = timingOf(vi)!;
  const r = await VDrill.decodeSlice({ path: `${dir}/${fileOf(D.verses[vi].a)}`, from: t.start, to: t.end });
  const ref = { pcm: pcmFromBase64(r.pcm), words: t.words.map(([s, e]) => [s - t.start, e - t.start] as [number, number]) };
  if (refCache.size > 40) refCache.delete(refCache.keys().next().value as number);
  refCache.set(vi, ref);
  return ref;
}

function playCue(vi: number, path: string) {
  const prev = vi - 1;
  if (prev < 0 || D.verses[prev].a !== D.verses[vi].a || !timingOf(prev)) return Promise.resolve();
  const p = timingOf(prev)!;
  return playRange(path, Math.max(p.start, p.end - 2.5), p.end);
}

/** From the word before the flagged one to the next pause (at most 4 words). */
function playPhrase(vi: number, i: number, path: string) {
  const t = timingOf(vi)!;
  const w = D.verses[vi].w;
  const a = Math.max(0, i - 1);
  let b = i;
  while (b < w.length - 1 && b < i + 3 && (tropOf(w[b].t)?.lvl ?? 9) > 2) b++;
  return playRange(path, t.words[a][0], t.words[b][1]);
}

// ---------- voice commands ----------

const COMMANDS: [Action | 'good', RegExp][] = [
  ['stop', /\b(stop|pause|quit|enough)\b/],
  ['right', /\b(that was right|that's right|that is right|i said it right|i got it right|correct|it was right)\b/],
  ['hear', /\b(play|hear|listen|let me hear)\b/],
  ['again', /\b(again|repeat|one more|redo|start over)\b/],
  ['next', /\b(next|skip|move on|continue|go on)\b/],
  ['good', /\b(good|right|fine|okay|ok)\b/],
];

async function recognizeCommand(pcm: string): Promise<{ action: Action | 'good' | null; heard: string }> {
  try {
    const r = await VDrill.recognize({ pcm });
    const texts = (r.texts || []).map((s) => s.toLowerCase());
    for (const t of texts) for (const [a, re] of COMMANDS) if (re.test(t)) return { action: a, heard: t };
    return { action: null, heard: texts[0] || (r.error !== undefined ? `(not understood: ${r.error})` : '') };
  } catch (e) {
    return { action: null, heard: `(${(e as Error).message})` };
  }
}

// ---------- one pasuk ----------

type PasukOutcome = 'done' | 'stop' | 'nohear';

async function drillPasuk(vi: number, o: DrillOptions): Promise<PasukOutcome> {
  const verse = D.verses[vi];
  const t = timingOf(vi)!;
  const path = `${o.audioDir}/${fileOf(verse.a)}`;
  const n = posInAliyah(vi);
  const dur = t.end - t.start;
  let attempt = 0;
  let intro = true;
  let lastResult: CheckResult | null = null;
  let silences = 0;
  let unclear = 0;
  // Start cutting Rabbi Fessel's pasuk now, so it is ready when he finishes.
  const refP = refFor(vi, o.audioDir);
  refP.catch(() => {});
  ui.pasuk(vi, { reveal: o.showText, flagged: [] });
  ui.detail([]);
  VDrill.mediaSession({ on: true, title: `${D.aliyos[verse.a - 1].name} ${n}`, subtitle: `Bereishis ${refOf(vi)}`, playing: true }).catch(() => {});

  for (;;) {
    try {
      if (intro) {
        intro = false;
        ui.status(`${D.aliyos[verse.a - 1].name}, pasuk ${n}`, 'say');
        await g(say(pasukSay(verse.a, n)));
        if (o.mode === 'listen') {
          await g(playRange(path, t.start, t.end));
          await g(say('Your turn.'));
        } else {
          await g(playCue(vi, path));
        }
      }
      await g(beepHigh());
      ui.status('Listening…', 'listen');
      const rec = await g(VDrill.listen({
        maxSeconds: dur * 2 + 3,
        silenceSeconds: 1.6,
        startTimeout: 8,
        saveAs: `${verse.c}-${verse.v}_${Date.now()}`,
      }));
      ui.level(null);
      if (rec.mode !== 'normal') ui.error(`The phone was in ${rec.mode} while listening`);
      await beepLow();
      if (pending) throw new Interrupt(take());

      if (!rec.heard || !rec.pcm) {
        silences++;
        if (silences >= 2) {
          ui.status("I didn't hear you", 'info');
          return 'nohear';
        }
        ui.status("I didn't hear you", 'info');
        await g(say("I didn't hear you. Go ahead."));
        continue;
      }
      silences = 0;

      // A short burst is probably a command ("next", "again"), not a leining.
      if ((rec.voicedSeconds || 0) < 1.6 && dur > 3) {
        const cmd = o.commands ? await recognizeCommand(rec.pcm) : { action: null, heard: '' };
        ui.logAttempt({ ref: refOf(vi), command: cmd.action, heard: cmd.heard });
        if (cmd.action === 'good') throw new Interrupt(attempt > 0 ? 'right' : 'next');
        if (cmd.action) throw new Interrupt(cmd.action);
        unclear++;
        ui.status("I didn't catch that", 'info');
        await g(say(unclear > 1 ? 'Please lein the whole pah-sook.' : "I didn't catch that. Lein the pah-sook, or say next."));
        continue;
      }

      ui.status('Checking…', 'info');
      const ref = await refP;
      const t0 = performance.now();
      const res = checker.check(refOf(vi), ref.pcm, ref.words, pcmFromBase64(rec.pcm));
      const ms = Math.round(performance.now() - t0);
      ui.logAttempt({
        ref: refOf(vi), attempt: attempt + 1, verdict: res.verdict,
        flagged: res.flagged.map((f) => `${f.index + 1}:${f.reason}`).join(' '),
        voiced: rec.voicedSeconds, fessel: Number(dur.toFixed(2)), ms, mode: rec.mode,
      });

      if (res.verdict === 'good') {
        ui.pasuk(vi, { reveal: true, flagged: [] });
        ui.status('Good', 'good');
        ui.detail([]);
        sched.record(vi, attempt === 0 ? 'good' : 'goodAfterRetry');
        await g(say(goodSay()));
        return 'done';
      }

      if (res.verdict !== 'noSinging') lastResult = res;
      if (res.verdict !== 'retry' || !res.flagged.length) {
        // not a leining of this pasuk at all (too short, too long, or nothing sung)
        const why = res.verdict === 'tooLong' ? 'That was much longer than the pah-sook.'
          : res.verdict === 'notThisPasuk' ? "That didn't match this pah-sook."
            : "That didn't sound like the whole pah-sook.";
        ui.status(why.replace('pah-sook', 'pasuk'), 'info');
        await g(say(`${why} Again.`));
        continue;
      }

      attempt++;
      lastResult = res;
      const flags = res.flagged;
      ui.pasuk(vi, { reveal: true, flagged: flags.map((f) => f.index) });
      ui.detail(flags.map((f) => {
        const w = verse.w[f.index];
        return `Word ${f.index + 1} (${tropOf(w.t)?.name || w.t}): ${f.detail}`;
      }));
      ui.status('Try again', 'retry');
      const f = flags[0];
      const w = verse.w[f.index];
      const what = `${ordinal(f.index + 1)}, ${wordSay(w.tr)}, the ${tropSay(w.t)}, ${f.detail}`;
      const more = flags.length === 2 ? ' And one more word.' : flags.length > 2 ? ' And two more words.' : '';
      if (attempt >= 3) {
        sched.record(vi, 'miss');
        await g(say(`Not yet. ${cap(what)}.${more} Here's Rabbi Fessel. We'll come back to it.`));
        await g(playPhrase(vi, f.index, path));
        return 'done';
      }
      await g(say(`Try again. ${cap(what)}.${more} Here's Rabbi Fessel.`));
      await g(playPhrase(vi, f.index, path));
      await g(say('Now you, the whole pah-sook.'));
    } catch (e) {
      if (!(e instanceof Interrupt)) throw e;
      pending = null;
      ui.level(null);
      switch (e.action) {
        case 'stop':
          return 'stop';
        case 'next':
          sched.record(vi, attempt ? 'miss' : 'skip');
          await say('Next.');
          return 'done';
        case 'again':
          intro = true;
          ui.detail([]);
          break;
        case 'hear':
          ui.status('Rabbi Fessel', 'say');
          await playRange(path, t.start, t.end);
          if (pending) { const a = take(); if (a === 'stop') return 'stop'; }
          await say('Your turn.');
          break;
        case 'right':
          if (lastResult) checker.markRight(lastResult);
          sched.record(vi, attempt <= 1 ? 'good' : 'goodAfterRetry');
          ui.status('Marked right', 'good');
          await say("OK. I'll count that as right.");
          return 'done';
      }
    }
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- the loop ----------

export async function start(o: DrillOptions, theUI: DrillUI) {
  if (running) return;
  ui = theUI;
  running = true;
  pending = null;
  if (!endedHooked) {
    endedHooked = true;
    await VAudio.addListener('ended', () => {
      if (playWaiter) {
        const w = playWaiter;
        playWaiter = null;
        w();
      }
    });
    await VDrill.addListener('level', (e) => { if (running) ui.level(e); });
  }
  VAudio.setKeepAwake({ on: true }).catch(() => {});
  const pool = pesukimOf(o.aliyos);
  const recent: number[] = [];
  try {
    if (!pool.length) {
      await say('There are no pesukim to practice.');
      return;
    }
    await say(o.mode === 'listen' ? "Let's start. Listen, then lein after the beep." : "Let's start. Lein after the beep.");
    while (running) {
      const vi = sched.pickNext(pool, recent.slice(-2));
      recent.push(vi);
      const r = await drillPasuk(vi, o);
      if (r === 'stop') break;
      if (r === 'nohear') {
        await say("I'll pause here. Tap Start when you're ready.");
        break;
      }
    }
  } catch (e) {
    ui.error(`Drill stopped: ${(e as Error).message}`);
    await say('Something went wrong, so I stopped.');
  } finally {
    running = false;
    pending = null;
    VAudio.setKeepAwake({ on: false }).catch(() => {});
    VDrill.mediaSession({ on: true, title: 'Paused: press play to go on', subtitle: 'Vayeshev', playing: false }).catch(() => {});
    ui.stopped();
  }
}

export function stop() {
  press('stop');
  running = false;
}

export { ALIYAH_SAY };
