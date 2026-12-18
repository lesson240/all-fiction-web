// ALL Fiction 스튜디오 – PC 브라우저에서 무거운 AI 작업을 하고 결과를 드라이브로 폰에 보냅니다.
import { analyzeProsody, mergeProfiles } from './prosody.js';
import { TIMBRE_SR, embedVoice, averageSe, varySe, similarity } from './timbre.js';
import { generateImage, generateJson } from './gemini.js';
import { unlocked, saveSecrets, drive, readSyncFile, pushSync, openSync, knownClientId, SYNC_AT } from './lock.js';

const $ = (id) => document.getElementById(id);
export const WEB_VERSION = '0.8.3';
// 분리 모델(UVR Kim_Vocal_2, 66.8MB): 이 사이트에 같이 올려 둔 파일을 먼저, 안 되면 Hugging Face 사본(커밋 고정). SHA-256 으로 검증.
// (예전 주소 huangjackson/Kim_Vocal_2 는 2026-12 에 사라져서 바꿨어요)
const MODEL_URL = new URL('../models/Kim_Vocal_2.onnx', import.meta.url).href;
const MODEL_SOURCES = [MODEL_URL, 'https://huggingface.co/Acapellas/Kim_Vocal_2.onnx/resolve/0a329baacdd9dec4f9ebb56fbc9f49515f92c5db/Kim_Vocal_2.onnx'];
const MODEL_OLD_KEY = 'https://huggingface.co/huangjackson/Kim_Vocal_2/resolve/main/Kim_Vocal_2.onnx';
const MODEL_SHA256 = 'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b';
const MODEL_CACHE = 'allfiction-models-v1';
const SR = 44100;

// ───────── 설정 ─────────
// 접속 잠금이 풀릴 때까지 기다려요. Gemini 키는 잠금 키로 암호화돼 있어요 (js/lock.js)
const secrets = await unlocked;
const settings = Object.assign(
  { clientId: '', imageModel: 'gemini-nano-banana-2.1', textModel: 'gemini-flash-latest' },
  JSON.parse(localStorage.getItem('allfiction.settings') || '{}'),
  { geminiKey: secrets.geminiKey || '' },
);
// 클라이언트 ID 가 없으면 ?cid= 링크나 config.js 값을 써요 (PC 의 ‘폰에서 열 링크 보내기’)
if (!settings.clientId && knownClientId()) {
  settings.clientId = knownClientId();
  const { geminiKey: _g, ...plain0 } = settings;
  localStorage.setItem('allfiction.settings', JSON.stringify(plain0));
}
$('sClientId').value = settings.clientId;
$('sGeminiKey').value = settings.geminiKey;
$('sImageModel').value = settings.imageModel;
$('sTextModel').value = settings.textModel;
$('saveSettings').onclick = () => {
  const before = JSON.stringify(settings);
  settings.clientId = $('sClientId').value.trim();
  settings.geminiKey = $('sGeminiKey').value.trim();
  settings.imageModel = $('sImageModel').value.trim() || 'gemini-nano-banana-2.1';
  settings.textModel = $('sTextModel').value.trim() || 'gemini-flash-latest';
  const { geminiKey, ...plain } = settings;
  localStorage.setItem('allfiction.settings', JSON.stringify(plain));
  const changed = JSON.stringify(settings) !== before;
  saveSecrets({ geminiKey }).then(() => { toast('저장했어요'); if (changed) touchSync(); }, fail);
};

function toast(msg, err = false) {
  const t = $('toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.className = ''), err ? 6000 : 2500);
}
const fail = (e) => { console.error(e); toast(e.message || String(e), true); };

// 탭
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => {
  window.scrollTo(0, 0);
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'home') renderHome();
}));
const goTab = (name) => document.querySelector(`nav button[data-tab="${name}"]`)?.click();
document.querySelectorAll('[data-goto]').forEach((b) => (b.onclick = () => goTab(b.dataset.goto)));

// ───────── 드라이브 ─────────
$('driveConnect').onclick = async () => {
  try {
    $('saveSettings').click();
    if (!settings.clientId) throw new Error('웹 OAuth 클라이언트 ID를 먼저 넣어 주세요');
    if (!drive.client) drive.init(settings.clientId);
    await drive.signIn();
    await drive.folder('inbox'); await drive.folder('outbox');
    driveConnected();
    toast('드라이브에 연결했어요');
  } catch (e) { fail(e); }
};
async function needDrive() {
  if (drive.signedIn) return;
  if (!settings.clientId) throw new Error('설정 탭에서 드라이브를 먼저 연결해 주세요');
  if (!drive.client) drive.init(settings.clientId);
  await drive.signIn();
  driveConnected();
}
function driveConnected() {
  localStorage.setItem('allfiction.driveWas', '1');
  $('driveState').textContent = '드라이브 연결됨'; $('driveState').classList.add('ok');
  syncNow().catch(fail);
  renderHome();
}
// 머리말의 '드라이브 미연결'을 누르면 바로 연결 (폰에서 새로 열 때마다 한 번 눌러 주면 돼요)
$('driveState').onclick = async () => {
  if (drive.signedIn) return;
  if (!settings.clientId) {
    goTab('settings');
    $('sClientId').closest('details').open = true;
    $('sClientId').scrollIntoView({ block: 'center' }); $('sClientId').focus();
    return toast('먼저 웹 OAuth 클라이언트 ID 를 넣고 저장해 주세요 (PC 설정 탭에 있는 값)', true);
  }
  try { await needDrive(); toast('드라이브에 연결했어요'); } catch (e) { fail(e); }
};

