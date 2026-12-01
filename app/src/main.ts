// Vayeshev: a hands-free leining drill. One Start button; then the app talks, cues, listens,
// checks against Rabbi Fessel, and answers.
import { Capacitor } from '@capacitor/core';
import { VAudio, type AudioStatus, type FileInfo } from './vaudio';
import { VDrill } from './vdrill';
import { D, loadData, noTrop, pesukimOf, posInAliyah, refOf } from './data';
import * as drill from './drill';
import * as sched from './schedule';
import './style.css';

const SIZES: Record<number, number> = {
  1005617: 2853129, 1005618: 2444785, 1005619: 3155833, 1005620: 6732310,
  1005621: 1685035, 1005622: 4049430, 1005623: 5325041,
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;

// ---------- settings, errors and the attempt log (kept on the phone) ----------
interface Settings { mode: 'test' | 'listen'; aliyos: number[]; showText: boolean }
const load = <T>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) || '') ?? d; } catch { return d; } };
const store = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
const settings: Settings = load('vy.settings', { mode: 'test', aliyos: [1, 2, 3, 4, 5, 6, 7], showText: false });
const errors: string[] = load('vy.errors', []);
const attempts: Record<string, unknown>[] = load('vy.attempts', []);

function logError(msg: string) {
  errors.unshift(`${new Date().toLocaleString()}  ${msg}`);
  errors.length = Math.min(errors.length, 20);
  store('vy.errors', errors);
  renderDiag();
}
window.addEventListener('error', (e) => logError(`Page error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => logError(`Error: ${(e.reason && e.reason.message) || e.reason}`));

let status: AudioStatus | null = null;
let files: Record<number, FileInfo> = {};
let audioDir = '';
let recog = { available: false, onDevice: false, fromOwnRecording: false, android: 0 };
let lastMode = '';

// ---------- page ----------
$('#app').innerHTML = `
<header><h1>Vayeshev</h1><p class="sub" id="sub">Hands-free leining practice</p></header>

<section class="card" id="setup" hidden>
  <h2>First, Rabbi Fessel's recordings</h2>
  <p id="dl-status" class="muted">The seven aliyos, 26 MB. This is needed once; they stay on the phone.</p>
  <div class="bar" id="dl-bar" hidden><div id="dl-fill"></div></div>
  <button id="dl-btn" class="big">Download the recordings</button>
</section>

<section class="card" id="start-card">
  <h2>Practice</h2>
  <div class="label">Which aliyos</div>
  <div class="chips" id="aliyos"></div>
  <div class="label">How</div>
  <div class="seg">
    <button id="m-test">Test me<small>a short cue, then I lein</small></button>
    <button id="m-listen">Listen first<small>hear Rabbi Fessel, then I lein</small></button>
  </div>
  <label class="check"><input type="checkbox" id="show-text"> Show the words while I lein</label>
  <button id="start" class="huge">▶ Start</button>
  <p class="muted" id="progress"></p>
</section>

<section class="card drill" id="drill" hidden>
  <div class="ref"><span id="d-ref"></span><span id="d-cv" class="muted"></span></div>
  <div class="status" id="d-status"></div>
  <div class="meter" id="d-meter" hidden><div id="d-level"></div></div>
  <p class="pasuk" id="d-pasuk" dir="rtl" lang="he"></p>
  <ul class="flags" id="d-detail"></ul>
  <div class="controls">
    <button id="c-again">↺ Again</button>
    <button id="c-hear">▶ Hear him</button>
    <button id="c-next">Next ⏭</button>
    <button id="c-right">✓ That was right</button>
    <button id="c-stop" class="stop">■ Stop</button>
  </div>
</section>

<section class="card" id="say-card">
  <h2>What you can say</h2>
  <p id="say-help"></p>
</section>

<details class="card" id="diag-card">
  <summary>What the phone reports</summary>
  <dl id="diag"></dl>
  <h3>Recent problems</h3>
  <ul id="errors"></ul>
  <h3>Last attempts</h3>
  <ul id="attempts" class="small"></ul>
  <div class="row">
    <button id="copy-btn">Copy report</button>
    <button id="share-btn">Send my recordings</button>
  </div>
  <p id="copy-status" class="muted"></p>
  <button id="reset-btn" class="link">Start the practice schedule over</button>
</details>
<footer>Text: Miqra according to the Masorah (Hebrew Wikisource) and Phonetic MAM (MAM-basics), CC BY-SA 4.0. Recordings: Rabbi Chaim Fessel, TorahDownloads.</footer>
`;

// ---------- start screen ----------
function renderStart() {
  const chips = $('#aliyos');
  chips.innerHTML = D.aliyos.slice(0, 7).map((a) =>
    `<button data-a="${a.n}" class="${settings.aliyos.includes(a.n) ? 'on' : ''}">${a.name}</button>`).join('') +
    `<button data-a="all" class="${settings.aliyos.length === 7 ? 'on' : ''}">All</button>`;
  $('#m-test').classList.toggle('on', settings.mode === 'test');
  $('#m-listen').classList.toggle('on', settings.mode === 'listen');
  $<HTMLInputElement>('#show-text').checked = settings.showText;
  const s = sched.summary(pesukimOf(settings.aliyos));
  $('#progress').textContent = `${s.solid} solid · ${s.learning} still learning · ${s.unseen} not tried yet`;
  const ready = Object.keys(SIZES).every((id) => files[Number(id)]?.exists);
  $('#setup').hidden = ready;
  $<HTMLButtonElement>('#start').disabled = !ready || !settings.aliyos.length;
}

$('#aliyos').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  const a = b.dataset.a!;
  if (a === 'all') settings.aliyos = settings.aliyos.length === 7 ? [] : [1, 2, 3, 4, 5, 6, 7];
  else {
    const n = Number(a);
    settings.aliyos = settings.aliyos.includes(n) ? settings.aliyos.filter((x) => x !== n) : [...settings.aliyos, n].sort();
  }
  store('vy.settings', settings);
  renderStart();
});
$('#m-test').onclick = () => { settings.mode = 'test'; store('vy.settings', settings); renderStart(); };
$('#m-listen').onclick = () => { settings.mode = 'listen'; store('vy.settings', settings); renderStart(); };
$<HTMLInputElement>('#show-text').onchange = (e) => {
  settings.showText = (e.target as HTMLInputElement).checked;
  store('vy.settings', settings);
};

// ---------- the drill screen ----------
const ui: drill.DrillUI = {
  pasuk(vi, { reveal, flagged }) {
    const v = D.verses[vi];
    $('#d-ref').textContent = `${D.aliyos[v.a - 1].name} ${posInAliyah(vi)}`;
    $('#d-cv').textContent = `  ${refOf(vi)}`;
    $('#d-pasuk').innerHTML = reveal
      ? v.w.map((w, i) => `<span class="w${flagged.includes(i) ? ' bad' : ''}">${w.p}</span>`).join(' ')
      : `<span class="hidden-text">${noTrop(v.w[0].p)} …</span>`;
  },
  status(text, kind) {
    const el = $('#d-status');
    el.textContent = text;
    el.className = `status ${kind}`;
    $('#d-meter').hidden = kind !== 'listen';
  },
  detail(lines) {
    $('#d-detail').innerHTML = lines.map((l) => `<li>${esc(l)}</li>`).join('');
  },
  level(x) {
    if (!x) { $('#d-meter').hidden = true; return; }
    const ratio = x.floor > 0 ? x.rms / x.floor : 1;
    $('#d-level').style.width = `${Math.min(100, Math.max(3, Math.log2(Math.max(1, ratio)) * 22))}%`;
    $('#d-level').className = x.started ? 'on' : '';
  },
  stopped() {
    $('#drill').hidden = true;
    $('#start-card').hidden = false;
    renderStart();
    refreshStatus();
  },
  error: logError,
  logAttempt(entry) {
    if (typeof entry.mode === 'string') lastMode = entry.mode;
    attempts.unshift({ at: new Date().toLocaleTimeString(), ...entry });
    attempts.length = Math.min(attempts.length, 60);
    store('vy.attempts', attempts);
    renderDiag();
  },
};

$('#start').onclick = () => startDrill();
function startDrill() {
  if (!audioDir || drill.isRunning() || $<HTMLButtonElement>('#start').disabled) return;
  $('#start-card').hidden = true;
  $('#drill').hidden = false;
  ui.status('Starting…', 'say');
  $('#d-pasuk').innerHTML = '';
  $('#d-detail').innerHTML = '';
  drill.start({ ...settings, audioDir, commands: recog.available && recog.fromOwnRecording }, ui);
}
$('#c-again').onclick = () => drill.press('again');
$('#c-hear').onclick = () => drill.press('hear');
$('#c-next').onclick = () => drill.press('next');
$('#c-right').onclick = () => drill.press('right');
$('#c-stop').onclick = () => drill.stop();

// ---------- downloads ----------
$('#dl-btn').onclick = async () => {
  const btn = $<HTMLButtonElement>('#dl-btn');
  btn.disabled = true;
  $('#dl-bar').hidden = false;
  const ids = Object.keys(SIZES).map(Number);
  const total = ids.reduce((t, id) => t + SIZES[id], 0);
  let done = 0;
  const sub = await VAudio.addListener('downloadProgress', (e) => {
    $('#dl-fill').style.width = `${(100 * (done + e.received)) / total}%`;
    $('#dl-status').textContent = `Downloading… ${mb(done + e.received)} of ${mb(total)}`;
  });
  try {
    for (const id of ids) {
      if (!files[id]?.exists) files[id] = await VAudio.download({ url: `https://torahcdn.net/tdn/${id}.mp3`, name: `${id}.mp3` });
      done += SIZES[id];
    }
    $('#dl-status').textContent = '✓ All seven recordings are on the phone.';
  } catch (e) {
    logError((e as Error).message);
    $('#dl-status').textContent = 'The download stopped. Check the internet connection and tap the button again.';
  }
  sub.remove();
  btn.disabled = false;
  $('#dl-bar').hidden = true;
  await refreshStatus();
};

