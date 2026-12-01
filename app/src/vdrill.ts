// The drill's native parts (android/app/src/main/java/com/craftline/vayeshev/VDrillPlugin.java).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface ListenResult {
  heard: boolean;
  stopped: boolean;
  mode: string;
  micUsed: string;
  floor: number;
  peak: number;
  pcm?: string;
  sampleRate?: number;
  seconds?: number;
  voicedSeconds?: number;
  waitedSeconds?: number;
}

export interface VDrillPlugin {
  listen(o: {
    maxSeconds?: number;
    silenceSeconds?: number;
    startTimeout?: number;
    ignoreSeconds?: number;
    startFactor?: number;
    endFactor?: number;
    saveAs?: string;
  }): Promise<ListenResult>;
  stopListening(): Promise<void>;
  speak(o: { text: string; rate?: number }): Promise<void>;
  stopSpeaking(): Promise<void>;
  beep(o: { freq?: number; ms?: number; volume?: number }): Promise<void>;
  decodeSlice(o: { path: string; from: number; to: number }): Promise<{ pcm: string; sampleRate: number; seconds: number }>;
  recognitionInfo(): Promise<{ available: boolean; onDevice: boolean; fromOwnRecording: boolean; android: number }>;
  recognize(o: { pcm: string }): Promise<{ texts: string[]; error?: number | string }>;
  shareAttempts(o: { log: string }): Promise<{ count: number }>;
  mediaSession(o: { on: boolean; title?: string; subtitle?: string; playing?: boolean }): Promise<void>;
  addListener(ev: 'level', cb: (e: { rms: number; floor: number; started: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'mediaButton', cb: (e: { action: 'next' | 'again' | 'stop' | 'hear' }) => void): Promise<PluginListenerHandle>;
}

// On a computer (dev page with ?mock) a stand-in replaces the phone; see mock.ts.
export const VDrill = registerPlugin<VDrillPlugin>('VDrill', { web: () => import('./mock').then((m) => new m.MockVDrill()) });

/** 16-bit little-endian PCM in base64 -> floats in -1..1 */
export function pcmFromBase64(b64: string): Float32Array {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}