async function readManifest() {
  const f = (await drive.list('outbox')).find((x) => x.name === 'manifest.json');
  return f ? JSON.parse(await drive.downloadText(f.id)) : { schema: 1 };
}
async function writeManifest(m) {
  m.schema = 1; m.updatedBy = 'web';
  await drive.put('outbox', 'manifest.json', new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' }));
}

// ═════════ 보이스 학습 ═════════
const voiceItems = []; // {key, name, source:'drive'|'local', driveId, file, selected, status, stats, vocalUrl}

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** 폰이 붙인 파일 이름 표시(voice_flo_…)로 어느 앱 소리인지 보여 줘요 */
function sourceLabel(it) {
  if (it.source === 'local') return 'PC';
  if (it.source === 'deleted') return '폰(삭제됨)';
  if (/^voice_flo_/i.test(it.name)) return '폰 · FLO';
  return '폰(드라이브)';
}
const vocalName = (n) => n.replace(/\.[^.]+$/, '') + '_vocal.wav';

function renderVoice() {
  $('voiceList').innerHTML = '';
  for (const it of voiceItems) {
    const tr = document.createElement('tr');
    const s = it.stats;
    tr.innerHTML = `<td><input type="checkbox" ${it.selected ? 'checked' : ''}></td><td>${esc(it.name)}</td>
      <td>${sourceLabel(it)}</td><td>${esc(it.status || '대기')}</td>
      <td class="stat">${s ? `${s.medianF0}Hz · 폭 ${s.f0Range}반음 · ${s.syllablesPerSec}음절/초 · 말 ${s.speechSec}초` : ''}</td>
      <td>${it.vocalUrl ? `<audio controls src="${it.vocalUrl}"></audio> <a href="${it.vocalUrl}" download="${esc(vocalName(it.name))}">WAV 저장</a>` : ''}</td>`;
    tr.querySelector('input').onchange = (e) => (it.selected = e.target.checked);
    $('voiceList').appendChild(tr);
  }
  const merged = mergeProfiles(voiceItems.map((i) => i.stats));
  $('voiceSummary').innerHTML = merged
    ? `<span class="stat">평균 음높이 ${merged.medianF0}Hz · 억양 폭 ${merged.f0Range}반음 · 말 빠르기 ${merged.syllablesPerSec}음절/초</span> (자료 ${merged.sources}개, 말소리 ${merged.speechSec}초)`
    : '학습한 자료가 아직 없어요.';
  $('voicePublish').disabled = !merged;
  $('voiceCheck').disabled = !merged;
}

$('voiceRefresh').onclick = async () => {
  try {
    await needDrive();
    const files = (await drive.list('inbox')).filter((f) => /\.(m4a|aac|mp3|wav|ogg|flac)$/i.test(f.name));
    for (const f of files) {
      if (!voiceItems.some((i) => i.driveId === f.id)) voiceItems.push({ key: f.id, name: f.name, source: 'drive', driveId: f.id, selected: true });
    }
    renderVoice();
    toast(`녹음 ${files.length}개를 찾았어요`);
  } catch (e) { fail(e); }
};
function addLocalAudio(files) {
  for (const f of files) if (f.type.startsWith('audio') || /\.(m4a|aac|mp3|wav|ogg|flac)$/i.test(f.name)) {
    voiceItems.push({ key: 'l' + Math.random(), name: f.name, source: 'local', file: f, selected: true });
  }
  renderVoice();
}
$('voiceLocal').onchange = (e) => addLocalAudio(e.target.files);
const drop = $('voiceDrop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addLocalAudio(e.dataTransfer.files); };

// 분리 모델 (작업자 스레드)
let worker = null, workerReady = null, modelOverride = null;
$('modelFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  modelOverride = await f.arrayBuffer();
  const c = await caches.open(MODEL_CACHE); await c.put(MODEL_URL, new Response(modelOverride.slice(0)));
  worker = null; workerReady = null;
  toast('모델 파일을 저장했어요');
};
async function loadModelBytes() {
  if (modelOverride) return modelOverride.slice(0);
  const c = await caches.open(MODEL_CACHE);
  const saved = (await c.match(MODEL_URL)) || (await c.match(MODEL_OLD_KEY));
  if (saved) return saved.arrayBuffer();
  for (const url of MODEL_SOURCES) {
    $('modelState').textContent = '분리 모델 내려받는 중… (약 67MB, 처음 한 번)';
    const net = await fetch(url).catch(() => null);
    if (!net || !net.ok) continue;
    const buf = await net.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hash !== MODEL_SHA256) continue;
    await c.put(MODEL_URL, new Response(buf.slice(0)));
    return buf;
  }
  throw new Error('분리 모델을 내려받지 못했어요. 인터넷 연결을 확인하거나, 설정 탭의 링크에서 받아 ‘모델 파일 고르기’로 넣어 주세요.');
}
function ensureWorker() {
  if (workerReady) return workerReady;
  workerReady = (async () => {
    const bytes = await loadModelBytes();
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    await new Promise((resolve, reject) => {
      worker.onmessage = (e) => {
        if (e.data.type === 'loaded') { $('modelState').textContent = `분리 모델 준비됨 · ${e.data.backend}`; resolve(); }
        else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      worker.postMessage({ type: 'load', model: bytes }, [bytes]);
    });
  })().catch((e) => { workerReady = null; throw e; });
  return workerReady;
}
function separate(left, right, onProgress) {
  return new Promise((resolve, reject) => {
    const id = Math.random();
    worker.onmessage = (e) => {
      const m = e.data; if (m.id !== id) return;
      if (m.type === 'progress') onProgress(m.p);
      else if (m.type === 'done') resolve([m.left, m.right]);
      else if (m.type === 'error') reject(new Error(m.message));
    };
    worker.postMessage({ type: 'separate', id, left, right }, [left.buffer, right.buffer]);
  });
}
async function decode(buf) {
  const ctx = new OfflineAudioContext(2, 1, SR);
  const ab = await ctx.decodeAudioData(buf);
  const l = new Float32Array(ab.getChannelData(0));
  const r = new Float32Array(ab.numberOfChannels > 1 ? ab.getChannelData(1) : ab.getChannelData(0));
  return [l, r];
}
function wavBlob(l, r) {
  const n = l.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, SR, true); v.setUint32(28, SR * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0, o = 44; i < n; i++, o += 4) {
    v.setInt16(o, Math.max(-1, Math.min(1, l[i])) * 32767, true);
    v.setInt16(o + 2, Math.max(-1, Math.min(1, r[i])) * 32767, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
const log = (m) => { $('voiceLog').textContent += m + '\n'; $('voiceLog').scrollTop = 1e9; };

$('voiceRun').onclick = async () => {
  const todo = voiceItems.filter((i) => i.selected && !i.stats && !i.vocalUrl);
  if (!todo.length) return toast('분리할 파일을 골라 주세요');
  $('voiceRun').disabled = true;
  try {
    if (todo.some((i) => i.source === 'drive')) await needDrive();   // 로그인 창은 클릭 직후에 띄워야 막히지 않아요
    await ensureWorker();
    for (let k = 0; k < todo.length; k++) {
      const it = todo[k];
      try {
        it.status = '불러오는 중'; renderVoice();
        const buf = it.source === 'drive' ? (await needDrive(), await drive.download(it.driveId)) : await it.file.arrayBuffer();
        const [l, r] = await decode(buf);
        log(`${it.name}: ${(l.length / SR).toFixed(0)}초 분리 시작`);
        it.status = '분리 중'; renderVoice();
        const t0 = performance.now();
        const [vl, vr] = await separate(l, r, (p) => ($('voiceBar').style.width = `${((k + p) / todo.length) * 100}%`));
        log(`${it.name}: 분리 ${((performance.now() - t0) / 1000).toFixed(0)}초`);
        const mono = new Float32Array(vl.length);
        for (let i = 0; i < mono.length; i++) mono[i] = (vl[i] + vr[i]) * 0.5;
        it.stats = analyzeProsody(mono, SR);
        it.vocalUrl = URL.createObjectURL(wavBlob(vl, vr));
        it.status = it.stats ? '학습 완료' : '보컬 분리 완료 (억양 학습엔 말소리가 부족)';
        log(`${it.name}: ${it.stats ? JSON.stringify(it.stats) : '말소리가 부족해서 건너뜀'}`);
      } catch (e) {
        it.status = '실패'; log(`${it.name}: 실패 – ${e.message}`);
      }
      renderVoice();
    }
    $('voiceBar').style.width = '100%';
  } catch (e) { fail(e); } finally { $('voiceRun').disabled = false; }
};

// ── 보이스 확인: 쇼츠 대사에 맞춘 추천 예문 5개 ──
const VOICE_SAMPLES = [
  { tag: '도입', text: '네온 아래, 오늘 밤 이 도시의 주인이 바뀐다.', pitch: 1.0, rate: 1.0 },
  { tag: '긴장', text: '숨 죽여. 저 모퉁이 너머에 셋이 기다리고 있어.', pitch: 0.95, rate: 0.9 },
  { tag: '흥분', text: '지금이야! 한 번에 셋을 쓸어버렸어!', pitch: 1.12, rate: 1.18 },
  { tag: '질문', text: '이게 정말 우연이라고 생각해?', pitch: 1.05, rate: 0.98 },
  { tag: '마무리', text: '기억해. 마지막에 서 있는 건 언제나 나야.', pitch: 0.97, rate: 0.92 },
];
/** 학습 결과 → 브라우저 음성 높이·빠르기 (폰 엔진과 같은 범위로 자름) */
function voiceParams(p) {
  const base = p.medianF0 >= 165 ? 210 : 120;              // 브라우저 기본 음성의 대략적인 높이
  const pitch = Math.min(1.4, Math.max(0.7, p.medianF0 / base));
  const rate = Math.min(1.35, Math.max(0.75, p.syllablesPerSec / 4.5));
  return { pitch, rate };
}
function koVoice() {
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => /^ko/i.test(v.lang) && /google|neural|online/i.test(v.name)) || vs.find((v) => /^ko/i.test(v.lang)) || null;
}
function openVoiceCheck(profile) {
  if (!('speechSynthesis' in window)) return toast('이 브라우저는 음성 재생을 지원하지 않아요');
  const { pitch, rate } = voiceParams(profile);
  const v = koVoice();
  $('vcInfo').textContent = `${profile.name || '새 보이스'} · 음높이 ${profile.medianF0}Hz · 억양 폭 ${profile.f0Range}반음 · ${profile.syllablesPerSec}음절/초` +
    (v ? ` · 기본 음성: ${v.name}` : ' · 한국어 음성을 못 찾아 기본 음성으로 읽어요');
  const list = $('vcList'); list.innerHTML = '';
  VOICE_SAMPLES.forEach((s) => {
    const li = document.createElement('li');
    const tag = document.createElement('b'); tag.className = 'tag'; tag.textContent = s.tag;
    const txt = document.createElement('span'); txt.textContent = s.text;
    const btn = document.createElement('button'); btn.textContent = '▶ 듣기';
    btn.onclick = () => {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(s.text);
      u.lang = 'ko-KR'; if (v) u.voice = v;
      // 억양 폭이 넓을수록 감정 차이를 더 크게
      const k = Math.min(1.6, Math.max(0.6, (profile.f0Range || 6) / 6));
      u.pitch = Math.min(2, Math.max(0.1, pitch * (1 + (s.pitch - 1) * k)));
      u.rate = Math.min(2, Math.max(0.5, rate * s.rate));
      list.querySelectorAll('li').forEach((x) => x.classList.remove('on')); li.classList.add('on');
      u.onend = () => li.classList.remove('on');
      speechSynthesis.speak(u);
    };
    li.append(tag, txt, btn); list.appendChild(li);
  });
  $('vcDlg').showModal();
}
function currentProfile() {
  const merged = mergeProfiles(voiceItems.map((i) => i.stats));
  return merged && { name: $('voiceName').value.trim() || '새 보이스', ...merged };
}
if ('speechSynthesis' in window) speechSynthesis.getVoices();   // 크롬은 음성 목록을 늦게 채워요
$('voiceCheck').onclick = () => { const p = currentProfile(); if (p) openVoiceCheck(p); };
$('vcStop').onclick = () => speechSynthesis.cancel();
$('vcClose').onclick = () => $('vcDlg').close();
$('vcDlg').addEventListener('close', () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); });

$('voicePublish').onclick = async () => {
  try {
    await needDrive();
    const merged = mergeProfiles(voiceItems.map((i) => i.stats));
    if (!merged) throw new Error('학습한 자료가 없어요');
    const profile = { name: $('voiceName').value.trim() || '웹 학습 보이스', ...merged, createdAt: new Date().toISOString() };
    await drive.put('outbox', 'voice_profile.json', new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' }));
    const m = await readManifest();
    m.voiceProfile = { file: 'voice_profile.json', updated: profile.createdAt };
    await writeManifest(m);
    if ($('voiceDelete').checked) {
      for (const it of voiceItems.filter((i) => i.source === 'drive' && i.stats)) { await drive.remove(it.driveId).catch(() => {}); it.source = 'deleted'; }
    }
    toast('폰으로 보냈어요. 폰이 다음 동기화 때 받아요 (수집 탭 → 지금 주고받기).');
    openVoiceCheck(profile);
  } catch (e) { fail(e); }
};

// ── 음색 만들기 (본인·동의한 녹음만) ──
let timbreBase = null; // { se, seconds, files }
const isFlo = (it) => /^voice_flo_/i.test(it.name);
async function decodeMono22(buf) {
  const ab = await new OfflineAudioContext(1, 1, TIMBRE_SR).decodeAudioData(buf);
  const out = new Float32Array(ab.length);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / ab.numberOfChannels; }
  return out;
}
function timbreFinal() {
  if (!timbreBase) return null;
  const name = $('timbreName').value.trim() || '내 보이스';
  return varySe(timbreBase.se, Number($('timbreVary').value) / 100, name);
}
function renderTimbre() {
  $('timbreVaryV').textContent = $('timbreVary').value + '%';
  $('timbreStrengthV').textContent = $('timbreStrength').value + '%';
  const fin = timbreFinal();
  $('timbreSummary').textContent = timbreBase
    ? `녹음 ${timbreBase.files.length}개 · 말소리 ${Math.round(timbreBase.seconds)}초에서 뽑았어요.${timbreBase.medianF0 ? ` 목소리 높이 ${Math.round(timbreBase.medianF0)}Hz.` : ''} 변형 후 원래 음색과 닮은 정도 ${(similarity(timbreBase.se, fin) * 100).toFixed(1)}%`
    : '아직 뽑은 음색이 없어요.';
  $('timbrePublish').disabled = !timbreBase || !$('timbreConsent').checked;
}
['timbreVary', 'timbreStrength', 'timbreName'].forEach((id) => ($(id).oninput = renderTimbre));
$('timbreConsent').onchange = renderTimbre;
$('timbreMake').onclick = async () => {
  if (!$('timbreConsent').checked) return toast('본인 또는 동의받은 목소리인지 먼저 확인해 주세요');
  const picked = voiceItems.filter((i) => i.selected && i.source !== 'deleted');
  const use = picked.filter((i) => !isFlo(i));
  if (!use.length) return toast(picked.length ? 'FLO 녹음은 음색에 쓸 수 없어요. 본인·동의한 녹음을 골라 주세요' : '1번 목록에서 녹음을 골라 주세요');
  $('timbreMake').disabled = true;
  try {
    if (use.some((i) => i.source === 'drive' && !i.vocalUrl)) await needDrive();
    const list = [], files = [], f0s = []; let seconds = 0;
    for (const it of use) {
      $('timbreState').textContent = `${it.name} 음색 뽑는 중…`;
      const buf = it.vocalUrl ? await (await fetch(it.vocalUrl)).arrayBuffer()
        : it.source === 'drive' ? await drive.download(it.driveId) : await it.file.arrayBuffer();
      const mono = await decodeMono22(buf);
      const r = await embedVoice(mono);
      if (!r) { log(`${it.name}: 말소리가 없어서 음색에서 뺐어요`); continue; }
      list.push(r.se); files.push(it.name); seconds += r.seconds;
      // 음색 모델은 음높이를 안 바꿔요 → 원래 목소리 높이를 같이 보내 폰이 TTS 높이를 맞추게
      const st = analyzeProsody(mono, TIMBRE_SR);
      if (st) f0s.push(st.medianF0);
    }
    if (!list.length) throw new Error('음색을 뽑을 말소리가 없어요');
    f0s.sort((a, b) => a - b);
    timbreBase = { se: averageSe(list), seconds, files, medianF0: f0s.length ? f0s[f0s.length >> 1] : null };
    $('timbreState').textContent = '음색 모델 준비됨';
    if (picked.length > use.length) toast('FLO 녹음은 빼고 뽑았어요');
    if (seconds < 10) toast('말소리가 10초보다 짧아요. 20~60초면 더 정확해요');
    renderTimbre();
  } catch (e) { $('timbreState').textContent = '음색 뽑기 실패'; fail(e); } finally { $('timbreMake').disabled = false; }
};
$('timbrePublish').onclick = async () => {
  try {
    if (!timbreBase || !$('timbreConsent').checked) throw new Error('동의 확인과 음색 뽑기를 먼저 해 주세요');
    await needDrive();
    const name = $('timbreName').value.trim() || '내 보이스';
    const json = {
      name, se: Array.from(timbreFinal(), (x) => Math.round(x * 1e6) / 1e6),
      strength: Number($('timbreStrength').value) / 100, variation: Number($('timbreVary').value) / 100,
      consent: true, sources: timbreBase.files.length, ...(timbreBase.medianF0 ? { medianF0: Math.round(timbreBase.medianF0 * 10) / 10 } : {}), seconds: Math.round(timbreBase.seconds),
      model: 'openvoice-v2-int8', createdAt: new Date().toISOString(),
    };
    await drive.put('outbox', 'timbre.json', new Blob([JSON.stringify(json)], { type: 'application/json' }));
    const m = await readManifest();
    m.timbre = { file: 'timbre.json', updated: json.createdAt };
    await writeManifest(m);
    toast('음색을 폰으로 보냈어요. 폰 ‘수집’ 탭 → 지금 주고받기 후 ‘보이스 확인’에서 들어 보세요.');
  } catch (e) { fail(e); }
};

// ═════════ 실사 캐릭터 ═════════
const frames = []; // {key, name, url, mime, b64?, driveId?, selected}
const cands = [];  // {mime, b64, selected}
let chosen = null; // {mime,b64}
const angles = {}; // stem → {mime,b64}
const ANGLE_PROMPTS = {
  char_side: 'strict side profile view (facing left), full body',
  char_34: 'three-quarter view, full body',
  char_rear: 'rear view from behind, full body, face not visible',
};
const BG_PROMPTS = {
  bg_alley: 'a rain-soaked neon alley at night',
  bg_console: 'a dark hacker command console room with holographic screens',
  bg_arena: 'a dystopian underground combat arena with spotlights',
};
const LABELS = { char_front: '정면', char_side: '측면', char_34: '3/4', char_rear: '뒷모습', bg_alley: '골목', bg_console: '콘솔', bg_arena: '아레나' };

const toB64 = (buf) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const dataUrl = (img) => `data:${img.mime};base64,${img.b64}`;
const imgBlob = (img) => new Blob([Uint8Array.from(atob(img.b64), (c) => c.charCodeAt(0))], { type: img.mime });
const extOf = (mime) => (mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png');

function tile(src, caption, selected, onClick, extra = '') {
  const d = document.createElement('div');
  d.className = 'tile' + (selected ? ' sel' : '');
  d.innerHTML = `<img src="${src}"><div class="cap"><span>${caption}</span>${extra}</div>`;
  d.onclick = onClick;
  return d;
}
function renderFrames() {
  $('frameGrid').innerHTML = '';
  frames.forEach((f) => $('frameGrid').appendChild(tile(f.url, f.name.replace(/^frame_/, ''), f.selected, () => { f.selected = !f.selected; renderFrames(); })));
}
function renderCands() {
  $('candGrid').innerHTML = '';
  cands.forEach((c, i) => {
    if (c.busy) { const d = document.createElement('div'); d.className = 'tile busy'; d.textContent = c.busy; $('candGrid').appendChild(d); return; }
    $('candGrid').appendChild(tile(dataUrl(c), `후보 ${i + 1}`, c === chosen, () => { chosen = c; angles.char_front = c; renderCands(); renderAngles(); }));
  });
  $('angleGenerate').disabled = !chosen;
}
function renderAngles() {
  $('angleGrid').innerHTML = '';
  for (const stem of ['char_front', 'char_side', 'char_34', 'char_rear', 'bg_alley', 'bg_console', 'bg_arena']) {
    const a = angles[stem]; if (!a) continue;
    if (a.busy) { const d = document.createElement('div'); d.className = 'tile busy'; d.textContent = `${LABELS[stem]} · ${a.busy}`; $('angleGrid').appendChild(d); continue; }
    const t = tile(dataUrl(a), LABELS[stem], false, () => {}, stem === 'char_front' ? '' : '<button>다시</button>');
    const btn = t.querySelector('button');
    if (btn) btn.onclick = (e) => { e.stopPropagation(); stem.startsWith('bg_') ? makeBg(stem) : makeAngle(stem); };
    $('angleGrid').appendChild(t);
  }
  $('charPublish').disabled = !(angles.char_front && !angles.char_front.busy);
}

$('frameRefresh').onclick = async () => {
  try {
    await needDrive();
    const files = (await drive.list('inbox')).filter((f) => /\.(jpe?g|png|webp)$/i.test(f.name));
    for (const f of files) {
      if (frames.some((x) => x.driveId === f.id)) continue;
      const buf = await drive.download(f.id);
      const mime = /png$/i.test(f.name) ? 'image/png' : 'image/jpeg';
      frames.push({ key: f.id, name: f.name, driveId: f.id, mime, b64: toB64(buf), url: URL.createObjectURL(new Blob([buf], { type: mime })), selected: false });
    }
    renderFrames();
    toast(`프레임 ${files.length}장을 찾았어요`);
  } catch (e) { fail(e); }
};
$('frameLocal').onchange = async (e) => {
  for (const f of e.target.files) {
    const buf = await f.arrayBuffer();
    frames.push({ key: 'l' + Math.random(), name: f.name, mime: f.type || 'image/jpeg', b64: toB64(buf), url: URL.createObjectURL(f), selected: true });
  }
  renderFrames();
};

function needKey() { if (!settings.geminiKey) throw new Error('설정 탭에 Gemini API 키를 넣어 주세요'); }
function basePrompt() {
  const code = $('cCodename').value.trim() || 'NOVA-7';
  const champ = $('cChampion').value.trim();
  const org = $('wOrg').value.trim();
  return [
    `Photorealistic cinematic film still of an ORIGINAL cyberpunk character named "${code}"${org ? ` from the organization "${org}"` : ''}.`,
    champ ? `Loosely inspired only by the silhouette, color palette and weapon type of the video-game character ${champ} shown in the reference screenshots, but clearly a new original design, not a replica.`
          : 'Loosely inspired only by the silhouette, color palette and weapon type of the character in the center of the reference game screenshots, but clearly a new original design, not a replica.',
    $('cLook').value.trim() ? `Appearance notes: ${$('cLook').value.trim()}.` : '',
    `Mood: ${$('cMood').value.trim()}. Real human actor in practical costume, natural skin texture, 35mm lens, shallow depth of field.`,
    'No text, no logos, no watermarks, no game UI, no health bars.',
  ].filter(Boolean).join(' ');
}

$('charGenerate').onclick = async () => {
  try {
    needKey();
    const refs = frames.filter((f) => f.selected).slice(0, 3);
    if (!refs.length) throw new Error('참고 프레임을 1장 이상 골라 주세요');
    cands.length = 0; chosen = null;
    for (let i = 0; i < 4; i++) cands.push({ busy: '만드는 중…' });
    renderCands();
    const prompt = basePrompt() + ' Full body front view, standing, facing the camera, dark studio background with neon rim light. Vertical 9:16.';
    await Promise.all(cands.map(async (c, i) => {
      try {
        const img = await generateImage({ apiKey: settings.geminiKey, model: settings.imageModel, prompt: prompt + ` Variation ${i + 1}.`, images: refs.map((f) => ({ mime: f.mime, b64: f.b64 })) });
        Object.assign(c, img); delete c.busy;
      } catch (e) { c.busy = '실패: ' + e.message.slice(0, 80); }
      renderCands();
    }));
  } catch (e) { fail(e); }
};

$('charEdit').onclick = async () => {
  try {
    needKey();
    if (!chosen) throw new Error('고칠 후보를 먼저 눌러 주세요');
    const text = $('editText').value.trim(); if (!text) throw new Error('고칠 점을 적어 주세요');
    const base = chosen; const slot = { busy: '수정 중…' }; cands.push(slot); renderCands();
    try {
      const img = await generateImage({ apiKey: settings.geminiKey, model: settings.imageModel, images: [base],
        prompt: `Edit this photorealistic character image: ${text}. Keep the same person, identity, pose, framing and overall style otherwise. No text or logos. Vertical 9:16.` });
      Object.assign(slot, img); delete slot.busy; chosen = slot; angles.char_front = slot;
    } catch (e) { slot.busy = '실패: ' + e.message.slice(0, 80); }
    renderCands(); renderAngles();
  } catch (e) { fail(e); }
};

async function makeAngle(stem) {
  needKey();
  const front = angles.char_front; if (!front) throw new Error('정면 캐릭터를 먼저 골라 주세요');
  angles[stem] = { busy: '만드는 중…' }; renderAngles();
  try {
    angles[stem] = await generateImage({ apiKey: settings.geminiKey, model: settings.imageModel, images: [front],
      prompt: `The exact same character as in the reference image (same face, hair, costume, colors and props), photorealistic, ${ANGLE_PROMPTS[stem]}, same lighting and dark neon studio background. No text or logos. Vertical 9:16.` });
  } catch (e) { angles[stem] = { busy: '실패: ' + e.message.slice(0, 80) }; }
  renderAngles();
}
async function makeBg(stem) {
  needKey();
  angles[stem] = { busy: '만드는 중…' }; renderAngles();
  const city = $('wCity').value;
  try {
    angles[stem] = await generateImage({ apiKey: settings.geminiKey, model: settings.imageModel,
      prompt: `Photorealistic cinematic background plate, no people, ${BG_PROMPTS[stem]}, in a cyberpunk city (${city}). Moody neon lighting, rain, volumetric haze, 35mm film still. No text or logos. Vertical 9:16.` });
  } catch (e) { angles[stem] = { busy: '실패: ' + e.message.slice(0, 80) }; }
  renderAngles();
}
$('angleGenerate').onclick = () => Promise.all(Object.keys(ANGLE_PROMPTS).map(makeAngle)).catch(fail);
$('bgGenerate').onclick = () => Promise.all(Object.keys(BG_PROMPTS).map(makeBg)).catch(fail);

function worldFromForm() {
  return {
    presetId: $('wPreset').value.trim() || 'web_custom',
    characterCodename: $('cCodename').value.trim() || 'NOVA-7',
    organization: $('wOrg').value.trim(),
    cityKeywords: $('wCity').value.split(',').map((s) => s.trim()).filter(Boolean),
    personality: $('wPersona').value.trim(),
    synopsis: $('wSynopsis').value.trim(),
    hashtags: $('wTags').value.split(/\s+/).map((s) => s.trim()).filter(Boolean),
  };
}

$('charPublish').onclick = async () => {
  try {
    await needDrive();
    const id = 'c' + Date.now().toString(36);
    const images = {};
    const ready = Object.entries(angles).filter(([, a]) => a && !a.busy && a.b64);
    for (const [stem, a] of ready) {
      const name = `${id}_${stem}.${extOf(a.mime)}`;
      await drive.put('outbox', name, imgBlob(a), { kind: 'character', character: id });
      images[stem] = name;
    }
    const m = await readManifest();
    const old = m.character?.id;
    m.character = { id, updated: new Date().toISOString(), world: worldFromForm(), images };
    await writeManifest(m);
    // 옛 캐릭터 이미지는 정리 (드라이브 용량 아끼기)
    if (old && old !== id) for (const f of await drive.list('outbox')) if (f.name.startsWith(old + '_')) await drive.remove(f.id).catch(() => {});
    if ($('frameDelete').checked) for (const f of frames.filter((x) => x.selected && x.driveId)) await drive.remove(f.driveId).catch(() => {});
    toast(`캐릭터 ${ready.length}장 + 세계관을 보냈어요. 폰이 다음 동기화 때 받아요.`);
  } catch (e) { fail(e); }
};

// ═════════ 세계관 초안 ═════════
const worldKey = 'allfiction.world';
const savedWorld = JSON.parse(localStorage.getItem(worldKey) || 'null');
const worldFields = ['wPreset', 'wOrg', 'wCity', 'wPersona', 'wSynopsis', 'wTags', 'cCodename', 'cChampion', 'cLook', 'cMood'];
if (savedWorld) worldFields.forEach((k) => savedWorld[k] != null && ($(k).value = savedWorld[k]));
worldFields.forEach((k) => $(k).addEventListener('change', () => { localStorage.setItem(worldKey, JSON.stringify(Object.fromEntries(worldFields.map((x) => [x, $(x).value])))); touchSync(); }));

$('worldDraft').onclick = async () => {
  try {
    needKey();
    const w = await generateJson({ apiKey: settings.geminiKey, model: settings.textModel, prompt:
      `한국어로 유튜브 쇼츠용 사이버펑크 SF 세계관 초안을 만들어 주세요. 주인공 코드네임: ${$('cCodename').value || 'NOVA-7'}. 외형: ${$('cLook').value}.
기존 게임 IP(챔피언 이름, 지역명, 로고)는 쓰지 말고 오리지널로. JSON 키: organization(문자열), cityKeywords(3개 배열), personality(한 문장), synopsis(한 문장), hashtags(5개, # 포함, #ALLFiction 포함).` });
    if (w.organization) $('wOrg').value = w.organization;
    if (Array.isArray(w.cityKeywords)) $('wCity').value = w.cityKeywords.join(', ');
    if (w.personality) $('wPersona').value = w.personality;
    if (w.synopsis) $('wSynopsis').value = w.synopsis;
    if (Array.isArray(w.hashtags)) $('wTags').value = w.hashtags.join(' ');
    $('wOrg').dispatchEvent(new Event('change'));
    toast('초안을 채웠어요. 고쳐서 쓰세요.');
  } catch (e) { fail(e); }
};

renderVoice();

// ───────── 홈 ─────────
const STATE_LABELS = { CAPTURED: '캡처됨', PENDING: '렌더 대기', IN_PROGRESS: '렌더 중', RENDERED: '업로드 대기', UPLOADED: '업로드됨', RETRY_QUEUE: '재시도 대기', FAILED: '실패', DISCARDED: '버림', TEST_DONE: '테스트 완료' };
const ago = (ms) => {
  if (!ms) return '-';
  const m = Math.round((Date.now() - ms) / 60000);
  const rel = m < 1 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.round(m / 60)}시간 전` : `${Math.round(m / 1440)}일 전`;
  return `${rel} (${new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})`;
};
const setFlag = (id, ok, yes, no) => { const e = $(id); e.textContent = ok ? yes : no; e.className = ok ? 'ok' : 'no'; };
let homeBusy = false;
async function renderHome() {
  $('webVer').textContent = 'v' + WEB_VERSION;
  $('hWeb').textContent = 'v' + WEB_VERSION;
  setFlag('hClient', !!settings.clientId, '입력됨', '없음');
  setFlag('hGemini', !!settings.geminiKey, '입력됨', '없음');
  setFlag('hDrive', drive.signedIn, '연결됨', '연결 안 됨');
  if (!drive.signedIn || homeBusy) return;
  homeBusy = true;
  try {
    const [inbox, outbox, recipes, status] = await Promise.all([
      drive.list('inbox'), drive.list('outbox'), drive.list('recipes'), drive.list('status'),
    ]);
    $('hInVoice').textContent = inbox.filter((f) => /\.(m4a|aac|mp3|wav|ogg)$/i.test(f.name)).length + '개';
    $('hInFrames').textContent = inbox.filter((f) => /\.(jpe?g|png|webp)$/i.test(f.name)).length + '장';
    $('hRecipes').textContent = recipes.filter((f) => f.name.endsWith('.json')).length + '개';

    const mf = outbox.find((f) => f.name === 'manifest.json');
    const m = mf ? JSON.parse(await drive.downloadText(mf.id)) : {};
    $('hChar').textContent = m.character?.id ? `${m.character.world?.characterCodename || m.character.id}` : '아직 안 보냄';
    $('hVoice').textContent = m.voiceProfile?.updated ? `보냄 · ${ago(Date.parse(m.voiceProfile.updated))}` : '아직 안 보냄';
    const front = m.character?.images?.char_front && outbox.find((f) => f.name === m.character.images.char_front);
    const img = $('hCharImg');
    if (front) {
      const buf = await drive.download(front.id);
      if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      img.src = URL.createObjectURL(new Blob([buf])); img.hidden = false;
    } else img.hidden = true;

    const sf = status.find((f) => f.name === 'phone_status.json');
    if (sf) {
      const p = JSON.parse(await drive.downloadText(sf.id));
      $('hPhoneVer').textContent = p.appVersion ? 'v' + p.appVersion : '-';
      $('hDevice').textContent = p.device || '-';
      $('hSync').textContent = ago(p.updatedAt);
      $('hQuality').textContent = (p.quality || '-') + (p.testRenderMode ? ' · 테스트 모드 켜짐' : '');
      $('hPhoneChar').textContent = [p.world, p.voiceProfile].filter(Boolean).join(' · ') || '-';
      const counts = Object.entries(p.counts || {}).filter(([, n]) => n > 0);
      $('hCounts').className = 'chips';
      $('hCounts').innerHTML = counts.length
        ? counts.map(([k, n]) => `<span class="chip">${STATE_LABELS[k] || k} ${n}</span>`).join('')
        : '<span class="muted">클립 없음</span>';
      const ul = $('hRecent'); ul.innerHTML = '';
      for (const r of p.recentUploads || []) {
        const li = document.createElement('li');
        const a = document.createElement(r.youtubeVideoId ? 'a' : 'span');
        a.textContent = r.title || '(제목 없음)';
        if (r.youtubeVideoId) { a.href = `https://youtube.com/shorts/${encodeURIComponent(r.youtubeVideoId)}`; a.target = '_blank'; a.rel = 'noopener'; }
        const t = document.createElement('span'); t.className = 'muted'; t.textContent = ' · ' + ago(r.uploadedAt);
        li.append(a, t); ul.append(li);
      }
      if (!ul.children.length) ul.innerHTML = '<li class="muted">아직 없어요</li>';
    } else {
      $('hCounts').textContent = '폰이 아직 상태를 보내지 않았어요. 폰 앱 0.5.0 이상에서 ‘지금 주고받기’를 누르면 생겨요.';
    }
  } catch (e) { fail(e); } finally { homeBusy = false; }
}
$('homeRefresh').onclick = async () => { try { await needDrive(); renderHome(); } catch (e) { fail(e); } };

