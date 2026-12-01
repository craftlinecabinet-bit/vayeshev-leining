// Which pasuk comes next: random, but missed pesukim come back soon and solid ones spread out
// (a squeezed spacing schedule, HANDOFF.md section 8). Saved on the phone.

export type Outcome = 'good' | 'goodAfterRetry' | 'miss' | 'skip';

export interface ItemState {
  seen: number;
  good: number;
  miss: number;
  streak: number;   // first-try successes in a row
  due: number;      // ms timestamp
  last: number;
}

const KEY = 'vy.schedule';
const MIN = 60_000;
const STEPS = [10 * MIN, 60 * MIN, 6 * 60 * MIN, 24 * 60 * MIN];

let state: Record<number, ItemState> = {};
try { state = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { state = {}; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ } };

const jitter = (ms: number) => ms * (0.9 + Math.random() * 0.2);

export function getState(vi: number): ItemState | undefined {
  return state[vi];
}

export function record(vi: number, outcome: Outcome) {
  const now = Date.now();
  const s = state[vi] || { seen: 0, good: 0, miss: 0, streak: 0, due: now, last: now };
  s.seen++;
  s.last = now;
  if (outcome === 'good') {
    s.good++;
    s.streak++;
    s.due = now + jitter(STEPS[Math.min(s.streak - 1, STEPS.length - 1)]);
  } else if (outcome === 'goodAfterRetry') {
    s.good++;
    s.streak = 0;
    s.due = now + jitter(4 * MIN);
  } else if (outcome === 'miss') {
    s.miss++;
    s.streak = 0;
    s.due = now + jitter(2 * MIN);
  } else {
    s.due = now + jitter(5 * MIN);
  }
  state[vi] = s;
  save();
}

/** Pick the next pasuk from `pool`, never one of `recent`. */
export function pickNext(pool: number[], recent: number[]): number {
  const now = Date.now();
  const options = pool.filter((vi) => !recent.includes(vi));
  const cands = options.length ? options : pool;
  const due = cands.filter((vi) => state[vi] && state[vi].due <= now);
  const unseen = cands.filter((vi) => !state[vi]);
  let bag: { vi: number; w: number }[];
  if (due.length >= 2 || (due.length && !unseen.length)) {
    bag = due.map((vi) => {
      const s = state[vi];
      const overdueMin = (now - s.due) / MIN;
      return { vi, w: 1 + Math.min(overdueMin, 30) / 10 + s.miss * 1.5 - Math.min(s.streak, 3) * 0.2 };
    });
  } else if (unseen.length) {
    bag = unseen.map((vi) => ({ vi, w: 1 }));
    // a due item still gets a fair chance alongside the new ones
    for (const vi of due) bag.push({ vi, w: 2 });
  } else {
    // nothing due: take the ones that will be due soonest, weakest first
    const soon = [...cands].sort((a, b) => state[a].due - state[b].due).slice(0, 5);
    bag = soon.map((vi) => ({ vi, w: 1 + state[vi].miss }));
  }
  const total = bag.reduce((t, x) => t + Math.max(0.1, x.w), 0);
  let r = Math.random() * total;
  for (const x of bag) {
    r -= Math.max(0.1, x.w);
    if (r <= 0) return x.vi;
  }
  return bag[bag.length - 1].vi;
}

export function summary(pool: number[]) {
  let solid = 0, learning = 0, unseen = 0;
  for (const vi of pool) {
    const s = state[vi];
    if (!s) unseen++;
    else if (s.streak >= 2) solid++;
    else learning++;
  }
  return { solid, learning, unseen };
}

export function resetSchedule() {
  state = {};
  save();
}