// ---------- diagnostics ----------
function renderDiag() {
  const rows: [string, string][] = [];
  const s = status;
  rows.push(['App version', s?.versionName ? `${s.versionName} (build ${s.versionCode})` : 'unknown']);
  rows.push(['Phone', s ? `${s.model}, Android ${s.android}` : 'unknown']);
  const ids = Object.keys(SIZES).map(Number);
  const have = ids.filter((id) => files[id]?.exists);
  const bad = have.filter((id) => {
    const a = Object.values(D?.timings || {}).find((t) => t.shiur === id);
    return a && files[id].duration && Math.abs(files[id].duration! - a.duration) > 1;
  });
  rows.push(['Recordings', `${have.length} of 7 on the phone${bad.length ? `; ${bad.length} do not match the times (${bad.join(', ')})` : ''}`]);
  rows.push(['Sound goes to', s ? (s.mediaRoute?.length ? s.mediaRoute.join(', ') : '(not reported)') : 'unknown']);
  rows.push(['Phone-call mode now', s ? (s.mode === 'normal' ? 'No (good)' : `YES: ${s.mode}`) : 'unknown']);
  if (lastMode) rows.push(['While listening', lastMode === 'normal' ? 'No call mode (good)' : `YES: ${lastMode}`]);
  rows.push(['Microphone', s ? ({ granted: 'Allowed', denied: 'Refused', prompt: 'Not asked yet', 'prompt-with-rationale': 'Not asked yet' } as Record<string, string>)[s.micPermission] || s.micPermission : 'unknown']);
  rows.push(['Voice commands', recog.fromOwnRecording && recog.available ? `Yes${recog.onDevice ? ' (on the phone)' : ' (online)'}` : recog.android && recog.android < 33 ? 'No: needs Android 13 or newer' : 'No speech recognition found']);
  $('#diag').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  $('#errors').innerHTML = errors.length ? errors.map((e) => `<li>${esc(e)}</li>`).join('') : '<li class="muted">None</li>';
  $('#attempts').innerHTML = attempts.slice(0, 15).map((a) => `<li>${esc(JSON.stringify(a))}</li>`).join('') || '<li class="muted">None yet</li>';
  $('#say-help').innerHTML = recog.fromOwnRecording && recog.available
    ? 'After the beep, instead of leining you can say: <b>next</b> · <b>again</b> · <b>play it</b> (hear Rabbi Fessel) · <b>that was right</b> · <b>stop</b>.'
    : 'This phone cannot take voice commands (it needs Android 13 or newer). Use the big buttons on the screen.';
}

