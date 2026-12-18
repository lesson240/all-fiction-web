// 목소리 분리 작업자 (화면이 멈추지 않도록 별도 스레드에서 실행)
import * as ort from '../vendor/ort/ort.webgpu.bundle.min.mjs';   // onnxruntime-web 1.31.1 (같이 배포)
import { separateVocals, MDX } from './mdx.js';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
let session = null;
let backend = '';

async function create(model, providers) {
  return ort.InferenceSession.create(model, { executionProviders: providers, graphOptimizationLevel: 'all' });
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      // WebGPU 가 실제로 되는지 먼저 확인 (안 되면 처음부터 CPU 로: 실패한 시도가 wasm 초기화를 망가뜨리지 않게)
      let gpu = false;
      try { gpu = !!(self.navigator.gpu && await self.navigator.gpu.requestAdapter()); } catch { gpu = false; }
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, self.navigator.hardwareConcurrency || 2) : 1;
      session = await create(m.model, gpu ? ['webgpu', 'wasm'] : ['wasm']);
      backend = gpu ? 'WebGPU (그래픽카드)' : 'WASM (CPU, 느림 – 그래픽카드 가속이 안 돼요)';
      self.postMessage({ type: 'loaded', backend });
    } else if (m.type === 'separate') {
      if (!session) throw new Error('모델이 아직 준비되지 않았어요');
      const shape = [1, 4, MDX.DIM_F, MDX.DIM_T];
      const [l, r] = await separateVocals(m.left, m.right, async (spec) => {
        const out = await session.run({ input: new ort.Tensor('float32', spec, shape) });
        return out.output.data;
      }, (p) => self.postMessage({ type: 'progress', id: m.id, p }));
      self.postMessage({ type: 'done', id: m.id, left: l, right: r }, [l.buffer, r.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
