// The text (data.json) and Rabbi Fessel's pasuk and word times (timings.json).

export interface Word { p: string; s: string; t: string; tr: string; dv?: number; hv?: number; kk?: number }
export interface Verse { b: string; c: number; v: number; a: number; brk: string | null; w: Word[] }
export interface Aliyah { n: number; name: string; heb: string; book: string; from: string; to: string }
export interface Trop { name: string; heb: string; lvl: number }
export interface PasukTiming { vi: number; start: number; end: number; words: [number, number][]; checked: boolean }
export interface AliyahTiming { shiur: number; duration: number; introEnd: number; pesukim: PasukTiming[] }

export interface Data {
  verses: Verse[];
  aliyos: Aliyah[];
  trop: Record<string, Trop>;
  timings: Record<string, AliyahTiming>;
}

export let D: Data;
const byVi = new Map<number, PasukTiming>();

export async function loadData() {
  const [d, t] = await Promise.all([
    fetch('data/data.json').then((r) => r.json()),
    fetch('data/timings.json').then((r) => r.json()),
  ]);
  D = { verses: d.verses, aliyos: d.meta.aliyos, trop: d.meta.trop, timings: t.aliyos };
  for (const a of Object.values(D.timings)) for (const p of a.pesukim) byVi.set(p.vi, p);
}

export const timingOf = (vi: number) => byVi.get(vi);
export const shiurOf = (aliyah: number) => D.timings[String(aliyah)]?.shiur;
export const fileOf = (aliyah: number) => `${shiurOf(aliyah)}.mp3`;
export const aliyahName = (a: number) => D.aliyos[a - 1]?.name || '';

export function pesukimOf(aliyos: number[]): number[] {
  const out: number[] = [];
  D.verses.forEach((v, vi) => {
    if (aliyos.includes(v.a) && byVi.has(vi)) out.push(vi);
  });
  return out;
}

/** 1-based position of the pasuk inside its aliyah */
export function posInAliyah(vi: number): number {
  const a = D.verses[vi].a;
  let n = 0;
  for (let i = 0; i <= vi; i++) if (D.verses[i].a === a) n++;
  return n;
}

export const refOf = (vi: number) => `${D.verses[vi].c}:${D.verses[vi].v}`;
export const tropOf = (code: string) => D.trop[code];

// Strip marks for display (HANDOFF.md 5.1).
export const noTrop = (s: string) => s.replace(/[֑-ֽ֯׀׃]/g, '');