function report() {
  const lines = ['Vayeshev report', new Date().toString()];
  document.querySelectorAll('#diag dt').forEach((dt) => lines.push(`${dt.textContent}: ${dt.nextElementSibling?.textContent}`));
  lines.push('Recent problems:', ...(errors.length ? errors : ['none']));
  lines.push('Last attempts:', ...attempts.slice(0, 40).map((a) => JSON.stringify(a)));
  return lines.join('\n');
}

$('#copy-btn').onclick = async () => {
  try {
    await VAudio.copyText({ text: report() });
    $('#copy-status').textContent = 'Copied. Paste it into a message to Claude.';
  } catch (e) { logError((e as Error).message); }
};
$('#share-btn').onclick = async () => {
  try {
    const r = await VDrill.shareAttempts({ log: report() });
    $('#copy-status').textContent = `${r.count} files ready to send. Pick Gmail or Drive and send them to yourself.`;
  } catch (e) { logError((e as Error).message); }
};
$('#reset-btn').onclick = () => {
  if (confirmReset()) { sched.resetSchedule(); renderStart(); }
};
function confirmReset() {
  const b = $<HTMLButtonElement>('#reset-btn');
  if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'Start the practice schedule over'; return true; }
  b.dataset.armed = '1';
  b.textContent = 'Tap again to confirm: all progress is cleared';
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Start the practice schedule over'; }, 5000);
  return false;
}

