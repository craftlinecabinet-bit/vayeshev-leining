// The app's native sound layer (android/app/src/main/java/com/craftline/vayeshev/VAudioPlugin.java).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface FileInfo {
  name: string;
  path: string;
  exists: boolean;
  bytes?: number;
  duration?: number;
  durationError?: string;
}

export interface RecordResult {
  path: string;
  seconds: number;
  peak: number;
  rms: number;
  micUsed: string;
  modeBefore: string;
  modeDuring: string;
}

export interface AudioStatus {
  mode: string;
  musicActive: boolean;
  outputs: string[];
  inputs: string[];
  mediaRoute?: string[];
  communicationDevice?: string;
  micPermission: string;
  versionName?: string;
  versionCode?: number;
  android: string;
  model: string;
  audioBytes: number;
}

export interface VAudioPlugin {
  fileInfo(o: { name: string }): Promise<FileInfo>;
  download(o: { url: string; name: string }): Promise<FileInfo>;
  play(o: { path: string; from?: number; to?: number; speed?: number; reload?: boolean }): Promise<{ duration: number }>;
  stop(): Promise<void>;
  record(o: { seconds: number }): Promise<RecordResult>;
  status(): Promise<AudioStatus>;
  copyText(o: { text: string }): Promise<void>;
  setKeepAwake(o: { on: boolean }): Promise<void>;
  addListener(ev: 'position', cb: (e: { pos: number }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'ended', cb: (e: { pos: number }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'playerError', cb: (e: { message: string }) => void): Promise<PluginListenerHandle>;
  addListener(
    ev: 'downloadProgress',
    cb: (e: { name: string; received: number; total: number }) => void,
  ): Promise<PluginListenerHandle>;
}

// On a computer (dev page with ?mock) a stand-in replaces the phone; see mock.ts.
export const VAudio = registerPlugin<VAudioPlugin>('VAudio', { web: () => import('./mock').then((m) => new m.MockVAudio()) });
