// ALL Fiction 웹앱 – 음색 만들기 (OpenVoice V2 참조 인코더, MIT, ONNX int8 ≈ 0.8MB)
// 본인·동의한 사람의 녹음에서 음색 값(256개 숫자)을 뽑아 폰으로 보냅니다. 폰이 대사 TTS 를 이 음색으로 바꿔요.
// 계산 방식은 폰(voice/Timbre.kt)·원본(openvoice spectrogram_torch, center=False)과 같아요.
import * as ort from '../vendor/ort/ort.webgpu.bundle.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;

export const TIMBRE_SR = 22050;
const N_FFT = 1024, HOP = 256, BINS = N_FFT / 2 + 1, SE_DIM = 256;
const REF_URL = 'https://huggingface.co/moonbox-dev/OpenVoiceV2-ONNX/resolve/1be2e319a10a88ff2d268eb1ec2977740df729f2/int8/ref_encoder.onnx';
const REF_SHA256 = '2e8b8b34c880b6f5759b31e7a8ee4ac0a5eeeca2362ec5d1270c10793703ad02';
const CACHE = 'allfiction-models-v1';

let session = null;

async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadSession() {
  if (session) return session;
  const c = await caches.open(CACHE);
  let res = await c.match(REF_URL);
  if (!res) {
    const net = await fetch(REF_URL).catch(() => null);
    if (!net || !net.ok) throw new Error('음색 모델(0.8MB)을 내려받지 못했어요. 인터넷 연결을 확인해 주세요.');
    await c.put(REF_URL, net.clone());
    res = net;
  }
  const buf = await res.arrayBuffer();
  if ((await sha256(buf)) !== REF_SHA256) { await c.delete(REF_URL); throw new Error('음색 모델 파일 검증 실패. 다시 시도해 주세요.'); }
  ort.env.wasm.numThreads = 1;
  session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
  return session;
}

/** 아무 샘플레이트의 모노 → 22.05kHz (브라우저 리샘플러) */
export async function toTimbreRate(mono, rate) {
  if (rate === TIMBRE_SR) return mono;
  const len = Math.ceil((mono.length * TIMBRE_SR) / rate);
  const ctx = new OfflineAudioContext(1, len, TIMBRE_SR);
  const b = ctx.createBuffer(1, mono.length, rate);
  b.copyToChannel(mono, 0);
  const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** 반사 패딩 384 + 주기 Hann 1024 + hop 256, sqrt(re²+im²+1e-6) → [T][513] (참조 인코더 입력 순서) */
export function spectrogramTB(wav) {
  const pad = (N_FFT - HOP) / 2;
  const x0 = wav.length < N_FFT ? Float32Array.from({ length: N_FFT }, (_, i) => wav[i] || 0) : wav;
  const n = x0.length;
  const x = new Float32Array(n + 2 * pad);
  for (let i = 0; i < x.length; i++) {
    const j = i - pad;
    x[i] = j < 0 ? x0[-j] : j >= n ? x0[2 * n - 2 - j] : x0[j];
  }
  const frames = 1 + Math.floor((x.length - N_FFT) / HOP);
  const win = new Float32Array(N_FFT);
  for (let k = 0; k < N_FFT; k++) win[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / N_FFT);
  const out = new Float32Array(frames * BINS);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    for (let k = 0; k < N_FFT; k++) { re[k] = x[off + k] * win[k]; im[k] = 0; }
    fft(re, im);
    for (let b = 0; b < BINS; b++) out[f * BINS + b] = Math.sqrt(re[b] * re[b] + im[b] * im[b] + 1e-6);
  }
  return { data: out, frames };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/**
 * 22.05kHz 모노에서 음색 값 뽑기. 10초 조각으로 나눠 말소리가 있는 조각만 쓰고 평균해요 (원본 get_se 와 같은 방식).
 * @returns {{se: Float32Array, seconds: number} | null}
 */
export async function embedVoice(wav22) {
  const s = await loadSession();
  const seg = TIMBRE_SR * 10, sum = new Float64Array(SE_DIM);
  let count = 0, seconds = 0;
  for (let start = 0; start + TIMBRE_SR * 2 <= wav22.length; start += seg) {
    const part = wav22.subarray(start, Math.min(wav22.length, start + seg));
    let e = 0; for (let i = 0; i < part.length; i++) e += part[i] * part[i];
    if (Math.sqrt(e / part.length) < 0.01) continue;            // 거의 무음인 조각은 건너뜀
    const { data, frames } = spectrogramTB(part);
    const out = await s.run({ spec: new ort.Tensor('float32', data, [1, frames, BINS]) });
    const v = out[s.outputNames[0]].data;
    for (let i = 0; i < SE_DIM; i++) sum[i] += v[i];
    count++; seconds += part.length / TIMBRE_SR;
  }
  if (!count) return null;
  return { se: Float32Array.from(sum, (x) => x / count), seconds };
}

/** 여러 음색의 평균 (같은 사람의 여러 녹음, 또는 동의한 여러 사람을 섞어 새 음색) */
export function averageSe(list) {
  const out = new Float32Array(SE_DIM);
  for (const se of list) for (let i = 0; i < SE_DIM; i++) out[i] += se[i] / list.length;
  return out;
}

/** 살짝 변형: 이름으로 정해지는 무작위 방향으로 amount(0~0.3) 만큼 비틀기 → 같은 이름이면 같은 결과 */
export function varySe(se, amount, seedText) {
  if (!amount) return Float32Array.from(se);
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rand = () => { h ^= h << 13; h >>>= 0; h ^= h >> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
  const g = new Float32Array(SE_DIM);
  let gn = 0, sn = 0;
  for (let i = 0; i < SE_DIM; i++) {
    const u = Math.max(1e-9, rand()), v = rand();
    g[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    gn += g[i] * g[i]; sn += se[i] * se[i];
  }
  const k = (amount * Math.sqrt(sn)) / Math.sqrt(gn);
  return Float32Array.from(se, (x, i) => x + g[i] * k);
}

/** 두 음색이 얼마나 비슷한지 (코사인, 1 = 같음) */
export function similarity(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < SE_DIM; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return ab / Math.sqrt(aa * bb);
}