async function refreshStatus() {
  try {
    status = await VAudio.status();
    for (const id of Object.keys(SIZES).map(Number)) files[id] = await VAudio.fileInfo({ name: `${id}.mp3` });
    const any = Object.values(files).find((f) => f.path);
    if (any) audioDir = any.path.replace(/\/[^/]+$/, '');
  } catch (e) {
    logError(`Status check failed: ${(e as Error).message}`);
  }
  if (!drill.isRunning()) renderStart();
  renderDiag();
}

async function main() {
  try {
    await loadData();
  } catch (e) {
    logError(`Could not load the text: ${(e as Error).message}`);
    return;
  }
  renderStart();
  renderDiag();
  if (!Capacitor.isNativePlatform() && !location.search.includes('mock')) {
    $('#sub').textContent = 'This only works inside the Vayeshev app on the phone.';
    return;
  }
  try { recog = await VDrill.recognitionInfo(); } catch { /* older build */ }
  // Steering-wheel buttons: next = next pasuk, previous = again, pause = stop, play = start again.
  VDrill.addListener('mediaButton', (e) => {
    if (drill.isRunning()) {
      if (e.action === 'stop') drill.stop();
      else drill.press(e.action);
    } else if (e.action === 'hear') startDrill();
  }).catch(() => {});
  await refreshStatus();
  setInterval(() => { if (!drill.isRunning()) refreshStatus(); }, 15000);
}

main();
