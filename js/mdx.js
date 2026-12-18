// ALL Fiction 웹앱 – 목소리 분리 (UVR MDX-Net Kim_Vocal_2, ONNX) 신호 처리 부분.
// 브라우저(onnxruntime-web)와 node(검증용) 모두에서 쓰도록 DOM 을 쓰지 않습니다.

export const MDX = {
  SR: 44100, NFFT: 7680, HOP: 1024, DIM_T: 256, DIM_F: 3072, COMPENSATE: 1.009,
};
MDX.CHUNK = MDX.HOP * (MDX.DIM_T - 1);   // 261120 샘플 ≈ 5.9초
MDX.TRIM = MDX.NFFT / 2;
MDX.GEN = MDX.CHUNK - 2 * MDX.TRIM;

// ───────── 혼합 기수(2·3·5) FFT ─────────
export class FFT {
  constructor(n) {
    this.n = n;
    this.factors = [];
    let m = n;
    for (const p of [4, 2, 3, 5]) { while (m % p === 0) { this.factors.push(p); m /= p; } }
    if (m !== 1) throw new Error('FFT 크기는 2·3·5 의 곱이어야 해요: ' + n);
    this.cos = new Float64Array(n); this.sin = new Float64Array(n);
    for (let k = 0; k < n; k++) { const a = -2 * Math.PI * k / n; this.cos[k] = Math.cos(a); this.sin[k] = Math.sin(a); }
    this.yr = new Float64Array(5); this.yi = new Float64Array(5);
  }
  /** 정방향 복소 FFT: (inRe, inIm) → (outRe, outIm) */
  forward(inRe, inIm, outRe, outIm) { this._rec(inRe, inIm, 0, 1, this.n, outRe, outIm, 0, 0); }
  /** 역방향 (1/n 포함) */
  inverse(inRe, inIm, outRe, outIm) {
    const n = this.n;
    for (let i = 0; i < n; i++) inIm[i] = -inIm[i];
    this._rec(inRe, inIm, 0, 1, n, outRe, outIm, 0, 0);
    for (let i = 0; i < n; i++) { inIm[i] = -inIm[i]; outRe[i] /= n; outIm[i] = -outIm[i] / n; }
  }
  _rec(xr, xi, off, stride, n, or, oi, oo, level) {
    if (n === 1) { or[oo] = xr[off]; oi[oo] = xi[off]; return; }
    const p = this.factors[level], m = n / p, N = this.n, step = N / n, pstep = N / p;
    for (let r = 0; r < p; r++) this._rec(xr, xi, off + r * stride, stride * p, m, or, oi, oo + r * m, level + 1);
    const yr = this.yr, yi = this.yi, C = this.cos, S = this.sin;
    for (let k = 0; k < m; k++) {
      for (let r = 0; r < p; r++) {
        const idx = oo + r * m + k, a = or[idx], b = oi[idx];
        const t = (r * k * step) % N, c = C[t], s = S[t];
        yr[r] = a * c - b * s; yi[r] = a * s + b * c;
      }
      if (p === 2) {
        or[oo + k] = yr[0] + yr[1]; oi[oo + k] = yi[0] + yi[1];
        or[oo + k + m] = yr[0] - yr[1]; oi[oo + k + m] = yi[0] - yi[1];
        continue;
      }
      for (let q = 0; q < p; q++) {
        let sr = 0, si = 0;
        for (let r = 0; r < p; r++) {
          const t = ((r * q) % p) * pstep, c = C[t], s = S[t];
          sr += yr[r] * c - yi[r] * s; si += yr[r] * s + yi[r] * c;
        }
        or[oo + k + q * m] = sr; oi[oo + k + q * m] = si;
      }
    }
  }
}