// ───────── 다른 기기와 설정 동기화 (암호화해서 내 드라이브에) ─────────
const localSyncAt = () => Number(localStorage.getItem(SYNC_AT) || 0);
const syncPayload = () => ({ clientId: settings.clientId, geminiKey: settings.geminiKey, imageModel: settings.imageModel, textModel: settings.textModel, world: JSON.parse(localStorage.getItem(worldKey) || 'null') });
const setSync = (t, ok = true) => { $('syncState').textContent = t; $('syncState').className = ok ? 'ok' : 'no'; };
let pushTimer = null;
let applying = false;
function touchSync() {
  if (applying) return;
  localStorage.setItem(SYNC_AT, String(Date.now()));
  if (!drive.signedIn) { setSync('드라이브 연결하면 올라가요', false); return; }
  clearTimeout(pushTimer); pushTimer = setTimeout(() => syncNow().catch(fail), 1200);
}
addEventListener('af-lock-changed', touchSync);
async function applyPayload(p) {
  Object.assign(settings, { clientId: p.clientId || settings.clientId, imageModel: p.imageModel || settings.imageModel, textModel: p.textModel || settings.textModel, geminiKey: p.geminiKey ?? settings.geminiKey });
  $('sClientId').value = settings.clientId; $('sGeminiKey').value = settings.geminiKey;
  $('sImageModel').value = settings.imageModel; $('sTextModel').value = settings.textModel;
  const { geminiKey, ...plain } = settings;
  localStorage.setItem('allfiction.settings', JSON.stringify(plain));
  await saveSecrets({ geminiKey });
  if (p.world) {
    localStorage.setItem(worldKey, JSON.stringify(p.world));
    worldFields.forEach((k) => p.world[k] != null && ($(k).value = p.world[k]));
    applying = true;
    try { $('wOrg').dispatchEvent(new Event('change')); } finally { applying = false; }
  }
}
let syncing = false;
async function syncNow(force = false) {
  if (!drive.signedIn || syncing) return;
  syncing = true;
  try {
    const remote = await readSyncFile();
    if (remote && !force) {
      const newer = (remote.updatedAt || 0) > localSyncAt();
      const p = await openSync(remote, newer);
      if (p === null) {
        setSync('드라이브에 다른 비밀번호로 만든 설정이 있어 동기화를 멈췄어요', false);
        return;
      }
      if (newer) {
        await applyPayload(p);
        localStorage.setItem(SYNC_AT, String(remote.updatedAt));
        setSync('다른 기기 설정을 받았어요');
        toast('다른 기기에서 바꾼 설정을 받았어요');
        renderHome();
        return;
      }
      if (remote.updatedAt === localSyncAt()) { setSync('최신이에요'); return; }
    }
    if (!localSyncAt()) localStorage.setItem(SYNC_AT, String(Date.now()));
    await pushSync(syncPayload(), localSyncAt());
    setSync('드라이브에 올렸어요');
  } finally { syncing = false; }
}
// 잠금 화면에서 '가져오기'로 이미 로그인했으면 그대로 연결된 상태로 시작
if (drive.signedIn) driveConnected();
else renderHome();
// 전에 드라이브를 연결했던 기기면, 화면을 처음 누를 때 자동으로 다시 연결 (Google 토큰은 1시간짜리라 열 때마다 필요)
if (!drive.signedIn && localStorage.getItem('allfiction.driveWas') && settings.clientId) {
  const auto = (e) => {
    if (drive.signedIn || e.target.closest?.('#driveState, #driveConnect')) return;
    removeEventListener('click', auto, true);
    needDrive().catch(() => {});
  };
  addEventListener('click', auto, true);
}

// ───────── 폰 안내 · 설치(PWA) ─────────
const isPhone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || matchMedia('(max-width: 720px)').matches;
if (isPhone) $('mobileWarn').hidden = false;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
// 주소 끝 #voice 처럼 탭을 바로 열기
if (location.hash.length > 1) goTab(location.hash.slice(1));
