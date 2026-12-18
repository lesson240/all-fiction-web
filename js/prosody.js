// 억양 분석 – 폰 앱(ProsodyAnalyzer)과 같은 지표를 계산합니다.
// medianF0(Hz), f0Range(반음, 10~90 퍼센타일 폭), syllablesPerSec(말하는 구간 기준).
// 음색은 다루지 않습니다: 억양·속도만 배워서 새 목소리를 만듭니다.

const RATE = 8000;          // 피치용 (계산량 절약)
const FRAME = 320;          // 40ms
const HOP = 80;             // 10ms
const MIN_LAG = Math.floor(RATE / 400), MAX_LAG = Math.ceil(RATE / 70);
const MAX_ACTIVE_SEC = 120; // 말소리 최대 2분만 분석

function resample(x, from, to) {
  const n = Math.floor(x.length * to / from), out = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * r, j = Math.floor(p), f = p - j;
    out[i] = (x[j] ?? 0) * (1 - f) + (x[j + 1] ?? 0) * f;
  }
  return out;
}

/** mono: Float32Array, sr: 샘플레이트 → 통계 또는 null (말소리가 너무 적으면) */
export function analyzeProsody(mono, sr) {
  const x = resample(mono, sr, RATE);
  const nFrames = Math.floor((x.length - FRAME - MAX_LAG) / HOP);
  if (nFrames < 100) return null;
  const rms = new Float32Array(nFrames);
  for (let t = 0; t < nFrames; t++) {
    let e = 0; const o = t * HOP;
    for (let k = 0; k < FRAME; k++) e += x[o + k] * x[o + k];
    rms[t] = Math.sqrt(e / FRAME);
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)];
  const thr = Math.max(0.005, p90 * 0.25);   // 분리된 목소리는 음량이 제각각이라 상대 기준
  const f0s = []; let active = 0;
  for (let t = 0; t < nFrames && active < MAX_ACTIVE_SEC * 100; t++) {
    if (rms[t] < thr) continue;
    active++;
    const o = t * HOP; let best = 0, bestLag = -1;
    for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
      let acc = 0, n1 = 0, n2 = 0;
      for (let k = 0; k < FRAME; k++) { const a = x[o + k], b = x[o + k + lag]; acc += a * b; n1 += a * a; n2 += b * b; }
      const r = acc / (Math.sqrt(n1 * n2) + 1e-9);
      if (r > best) { best = r; bestLag = lag; }
    }
    if (best > 0.55 && bestLag > 0) f0s.push(RATE / bestLag);
  }
  if (f0s.length < 50) return null;
  f0s.sort((a, b) => a - b);
  const med = f0s[Math.floor(f0s.length / 2)], q10 = f0s[Math.floor(f0s.length / 10)], q90 = f0s[Math.floor(f0s.length * 9 / 10)];
  // 음절 근사: 부드럽게 한 에너지 봉우리 / 말하는 시간
  const sm = new Float32Array(nFrames);
  for (let k = 0; k < nFrames; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - 4); j <= Math.min(nFrames - 1, k + 4); j++) { s += rms[j]; c++; } sm[k] = s / c; }
  let peaks = 0;
  for (let k = 1; k < nFrames - 1; k++) if (sm[k] > thr && sm[k] >= sm[k - 1] && sm[k] > sm[k + 1]) peaks++;
  let activeAll = 0; for (let k = 0; k < nFrames; k++) if (rms[k] >= thr) activeAll++;
  const speechSec = Math.max(1, activeAll * HOP / RATE);
  return {
    medianF0: +med.toFixed(1),
    f0Range: +(12 * Math.log2(q90 / q10)).toFixed(2),
    syllablesPerSec: +(peaks / speechSec).toFixed(2),
    speechSec: +speechSec.toFixed(1),
    voicedFrames: f0s.length,
  };
}

/** 여러 소스 통계를 말소리 길이로 가중 평균 */
export function mergeProfiles(list) {
  const ok = list.filter(Boolean);
  if (!ok.length) return null;
  const w = ok.reduce((s, p) => s + p.speechSec, 0);
  const avg = (k) => ok.reduce((s, p) => s + p[k] * p.speechSec, 0) / w;
  return {
    medianF0: +avg('medianF0').toFixed(1),
    f0Range: +avg('f0Range').toFixed(2),
    syllablesPerSec: +avg('syllablesPerSec').toFixed(2),
    speechSec: +w.toFixed(1),
    sources: ok.length,
  };
}