// ───────── STFT / iSTFT (torch.stft center=True, reflect, periodic hann 과 동일) ─────────
export class MdxStft {
  constructor() {
    const { NFFT, DIM_T, HOP } = MDX;
    this.fft = new FFT(NFFT);
    this.win = new Float64Array(NFFT);
    for (let i = 0; i < NFFT; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT);
    this.zr = new Float64Array(NFFT); this.zi = new Float64Array(NFFT);
    this.Zr = new Float64Array(NFFT); this.Zi = new Float64Array(NFFT);
    const L = MDX.CHUNK + NFFT;
    this.wsum = new Float64Array(L);
    for (let t = 0; t < DIM_T; t++) for (let i = 0; i < NFFT; i++) this.wsum[t * HOP + i] += this.win[i] * this.win[i];
    this.padL = new Float64Array(L); this.padR = new Float64Array(L);
    this.accL = new Float64Array(L); this.accR = new Float64Array(L);
  }
  /** left/right: 길이 CHUNK → [4, DIM_F, DIM_T] Float32Array (L re, L im, R re, R im) */
  stft(left, right, out) {
    const { NFFT, HOP, DIM_T, DIM_F, CHUNK } = MDX, h = NFFT / 2;
    const pl = this.padL, pr = this.padR;
    for (let i = 0; i < CHUNK + NFFT; i++) {
      let j = i - h;
      if (j < 0) j = -j; else if (j >= CHUNK) j = 2 * (CHUNK - 1) - j;   // reflect
      pl[i] = left[j]; pr[i] = right[j];
    }
    const { zr, zi, Zr, Zi, win } = this, plane = DIM_F * DIM_T;
    for (let t = 0; t < DIM_T; t++) {
      const o = t * HOP;
      for (let i = 0; i < NFFT; i++) { zr[i] = pl[o + i] * win[i]; zi[i] = pr[o + i] * win[i]; }
      this.fft.forward(zr, zi, Zr, Zi);
      for (let k = 0; k < DIM_F; k++) {
        const nk = k === 0 ? 0 : NFFT - k;
        const ar = Zr[k], ai = Zi[k], br = Zr[nk], bi = -Zi[nk];   // conj(Z[N-k])
        const p = k * DIM_T + t;
        out[p] = (ar + br) / 2;            out[plane + p] = (ai + bi) / 2;          // L
        out[2 * plane + p] = (ai - bi) / 2; out[3 * plane + p] = -(ar - br) / 2;    // R = (Z - conj)/(2i)
      }
    }
    return out;
  }
  /** [4, DIM_F, DIM_T] → left/right 길이 CHUNK */
  istft(spec, left, right) {
    const { NFFT, HOP, DIM_T, DIM_F, CHUNK } = MDX, h = NFFT / 2, plane = DIM_F * DIM_T;
    const { Zr, Zi, zr, zi, win, accL, accR, wsum } = this;
    accL.fill(0); accR.fill(0);
    for (let t = 0; t < DIM_T; t++) {
      Zr.fill(0); Zi.fill(0);
      for (let k = 0; k < DIM_F; k++) {
        const p = k * DIM_T + t;
        const lr = spec[p], li = spec[plane + p], rr = spec[2 * plane + p], ri = spec[3 * plane + p];
        // Z = L + iR (k), 대칭 위치 N-k 는 conj(L) + i conj(R)
        Zr[k] = lr - ri; Zi[k] = li + rr;
        if (k > 0) { Zr[NFFT - k] = lr + ri; Zi[NFFT - k] = -li + rr; }
      }
      this.fft.inverse(Zr, Zi, zr, zi);
      const o = t * HOP;
      for (let i = 0; i < NFFT; i++) { accL[o + i] += zr[i] * win[i]; accR[o + i] += zi[i] * win[i]; }
    }
    for (let i = 0; i < CHUNK; i++) {
      const w = wsum[i + h] > 1e-8 ? wsum[i + h] : 1;
      left[i] = accL[i + h] / w; right[i] = accR[i + h] / w;
    }
  }
}

/**
 * 스테레오 44.1kHz → 목소리만.
 * @param run  async (Float32Array[4*DIM_F*DIM_T]) => Float32Array  (ONNX 실행)
 * @param onProgress (0..1)
 */
export async function separateVocals(left, right, run, onProgress = () => {}) {
  const { CHUNK, TRIM, GEN, DIM_F, DIM_T, COMPENSATE } = MDX;
  const n = left.length, pad = GEN - (n % GEN), total = TRIM + n + pad + TRIM;
  const ml = new Float32Array(total), mr = new Float32Array(total);
  ml.set(left, TRIM); mr.set(right, TRIM);
  const st = new MdxStft();
  const spec = new Float32Array(4 * DIM_F * DIM_T), neg = new Float32Array(spec.length);
  const outL = new Float32Array(n), outR = new Float32Array(n);
  const cl = new Float64Array(CHUNK), cr = new Float64Array(CHUNK);
  const steps = (n + pad) / GEN;
  let s = 0;
  for (let i = 0; i < n + pad; i += GEN, s++) {
    st.stft(ml.subarray(i, i + CHUNK), mr.subarray(i, i + CHUNK), spec);
    for (let j = 0; j < spec.length; j++) neg[j] = -spec[j];
    const a = await run(spec), b = await run(neg);
    const o = new Float32Array(spec.length);
    for (let j = 0; j < o.length; j++) o[j] = (a[j] - b[j]) * 0.5;   // 부호 반전 평균 (잡음 감소)
    st.istft(o, cl, cr);
    for (let j = 0; j < GEN; j++) {
      const d = i + j; if (d >= n) break;
      outL[d] = cl[TRIM + j] * COMPENSATE; outR[d] = cr[TRIM + j] * COMPENSATE;
    }
    onProgress((s + 1) / steps);
  }
  return [outL, outR];
}
