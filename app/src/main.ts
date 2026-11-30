// Step 0 test app: proves on Michael's phone that the app installs, downloads and plays a
// pasuk from Rabbi Fessel's recording, and records and plays back his voice.
// The real app replaces this screen; the sound layer (vaudio.ts) stays.
import { Capacitor } from '@capacitor/core';
import { VAudio, type AudioStatus, type FileInfo, type RecordResult } from './vaudio';
import './style.css';

const RISHON = { shiur: 1005617, name: '1005617.mp3', url: 'https://torahcdn.net/tdn/1005617.mp3', bytes: 2853129 };

// Where 37:1 sits in Rishon. Replaced by data/timings.json when that file is present.
const P371_FALLBACK = { start: 0, end: 0, words: [] as [number, number][] };

interface Word { p: string; t: string; tr: string }
interface Verse { c: number; v: number; a: number; w: Word[] }
interface PasukTiming { vi: number; start: number; end: number; words: [number, number][] }

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

// ---------- error log (shown on screen and in the report) ----------
const errors: string[] = [];
function logError(msg: string) {
  const line = `${new Date().toLocaleTimeString()}  ${msg}`;
  errors.unshift(line);
  errors.length = Math.min(errors.length, 20);
  try { localStorage.setItem('vy.errors', JSON.stringify(errors)); } catch { /* storage may be unavailable */ }
  renderErrors();
}
try { errors.push(...JSON.parse(localStorage.getItem('vy.errors') || '[]')); } catch { /* ignore */ }
window.addEventListener('error', (e) => logError(`Page error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => logError(`Error: ${(e.reason && e.reason.message) || e.reason}`));

const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;

let verse: Verse | null = null;
let p371: PasukTiming = { vi: 0, ...P371_FALLBACK };
let rishon: FileInfo | null = null;
let lastRec: RecordResult | null = null;
let status: AudioStatus | null = null;
let playing: 'pasuk' | 'rec' | null = null;

$('#app').innerHTML = `
<header>
  <h1>Vayeshev</h1>
  <p class="sub">Phone test: three checks before the real app is built.</p>
</header>

<section class="card">
  <h2><span class="num">1</span> Download Rishon</h2>
  <p id="dl-status">Checking…</p>
  <div class="bar" id="dl-bar" hidden><div id="dl-fill"></div></div>
  <button id="dl-btn" class="big" hidden>Download Rabbi Fessel's Rishon (${mb(RISHON.bytes)})</button>
</section>

<section class="card">
  <h2><span class="num">2</span> Play the first pasuk</h2>
  <p class="pasuk" id="pasuk" dir="rtl" lang="he"></p>
  <p class="ref">Bereishis 37:1</p>
  <button id="play-btn" class="big" disabled>▶ Play 37:1</button>
  <p id="play-status" class="muted"></p>
</section>

<section class="card">
  <h2><span class="num">3</span> Record yourself</h2>
  <p class="muted">Tap the button and say a few words. It records for 3 seconds.</p>
  <button id="rec-btn" class="big">● Record 3 seconds</button>
  <p id="rec-status"></p>
  <button id="rec-play" class="big" hidden>▶ Play it back</button>
</section>

<section class="card">
  <h2>What the phone reports</h2>
  <dl id="diag"></dl>
  <h3>Recent problems</h3>
  <ul id="errors"></ul>
  <button id="copy-btn">Copy report</button>
  <p id="copy-status" class="muted"></p>
</section>
<footer>Text: Miqra according to the Masorah (Hebrew Wikisource) and Phonetic MAM (MAM-basics), CC BY-SA 4.0. Recording: Rabbi Chaim Fessel, TorahDownloads.</footer>
`;

function renderErrors() {
  const ul = document.getElementById('errors');
  if (ul) ul.innerHTML = errors.length ? errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('') : '<li class="muted">None</li>';
}
function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function renderPasuk(activeWord = -1) {
  if (!verse) return;
  $('#pasuk').innerHTML = verse.w
    .map((w, i) => `<span class="w${i === activeWord ? ' on' : ''}">${w.p}</span>`)
    .join(' ');
}

function wordAt(pos: number) {
  const ws = p371.words;
  for (let i = 0; i < ws.length; i++) if (pos >= ws[i][0] && pos < ws[i][1]) return i;
  return -1;
}

function renderDownload() {
  const st = $('#dl-status');
  const btn = $<HTMLButtonElement>('#dl-btn');
  if (rishon?.exists) {
    const dur = rishon.duration ? `, ${fmt(rishon.duration)} long` : '';
    st.textContent = `✓ Downloaded (${mb(rishon.bytes || 0)}${dur}). It stays on the phone.`;
    btn.hidden = true;
  } else {
    st.textContent = 'Not downloaded yet.';
    btn.hidden = false;
  }
  $<HTMLButtonElement>('#play-btn').disabled = !(rishon?.exists && p371.end > p371.start);
  if (rishon?.exists && !(p371.end > p371.start)) $('#play-status').textContent = 'Pasuk times are not in this build yet.';
}

function renderDiag() {
  const rows: [string, string][] = [];
  const s = status;
  rows.push(['App version', s?.versionName ? `${s.versionName} (build ${s.versionCode})` : 'unknown']);
  rows.push(['Phone', s ? `${s.model}, Android ${s.android}` : 'unknown']);
  rows.push(['Rishon recording', rishon?.exists ? `downloaded, ${mb(rishon.bytes || 0)}, ${rishon.duration ? fmt(rishon.duration) : 'length unknown'}` : 'not downloaded']);
  rows.push(['Sound goes to', s ? (s.mediaRoute?.length ? s.mediaRoute.join(', ') : '(this Android version does not say)') : 'unknown']);
  rows.push(['Sound devices connected', s ? s.outputs.join(', ') : 'unknown']);
  rows.push(['Phone-call mode', s ? (s.mode === 'normal' ? 'No (good)' : `YES: ${s.mode}`) : 'unknown']);
  rows.push(['Microphone permission', s ? ({ granted: 'Allowed', denied: 'Refused', prompt: 'Not asked yet', 'prompt-with-rationale': 'Not asked yet' } as Record<string, string>)[s.micPermission] || s.micPermission : 'unknown']);
  if (lastRec) {
    rows.push(['Last recording used', lastRec.micUsed]);
    rows.push(['Call mode while recording', lastRec.modeDuring === 'normal' ? 'No (good)' : `YES: ${lastRec.modeDuring}`]);
  }
  rows.push(['Storage used by recordings', s ? mb(s.audioBytes) : 'unknown']);
  $('#diag').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('');
}

function report() {
  const lines = ['Vayeshev phone test report', new Date().toString()];
  document.querySelectorAll('#diag dt').forEach((dt) => lines.push(`${dt.textContent}: ${dt.nextElementSibling?.textContent}`));
  if (lastRec) lines.push(`Last recording: ${lastRec.seconds.toFixed(1)} s, loudest ${Math.round(lastRec.peak * 100)}%, mode before ${lastRec.modeBefore}`);
  lines.push(`37:1 times: ${p371.start}–${p371.end}`);
  lines.push('Recent problems:', ...(errors.length ? errors : ['none']));
  return lines.join('\n');
}

async function refreshStatus() {
  try {
    status = await VAudio.status();
    rishon = await VAudio.fileInfo({ name: RISHON.name });
  } catch (e) {
    logError(`Status check failed: ${(e as Error).message}`);
  }
  renderDownload();
  renderDiag();
}

async function loadData() {
  const d = await (await fetch('data/data.json')).json();
  verse = d.verses[0];
  renderPasuk();
  try {
    const r = await fetch('data/timings.json');
    if (r.ok) {
      const t = await r.json();
      const first = t.aliyos?.['1']?.pesukim?.find((p: PasukTiming) => p.vi === 0);
      if (first) p371 = first;
    }
  } catch { /* timings not shipped yet: use the fallback */ }
}

async function main() {
  renderErrors();
  await loadData().catch((e) => logError(`Could not load the text: ${e.message}`));
  if (!Capacitor.isNativePlatform()) {
    $('.sub').textContent = 'This test only works inside the Vayeshev app on the phone.';
    renderDiag();
    return;
  }

  await VAudio.addListener('downloadProgress', (e) => {
    const total = e.total > 0 ? e.total : RISHON.bytes;
    $('#dl-fill').style.width = `${Math.min(100, (100 * e.received) / total)}%`;
    $('#dl-status').textContent = `Downloading… ${mb(e.received)} of ${mb(total)}`;
  });
  await VAudio.addListener('position', (e) => {
    if (playing === 'pasuk') {
      renderPasuk(wordAt(e.pos));
      $('#play-status').textContent = `Playing ${fmt(e.pos)} (stops at ${fmt(p371.end)})`;
    }
  });
  await VAudio.addListener('ended', (e) => {
    if (playing === 'pasuk') {
      renderPasuk();
      $('#play-status').textContent = `Stopped at ${fmt(e.pos)}. Did it start on וַיֵּשֶׁב and stop after כְּנָעַן?`;
      $('#play-btn').textContent = '▶ Play 37:1 again';
    }
    if (playing === 'rec') $('#rec-play').textContent = '▶ Play it back again';
    playing = null;
    refreshStatus();
  });
  await VAudio.addListener('playerError', (e) => logError(e.message));

  $('#dl-btn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('#dl-btn');
    btn.disabled = true;
    $('#dl-bar').hidden = false;
    try {
      rishon = await VAudio.download({ url: RISHON.url, name: RISHON.name });
    } catch (e) {
      logError((e as Error).message);
      $('#dl-status').textContent = 'The download did not finish. Check the internet connection and try again.';
    }
    btn.disabled = false;
    $('#dl-bar').hidden = true;
    refreshStatus();
  });

  $('#play-btn').addEventListener('click', async () => {
    if (!rishon?.exists) return;
    if (playing === 'pasuk') {
      await VAudio.stop();
      playing = null;
      renderPasuk();
      $('#play-btn').textContent = '▶ Play 37:1';
      return;
    }
    try {
      playing = 'pasuk';
      $('#play-btn').textContent = '■ Stop';
      await VAudio.play({ path: rishon.path, from: p371.start, to: p371.end });
    } catch (e) {
      playing = null;
      logError((e as Error).message);
    }
  });

  $('#rec-btn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('#rec-btn');
    btn.disabled = true;
    $('#rec-play').hidden = true;
    let left = 3;
    btn.textContent = `Recording… ${left}`;
    const timer = setInterval(() => { left -= 1; if (left > 0) btn.textContent = `Recording… ${left}`; }, 1000);
    try {
      lastRec = await VAudio.record({ seconds: 3 });
      const loud = Math.round(lastRec.peak * 100);
      $('#rec-status').textContent =
        loud < 2 ? `It recorded, but heard almost nothing (loudest ${loud}%). Try again a little closer to the phone.`
          : `✓ Recorded ${lastRec.seconds.toFixed(1)} seconds with the ${lastRec.micUsed.toLowerCase()} (loudest ${loud}%).`;
      $('#rec-play').hidden = false;
      $('#rec-play').textContent = '▶ Play it back';
    } catch (e) {
      logError((e as Error).message);
      $('#rec-status').textContent = 'Recording did not work. See "Recent problems" below.';
    }
    clearInterval(timer);
    btn.disabled = false;
    btn.textContent = '● Record 3 seconds again';
    refreshStatus();
  });

  $('#rec-play').addEventListener('click', async () => {
    if (!lastRec) return;
    try {
      playing = 'rec';
      await VAudio.play({ path: lastRec.path, from: 0, reload: true });
    } catch (e) {
      playing = null;
      logError((e as Error).message);
    }
  });

  $('#copy-btn').addEventListener('click', async () => {
    try {
      await VAudio.copyText({ text: report() });
      $('#copy-status').textContent = 'Copied. You can paste it into a message.';
    } catch (e) {
      logError((e as Error).message);
    }
  });

  await refreshStatus();
  setInterval(refreshStatus, 5000);
}

main();
