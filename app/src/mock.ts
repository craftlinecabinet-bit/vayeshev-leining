// A stand-in for the phone, for testing the drill loop on a computer (open the dev page with ?mock).
// Speech is logged, "listening" returns Rabbi Fessel's own pasuk (or a doctored one), and the
// recordings are read from ../audio through the dev server. Never used inside the Android app.
import { WebPlugin } from '@capacitor/core';

const AUDIO_ROOT = (import.meta.env.VITE_AUDIO_ROOT as string) || '/@fs/C:/Users/mdanziger/Desktop/AIQ/vayeshev-leining/audio';
export const mockLog: string[] = [];
(window as unknown as { __mockLog: string[] }).__mockLog = mockLog;
const log = (s: string) => { mockLog.push(s); console.log('[mock]', s); };

const params = new URLSearchParams(location.search);
const SPEED = Number(params.get('speed') || 20);           // play recordings this many times faster
// What "he" does at each beep, in order, e.g. ?script=good,cmd:next,doctor,good,silence
const script = (params.get('script') || 'good').split(',');
let step = 0;

let ctx: AudioContext | null = null;
const decoded = new Map<string, AudioBuffer>();
async function decodeFile(path: string): Promise<AudioBuffer> {
  const name = path.split('/').pop()!;
  if (decoded.has(name)) return decoded.get(name)!;
  ctx = ctx || new AudioContext();
  const buf = await (await fetch(`${AUDIO_ROOT}/${name}`)).arrayBuffer();
  const ab = await ctx.decodeAudioData(buf);
  decoded.set(name, ab);
  return ab;
}
async function slice16k(path: string, from: number, to: number): Promise<Float32Array> {
  const ab = await decodeFile(path);
  const n = Math.max(1, Math.round((to - from) * 16000));
  const off = new OfflineAudioContext(1, n, 16000);
  const src = off.createBufferSource();
  src.buffer = ab;
  src.connect(off.destination);
  src.start(0, from, to - from);
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}
function toB64(pcm: Float32Array): string {
  let s = '';
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767)));
    const u = v < 0 ? v + 65536 : v;
    s += String.fromCharCode(u & 255, u >> 8);
  }
  return btoa(s);
}

// The drill tells the mock which pasuk it is on through decodeSlice (always called before checking).
let lastSlice: { path: string; from: number; to: number } | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingResolve: ((v: unknown) => void) | null = null;

export class MockVAudio extends WebPlugin {
  async fileInfo(o: { name: string }) { return { name: o.name, path: `/mock/audio/${o.name}`, exists: true, bytes: 1, duration: 0 }; }
  async download(o: { name: string }) { return this.fileInfo(o); }
  async play(o: { path: string; from?: number; to?: number }) {
    const dur = Math.max(0.05, ((o.to ?? (o.from ?? 0) + 3) - (o.from ?? 0)) / SPEED);
    log(`play ${o.path.split('/').pop()} ${o.from?.toFixed(2)}-${o.to?.toFixed(2)}`);
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => this.notifyListeners('ended', { pos: o.to }), dur * 1000);
    return { duration: 200 };
  }
  async stop() { if (pendingTimer) clearTimeout(pendingTimer); log('stop playback'); }
  async status() {
    return { mode: 'normal', musicActive: false, outputs: ['Mock speaker'], inputs: ['Mock mic'], micPermission: 'granted', versionName: 'mock', versionCode: 0, android: 'mock', model: 'Computer', audioBytes: 0 };
  }
  async copyText(o: { text: string }) { log(`copy ${o.text.length} chars`); }
  async setKeepAwake(o: { on: boolean }) { log(`keepAwake ${o.on}`); }
}

export class MockVDrill extends WebPlugin {
  async speak(o: { text: string }) { log(`SAY: ${o.text}`); await new Promise((r) => setTimeout(r, 30)); }
  async stopSpeaking() { /* nothing */ }
  async beep(o: { freq?: number }) { log(`beep ${o.freq}`); }
  async stopListening() {
    if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r({ heard: false, stopped: true, mode: 'normal', micUsed: 'mock', floor: 0, peak: 0 }); }
  }
  async listen(): Promise<unknown> {
    const what = script[Math.min(step, script.length - 1)];
    step++;
    log(`listen -> ${what}`);
    return new Promise((resolve) => {
      pendingResolve = resolve;
      setTimeout(async () => {
        if (pendingResolve !== resolve) return;
        pendingResolve = null;
        const base = { stopped: false, mode: 'normal', micUsed: 'mock', floor: 0.002, peak: 0.5 };
        if (what === 'silence') return resolve({ ...base, heard: false });
        if (what.startsWith('cmd:')) {
          const pcm = new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 8));
          (window as unknown as { __mockCmd: string }).__mockCmd = what.slice(4);
          return resolve({ ...base, heard: true, pcm: toB64(pcm), sampleRate: 16000, seconds: 1, voicedSeconds: 0.8 });
        }
        if (!lastSlice) return resolve({ ...base, heard: false });
        // "His" leining: Rabbi Fessel's own pasuk, a little faster, with noise; or doctored.
        let pcm = await slice16k(lastSlice.path, Math.max(0, lastSlice.from - 0.2), lastSlice.to + 0.15);
        if (what === 'doctor') {
          // replace the middle third with a different pasuk's sound: the tune and words there go wrong
          const other = await slice16k(lastSlice.path, lastSlice.from + 30 < 150 ? lastSlice.from + 30 : 5, (lastSlice.from + 30 < 150 ? lastSlice.from + 30 : 5) + (lastSlice.to - lastSlice.from) / 3);
          const a = Math.floor(pcm.length / 3);
          pcm.set(other.subarray(0, Math.min(other.length, a)), a);
        }
        if (what === 'short') pcm = pcm.subarray(0, Math.floor(pcm.length / 3));
        for (let i = 0; i < pcm.length; i++) pcm[i] += (Math.random() - 0.5) * 0.004;
        resolve({ ...base, heard: true, pcm: toB64(pcm), sampleRate: 16000, seconds: pcm.length / 16000, voicedSeconds: pcm.length / 16000 - 0.3 });
      }, 300);
    });
  }
  async decodeSlice(o: { path: string; from: number; to: number }) {
    lastSlice = o;
    const pcm = await slice16k(o.path, o.from, o.to);
    return { pcm: toB64(pcm), sampleRate: 16000, seconds: pcm.length / 16000 };
  }
  async recognitionInfo() { return { available: true, onDevice: true, fromOwnRecording: true, android: 35 }; }
  async recognize() {
    const c = (window as unknown as { __mockCmd?: string }).__mockCmd || '';
    log(`recognize -> ${c}`);
    return { texts: c ? [c.replace(/-/g, ' ')] : [] };
  }
  async shareAttempts() { return { count: 0 }; }
  async mediaSession(o: { title?: string; playing?: boolean }) { log(`session ${o.title} ${o.playing ? 'playing' : 'paused'}`); }
}

/** Real decoding of a pasuk for the mock "listen" (the drill calls decodeSlice first). */
export function primeSlice(path: string, from: number, to: number) { lastSlice = { path, from, to }; }
